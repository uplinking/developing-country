// Technology adapters for the ports that are not D1: the rate-limit binding,
// Analytics Engine, Cloudflare Email Sending, and DNS-over-HTTPS. Each takes
// the binding it wraps; none reads `env`.

import type { EnvironmentKind } from './keys'
import { PORTAL_LIMITS, RATE_LIMITS } from './limits'
import type { Admission, ApiCall, CallLimiter, CallRecorder, KeyDirectory, KeyGrant, Mail, Mailer, WebsiteCheck, WebsiteVerdict } from './ports'

/** The Workers Rate Limiting binding: approximate, per Cloudflare location, no remaining count. */
export interface RateLimitBinding {
  limit(options: { key: string }): Promise<{ success: boolean }>
}

/**
 * Fixed-window counter held in memory. Used in tests and in local development
 * when the bindings are absent. It is exact within one isolate only, so it is
 * never the production limiter.
 */
export function makeMemoryLimiter(now: () => number, limits: Record<EnvironmentKind, { limit: number; windowSeconds: number }> = RATE_LIMITS): CallLimiter {
  const windows = new Map<string, { window: number; count: number }>()
  return {
    async admit(keyId, kind): Promise<Admission> {
      const { limit, windowSeconds } = limits[kind]
      const window = Math.floor(now() / (windowSeconds * 1000))
      const current = windows.get(keyId)
      const count = current && current.window === window ? current.count + 1 : 1
      windows.set(keyId, { window, count })
      if (windows.size > 10_000) windows.clear()
      return { allowed: count <= limit, limit, windowSeconds, remaining: Math.max(0, limit - count) }
    },
  }
}

export function makeBindingLimiter(bindings: Partial<Record<EnvironmentKind, RateLimitBinding>>, fallback: CallLimiter): CallLimiter {
  return {
    async admit(keyId, kind): Promise<Admission> {
      const binding = bindings[kind]
      if (!binding) return fallback.admit(keyId, kind)
      const { limit, windowSeconds } = RATE_LIMITS[kind]
      try {
        const { success } = await binding.limit({ key: keyId })
        return { allowed: success, limit, windowSeconds }
      } catch (error) {
        // A limiter fault must not take the API down with it.
        console.error('api_rate_limit_failed', error)
        return { allowed: true, limit, windowSeconds }
      }
    },
  }
}

export interface AnalyticsBinding {
  writeDataPoint(point: { indexes?: string[]; blobs?: string[]; doubles?: number[] }): void
}

/**
 * Raw call log in Workers Analytics Engine: one point per call, including
 * calls with no valid key. Column positions are a contract with
 * scripts/api-usage.sql: append, never reorder.
 */
export function makeAnalyticsRecorder(dataset: AnalyticsBinding | undefined): CallRecorder {
  return {
    async record(call: ApiCall) {
      if (!dataset) return
      dataset.writeDataPoint({
        indexes: [call.orgId || 'anonymous'],
        blobs: [call.keyId, call.orgId, call.environmentId, call.kind, call.endpoint, call.dataset.slice(0, 96), String(call.status)],
        doubles: [call.ms, call.status],
      })
    },
  }
}

/** Fan a call out to several recorders; one failing does not stop the others. */
export function recordToAll(...recorders: CallRecorder[]): CallRecorder {
  return {
    async record(call) {
      const results = await Promise.allSettled(recorders.map((recorder) => recorder.record(call)))
      const failed = results.find((result): result is PromiseRejectedResult => result.status === 'rejected')
      if (failed) throw failed.reason
    },
  }
}

interface CachedGrant {
  at: number
  grant: KeyGrant | null
}

// Settled values only: a promise started in one request must never be awaited
// by another (Workers scope I/O to the request that began it).
const grantCache = new Map<string, CachedGrant>()
const missCache = new Map<string, CachedGrant>()
const GRANT_CACHE_SIZE = 5_000
const MISS_CACHE_SIZE = 2_000

/** Insert, dropping the oldest entry when full (a Map iterates in insertion order). */
function remember(cache: Map<string, CachedGrant>, size: number, keyId: string, entry: CachedGrant): void {
  cache.delete(keyId)
  if (cache.size >= size) cache.delete(cache.keys().next().value!)
  cache.set(keyId, entry)
}

/**
 * Remembers each key's grant for a minute per isolate, so a busy key costs one
 * D1 point read a minute rather than one per call. The price is that a
 * revocation or suspension takes up to that long to reach every isolate.
 * Unknown ids are remembered separately, so a flood of invented keys cannot
 * push real grants out.
 */
export function cachedKeyDirectory(
  inner: KeyDirectory,
  now: () => number,
  cache: Map<string, CachedGrant> = grantCache,
  misses: Map<string, CachedGrant> = missCache,
): KeyDirectory {
  const ttl = PORTAL_LIMITS.keyCacheSeconds * 1000
  return {
    async findGrant(keyId) {
      const hit = cache.get(keyId) ?? misses.get(keyId)
      if (hit && now() - hit.at < ttl) return hit.grant
      const grant = await inner.findGrant(keyId)
      if (grant) {
        misses.delete(keyId)
        remember(cache, GRANT_CACHE_SIZE, keyId, { at: now(), grant })
      } else remember(misses, MISS_CACHE_SIZE, keyId, { at: now(), grant: null })
      return grant
    },
  }
}

/** Drop a key from this isolate's cache after the portal changes it. */
export function forgetGrant(keyId: string): void {
  grantCache.delete(keyId)
  missCache.delete(keyId)
}

/** Cloudflare Email Sending binding (`send_email`), structured-message form. */
export interface EmailBinding {
  send(message: { to: string; from: { email: string; name: string }; subject: string; text: string; html: string }): Promise<unknown>
}

export function makeMailer(binding: EmailBinding | undefined, from: string | undefined, options: { logToConsole: boolean }): Mailer {
  const sender = from?.trim()
  if (binding && sender) {
    return {
      configured: true,
      async send(mail: Mail) {
        await binding.send({ to: mail.to, from: { email: sender, name: 'Developing Country' }, subject: mail.subject, text: mail.text, html: mail.html })
      },
    }
  }
  if (options.logToConsole) {
    // Local development only (DEV_AUTH=1): the verification link lands in the terminal.
    return {
      configured: true,
      async send(mail: Mail) {
        console.log(`[mail] to=${mail.to} subject=${mail.subject}\n${mail.text}`)
      },
    }
  }
  return {
    configured: false,
    async send() {
      throw new Error('Email sending is not configured: bind EMAIL and set PORTAL_EMAIL_FROM.')
    },
  }
}

const HOST_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/

/** Syntax only: an http(s) URL on a public-looking host name. */
export function normaliseWebsite(input: string): WebsiteVerdict {
  const trimmed = input.trim()
  if (!trimmed) return { ok: false, reason: 'Enter your website.' }
  if (trimmed.length > 200) return { ok: false, reason: 'That address is too long.' }
  let url: URL
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`)
  } catch {
    return { ok: false, reason: 'That is not a web address. Try something like https://example.org.' }
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return { ok: false, reason: 'The address must start with https:// or http://.' }
  if (url.username || url.password) return { ok: false, reason: 'Leave out the user name and password.' }
  if (url.port) return { ok: false, reason: 'Leave out the port number.' }
  const host = url.hostname.toLowerCase().replace(/\.$/, '')
  const labels = host.split('.')
  const tld = labels.at(-1) ?? ''
  if (labels.length < 2 || !labels.every((label) => HOST_LABEL.test(label)) || !/^[a-z]{2,}$|^xn--/.test(tld)) {
    return { ok: false, reason: 'Use a public website address, such as https://example.org.' }
  }
  if (['localhost', 'local', 'internal', 'test', 'example', 'invalid'].includes(tld)) {
    return { ok: false, reason: 'Use a public website address, not a local one.' }
  }
  url.hostname = host
  url.hash = ''
  return { ok: true, url: url.toString() }
}

/**
 * Confirms the host exists by asking a public resolver (DNS over HTTPS). It
 * never fetches the website itself, so a registration cannot make this Worker
 * call an address of the registrant's choosing. Only a definite "no such
 * domain" refuses; a resolver fault lets the registration through.
 */
export function makeWebsiteCheck(resolve: (url: string, init: RequestInit) => Promise<Response> = fetch): WebsiteCheck {
  return {
    async check(input) {
      const verdict = normaliseWebsite(input)
      if (!verdict.ok) return verdict
      const host = new URL(verdict.url).hostname
      try {
        const response = await resolve(`https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(host)}&type=A`, {
          headers: { Accept: 'application/dns-json' },
          signal: AbortSignal.timeout(3000),
        })
        if (response.ok) {
          const answer = (await response.json()) as { Status?: number }
          if (answer.Status === 3) return { ok: false, reason: `We could not find ${host}. Check the spelling of your website.` }
        }
      } catch {
        /* resolver unavailable: accept on syntax alone */
      }
      return verdict
    },
  }
}
