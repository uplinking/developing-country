// The /v1 gateway: CORS, key check, origin check, rate limit, dispatch, ETag,
// metering. It receives ports, never `env`, so the whole pipeline runs in tests
// against in-memory adapters.
//
// Order matters for cost: nothing touches the key directory until a
// well-formed key is presented, and nothing reads a dataset until the key is
// admitted. Metering runs after the response is built, off the request path.

import { hashKey, keyFromRequest, sameHash } from '../developer/keys'
import type { ApiCall, CallLimiter, CallRecorder, KeyDirectory, KeyGrant, QuotaNotifier } from '../developer/ports'
import { catalogue, type CoreResponse, type SpatialData, type TableData } from './datasets'
import { CHANGELOG, changesFeed } from './extras'
import { PROBLEM_CONTENT_TYPE, Problem, problemBody, problemFromError } from './problem'
import { AGENT_GUIDE_PATHS, agentGuide } from './agentGuide'
import { API_VERSION, DOCS_PATH, OPENAPI_PATH, deprecationHeaders, matchRoute, openApiDocument } from './routes'

export interface GatewayPorts {
  keys: KeyDirectory
  limiter: CallLimiter
  recorder: CallRecorder
  tables: TableData
  spatial: SpatialData
  quota: QuotaNotifier
  /** True when the database answers; used only by /v1/health. */
  databaseUp: () => Promise<boolean>
  /** Dataset ids withheld from everyone, for the keyless feed. */
  withheldFromEveryone: () => Promise<ReadonlySet<string>>
  /** Public API base to advertise (OpenAPI `servers`, problem `type`). Defaults to the origin the caller used. */
  publicOrigin?: string
  now: () => number
  /** Runs work after the response is sent (ctx.waitUntil). */
  defer: (work: Promise<void>) => void
}

const ALLOW_HEADERS = 'Authorization, X-API-Key, Accept, If-None-Match'
const EXPOSE_HEADERS =
  'ETag, Link, Retry-After, RateLimit-Policy, RateLimit, X-RateLimit-Limit, X-RateLimit-Remaining, X-Quota-Limit, X-Quota-Used, Deprecation, Sunset, X-Request-Id, X-Total-Count, X-Licence-Status, X-Dataset-Version, Content-Disposition'
/** Private: the response carries per-key headers. Five minutes matches the table export. */
const DATA_CACHE_CONTROL = 'private, max-age=300'

/**
 * The developer portal that goes with an API origin: api.example.org pairs
 * with explore.example.org; any other host (local dev, the explorer's own
 * /v1 alias) serves both itself.
 */
export function portalOrigin(apiOrigin: string): string {
  const url = new URL(apiOrigin)
  if (url.hostname.startsWith('api.')) url.hostname = `explore.${url.hostname.slice(4)}`
  return url.origin
}

export function referenceUrl(apiOrigin: string): string {
  return `${portalOrigin(apiOrigin)}/developers/reference`
}

// A settled value only, never a promise in flight (see adapters.ts).
let healthMemo: { at: number; database: boolean; datasets: boolean } | null = null

/** Tests reset the health memo between cases. */
export function resetHealthMemo(): void {
  healthMemo = null
}

function requestId(request: Request): string {
  return request.headers.get('cf-ray') ?? crypto.randomUUID()
}

async function etagOf(body: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(body))
  const hex = [...new Uint8Array(digest).slice(0, 16)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
  return `"${hex}"`
}

function etagMatches(header: string | null, etag: string): boolean {
  if (!header) return false
  if (header.trim() === '*') return true
  return header.split(',').some((candidate) => candidate.trim().replace(/^W\//, '') === etag)
}

/** Why a presented key is refused, or null when it may be used. */
function refusal(grant: KeyGrant, now: number): Problem | null {
  const portal = 'Manage keys at https://explore.developing-country.org/developers.'
  if (grant.status === 'revoked') return new Problem('revoked_api_key', `This key was revoked. ${portal}`)
  if (grant.expiresAt && Date.parse(grant.expiresAt) <= now) {
    return new Problem('expired_api_key', `This key was rotated and its grace period has ended. Use the replacement key. ${portal}`)
  }
  if (grant.status === 'suspended') return new Problem('suspended', 'This key has been suspended. Write to team@developing-country.org.')
  if (grant.orgStatus === 'suspended') return new Problem('suspended', 'This organisation has been suspended. Write to team@developing-country.org.')
  return null
}

export async function handleV1(request: Request, ports: GatewayPorts): Promise<Response> {
  const url = new URL(request.url)
  const origin = url.origin
  const started = ports.now()
  const id = requestId(request)
  const browserOrigin = request.headers.get('origin')
  const docs = referenceUrl(ports.publicOrigin ?? origin)

  const headers = new Headers({ 'X-Request-Id': id, 'Access-Control-Expose-Headers': EXPOSE_HEADERS })
  headers.append('Vary', 'Origin')
  headers.append('Vary', 'Accept')

  // A preflight carries no key, so it cannot be decided per key. It is always
  // answered; the real request is then refused unless the key lists the origin.
  if (request.method === 'OPTIONS') {
    headers.set('Access-Control-Allow-Origin', browserOrigin ?? '*')
    headers.set('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS')
    headers.set('Access-Control-Allow-Headers', ALLOW_HEADERS)
    headers.set('Access-Control-Max-Age', '86400')
    return new Response(null, { status: 204, headers })
  }

  let grant: KeyGrant | null = null
  let endpoint = 'unmatched'
  let dataset = ''
  let code = ''
  // The caller's address, for the keyless limit only. It is never stored.
  const address = request.headers.get('cf-connecting-ip') ?? 'unknown'

  const finish = (response: Response): Response => {
    const call: ApiCall = {
      keyId: grant?.keyId ?? '',
      orgId: grant?.orgId ?? '',
      environmentId: grant?.environmentId ?? '',
      kind: grant?.kind ?? '',
      endpoint,
      dataset,
      status: response.status,
      at: started,
      ms: ports.now() - started,
      requestId: id,
      path: `${url.pathname}${url.search}`,
      code,
    }
    // Metering must never fail or delay a response.
    ports.defer(ports.recorder.record(call).catch((error: unknown) => console.error('api_meter_failed', error)))
    if (request.method === 'HEAD') return new Response(null, { status: response.status, headers: response.headers })
    return response
  }

  const fail = (problem: Problem): Response => {
    code = problem.code
    const out = new Headers(headers)
    out.set('Content-Type', PROBLEM_CONTENT_TYPE)
    out.set('Cache-Control', 'no-store')
    // A problem holds nothing secret, so a web page may always read why it was refused.
    if (!out.has('Access-Control-Allow-Origin')) out.set('Access-Control-Allow-Origin', browserOrigin ?? '*')
    if (problem.status === 401) out.set('WWW-Authenticate', `Bearer realm="developing-country.org data API", error="invalid_token"`)
    if (problem.code === 'method_not_allowed') out.set('Allow', 'GET, HEAD, OPTIONS')
    if (typeof problem.extras.retry_after === 'number') out.set('Retry-After', String(problem.extras.retry_after))
    return finish(new Response(JSON.stringify(problemBody(problem, { docs, instance: url.pathname, requestId: id })), { status: problem.status, headers: out }))
  }

  /** A call without a usable key: answer its 401, unless that address is sending too many. */
  const failKeyless = async (problem: Problem): Promise<Response> => {
    const admission = await ports.limiter.admitAnonymous(address)
    if (admission.allowed) return fail(problem)
    return fail(
      new Problem('rate_limited', `Too many calls without a valid key from this address. Wait ${admission.windowSeconds} seconds, and send a key.`, {
        limit: admission.limit,
        window_seconds: admission.windowSeconds,
        retry_after: admission.windowSeconds,
      }),
    )
  }

  if (request.method !== 'GET' && request.method !== 'HEAD') {
    headers.set('Access-Control-Allow-Origin', '*')
    return fail(new Problem('method_not_allowed', 'The data API is read-only: use GET.'))
  }

  // Reference documents: public, same for everyone. The rendered reference is
  // a portal page, so /v1/docs is a stable address that redirects to it.
  const path = url.pathname.replace(/\/+$/, '') || '/'
  if (path === DOCS_PATH) {
    endpoint = 'docs'
    headers.set('Location', docs)
    headers.set('Cache-Control', 'public, max-age=300')
    return finish(new Response(null, { status: 302, headers }))
  }
  if (path === OPENAPI_PATH) {
    endpoint = 'openapi'
    headers.set('Access-Control-Allow-Origin', '*')
    headers.set('Cache-Control', 'public, max-age=300')
    headers.set('Content-Type', 'application/json; charset=utf-8')
    return finish(new Response(JSON.stringify(openApiDocument(ports.publicOrigin ?? origin)), { status: 200, headers }))
  }

  if (path === '/v1/changelog') {
    endpoint = 'changelog'
    headers.set('Access-Control-Allow-Origin', '*')
    headers.set('Cache-Control', 'public, max-age=300')
    headers.set('Content-Type', 'application/json; charset=utf-8')
    return finish(new Response(JSON.stringify({ data: CHANGELOG, meta: { version: API_VERSION } }), { status: 200, headers }))
  }
  if (path === '/v1/changes.atom') {
    endpoint = 'changes_feed'
    headers.set('Access-Control-Allow-Origin', '*')
    headers.set('Cache-Control', 'public, max-age=900')
    headers.set('Content-Type', 'application/atom+xml; charset=utf-8')
    return finish(new Response(changesFeed(ports.publicOrigin ?? origin, await ports.withheldFromEveryone().catch(() => new Set<string>())), { status: 200, headers }))
  }
  if (path === '/v1/health') {
    endpoint = 'health'
    // What an outside monitor should poll: the database, and one real dataset
    // read. The answer is kept for fifteen seconds per isolate, so polling it
    // hard costs nothing.
    if (!healthMemo || started - healthMemo.at > 15_000) {
      const [database, datasets] = await Promise.all([
        ports.databaseUp().catch(() => false),
        ports.tables.read('ccpi-monthly', new URLSearchParams({ fields: 'period' })).then((table) => table.result.total_count > 0, () => false),
      ])
      healthMemo = { at: started, database, datasets }
    }
    const { database, datasets } = healthMemo
    const ok = database && datasets
    headers.set('Access-Control-Allow-Origin', '*')
    headers.set('Cache-Control', 'no-store')
    headers.set('Content-Type', 'application/json; charset=utf-8')
    return finish(new Response(JSON.stringify({ status: ok ? 'ok' : 'degraded', checks: { database: database ? 'ok' : 'failing', datasets: datasets ? 'ok' : 'failing' }, version: API_VERSION }), { status: ok ? 200 : 503, headers }))
  }

  // The same reference as one Markdown page, for AI coding agents.
  if (AGENT_GUIDE_PATHS.includes(path)) {
    endpoint = 'agent_guide'
    const guide = agentGuide(ports.publicOrigin ?? origin)
    const etag = await etagOf(guide)
    headers.set('Access-Control-Allow-Origin', '*')
    headers.set('Cache-Control', 'public, max-age=300')
    headers.set('ETag', etag)
    if (etagMatches(request.headers.get('if-none-match'), etag)) return finish(new Response(null, { status: 304, headers }))
    // text/plain for llms.txt so every client and browser shows it; Markdown otherwise.
    headers.set('Content-Type', path.endsWith('.txt') ? 'text/plain; charset=utf-8' : 'text/markdown; charset=utf-8')
    return finish(new Response(guide, { status: 200, headers }))
  }

  const match = matchRoute(url.pathname)
  if (!match) {
    headers.set('Access-Control-Allow-Origin', '*')
    return fail(new Problem('not_found', `There is no ${url.pathname} in this API. See ${docs}.`))
  }
  endpoint = match.route.id
  // Only a real dataset id is metered: a caller cannot mint counter rows by inventing ids.
  dataset = match.params.id && catalogue().has(match.params.id) ? match.params.id : ''

  if (match.route.public) {
    headers.set('Access-Control-Allow-Origin', '*')
  } else {
    const presented = keyFromRequest(request.headers)
    if (presented === 'missing') {
      return failKeyless(new Problem('missing_api_key', 'Send your key as `Authorization: Bearer dc_live_…`. Keys are free: https://explore.developing-country.org/developers'))
    }
    if (presented === 'malformed') {
      return failKeyless(new Problem('invalid_api_key', 'That is not shaped like a developing-country.org key (dc_live_… or dc_dev_…).'))
    }
    let found: KeyGrant | null
    try {
      found = await ports.keys.findGrant(presented.keyId)
    } catch (error) {
      console.error('api_key_lookup_failed', id, error)
      return fail(new Problem('internal_error', 'The key could not be checked just now. Try again shortly.'))
    }
    if (!found || found.kind !== presented.kind || !sameHash(found.secretHash, await hashKey(presented.full))) {
      return failKeyless(new Problem('invalid_api_key', 'No key matches. Check that the whole key was copied.'))
    }
    grant = found

    // The limit comes before every other check on a real key, so a revoked,
    // suspended or misplaced key cannot be used to generate unlimited metering.
    const admission = await ports.limiter.admit(found.keyId, found.kind)
    headers.set('RateLimit-Policy', `"per-key";q=${admission.limit};w=${admission.windowSeconds}`)
    headers.set('X-RateLimit-Limit', String(admission.limit))
    if (admission.remaining !== undefined) {
      headers.set('RateLimit', `"per-key";a=${admission.remaining};w=${admission.windowSeconds}`)
      headers.set('X-RateLimit-Remaining', String(admission.remaining))
    }
    if (!admission.allowed) {
      return fail(
        new Problem('rate_limited', `This key is limited to ${admission.limit} calls every ${admission.windowSeconds} seconds. Wait and retry.`, {
          limit: admission.limit,
          window_seconds: admission.windowSeconds,
          retry_after: admission.windowSeconds,
        }),
      )
    }

    const refused = refusal(found, started)
    if (refused) return fail(refused)

    // A browser sends Origin on every cross-site call. A key is server-side
    // unless it names the websites that may use it.
    if (browserOrigin) {
      if (!found.allowedOrigins.includes(browserOrigin)) {
        return fail(
          new Problem(
            'origin_not_allowed',
            found.allowedOrigins.length
              ? `This key may not be used from ${browserOrigin}. Add it to the key's allowed websites in the developer portal.`
              : 'This is a server-side key. To call the API from a web page, list that website on the key in the developer portal.',
            { origin: browserOrigin },
          ),
        )
      }
      headers.set('Access-Control-Allow-Origin', browserOrigin)
    }

    // The organisation's monthly quota. The count is the one read with the
    // grant, so it can trail by up to a minute; the quota is a budget, not a meter.
    const month = new Date(started).toISOString().slice(0, 7)
    headers.set('X-Quota-Limit', String(found.monthlyQuota))
    headers.set('X-Quota-Used', String(found.month === new Date(started).toISOString().slice(0, 7) ? found.monthCalls : 0))
    // A grant read last month carries last month's count: the new month starts at nought.
    const used = found.month === month ? found.monthCalls : 0
    const spent = used >= found.monthlyQuota
    if (spent || used >= found.monthlyQuota * 0.8) {
      const level = spent ? 100 : 80
      ports.defer(ports.quota.crossed(found.orgId, month, level, used, found.monthlyQuota).catch((error: unknown) => console.error('api_quota_notice_failed', error)))
    }
    if (spent) {
      const nextMonth = Date.UTC(new Date(started).getUTCFullYear(), new Date(started).getUTCMonth() + 1, 1)
      return fail(
        new Problem('quota_exceeded', `This organisation has used its ${found.monthlyQuota.toLocaleString('en-GB')} calls for ${month}. The quota resets on the first of next month (UTC). Write to team@developing-country.org if you need more.`, {
          quota: found.monthlyQuota,
          used,
          retry_after: Math.max(1, Math.ceil((nextMonth - started) / 1000)),
        }),
      )
    }

    // Datasets withheld from this organisation (or everyone), and keys limited to named datasets.
    const wanted = match.params.id
    if (wanted && Object.hasOwn(found.withheld, wanted)) {
      return fail(new Problem('dataset_withheld', `\`${wanted}\` is not available: ${found.withheld[wanted]}`, { dataset_id: wanted }))
    }
    if (wanted && found.allowedDatasets.length && !found.allowedDatasets.includes(wanted) && catalogue().has(wanted)) {
      return fail(new Problem('dataset_not_on_key', `This key is limited to other datasets. Add \`${wanted}\` to the key in the developer portal, or use another key.`, { dataset_id: wanted, allowed: found.allowedDatasets }))
    }
  }

  let core: CoreResponse
  try {
    const hidden = new Set(grant ? Object.keys(grant.withheld) : [])
    if (grant?.allowedDatasets.length) for (const candidate of catalogue().keys()) if (!grant.allowedDatasets.includes(candidate)) hidden.add(candidate)
    core = await match.route.handler({ origin, url, params: match.params, accept: request.headers.get('accept') ?? '', tables: ports.tables, spatial: ports.spatial, hidden })
  } catch (error) {
    const problem = problemFromError(error)
    if (problem.code === 'internal_error') console.error('api_v1_failed', id, error)
    return fail(problem)
  }
  if (core.dataset) dataset = core.dataset

  const etag = await etagOf(core.body)
  headers.set('ETag', etag)
  headers.set('Cache-Control', match.route.public ? 'public, max-age=300' : DATA_CACHE_CONTROL)
  for (const [name, value] of Object.entries(core.headers ?? {})) if (value) headers.set(name, value)
  for (const [name, value] of Object.entries(deprecationHeaders(match.route))) {
    if (name === 'Link' && headers.get('Link')) headers.set('Link', `${headers.get('Link')}, ${value}`)
    else headers.set(name, value)
  }
  if (etagMatches(request.headers.get('if-none-match'), etag)) return finish(new Response(null, { status: 304, headers }))
  headers.set('Content-Type', core.contentType)
  return finish(new Response(core.body, { status: 200, headers }))
}
