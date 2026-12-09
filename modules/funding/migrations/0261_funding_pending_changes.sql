CREATE TABLE IF NOT EXISTS funding_pending_changes (
  generation bigint PRIMARY KEY,
  changed_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
