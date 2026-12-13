-- Who each funding row's issuer is and why each member belongs to it (issue #70): the compared names, the anchor's
-- legal name, every alias with the report and basis it came from, and each member's join reason, all keyed by report ids.
ALTER TABLE funding_rounds ADD COLUMN IF NOT EXISTS identity jsonb NOT NULL DEFAULT '{}'::jsonb;
