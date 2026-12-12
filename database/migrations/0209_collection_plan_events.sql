CREATE TABLE collection_plan_events (
 id bigserial PRIMARY KEY,
 source_id text NOT NULL,
 observed_at timestamptz NOT NULL DEFAULT now(),
 reason text NOT NULL,
 enabled boolean NOT NULL,
 next_fetch_at timestamptz,
 plan jsonb NOT NULL
);
