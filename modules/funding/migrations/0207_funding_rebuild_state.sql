CREATE TABLE IF NOT EXISTS funding_rebuild_state (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  requested bigint NOT NULL DEFAULT 0,
  applied bigint NOT NULL DEFAULT 0
);
