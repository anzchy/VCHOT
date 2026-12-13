ALTER TABLE funding_rounds ADD COLUMN IF NOT EXISTS dates jsonb NOT NULL DEFAULT '{}'::jsonb;
