CREATE INDEX CONCURRENTLY IF NOT EXISTS fetch_runs_collection_task_idx ON fetch_runs(collection_task_id,id DESC) WHERE collection_task_id IS NOT NULL;
