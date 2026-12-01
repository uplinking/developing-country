// D1 adapters for the second step of the developer platform: teams, audit,
// terms, dataset rules and the request log. Tables: migrations/0016.

import { PORTAL_LIMITS } from './limits'
import type { AuditEntry, AuditLog, DatasetRule, DatasetRules, LoggedRequest, Member, MemberRole, RequestLog, Team, TermsLedger } from './ports'

interface MemberRow {
  email: string
  org_id: string
  role: MemberRole
  status: 'invited' | 'active'
  invited_by: string
  created_at: string
}

const member = (row: MemberRow): Member => ({ email: row.email, orgId: row.org_id, role: row.role, status: row.status, invitedBy: row.invited_by, createdAt: row.created_at })

export function makeTeam(db: D1Database): Team {
  return {
    async membership(email) {
      const row = await db.prepare(`SELECT * FROM "dev_member" WHERE "email" = ?1`).bind(email).first<MemberRow>()
      return row ? member(row) : null
    },
    async members(orgId) {
      const { results } = await db
        .prepare(`SELECT * FROM "dev_member" WHERE "org_id" = ?1 ORDER BY CASE "role" WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END, "email"`)
        .bind(orgId)
        .all<MemberRow>()
      return results.map(member)
    },
    async invite(entry) {
      await db
        .prepare(`INSERT INTO "dev_member" ("email", "org_id", "role", "status", "invited_by", "created_at") VALUES (?1, ?2, ?3, ?4, ?5, ?6)`)
        .bind(entry.email, entry.orgId, entry.role, entry.status, entry.invitedBy, entry.createdAt)
        .run()
    },
    async activate(email) {
      await db.prepare(`UPDATE "dev_member" SET "status" = 'active' WHERE "email" = ?1`).bind(email).run()
    },
    async setRole(orgId, email, role) {
      await db.prepare(`UPDATE "dev_member" SET "role" = ?2 WHERE "email" = ?1 AND "org_id" = ?3 AND "role" != 'owner'`).bind(email, role, orgId).run()
    },
    async remove(orgId, email) {
      await db.prepare(`DELETE FROM "dev_member" WHERE "email" = ?1 AND "org_id" = ?2 AND "role" != 'owner'`).bind(email, orgId).run()
    },
    async declineInvitation(email) {
      await db.prepare(`DELETE FROM "dev_member" WHERE "email" = ?1 AND "status" = 'invited'`).bind(email).run()
    },
    async transferOwnership(orgId, from, to) {
      // Each step checks the state it depends on, so two transfers at once, or
      // a target who has just left, cannot leave two owners or none.
      const results = await db.batch([
        db
          .prepare(
            `UPDATE "dev_member" SET "role" = 'owner' WHERE "email" = ?1 AND "org_id" = ?2 AND "status" = 'active' AND "role" != 'owner'
             AND EXISTS (SELECT 1 FROM "dev_member" WHERE "email" = ?3 AND "org_id" = ?2 AND "role" = 'owner')`,
          )
          .bind(to, orgId, from),
        db
          .prepare(
            `UPDATE "dev_member" SET "role" = 'admin' WHERE "email" = ?1 AND "org_id" = ?2 AND "role" = 'owner'
             AND EXISTS (SELECT 1 FROM "dev_member" WHERE "email" = ?3 AND "org_id" = ?2 AND "role" = 'owner')`,
          )
          .bind(from, orgId, to),
        db
          .prepare(
            `UPDATE "dev_organisation" SET "owner_email" = ?1, "contact_email" = ?1 WHERE "id" = ?2
             AND EXISTS (SELECT 1 FROM "dev_member" WHERE "email" = ?1 AND "org_id" = ?2 AND "role" = 'owner')`,
          )
          .bind(to, orgId),
      ])
      return (results[0]?.meta?.changes ?? 0) > 0
    },
  }
}

export function makeAuditLog(db: D1Database): AuditLog {
  return {
    async record(entry) {
      await db
        .prepare(`INSERT INTO "dev_audit" ("org_id", "at", "actor_email", "action", "target", "detail") VALUES (?1, ?2, ?3, ?4, ?5, ?6)`)
        .bind(entry.orgId, entry.at, entry.actor, entry.action, entry.target, entry.detail.slice(0, 300))
        .run()
    },
    async recent(orgId, limit) {
      const { results } = await db
        .prepare(`SELECT "org_id", "at", "actor_email", "action", "target", "detail" FROM "dev_audit" WHERE "org_id" = ?1 ORDER BY "id" DESC LIMIT ?2`)
        .bind(orgId, limit)
        .all<{ org_id: string; at: string; actor_email: string; action: string; target: string; detail: string }>()
      return results.map((row): AuditEntry => ({ orgId: row.org_id, at: row.at, actor: row.actor_email, action: row.action, target: row.target, detail: row.detail }))
    },
    async countSince(orgId, action, since) {
      const row = await db.prepare(`SELECT COUNT(*) AS "n" FROM "dev_audit" WHERE "org_id" = ?1 AND "action" = ?2 AND "at" >= ?3`).bind(orgId, action, since).first<{ n: number }>()
      return Number(row?.n ?? 0)
    },
  }
}

export function makeTermsLedger(db: D1Database): TermsLedger {
  return {
    async latest(orgId) {
      const row = await db
        .prepare(`SELECT "version", "accepted_by", "accepted_at" FROM "dev_terms_acceptance" WHERE "org_id" = ?1 ORDER BY "accepted_at" DESC LIMIT 1`)
        .bind(orgId)
        .first<{ version: string; accepted_by: string; accepted_at: string }>()
      return row ? { version: row.version, acceptedBy: row.accepted_by, acceptedAt: row.accepted_at } : null
    },
    async accept(orgId, record) {
      await db
        .prepare(`INSERT OR IGNORE INTO "dev_terms_acceptance" ("org_id", "version", "accepted_by", "accepted_at") VALUES (?1, ?2, ?3, ?4)`)
        .bind(orgId, record.version, record.acceptedBy, record.acceptedAt)
        .run()
    },
  }
}

export function makeDatasetRules(db: D1Database): DatasetRules {
  return {
    async all() {
      const { results } = await db
        .prepare(`SELECT * FROM "dev_dataset_rule" ORDER BY "created_at" DESC LIMIT 1000`)
        .all<{ dataset_id: string; org_id: string; reason: string; created_by: string; created_at: string }>()
      return results.map((row): DatasetRule => ({ datasetId: row.dataset_id, orgId: row.org_id, reason: row.reason, createdBy: row.created_by, createdAt: row.created_at }))
    },
    async set(rule) {
      await db
        .prepare(
          `INSERT INTO "dev_dataset_rule" ("dataset_id", "org_id", "reason", "created_by", "created_at") VALUES (?1, ?2, ?3, ?4, ?5)
           ON CONFLICT ("dataset_id", "org_id") DO UPDATE SET "reason" = excluded."reason"`,
        )
        .bind(rule.datasetId, rule.orgId, rule.reason, rule.createdBy, rule.createdAt)
        .run()
    },
    async remove(datasetId, orgId) {
      await db.prepare(`DELETE FROM "dev_dataset_rule" WHERE "dataset_id" = ?1 AND "org_id" = ?2`).bind(datasetId, orgId).run()
    },
  }
}

type LogRow = { id: string; key_id: string; at: number; path: string; status: number; code: string; ms: number }
const logged = (row: LogRow): LoggedRequest => ({ id: row.id, keyId: row.key_id, at: Number(row.at), path: row.path, status: row.status, code: row.code, ms: row.ms })

export function makeRequestLog(db: D1Database, now: () => number = Date.now): RequestLog {
  // Rows past the retention period are never shown, even before they are pruned.
  const oldest = () => now() - PORTAL_LIMITS.requestLogDays * 86_400_000
  return {
    async recent(orgId, filter) {
      const where = [`"org_id" = ?1`, `"at" >= ?2`]
      const params: Array<string | number> = [orgId, oldest()]
      if (filter.failedOnly) where.push(`"status" >= 400`)
      if (filter.keyId) {
        params.push(filter.keyId)
        where.push(`"key_id" = ?${params.length}`)
      }
      params.push(filter.limit)
      const { results } = await db
        .prepare(`SELECT "id", "key_id", "at", "path", "status", "code", "ms" FROM "dev_request_log" WHERE ${where.join(' AND ')} ORDER BY "at" DESC LIMIT ?${params.length}`)
        .bind(...params)
        .all<LogRow>()
      return results.map(logged)
    },
    async find(orgId, requestId) {
      const row = await db
        .prepare(`SELECT "id", "key_id", "at", "path", "status", "code", "ms" FROM "dev_request_log" WHERE "id" = ?1 AND "org_id" = ?2 AND "at" >= ?3`)
        .bind(requestId, orgId, oldest())
        .first<LogRow>()
      return row ? logged(row) : null
    },
  }
}

/** Marks a quota warning as sent; true only the first time for that organisation, month and level. */
export async function claimQuotaNotice(db: D1Database, orgId: string, month: string, level: number, at: string): Promise<boolean> {
  const result = await db
    .prepare(`INSERT OR IGNORE INTO "dev_quota_notice" ("org_id", "month", "level", "sent_at") VALUES (?1, ?2, ?3, ?4)`)
    .bind(orgId, month, level, at)
    .run()
  return (result.meta?.changes ?? 0) > 0
}
