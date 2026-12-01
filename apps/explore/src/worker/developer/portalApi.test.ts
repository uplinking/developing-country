import { describe, expect, test } from 'bun:test'
import { cachedKeyDirectory, makeWebsiteCheck, normaliseWebsite } from './adapters'
import { hashKey, keyFromRequest, generateKey, parseKey } from './keys'
import { ANONYMOUS_LIMIT, PORTAL_LIMITS, RATE_LIMITS } from './limits'
import type { KeyGrant } from './ports'
import { bearer, makeKit, register, unverified, verified, PORTAL } from '../testing/developerKit'
import { readFileSync } from 'node:fs'

type Json = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
const HOUR = 3_600_000

describe('API key format', () => {
  test('keys carry a readable environment prefix, a client id and a secret', () => {
    const live = generateKey('production')
    const dev = generateKey('development')
    expect(live.full).toMatch(/^dc_live_[a-z2-9]{12}_[A-Za-z0-9]{32}$/)
    expect(dev.full).toMatch(/^dc_dev_[a-z2-9]{12}_[A-Za-z0-9]{32}$/)
    expect(live.clientId).toBe(`dc_live_${live.keyId}`)
    expect(live.full).toBe(`${live.clientId}_${live.secret}`)
    expect(parseKey(live.full)).toEqual({ kind: 'production', keyId: live.keyId, full: live.full })
    expect(parseKey('dc_live_short_secret')).toBeNull()
    expect(new Set(Array.from({ length: 200 }, () => generateKey('production').full)).size).toBe(200)
  })

  test('reads a key from Bearer, X-API-Key or Basic and tells missing from malformed', () => {
    const key = generateKey('development')
    const from = (headers: Record<string, string>) => keyFromRequest(new Headers(headers))
    expect(from({})).toBe('missing')
    expect(from({ Authorization: 'Bearer nope' })).toBe('malformed')
    expect(from({ Authorization: 'Digest abc' })).toBe('malformed')
    expect(from({ Authorization: `Bearer ${key.full}` })).toMatchObject({ keyId: key.keyId, kind: 'development' })
    expect(from({ 'X-API-Key': key.full })).toMatchObject({ keyId: key.keyId })
    expect(from({ Authorization: `Basic ${btoa(`${key.clientId}:${key.secret}`)}` })).toMatchObject({ full: key.full })
  })
})

describe('registration', () => {
  test('needs a signed-in account and a same-site request', async () => {
    const kit = makeKit()
    expect((await kit.portalCall(null, 'GET', '/me')).status).toBe(401)
    const crossSite = await kit.portalCall(verified('a@example.org'), 'POST', '/organisation', { name: 'Acme', website: 'acme.example.org' }, { Origin: 'https://evil.example.com' })
    expect(crossSite.status).toBe(403)
    expect(((await crossSite.json()) as Json).code).toBe('cross_site')
  })

  test('asks for a company name and a real website, then creates Development and Production', async () => {
    const kit = makeKit()
    const me = verified('Dev@LankaCiv.example')
    const attempt = (body: object) => kit.portalCall(me, 'POST', '/organisation', body)
    for (const [body, field] of [
      [{ name: '', website: 'https://lankaciv.example.org' }, 'name'],
      [{ name: 'Lanka Civ' }, 'website'],
      [{ name: 'Lanka Civ', website: 'not a url' }, 'website'],
      [{ name: 'Lanka Civ', website: 'http://localhost:3000' }, 'website'],
      [{ name: 'Lanka Civ', website: 'ftp://lankaciv.example.org' }, 'website'],
      [{ name: 'Lanka Civ', website: 'https://no-such-domain.example.org' }, 'website'],
    ] as Array<[object, string]>) {
      const response = await attempt(body)
      expect(response.status, JSON.stringify(body)).toBe(422)
      expect(((await response.json()) as Json).field).toBe(field)
    }
    const created = await attempt({ name: '  Lanka   Civ ', website: 'LankaCiv.example.org/about' })
    expect(created.status).toBe(201)
    const bundle = (await created.json()) as Json
    expect(bundle.organisation).toMatchObject({ name: 'Lanka Civ', website: 'https://lankaciv.example.org/about', contact_email: 'dev@lankaciv.example', status: 'active' })
    expect(bundle.environments.map((env: Json) => [env.name, env.kind])).toEqual([['Development', 'development'], ['Production', 'production']])
    expect((await attempt({ name: 'Again', website: 'https://again.example.org' })).status).toBe(409)
    const seen = (await (await kit.portalCall(me, 'GET', '/me')).json()) as Json
    expect(seen.organisation.name).toBe('Lanka Civ')
    expect(seen.api_base).toBe('https://api.developing-country.org/v1')
    expect(seen.limits.per_minute).toEqual({ production: RATE_LIMITS.production.limit, development: RATE_LIMITS.development.limit })
  })

  test('website syntax: public http(s) hosts only', () => {
    expect(normaliseWebsite('example.org')).toEqual({ ok: true, url: 'https://example.org/' })
    expect(normaliseWebsite('https://Sub.Example.co.uk/path#frag')).toEqual({ ok: true, url: 'https://sub.example.co.uk/path' })
    for (const bad of ['', 'intranet', 'https://10.0.0.1', 'https://user:pw@example.org', 'https://example.org:8443', 'javascript://example.org', 'https://app.localhost', 'https://x.test']) {
      expect(normaliseWebsite(bad).ok, bad).toBe(false)
    }
  })

  test('the DNS check refuses only a definite "no such domain"', async () => {
    const answering = (status: number) => makeWebsiteCheck(async () => Response.json({ Status: status }))
    expect((await answering(0).check('example.org')).ok).toBe(true)
    expect((await answering(3).check('example.org')).ok).toBe(false)
    const down = makeWebsiteCheck(async () => { throw new Error('resolver down') })
    expect((await down.check('example.org')).ok).toBe(true)
    let asked = ''
    await makeWebsiteCheck(async (url) => { asked = url; return Response.json({ Status: 0 }) }).check('https://example.org/secret?x=1')
    expect(asked).toBe('https://cloudflare-dns.com/dns-query?name=example.org&type=A')
  })
})

describe('key lifecycle', () => {
  test('an unconfirmed account holds nothing: it cannot register an organisation', async () => {
    const kit = makeKit()
    const me = unverified('new@example.org')
    const refused = await kit.portalCall(me, 'POST', '/organisation', { name: 'New Co', website: 'https://new.example.org' })
    expect(refused.status).toBe(403)
    expect(((await refused.json()) as Json).code).toBe('email_not_verified')
    const seen = (await (await kit.portalCall(me, 'GET', '/me')).json()) as Json
    expect(seen).toMatchObject({ email_verified: false, organisation: null })
    expect((await kit.portalCall(verified('new@example.org'), 'POST', '/organisation', { name: 'New Co', website: 'https://new.example.org' })).status).toBe(201)
  })

  test('a key is revealed once, stored only as a hash, and works at once', async () => {
    const kit = makeKit()
    const org = await register(kit)
    const created = await kit.portalCall(org.identity, 'POST', '/keys', { environment_id: org.environments.development, name: 'Laptop' })
    expect(created.status).toBe(201)
    const { key, secret } = (await created.json()) as Json
    expect(secret).toStartWith('dc_dev_')
    expect(key).toMatchObject({ name: 'Laptop', kind: 'development', state: 'active', client_id: `dc_dev_${key.id}`, allowed_origins: [] })
    expect(key.display).toBe(`dc_dev_${key.id}_…${secret.slice(-4)}`)

    const stored = kit.db.sqlite.query('SELECT * FROM dev_api_key WHERE id = ?').get(key.id) as Json
    expect(stored.secret_hash).toBe(await hashKey(secret))
    expect(JSON.stringify(stored)).not.toContain(secret.split('_').at(-1))
    const me = await (await kit.portalCall(org.identity, 'GET', '/me')).text()
    expect(me).not.toContain(secret.split('_').at(-1))
    expect(me).not.toContain(stored.secret_hash)

    expect((await kit.api('/v1/datasets?limit=1', bearer(secret))).status).toBe(200)
  })

  test('rename and allowed websites', async () => {
    const kit = makeKit()
    const org = await register(kit)
    const key = await org.key('production')
    const patched = (await (await kit.portalCall(org.identity, 'PATCH', `/keys/${key.id}`, { name: 'Game client', allowed_origins: ['https://lankaciv.example.org/play', 'http://localhost:5173'] })).json()) as Json
    expect(patched.key.name).toBe('Game client')
    expect(patched.key.allowed_origins).toEqual(['https://lankaciv.example.org', 'http://localhost:5173'])
    for (const bad of [['http://lankaciv.example.org'], ['lankaciv.example.org'], 'https://x.example.org']) {
      expect((await kit.portalCall(org.identity, 'PATCH', `/keys/${key.id}`, { allowed_origins: bad })).status).toBe(422)
    }
  })

  test('rotation issues a new key and keeps the old one working for the grace period only', async () => {
    const kit = makeKit()
    const org = await register(kit)
    const old = await org.key('production', 'Backend')
    const rotated = await kit.portalCall(org.identity, 'POST', `/keys/${old.id}/rotate`)
    expect(rotated.status).toBe(201)
    const body = (await rotated.json()) as Json
    expect(body.secret).toStartWith('dc_live_')
    expect(body.secret).not.toBe(old.secret)
    expect(body.key).toMatchObject({ name: 'Backend', state: 'active' })
    expect(body.retiring).toMatchObject({ id: old.id, state: 'retiring', replaced_by: body.key.id })
    expect(Date.parse(body.retiring.expires_at) - kit.clock.now).toBe(PORTAL_LIMITS.rotationGraceHours * HOUR)

    expect((await kit.api('/v1/datasets?limit=1', bearer(old.secret))).status).toBe(200)
    expect((await kit.api('/v1/datasets?limit=1', bearer(body.secret))).status).toBe(200)
    expect((await kit.portalCall(org.identity, 'POST', `/keys/${old.id}/rotate`)).status).toBe(409)

    kit.clock.now += PORTAL_LIMITS.rotationGraceHours * HOUR + 1000
    const expired = await kit.api('/v1/datasets?limit=1', bearer(old.secret))
    expect(expired.status).toBe(401)
    expect(((await expired.json()) as Json).code).toBe('expired_api_key')
    expect((await kit.api('/v1/datasets?limit=1', bearer(body.secret))).status).toBe(200)
    const listed = (await (await kit.portalCall(org.identity, 'GET', '/me')).json()) as Json
    expect(listed.keys.find((key: Json) => key.id === old.id).state).toBe('expired')

    // Rotating in a loop cannot mint working keys without end.
    let current = (await org.key('development', 'Loop')).id
    let last = 201
    for (let turn = 0; turn < PORTAL_LIMITS.activeKeysPerEnvironment + 2 && last === 201; turn++) {
      const again = await kit.portalCall(org.identity, 'POST', `/keys/${current}/rotate`)
      last = again.status
      if (last === 201) current = ((await again.json()) as Json).key.id
    }
    expect(last).toBe(409)
    const working = ((await (await kit.portalCall(org.identity, 'GET', '/me')).json()) as Json).keys.filter((key: Json) => key.kind === 'development' && (key.state === 'active' || key.state === 'retiring'))
    expect(working.length).toBe(PORTAL_LIMITS.activeKeysPerEnvironment + 1)
  })

  test('a revoked key stops working and cannot come back', async () => {
    const kit = makeKit({ owners: ['owner@developing-country.org'] })
    const org = await register(kit)
    const key = await org.key('production')
    const revoked = (await (await kit.portalCall(org.identity, 'POST', `/keys/${key.id}/revoke`)).json()) as Json
    expect(revoked.key.state).toBe('revoked')
    expect(revoked.key.revoked_at).toBeString()
    const response = await kit.api('/v1/datasets', bearer(key.secret))
    expect(response.status).toBe(401)
    expect(((await response.json()) as Json).code).toBe('revoked_api_key')
    expect((await kit.portalCall(org.identity, 'POST', `/keys/${key.id}/rotate`)).status).toBe(409)
    expect((await kit.portalCall(verified('owner@developing-country.org'), 'POST', `/admin/keys/${key.id}/unsuspend`, {})).status).toBe(409)
  })

  test('one organisation cannot see or change another organisation’s keys', async () => {
    const kit = makeKit()
    const mine = await register(kit, 'a@example.org', 'Alpha')
    const theirs = await register(kit, 'b@example.org', 'Bravo')
    const key = await theirs.key('production')
    for (const [method, path] of [['PATCH', `/keys/${key.id}`], ['POST', `/keys/${key.id}/revoke`], ['POST', `/keys/${key.id}/rotate`]] as const) {
      expect((await kit.portalCall(mine.identity, method, path, { name: 'x' })).status).toBe(404)
    }
    expect((await kit.portalCall(mine.identity, 'POST', '/keys', { environment_id: theirs.environments.production, name: 'x' })).status).toBe(422)
    expect((await kit.api('/v1/datasets?limit=1', bearer(key.secret))).status).toBe(200)
    expect(await (await kit.portalCall(mine.identity, 'GET', '/me')).text()).not.toContain(key.id)
  })

  test('environments and keys are capped', async () => {
    const kit = makeKit()
    const org = await register(kit)
    const add = (name: string, kind = 'development') => kit.portalCall(org.identity, 'POST', '/environments', { name, kind })
    expect((await add('Staging')).status).toBe(201)
    expect((await add('staging')).status).toBe(409)
    expect((await add('QA', 'banana')).status).toBe(422)
    for (let extra = 3; extra < PORTAL_LIMITS.environmentsPerOrganisation; extra++) expect((await add(`Env ${extra}`)).status).toBe(201)
    expect((await add('One too many')).status).toBe(409)
    for (let count = 0; count < PORTAL_LIMITS.activeKeysPerEnvironment; count++) await org.key('development', `Key ${count}`)
    const over = await kit.portalCall(org.identity, 'POST', '/keys', { environment_id: org.environments.development, name: 'Over' })
    expect(over.status).toBe(409)
    expect(((await over.json()) as Json).code).toBe('limit_reached')
  })
})

describe('usage', () => {
  test('a developer sees calls per day, key, environment, endpoint and dataset, for their organisation only', async () => {
    const kit = makeKit()
    const org = await register(kit)
    const other = await register(kit, 'b@example.org', 'Bravo')
    const live = await org.key('production')
    const dev = await org.key('development')
    const theirs = await other.key('production')
    kit.clock.now -= 24 * HOUR
    await kit.api('/v1/datasets', bearer(live.secret))
    kit.clock.now += 24 * HOUR
    await kit.api('/v1/datasets/ccpi-monthly/rows?limit=1', bearer(live.secret))
    await kit.api('/v1/datasets/ccpi-monthly/rows?limit=1', bearer(dev.secret))
    await kit.api('/v1/datasets/nope', bearer(dev.secret))
    for (let call = 0; call < 5; call++) await kit.api('/v1/datasets', bearer(theirs.secret))
    await kit.settle()

    const usage = (await (await kit.portalCall(org.identity, 'GET', '/usage?days=7')).json()) as Json
    expect(usage.total).toEqual({ calls: 4, errors: 1 })
    expect(usage.by_day).toHaveLength(7)
    expect(usage.by_day.slice(-2)).toEqual([{ day: '2026-11-29', calls: 1, errors: 0 }, { day: '2026-11-30', calls: 3, errors: 1 }])
    expect(usage.by_key).toEqual(expect.arrayContaining([{ key_id: live.id, calls: 2, errors: 0 }, { key_id: dev.id, calls: 2, errors: 1 }]))
    expect(usage.by_environment).toEqual(expect.arrayContaining([{ environment_id: org.environments.production, calls: 2, errors: 0 }]))
    expect(usage.by_endpoint).toEqual(expect.arrayContaining([{ endpoint: 'datasets.rows', calls: 2, errors: 0 }, { endpoint: 'datasets.get', calls: 1, errors: 1 }]))
    expect(usage.by_dataset[0]).toEqual({ dataset: 'ccpi-monthly', calls: 2, errors: 0 })
    expect(JSON.stringify(usage)).not.toContain(theirs.id)
    expect((await kit.portalCall(org.identity, 'GET', '/usage?days=0')).status).toBe(422)
  })
})

describe('owner view', () => {
  const OWNER = 'owner@developing-country.org'

  test('is invisible to everyone but the configured owners', async () => {
    const kit = makeKit({ owners: [OWNER] })
    const org = await register(kit)
    for (const identity of [org.identity, unverified(OWNER), verified('owner@developing-country.org.evil.example')]) {
      const response = await kit.portalCall(identity, 'GET', '/admin/organisations')
      expect(response.status).toBe(404)
    }
    expect((await kit.portalCall(verified('Owner@Developing-Country.org'), 'GET', '/admin/organisations')).status).toBe(200)
    const none = makeKit()
    expect((await none.portalCall(verified(OWNER), 'GET', '/admin/organisations')).status).toBe(404)
    expect(((await (await kit.portalCall(org.identity, 'GET', '/me')).json()) as Json).is_owner).toBe(false)
  })

  test('lists every organisation with contact, keys and calls, and drills into one', async () => {
    const kit = makeKit({ owners: [OWNER] })
    const a = await register(kit, 'a@example.org', 'Alpha Maps')
    await register(kit, 'b@example.org', 'Beta Labs')
    const key = await a.key('production')
    await kit.api('/v1/datasets/ccpi-monthly/rows?limit=1', bearer(key.secret))
    await kit.api('/v1/datasets', bearer(key.secret))
    await kit.settle()

    const list = (await (await kit.portalCall(verified(OWNER), 'GET', '/admin/organisations?days=30')).json()) as Json
    expect(list.total).toEqual({ organisations: 2, calls: 2, errors: 0 })
    const alpha = list.organisations.find((org: Json) => org.name === 'Alpha Maps')
    expect(alpha).toMatchObject({ website: 'https://lankaciv.example.org/', contact_email: 'a@example.org', owner_email: 'a@example.org', keys_active: 1, keys_total: 1, calls: 2, last_call_day: '2026-11-30' })
    expect(list.organisations.find((org: Json) => org.name === 'Beta Labs')).toMatchObject({ keys_total: 0, calls: 0, last_call_day: null })
    expect(list.by_dataset).toEqual([{ dataset: 'ccpi-monthly', calls: 1, errors: 0 }])
    expect(list.by_day.at(-1)).toEqual({ day: '2026-11-30', calls: 2, errors: 0 })

    const detail = (await (await kit.portalCall(verified(OWNER), 'GET', `/admin/organisations/${a.orgId}`)).json()) as Json
    expect(detail.keys).toHaveLength(1)
    expect(detail.environments).toHaveLength(2)
    expect(detail.usage.by_endpoint).toHaveLength(2)
  })

  test('suspending a key or an organisation blocks its calls until restored', async () => {
    const kit = makeKit({ owners: [OWNER] })
    const org = await register(kit)
    const key = await org.key('production')
    const owner = verified(OWNER)
    const call = () => kit.api('/v1/datasets?limit=1', bearer(key.secret))

    const suspended = (await (await kit.portalCall(owner, 'POST', `/admin/keys/${key.id}/suspend`, { reason: 'Scraping every minute' })).json()) as Json
    expect(suspended.key).toMatchObject({ state: 'suspended', suspended_reason: 'Scraping every minute' })
    const blocked = await call()
    expect(blocked.status).toBe(403)
    expect(((await blocked.json()) as Json).code).toBe('suspended')
    expect((await kit.portalCall(org.identity, 'POST', `/admin/keys/${key.id}/unsuspend`, {})).status).toBe(404)
    await kit.portalCall(owner, 'POST', `/admin/keys/${key.id}/unsuspend`, {})
    expect((await call()).status).toBe(200)

    await kit.portalCall(owner, 'POST', `/admin/organisations/${org.orgId}/suspend`, {})
    expect((await call()).status).toBe(403)
    expect((await kit.portalCall(org.identity, 'POST', '/keys', { environment_id: org.environments.production, name: 'New' })).status).toBe(403)
    await kit.portalCall(owner, 'POST', `/admin/organisations/${org.orgId}/unsuspend`, {})
    expect((await call()).status).toBe(200)
  })
})

describe('adapters', () => {
  test('the key cache serves a grant for a minute, then asks again', async () => {
    let lookups = 0
    let now = 0
    const grant = { keyId: 'k', status: 'active' } as KeyGrant
    const directory = cachedKeyDirectory({ findGrant: async (id) => { lookups += 1; return id === 'k' ? grant : null } }, () => now, new Map(), new Map())
    await directory.findGrant('k')
    await directory.findGrant('k')
    expect(lookups).toBe(1)
    now += PORTAL_LIMITS.keyCacheSeconds * 1000 + 1
    await directory.findGrant('k')
    expect(lookups).toBe(2)
    // Invented ids are remembered apart from real grants and cannot evict them.
    for (let i = 0; i < 6000; i++) await directory.findGrant(`unknown-${i}`)
    lookups = 0
    await directory.findGrant('k')
    await directory.findGrant('unknown-5999')
    expect(lookups).toBe(0)
  })

  test('wrangler.jsonc enforces the limits the API advertises', () => {
    const config = readFileSync(new URL('../../../wrangler.jsonc', import.meta.url), 'utf8')
    const binding = (name: string) => new RegExp(`"name": "${name}", "namespace_id": "\\d+", "simple": \\{ "limit": (\\d+), "period": (\\d+) \\}`).exec(config)
    expect(binding('API_RATE_LIVE')?.slice(1).map(Number)).toEqual([RATE_LIMITS.production.limit, RATE_LIMITS.production.windowSeconds])
    expect(binding('API_RATE_DEV')?.slice(1).map(Number)).toEqual([RATE_LIMITS.development.limit, RATE_LIMITS.development.windowSeconds])
    expect(binding('API_RATE_ANON')?.slice(1).map(Number)).toEqual([ANONYMOUS_LIMIT.limit, ANONYMOUS_LIMIT.windowSeconds])
    expect(config).toContain(`"${new URL(PORTAL).hostname.replace('explore.', 'api.')}"`)
  })
})
