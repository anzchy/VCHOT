-- Reports a held funding row cites as earlier evidence without being its members (issue #69), with each one's
-- publication revision at the rebuild: the read guard hides the row once any of them changes or is withdrawn, so a
-- withdrawn report's id and date are not served until the next rebuild.
CREATE TABLE IF NOT EXISTS funding_round_evidence (
  round_id bigint NOT NULL REFERENCES funding_rounds (id) ON DELETE CASCADE,
  article_id text NOT NULL,
  revision integer NOT NULL,
  date_only boolean NOT NULL,
  composite boolean NOT NULL,
  PRIMARY KEY (round_id, article_id)
);
