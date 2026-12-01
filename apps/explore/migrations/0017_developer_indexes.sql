-- Indexes for two lookups 0016 left to a scan.
-- Dataset rules are read by organisation with every key grant.
CREATE INDEX IF NOT EXISTS "dev_dataset_rule_org" ON "dev_dataset_rule" ("org_id");
-- The request log is pruned by age across all organisations.
CREATE INDEX IF NOT EXISTS "dev_request_log_at" ON "dev_request_log" ("at");
