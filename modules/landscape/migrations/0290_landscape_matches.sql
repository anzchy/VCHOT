-- Where a landscape's fundings belong (issue #99, ADR-0004): which listed company each confirmed one is, by name. A row
-- is bound to the report it was made from, by article id, publication revision and the hash of its published text, never
-- to the funding table's replaceable row ids, and counts only while the fundings still have all three. company_name is
-- the funding's own name for the company, as it was matched. company_id is an id of the roster file; a tier without a
-- listed company has none.
CREATE TABLE IF NOT EXISTS landscape_matches (
  landscape text NOT NULL,
  article_id text NOT NULL,
  revision integer NOT NULL,
  text_hash text NOT NULL,
  tier text NOT NULL,
  company_id text,
  company_name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (tier <> 'confirmed' OR company_id IS NOT NULL)
);
