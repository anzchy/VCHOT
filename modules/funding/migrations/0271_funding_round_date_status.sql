ALTER TABLE funding_rounds ADD COLUMN IF NOT EXISTS date_status text NOT NULL DEFAULT 'current';
