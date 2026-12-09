CREATE TABLE IF NOT EXISTS funding_pending_source_changes (
  source_id text NOT NULL,
  republish_generation bigint NOT NULL,
  changed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  funding_generation bigint,
  PRIMARY KEY (source_id, republish_generation)
);
