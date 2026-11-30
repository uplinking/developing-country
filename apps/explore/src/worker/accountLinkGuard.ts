// Closes the pre-registration takeover path.
//
// Email sign-up does not confirm the address, and Google / GitHub sign-in is
// allowed to attach to an existing account with the same email (betterAuth.ts,
// accountLinking). Together that let someone register a victim's address with
// a password of their own, wait for the victim to sign in with Google, and
// then share the account: the password and any session opened before the link
// kept working.
//
// The provider has now proved who owns the address, so everything created
// while it was unproven is discarded at the moment of linking: the password,
// every open session and every MCP grant. The rightful owner carries on with
// the provider sign-in and loses nothing they could have trusted.
//
// Runs from Better Auth's `account.create.before` hook, which fires before the
// link marks the email as confirmed.

/** Tables whose rows give access as a user, keyed by "userId". */
export const ACCESS_TABLES = [
  'session',
  'oauthRefreshToken',
  // The provider's renamed tables (OAUTH_PROVIDER_TABLES in betterAuth.ts; a
  // test keeps these names equal, since importing them here would be circular).
  'oauthProviderAccessToken',
  'oauthProviderConsent',
  // Better Auth 1.6 tables, still read for clients connected before the upgrade.
  'oauthAccessToken',
  'oauthConsent',
] as const

export interface LinkedAccount {
  providerId: string
  userId: string
}

/**
 * Call before a provider account is attached to a user. Returns true when the
 * user's email was unconfirmed and their earlier access was discarded.
 */
export async function discardUnconfirmedAccess(db: D1Database, account: LinkedAccount): Promise<boolean> {
  if (account.providerId === 'credential') return false
  const user = await db.prepare('SELECT "emailVerified" FROM "user" WHERE "id" = ?1').bind(account.userId).first<{ emailVerified: number | boolean }>()
  // No row: a new user is being created by this very sign-in. Confirmed: the password is theirs.
  if (!user || user.emailVerified) return false
  await db.batch([
    db.prepare(`DELETE FROM "account" WHERE "userId" = ?1 AND "providerId" = 'credential'`).bind(account.userId),
    ...ACCESS_TABLES.map((table) => db.prepare(`DELETE FROM "${table}" WHERE "userId" = ?1`).bind(account.userId)),
  ])
  console.log(JSON.stringify({ op: 'auth_unconfirmed_access_discarded', provider: account.providerId }))
  return true
}
