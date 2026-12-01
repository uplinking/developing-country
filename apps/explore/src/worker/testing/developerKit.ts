// Shared fixtures for the developer portal and /v1 tests: real migrations on a
// bun:sqlite D1, the real datasets from public/, a clock the test moves, and
// in-memory limiter and analytics adapters. Nothing touches the network.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { makeAnalyticsRecorder, makeMemoryLimiter, recordToAll, type AnalyticsBinding } from '../developer/adapters'
import { makeAuditLog, makeDatasetRules, makeRequestLog, makeTeam, makeTermsLedger } from '../developer/d1Platform'
import { makeKeyDirectory, makeRegistry, makeUsageCounter, makeUsageReader } from '../developer/d1Store'
import type { EnvironmentKind } from '../developer/keys'
import { handleDeveloperApi, type PortalPorts } from '../developer/portalApi'
import type { BotCheck, CallRecorder, Mail, WebsiteCheck } from '../developer/ports'
import { normaliseWebsite } from '../developer/adapters'
import { loadFc } from '../assets'
import { PRESENTATION_MAX_ROWS, queryData } from '../queryData'
import { fullTable } from '../tableExport'
import type { Env, Identity } from '../types'
import { handleV1, resetHealthMemo, type GatewayPorts } from '../v1/gateway'
import { TestD1 } from './d1'

const PUBLIC_DIR = fileURLToPath(new URL('../../../public', import.meta.url))
export const PORTAL = 'https://explore.developing-country.org'
export const API = 'https://api.developing-country.org'

/** An Env that can only read static datasets, as tableExport.test.ts does. */
export function assetsEnv(): Env {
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

export interface Kit {
  db: TestD1
  clock: { now: number }
  points: Array<{ indexes?: string[]; blobs?: string[]; doubles?: number[] }>
  /** Email the portal sent. */
  mails: Mail[]
  /** Quota warnings the gateway asked to send. */
  notices: Array<{ orgId: string; month: string; level: number }>
  /** Work handed to waitUntil; `settle()` awaits it. */
  settle(): Promise<void>
  gateway: GatewayPorts
  portal: PortalPorts
  api(path: string, init?: RequestInit): Promise<Response>
  portalCall(identity: Identity | null, method: string, path: string, body?: object, headers?: Record<string, string>): Promise<Response>
}

/** Stands in for the random sample of over-limit calls: picks exactly every twentieth, so counts are predictable. */
function everyTwentieth(): () => number {
  let seen = 0
  return () => (++seen % 20 === 0 ? 0 : 1)
}

export const verified = (email: string): Identity => ({ email, emailVerified: true, mode: 'user' })
export const unverified = (email: string): Identity => ({ email, emailVerified: false, mode: 'user' })

export function makeKit(options: { limits?: Record<EnvironmentKind, { limit: number; windowSeconds: number }>; recorder?: CallRecorder; owners?: string[]; bot?: BotCheck } = {}): Kit {
  resetHealthMemo()
  const db = new TestD1().migrate()
  const d1 = db as unknown as D1Database
  const clock = { now: Date.parse('2026-11-30T10:00:00Z') }
  const now = () => clock.now
  const points: Kit['points'] = []
  const analytics: AnalyticsBinding = { writeDataPoint: (point) => void points.push(point) }
  const pending: Promise<void>[] = []
  const notices: Kit['notices'] = []
  const mails: Mail[] = []
  const env = assetsEnv()
  const website: WebsiteCheck = {
    async check(input) {
      const verdict = normaliseWebsite(input)
      if (verdict.ok && new URL(verdict.url).hostname === 'no-such-domain.example.org') return { ok: false, reason: 'We could not find no-such-domain.example.org.' }
      return verdict
    },
  }
  const gateway: GatewayPorts = {
    keys: makeKeyDirectory(d1, now),
    limiter: makeMemoryLimiter(now, options.limits),
    recorder: options.recorder ?? recordToAll(makeUsageCounter(d1, () => 0, everyTwentieth()), makeAnalyticsRecorder(analytics)),
    tables: { read: (datasetId, params) => fullTable(env, datasetId, params), aggregate: (args) => queryData(env, args, { maxRows: PRESENTATION_MAX_ROWS }) },
    spatial: { collection: (path) => loadFc(env, path) },
    quota: { crossed: async (orgId, month, level) => void notices.push({ orgId, month, level }) },
    databaseUp: async () => true,
    withheldFromEveryone: async () => new Set((await makeDatasetRules(d1).all()).filter((rule) => rule.orgId === '').map((rule) => rule.datasetId)),
    now,
    defer: (work) => void pending.push(work),
  }
  const portal: PortalPorts = {
    registry: makeRegistry(d1),
    team: makeTeam(d1),
    audit: makeAuditLog(d1),
    terms: makeTermsLedger(d1),
    rules: makeDatasetRules(d1),
    requests: makeRequestLog(d1, now),
    mailer: { configured: true, send: async (mail) => void mails.push(mail) },
    bot: options.bot ?? { siteKey: null, verify: async () => true },
    usage: makeUsageReader(d1),
    website,
    mailConfigured: true,
    now,
    owners: options.owners ?? [],
    apiOrigin: API,
    keyChanged: () => {},
  }
  return {
    db,
    clock,
    points,
    notices,
    mails,
    gateway,
    portal,
    async settle() {
      await Promise.all(pending.splice(0))
    },
    api: (path, init) => handleV1(new Request(`${API}${path}`, init), gateway),
    portalCall(identity, method, path, body, headers = {}) {
      const init: RequestInit = { method, headers: { ...(method === 'GET' ? {} : { Origin: PORTAL, 'Content-Type': 'application/json' }), ...headers } }
      if (body !== undefined) init.body = JSON.stringify(body)
      return handleDeveloperApi(new Request(`${PORTAL}/api/developer${path}`, init), identity, portal)
    },
  }
}

export interface Registered {
  identity: Identity
  orgId: string
  environments: Record<EnvironmentKind, string>
  /** Create a key and return its id and full secret. */
  key(kind: EnvironmentKind, name?: string, allowedOrigins?: string[]): Promise<{ id: string; secret: string }>
}

/** Register an organisation for `email` and hand back helpers to mint keys. */
export async function register(kit: Kit, email = 'dev@lankaciv.example', name = 'Lanka Civ'): Promise<Registered> {
  const identity = verified(email)
  const response = await kit.portalCall(identity, 'POST', '/organisation', { name, website: 'https://lankaciv.example.org' })
  if (response.status !== 201) throw new Error(`register failed: ${response.status} ${await response.text()}`)
  const bundle = (await response.json()) as { organisation: { id: string }; environments: Array<{ id: string; kind: EnvironmentKind }> }
  await kit.portalCall(identity, 'POST', '/terms/accept', {})
  const environments = Object.fromEntries(bundle.environments.map((env) => [env.kind, env.id])) as Record<EnvironmentKind, string>
  return {
    identity,
    orgId: bundle.organisation.id,
    environments,
    async key(kind, keyName = 'Server', allowedOrigins) {
      const created = await kit.portalCall(identity, 'POST', '/keys', { environment_id: environments[kind], name: keyName, ...(allowedOrigins ? { allowed_origins: allowedOrigins } : {}) })
      if (created.status !== 201) throw new Error(`key failed: ${created.status} ${await created.text()}`)
      const json = (await created.json()) as { key: { id: string }; secret: string }
      return { id: json.key.id, secret: json.secret }
    },
  }
}

export const bearer = (secret: string): RequestInit => ({ headers: { Authorization: `Bearer ${secret}` } })
