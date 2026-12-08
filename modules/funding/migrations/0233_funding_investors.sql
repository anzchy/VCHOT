ALTER TABLE funding_rounds ADD COLUMN IF NOT EXISTS investors text[] NOT NULL DEFAULT '{}';
