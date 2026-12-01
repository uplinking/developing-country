// developing-country.org data API client. One file, no dependencies.
// Works in Node 18+, Bun, Deno and Cloudflare Workers. Keep your key on a
// server: a key works from a browser only if you list the website on the key.
//
//   import { DevelopingCountry } from './developing-country.mjs'
//   const dc = new DevelopingCountry({ apiKey: process.env.DC_API_KEY })
//   const cpi = await dc.rows('ccpi-monthly', { 'period.gte': '2025-01', sort: 'period' })
//
// Reference: https://explore.developing-country.org/developers/reference

/** An API error. Branch on `code` (stable); `detail` is for people. */
export class DevelopingCountryError extends Error {
  /** @param {{ status: number, code: string, detail: string, request_id?: string }} problem */
  constructor(problem) {
    super(`${problem.code}: ${problem.detail}`)
    this.name = 'DevelopingCountryError'
    this.status = problem.status
    this.code = problem.code
    this.detail = problem.detail
    this.requestId = problem.request_id ?? null
    this.problem = problem
  }
}

export class DevelopingCountry {
  /**
   * @param {object} options
   * @param {string} options.apiKey Your key, dc_live_… or dc_dev_…
   * @param {string} [options.baseUrl]
   * @param {typeof fetch} [options.fetch] Custom fetch, for tests or proxies.
   * @param {number} [options.maxRetries] Retries after a per-minute 429. Default 2.
   */
  constructor({ apiKey, baseUrl = 'https://api.developing-country.org/v1', fetch: fetcher = globalThis.fetch, maxRetries = 2 } = {}) {
    if (!apiKey) throw new Error('DevelopingCountry: apiKey is required. Get one at https://explore.developing-country.org/developers')
    this.apiKey = apiKey
    this.baseUrl = baseUrl.replace(/\/+$/, '')
    this.fetch = fetcher
    this.maxRetries = maxRetries
  }

  /**
   * One request. `path` is relative to the base URL, or a full URL (a `links.next` value).
   * @param {string} path
   * @param {Record<string, string | number | boolean | Array<string | number> | undefined>} [query]
   * @param {{ accept?: string }} [options]
   * @returns {Promise<Response>}
   */
  async request(path, query = {}, { accept = 'application/json' } = {}) {
    const url = new URL(/^https?:/.test(path) ? path : `${this.baseUrl}${path}`)
    // The key is only ever sent to the API it was made for, whatever link is followed.
    if (url.origin !== new URL(this.baseUrl).origin) throw new Error(`DevelopingCountry: refusing to send the API key to ${url.origin}`)
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined) url.searchParams.set(key, Array.isArray(value) ? value.join(',') : String(value))
    }
    for (let attempt = 0; ; attempt++) {
      const response = await this.fetch(url.toString(), { headers: { Authorization: `Bearer ${this.apiKey}`, Accept: accept }, redirect: 'error' })
      if (response.ok) return response
      const problem = await response.json().catch(() => ({ status: response.status, code: 'unknown', detail: response.statusText }))
      // A per-minute limit clears quickly; a spent monthly quota does not, so only the first is retried.
      if (problem.code === 'rate_limited' && attempt < this.maxRetries) {
        await new Promise((resolve) => setTimeout(resolve, Number(response.headers.get('Retry-After') ?? 60) * 1000))
        continue
      }
      throw new DevelopingCountryError(problem)
    }
  }

  /** @returns {Promise<any>} */
  async json(path, query) {
    return (await this.request(path, query)).json()
  }

  /** Every item of a paged list, following `links.next`. */
  async *pages(path, query) {
    let body = await this.json(path, query)
    for (;;) {
      yield* body.data ?? body.features ?? []
      if (!body.links?.next) return
      body = await this.json(body.links.next)
    }
  }

  async all(path, query) {
    const out = []
    for await (const item of this.pages(path, query)) out.push(item)
    return out
  }

  /** The catalogue. Filters: q, kind ('table' | 'spatial'), publisher, licence_status, updated_since. */
  datasets(query = {}) {
    return this.all('/datasets', { limit: 500, ...query })
  }

  /** One dataset: fields, sources, licence, citation, version. */
  async dataset(id) {
    return (await this.json(`/datasets/${encodeURIComponent(id)}`)).data
  }

  /**
   * Every matching row of a table. Filters are field names: { district: 'Colombo', 'year.gte': 2020 }.
   * Also: fields, sort ('-year'), version.
   */
  rows(id, query = {}) {
    return this.all(`/datasets/${encodeURIComponent(id)}/rows`, { limit: 5000, ...query })
  }

  /** One page of rows with `meta` (total, fields, licence, version) and `links`. */
  rowsPage(id, query = {}) {
    return this.json(`/datasets/${encodeURIComponent(id)}/rows`, query)
  }

  /** The same rows as CSV text. */
  async csv(id, query = {}) {
    return (await this.request(`/datasets/${encodeURIComponent(id)}/rows.csv`, { limit: 50000, ...query }, { accept: 'text/csv' })).text()
  }

  /** Grouped totals: { group_by: 'year', sum: 'population', mean: 'density', count: true } plus filters. */
  async aggregate(id, query) {
    return (await this.json(`/datasets/${encodeURIComponent(id)}/aggregate`, query)).data
  }

  /** GeoJSON features: { bbox: [w, s, e, n] } or { near: [lng, lat], radius_km: 5 }, plus property filters. */
  features(id, query = {}) {
    return this.all(`/datasets/${encodeURIComponent(id)}/features`, { limit: 1000, ...query })
  }

  /** Datasets refreshed on or after a day (YYYY-MM-DD), newest first. */
  changes(since) {
    return this.all('/changes', { limit: 500, since })
  }
}
