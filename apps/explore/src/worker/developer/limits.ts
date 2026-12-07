// Free limits, kept low on purpose: the data is published tables that change
// monthly at most, so a well-behaved client fetches a table once and keeps it.
// The per-minute numbers must match the `ratelimits` bindings in
// wrangler.jsonc (a test compares them): the binding enforces, this file tells.

import type { EnvironmentKind } from './keys'

export const RATE_LIMITS = {
  production: { limit: 120, windowSeconds: 60 },
  development: { limit: 30, windowSeconds: 60 },
} as const satisfies Record<EnvironmentKind, { limit: number; windowSeconds: 10 | 60 }>

/** Calls with no valid key, per caller address. Matches the API_RATE_ANON binding. */
export const ANONYMOUS_LIMIT = { limit: 20, windowSeconds: 60 } as const

/** Free calls per organisation per calendar month (UTC), unless the owner view sets another figure. */
export const DEFAULT_MONTHLY_QUOTA = 1_000_000

/** Version of the API terms (docs/API_TERMS.md). Raising it asks every organisation to accept again. */
export const TERMS_VERSION = '2026-12-01'

export const PORTAL_LIMITS = {
  membersPerOrganisation: 25,
  /** Invitation emails an organisation may cause in a day. */
  invitationsPerDay: 20,
  datasetsPerKey: 50,
  requestLogDays: 7,
  environmentsPerOrganisation: 6,
  activeKeysPerEnvironment: 10,
  originsPerKey: 10,
  /** A rotated-out key keeps working this long, so a deployment can roll. */
  rotationGraceHours: 24,
  /** A new grant, revocation or suspension reaches every isolate within this time. */
  keyCacheSeconds: 60,
} as const
