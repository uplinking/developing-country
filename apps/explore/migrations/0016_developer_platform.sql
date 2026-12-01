-- Developer platform, second step: teams, audit, terms, dataset access rules,
-- monthly quotas and a request log. Additive; 0015's tables keep their shape
-- apart from three new columns with defaults.

-- People in an organisation. One organisation per email for now, so email is
-- the key. dev_organisation.owner_email stays the pointer to the owner.
CREATE TABLE IF NOT EXISTS "dev_member" (
  "email" text PRIMARY KEY NOT NULL,
  "org_id" text NOT NULL REFERENCES "dev_organisation" ("id") ON DELETE CASCADE,
  "role" text NOT NULL CHECK ("role" IN ('owner', 'admin', 'member')),
  -- 'invited' until that email signs in with a confirmed address.
  "status" text NOT NULL CHECK ("status" IN ('invited', 'active')),
  "invited_by" text NOT NULL,
  "created_at" text NOT NULL
);
CREATE INDEX IF NOT EXISTS "dev_member_org" ON "dev_member" ("org_id");

INSERT OR IGNORE INTO "dev_member" ("email", "org_id", "role", "status", "invited_by", "created_at")
SELECT "owner_email", "id", 'owner', 'active', "owner_email", "created_at" FROM "dev_organisation";

-- Who did what to keys, environments, members and settings.
CREATE TABLE IF NOT EXISTS "dev_audit" (
  "id" integer PRIMARY KEY AUTOINCREMENT,
  "org_id" text NOT NULL,
  "at" text NOT NULL,
  "actor_email" text NOT NULL,
  "action" text NOT NULL,
  "target" text NOT NULL DEFAULT '',
  "detail" text NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS "dev_audit_org" ON "dev_audit" ("org_id", "id");

-- Acceptance of the API terms, per organisation and terms version.
CREATE TABLE IF NOT EXISTS "dev_terms_acceptance" (
  "org_id" text NOT NULL,
  "version" text NOT NULL,
  "accepted_by" text NOT NULL,
  "accepted_at" text NOT NULL,
  PRIMARY KEY ("org_id", "version")
);

-- Datasets withheld from one organisation, or from everyone (org_id = '').
CREATE TABLE IF NOT EXISTS "dev_dataset_rule" (
  "dataset_id" text NOT NULL,
  "org_id" text NOT NULL DEFAULT '',
  "reason" text NOT NULL,
  "created_by" text NOT NULL,
  "created_at" text NOT NULL,
  PRIMARY KEY ("dataset_id", "org_id")
);

-- A key may be limited to named datasets. '[]' means every dataset.
ALTER TABLE "dev_api_key" ADD COLUMN "allowed_datasets" text NOT NULL DEFAULT '[]';
-- Calls per calendar month (UTC). NULL means the platform default.
ALTER TABLE "dev_organisation" ADD COLUMN "monthly_quota" integer;

-- One row per quota warning sent, so each is sent once a month.
CREATE TABLE IF NOT EXISTS "dev_quota_notice" (
  "org_id" text NOT NULL,
  "month" text NOT NULL,
  "level" integer NOT NULL,
  "sent_at" text NOT NULL,
  PRIMARY KEY ("org_id", "month", "level")
);

-- Recent keyed calls, for debugging by request id. Pruned to seven days.
CREATE TABLE IF NOT EXISTS "dev_request_log" (
  "id" text PRIMARY KEY NOT NULL,
  "org_id" text NOT NULL,
  "key_id" text NOT NULL,
  "at" integer NOT NULL,
  "path" text NOT NULL,
  "status" integer NOT NULL,
  "code" text NOT NULL DEFAULT '',
  "ms" integer NOT NULL
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS "dev_request_log_org" ON "dev_request_log" ("org_id", "at");
