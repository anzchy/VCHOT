CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS collection_tasks_due_idx ON collection_tasks(source_id,due_at) WHERE cancelled_at IS NULL;
