// Composition root for the keyed API and the developer portal. This is the
// only file in developer/ and v1/ that reads `env`: it turns bindings into the
// ports the gateway and the portal handlers are written against. A fresh set
// of ports is built per request; nothing here holds in-flight I/O.

import { authenticate } from '../auth'
import { loadFc } from '../assets'
import { PRESENTATION_MAX_ROWS, queryData } from '../queryData'
import { fullTable } from '../tableExport'
import type { Env } from '../types'
import { handleV1, type GatewayPorts } from '../v1/gateway'
import {
  cachedKeyDirectory,
  forgetGrant,
  makeAnalyticsRecorder,
  makeBindingLimiter,
  makeBotCheck,
  makeMemoryLimiter,
  makeQuotaNotifier,
  makeWebsiteCheck,
  recordToAll,
} from './adapters'
import { makeKeyDirectory, makeRegistry, makeUsageCounter, makeUsageReader } from './d1Store'
import { claimQuotaNotice, makeAuditLog, makeDatasetRules, makeRequestLog, makeTeam, makeTermsLedger } from './d1Platform'
import { portalMailer } from './mail'
import { PORTAL_URL } from '../v1/routes'
import type { CallLimiter } from './ports'
import { handleDeveloperApi, parseOwners, type PortalPorts } from './portalApi'

const now = () => Date.now()

// The exact per-isolate counter the production limiter asks before the
// rate-limit bindings, and the whole limiter where the bindings are absent.
const localLimiter: CallLimiter = makeMemoryLimiter(now)

export const DEFAULT_API_ORIGIN = 'https://api.developing-country.org'

export function gatewayPorts(env: Env, ctx: Pick<ExecutionContext, 'waitUntil'>): GatewayPorts {
  return {
    keys: cachedKeyDirectory(makeKeyDirectory(env.DB), now),
    limiter: makeBindingLimiter({ production: env.API_RATE_LIVE, development: env.API_RATE_DEV, anonymous: env.API_RATE_ANON }, localLimiter),
    recorder: recordToAll(makeUsageCounter(env.DB), makeAnalyticsRecorder(env.API_USAGE)),
    tables: {
      read: (datasetId, params) => fullTable(env, datasetId, params),
      aggregate: (args) => queryData(env, args, { maxRows: PRESENTATION_MAX_ROWS }),
    },
    spatial: { collection: (path) => loadFc(env, path) },
    quota: makeQuotaNotifier({
      mailer: portalMailer(env),
      claim: (orgId, month, level) => claimQuotaNotice(env.DB, orgId, month, level, new Date().toISOString()),
      contact: async (orgId) => {
        const org = await makeRegistry(env.DB).organisationById(orgId)
        return org ? { name: org.name, email: org.contactEmail } : null
      },
      portalUrl: PORTAL_URL,
    }),
    withheldFromEveryone: async () => new Set((await makeDatasetRules(env.DB).all()).filter((rule) => rule.orgId === '').map((rule) => rule.datasetId)),
    databaseUp: async () => (await env.DB.prepare('SELECT 1 AS ok').first<{ ok: number }>())?.ok === 1,
    publicOrigin: env.API_PUBLIC_ORIGIN?.trim().replace(/\/+$/, '') || undefined,
    now,
    defer: (work) => ctx.waitUntil(work),
  }
}

export function serveV1(request: Request, env: Env, ctx: Pick<ExecutionContext, 'waitUntil'>): Promise<Response> {
  return handleV1(request, gatewayPorts(env, ctx))
}

export function portalPorts(env: Env, requestOrigin: string): PortalPorts {
  return {
    registry: makeRegistry(env.DB),
    team: makeTeam(env.DB),
    audit: makeAuditLog(env.DB),
    terms: makeTermsLedger(env.DB),
    rules: makeDatasetRules(env.DB),
    requests: makeRequestLog(env.DB, now),
    mailer: portalMailer(env),
    bot: makeBotCheck(env.TURNSTILE_SITE_KEY, env.TURNSTILE_SECRET_KEY),
    usage: makeUsageReader(env.DB),
    website: makeWebsiteCheck(),
    mailConfigured: portalMailer(env).configured,
    now,
    owners: parseOwners(env.DEVELOPER_PORTAL_OWNERS),
    // Local development has no api. host: the explorer origin serves /v1 itself.
    apiOrigin: env.API_PUBLIC_ORIGIN?.trim().replace(/\/+$/, '') || requestOrigin,
    keyChanged: forgetGrant,
  }
}

export async function serveDeveloperApi(request: Request, env: Env): Promise<Response> {
  const identity = await authenticate(request, env)
  return handleDeveloperApi(request, identity, portalPorts(env, new URL(request.url).origin))
}

/**
 * The api. host serves the data API and nothing else: no explorer, no MCP, no
 * sign-in. Returns null for any other host so the normal routing continues.
 */
export function apiHostResponse(request: Request, env: Env, ctx: Pick<ExecutionContext, 'waitUntil'>): Promise<Response> | Response | null {
  const url = new URL(request.url)
  // Runs on every request to the Worker, so a mistyped setting must not throw.
  let apiHost: string
  try {
    apiHost = new URL(env.API_PUBLIC_ORIGIN?.trim() || DEFAULT_API_ORIGIN).hostname
  } catch {
    apiHost = new URL(DEFAULT_API_ORIGIN).hostname
  }
  if (url.hostname !== apiHost) return null
  if (url.pathname === '/' || url.pathname === '') return Response.redirect(`${url.origin}/v1/docs`, 302)
  // Anything outside /v1 falls through to the gateway's own 404 problem.
  return serveV1(request, env, ctx)
}
