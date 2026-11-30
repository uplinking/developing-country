// D1 adapter for the developer portal ports. Tables: migrations/0015.
// Every statement here is a point lookup or a scan bounded by an index on
// org_id or day; nothing reads a whole table except the owner's organisation
// list, which is one row per registered organisation.

import type { EnvironmentKind } from './keys'
import { DEFAULT_MONTHLY_QUOTA, PORTAL_LIMITS } from './limits'
import type {
  ApiCall,
  ApiKeySummary,
  CallRecorder,
  Environment,
  KeyDirectory,
  KeyGrant,
  KeyStatus,
  NewKeyRow,
  Organisation,
  OrganisationStatus,
  Registry,
  UsageDimension,
  UsageReader,
  UsageRow,
  UsageScope,
} from './ports'

interface OrganisationRow {
  id: string
  owner_email: string
  name: string
  website: string
  contact_email: string
  status: OrganisationStatus
  created_at: string
  monthly_quota: number | null
}

interface EnvironmentRow {
  id: string
  org_id: string
  name: string
  kind: EnvironmentKind
  created_at: string
}

interface KeyRow {
  id: string
  org_id: string
  environment_id: string
  kind: EnvironmentKind
  name: string
  hint: string
  status: KeyStatus
  created_at: string
  expires_at: string | null
  revoked_at: string | null
  replaced_by: string | null
  suspended_reason: string | null
  allowed_origins: string
  allowed_datasets: string
}

const KEY_COLUMNS = `k."id", k."org_id", k."environment_id", e."kind", k."name", k."hint", k."status",
  k."created_at", k."expires_at", k."revoked_at", k."replaced_by", k."suspended_reason", k."allowed_origins", k."allowed_datasets"`

function organisation(row: OrganisationRow): Organisation {
  return {
    id: row.id,
    ownerEmail: row.owner_email,
    name: row.name,
    website: row.website,
    contactEmail: row.contact_email,
    status: row.status,
    createdAt: row.created_at,
    monthlyQuota: row.monthly_quota ?? null,
  }
}

function environment(row: EnvironmentRow): Environment {
  return { id: row.id, orgId: row.org_id, name: row.name, kind: row.kind, createdAt: row.created_at }
}

function origins(json: string | null): string[] {
  try {
    const parsed: unknown = JSON.parse(json || '[]')
    return Array.isArray(parsed) ? parsed.filter((value): value is string => typeof value === 'string') : []
  } catch {
    return []
  }
}

function keySummary(row: KeyRow): ApiKeySummary {
  return {
    id: row.id,
    orgId: row.org_id,
    environmentId: row.environment_id,
    kind: row.kind,
    name: row.name,
    hint: row.hint,
    status: row.status,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    revokedAt: row.revoked_at,
    replacedBy: row.replaced_by,
    suspendedReason: row.suspended_reason,
    allowedOrigins: origins(row.allowed_origins),
    allowedDatasets: origins(row.allowed_datasets),
  }
}

/** First day of the UTC month of `at`, YYYY-MM-01, and the month itself, YYYY-MM. */
export function utcMonth(at: number): string {
  return new Date(at).toISOString().slice(0, 7)
}

export function makeKeyDirectory(db: D1Database, now: () => number = Date.now): KeyDirectory {
  return {
    async findGrant(keyId) {
      const row = await db
        .prepare(
          `SELECT k."id", k."org_id", k."environment_id", e."kind", k."secret_hash", k."status", k."expires_at",
                  k."allowed_origins", k."allowed_datasets", o."status" AS "org_status", o."monthly_quota"
           FROM "dev_api_key" k
           JOIN "dev_environment" e ON e."id" = k."environment_id"
           JOIN "dev_organisation" o ON o."id" = k."org_id"
           WHERE k."id" = ?1`,
        )
        .bind(keyId)
        .first<{
          id: string
          org_id: string
          environment_id: string
          kind: EnvironmentKind
          secret_hash: string
          status: KeyStatus
          expires_at: string | null
          allowed_origins: string
          allowed_datasets: string
          org_status: OrganisationStatus
          monthly_quota: number | null
        }>()
      if (!row) return null
      // Two more reads, made once a minute per key and isolate (the grant is cached).
      // Only answered calls count toward the quota: a refused or rate-limited
      // call must not let a leaked or revoked key spend the organisation's month.
      const month = utcMonth(now())
      const [rules, used] = await db.batch<{ dataset_id?: string; reason?: string; calls?: number }>([
        db.prepare(`SELECT "dataset_id", "reason" FROM "dev_dataset_rule" WHERE "org_id" IN ('', ?1)`).bind(row.org_id),
        db.prepare(`SELECT COALESCE(SUM("calls"), 0) AS "calls" FROM "dev_usage_daily" WHERE "org_id" = ?1 AND "day" >= ?2 AND "day" <= ?3 AND "status" < 400`).bind(row.org_id, `${month}-01`, `${month}-31`),
      ])
      const grant: KeyGrant = {
        keyId: row.id,
        orgId: row.org_id,
        environmentId: row.environment_id,
        kind: row.kind,
        secretHash: row.secret_hash,
        status: row.status,
        expiresAt: row.expires_at,
        orgStatus: row.org_status,
        allowedOrigins: origins(row.allowed_origins),
        allowedDatasets: origins(row.allowed_datasets),
        withheld: Object.fromEntries((rules?.results ?? []).map((rule) => [String(rule.dataset_id), String(rule.reason)])),
        monthlyQuota: row.monthly_quota ?? DEFAULT_MONTHLY_QUOTA,
        monthCalls: Number(used?.results?.[0]?.calls ?? 0),
        month,
      }
      return grant
    },
  }
}

export function makeRegistry(db: D1Database): Registry {
  const insertEnvironment = (env: Environment) =>
    db
      .prepare(`INSERT INTO "dev_environment" ("id", "org_id", "name", "kind", "created_at") VALUES (?1, ?2, ?3, ?4, ?5)`)
      .bind(env.id, env.orgId, env.name, env.kind, env.createdAt)

  return {
    async organisationOf(ownerEmail) {
      const row = await db
        .prepare(`SELECT o.* FROM "dev_organisation" o JOIN "dev_member" m ON m."org_id" = o."id" WHERE m."email" = ?1 AND m."status" = 'active'`)
        .bind(ownerEmail)
        .first<OrganisationRow>()
      return row ? organisation(row) : null
    },
    async organisationById(orgId) {
      const row = await db.prepare(`SELECT * FROM "dev_organisation" WHERE "id" = ?1`).bind(orgId).first<OrganisationRow>()
      return row ? organisation(row) : null
    },
    async registerOrganisation(org, environments) {
      await db.batch([
        db
          .prepare(
            `INSERT INTO "dev_organisation" ("id", "owner_email", "name", "website", "contact_email", "status", "created_at")
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)`,
          )
          .bind(org.id, org.ownerEmail, org.name, org.website, org.contactEmail, org.status, org.createdAt),
        db
          .prepare(`INSERT INTO "dev_member" ("email", "org_id", "role", "status", "invited_by", "created_at") VALUES (?1, ?2, 'owner', 'active', ?1, ?3)`)
          .bind(org.ownerEmail, org.id, org.createdAt),
        ...environments.map(insertEnvironment),
      ])
    },
    async updateOrganisation(orgId, patch) {
      await db
        .prepare(`UPDATE "dev_organisation" SET "name" = COALESCE(?2, "name"), "website" = COALESCE(?3, "website") WHERE "id" = ?1`)
        .bind(orgId, patch.name ?? null, patch.website ?? null)
        .run()
    },
    async environmentsOf(orgId) {
      const { results } = await db
        .prepare(`SELECT * FROM "dev_environment" WHERE "org_id" = ?1 ORDER BY "created_at", "name"`)
        .bind(orgId)
        .all<EnvironmentRow>()
      return results.map(environment)
    },
    async addEnvironment(env) {
      await insertEnvironment(env).run()
    },
    async keysOf(orgId) {
      const { results } = await db
        .prepare(
          `SELECT ${KEY_COLUMNS} FROM "dev_api_key" k JOIN "dev_environment" e ON e."id" = k."environment_id"
           WHERE k."org_id" = ?1 ORDER BY k."created_at" DESC, k."id"`,
        )
        .bind(orgId)
        .all<KeyRow>()
      return results.map(keySummary)
    },
    async keyById(keyId) {
      const row = await db
        .prepare(`SELECT ${KEY_COLUMNS} FROM "dev_api_key" k JOIN "dev_environment" e ON e."id" = k."environment_id" WHERE k."id" = ?1`)
        .bind(keyId)
        .first<KeyRow>()
      return row ? keySummary(row) : null
    },
    async addKey(key: NewKeyRow, maxActive: number) {
      // The cap is part of the insert, so two requests at once cannot both slip under it.
      const result = await db
        .prepare(
          `INSERT INTO "dev_api_key" ("id", "org_id", "environment_id", "name", "secret_hash", "hint", "status", "created_at", "allowed_origins", "allowed_datasets")
           SELECT ?1, ?2, ?3, ?4, ?5, ?6, 'active', ?7, ?8, ?9
           WHERE (SELECT COUNT(*) FROM "dev_api_key" WHERE "environment_id" = ?3 AND "status" != 'revoked' AND "expires_at" IS NULL) < ?10`,
        )
        .bind(key.id, key.orgId, key.environmentId, key.name, key.secretHash, key.hint, key.createdAt, JSON.stringify(key.allowedOrigins), JSON.stringify(key.allowedDatasets ?? []), maxActive)
        .run()
      return (result.meta?.changes ?? 0) > 0
    },
    async rotateKey(oldKeyId, key, expiresAt) {
      // One transaction: the replacement exists only if the old key was still
      // active and unrotated, so rotating twice at once yields one replacement.
      const results = await db.batch([
        db
          .prepare(
            `INSERT INTO "dev_api_key" ("id", "org_id", "environment_id", "name", "secret_hash", "hint", "status", "created_at", "allowed_origins", "allowed_datasets")
             SELECT ?1, ?2, ?3, ?4, ?5, ?6, 'active', ?7, ?8, ?9
             WHERE EXISTS (SELECT 1 FROM "dev_api_key" WHERE "id" = ?10 AND "status" = 'active' AND "expires_at" IS NULL)`,
          )
          .bind(key.id, key.orgId, key.environmentId, key.name, key.secretHash, key.hint, key.createdAt, JSON.stringify(key.allowedOrigins), JSON.stringify(key.allowedDatasets ?? []), oldKeyId),
        db
          .prepare(`UPDATE "dev_api_key" SET "expires_at" = ?2, "replaced_by" = ?3 WHERE "id" = ?1 AND "status" = 'active' AND "expires_at" IS NULL AND EXISTS (SELECT 1 FROM "dev_api_key" WHERE "id" = ?3)`)
          .bind(oldKeyId, expiresAt, key.id),
      ])
      return (results[0]?.meta?.changes ?? 0) > 0
    },
    async renameKey(keyId, name) {
      await db.prepare(`UPDATE "dev_api_key" SET "name" = ?2 WHERE "id" = ?1`).bind(keyId, name).run()
    },
    async setKeyOrigins(keyId, allowed) {
      await db.prepare(`UPDATE "dev_api_key" SET "allowed_origins" = ?2 WHERE "id" = ?1`).bind(keyId, JSON.stringify(allowed)).run()
    },
    async setKeyDatasets(keyId, datasets) {
      await db.prepare(`UPDATE "dev_api_key" SET "allowed_datasets" = ?2 WHERE "id" = ?1`).bind(keyId, JSON.stringify(datasets)).run()
    },
    async setMonthlyQuota(orgId, quota) {
      await db.prepare(`UPDATE "dev_organisation" SET "monthly_quota" = ?2 WHERE "id" = ?1`).bind(orgId, quota).run()
    },
    async revokeKey(keyId, at) {
      await db.prepare(`UPDATE "dev_api_key" SET "status" = 'revoked', "revoked_at" = ?2 WHERE "id" = ?1`).bind(keyId, at).run()
    },
    async setKeySuspended(keyId, suspended, reason) {
      await db
        .prepare(
          `UPDATE "dev_api_key" SET "status" = ?2, "suspended_reason" = ?3
           WHERE "id" = ?1 AND "status" = ?4`,
        )
        .bind(keyId, suspended ? 'suspended' : 'active', suspended ? reason : null, suspended ? 'active' : 'suspended')
        .run()
    },
    async setOrganisationSuspended(orgId, suspended) {
      await db.prepare(`UPDATE "dev_organisation" SET "status" = ?2 WHERE "id" = ?1`).bind(orgId, suspended ? 'suspended' : 'active').run()
    },
    async allOrganisations() {
      const { results } = await db
        .prepare(
          `SELECT o.*, COALESCE((SELECT u."emailVerified" FROM "user" u WHERE lower(u."email") = o."owner_email" LIMIT 1), 0) AS "owner_verified"
           FROM "dev_organisation" o ORDER BY o."created_at" DESC LIMIT 1000`,
        )
        .all<OrganisationRow & { owner_verified: number | boolean }>()
      return results.map((row) => ({ ...organisation(row), ownerVerified: Boolean(row.owner_verified) }))
    },
    async keyCounts() {
      const { results } = await db
        .prepare(
          `SELECT "org_id", COUNT(*) AS "total", SUM(CASE WHEN "status" = 'active' THEN 1 ELSE 0 END) AS "active"
           FROM "dev_api_key" GROUP BY "org_id"`,
        )
        .all<{ org_id: string; total: number; active: number }>()
      return new Map(results.map((row) => [row.org_id, { active: Number(row.active), total: Number(row.total) }]))
    },
  }
}

/** UTC day of an epoch-millisecond instant, YYYY-MM-DD. */
export function utcDay(at: number): string {
  return new Date(at).toISOString().slice(0, 10)
}

/** Calls turned away for being over a limit. They can arrive without bound, so they are counted by sampling. */
const OVER_LIMIT_CODES = new Set(['rate_limited', 'quota_exceeded'])
const OVER_LIMIT_SAMPLE = 20

/**
 * What a keyed call writes to D1, after the response is sent:
 * - the daily counter both usage views read: one upsert. A call refused for
 *   being over a limit is counted one time in twenty, as twenty, so a client
 *   hammering a spent limit cannot turn each refusal into a database write;
 * - the request log, for failed calls only. A developer looks a call up when it
 *   went wrong, and logging every success would triple the writes per call for
 *   rows nobody reads.
 * About one write in fifty also drops log rows past the retention period, for
 * every organisation, so the log needs no scheduled clean-up.
 */
export function makeUsageCounter(db: D1Database, chance: () => number = Math.random, sample: () => number = Math.random): CallRecorder {
  return {
    async record(call: ApiCall) {
      if (!call.keyId) return
      const overLimit = OVER_LIMIT_CODES.has(call.code)
      if (overLimit && sample() >= 1 / OVER_LIMIT_SAMPLE) return
      const statements = [
        db
          .prepare(
            `INSERT INTO "dev_usage_daily" ("key_id", "day", "endpoint", "dataset", "status", "org_id", "environment_id", "calls")
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
             ON CONFLICT ("key_id", "day", "endpoint", "dataset", "status") DO UPDATE SET "calls" = "calls" + ?8`,
          )
          .bind(call.keyId, utcDay(call.at), call.endpoint, call.dataset, call.status, call.orgId, call.environmentId, overLimit ? OVER_LIMIT_SAMPLE : 1),
      ]
      if (call.status >= 400 && !UNLOGGED_CODES.has(call.code)) {
        statements.push(
          db
            .prepare(`INSERT OR IGNORE INTO "dev_request_log" ("id", "org_id", "key_id", "at", "path", "status", "code", "ms") VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)`)
            .bind(call.requestId, call.orgId, call.keyId, call.at, call.path.slice(0, 400), call.status, call.code, Math.round(call.ms)),
        )
      }
      if (chance() < 0.02) {
        statements.push(db.prepare(`DELETE FROM "dev_request_log" WHERE "at" < ?1`).bind(call.at - PORTAL_LIMITS.requestLogDays * 86_400_000))
      }
      await db.batch(statements)
    },
  }
}

/** Failed calls not logged one by one: they are refusals at the door, and can be repeated without bound. */
const UNLOGGED_CODES = new Set(['rate_limited', 'quota_exceeded', 'revoked_api_key', 'expired_api_key', 'suspended'])

// Column names are fixed here, never taken from a request.
const DIMENSION_COLUMN: Record<UsageDimension, string> = {
  day: '"day"',
  key_id: '"key_id"',
  environment_id: '"environment_id"',
  endpoint: '"endpoint"',
  dataset: '"dataset"',
  org_id: '"org_id"',
  status: '"status"',
}

export function makeUsageReader(db: D1Database): UsageReader {
  return {
    async lastCallDays() {
      const { results } = await db.prepare(`SELECT "org_id", MAX("day") AS "day" FROM "dev_usage_daily" GROUP BY "org_id"`).all<{ org_id: string; day: string }>()
      return new Map(results.map((row) => [row.org_id, row.day]))
    },
    async totals(scope: UsageScope, by: UsageDimension[]) {
      const columns = by.map((dimension) => DIMENSION_COLUMN[dimension])
      const select = [...columns.map((column, index) => `${column} AS "g${index}"`), `SUM("calls") AS "calls"`, `SUM(CASE WHEN "status" >= 400 THEN "calls" ELSE 0 END) AS "errors"`]
      const where = [`"day" >= ?1`, `"day" <= ?2`]
      const params: string[] = [scope.from, scope.to]
      if (scope.orgId) {
        where.push(`"org_id" = ?3`)
        params.push(scope.orgId)
      }
      const group = columns.length ? ` GROUP BY ${columns.join(', ')}` : ''
      const { results } = await db
        .prepare(`SELECT ${select.join(', ')} FROM "dev_usage_daily" WHERE ${where.join(' AND ')}${group} ORDER BY "calls" DESC LIMIT 2000`)
        .bind(...params)
        .all<Record<string, string | number | null>>()
      return results.map((row): UsageRow => ({
        group: by.map((_, index) => String(row[`g${index}`] ?? '')),
        calls: Number(row.calls ?? 0),
        errors: Number(row.errors ?? 0),
      }))
    },
  }
}
