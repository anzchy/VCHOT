-- Keep these dependencies even if an article disappears, so the version guard can hide the rumour.
CREATE TABLE IF NOT EXISTS funding_rumour_articles (
  rumour_id text NOT NULL REFERENCES funding_rumours (primary_article_id) ON DELETE CASCADE,
  article_id text NOT NULL,
  revision integer NOT NULL,
  date_only boolean NOT NULL,
  composite boolean NOT NULL,
  PRIMARY KEY (rumour_id, article_id)
);
