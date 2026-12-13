-- An operator's correction of one funding row (issue #72): a field (company, round, amount, investors), a merge of two
-- rows, a split of one report from its row, or an exclusion from the counts. Bound to the report it was given on, by
-- article id, publication revision, the hash of its published text (the report version of #71's evidence) and the
-- issuer the parser read then (a merge also to the other row's report), never
-- to the derived table's replaceable row ids. Kept across rebuilds and never deleted: a revoked one keeps who revoked
-- it, when and why. The rebuild reads the unrevoked ones; it never writes here.
CREATE TABLE IF NOT EXISTS funding_corrections (
  id bigserial PRIMARY KEY,
  kind text NOT NULL CHECK (kind IN ('company', 'round', 'amount', 'investors', 'merge', 'split', 'exclude')),
  article_id text NOT NULL,
  revision integer NOT NULL,
  text_hash text NOT NULL,
  subject text,
  target_article_id text,
  target_revision integer,
  target_text_hash text,
  target_subject text,
  value jsonb NOT NULL DEFAULT '{}'::jsonb,
  before jsonb NOT NULL DEFAULT '{}'::jsonb,
  reason text NOT NULL,
  evidence jsonb NOT NULL,
  actor text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  revoked_at timestamptz,
  revoked_by text,
  revoke_reason text,
  CHECK ((kind = 'merge') = (target_article_id IS NOT NULL AND target_revision IS NOT NULL AND target_text_hash IS NOT NULL)),
  CHECK ((revoked_at IS NULL) = (revoked_by IS NULL) AND (revoked_at IS NULL) = (revoke_reason IS NULL))
);
