/// <reference types="@cloudflare/workers-types" />

import type { MapSession } from './session'
import type { EmailBinding, RateLimitBinding } from './developer/adapters'

export interface Env {
  DATASETS?: R2Bucket
  ASSETS: Fetcher
  TILES: R2Bucket
  VIEWS: R2Bucket
  DB: D1Database
  SESSIONS?: DurableObjectNamespace<MapSession>
  ANALYTICS?: AnalyticsEngineDataset
  // Better Auth core config. SECRET signs sessions/tokens (required in prod);
  // URL is the deployment origin (baseURL for cookies + OAuth redirects).
  BETTER_AUTH_SECRET: string
  BETTER_AUTH_URL?: string
  // Optional comma-separated hostnames whose Client ID Metadata Documents the
  // OAuth server will fetch (e.g. "claude.ai,chatgpt.com"). Unset accepts any
  // public host; see src/worker/cimdFetch.ts.
  CIMD_ALLOWED_HOSTS?: string
  // Stable map/chart links are independent of the OAuth/cookie base URL.
  PUBLIC_VIEW_ORIGIN?: string
  // Path prefix the Worker is mounted under on a custom zone, e.g. "/app"
  // for https://example.org/app. Unset ⇒ root-relative (workers.dev
  // staging, local dev). The fetch handler strips this before internal routing.
  BASE_PATH?: string
  // Social login. Each provider lights up ONLY when both its id + secret are
  // set — email/password works with none of these. Set via `wrangler secret`.
  GOOGLE_CLIENT_ID?: string
  GOOGLE_CLIENT_SECRET?: string
  GITHUB_CLIENT_ID?: string
  GITHUB_CLIENT_SECRET?: string
  // Explicit local-dev opt-in. Only when DEV_AUTH="1" (and no Better Auth
  // session) is the X-Dev-User header trusted. Set in .dev.vars; never in prod.
  DEV_AUTH?: string
  // Legacy PMTiles proxy endpoints are disabled by default. Production clients
  // read the allowlisted archives from the public R2 custom domain instead.
  ENABLE_TILE_COMPAT?: string
  // CPU-heavy spatial operations are opt-in so the Free Workers deployment
  // cannot accidentally exceed its CPU budget.
  ENABLE_HEAVY_SPATIAL?: string
  // Live view authoring quota. VIEW_HOURLY_LIMIT (default 5) applies to every
  // owner; VIEW_EDITOR_EMAILS (comma-separated) and the DEV_AUTH user get
  // VIEW_EDITOR_HOURLY_LIMIT (default 60) for multi-figure articles. Per-owner
  // total view and byte caps are unchanged.
  VIEW_HOURLY_LIMIT?: string
  VIEW_EDITOR_HOURLY_LIMIT?: string
  VIEW_EDITOR_EMAILS?: string
  // Domain-verification token from OpenAI's plugin submission portal, served
  // as plain text at /.well-known/openai-apps-challenge. Public, not a secret.
  OPENAI_APPS_CHALLENGE?: string
  // Keyed data API (/v1) and developer portal. See docs/DEVELOPER_API.md.
  // Per-key rate limits; the numbers live in wrangler.jsonc and must match
  // src/worker/developer/limits.ts. Unbound locally: an in-memory limiter runs.
  API_RATE_LIVE?: RateLimitBinding
  API_RATE_DEV?: RateLimitBinding
  // Calls without a valid key, per caller address.
  API_RATE_ANON?: RateLimitBinding
  // Public CSV export (/api/tables): cache misses per caller address. The number
  // must match TABLE_BUILD_LIMIT in src/worker/tableExport.ts.
  TABLES_RATE?: RateLimitBinding
  // Cloudflare Turnstile for organisation registration. Both unset: no check.
  TURNSTILE_SITE_KEY?: string
  TURNSTILE_SECRET_KEY?: string
  // Raw call log, one point per API call (scripts/api-usage.sql).
  API_USAGE?: AnalyticsEngineDataset
  // Cloudflare Email Sending, for verification email. With PORTAL_EMAIL_FROM
  // unset or the binding absent, no email is sent and the portal says so.
  EMAIL?: EmailBinding
  PORTAL_EMAIL_FROM?: string
  // Comma-separated account emails allowed into the portal's owner view.
  // Unset: nobody. Set as a secret so the addresses stay out of the repo.
  DEVELOPER_PORTAL_OWNERS?: string
  // ISO date. Accounts created on or after it lose an unconfirmed password,
  // sessions and MCP grants when Google or GitHub is linked
  // (src/worker/accountLinkGuard.ts). Earlier accounts are left alone. Unset or
  // unreadable: every account is covered.
  ACCOUNT_LINK_GUARD_FROM?: string
  // Public base of the keyed API. Requests on this host get the API only.
  API_PUBLIC_ORIGIN?: string
}

export interface Identity {
  // Email is the durable identity key — prospects/issues rows key on it, so the
  // switch from Access to Better Auth needs no data migration.
  email: string
  emailVerified: boolean
  mode: 'user' | 'dev'
}
