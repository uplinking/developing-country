// Aggregation, spatial features, the changes list and feed, changelog, health and deprecation.
import { describe, expect, test } from 'bun:test'
import { API, bearer, makeKit, register } from '../testing/developerKit'
import { catalogue } from './datasets'
import { CHANGELOG } from './extras'
import { ROUTES, deprecationHeaders, openApiDocument } from './routes'

type Json = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any

async function ready() {
  const kit = makeKit()
  const key = await (await register(kit)).key('production')
  return { kit, get: (path: string) => kit.api(path, bearer(key.secret)) }
}

describe('aggregate', () => {
  test('groups, counts and averages with the rows filters, and names its output columns', async () => {
    const { get } = await ready()
    const response = await get('/v1/datasets/ccpi-monthly/aggregate?count=true&mean=headline_index&max=headline_index&period.gte=2025-01')
    expect(response.status).toBe(200)
    const body = (await response.json()) as Json
    expect(body.data).toHaveLength(1)
    expect(Object.keys(body.data[0])).toEqual(['count', 'mean_headline_index', 'max_headline_index'])
    expect(body.meta.fields.map((field: Json) => field.id)).toEqual(['count', 'mean_headline_index', 'max_headline_index'])
    const rows = (await (await get('/v1/datasets/ccpi-monthly/rows?period.gte=2025-01&fields=headline_index&limit=50000')).json()) as Json
    expect(body.data[0].count).toBe(rows.meta.total)
    expect(body.data[0].max_headline_index).toBe(Math.max(...rows.data.map((row: Json) => row.headline_index)))
    expect(body.meta.licence.status).toBe('all_rights_reserved')
  })

  test('group_by returns one row per group and can be sorted', async () => {
    const { get } = await ready()
    const detail = (await (await get('/v1/datasets/population-estimates-district')).json()) as Json
    const dimension = detail.data.fields.find((field: Json) => field.role === 'dimension' && field.id === 'year') ?? detail.data.fields.find((field: Json) => field.role === 'dimension')
    const body = (await (await get(`/v1/datasets/population-estimates-district/aggregate?group_by=${dimension.id}&count=true&sort=-${dimension.id}`)).json()) as Json
    expect(body.data.length).toBeGreaterThan(1)
    const groups = body.data.map((row: Json) => row[dimension.id])
    expect(new Set(groups).size).toBe(groups.length)
    expect(groups).toEqual([...groups].sort().reverse())
  })

  test('bad requests are problems', async () => {
    const { get } = await ready()
    for (const [path, status, code] of [
      ['/v1/datasets/ccpi-monthly/aggregate', 400, 'invalid_parameter'],
      ['/v1/datasets/ccpi-monthly/aggregate?sum=nope', 400, 'invalid_query'],
      ['/v1/datasets/ccpi-monthly/aggregate?count=true&nope=1', 400, 'unknown_parameter'],
      ['/v1/datasets/ccpi-monthly/aggregate?count=true&group_by=headline_index', 400, 'invalid_query'],
      ['/v1/datasets/metro/aggregate?count=true', 404, 'not_a_table'],
    ] as Array<[string, number, string]>) {
      const response = await get(path)
      expect(response.status, path).toBe(status)
      expect(((await response.json()) as Json).code, path).toBe(code)
    }
  })
})

describe('features', () => {
  test('returns GeoJSON, filters by bounding box and pages', async () => {
    const { get } = await ready()
    const all = await get('/v1/datasets/metro/features?limit=5')
    expect(all.status).toBe(200)
    expect(all.headers.get('Content-Type')).toBe('application/geo+json; charset=utf-8')
    const body = (await all.json()) as Json
    expect(body.type).toBe('FeatureCollection')
    expect(body.features).toHaveLength(5)
    expect(body.features[0]).toMatchObject({ type: 'Feature', geometry: { type: expect.any(String) } })
    expect(body.meta).toMatchObject({ dataset_id: 'metro', returned: 5, limit: 5, offset: 0 })
    expect(body.links.next).toContain('offset=5')

    // A box around Colombo keeps some features and not all; a box in the ocean keeps none.
    const colombo = (await (await get('/v1/datasets/metro/features?bbox=79.8,6.85,79.95,7.0&limit=1000')).json()) as Json
    expect(colombo.meta.total).toBeGreaterThan(0)
    expect(colombo.meta.total).toBeLessThanOrEqual(body.meta.total)
    expect(((await (await get('/v1/datasets/metro/features?bbox=60,0,61,1')).json()) as Json).meta.total).toBe(0)
  })

  test('sorts by distance from a point, and can leave the shapes out', async () => {
    const { get } = await ready()
    const near = (await (await get('/v1/datasets/metro/features?near=79.85,6.93&radius_km=5&limit=20&geometry=false')).json()) as Json
    expect(near.features.length).toBeGreaterThan(0)
    const distances = near.features.map((feature: Json) => feature.properties.distance_km)
    expect(distances).toEqual([...distances].sort((a: number, b: number) => a - b))
    expect(Math.max(...distances)).toBeLessThanOrEqual(5)
    expect(near.features[0].geometry).toBeNull()
  })

  test('filters by property and rejects unknown ones; tables and tiles-only datasets have no features', async () => {
    const { get } = await ready()
    const sample = (await (await get('/v1/datasets/metro/features?limit=1')).json()) as Json
    const [property, value] = Object.entries(sample.features[0].properties).find(([, v]) => typeof v === 'string' && v !== '')!
    const filtered = (await (await get(`/v1/datasets/metro/features?${property}=${encodeURIComponent(String(value))}&fields=${property}&limit=1000`)).json()) as Json
    expect(filtered.meta.total).toBeGreaterThan(0)
    expect(filtered.features.every((feature: Json) => feature.properties[property] === value && Object.keys(feature.properties).length === 1)).toBe(true)

    const unknown = await get('/v1/datasets/metro/features?colour=red')
    expect(unknown.status).toBe(400)
    expect(((await unknown.json()) as Json).valid_properties).toContain(property)
    for (const path of ['/v1/datasets/metro/features?bbox=1,2,3', '/v1/datasets/metro/features?radius_km=5', '/v1/datasets/metro/features?layer=nope']) {
      expect((await get(path)).status, path).toBe(400)
    }
    const table = await get('/v1/datasets/ccpi-monthly/features')
    expect(table.status).toBe(404)
    expect(((await table.json()) as Json).code).toBe('no_features')
  })

  test('every dataset that advertises features can be read', async () => {
    const kit = makeKit({ limits: { production: { limit: 100_000, windowSeconds: 60 }, development: { limit: 1, windowSeconds: 60 } } })
    const key = await (await register(kit)).key('production')
    const spatial = [...catalogue().values()].filter((dataset) => dataset.layers.length)
    expect(spatial.length).toBeGreaterThan(5)
    for (const dataset of spatial) {
      for (const layer of dataset.layers) {
        const response = await kit.api(`/v1/datasets/${dataset.id}/features?limit=2&layer=${layer.id}`, bearer(key.secret))
        expect(response.status, `${dataset.id}/${layer.id}`).toBe(200)
      }
    }
  })
})

describe('changes', () => {
  test('every dataset carries a version; the changes list is newest first and filters by day', async () => {
    const { get } = await ready()
    const detail = (await (await get('/v1/datasets/ccpi-monthly')).json()) as Json
    expect(detail.data.version).toMatch(/^sha256:[0-9a-f]{64}$/)
    const rows = (await (await get('/v1/datasets/ccpi-monthly/rows?limit=1')).json()) as Json
    expect(rows.meta.version).toBe(detail.data.version)

    const all = (await (await get('/v1/changes?limit=500')).json()) as Json
    expect(all.meta.total).toBeGreaterThan(100)
    const days = all.data.map((change: Json) => change.refreshed_at)
    expect(days).toEqual([...days].sort().reverse())
    const cutoff = days[Math.floor(days.length / 2)]
    const recent = (await (await get(`/v1/changes?since=${cutoff}&limit=500`)).json()) as Json
    expect(recent.meta.total).toBeLessThan(all.meta.total)
    expect(recent.data.every((change: Json) => change.refreshed_at >= cutoff)).toBe(true)
    expect(recent.data[0].links.dataset).toBe(`${API}/v1/datasets/${recent.data[0].id}`)
    expect((await get('/v1/changes?since=yesterday')).status).toBe(400)
    const since = (await (await get(`/v1/datasets?updated_since=${cutoff}&limit=500`)).json()) as Json
    expect(since.data.every((row: Json) => row.refreshed_at >= cutoff)).toBe(true)
  })

  test('the Atom feed, changelog and health check need no key', async () => {
    const kit = makeKit()
    const feed = await kit.api('/v1/changes.atom')
    expect(feed.status).toBe(200)
    expect(feed.headers.get('Content-Type')).toBe('application/atom+xml; charset=utf-8')
    const xml = await feed.text()
    expect(xml).toStartWith('<?xml version="1.0" encoding="utf-8"?>')
    expect(xml.match(/<entry>/g)!.length).toBeGreaterThan(10)
    expect(xml).not.toMatch(/&(?!#\d+;)/)

    // A dataset withheld from everyone is not announced in the keyless feed.
    const listed = /datasets\/([a-z0-9-]+)#/.exec(xml)![1]!
    await kit.portal.rules.set({ datasetId: listed, orgId: '', reason: 'Withdrawn', createdBy: 'owner', createdAt: '2026-12-01' })
    expect(await (await kit.api('/v1/changes.atom')).text()).not.toContain(`datasets/${listed}#`)

    const changelog = (await (await kit.api('/v1/changelog')).json()) as Json
    expect(changelog.data).toEqual(CHANGELOG)
    const dates = CHANGELOG.map((entry) => entry.date)
    expect(dates).toEqual([...dates].sort().reverse())

    const health = await kit.api('/v1/health')
    expect(health.status).toBe(200)
    expect(await health.json()).toMatchObject({ status: 'ok', checks: { database: 'ok', datasets: 'ok' } })
    // The answer is kept for fifteen seconds, so a monitor polling hard costs nothing.
    kit.gateway.databaseUp = async () => { throw new Error('down') }
    expect((await kit.api('/v1/health')).status).toBe(200)
    kit.clock.now += 16_000
    const degraded = await kit.api('/v1/health')
    expect(degraded.status).toBe(503)
    expect(((await degraded.json()) as Json).checks.database).toBe('failing')
  })
})

describe('deprecation', () => {
  test('a deprecated route announces it in headers and in the OpenAPI document', () => {
    expect(deprecationHeaders({})).toEqual({})
    const headers = deprecationHeaders({ deprecated: { since: '2027-01-01', sunset: '2027-07-01', successor: `${API}/v2/datasets` } })
    expect(headers.Deprecation).toBe(`@${Date.parse('2027-01-01') / 1000}`)
    expect(headers.Sunset).toBe('Thu, 01 Jul 2027 00:00:00 GMT')
    expect(headers.Link).toBe(`<${API}/v2/datasets>; rel="successor-version"`)
    // Nothing is deprecated today; the document says so route by route.
    const paths = openApiDocument(API).paths as Json
    for (const route of ROUTES) expect(Boolean(paths[route.path].get.deprecated)).toBe(Boolean(route.deprecated))
  })
})
