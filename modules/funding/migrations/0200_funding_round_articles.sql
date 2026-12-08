-- The articles a funding row was built from, with each one's publication revision at the rebuild: the read
-- guard hides the row once any of them is no longer that revision, public, funding or from an editorial
-- source. No foreign key to the articles: a member that disappears keeps its record and fails the guard.
CREATE TABLE IF NOT EXISTS funding_round_articles (
  round_id bigint NOT NULL REFERENCES funding_rounds (id) ON DELETE CASCADE,
  article_id text NOT NULL,
  revision integer NOT NULL,
  PRIMARY KEY (round_id, article_id)
);
