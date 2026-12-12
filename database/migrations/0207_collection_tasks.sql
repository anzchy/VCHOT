CREATE TABLE collection_tasks (
 id bigserial PRIMARY KEY,
 source_id text NOT NULL,
 source_snapshot jsonb NOT NULL,
 due_at timestamptz NOT NULL,
 due_known boolean NOT NULL,
 beijing_day date NOT NULL,
 observed_at timestamptz NOT NULL DEFAULT now(),
 completed_at timestamptz,
 cancelled_at timestamptz,
 cancel_reason text,
 retry_root_id bigint
);
