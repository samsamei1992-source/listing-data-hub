-- Apply once on an existing v3 database before the logo cron writes status 'skipped'.
-- Fresh installs already include 'skipped' in docs/data-model-v3/schema-v3.sql.
-- ensureV3 also runs this statement, so a normal cron boot applies it.
ALTER TYPE v3.logo_status ADD VALUE IF NOT EXISTS 'skipped';
