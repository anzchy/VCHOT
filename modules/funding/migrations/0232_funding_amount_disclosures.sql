ALTER TABLE funding_rounds ADD COLUMN IF NOT EXISTS amount_disclosures jsonb NOT NULL DEFAULT '[]'::jsonb;
