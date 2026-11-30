-- Developer portal and the keyed public data API (/v1).
--
-- An organisation registers once (company name, website, contact email), owns
-- environments, and each environment holds API keys. Keys are stored as a
-- SHA-256 hash of the full key string; the plain key is shown once at creation
-- and never again. Purely additive: no existing table changes.

CREATE TABLE IF NOT EXISTS "dev_organisation" (
  "id" text PRIMARY KEY NOT NULL,
  -- The account that registered it. Email is the platform's identity key
  -- (see src/worker/types.ts), stored normalised.
  "owner_email" text NOT NULL UNIQUE,
  "name" text NOT NULL,
  "website" text NOT NULL,
  "contact_email" text NOT NULL,
  "status" text NOT NULL DEFAULT 'active' CHECK ("status" IN ('active', 'suspended')),
  "created_at" text NOT NULL
);

CREATE TABLE IF NOT EXISTS "dev_environment" (
  "id" text PRIMARY KEY NOT NULL,
  "org_id" text NOT NULL REFERENCES "dev_organisation" ("id") ON DELETE CASCADE,
  "name" text NOT NULL,
  -- Decides the key prefix: development -> dc_dev_, production -> dc_live_.
  "kind" text NOT NULL CHECK ("kind" IN ('development', 'production')),
  "created_at" text NOT NULL,
  UNIQUE ("org_id", "name")
);

CREATE TABLE IF NOT EXISTS "dev_api_key" (
  -- The public half of the key (the client id), e.g. k3m9x2p7q4wz.
  "id" text PRIMARY KEY NOT NULL,
  "org_id" text NOT NULL REFERENCES "dev_organisation" ("id") ON DELETE CASCADE,
  "environment_id" text NOT NULL REFERENCES "dev_environment" ("id") ON DELETE CASCADE,
  "name" text NOT NULL,
  -- Hex SHA-256 of the full key string. The secret itself is never stored.
  "secret_hash" text NOT NULL,
  -- Last four characters of the secret, so a developer can tell keys apart.
  "hint" text NOT NULL,
  "status" text NOT NULL DEFAULT 'active' CHECK ("status" IN ('active', 'revoked', 'suspended')),
  "created_at" text NOT NULL,
  -- Set on the old key when it is rotated: it keeps working until this time.
  "expires_at" text,
  "revoked_at" text,
  -- The key that replaced this one on rotation.
  "replaced_by" text,
  "suspended_reason" text,
  -- JSON array of web origins allowed to call with this key from a browser.
  -- Empty (the default) means a server-side key: browser calls are refused.
  "allowed_origins" text NOT NULL DEFAULT '[]'
);

CREATE INDEX IF NOT EXISTS "dev_api_key_org" ON "dev_api_key" ("org_id");
CREATE INDEX IF NOT EXISTS "dev_api_key_environment" ON "dev_api_key" ("environment_id");

-- One row per key, UTC day, endpoint, dataset and HTTP status: the counter both
-- usage views read. Written after the response is sent (ctx.waitUntil).
CREATE TABLE IF NOT EXISTS "dev_usage_daily" (
  "key_id" text NOT NULL,
  "day" text NOT NULL,
  "endpoint" text NOT NULL,
  "dataset" text NOT NULL DEFAULT '',
  "status" integer NOT NULL,
  "org_id" text NOT NULL,
  "environment_id" text NOT NULL,
  "calls" integer NOT NULL DEFAULT 0,
  PRIMARY KEY ("key_id", "day", "endpoint", "dataset", "status")
) WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS "dev_usage_daily_org_day" ON "dev_usage_daily" ("org_id", "day");
CREATE INDEX IF NOT EXISTS "dev_usage_daily_day" ON "dev_usage_daily" ("day");
