-- How many counted rounds a Beijing day, ISO week or month had before and after a rebuild that changed it (issue #69).
CREATE TABLE IF NOT EXISTS funding_window_adjustments (
  id bigserial PRIMARY KEY,
  generation bigint NOT NULL,
  kind text NOT NULL,
  window_key text NOT NULL,
  before_count integer NOT NULL,
  after_count integer NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
