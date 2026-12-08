-- One row of the funding table (ADR-0003), rebuilt whole from the public funding articles. For now one
-- article is one row (issue #19): the Beijing day it was disclosed on, its time, and its public title and summary.
CREATE TABLE IF NOT EXISTS funding_rounds (
  id bigserial PRIMARY KEY,
  disclosed_on date NOT NULL,
  disclosed_at timestamptz NOT NULL,
  title text NOT NULL,
  summary text
);
