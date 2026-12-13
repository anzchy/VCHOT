-- An operator's verdict on one report's financing date (issue #69), with the evidence it rests on, bound to the
-- publication revision it was given on: a revised report no longer carries it. Kept across rebuilds: the derived
-- table reads it, never writes it.
CREATE TABLE IF NOT EXISTS funding_date_reviews (
  article_id text PRIMARY KEY,
  revision integer NOT NULL,
  verdict text NOT NULL CHECK (verdict IN ('pending', 'historical', 'corrected', 'current')),
  reason text NOT NULL,
  evidence_url text,
  evidence_on text CHECK (evidence_on ~ '^\d{4}(-\d{2}(-\d{2})?)?$'),
  actor text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
