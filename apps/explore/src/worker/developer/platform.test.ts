// Teams, audit, terms, dataset rules, quotas, request log and the bot check.
import { describe, expect, test } from 'bun:test'
import { makeBotCheck, makeQuotaNotifier } from './adapters'
import { ANONYMOUS_LIMIT, DEFAULT_MONTHLY_QUOTA, PORTAL_LIMITS, TERMS_VERSION } from './limits'
import type { Mail } from './ports'
import { bearer, makeKit, register, unverified, verified } from '../testing/developerKit'

type Json = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
const OWNER = 'owner@developing-country.org'

/** Invite `email` to `org` and have it accept. */
async function join(kit: ReturnType<typeof makeKit>, inviter: Parameters<ReturnType<typeof makeKit>['portalCall']>[0], email: string, role: 'admin' | 'member' = 'member') {
  await kit.portalCall(inviter, 'POST', '/members', { email, role })
  await kit.portalCall(verified(email), 'POST', '/invitation/accept', {})
  return verified(email)
}

describe('teams and roles', () => {
  test('an invitation is accepted or declined by its confirmed address, never taken up silently', async () => {
    const kit = makeKit()
    const org = await register(kit, 'boss@acme.example', 'Acme Maps')
    const invited = await kit.portalCall(org.identity, 'POST', '/members', { email: 'Dev@Acme.example', role: 'admin' })
    expect(invited.status).toBe(201)
    expect(await invited.json()).toEqual({ email: 'dev@acme.example', role: 'admin', status: 'invited', emailed: true })
    expect(kit.mails.at(-1)).toMatchObject({ to: 'dev@acme.example', subject: expect.stringContaining('Acme Maps') })

    // Someone who only typed that email learns nothing, not even who invited it.
    const impostor = (await (await kit.portalCall(unverified('dev@acme.example'), 'GET', '/me')).json()) as Json
    expect(impostor).toMatchObject({ organisation: null, invitation: null, invited_unconfirmed: true, role: null })
    expect(JSON.stringify(impostor)).not.toContain('Acme')
    expect((await kit.portalCall(unverified('dev@acme.example'), 'POST', '/invitation/accept', {})).status).toBe(403)

    const dev = verified('dev@acme.example')
    const waiting = (await (await kit.portalCall(dev, 'GET', '/me')).json()) as Json
    expect(waiting.organisation).toBeNull()
    expect(waiting.invitation).toEqual({ organisation: 'Acme Maps', role: 'admin' })
    expect((await kit.portalCall(dev, 'POST', '/invitation/accept', {})).status).toBe(200)
    const joined = (await (await kit.portalCall(dev, 'GET', '/me')).json()) as Json
    expect(joined.organisation.name).toBe('Acme Maps')
    expect(joined.role).toBe('admin')
    const members = (await (await kit.portalCall(org.identity, 'GET', '/members')).json()) as Json
    expect(members.members.map((member: Json) => [member.email, member.role, member.status])).toEqual([['boss@acme.example', 'owner', 'active'], ['dev@acme.example', 'admin', 'active']])
  })

  test('an invitation cannot hold an address: it can be declined, or ignored by registering your own organisation', async () => {
    const kit = makeKit()
    const org = await register(kit, 'boss@acme.example', 'Acme Maps')
    await kit.portalCall(org.identity, 'POST', '/members', { email: 'one@example.org' })
    await kit.portalCall(org.identity, 'POST', '/members', { email: 'two@example.org' })

    expect((await kit.portalCall(verified('one@example.org'), 'POST', '/invitation/decline', {})).status).toBe(200)
    expect(((await (await kit.portalCall(verified('one@example.org'), 'GET', '/me')).json()) as Json).invitation).toBeNull()

    const own = await kit.portalCall(verified('two@example.org'), 'POST', '/organisation', { name: 'Two Labs', website: 'https://two.example.org' })
    expect(own.status).toBe(201)
    expect(((await (await kit.portalCall(verified('two@example.org'), 'GET', '/me')).json()) as Json).organisation.name).toBe('Two Labs')
    const members = (await (await kit.portalCall(org.identity, 'GET', '/members')).json()) as Json
    expect(members.members.map((member: Json) => member.email)).toEqual(['boss@acme.example'])
  })

  test('members read, admins manage keys and people, only the owner manages the organisation', async () => {
    const kit = makeKit()
    const org = await register(kit, 'boss@acme.example', 'Acme Maps')
    const key = await org.key('production')
    const reader = await join(kit, org.identity, 'reader@acme.example')
    const admin = await join(kit, org.identity, 'admin@acme.example', 'admin')

    expect((await kit.portalCall(reader, 'GET', '/usage')).status).toBe(200)
    expect(((await (await kit.portalCall(reader, 'GET', '/me')).json()) as Json).keys).toHaveLength(1)
    for (const [method, path, body] of [
      ['POST', '/keys', { environment_id: org.environments.production, name: 'x' }],
      ['POST', `/keys/${key.id}/revoke`, {}],
      ['POST', `/keys/${key.id}/rotate`, {}],
      ['PATCH', `/keys/${key.id}`, { name: 'x' }],
      ['POST', '/environments', { name: 'Staging', kind: 'development' }],
      ['POST', '/members', { email: 'friend@acme.example' }],
      ['POST', '/terms/accept', {}],
    ] as Array<[string, string, object]>) {
      const refused = await kit.portalCall(reader, method, path, body)
      expect(refused.status, `${method} ${path}`).toBe(403)
      expect(((await refused.json()) as Json).code).toBe('not_allowed')
    }

    expect((await kit.portalCall(admin, 'POST', '/keys', { environment_id: org.environments.development, name: 'CI' })).status).toBe(201)
    // An admin adds members but cannot make another admin, by invitation or by re-inviting.
    expect((await kit.portalCall(admin, 'POST', '/members', { email: 'peer@acme.example', role: 'admin' })).status).toBe(403)
    expect((await kit.portalCall(admin, 'POST', '/members', { email: 'helper@acme.example', role: 'member' })).status).toBe(201)
    expect((await kit.portalCall(admin, 'DELETE', '/members/reader%40acme.example')).status).toBe(200)
    expect((await kit.portalCall(admin, 'POST', '/members', { email: 'reader@acme.example', role: 'admin' })).status).toBe(403)
    expect((await kit.portalCall(admin, 'PATCH', '/organisation', { name: 'Hijacked' })).status).toBe(403)
    expect((await kit.portalCall(admin, 'DELETE', '/members/boss%40acme.example')).status).toBe(409)
    expect((await kit.portalCall(admin, 'POST', '/members/transfer', { email: 'admin@acme.example' })).status).toBe(403)
  })

  test('ownership can be handed over, and the old owner can then leave', async () => {
    const kit = makeKit()
    const org = await register(kit, 'founder@acme.example', 'Acme Maps')
    const next = await join(kit, org.identity, 'next@acme.example')
    expect((await kit.portalCall(org.identity, 'DELETE', '/members/founder%40acme.example')).status).toBe(409)

    expect((await kit.portalCall(org.identity, 'POST', '/members/transfer', { email: 'next@acme.example' })).status).toBe(200)
    expect(((await (await kit.portalCall(next, 'GET', '/me')).json()) as Json).role).toBe('owner')
    expect(((await (await kit.portalCall(org.identity, 'GET', '/me')).json()) as Json).role).toBe('admin')
    expect(((await (await kit.portalCall(next, 'GET', '/me')).json()) as Json).organisation.contact_email).toBe('next@acme.example')
    expect((await kit.portalCall(org.identity, 'DELETE', '/members/founder%40acme.example')).status).toBe(200)
    expect(((await (await kit.portalCall(org.identity, 'GET', '/me')).json()) as Json).organisation).toBeNull()
  })

  test('a second hand-over from a stale page, or one to someone who has not joined, leaves exactly one owner', async () => {
    const kit = makeKit()
    const org = await register(kit, 'founder@acme.example', 'Acme Maps')
    await join(kit, org.identity, 'b@acme.example')
    await join(kit, org.identity, 'c@acme.example')
    await kit.portalCall(org.identity, 'POST', '/members', { email: 'pending@acme.example' })
    const owners = () => (kit.db.sqlite.query(`SELECT email FROM dev_member WHERE org_id = ? AND role = 'owner'`).all(org.orgId) as Array<{ email: string }>).map((row) => row.email)

    expect(await kit.portal.team.transferOwnership(org.orgId, 'founder@acme.example', 'pending@acme.example')).toBe(false)
    expect(owners()).toEqual(['founder@acme.example'])
    // D1 runs a batch as one transaction, so the two cannot interleave; the second sees the first's result.
    expect(await kit.portal.team.transferOwnership(org.orgId, 'founder@acme.example', 'b@acme.example')).toBe(true)
    expect(await kit.portal.team.transferOwnership(org.orgId, 'founder@acme.example', 'c@acme.example')).toBe(false)
    expect(owners()).toEqual(['b@acme.example'])
    expect((kit.db.sqlite.query('SELECT owner_email FROM dev_organisation WHERE id = ?').get(org.orgId) as { owner_email: string }).owner_email).toBe(owners()[0]!)
  })

  test('one organisation cannot touch another’s members, and an address belongs to one organisation', async () => {
    const kit = makeKit()
    const a = await register(kit, 'a@example.org', 'Alpha')
    const b = await register(kit, 'b@example.org', 'Bravo')
    await kit.portalCall(b.identity, 'POST', '/members', { email: 'staff@bravo.example' })
    expect((await kit.portalCall(a.identity, 'DELETE', '/members/staff%40bravo.example')).status).toBe(404)
    expect((await kit.portalCall(a.identity, 'POST', '/members', { email: 'staff@bravo.example' })).status).toBe(409)
    expect((await kit.portalCall(a.identity, 'POST', '/members', { email: 'not-an-email' })).status).toBe(422)
    expect(await (await kit.portalCall(a.identity, 'GET', '/members')).text()).not.toContain('bravo')
  })
})

describe('audit trail', () => {
  test('records who created, rotated and revoked keys, and who joined', async () => {
    const kit = makeKit()
    const org = await register(kit, 'boss@acme.example', 'Acme Maps')
    const key = await org.key('production', 'Backend')
    await kit.portalCall(org.identity, 'POST', `/keys/${key.id}/rotate`)
    await kit.portalCall(org.identity, 'POST', `/keys/${key.id}/revoke`)
    await join(kit, org.identity, 'dev@acme.example')

    const activity = ((await (await kit.portalCall(org.identity, 'GET', '/activity')).json()) as Json).activity as Json[]
    expect(activity.map((entry) => entry.action).reverse()).toEqual([
      'organisation.registered', 'terms.accepted', 'key.created', 'key.rotated', 'key.revoked', 'member.invited', 'member.joined',
    ])
    expect(activity.find((entry) => entry.action === 'key.revoked')).toMatchObject({ actor: 'boss@acme.example', target: 'Backend' })
    // The trail never holds a secret.
    expect(JSON.stringify(activity)).not.toContain(key.secret.split('_').at(-1))
    const other = await register(kit, 'x@example.org', 'Other')
    expect(((await (await kit.portalCall(other.identity, 'GET', '/activity')).json()) as Json).activity).toHaveLength(2)
  })
})

describe('terms', () => {
  test('keys need the current terms accepted, and acceptance is recorded with who and when', async () => {
    const kit = makeKit()
    const me = verified('new@example.org')
    const bundle = (await (await kit.portalCall(me, 'POST', '/organisation', { name: 'New Co', website: 'https://new.example.org' })).json()) as Json
    const before = (await (await kit.portalCall(me, 'GET', '/me')).json()) as Json
    expect(before.terms).toEqual({ version: TERMS_VERSION, accepted: false, accepted_at: null, accepted_by: null })
    const refused = await kit.portalCall(me, 'POST', '/keys', { environment_id: bundle.environments[0].id, name: 'First' })
    expect(refused.status).toBe(403)
    expect(((await refused.json()) as Json).code).toBe('terms_not_accepted')

    await kit.portalCall(me, 'POST', '/terms/accept', {})
    const after = (await (await kit.portalCall(me, 'GET', '/me')).json()) as Json
    expect(after.terms).toMatchObject({ accepted: true, accepted_by: 'new@example.org' })
    expect((await kit.portalCall(me, 'POST', '/keys', { environment_id: bundle.environments[0].id, name: 'First' })).status).toBe(201)
  })
})

describe('dataset access', () => {
  test('the owner can withhold a dataset from one organisation or from everyone', async () => {
    const kit = makeKit({ owners: [OWNER] })
    const acme = await register(kit, 'a@example.org', 'Alpha')
    const other = await register(kit, 'b@example.org', 'Bravo')
    const acmeKey = await acme.key('production')
    const otherKey = await other.key('production')
    const owner = verified(OWNER)

    expect((await kit.portalCall(acme.identity, 'PUT', '/admin/rules', { dataset_id: 'ccpi-monthly', reason: 'x' })).status).toBe(404)
    expect((await kit.portalCall(owner, 'PUT', '/admin/rules', { dataset_id: 'no-such', reason: 'Publisher request' })).status).toBe(422)
    expect((await kit.portalCall(owner, 'PUT', '/admin/rules', { dataset_id: 'ccpi-monthly', org_id: acme.orgId, reason: 'Commercial use is not permitted by the publisher' })).status).toBe(200)

    const blocked = await kit.api('/v1/datasets/ccpi-monthly/rows?limit=1', bearer(acmeKey.secret))
    expect(blocked.status).toBe(403)
    const problem = (await blocked.json()) as Json
    expect(problem.code).toBe('dataset_withheld')
    expect(problem.detail).toContain('Commercial use is not permitted')
    expect((await kit.api('/v1/datasets/ccpi-monthly', bearer(acmeKey.secret))).status).toBe(403)
    const listed = (await (await kit.api('/v1/datasets?q=ccpi', bearer(acmeKey.secret))).json()) as Json
    expect(listed.data.map((row: Json) => row.id)).not.toContain('ccpi-monthly')
    expect((await kit.api('/v1/datasets/ccpi-monthly/rows?limit=1', bearer(otherKey.secret))).status).toBe(200)

    await kit.portalCall(owner, 'PUT', '/admin/rules', { dataset_id: 'gdp-by-industry', reason: 'Withdrawn at the publisher’s request' })
    expect((await kit.api('/v1/datasets/gdp-by-industry/rows?limit=1', bearer(otherKey.secret))).status).toBe(403)
    expect(((await (await kit.portalCall(owner, 'GET', '/admin/rules')).json()) as Json).rules).toHaveLength(2)
    await kit.portalCall(owner, 'DELETE', '/admin/rules', { dataset_id: 'ccpi-monthly', org_id: acme.orgId })
    expect((await kit.api('/v1/datasets/ccpi-monthly/rows?limit=1', bearer(acmeKey.secret))).status).toBe(200)
    expect(((await (await kit.portalCall(acme.identity, 'GET', '/activity')).json()) as Json).activity.map((entry: Json) => entry.action)).toContain('dataset.withheld')
  })

  test('a key can be limited to named datasets', async () => {
    const kit = makeKit()
    const org = await register(kit)
    const created = await kit.portalCall(org.identity, 'POST', '/keys', { environment_id: org.environments.production, name: 'Prices only', allowed_datasets: ['ccpi-monthly', 'ncpi-monthly'] })
    const { key, secret } = (await created.json()) as Json
    expect(key.allowed_datasets).toEqual(['ccpi-monthly', 'ncpi-monthly'])
    expect((await kit.api('/v1/datasets/ccpi-monthly/rows?limit=1', bearer(secret))).status).toBe(200)
    const outside = await kit.api('/v1/datasets/gdp-by-industry/rows?limit=1', bearer(secret))
    expect(outside.status).toBe(403)
    expect(((await outside.json()) as Json).code).toBe('dataset_not_on_key')
    expect(((await (await kit.api('/v1/datasets?limit=500', bearer(secret))).json()) as Json).meta.total).toBe(2)
    expect((await kit.api('/v1/datasets/not-a-dataset', bearer(secret))).status).toBe(404)
    expect((await kit.portalCall(org.identity, 'PATCH', `/keys/${key.id}`, { allowed_datasets: ['nope'] })).status).toBe(422)
    const rotated = (await (await kit.portalCall(org.identity, 'POST', `/keys/${key.id}/rotate`)).json()) as Json
    expect(rotated.key.allowed_datasets).toEqual(['ccpi-monthly', 'ncpi-monthly'])
  })
})

describe('monthly quota', () => {
  test('warns at 80%, refuses at 100% until the month turns, and the owner can raise it', async () => {
    const kit = makeKit({ owners: [OWNER] })
    const org = await register(kit)
    const key = await org.key('production')
    await kit.portalCall(verified(OWNER), 'PATCH', `/admin/organisations/${org.orgId}`, { monthly_quota: 5 })
    const call = async () => {
      const response = await kit.api('/v1/datasets?limit=1', bearer(key.secret))
      await kit.settle()
      return response
    }
    const statuses: number[] = []
    for (let n = 0; n < 7; n++) statuses.push((await call()).status)
    expect(statuses).toEqual([200, 200, 200, 200, 200, 429, 429])
    expect(kit.notices.map((notice) => notice.level)).toEqual([80, 100, 100])

    const refused = await call()
    const body = (await refused.json()) as Json
    expect(body.code).toBe('quota_exceeded')
    expect(body).toMatchObject({ quota: 5, used: expect.any(Number) })
    expect(Number(refused.headers.get('Retry-After'))).toBeGreaterThan(3600)
    expect(refused.headers.get('X-Quota-Limit')).toBe('5')
    const me = (await (await kit.portalCall(org.identity, 'GET', '/me')).json()) as Json
    expect(me.quota).toMatchObject({ month: '2026-11', limit: 5 })
    expect(me.quota.used).toBeGreaterThanOrEqual(5)

    await kit.portalCall(verified(OWNER), 'PATCH', `/admin/organisations/${org.orgId}`, { monthly_quota: null })
    expect((await call()).status).toBe(200)
    expect(((await (await kit.portalCall(org.identity, 'GET', '/me')).json()) as Json).quota.limit).toBe(DEFAULT_MONTHLY_QUOTA)
    await kit.portalCall(verified(OWNER), 'PATCH', `/admin/organisations/${org.orgId}`, { monthly_quota: 5 })
    expect((await call()).status).toBe(429)
    kit.clock.now += 2 * 86_400_000 // into December
    expect((await call()).status).toBe(200)
  })

  test('the warning email goes once per month and level', async () => {
    const sent: Mail[] = []
    const claimed = new Set<string>()
    const notifier = makeQuotaNotifier({
      mailer: { configured: true, send: async (mail) => void sent.push(mail) },
      claim: async (orgId, month, level) => !claimed.has(`${orgId}${month}${level}`) && Boolean(claimed.add(`${orgId}${month}${level}`)),
      contact: async () => ({ name: 'Acme Maps', email: 'boss@acme.example' }),
      portalUrl: 'https://explore.developing-country.org/developers',
    })
    await notifier.crossed('org_1', '2026-12', 80, 800_000, 1_000_000)
    await notifier.crossed('org_1', '2026-12', 80, 810_000, 1_000_000)
    await notifier.crossed('org_1', '2026-12', 100, 1_000_000, 1_000_000)
    expect(sent.map((mail) => mail.subject)).toEqual(['You have used 80% of your developing-country.org API quota', 'Your developing-country.org API quota is used up'])
    expect(sent[0]!.text).toContain('800,000 of 1,000,000')
    expect(sent[0]!.to).toBe('boss@acme.example')
  })
})

describe('refused calls', () => {
  test('a revoked key hammering the API spends none of the quota and fills none of the log', async () => {
    const kit = makeKit({ owners: [OWNER], limits: { production: { limit: 3, windowSeconds: 60 }, development: { limit: 3, windowSeconds: 60 } } })
    const org = await register(kit)
    const leaked = await org.key('production', 'Leaked')
    const good = await org.key('production', 'Good')
    await kit.portalCall(verified(OWNER), 'PATCH', `/admin/organisations/${org.orgId}`, { monthly_quota: 5 })
    await kit.portalCall(org.identity, 'POST', `/keys/${leaked.id}/revoke`)
    for (let n = 0; n < 40; n++) await kit.api('/v1/datasets', bearer(leaked.secret))
    await kit.settle()

    const ok = await kit.api('/v1/datasets?limit=1', bearer(good.secret))
    expect(ok.status).toBe(200)
    expect(ok.headers.get('X-Quota-Used')).toBe('0')
    expect((kit.db.sqlite.query('SELECT COUNT(*) AS n FROM dev_request_log WHERE key_id = ?').get(leaked.id) as { n: number }).n).toBe(0)
    // They still show in usage: the first three as they are, the 37 over the limit by a one-in-twenty sample counted as twenty.
    const counted = kit.db.sqlite.query('SELECT status, calls FROM dev_usage_daily WHERE key_id = ? ORDER BY status').all(leaked.id)
    expect(counted).toEqual([{ status: 401, calls: 3 }, { status: 429, calls: 20 }])
  })

  test('last month’s count does not carry into the new month, and odd dataset ids are just unknown', async () => {
    const kit = makeKit()
    const org = await register(kit)
    const key = await org.key('production')
    const real = kit.gateway.keys
    // A grant read on the last day of the month, served from the cache on the first.
    kit.gateway.keys = { findGrant: async (id) => ({ ...(await real.findGrant(id))!, month: '2026-11', monthCalls: 5_000_000 }) }
    expect((await kit.api('/v1/datasets?limit=1', bearer(key.secret))).status).toBe(429)
    kit.clock.now = Date.parse('2026-12-01T00:00:10Z')
    const firstOfMonth = await kit.api('/v1/datasets?limit=1', bearer(key.secret))
    expect(firstOfMonth.status).toBe(200)
    expect(firstOfMonth.headers.get('X-Quota-Used')).toBe('0')
    expect(kit.notices.filter((notice) => notice.month === '2026-12')).toHaveLength(0)

    kit.gateway.keys = real
    for (const id of ['constructor', 'toString', '__proto__']) {
      const response = await kit.api(`/v1/datasets/${id}`, bearer(key.secret))
      expect(response.status, id).toBe(404)
    }
  })
})

describe('calls without a key', () => {
  test('are limited per caller address, and a real key is not affected', async () => {
    const kit = makeKit()
    const key = await (await register(kit)).key('production')
    const from = (ip: string, headers: Record<string, string> = {}) => kit.api('/v1/datasets', { headers: { 'CF-Connecting-IP': ip, ...headers } })
    const statuses: number[] = []
    const { limit } = ANONYMOUS_LIMIT
    for (let n = 0; n < limit + 2; n++) statuses.push((await from('203.0.113.9')).status)
    expect(statuses.slice(0, limit).every((status) => status === 401)).toBe(true)
    expect(statuses.slice(limit)).toEqual([429, 429])
    expect((await from('203.0.113.9', { Authorization: 'Bearer dc_live_aaaaaaaaaaaa_' + 'A'.repeat(32) })).status).toBe(429)
    expect((await from('198.51.100.7')).status).toBe(401)
    expect((await from('203.0.113.9', { Authorization: `Bearer ${key.secret}` })).status).toBe(200)
  })
})

describe('request log', () => {
  test('keeps failed calls, findable by request id; successes are only counted; never another organisation’s', async () => {
    const kit = makeKit()
    const org = await register(kit)
    const other = await register(kit, 'b@example.org', 'Bravo')
    const key = await org.key('production')
    const theirs = await other.key('production')
    await kit.api('/v1/datasets/ccpi-monthly/rows?limit=1&sort=-period', bearer(key.secret))
    const failed = await kit.api('/v1/datasets/ccpi-monthly/rows?nope=1', bearer(key.secret))
    const theirFailure = await kit.api('/v1/datasets/nope', bearer(theirs.secret))
    await kit.settle()
    const requestId = failed.headers.get('X-Request-Id')!

    const mine = ((await (await kit.portalCall(org.identity, 'GET', '/logs')).json()) as Json).requests as Json[]
    expect(mine).toEqual([expect.objectContaining({ id: requestId, key_id: key.id, status: 400, code: 'unknown_parameter', path: '/v1/datasets/ccpi-monthly/rows?nope=1' })])
    expect(((await (await kit.portalCall(org.identity, 'GET', `/logs?request_id=${requestId}`)).json()) as Json).requests).toHaveLength(1)
    expect(((await (await kit.portalCall(org.identity, 'GET', `/logs?request_id=${theirFailure.headers.get('X-Request-Id')}`)).json()) as Json).requests).toHaveLength(0)
    expect(((await (await kit.portalCall(org.identity, 'GET', `/logs?key=${theirs.id}`)).json()) as Json).requests).toHaveLength(0)
    // No key or secret is ever written to the log.
    expect(JSON.stringify(kit.db.sqlite.query('SELECT * FROM dev_request_log').all())).not.toContain(key.secret.split('_').at(-1)!)
  })

  test('entries past the retention period are neither shown nor kept, even for an organisation that has gone quiet', async () => {
    const kit = makeKit()
    const quiet = await register(kit)
    const busy = await register(kit, 'b@example.org', 'Bravo')
    const quietKey = await quiet.key('production')
    const busyKey = await busy.key('production')
    await kit.api('/v1/datasets/nope', bearer(quietKey.secret))
    await kit.settle()
    const rows = () => (kit.db.sqlite.query('SELECT COUNT(*) AS n FROM dev_request_log').get() as { n: number }).n
    expect(rows()).toBe(1)

    kit.clock.now += (PORTAL_LIMITS.requestLogDays + 1) * 86_400_000
    expect(((await (await kit.portalCall(quiet.identity, 'GET', '/logs')).json()) as Json).requests).toHaveLength(0)
    // Someone else's traffic clears it out.
    await kit.api('/v1/datasets?limit=1', bearer(busyKey.secret))
    await kit.settle()
    expect(rows()).toBe(0)
  })
})

describe('email and key races', () => {
  test('invitations are rationed per day', async () => {
    const kit = makeKit()
    const org = await register(kit)
    let last = 201
    for (let n = 0; n <= PORTAL_LIMITS.invitationsPerDay; n++) last = (await kit.portalCall(org.identity, 'POST', '/members', { email: `person${n}@example.org` })).status
    expect(last).toBe(429)
    expect(kit.mails.filter((mail) => mail.subject.includes('added'))).toHaveLength(PORTAL_LIMITS.invitationsPerDay)
    kit.clock.now += 25 * 3_600_000
    expect((await kit.portalCall(org.identity, 'POST', '/members', { email: 'tomorrow@example.org' })).status).toBe(201)
  })

  test('rotating a key twice yields one replacement, and the key cap is part of the insert', async () => {
    const kit = makeKit()
    const org = await register(kit)
    const key = await org.key('production')
    const mint = (id: string) => ({ id, orgId: org.orgId, environmentId: org.environments.production, name: 'x', secretHash: 'h', hint: 'hint', createdAt: '2026-12-01', allowedOrigins: [] })
    expect(await kit.portal.registry.rotateKey(key.id, mint('aaaaaaaaaaaa'), '2026-12-02T00:00:00Z')).toBe(true)
    expect(await kit.portal.registry.rotateKey(key.id, mint('bbbbbbbbbbbb'), '2026-12-02T00:00:00Z')).toBe(false)
    expect(await kit.portal.registry.keyById('bbbbbbbbbbbb')).toBeNull()
    expect(await kit.portal.registry.addKey(mint('cccccccccccc'), 1)).toBe(false)
    expect(await kit.portal.registry.addKey(mint('cccccccccccc'), 2)).toBe(true)
  })

  test('a member change names its organisation, so it cannot land on someone who has moved', async () => {
    const kit = makeKit()
    const a = await register(kit, 'a@example.org', 'Alpha')
    const b = await register(kit, 'b@example.org', 'Bravo')
    await join(kit, b.identity, 'mover@example.org')
    await kit.portal.team.remove(a.orgId, 'mover@example.org')
    await kit.portal.team.setRole(a.orgId, 'mover@example.org', 'admin')
    expect(await kit.portal.team.membership('mover@example.org')).toMatchObject({ orgId: b.orgId, role: 'member' })
  })
})

describe('bot check', () => {
  test('is off until both keys are set; then registration needs a passing token', async () => {
    expect(makeBotCheck(undefined, undefined).siteKey).toBeNull()
    expect(await makeBotCheck('site', undefined).verify(undefined, '')).toBe(true)
    let sent: Json = {}
    const check = makeBotCheck('site-key', 'secret-key', async (_url, init) => {
      sent = JSON.parse(String(init.body))
      return Response.json({ success: sent.response === 'good-token' })
    })
    expect(check.siteKey).toBe('site-key')
    expect(await check.verify(undefined, '203.0.113.9')).toBe(false)
    expect(await check.verify('bad-token', '203.0.113.9')).toBe(false)
    expect(await check.verify('good-token', '203.0.113.9')).toBe(true)
    expect(sent).toEqual({ secret: 'secret-key', response: 'good-token', remoteip: '203.0.113.9' })

    const kit = makeKit({ bot: check })
    const me = verified('new@example.org')
    const refused = await kit.portalCall(me, 'POST', '/organisation', { name: 'New Co', website: 'https://new.example.org' })
    expect(refused.status).toBe(422)
    expect(((await refused.json()) as Json).code).toBe('bot_check_failed')
    expect((await kit.portalCall(me, 'POST', '/organisation', { name: 'New Co', website: 'https://new.example.org', bot_token: 'good-token' })).status).toBe(201)
    expect(((await (await kit.portalCall(me, 'GET', '/me')).json()) as Json).bot_site_key).toBe('site-key')
  })
})
