// Ports for the developer portal and the keyed API. Each is named for what a
// caller needs, not for the technology behind it: SQL, table names and binding
// calls live in the adapters (d1Store.ts, adapters.ts). Only the composition
// root (compose.ts, called from the Worker's fetch handler) touches `env`.

import type { EnvironmentKind } from './keys'

export type KeyStatus = 'active' | 'revoked' | 'suspended'
export type OrganisationStatus = 'active' | 'suspended'

/** What the API gateway needs to know about a presented key. */
export interface KeyGrant {
  keyId: string
  orgId: string
  environmentId: string
  kind: EnvironmentKind
  secretHash: string
  status: KeyStatus
  /** ISO time after which a rotated-out key stops working; null for a current key. */
  expiresAt: string | null
  orgStatus: OrganisationStatus
  /** Web origins that may use this key from a browser. Empty: server-side only. */
  allowedOrigins: string[]
  /** Dataset ids this key may read. Empty: every dataset. */
  allowedDatasets: string[]
  /** Dataset ids withheld from this organisation or from everyone, with the reason shown to the caller. */
  withheld: Record<string, string>
  /** Calls allowed per calendar month for the organisation. */
  monthlyQuota: number
  /** Successful calls the organisation had made in `month` when the grant was read (up to a minute old). */
  monthCalls: number
  /** The UTC month `monthCalls` is for, YYYY-MM. */
  month: string
}

export interface KeyDirectory {
  findGrant(keyId: string): Promise<KeyGrant | null>
}

export interface Admission {
  allowed: boolean
  /** Calls allowed per window for this kind of key. */
  limit: number
  windowSeconds: number
  /** Calls left in the window, when the limiter can tell. */
  remaining?: number
}

export interface CallLimiter {
  admit(keyId: string, kind: EnvironmentKind): Promise<Admission>
  /** Calls with no valid key, counted per caller address. */
  admitAnonymous(address: string): Promise<Admission>
}

/** One API call, as metered. */
export interface ApiCall {
  /** Empty when the call carried no valid key (401). */
  keyId: string
  orgId: string
  environmentId: string
  kind: EnvironmentKind | ''
  /** Route id, e.g. `datasets.rows`. */
  endpoint: string
  dataset: string
  status: number
  /** Epoch milliseconds. */
  at: number
  ms: number
  requestId: string
  /** Path and query as called, without the origin. Never holds the key: keys travel in headers. */
  path: string
  /** Problem code when the call failed, else ''. */
  code: string
}

export interface CallRecorder {
  record(call: ApiCall): Promise<void>
}

export interface Organisation {
  id: string
  ownerEmail: string
  name: string
  website: string
  contactEmail: string
  status: OrganisationStatus
  createdAt: string
  /** Calls per calendar month; null means the platform default. */
  monthlyQuota?: number | null
}

export interface Environment {
  id: string
  orgId: string
  name: string
  kind: EnvironmentKind
  createdAt: string
}

/** A key as the portal shows it: never the secret, never its hash. */
export interface ApiKeySummary {
  id: string
  orgId: string
  environmentId: string
  kind: EnvironmentKind
  name: string
  hint: string
  status: KeyStatus
  createdAt: string
  expiresAt: string | null
  revokedAt: string | null
  replacedBy: string | null
  suspendedReason: string | null
  allowedOrigins: string[]
  allowedDatasets: string[]
}

export interface NewKeyRow {
  id: string
  orgId: string
  environmentId: string
  name: string
  secretHash: string
  hint: string
  createdAt: string
  allowedOrigins: string[]
  allowedDatasets?: string[]
}

export interface Registry {
  organisationOf(ownerEmail: string): Promise<Organisation | null>
  organisationById(orgId: string): Promise<Organisation | null>
  /** Creates the organisation and its first environments in one batch. */
  registerOrganisation(org: Organisation, environments: Environment[]): Promise<void>
  updateOrganisation(orgId: string, patch: { name?: string; website?: string }): Promise<void>
  environmentsOf(orgId: string): Promise<Environment[]>
  addEnvironment(environment: Environment): Promise<void>
  keysOf(orgId: string): Promise<ApiKeySummary[]>
  keyById(keyId: string): Promise<ApiKeySummary | null>
  /** Adds a key unless the environment already holds `maxActive` active ones. False if it was full. */
  addKey(key: NewKeyRow, maxActive: number): Promise<boolean>
  /** Issues `replacement` and starts the old key's grace period in one step. False if the old key was no longer active. */
  rotateKey(oldKeyId: string, replacement: NewKeyRow, expiresAt: string): Promise<boolean>
  renameKey(keyId: string, name: string): Promise<void>
  setKeyOrigins(keyId: string, origins: string[]): Promise<void>
  setKeyDatasets(keyId: string, datasets: string[]): Promise<void>
  setMonthlyQuota(orgId: string, quota: number | null): Promise<void>
  revokeKey(keyId: string, at: string): Promise<void>
  /** Owner only. Suspending never un-revokes a key. */
  setKeySuspended(keyId: string, suspended: boolean, reason: string | null): Promise<void>
  setOrganisationSuspended(orgId: string, suspended: boolean): Promise<void>
  /** Owner only: every organisation, with whether its account email is verified. */
  allOrganisations(): Promise<Array<Organisation & { ownerVerified: boolean }>>
  /** Owner only: active and total key counts per organisation id. */
  keyCounts(): Promise<Map<string, { active: number; total: number }>>
}

export interface UsageScope {
  /** Limit to one organisation; omit for the owner's all-organisation views. */
  orgId?: string
  /** Inclusive UTC days, YYYY-MM-DD. */
  from: string
  to: string
}

export type UsageDimension = 'day' | 'key_id' | 'environment_id' | 'endpoint' | 'dataset' | 'org_id' | 'status'

export interface UsageRow {
  /** One value per requested dimension, in the order asked. */
  group: string[]
  calls: number
  /** Calls answered with a 4xx or 5xx status. */
  errors: number
}

export interface UsageReader {
  totals(scope: UsageScope, by: UsageDimension[]): Promise<UsageRow[]>
  /** Owner only: the latest UTC day each organisation made a call. */
  lastCallDays(): Promise<Map<string, string>>
}

export interface Mail {
  to: string
  subject: string
  text: string
  html: string
}

export interface Mailer {
  /** False when no sender is configured, so the portal can say so instead of promising an email. */
  readonly configured: boolean
  send(mail: Mail): Promise<void>
}

export type WebsiteVerdict = { ok: true; url: string } | { ok: false; reason: string }

export interface WebsiteCheck {
  /** Normalises the URL and confirms its host exists in public DNS. */
  check(input: string): Promise<WebsiteVerdict>
}

export type MemberRole = 'owner' | 'admin' | 'member'

export interface Member {
  email: string
  orgId: string
  role: MemberRole
  status: 'invited' | 'active'
  invitedBy: string
  createdAt: string
}

/** Who belongs to an organisation, and in what role. */
export interface Team {
  membership(email: string): Promise<Member | null>
  members(orgId: string): Promise<Member[]>
  invite(member: Member): Promise<void>
  activate(email: string): Promise<void>
  /** Withdraws an invitation that has not been taken up. */
  declineInvitation(email: string): Promise<void>
  /** Both act only on a member of `orgId`, so a check made a moment earlier cannot be turned on another organisation. */
  setRole(orgId: string, email: string, role: MemberRole): Promise<void>
  remove(orgId: string, email: string): Promise<void>
  /** The new owner becomes owner and the old one admin, only if `from` is still the owner and `to` still an active member. False if not. */
  transferOwnership(orgId: string, from: string, to: string): Promise<boolean>
}

export interface AuditEntry {
  orgId: string
  at: string
  actor: string
  action: string
  target: string
  detail: string
}

export interface AuditLog {
  record(entry: AuditEntry): Promise<void>
  recent(orgId: string, limit: number): Promise<AuditEntry[]>
  countSince(orgId: string, action: string, since: string): Promise<number>
}

export interface TermsRecord {
  version: string
  acceptedBy: string
  acceptedAt: string
}

export interface TermsLedger {
  latest(orgId: string): Promise<TermsRecord | null>
  accept(orgId: string, record: TermsRecord): Promise<void>
}

export interface DatasetRule {
  datasetId: string
  /** '' withholds the dataset from everyone. */
  orgId: string
  reason: string
  createdBy: string
  createdAt: string
}

export interface DatasetRules {
  all(): Promise<DatasetRule[]>
  set(rule: DatasetRule): Promise<void>
  remove(datasetId: string, orgId: string): Promise<void>
}

export interface LoggedRequest {
  id: string
  keyId: string
  at: number
  path: string
  status: number
  code: string
  ms: number
}

export interface RequestLog {
  recent(orgId: string, filter: { failedOnly: boolean; keyId?: string; limit: number }): Promise<LoggedRequest[]>
  find(orgId: string, requestId: string): Promise<LoggedRequest | null>
}

/** Tells an organisation, once a month per level, that it is near or at its quota. */
export interface QuotaNotifier {
  crossed(orgId: string, month: string, level: 80 | 100, used: number, quota: number): Promise<void>
}

export interface BotCheck {
  /** Public site key for the widget, or null when the check is switched off. */
  readonly siteKey: string | null
  verify(token: string | undefined, address: string): Promise<boolean>
}
