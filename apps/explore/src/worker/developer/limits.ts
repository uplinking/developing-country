// Free limits. The per-minute numbers must match the `ratelimits` bindings in
// wrangler.jsonc (a test compares them): the binding enforces, this file tells.

import type { EnvironmentKind } from './keys'

export const RATE_LIMITS = {
  production: { limit: 600, windowSeconds: 60 },
  development: { limit: 120, windowSeconds: 60 },
} as const satisfies Record<EnvironmentKind, { limit: number; windowSeconds: 10 | 60 }>

export const PORTAL_LIMITS = {
  environmentsPerOrganisation: 6,
  activeKeysPerEnvironment: 10,
  originsPerKey: 10,
  /** A rotated-out key keeps working this long, so a deployment can roll. */
  rotationGraceHours: 24,
  /** A new grant, revocation or suspension reaches every isolate within this time. */
  keyCacheSeconds: 60,
} as const
