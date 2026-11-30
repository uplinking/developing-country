import { describe, expect, test } from 'bun:test'
import type { JsonObject } from '@developing-country/domain/json'
import { serveTables } from '../tableExport'
import { API, assetsEnv, bearer, makeKit, register } from '../testing/developerKit'
import { catalogue } from './datasets'
import { PROBLEMS } from './problem'
import { ROUTES, matchRoute, openApiDocument } from './routes'

type Json = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any

async function problem(response: Response): Promise<Json> {
  expect(response.headers.get('Content-Type')).toBe('application/problem+json; charset=utf-8')
  const body = (await response.json()) as Json
  for (const member of ['type', 'title', 'status', 'detail', 'instance', 'code', 'request_id']) expect(body).toHaveProperty(member)
  expect(body.status).toBe(response.status)
  expect(Object.keys(PROBLEMS)).toContain(body.code)
  return body
}

describe('/v1 authentication', () => {
  test('a call without a key is a 401 problem that says where to get one', async () => {
    const kit = makeKit()
    const response = await kit.api('/v1/datasets')
    expect(response.status).toBe(401)
    expect(response.headers.get('WWW-Authenticate')).toContain('Bearer')
    const body = await problem(response)
    expect(body.code).toBe('missing_api_key')
    expect(body.detail).toContain('/developers')
  })

  test('malformed, unknown and wrong-secret keys are all refused', async () => {
    const kit = makeKit()
    const org = await register(kit)
    const key = await org.key('production')
    const tampered = `${key.secret.slice(0, -1)}${key.secret.endsWith('A') ? 'B' : 'A'}`
    const wrongPrefix = key.secret.replace('dc_live_', 'dc_dev_')
    for (const value of ['not-a-key', 'dc_live_aaaaaaaaaaaa_' + 'A'.repeat(32), tampered, wrongPrefix]) {
      const response = await kit.api('/v1/datasets', bearer(value))
      expect(response.status).toBe(401)
      expect((await problem(response)).code).toBe('invalid_api_key')
    }
  })

  test('a key works as Bearer, as X-API-Key and as client id + token over Basic', async () => {
    const kit = makeKit()
    const key = await (await register(kit)).key('production')
    const split = key.secret.lastIndexOf('_')
    const basic = btoa(`${key.secret.slice(0, split)}:${key.secret.slice(split + 1)}`)
    for (const headers of [{ Authorization: `Bearer ${key.secret}` }, { 'X-API-Key': key.secret }, { Authorization: `Basic ${basic}` }]) {
      expect((await kit.api('/v1/datasets?limit=1', { headers })).status).toBe(200)
    }
  })

  test('the index and the OpenAPI document need no key; /v1/docs redirects to the portal reference', async () => {
    const kit = makeKit()
    expect((await kit.api('/v1')).status).toBe(200)
    const openapi = await kit.api('/v1/openapi.json')
    expect(openapi.status).toBe(200)
    expect(((await openapi.json()) as Json).openapi).toBe('3.1.0')
    const docs = await kit.api('/v1/docs')
    expect(docs.status).toBe(302)
    expect(docs.headers.get('Location')).toBe('https://explore.developing-country.org/developers/reference')
  })

  test('a server-side key is refused from a web page; a key that lists the site is allowed', async () => {
    const kit = makeKit()
    const org = await register(kit)
    const server = await org.key('production', 'Server')
    const browser = await org.key('production', 'Game', ['https://lankaciv.example.org'])
    const from = (secret: string, origin: string) => kit.api('/v1/datasets?limit=1', { headers: { Authorization: `Bearer ${secret}`, Origin: origin } })

    const refused = await from(server.secret, 'https://lankaciv.example.org')
    expect(refused.status).toBe(403)
    expect((await problem(refused)).code).toBe('origin_not_allowed')
    // The page may read why it was refused, but gets no data.
    expect(refused.headers.get('Access-Control-Allow-Origin')).toBe('https://lankaciv.example.org')

    const allowed = await from(browser.secret, 'https://lankaciv.example.org')
    expect(allowed.status).toBe(200)
    expect(allowed.headers.get('Access-Control-Allow-Origin')).toBe('https://lankaciv.example.org')
    expect((await from(browser.secret, 'https://copycat.example.com')).status).toBe(403)

    const preflight = await kit.api('/v1/datasets', { method: 'OPTIONS', headers: { Origin: 'https://lankaciv.example.org', 'Access-Control-Request-Headers': 'authorization' } })
    expect(preflight.status).toBe(204)
    expect(preflight.headers.get('Access-Control-Allow-Headers')).toContain('Authorization')
  })
})

describe('guide for AI agents', () => {
  test('is public Markdown that covers every route, error code and dataset', async () => {
    const kit = makeKit()
    const text = await kit.api('/v1/llms.txt')
    expect(text.status).toBe(200)
    expect(text.headers.get('Content-Type')).toBe('text/plain; charset=utf-8')
    expect(text.headers.get('Access-Control-Allow-Origin')).toBe('*')
    const guide = await text.text()
    const markdown = await kit.api('/v1/docs.md')
    expect(markdown.headers.get('Content-Type')).toBe('text/markdown; charset=utf-8')
    expect(await markdown.text()).toBe(guide)

    expect(guide).toStartWith('# developing-country.org data API')
    for (const route of ROUTES) expect(guide, route.path).toContain(`### GET ${route.path}`)
    for (const code of Object.keys(PROBLEMS)) expect(guide, code).toContain(`\`${code}\``)
    for (const dataset of catalogue().values()) expect(guide, dataset.id).toContain(`| \`${dataset.id}\` |`)
    expect(guide).toContain(`${API}/v1/datasets/ccpi-monthly/rows`)
    expect(guide).toContain('DC_API_KEY')
    // No key of any kind appears in it, and tables stay well-formed.
    expect(guide).not.toMatch(/dc_(live|dev)_[a-z2-9]{12}_[A-Za-z0-9]{32}/)
    for (const line of guide.split('\n').filter((row) => row.startsWith('|'))) expect(line.endsWith('|'), line).toBe(true)

    const again = await kit.api('/v1/llms.txt', { headers: { 'If-None-Match': text.headers.get('ETag')! } })
    expect(again.status).toBe(304)
    expect(((await (await kit.api('/v1')).json()) as Json).links.agent_guide).toBe(`${API}/v1/llms.txt`)
  })
})

describe('/v1 rate limiting', () => {
  test('calls over the per-key limit get 429 with Retry-After, and other keys are unaffected', async () => {
    const limits = { production: { limit: 3, windowSeconds: 60 }, development: { limit: 2, windowSeconds: 60 } }
    const kit = makeKit({ limits })
    const org = await register(kit)
    const live = await org.key('production')
    const dev = await org.key('development')

    for (let call = 1; call <= 3; call++) {
      const ok = await kit.api('/v1/datasets?limit=1', bearer(live.secret))
      expect(ok.status).toBe(200)
      expect(ok.headers.get('X-RateLimit-Limit')).toBe('3')
      expect(ok.headers.get('X-RateLimit-Remaining')).toBe(String(3 - call))
      expect(ok.headers.get('RateLimit-Policy')).toBe('"per-key";q=3;w=60')
    }
    const limited = await kit.api('/v1/datasets?limit=1', bearer(live.secret))
    expect(limited.status).toBe(429)
    expect(limited.headers.get('Retry-After')).toBe('60')
    const body = await problem(limited)
    expect(body.code).toBe('rate_limited')
    expect(body.limit).toBe(3)

    expect((await kit.api('/v1/datasets?limit=1', bearer(dev.secret))).status).toBe(200)
    kit.clock.now += 61_000
    expect((await kit.api('/v1/datasets?limit=1', bearer(live.secret))).status).toBe(200)
  })
})

describe('/v1 metering', () => {
  test('every call is recorded with key, organisation, environment, endpoint, dataset and status', async () => {
    const kit = makeKit()
    const org = await register(kit)
    const key = await org.key('production')
    await kit.api('/v1/datasets', bearer(key.secret))
    await kit.api('/v1/datasets/ccpi-monthly/rows?limit=2', bearer(key.secret))
    await kit.api('/v1/datasets/ccpi-monthly/rows?limit=2', bearer(key.secret))
    await kit.api('/v1/datasets/nope/rows', bearer(key.secret))
    await kit.api('/v1/datasets')
    await kit.settle()

    const rows = kit.db.sqlite.query('SELECT key_id, day, endpoint, dataset, status, org_id, environment_id, calls FROM dev_usage_daily ORDER BY endpoint, status').all() as Json[]
    expect(rows).toEqual([
      { key_id: key.id, day: '2026-11-30', endpoint: 'datasets.list', dataset: '', status: 200, org_id: org.orgId, environment_id: org.environments.production, calls: 1 },
      { key_id: key.id, day: '2026-11-30', endpoint: 'datasets.rows', dataset: 'ccpi-monthly', status: 200, org_id: org.orgId, environment_id: org.environments.production, calls: 2 },
      { key_id: key.id, day: '2026-11-30', endpoint: 'datasets.rows', dataset: '', status: 404, org_id: org.orgId, environment_id: org.environments.production, calls: 1 },
    ])
    // The raw log also keeps the keyless 401, under the "anonymous" index.
    expect(kit.points).toHaveLength(5)
    expect(kit.points.at(-1)).toMatchObject({ indexes: ['anonymous'], doubles: [expect.any(Number), 401] })
    expect(kit.points[1]!.blobs).toEqual([key.id, org.orgId, org.environments.production, 'production', 'datasets.rows', 'ccpi-monthly', '200', '', expect.any(String)])
    expect(kit.points[3]!.blobs![7]).toBe('unknown_dataset')
  })

  test('a refused key is still rate limited, and a key-lookup fault is a problem, not a crash', async () => {
    const kit = makeKit({ limits: { production: { limit: 2, windowSeconds: 60 }, development: { limit: 2, windowSeconds: 60 } } })
    const org = await register(kit)
    const key = await org.key('production')
    await kit.portalCall(org.identity, 'POST', `/keys/${key.id}/revoke`)
    const statuses = []
    for (let call = 0; call < 4; call++) statuses.push((await kit.api('/v1/datasets', bearer(key.secret))).status)
    expect(statuses).toEqual([401, 401, 429, 429])

    kit.gateway.keys = { findGrant: async () => { throw new Error('d1 down') } }
    const response = await kit.api('/v1/datasets', bearer(key.secret))
    expect(response.status).toBe(500)
    expect((await problem(response)).code).toBe('internal_error')
  })

  test('a failing recorder never fails or delays the response', async () => {
    const kit = makeKit({ recorder: { record: async () => { throw new Error('d1 down') } } })
    const key = await (await register(kit)).key('production')
    const response = await kit.api('/v1/datasets?limit=1', bearer(key.secret))
    expect(response.status).toBe(200)
    await kit.settle()
  })
})

describe('/v1 envelope', () => {
  async function ready() {
    const kit = makeKit()
    const key = await (await register(kit)).key('production')
    return { kit, get: (path: string, headers: Record<string, string> = {}) => kit.api(path, { headers: { Authorization: `Bearer ${key.secret}`, ...headers } }) }
  }

  test('lists datasets as { data, meta, links } with paging links and a licence on every dataset', async () => {
    const { get } = await ready()
    const response = await get('/v1/datasets?limit=5')
    expect(response.status).toBe(200)
    const body = (await response.json()) as Json
    expect(body.meta).toEqual({ total: catalogue().size, returned: 5, limit: 5, offset: 0 })
    expect(body.links.next).toBe(`${API}/v1/datasets?limit=5&offset=5`)
    expect(body.links.prev).toBeNull()
    expect(response.headers.get('Link')).toContain('rel="next"')
    expect(response.headers.get('X-Total-Count')).toBe(String(catalogue().size))
    const tables = (await (await get('/v1/datasets?kind=table&limit=500')).json()) as Json
    expect(tables.meta.total).toBeGreaterThanOrEqual(100)
    for (const dataset of tables.data) expect(dataset.licence?.status, dataset.id).toBeString()

    const second = (await (await get('/v1/datasets?limit=5&offset=5')).json()) as Json
    expect(second.links.prev).toBe(`${API}/v1/datasets?limit=5&offset=0`)
    expect(second.data[0].id).not.toBe(body.data[0].id)
  })

  test('filters, sorts and selects fields on the catalogue', async () => {
    const { get } = await ready()
    const body = (await (await get('/v1/datasets?q=price&fields=id,title&sort=-id&limit=500')).json()) as Json
    expect(body.data.length).toBeGreaterThan(0)
    for (const row of body.data) expect(Object.keys(row)).toEqual(['id', 'title'])
    const ids = body.data.map((row: Json) => row.id)
    expect(ids).toEqual([...ids].sort().reverse())
    const spatial = (await (await get('/v1/datasets?kind=spatial')).json()) as Json
    expect(spatial.data.every((row: Json) => row.kind === 'spatial')).toBe(true)
  })

  test('describes a table with fields, sources, licence and citation; a spatial dataset with its files', async () => {
    const { get } = await ready()
    const table = (await (await get('/v1/datasets/ccpi-monthly')).json()) as Json
    expect(table.data.fields.map((field: Json) => field.id)).toContain('headline_index')
    expect(table.data.licence.status).toBe('all_rights_reserved')
    expect(table.data.citation).toContain('Distributed by developing-country.org')
    expect(table.data.sources[0].url).toStartWith('http')
    expect(table.data.row_count).toBeGreaterThan(0)
    const spatialId = [...catalogue().values()].find((dataset) => dataset.kind === 'spatial')!.id
    const spatial = (await (await get(`/v1/datasets/${spatialId}`)).json()) as Json
    expect(spatial.data.distributions[0].url).toStartWith('https://')
    const rows = await get(`/v1/datasets/${spatialId}/rows`)
    expect(rows.status).toBe(404)
    expect((await problem(rows)).code).toBe('not_a_table')
  })

  test('reads rows with filters, field selection, sorting and paging', async () => {
    const { get } = await ready()
    const response = await get('/v1/datasets/ccpi-monthly/rows?fields=period,headline_index&period.gte=2026-01&sort=-period&limit=3')
    expect(response.status).toBe(200)
    const body = (await response.json()) as Json
    expect(body.data).toHaveLength(3)
    expect(Object.keys(body.data[0])).toEqual(['period', 'headline_index'])
    expect(body.data[0].period > body.data[1].period).toBe(true)
    expect(body.meta).toMatchObject({ dataset_id: 'ccpi-monthly', returned: 3, limit: 3, offset: 0, publisher: expect.stringContaining('Census') })
    expect(body.meta.total).toBeGreaterThan(3)
    expect(body.meta.fields.map((field: Json) => field.id)).toEqual(['period', 'headline_index'])
    expect(body.meta.licence.status).toBe('all_rights_reserved')
    expect(body.links.dataset).toBe(`${API}/v1/datasets/ccpi-monthly`)
    const link = response.headers.get('Link')!
    expect(link).toContain('rel="describedby"')
    expect(link).toContain('rel="terms-of-service"')
    const next = (await (await get(new URL(body.links.next).pathname + new URL(body.links.next).search)).json()) as Json
    expect(next.meta.offset).toBe(3)
    expect(next.data[0].period < body.data[2].period).toBe(true)
  })

  test('CSV comes from the suffix, ?format=csv or Accept, and matches the keyless export', async () => {
    const { get } = await ready()
    const query = '?fields=period,headline_index&period.gte=2026-01'
    const suffix = await get(`/v1/datasets/ccpi-monthly/rows.csv${query}&sort=-period&limit=50000`)
    expect(suffix.headers.get('Content-Type')).toBe('text/csv; charset=utf-8')
    const csv = await suffix.text()
    expect(csv.split('\r\n')[0]).toBe('period,headline_index')
    expect(await (await get(`/v1/datasets/ccpi-monthly/rows${query}&sort=-period&limit=50000&format=csv`)).text()).toBe(csv)
    expect(await (await get(`/v1/datasets/ccpi-monthly/rows${query}&sort=-period&limit=50000`, { Accept: 'text/csv' })).text()).toBe(csv)
    const legacyPath = `/api/tables/ccpi-monthly.csv${query}&order_by=-period`
    const legacy = await serveTables(new Request(`https://explore.developing-country.org${legacyPath}`), assetsEnv(), '/api/tables/ccpi-monthly.csv', { cache: null })
    expect(await legacy.text()).toBe(csv)
    expect(suffix.headers.get('X-Total-Count')).toBe(String(csv.trimEnd().split('\r\n').length - 1))
  })

  test('errors are problem details with a stable code and the offending parameter', async () => {
    const { get, kit } = await ready()
    const cases: Array<[string, number, string]> = [
      ['/v1/datasets?colour=red', 400, 'unknown_parameter'],
      ['/v1/datasets?limit=0', 400, 'invalid_parameter'],
      ['/v1/datasets?sort=vibes', 400, 'invalid_parameter'],
      ['/v1/datasets/ccpi-monthly/rows?nope=1', 400, 'unknown_parameter'],
      ['/v1/datasets/ccpi-monthly/rows?order_by=period', 400, 'unknown_parameter'],
      ['/v1/datasets/ccpi-monthly/rows?headline_index.gte=abc', 400, 'invalid_filter'],
      ['/v1/datasets/ccpi-monthly/rows?fields=nope', 400, 'invalid_query'],
      ['/v1/datasets/ccpi-monthly/rows?format=xml', 406, 'not_acceptable'],
      ['/v1/datasets/no-such-table', 404, 'unknown_dataset'],
      ['/v1/nothing/here', 404, 'not_found'],
    ]
    for (const [path, status, code] of cases) {
      const response = await get(path)
      expect(response.status, path).toBe(status)
      const body = await problem(response)
      expect(body.code, path).toBe(code)
      expect(body.type).toBe(`https://explore.developing-country.org/developers/reference#problem-${code}`)
      expect(body.instance).toBe(path.split('?')[0])
    }
    const unknown = (await (await get('/v1/datasets/ccpi-monthly/rows?nope=1')).json()) as Json
    expect(unknown.parameter).toBe('nope')
    expect(unknown.valid_fields).toContain('period')
    const post = await kit.api('/v1/datasets', { method: 'POST' })
    expect(post.status).toBe(405)
    expect(post.headers.get('Allow')).toBe('GET, HEAD, OPTIONS')
  })

  test('ETag, If-None-Match, HEAD and cache headers', async () => {
    const { get, kit } = await ready()
    const first = await get('/v1/datasets/ccpi-monthly/rows?limit=5')
    const etag = first.headers.get('ETag')!
    expect(etag).toMatch(/^"[0-9a-f]{32}"$/)
    expect(first.headers.get('Cache-Control')).toBe('private, max-age=300')
    expect(first.headers.get('Vary')).toContain('Accept')
    expect(first.headers.get('X-Request-Id')).toBeString()
    const again = await get('/v1/datasets/ccpi-monthly/rows?limit=5', { 'If-None-Match': etag })
    expect(again.status).toBe(304)
    expect(await again.text()).toBe('')
    expect((await get('/v1/datasets/ccpi-monthly/rows?limit=6', { 'If-None-Match': etag })).status).toBe(200)
    const key = await (await register(kit, 'other@example.org', 'Other')).key('production')
    const head = await kit.api('/v1/datasets/ccpi-monthly/rows?limit=5', { method: 'HEAD', headers: { Authorization: `Bearer ${key.secret}` } })
    expect(head.status).toBe(200)
    expect(head.headers.get('ETag')).toBe(etag)
    expect(await head.text()).toBe('')
  })
})

// A small JSON Schema check: enough to hold real responses to the published
// document (types, required members, enums, $ref, allOf, anyOf, items).
function violations(schema: JsonObject, value: unknown, root: JsonObject, path = '$'): string[] {
  if (typeof schema.$ref === 'string') {
    const name = schema.$ref.split('/').at(-1)!
    return violations(((root.components as JsonObject).schemas as JsonObject)[name] as JsonObject, value, root, path)
  }
  if (Array.isArray(schema.allOf)) return (schema.allOf as JsonObject[]).flatMap((part) => violations(part, value, root, path))
  if (Array.isArray(schema.anyOf)) {
    return (schema.anyOf as JsonObject[]).some((part) => violations(part, value, root, path).length === 0) ? [] : [`${path}: matches no alternative`]
  }
  const out: string[] = []
  const types = schema.type === undefined ? [] : Array.isArray(schema.type) ? (schema.type as string[]) : [schema.type as string]
  const actual = value === null ? 'null' : Array.isArray(value) ? 'array' : Number.isInteger(value) ? 'integer' : typeof value
  if (types.length && !types.includes(actual) && !(actual === 'integer' && types.includes('number'))) return [`${path}: expected ${types.join('|')}, got ${actual}`]
  if (Array.isArray(schema.enum) && !(schema.enum as unknown[]).includes(value)) out.push(`${path}: ${String(value)} not in enum`)
  if (actual === 'array' && schema.items) (value as unknown[]).forEach((item, index) => out.push(...violations(schema.items as JsonObject, item, root, `${path}[${index}]`)))
  if (actual === 'object') {
    const object = value as Record<string, unknown>
    for (const required of (schema.required as string[] | undefined) ?? []) if (!(required in object)) out.push(`${path}: missing ${required}`)
    for (const [key, sub] of Object.entries((schema.properties as JsonObject | undefined) ?? {})) {
      if (key in object) out.push(...violations(sub as JsonObject, object[key], root, `${path}.${key}`))
    }
  }
  return out
}

describe('OpenAPI document', () => {
  const document = openApiDocument(API)
  const paths = document.paths as Record<string, Json>

  test('describes exactly the routes the gateway serves', () => {
    expect(Object.keys(paths).sort()).toEqual(ROUTES.map((route) => route.path).sort())
    for (const path of Object.keys(paths)) {
      const concrete = path.replace('{id}', 'ccpi-monthly')
      expect(matchRoute(concrete)?.route.path, path).toBe(path)
    }
    expect(matchRoute('/v1/datasets/ccpi-monthly/rows.csv')?.route.id).toBe('datasets.rows_csv')
    expect(matchRoute('/v1/datasets/')?.route.id).toBe('datasets.list')
    const ids = Object.values(paths).map((item) => item.get.operationId)
    expect(new Set(ids).size).toBe(ids.length)
  })

  test('keyed routes document 401, 403 and 429; every problem code is listed', () => {
    for (const route of ROUTES) {
      const responses = paths[route.path]!.get.responses
      if (route.public) expect(paths[route.path]!.get.security).toEqual([])
      else for (const status of ['401', '403', '429']) expect(responses[status], `${route.path} ${status}`).toBeDefined()
    }
    const codes = ((document.components as Json).schemas.Problem.properties.code.enum as string[]).sort()
    expect(codes).toEqual(Object.keys(PROBLEMS).sort())
  })

  test('real responses match their documented schemas, for every dataset', async () => {
    const kit = makeKit({ limits: { production: { limit: 100_000, windowSeconds: 60 }, development: { limit: 1, windowSeconds: 60 } } })
    const key = await (await register(kit)).key('production')
    const check = async (path: string, schemaName: string) => {
      const response = await kit.api(path, bearer(key.secret))
      const body = await response.json()
      expect(response.status, `${path} ${JSON.stringify(body).slice(0, 300)}`).toBe(200)
      expect(violations({ $ref: `#/components/schemas/${schemaName}` }, body, document), path).toEqual([])
    }
    await check('/v1', 'Index')
    await check('/v1/datasets?limit=500', 'DatasetList')
    for (const dataset of catalogue().values()) {
      await check(`/v1/datasets/${dataset.id}`, 'DatasetDetail')
      // Archived tables need a date window; their own test covers them.
      if (dataset.kind === 'table' && !dataset.id.startsWith('electricity-generation-')) await check(`/v1/datasets/${dataset.id}/rows?limit=3`, 'RowList')
    }
    await check('/v1/datasets/ccpi-monthly/aggregate?count=true&max=headline_index', 'RowList')
    await check('/v1/datasets/metro/features?limit=3', 'FeatureCollection')
    await check('/v1/changes?limit=5', 'ChangeList')
    const refused = await kit.api('/v1/datasets')
    expect(violations({ $ref: '#/components/schemas/Problem' }, await refused.json(), document)).toEqual([])
  })
})
