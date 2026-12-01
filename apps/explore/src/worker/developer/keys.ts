// API key format, generation and parsing. Pure: no bindings, no clock.
//
//   dc_live_k3m9x2p7q4wz_8fJ2…        production
//   dc_dev_k3m9x2p7q4wz_8fJ2…         development
//   └prefix┘└─ key id ─┘ └ secret ┘
//
// "Client id and token" maps onto one string. The client id is the prefix plus
// the key id (dc_live_k3m9x2p7q4wz): public, shown in the portal and in usage.
// The token is the secret after the last underscore: shown once, stored only as
// a SHA-256 hash of the whole key. A caller sends the whole key as a Bearer
// token or X-API-Key, or the two halves as HTTP Basic (client id : token).

export type EnvironmentKind = 'development' | 'production'

export const KEY_PREFIX = { development: 'dc_dev_', production: 'dc_live_' } as const satisfies Record<EnvironmentKind, string>

const KEY_ID_ALPHABET = 'abcdefghijkmnpqrstuvwxyz23456789'
const SECRET_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789'
const KEY_ID_LENGTH = 12
const SECRET_LENGTH = 32
const KEY_PATTERN = /^dc_(dev|live)_([a-z2-9]{12})_([A-Za-z0-9]{32})$/

export interface ParsedKey {
  kind: EnvironmentKind
  keyId: string
  /** The whole key string: what gets hashed. */
  full: string
}

export interface NewKey extends ParsedKey {
  clientId: string
  secret: string
  hint: string
}

/** Unbiased pick from an alphabet (rejection sampling over random bytes). */
function randomString(alphabet: string, length: number): string {
  const limit = 256 - (256 % alphabet.length)
  let out = ''
  while (out.length < length) {
    const bytes = crypto.getRandomValues(new Uint8Array(length * 2))
    for (const byte of bytes) {
      if (byte >= limit) continue
      out += alphabet[byte % alphabet.length]
      if (out.length === length) break
    }
  }
  return out
}

export function clientIdOf(kind: EnvironmentKind, keyId: string): string {
  return `${KEY_PREFIX[kind]}${keyId}`
}

export function generateKey(kind: EnvironmentKind): NewKey {
  const keyId = randomString(KEY_ID_ALPHABET, KEY_ID_LENGTH)
  const secret = randomString(SECRET_ALPHABET, SECRET_LENGTH)
  const clientId = clientIdOf(kind, keyId)
  return { kind, keyId, clientId, secret, full: `${clientId}_${secret}`, hint: secret.slice(-4) }
}

export function parseKey(value: string): ParsedKey | null {
  const match = KEY_PATTERN.exec(value.trim())
  if (!match) return null
  return { kind: match[1] === 'live' ? 'production' : 'development', keyId: match[2]!, full: match[0] }
}

/** Short random id for organisations and environments, e.g. org_k3m9x2p7q4wz. */
export function newId(prefix: 'org' | 'env'): string {
  return `${prefix}_${randomString(KEY_ID_ALPHABET, KEY_ID_LENGTH)}`
}

export async function hashKey(full: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(full))
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

/** Compare two hex digests without leaking where they first differ. */
export function sameHash(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}

/**
 * The key a request presents, from (in order) `Authorization: Bearer`,
 * `X-API-Key`, or `Authorization: Basic` with the client id as user and the
 * token as password. Returns 'malformed' when a credential is present but is
 * not shaped like one of our keys, so the caller can say so in the 401.
 */
export function keyFromRequest(headers: Headers): ParsedKey | 'missing' | 'malformed' {
  const authorization = headers.get('authorization')?.trim() ?? ''
  const apiKey = headers.get('x-api-key')?.trim() ?? ''
  let presented = ''
  const bearer = /^Bearer\s+(\S+)$/i.exec(authorization)
  const basic = /^Basic\s+([A-Za-z0-9+/=]+)$/i.exec(authorization)
  if (bearer) presented = bearer[1]!
  else if (apiKey) presented = apiKey
  else if (basic) {
    try {
      const decoded = atob(basic[1]!)
      const split = decoded.indexOf(':')
      if (split > 0) presented = `${decoded.slice(0, split)}_${decoded.slice(split + 1)}`
    } catch {
      return 'malformed'
    }
  } else if (authorization) return 'malformed'
  if (!presented) return 'missing'
  return parseKey(presented) ?? 'malformed'
}
