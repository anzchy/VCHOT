ALTER TABLE funding_rounds ADD COLUMN IF NOT EXISTS sectors text[] NOT NULL DEFAULT '{}';
