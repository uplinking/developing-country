import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { makeTableLimiter, serveTables, tableCacheKey, toCsv, listTables, TABLE_BUILD_LIMIT, TABLE_CACHE_CONTROL, type TableLimiter } from './tableExport'
import type { Env } from './types'

const PUBLIC_DIR = fileURLToPath(new URL('../../public', import.meta.url))

function env(): Env {
  return {
    ASSETS: {
      async fetch(request: Request) {
        const path = new URL(request.url).pathname
        try {
          return new Response(readFileSync(`${PUBLIC_DIR}${path}`), { headers: { 'Content-Type': 'application/json' } })
        } catch {
          return new Response('not found', { status: 404 })
        }
      },
    },
  } as unknown as Env
}

function get(path: string): Promise<Response> {
  return serveTables(new Request(`https://explore.developing-country.org${path}`), env(), new URL(`https://x${path}`).pathname)
}

function parseCsv(text: string): string[][] {
  return text.trimEnd().split('\r\n').map((line) => line.split(','))
}

describe('table export', () => {
  test('lists every Indicator Table with CSV and metadata URLs', () => {
    const { tables, count } = listTables()
    expect(count).toBe(tables.length)
    expect(count).toBeGreaterThanOrEqual(100)
    const ccpi = tables.find((table) => table.dataset_id === 'ccpi-monthly')!
    expect(ccpi.csv_url).toBe('https://explore.developing-country.org/api/tables/ccpi-monthly.csv')
    expect(ccpi.reuse?.status).toBe('all_rights_reserved')
  })

  test('serves the whole table as CSV with tidy headers and provenance headers', async () => {
    const response = await get('/api/tables/ccpi-monthly.csv')
    expect(response.status).toBe(200)
    expect(response.headers.get('Content-Type')).toBe('text/csv; charset=utf-8')
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe('*')
    expect(response.headers.get('Link')).toContain('rel="describedby"')
    expect(response.headers.get('Link')).toContain('https://www.statistics.gov.lk/')
    expect(response.headers.get('X-Licence-Status')).toBe('all_rights_reserved')
    const rows = parseCsv(await response.text())
    const table = JSON.parse(readFileSync(`${PUBLIC_DIR}/data/ccpi-monthly.json`, 'utf8'))
    expect(rows[0]).toEqual(table.fields.map((field: { id: string }) => field.id))
    expect(rows.length - 1).toBe(table.rows.length)
    expect(response.headers.get('X-Row-Count')).toBe(String(table.rows.length))
  })

  test('filters, subsets and sorts through URL parameters', async () => {
    const response = await get('/api/tables/ccpi-monthly.csv?fields=period,headline_index&period.gte=2026-01&order_by=-period')
    expect(response.status).toBe(200)
    const rows = parseCsv(await response.text())
    expect(rows[0]).toEqual(['period', 'headline_index'])
    expect(rows[1]![0]! > rows[2]![0]!).toBe(true)
    expect(rows.slice(1).every((row) => row[0]! >= '2026-01')).toBe(true)
  })

  test('rejects an unknown parameter with the valid field ids', async () => {
    const response = await get('/api/tables/ccpi-monthly.csv?year=2024')
    expect(response.status).toBe(400)
    const body = await response.json() as { error: string; valid_fields: string[] }
    expect(body.error).toBe('unknown_parameter')
    expect(body.valid_fields).toContain('period')
  })

  test('metadata sidecar carries fields, sources, reuse terms and a citation', async () => {
    const response = await get('/api/tables/ccpi-monthly')
    expect(response.status).toBe(200)
    const body = await response.json() as Record<string, unknown>
    expect(body.csv_url).toBe('https://explore.developing-country.org/api/tables/ccpi-monthly.csv')
    expect((body.reuse as { terms_url: string }).terms_url).toBe('https://www.statistics.gov.lk/')
    expect(String(body.citation)).toContain('Department of Census and Statistics, Sri Lanka')
    expect((body.fields as unknown[]).length).toBeGreaterThan(1)
    expect((body.sources as unknown[]).length).toBeGreaterThan(0)
  })

  test('every listed table exports as CSV', async () => {
    const failures: string[] = []
    for (const table of listTables().tables) {
      const response = await get(`/api/tables/${table.dataset_id}.csv`)
      if (response.status !== 200) failures.push(`${table.dataset_id}: ${response.status} ${await response.text()}`)
    }
    expect(failures).toEqual([])
  })

  test('unknown table is a 404 pointing at the list', async () => {
    const response = await get('/api/tables/no-such-table.csv')
    expect(response.status).toBe(404)
  })

  test('quotes cells that need it and leaves null empty', () => {
    const csv = toCsv(
      [{ id: 'a', role: 'dimension', type: 'string', label: 'A' }, { id: 'b', role: 'measure', type: 'number', label: 'B' }],
      [{ a: 'Colombo, Western', b: null }, { a: 'say "hi"', b: 2 }],
    )
    expect(csv).toBe('a,b\r\n"Colombo, Western",\r\n"say ""hi""",2\r\n')
  })
})

describe('table export edge cache', () => {
  function memoryCache() {
    const store = new Map<string, Response>()
    return {
      store,
      async match(key: Request) {
        return store.get(key.url)?.clone()
      },
      async put(key: Request, response: Response) {
        store.set(key.url, response)
      },
    }
  }

  function cachedGet(path: string, cache: ReturnType<typeof memoryCache>, method = 'GET') {
    const request = new Request(`https://explore.developing-country.org${path}`, { method })
    return serveTables(request, env(), new URL(`https://x${path}`).pathname, { cache })
  }

  test('keys the same filters in any order to one entry', () => {
    const a = tableCacheKey(new URL('https://e.org/api/tables/x.csv?year=2020&district=Colombo'), '/api/tables/x.csv/')
    const b = tableCacheKey(new URL('https://e.org/api/tables/x.csv?district=Colombo&year=2020'), '/api/tables/x.csv')
    expect(a).toBe(b)
    expect(a).toBe('https://e.org/api/tables/x.csv?district=Colombo&year=2020')
  })

  test('stores a CSV once and answers the repeat from the cache', async () => {
    const cache = memoryCache()
    const first = await cachedGet('/api/tables/ccpi-monthly.csv', cache)
    expect(first.status).toBe(200)
    expect(first.headers.get('Cache-Control')).toBe(TABLE_CACHE_CONTROL)
    expect(cache.store.size).toBe(1)
    const body = await first.text()

    const env404 = { ASSETS: { fetch: async () => new Response('gone', { status: 404 }) } } as unknown as Env
    const repeat = await serveTables(new Request('https://explore.developing-country.org/api/tables/ccpi-monthly.csv'), env404, '/api/tables/ccpi-monthly.csv', { cache })
    expect(repeat.status).toBe(200)
    expect(await repeat.text()).toBe(body)
  })

  test('HEAD shares the GET entry and has no body', async () => {
    const cache = memoryCache()
    const head = await cachedGet('/api/tables/ccpi-monthly.csv', cache, 'HEAD')
    expect(head.status).toBe(200)
    expect(head.headers.get('X-Row-Count')).not.toBeNull()
    expect(await head.text()).toBe('')
    expect(cache.store.size).toBe(1)
    expect((await cachedGet('/api/tables/ccpi-monthly.csv', cache)).headers.get('Content-Type')).toContain('text/csv')
  })

  test('does not store errors', async () => {
    const cache = memoryCache()
    expect((await cachedGet('/api/tables/no-such-table.csv', cache)).status).toBe(404)
    expect((await cachedGet('/api/tables/ccpi-monthly.csv?not_a_field=1', cache)).status).toBe(400)
    expect(cache.store.size).toBe(0)
  })
})

describe('table export rate limit', () => {
  function memoryCache() {
    const store = new Map<string, Response>()
    return {
      store,
      async match(key: Request) {
        return store.get(key.url)?.clone()
      },
      async put(key: Request, response: Response) {
        store.set(key.url, response)
      },
    }
  }

  function limitedGet(path: string, limiter: TableLimiter, cache = memoryCache(), address = '203.0.113.7') {
    const request = new Request(`https://explore.developing-country.org${path}`, { headers: { 'CF-Connecting-IP': address } })
    return serveTables(request, env(), new URL(`https://x${path}`).pathname, { cache, limiter })
  }

  test('refuses an address past the limit with 429, Retry-After and CORS', async () => {
    const limiter = makeTableLimiter(undefined, () => 0)
    for (let i = 0; i < TABLE_BUILD_LIMIT.limit; i++) expect(await limiter('203.0.113.7')).toBe(true)
    const refused = await limitedGet('/api/tables/ccpi-monthly.csv', limiter)
    expect(refused.status).toBe(429)
    expect(refused.headers.get('Retry-After')).toBe(String(TABLE_BUILD_LIMIT.windowSeconds))
    expect(refused.headers.get('Access-Control-Allow-Origin')).toBe('*')
    expect(refused.headers.get('Cache-Control')).toBe('no-store')
    expect((await refused.json()).error).toBe('rate_limited')
  })

  test('counts each address on its own and resets each window', async () => {
    let clock = 0
    const limiter = makeTableLimiter(undefined, () => clock)
    for (let i = 0; i < TABLE_BUILD_LIMIT.limit; i++) await limiter('a')
    expect(await limiter('a')).toBe(false)
    expect(await limiter('b')).toBe(true)
    clock = TABLE_BUILD_LIMIT.windowSeconds * 1000
    expect(await limiter('a')).toBe(true)
  })

  test('serves a cached table even to a limited address', async () => {
    const cache = memoryCache()
    const open = makeTableLimiter(undefined, () => 0)
    expect((await limitedGet('/api/tables/ccpi-monthly.csv', open, cache)).status).toBe(200)
    const exhausted: TableLimiter = async () => false
    const repeat = await limitedGet('/api/tables/ccpi-monthly.csv', exhausted, cache)
    expect(repeat.status).toBe(200)
    expect(repeat.headers.get('Content-Type')).toContain('text/csv')
    expect((await limitedGet('/api/tables/ccpi-monthly.csv?year.gte=2024', exhausted, cache)).status).toBe(429)
  })

  test('asks the binding after its own counter, and lets the call through if the binding fails', async () => {
    const keys: string[] = []
    const refusing = makeTableLimiter({ limit: async ({ key }) => (keys.push(key), { success: false }) }, () => 0)
    expect(await refusing('a')).toBe(false)
    expect(keys).toEqual(['a'])
    const broken = makeTableLimiter({ limit: async () => { throw new Error('down') } }, () => 0)
    expect(await broken('a')).toBe(true)
  })

  test('wrangler.jsonc binds the same limit', () => {
    const config = readFileSync(fileURLToPath(new URL('../../wrangler.jsonc', import.meta.url)), 'utf8')
    const line = config.split('\n').find((text) => text.includes('"TABLES_RATE"'))
    expect(line).toContain(`"limit": ${TABLE_BUILD_LIMIT.limit}`)
    expect(line).toContain(`"period": ${TABLE_BUILD_LIMIT.windowSeconds}`)
  })
})

describe('explorer robots.txt', () => {
  test('keeps crawlers off the table export API but not the listing', () => {
    const robots = readFileSync(`${PUBLIC_DIR}/robots.txt`, 'utf8')
    expect(robots).toContain('Disallow: /api/tables/\n')
    expect(robots).not.toMatch(/Disallow: \/api\/tables$/m)
  })
})
