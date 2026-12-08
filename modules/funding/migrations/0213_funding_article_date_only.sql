ALTER TABLE funding_round_articles ADD COLUMN IF NOT EXISTS date_only boolean NOT NULL DEFAULT false;
