// Runs the real Better Auth instance on the real migrations: sign up with a
// password, then attach a provider account the way a Google sign-in does.
import { describe, expect, test } from 'bun:test'
import { ACCESS_TABLES, appliesTo, discardUnconfirmedAccess } from './accountLinkGuard'
import { OAUTH_PROVIDER_TABLES, getAuth } from './betterAuth'
import { TestD1 } from './testing/d1'
import type { Env } from './types'

const ORIGIN = 'https://example.org'

function setup(from?: string) {
  const db = new TestD1().migrate()
  const env = { DB: db as unknown as D1Database, BETTER_AUTH_SECRET: 'k9Q2v7Lm4Zx8Rt1Wp6Ys3Nd5Hb0Jc2Fg', BETTER_AUTH_URL: ORIGIN, BASE_PATH: '', ACCOUNT_LINK_GUARD_FROM: from } as Env
  const count = (table: string, userId: string, extra = '') =>
    (db.sqlite.query(`SELECT COUNT(*) AS n FROM "${table}" WHERE "userId" = ? ${extra}`).get(userId) as { n: number }).n
  return { db, env, count }
}

async function signUp(env: Env, email: string): Promise<string> {
  const result = await getAuth(env).api.signUpEmail({ body: { email, password: 'attacker-chosen-password', name: 'Someone' } })
  return result.user.id
}

async function linkGoogle(env: Env, userId: string) {
  const context = await getAuth(env).$context
  return context.internalAdapter.linkAccount({ providerId: 'google', accountId: `google-${userId}`, userId })
}

describe('linking a provider to an unconfirmed account', () => {
  test('discards the password and every session set up before the link', async () => {
    const { db, env, count } = setup()
    const userId = await signUp(env, 'victim@example.org')
    expect(count('account', userId, `AND "providerId" = 'credential'`)).toBe(1)
    expect(count('session', userId)).toBe(1)
    db.sqlite.run('PRAGMA foreign_keys = OFF')
    db.sqlite.run(`INSERT INTO "oauthRefreshToken" ("id", "token", "clientId", "userId", "expiresAt", "createdAt", "scopes") VALUES ('r1', 't1', 'client', ?, 0, 0, 'openid')`, [userId])
    db.sqlite.run('PRAGMA foreign_keys = ON')
    expect(count('oauthRefreshToken', userId)).toBe(1)

    await linkGoogle(env, userId)

    expect(count('account', userId, `AND "providerId" = 'credential'`)).toBe(0)
    expect(count('account', userId, `AND "providerId" = 'google'`)).toBe(1)
    expect(count('session', userId)).toBe(0)
    expect(count('oauthRefreshToken', userId)).toBe(0)
    // The password the first registrant chose no longer signs in.
    const signIn = await getAuth(env).api.signInEmail({ body: { email: 'victim@example.org', password: 'attacker-chosen-password' }, asResponse: true })
    expect(signIn.status).toBe(401)
  })

  test('leaves a confirmed account, and other people, alone', async () => {
    const { db, env, count } = setup()
    const confirmed = await signUp(env, 'confirmed@example.org')
    const bystander = await signUp(env, 'bystander@example.org')
    db.sqlite.run(`UPDATE "user" SET "emailVerified" = 1 WHERE "id" = ?`, [confirmed])

    await linkGoogle(env, confirmed)

    for (const userId of [confirmed, bystander]) {
      expect(count('account', userId, `AND "providerId" = 'credential'`)).toBe(1)
      expect(count('session', userId)).toBe(1)
    }
  })

  test('an account created before the cutoff keeps its password, sessions and grants', async () => {
    const tomorrow = new Date(Date.now() + 86_400_000).toISOString()
    const { env, count } = setup(tomorrow)
    const existing = await signUp(env, 'beta-user@example.org')
    await linkGoogle(env, existing)
    expect(count('account', existing, `AND "providerId" = 'credential'`)).toBe(1)
    expect(count('account', existing, `AND "providerId" = 'google'`)).toBe(1)
    expect(count('session', existing)).toBe(1)

    const yesterday = new Date(Date.now() - 86_400_000).toISOString()
    const later = setup(yesterday)
    const fresh = await signUp(later.env, 'new-developer@example.org')
    await linkGoogle(later.env, fresh)
    expect(later.count('account', fresh, `AND "providerId" = 'credential'`)).toBe(0)
    expect(later.count('session', fresh)).toBe(0)
  })

  test('the cutoff compares dates however the database stored them, and a bad setting covers everyone', () => {
    expect(appliesTo('2026-11-30T10:00:00.000Z', '2026-12-01')).toBe(false)
    expect(appliesTo('2026-12-01T00:00:00.000Z', '2026-12-01')).toBe(true)
    expect(appliesTo(Date.parse('2026-12-05T00:00:00Z'), '2026-12-01')).toBe(true)
    expect(appliesTo(Date.parse('2026-11-05T00:00:00Z'), '2026-12-01')).toBe(false)
    expect(appliesTo('2020-01-01T00:00:00.000Z', undefined)).toBe(true)
    expect(appliesTo('2020-01-01T00:00:00.000Z', 'next tuesday')).toBe(true)
  })

  test('does nothing for a password account or a user that does not exist yet', async () => {
    const { env, count } = setup()
    const userId = await signUp(env, 'new@example.org')
    expect(await discardUnconfirmedAccess(env.DB, { providerId: 'credential', userId })).toBe(false)
    expect(await discardUnconfirmedAccess(env.DB, { providerId: 'google', userId: 'not-created-yet' })).toBe(false)
    expect(count('session', userId)).toBe(1)
  })

  test('covers the provider tables under the names Better Auth is configured with', () => {
    expect(ACCESS_TABLES).toContain(OAUTH_PROVIDER_TABLES.accessToken)
    expect(ACCESS_TABLES).toContain(OAUTH_PROVIDER_TABLES.consent)
  })
})
