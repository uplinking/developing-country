// Developer portal endpoints, /api/developer/*. Session-cookie authenticated
// (the same Better Auth account as the explorer and MCP), same-origin only.
//
//   GET   /api/developer/me                       account, organisation, environments, keys
//   POST  /api/developer/organisation             register: company name + website
//   PATCH /api/developer/organisation
//   POST  /api/developer/environments
//   POST  /api/developer/keys                     create; the key is in this response only
//   PATCH /api/developer/keys/{id}                rename, set allowed websites
//   POST  /api/developer/keys/{id}/rotate         new key now, old one works for 24 hours
//   POST  /api/developer/keys/{id}/revoke
//   GET   /api/developer/usage?days=30
//   Owner only (404 for everyone else):
//   GET   /api/developer/admin/organisations?days=30
//   GET   /api/developer/admin/organisations/{id}?days=30
//   POST  /api/developer/admin/organisations/{id}/suspend | unsuspend
//   POST  /api/developer/admin/keys/{id}/suspend | unsuspend

import type { JsonObject, JsonValue } from '@developing-country/domain/json'
import { isJsonObject } from '@developing-country/domain/json'
import { normalizeEmail } from '../identity'
import { JsonBodyTooLargeError, readJsonBodyLimited } from '../requestBody'
import type { Identity } from '../types'
import { utcDay } from './d1Store'
import { clientIdOf, generateKey, hashKey, newId } from './keys'
import { catalogue } from '../v1/datasets'
import { utcMonth } from './d1Store'
import { DEFAULT_MONTHLY_QUOTA, PORTAL_LIMITS, RATE_LIMITS, TERMS_VERSION } from './limits'
import { inviteMail } from './mail'
import type {
  ApiKeySummary,
  AuditLog,
  BotCheck,
  DatasetRules,
  Environment,
  Mailer,
  MemberRole,
  Organisation,
  Registry,
  RequestLog,
  Team,
  TermsLedger,
  UsageDimension,
  UsageReader,
  UsageRow,
  WebsiteCheck,
} from './ports'

export interface PortalPorts {
  registry: Registry
  team: Team
  audit: AuditLog
  terms: TermsLedger
  rules: DatasetRules
  requests: RequestLog
  mailer: Mailer
  bot: BotCheck
  usage: UsageReader
  website: WebsiteCheck
  /** Whether verification email can be sent at all. */
  mailConfigured: boolean
  now: () => number
  /** Normalised emails allowed into the owner view. Empty: nobody. */
  owners: readonly string[]
  /** Public base of the keyed API, shown in the portal's examples. */
  apiOrigin: string
  /** Called after a key changes, so this isolate stops serving its cached grant. */
  keyChanged: (keyId: string) => void
}

class PortalError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly extras: JsonObject = {},
  ) {
    super(message)
  }
}

const NO_STORE = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }

function json(body: JsonObject, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: NO_STORE })
}

async function body(request: Request): Promise<JsonObject> {
  let parsed: JsonValue
  try {
    parsed = await readJsonBodyLimited(request)
  } catch (error) {
    if (error instanceof JsonBodyTooLargeError) throw new PortalError(413, 'body_too_large', 'That request is too large.')
    throw new PortalError(400, 'invalid_json', 'The request body must be JSON.')
  }
  if (!isJsonObject(parsed)) throw new PortalError(400, 'invalid_json', 'The request body must be a JSON object.')
  return parsed
}

function text(value: JsonValue | undefined, field: string, label: string, min: number, max: number): string {
  const trimmed = typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : ''
  if (trimmed.length < min || trimmed.length > max) {
    throw new PortalError(422, 'invalid_field', `${label} must be ${min} to ${max} characters.`, { field })
  }
  return trimmed
}

/** Web origins a browser key may be used from: https anywhere, http only on localhost. */
export function parseOrigins(value: JsonValue | undefined): string[] {
  if (!Array.isArray(value)) throw new PortalError(422, 'invalid_field', 'Allowed websites must be a list.', { field: 'allowed_origins' })
  if (value.length > PORTAL_LIMITS.originsPerKey) {
    throw new PortalError(422, 'invalid_field', `A key can list at most ${PORTAL_LIMITS.originsPerKey} websites.`, { field: 'allowed_origins' })
  }
  const out = new Set<string>()
  for (const entry of value) {
    let url: URL | null = null
    try {
      url = typeof entry === 'string' ? new URL(entry.trim()) : null
    } catch {
      url = null
    }
    const local = url?.hostname === 'localhost' || url?.hostname === '127.0.0.1'
    if (!url || (url.protocol !== 'https:' && !(url.protocol === 'http:' && local))) {
      throw new PortalError(422, 'invalid_field', `“${String(entry)}” is not a website origin. Use the form https://example.org (http is allowed for localhost only).`, { field: 'allowed_origins' })
    }
    out.add(url.origin)
  }
  return [...out]
}

/** Dataset ids a key is limited to; every id must be a real dataset. */
export function parseDatasets(value: JsonValue | undefined): string[] {
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== 'string')) {
    throw new PortalError(422, 'invalid_field', 'Datasets must be a list of dataset ids.', { field: 'allowed_datasets' })
  }
  const ids = [...new Set((value as string[]).map((entry) => entry.trim()).filter(Boolean))]
  if (ids.length > PORTAL_LIMITS.datasetsPerKey) {
    throw new PortalError(422, 'invalid_field', `A key can be limited to at most ${PORTAL_LIMITS.datasetsPerKey} datasets.`, { field: 'allowed_datasets' })
  }
  const unknown = ids.find((id) => !catalogue().has(id))
  if (unknown) throw new PortalError(422, 'invalid_field', `There is no dataset called “${unknown}”.`, { field: 'allowed_datasets' })
  return ids
}

const ROLE_RANK: Record<MemberRole, number> = { member: 0, admin: 1, owner: 2 }

function publicOrganisation(org: Organisation): JsonObject {
  return { id: org.id, name: org.name, website: org.website, contact_email: org.contactEmail, status: org.status, created_at: org.createdAt, monthly_quota: org.monthlyQuota ?? DEFAULT_MONTHLY_QUOTA }
}

function publicEnvironment(env: Environment): JsonObject {
  return { id: env.id, name: env.name, kind: env.kind, created_at: env.createdAt }
}

/** A key's lifecycle state at `now`, folding the rotation deadline into one word. */
export function keyState(key: ApiKeySummary, now: number): 'active' | 'retiring' | 'expired' | 'revoked' | 'suspended' {
  if (key.status === 'revoked') return 'revoked'
  if (key.expiresAt && Date.parse(key.expiresAt) <= now) return 'expired'
  if (key.status === 'suspended') return 'suspended'
  return key.expiresAt ? 'retiring' : 'active'
}

function publicKey(key: ApiKeySummary, now: number): JsonObject {
  return {
    id: key.id,
    client_id: clientIdOf(key.kind, key.id),
    environment_id: key.environmentId,
    kind: key.kind,
    name: key.name,
    // Enough to recognise a key, never enough to use it.
    display: `${clientIdOf(key.kind, key.id)}_…${key.hint}`,
    state: keyState(key, now),
    created_at: key.createdAt,
    expires_at: key.expiresAt,
    revoked_at: key.revokedAt,
    replaced_by: key.replacedBy,
    suspended_reason: key.suspendedReason,
    allowed_origins: key.allowedOrigins,
    allowed_datasets: key.allowedDatasets,
  }
}

function daysParam(url: URL): number {
  const raw = url.searchParams.get('days')
  const days = raw === null ? 30 : Number(raw)
  if (!Number.isInteger(days) || days < 1 || days > 366) throw new PortalError(422, 'invalid_field', '`days` must be a whole number from 1 to 366.', { field: 'days' })
  return days
}

const rows = (list: UsageRow[], key: string): JsonObject[] => list.map((row) => ({ [key]: row.group[0]!, calls: row.calls, errors: row.errors }))

/** The usage summary both the developer page and the owner's organisation page show. */
async function usageSummary(usage: UsageReader, now: number, days: number, orgId?: string): Promise<JsonObject> {
  const to = utcDay(now)
  const from = utcDay(now - (days - 1) * 86_400_000)
  const scope = { orgId, from, to }
  const by = (...dimensions: UsageDimension[]) => usage.totals(scope, dimensions)
  const [total, byDay, byKey, byEnvironment, byEndpoint, byDataset, byStatus] = await Promise.all([
    by(), by('day'), by('key_id'), by('environment_id'), by('endpoint'), by('dataset'), by('status'),
  ])
  const perDay = new Map(byDay.map((row) => [row.group[0]!, row]))
  const series: JsonObject[] = []
  for (let offset = days - 1; offset >= 0; offset--) {
    const day = utcDay(now - offset * 86_400_000)
    const row = perDay.get(day)
    series.push({ day, calls: row?.calls ?? 0, errors: row?.errors ?? 0 })
  }
  return {
    range: { from, to, days },
    total: { calls: total[0]?.calls ?? 0, errors: total[0]?.errors ?? 0 },
    by_day: series,
    by_key: rows(byKey, 'key_id'),
    by_environment: rows(byEnvironment, 'environment_id'),
    by_endpoint: rows(byEndpoint, 'endpoint'),
    by_dataset: rows(byDataset.filter((row) => row.group[0]), 'dataset').slice(0, 25),
    by_status: rows(byStatus, 'status'),
  }
}

async function organisationBundle(ports: PortalPorts, org: Organisation): Promise<JsonObject> {
  const [environments, keys] = await Promise.all([ports.registry.environmentsOf(org.id), ports.registry.keysOf(org.id)])
  const now = ports.now()
  return { organisation: publicOrganisation(org), environments: environments.map(publicEnvironment), keys: keys.map((key) => publicKey(key, now)) }
}

function isOwner(identity: Identity, owners: readonly string[]): boolean {
  // A dev-header identity counts only when DEV_AUTH is on, which is local only.
  return (identity.emailVerified || identity.mode === 'dev') && owners.includes(normalizeEmail(identity.email))
}

/** Parse the DEVELOPER_PORTAL_OWNERS setting: comma-separated emails. */
export function parseOwners(value: string | undefined): string[] {
  return (value ?? '').split(',').map(normalizeEmail).filter((email) => email.includes('@'))
}

export async function handleDeveloperApi(request: Request, identity: Identity | null, ports: PortalPorts): Promise<Response> {
  try {
    return await route(request, identity, ports)
  } catch (error) {
    if (error instanceof PortalError) return json({ code: error.code, detail: error.message, ...error.extras }, error.status)
    console.error('developer_portal_failed', error)
    return json({ code: 'internal_error', detail: 'Something went wrong on our side. Please try again.' }, 500)
  }
}

async function route(request: Request, identity: Identity | null, ports: PortalPorts): Promise<Response> {
  const url = new URL(request.url)
  const path = url.pathname.replace(/\/+$/, '').replace(/^\/api\/developer/, '') || '/'
  const method = request.method
  const { registry } = ports
  const now = ports.now()
  const nowIso = new Date(now).toISOString()

  // Every change must come from this site's own pages. The session cookie is
  // SameSite=Lax already; this closes the gap for same-site subdomains.
  if (method !== 'GET' && method !== 'HEAD') {
    const origin = request.headers.get('origin')
    if (origin !== url.origin) throw new PortalError(403, 'cross_site', 'This request must come from the developer portal.')
  }

  if (!identity) throw new PortalError(401, 'not_signed_in', 'Sign in to use the developer portal.')
  const email = normalizeEmail(identity.email)
  const verified = identity.emailVerified || identity.mode === 'dev'
  const owner = isOwner(identity, ports.owners)

  // Membership decides which organisation this account acts for, and how much it may do.
  const membership = await ports.team.membership(email)
  const role = membership?.status === 'active' ? membership.role : null
  /** Stops anyone below `needed`: members read, admins manage keys and people, the owner manages the organisation. */
  const need = (needed: MemberRole): void => {
    if (!role || ROLE_RANK[role] < ROLE_RANK[needed]) {
      throw new PortalError(403, 'not_allowed', needed === 'owner' ? 'Only the organisation’s owner can do this.' : 'Only an admin or the owner can do this.')
    }
  }

  if (path === '/me' && method === 'GET') {
    const org = await registry.organisationOf(email)
    const month = utcMonth(now)
    const [accepted, used] = org
      ? await Promise.all([ports.terms.latest(org.id), ports.usage.totals({ orgId: org.id, from: `${month}-01`, to: `${month}-31` }, [])])
      : [null, []]
    // Only answered calls count toward the quota, as in the gateway.
    const answered = (used[0]?.calls ?? 0) - (used[0]?.errors ?? 0)
    return json({
      email: identity.email,
      email_verified: verified,
      mail_configured: ports.mailConfigured,
      is_owner: owner,
      role,
      // An invitation to accept or decline. Shown only once the address is confirmed, so the
      // inviting organisation's name is never told to someone who merely typed this email.
      invitation: membership?.status === 'invited' && verified ? { organisation: (await registry.organisationById(membership.orgId))?.name ?? '', role: membership.role } : null,
      invited_unconfirmed: membership?.status === 'invited' && !verified,
      bot_site_key: ports.bot.siteKey,
      api_base: `${ports.apiOrigin}/v1`,
      terms: { version: TERMS_VERSION, accepted: accepted?.version === TERMS_VERSION, accepted_at: accepted?.version === TERMS_VERSION ? accepted.acceptedAt : null, accepted_by: accepted?.version === TERMS_VERSION ? accepted.acceptedBy : null },
      quota: { month, limit: org?.monthlyQuota ?? DEFAULT_MONTHLY_QUOTA, used: answered },
      limits: {
        per_minute: { production: RATE_LIMITS.production.limit, development: RATE_LIMITS.development.limit },
        environments: PORTAL_LIMITS.environmentsPerOrganisation,
        keys_per_environment: PORTAL_LIMITS.activeKeysPerEnvironment,
        rotation_grace_hours: PORTAL_LIMITS.rotationGraceHours,
        members: PORTAL_LIMITS.membersPerOrganisation,
        request_log_days: PORTAL_LIMITS.requestLogDays,
      },
      ...(org ? await organisationBundle(ports, org) : { organisation: null, environments: [], keys: [] }),
    })
  }

  if (path === '/organisation' && method === 'POST') {
    // An unconfirmed account holds nothing: no organisation, no people, no keys. Otherwise someone
    // could register under another person's address and be waiting inside it when they arrive.
    if (!verified) throw new PortalError(403, 'email_not_verified', 'Confirm your email address first.')
    if (membership?.status === 'active') throw new PortalError(409, 'already_registered', 'This account already has an organisation.')
    // Starting your own organisation turns down a pending invitation; nobody can hold an address by inviting it.
    if (membership) await ports.team.declineInvitation(email)
    const input = await body(request)
    if (!(await ports.bot.verify(typeof input.bot_token === 'string' ? input.bot_token : undefined, request.headers.get('cf-connecting-ip') ?? ''))) {
      throw new PortalError(422, 'bot_check_failed', 'Please complete the “I am human” check and try again.', { field: 'bot_token' })
    }
    const name = text(input.name, 'name', 'Company or organisation name', 2, 80)
    const site = await ports.website.check(typeof input.website === 'string' ? input.website : '')
    if (!site.ok) throw new PortalError(422, 'invalid_field', site.reason, { field: 'website' })
    const org: Organisation = { id: newId('org'), ownerEmail: email, name, website: site.url, contactEmail: email, status: 'active', createdAt: nowIso }
    const environments: Environment[] = [
      { id: newId('env'), orgId: org.id, name: 'Development', kind: 'development', createdAt: nowIso },
      { id: newId('env'), orgId: org.id, name: 'Production', kind: 'production', createdAt: nowIso },
    ]
    await registry.registerOrganisation(org, environments)
    await ports.audit.record({ orgId: org.id, at: nowIso, actor: email, action: 'organisation.registered', target: org.name, detail: site.url })
    return json(await organisationBundle(ports, org), 201)
  }

  if (path === '/invitation/accept' && method === 'POST') {
    if (!verified) throw new PortalError(403, 'email_not_verified', 'Confirm your email address first.')
    if (membership?.status !== 'invited') throw new PortalError(404, 'not_found', 'There is no invitation for this address.')
    await ports.team.activate(email)
    await ports.audit.record({ orgId: membership.orgId, at: nowIso, actor: email, action: 'member.joined', target: email, detail: membership.role })
    return json({ joined: true })
  }
  if (path === '/invitation/decline' && method === 'POST') {
    if (!verified) throw new PortalError(403, 'email_not_verified', 'Confirm your email address first.')
    if (membership?.status !== 'invited') throw new PortalError(404, 'not_found', 'There is no invitation for this address.')
    await ports.team.declineInvitation(email)
    await ports.audit.record({ orgId: membership.orgId, at: nowIso, actor: email, action: 'member.declined', target: email, detail: '' })
    return json({ declined: true })
  }

  // Everything below needs a registered organisation, except the owner view.
  if (path.startsWith('/admin')) {
    // Not-found, not forbidden: the owner view does not announce itself.
    if (!owner) throw new PortalError(404, 'not_found', 'Not found.')
    return adminRoute(request, path.slice('/admin'.length), ports, email)
  }

  const org = await registry.organisationOf(email)
  if (!org) throw new PortalError(409, 'not_registered', 'Register your organisation first.')
  const audit = (action: string, target = '', detail = '') => ports.audit.record({ orgId: org.id, at: nowIso, actor: email, action, target, detail })

  if (path === '/organisation' && method === 'PATCH') {
    need('owner')
    const input = await body(request)
    const patch: { name?: string; website?: string } = {}
    if (input.name !== undefined) patch.name = text(input.name, 'name', 'Company or organisation name', 2, 80)
    if (input.website !== undefined) {
      const site = await ports.website.check(typeof input.website === 'string' ? input.website : '')
      if (!site.ok) throw new PortalError(422, 'invalid_field', site.reason, { field: 'website' })
      patch.website = site.url
    }
    await registry.updateOrganisation(org.id, patch)
    await audit('organisation.updated', org.name, Object.keys(patch).join(', '))
    return json(await organisationBundle(ports, { ...org, ...patch }))
  }

  if (path === '/terms/accept' && method === 'POST') {
    need('admin')
    await ports.terms.accept(org.id, { version: TERMS_VERSION, acceptedBy: email, acceptedAt: nowIso })
    await audit('terms.accepted', TERMS_VERSION)
    return json({ terms: { version: TERMS_VERSION, accepted: true, accepted_at: nowIso, accepted_by: email } })
  }

  if (path === '/members' && method === 'GET') {
    const members = await ports.team.members(org.id)
    return json({ members: members.map((member) => ({ email: member.email, role: member.role, status: member.status, invited_by: member.invitedBy, created_at: member.createdAt })) })
  }

  if (path === '/members' && method === 'POST') {
    need('admin')
    const input = await body(request)
    const invitee = typeof input.email === 'string' ? normalizeEmail(input.email) : ''
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(invitee) || invitee.length > 200) throw new PortalError(422, 'invalid_field', 'Enter an email address.', { field: 'email' })
    const asRole = input.role === 'admin' ? 'admin' : input.role === 'member' || input.role === undefined ? 'member' : null
    if (!asRole) throw new PortalError(422, 'invalid_field', 'Choose admin or member.', { field: 'role' })
    // Only the owner makes admins, here as on a role change, so an admin cannot mint peers.
    if (asRole === 'admin') need('owner')
    if ((await ports.team.members(org.id)).length >= PORTAL_LIMITS.membersPerOrganisation) {
      throw new PortalError(409, 'limit_reached', `An organisation can have ${PORTAL_LIMITS.membersPerOrganisation} people.`)
    }
    // Each invitation sends an email to an address the organisation chose, so they are rationed.
    if ((await ports.audit.countSince(org.id, 'member.invited', new Date(now - 86_400_000).toISOString())) >= PORTAL_LIMITS.invitationsPerDay) {
      throw new PortalError(429, 'limit_reached', `An organisation can invite ${PORTAL_LIMITS.invitationsPerDay} people a day. Try again tomorrow.`)
    }
    // One organisation per address, and the message does not say which one they are in.
    if (await ports.team.membership(invitee)) throw new PortalError(409, 'already_member', 'That address already belongs to an organisation.', { field: 'email' })
    await ports.team.invite({ email: invitee, orgId: org.id, role: asRole, status: 'invited', invitedBy: email, createdAt: nowIso })
    await audit('member.invited', invitee, asRole)
    let emailed = false
    if (ports.mailer.configured) {
      try {
        await ports.mailer.send(inviteMail(invitee, org.name, email, `${url.origin}/developers`))
        emailed = true
      } catch (error) {
        console.error('developer_invite_mail_failed', error)
      }
    }
    return json({ email: invitee, role: asRole, status: 'invited', emailed }, 201)
  }

  if (path === '/members/transfer' && method === 'POST') {
    need('owner')
    const input = await body(request)
    const to = typeof input.email === 'string' ? normalizeEmail(input.email) : ''
    const target = await ports.team.membership(to)
    if (!target || target.orgId !== org.id || target.status !== 'active' || to === email) {
      throw new PortalError(422, 'invalid_field', 'Choose an active member of this organisation.', { field: 'email' })
    }
    if (!(await ports.team.transferOwnership(org.id, email, to))) {
      throw new PortalError(409, 'transfer_failed', 'Ownership could not be handed over. Reload the page and try again.')
    }
    await audit('organisation.ownership_transferred', to)
    return json({ owner: to })
  }

  const memberMatch = /^\/members\/(.+)$/.exec(path)
  if (memberMatch && (method === 'PATCH' || method === 'DELETE')) {
    let target = ''
    try {
      target = normalizeEmail(decodeURIComponent(memberMatch[1]!))
    } catch {
      /* falls through to not found */
    }
    const member = await ports.team.membership(target)
    if (!member || member.orgId !== org.id) throw new PortalError(404, 'not_found', 'No such member.')
    // Anyone may leave; otherwise it takes an admin, and only the owner may touch another admin.
    const leaving = method === 'DELETE' && target === email
    if (!leaving) need(member.role === 'admin' ? 'owner' : 'admin')
    if (member.role === 'owner') throw new PortalError(409, 'owner_required', 'Transfer ownership to someone else first.')
    if (method === 'DELETE') {
      await ports.team.remove(org.id, target)
      await audit(leaving ? 'member.left' : 'member.removed', target)
      return json({ removed: target })
    }
    need('owner')
    const input = await body(request)
    if (input.role !== 'admin' && input.role !== 'member') throw new PortalError(422, 'invalid_field', 'Choose admin or member.', { field: 'role' })
    await ports.team.setRole(org.id, target, input.role)
    await audit('member.role_changed', target, input.role)
    return json({ email: target, role: input.role })
  }

  if (path === '/activity' && method === 'GET') {
    const entries = await ports.audit.recent(org.id, 200)
    return json({ activity: entries.map((entry) => ({ at: entry.at, actor: entry.actor, action: entry.action, target: entry.target, detail: entry.detail })) })
  }

  if (path === '/logs' && method === 'GET') {
    const requestId = url.searchParams.get('request_id')?.trim()
    const entries = requestId
      ? [await ports.requests.find(org.id, requestId)].filter((entry) => entry !== null)
      : await ports.requests.recent(org.id, { failedOnly: true, keyId: url.searchParams.get('key') ?? undefined, limit: 200 })
    return json({ requests: entries.map((entry) => ({ id: entry.id, key_id: entry.keyId, at: new Date(entry.at).toISOString(), path: entry.path, status: entry.status, code: entry.code, ms: entry.ms })), retention_days: PORTAL_LIMITS.requestLogDays })
  }

  if (path === '/usage' && method === 'GET') return json(await usageSummary(ports.usage, now, daysParam(url), org.id))

  if (path === '/environments' && method === 'POST') {
    need('admin')
    const input = await body(request)
    const name = text(input.name, 'name', 'Environment name', 1, 40)
    const kind = input.kind
    if (kind !== 'development' && kind !== 'production') throw new PortalError(422, 'invalid_field', 'Choose development or production.', { field: 'kind' })
    const existing = await registry.environmentsOf(org.id)
    if (existing.length >= PORTAL_LIMITS.environmentsPerOrganisation) {
      throw new PortalError(409, 'limit_reached', `An organisation can have ${PORTAL_LIMITS.environmentsPerOrganisation} environments.`)
    }
    if (existing.some((env) => env.name.toLowerCase() === name.toLowerCase())) {
      throw new PortalError(409, 'duplicate_name', 'You already have an environment with that name.', { field: 'name' })
    }
    await registry.addEnvironment({ id: newId('env'), orgId: org.id, name, kind, createdAt: nowIso })
    await audit('environment.created', name, kind)
    return json(await organisationBundle(ports, org), 201)
  }

  /** A fresh key and the row to store for it. The secret leaves this function only in the response that reveals it. */
  const mint = async (environment: Environment, name: string, allowedOrigins: string[], allowedDatasets: string[]) => {
    const key = generateKey(environment.kind)
    return {
      secret: key.full,
      row: { id: key.keyId, orgId: org.id, environmentId: environment.id, name, secretHash: await hashKey(key.full), hint: key.hint, createdAt: nowIso, allowedOrigins, allowedDatasets },
    }
  }

  const mayHoldKeys = async (): Promise<void> => {
    need('admin')
    if (!verified) throw new PortalError(403, 'email_not_verified', 'Verify your email address before creating keys.')
    if (org.status === 'suspended') throw new PortalError(403, 'suspended', 'This organisation is suspended. Write to team@developing-country.org.')
    if ((await ports.terms.latest(org.id))?.version !== TERMS_VERSION) {
      throw new PortalError(403, 'terms_not_accepted', 'Accept the API terms before creating keys.')
    }
  }

  if (path === '/keys' && method === 'POST') {
    await mayHoldKeys()
    const input = await body(request)
    const name = text(input.name, 'name', 'Key name', 1, 60)
    const environment = (await registry.environmentsOf(org.id)).find((env) => env.id === input.environment_id)
    if (!environment) throw new PortalError(422, 'invalid_field', 'Choose one of your environments.', { field: 'environment_id' })
    const minted = await mint(
      environment,
      name,
      input.allowed_origins === undefined ? [] : parseOrigins(input.allowed_origins),
      input.allowed_datasets === undefined ? [] : parseDatasets(input.allowed_datasets),
    )
    if (!(await registry.addKey(minted.row, PORTAL_LIMITS.activeKeysPerEnvironment))) {
      throw new PortalError(409, 'limit_reached', `An environment can hold ${PORTAL_LIMITS.activeKeysPerEnvironment} working keys. Revoke one first.`)
    }
    const issued = { id: minted.row.id, secret: minted.secret }
    await audit('key.created', name, `${environment.name} · ${clientIdOf(environment.kind, issued.id)}`)
    const created = await registry.keyById(issued.id)
    // The only response that ever carries the secret.
    return json({ key: publicKey(created!, now), secret: issued.secret }, 201)
  }

  const keyMatch = /^\/keys\/([a-z2-9]{12})(\/rotate|\/revoke)?$/.exec(path)
  if (keyMatch) {
    const key = await registry.keyById(keyMatch[1]!)
    // Another organisation's key id is indistinguishable from one that does not exist.
    if (!key || key.orgId !== org.id) throw new PortalError(404, 'not_found', 'No such key.')
    const action = keyMatch[2]

    if (!action && method === 'PATCH') {
      need('admin')
      const input = await body(request)
      if (input.name !== undefined) await registry.renameKey(key.id, text(input.name, 'name', 'Key name', 1, 60))
      if (input.allowed_origins !== undefined) await registry.setKeyOrigins(key.id, parseOrigins(input.allowed_origins))
      if (input.allowed_datasets !== undefined) await registry.setKeyDatasets(key.id, parseDatasets(input.allowed_datasets))
      await audit('key.updated', key.name, Object.keys(input).join(', '))
      ports.keyChanged(key.id)
      return json({ key: publicKey((await registry.keyById(key.id))!, now) })
    }

    if (action === '/revoke' && method === 'POST') {
      need('admin')
      if (key.status !== 'revoked') {
        await registry.revokeKey(key.id, nowIso)
        await audit('key.revoked', key.name, clientIdOf(key.kind, key.id))
      }
      ports.keyChanged(key.id)
      return json({ key: publicKey((await registry.keyById(key.id))!, now) })
    }

    if (action === '/rotate' && method === 'POST') {
      await mayHoldKeys()
      if (keyState(key, now) !== 'active') throw new PortalError(409, 'not_active', 'Only an active key can be rotated.')
      // Each rotation leaves a key working for the grace period. Without a cap,
      // rotating in a loop would mint working keys (and rate limit) without end.
      const retiring = (await registry.keysOf(org.id)).filter((other) => other.environmentId === key.environmentId && keyState(other, now) === 'retiring')
      if (retiring.length >= PORTAL_LIMITS.activeKeysPerEnvironment) {
        throw new PortalError(409, 'limit_reached', 'Too many keys in this environment are still retiring. Revoke the old ones, or wait until they expire.')
      }
      const environment = (await registry.environmentsOf(org.id)).find((env) => env.id === key.environmentId)
      if (!environment) throw new PortalError(409, 'not_active', 'This key has no environment.')
      const minted = await mint(environment, key.name, key.allowedOrigins, key.allowedDatasets)
      const expiresAt = new Date(now + PORTAL_LIMITS.rotationGraceHours * 3_600_000).toISOString()
      if (!(await registry.rotateKey(key.id, minted.row, expiresAt))) throw new PortalError(409, 'not_active', 'Only an active key can be rotated.')
      const issued = { id: minted.row.id, secret: minted.secret }
      await audit('key.rotated', key.name, `${clientIdOf(key.kind, key.id)} → ${clientIdOf(key.kind, issued.id)}`)
      ports.keyChanged(key.id)
      return json({ key: publicKey((await registry.keyById(issued.id))!, now), secret: issued.secret, retiring: publicKey((await registry.keyById(key.id))!, now) }, 201)
    }
  }

  throw new PortalError(404, 'not_found', 'Not found.')
}

async function adminRoute(request: Request, path: string, ports: PortalPorts, actor: string): Promise<Response> {
  const url = new URL(request.url)
  const { registry } = ports
  const now = ports.now()
  const method = request.method

  if (path === '/organisations' && method === 'GET') {
    const days = daysParam(url)
    const scope = { from: utcDay(now - (days - 1) * 86_400_000), to: utcDay(now) }
    const [organisations, counts, byOrg, byDay, byEndpoint, byDataset, last] = await Promise.all([
      registry.allOrganisations(),
      registry.keyCounts(),
      ports.usage.totals(scope, ['org_id']),
      ports.usage.totals(scope, ['day']),
      ports.usage.totals(scope, ['endpoint']),
      ports.usage.totals(scope, ['dataset']),
      ports.usage.lastCallDays(),
    ])
    const calls = new Map(byOrg.map((row) => [row.group[0]!, row]))
    const perDay = new Map(byDay.map((row) => [row.group[0]!, row]))
    const series: JsonObject[] = []
    for (let offset = days - 1; offset >= 0; offset--) {
      const day = utcDay(now - offset * 86_400_000)
      series.push({ day, calls: perDay.get(day)?.calls ?? 0, errors: perDay.get(day)?.errors ?? 0 })
    }
    return json({
      range: { ...scope, days },
      total: { organisations: organisations.length, calls: byOrg.reduce((sum, row) => sum + row.calls, 0), errors: byOrg.reduce((sum, row) => sum + row.errors, 0) },
      by_day: series,
      by_endpoint: rows(byEndpoint, 'endpoint'),
      by_dataset: rows(byDataset.filter((row) => row.group[0]), 'dataset').slice(0, 25),
      organisations: organisations.map((org) => ({
        ...publicOrganisation(org),
        owner_email: org.ownerEmail,
        owner_verified: org.ownerVerified,
        keys_active: counts.get(org.id)?.active ?? 0,
        keys_total: counts.get(org.id)?.total ?? 0,
        calls: calls.get(org.id)?.calls ?? 0,
        errors: calls.get(org.id)?.errors ?? 0,
        last_call_day: last.get(org.id) ?? null,
      })),
    })
  }

  // Datasets withheld from one organisation or from everyone (a publisher's request, a licence limit).
  if (path === '/rules' && method === 'GET') {
    const rules = await ports.rules.all()
    return json({ rules: rules.map((rule) => ({ dataset_id: rule.datasetId, org_id: rule.orgId, reason: rule.reason, created_by: rule.createdBy, created_at: rule.createdAt })) })
  }
  if (path === '/rules' && (method === 'PUT' || method === 'DELETE')) {
    const input = await body(request)
    const datasetId = typeof input.dataset_id === 'string' ? input.dataset_id.trim() : ''
    const orgId = typeof input.org_id === 'string' ? input.org_id.trim() : ''
    if (!catalogue().has(datasetId)) throw new PortalError(422, 'invalid_field', `There is no dataset called “${datasetId}”.`, { field: 'dataset_id' })
    if (orgId && !(await registry.organisationById(orgId))) throw new PortalError(422, 'invalid_field', 'No such organisation.', { field: 'org_id' })
    if (method === 'DELETE') await ports.rules.remove(datasetId, orgId)
    else await ports.rules.set({ datasetId, orgId, reason: text(input.reason, 'reason', 'Reason', 3, 200), createdBy: actor, createdAt: new Date(now).toISOString() })
    if (orgId) {
      await ports.audit.record({ orgId, at: new Date(now).toISOString(), actor: 'developing-country.org', action: method === 'DELETE' ? 'dataset.restored' : 'dataset.withheld', target: datasetId, detail: method === 'DELETE' ? '' : String(input.reason ?? '') })
      for (const key of await registry.keysOf(orgId)) ports.keyChanged(key.id)
    }
    return json({ ok: true })
  }

  const orgMatch = /^\/organisations\/(org_[a-z2-9]{12})(\/suspend|\/unsuspend)?$/.exec(path)
  if (orgMatch) {
    const org = await registry.organisationById(orgMatch[1]!)
    if (!org) throw new PortalError(404, 'not_found', 'No such organisation.')
    if (!orgMatch[2] && method === 'PATCH') {
      const input = await body(request)
      const quota = input.monthly_quota
      if (quota !== null && (typeof quota !== 'number' || !Number.isInteger(quota) || quota < 0 || quota > 1_000_000_000)) {
        throw new PortalError(422, 'invalid_field', 'The monthly quota must be a whole number of calls, or null for the default.', { field: 'monthly_quota' })
      }
      await registry.setMonthlyQuota(org.id, quota)
      await ports.audit.record({ orgId: org.id, at: new Date(now).toISOString(), actor: 'developing-country.org', action: 'quota.changed', target: '', detail: quota === null ? 'default' : String(quota) })
      for (const key of await registry.keysOf(org.id)) ports.keyChanged(key.id)
      return json(await organisationBundle(ports, { ...org, monthlyQuota: quota }))
    }
    if (!orgMatch[2] && method === 'GET') {
      const [members, activity, rules] = await Promise.all([ports.team.members(org.id), ports.audit.recent(org.id, 50), ports.rules.all()])
      return json({
        ...(await organisationBundle(ports, org)),
        owner_email: org.ownerEmail,
        usage: await usageSummary(ports.usage, now, daysParam(url), org.id),
        members: members.map((member) => ({ email: member.email, role: member.role, status: member.status })),
        activity: activity.map((entry) => ({ at: entry.at, actor: entry.actor, action: entry.action, target: entry.target, detail: entry.detail })),
        withheld: rules.filter((rule) => rule.orgId === org.id || rule.orgId === '').map((rule) => ({ dataset_id: rule.datasetId, org_id: rule.orgId, reason: rule.reason })),
      })
    }
    if (orgMatch[2] && method === 'POST') {
      const suspended = orgMatch[2] === '/suspend'
      await registry.setOrganisationSuspended(org.id, suspended)
      for (const key of await registry.keysOf(org.id)) ports.keyChanged(key.id)
      return json(await organisationBundle(ports, { ...org, status: suspended ? 'suspended' : 'active' }))
    }
  }

  const keyMatch = /^\/keys\/([a-z2-9]{12})\/(suspend|unsuspend)$/.exec(path)
  if (keyMatch && method === 'POST') {
    const key = await registry.keyById(keyMatch[1]!)
    if (!key) throw new PortalError(404, 'not_found', 'No such key.')
    const suspend = keyMatch[2] === 'suspend'
    if (key.status === 'revoked') throw new PortalError(409, 'not_active', 'A revoked key cannot be suspended or restored.')
    const reason = suspend ? text((await body(request)).reason ?? 'Suspended by developing-country.org', 'reason', 'Reason', 1, 200) : null
    await registry.setKeySuspended(key.id, suspend, reason)
    ports.keyChanged(key.id)
    return json({ key: publicKey((await registry.keyById(key.id))!, now) })
  }

  throw new PortalError(404, 'not_found', 'Not found.')
}
