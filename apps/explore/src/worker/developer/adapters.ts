// Technology adapters for the ports that are not D1: the rate-limit binding,
// Analytics Engine, Cloudflare Email Sending, and DNS-over-HTTPS. Each takes
// the binding it wraps; none reads `env`.

import type { EnvironmentKind } from './keys'
import { ANONYMOUS_LIMIT, PORTAL_LIMITS, RATE_LIMITS } from './limits'
import type { Admission, ApiCall, BotCheck, CallLimiter, CallRecorder, KeyDirectory, KeyGrant, Mail, Mailer, QuotaNotifier, WebsiteCheck, WebsiteVerdict } from './ports'

/** The Workers Rate Limiting binding: approximate, per Cloudflare location, no remaining count. */
export interface RateLimitBinding {
  limit(options: { key: string }): Promise<{ success: boolean }>
}

/**
 * Fixed-window counter held in memory. It is exact within one isolate, which is
 * where one caller's burst lands, so production asks it before the binding.
 */
export function makeMemoryLimiter(now: () => number, limits: Record<EnvironmentKind, { limit: number; windowSeconds: number }> = RATE_LIMITS): CallLimiter {
  const windows = new Map<string, { window: number; count: number }>()
  const count = (key: string, limit: number, windowSeconds: number): Admission => {
    const window = Math.floor(now() / (windowSeconds * 1000))
    const current = windows.get(key)
    const used = current && current.window === window ? current.count + 1 : 1
    windows.set(key, { window, count: used })
    if (windows.size > 10_000) windows.clear()
    return { allowed: used <= limit, limit, windowSeconds, remaining: Math.max(0, limit - used) }
  }
  return {
    admit: async (keyId, kind) => count(`key:${keyId}`, limits[kind].limit, limits[kind].windowSeconds),
    admitAnonymous: async (address) => count(`ip:${address}`, ANONYMOUS_LIMIT.limit, ANONYMOUS_LIMIT.windowSeconds),
  }
}

/**
 * The production limiter: the in-memory counter first, then the binding.
 *
 * Measured on the live API on 2 December 2026, the binding alone let about 990
 * calls through on a key then limited to 120 a minute before its first refusal: its counts are
 * approximate and catch up in the background. The counter refuses the call that
 * passes the limit within this isolate; the binding still adds what it knows
 * about the other isolates in the same Cloudflare location.
 */
export function makeBindingLimiter(bindings: Partial<Record<EnvironmentKind | 'anonymous', RateLimitBinding>>, local: CallLimiter): CallLimiter {
  // A limiter fault must not take the API down with it: on error, let the call through.
  const ask = async (binding: RateLimitBinding | undefined, key: string, counted: Admission): Promise<Admission> => {
    if (!binding) return counted
    const { limit, windowSeconds } = counted
    if (!counted.allowed) return { allowed: false, limit, windowSeconds }
    try {
      const { success } = await binding.limit({ key })
      return { allowed: success, limit, windowSeconds }
    } catch (error) {
      console.error('api_rate_limit_failed', error)
      return { allowed: true, limit, windowSeconds }
    }
  }
  return {
    admit: async (keyId, kind) => ask(bindings[kind], keyId, await local.admit(keyId, kind)),
    admitAnonymous: async (address) => ask(bindings.anonymous, address, await local.admitAnonymous(address)),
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
        blobs: [call.keyId, call.orgId, call.environmentId, call.kind, call.endpoint, call.dataset.slice(0, 96), String(call.status), call.code, call.requestId.slice(0, 64)],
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

const noticesHandled = new Set<string>()
const escapeHtml = (value: string): string => value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`)

/**
 * Quota warnings by email: once per organisation, month and level. `claim`
 * records that a warning is being sent and answers false if it already was;
 * `contact` finds where to send it.
 */
export function makeQuotaNotifier(deps: {
  mailer: Mailer
  claim: (orgId: string, month: string, level: number) => Promise<boolean>
  contact: (orgId: string) => Promise<{ name: string; email: string } | null>
  portalUrl: string
}): QuotaNotifier {
  return {
    async crossed(orgId, month, level, used, quota) {
      if (!deps.mailer.configured) return
      // Once this isolate has dealt with a warning it does not ask the database again.
      const slot = `${orgId}:${month}:${level}`
      if (noticesHandled.has(slot)) return
      if (noticesHandled.size > 5_000) noticesHandled.clear()
      noticesHandled.add(slot)
      if (!(await deps.claim(orgId, month, level))) return
      const org = await deps.contact(orgId)
      if (!org) return
      const figures = `${used.toLocaleString('en-GB')} of ${quota.toLocaleString('en-GB')} calls`
      const subject = level === 100 ? 'Your developing-country.org API quota is used up' : 'You have used 80% of your developing-country.org API quota'
      const body =
        level === 100
          ? `${org.name} has used its monthly API quota (${figures} in ${month}). Further calls get 429 quota_exceeded until the first of next month (UTC). If you need more, reply to this email and tell us what you are building.`
          : `${org.name} has used ${figures} this month (${month}). At 100% further calls get 429 quota_exceeded until the first of next month (UTC). If you expect to need more, reply to this email and tell us what you are building.`
      const text = `${body}\n\nUsage: ${deps.portalUrl}/usage\n\nDeveloping Country`
      await deps.mailer.send({ to: org.email, subject, text, html: `<p>${escapeHtml(body)}</p><p><a href="${deps.portalUrl}/usage">See your usage</a></p><p>Developing Country</p>` })
    },
  }
}

/**
 * Cloudflare Turnstile, checked when an organisation registers. Switched off
 * (every check passes) until both keys are set, so nothing breaks before the
 * widget exists.
 */
export function makeBotCheck(siteKey: string | undefined, secret: string | undefined, post: (url: string, init: RequestInit) => Promise<Response> = fetch): BotCheck {
  const site = siteKey?.trim()
  const key = secret?.trim()
  if (!site || !key) return { siteKey: null, verify: async () => true }
  return {
    siteKey: site,
    async verify(token, address) {
      if (!token) return false
      try {
        const response = await post('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ secret: key, response: token, remoteip: address }),
          signal: AbortSignal.timeout(5000),
        })
        const result = (await response.json()) as { success?: boolean }
        return result.success === true
      } catch (error) {
        // The check exists to stop bots; if Cloudflare cannot be reached, a real person should not be locked out.
        console.error('bot_check_unreachable', error)
        return true
      }
    },
  }
}
