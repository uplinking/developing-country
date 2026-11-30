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
  addKey(key: NewKeyRow): Promise<void>
  renameKey(keyId: string, name: string): Promise<void>
  setKeyOrigins(keyId: string, origins: string[]): Promise<void>
  /** Rotation: the old key keeps working until `expiresAt`, and points at its replacement. */
  retireKey(keyId: string, expiresAt: string, replacedBy: string): Promise<void>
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
