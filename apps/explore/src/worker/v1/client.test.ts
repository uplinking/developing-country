// The JavaScript client in clients/, run against the real gateway.
import { describe, expect, test } from 'bun:test'
// @ts-expect-error a plain .mjs module with JSDoc types
import { DevelopingCountry, DevelopingCountryError } from '../../../../../clients/javascript/developing-country.mjs'
import { API, makeKit, register } from '../testing/developerKit'

async function client(options: { limits?: Parameters<typeof makeKit>[0] } = {}) {
  const kit = makeKit(options.limits)
  const key = await (await register(kit)).key('production')
  const calls: string[] = []
  const fetcher = (url: string, init: RequestInit) => {
    calls.push(url)
    return kit.api(url.replace(API, ''), init)
  }
  return { kit, calls, dc: new DevelopingCountry({ apiKey: key.secret, baseUrl: `${API}/v1`, fetch: fetcher }) }
}

describe('JavaScript client', () => {
  test('lists datasets, describes one, and follows paging for rows', async () => {
    const { dc, calls } = await client()
    const datasets = await dc.datasets({ kind: 'table' })
    expect(datasets.length).toBeGreaterThan(100)
    expect((await dc.dataset('ccpi-monthly')).fields.length).toBeGreaterThan(2)

    calls.length = 0
    const rows = await dc.rows('ccpi-monthly', { limit: 20, fields: ['period', 'headline_index'], sort: '-period' })
    const page = await dc.rowsPage('ccpi-monthly', { limit: 1 })
    expect(rows).toHaveLength(page.meta.total)
    expect(calls.length).toBeGreaterThan(2)
    expect(Object.keys(rows[0])).toEqual(['period', 'headline_index'])
    expect((await dc.csv('ccpi-monthly', { fields: 'period', limit: 2 })).split('\r\n')[0]).toBe('period')
  })

  test('aggregate, features and changes', async () => {
    const { dc } = await client()
    expect((await dc.aggregate('ccpi-monthly', { count: true }))[0].count).toBeGreaterThan(10)
    const nearby = await dc.features('metro', { near: [79.85, 6.93], radius_km: 3, geometry: false })
    expect(nearby.length).toBeGreaterThan(0)
    expect(nearby[0].properties.distance_km).toBeLessThanOrEqual(3)
    expect((await dc.changes())[0]).toHaveProperty('version')
  })

  test('errors carry the stable code and the request id', async () => {
    const { dc } = await client()
    const error = await dc.rows('no-such-table').catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(DevelopingCountryError)
    expect(error).toMatchObject({ status: 404, code: 'unknown_dataset', requestId: expect.any(String) })
    expect(() => new DevelopingCountry({})).toThrow('apiKey is required')
    // A link to another host never receives the key.
    await expect(dc.json('https://evil.example/v1/datasets')).rejects.toThrow('refusing to send the API key')
  })
})
