-- The operator corrections (issue #72) each funding row was built with, and whether each applied or is held for
-- review because its report has changed since.
ALTER TABLE funding_rounds ADD COLUMN IF NOT EXISTS corrections jsonb NOT NULL DEFAULT '[]'::jsonb;
