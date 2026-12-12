// A scheduler reservation must never replace the original due time in audit evidence.
import { sql, type Db } from '../db.ts';
import { beijingDate } from '@aihot/contracts/time';

/** Call under the source lock, including before/after admin plan edits. No historical backfill. */
export async function observeCollectionPlan(db: Db, sourceId: string, reason = 'observed'): Promise<void> {
  const [s] = await db`SELECT id,name,kind,enabled,participation_mode,interval_minutes,next_fetch_at,encode(sha256(convert_to(config::text,'UTF8')),'hex') AS config_hash FROM sources WHERE id=${sourceId}`;
  if (!s || !['rss','web_list','json_list','x_search'].includes(s.kind)) return;
  const plan={name:s.name,kind:s.kind,participationMode:s.participation_mode,intervalMinutes:s.interval_minutes,configHash:s.config_hash};
  await db`INSERT INTO collection_plan_events(source_id,enabled,next_fetch_at,plan,reason)
    SELECT ${sourceId},${s.enabled},${s.next_fetch_at},${db.json(plan)},${reason}
    WHERE NOT EXISTS (SELECT 1 FROM collection_plan_events p
      WHERE p.id=(SELECT max(id) FROM collection_plan_events WHERE source_id=${sourceId})
      AND p.enabled=${s.enabled} AND p.next_fetch_at IS NOT DISTINCT FROM ${s.next_fetch_at}::timestamptz AND p.plan=${db.json(plan)})`;
}

/** One bulk baseline/change observation per scheduler sweep, including paused/not-due sources. */
export async function observeCollectionPlans(db: Db): Promise<void> {
  await db`INSERT INTO collection_plan_events(source_id,enabled,next_fetch_at,plan,reason)
    SELECT s.id,s.enabled,s.next_fetch_at,p.plan,'observed' FROM sources s
    CROSS JOIN LATERAL (SELECT jsonb_build_object('name',s.name,'kind',s.kind,'participationMode',s.participation_mode,
      'intervalMinutes',s.interval_minutes,'configHash',encode(sha256(convert_to(s.config::text,'UTF8')),'hex')) AS plan) p
    WHERE s.kind IN ('rss','web_list','json_list','x_search') AND NOT EXISTS (
      SELECT 1 FROM collection_plan_events e WHERE e.id=(SELECT max(id) FROM collection_plan_events WHERE source_id=s.id)
      AND e.enabled=s.enabled AND e.next_fetch_at IS NOT DISTINCT FROM s.next_fetch_at AND e.plan=p.plan)`;
}

/** The source pointer outlives the ten-minute reservation and failed attempts. */
export async function collectionTask(db: Db, sourceId: string, retryRootId: number | null = null): Promise<number> {
  const [source] = await db`SELECT scheduled_collection_task_id,coalesce(next_fetch_at,now()) AS due_at,
      coalesce(next_fetch_at,now())::text AS due_at_sql,next_fetch_at IS NOT NULL AS due_known
    FROM sources WHERE id=${sourceId}`;
  if (source?.scheduled_collection_task_id) return source.scheduled_collection_task_id;
  // Date is used only for the calendar helper. The SQL timestamp text keeps PostgreSQL's
  // microseconds, including when an unset due time is captured once from database now().
  const day=beijingDate(source!.due_at);
  const [task] = await db`INSERT INTO collection_tasks(source_id,source_snapshot,due_at,due_known,beijing_day,retry_root_id)
    SELECT id,jsonb_build_object('name',name,'kind',kind,'participationMode',participation_mode,'intervalMinutes',interval_minutes),
      ${source!.due_at_sql}::timestamptz,${source!.due_known},${day}::date,${retryRootId}
    FROM sources WHERE id=${sourceId}
    ON CONFLICT(source_id,due_at) WHERE cancelled_at IS NULL DO UPDATE SET source_id=EXCLUDED.source_id RETURNING id`;
  await db`UPDATE sources SET scheduled_collection_task_id=${task!.id} WHERE id=${sourceId}`;
  return task!.id;
}

/** Success plans the next distinct occurrence immediately, even with unfinished detail work.
 * Failures/restarts keep the current occurrence; their backoff is not another daily denominator. */
export async function finishCollectionTask(db: Db, runId: number): Promise<void> {
  const [run] = await db`SELECT f.collection_task_id,f.source_id,t.retry_root_id,
      coalesce((f.detail->>'detailPending')::int,0) AS pending
    FROM fetch_runs f JOIN collection_tasks t ON t.id=f.collection_task_id
    WHERE f.id=${runId} AND f.status='ok'`;
  if (!run) return;
  if (!run.pending) await db`UPDATE collection_tasks SET completed_at=now()
    WHERE id=${run.collection_task_id}`;
  await db`UPDATE sources SET scheduled_collection_task_id=NULL WHERE id=${run.source_id}`;
  const [source]=await db`SELECT enabled FROM sources WHERE id=${run.source_id}`;
  if (source?.enabled) await collectionTask(db,run.source_id,run.pending ? run.retry_root_id ?? run.collection_task_id : null);
}

/** Cancel an unattempted future plan changed by an operator; overdue debt remains visible. */
export async function replanCollectionTask(db: Db, sourceId: string): Promise<void> {
  const [s] = await db`SELECT s.id,s.enabled,s.next_fetch_at,t.id AS task_id,t.due_at
    FROM sources s JOIN collection_tasks t ON t.id=s.scheduled_collection_task_id
    WHERE s.id=${sourceId} AND t.due_at>now() AND NOT EXISTS (
      SELECT 1 FROM fetch_runs f WHERE f.collection_task_id=t.id)`;
  if (!s || s.enabled && s.next_fetch_at?.getTime() === s.due_at.getTime()) return;
  await db`UPDATE collection_tasks SET cancelled_at=now(),cancel_reason='source plan changed before due' WHERE id=${s.task_id}`;
  await db`UPDATE sources SET scheduled_collection_task_id=NULL WHERE id=${sourceId}`;
  if (s.enabled) await collectionTask(db,sourceId);
}

/** Retain 400 days of completed evidence; open obligations and their attempts never age out. */
export async function pruneCollectionLedger(before: Date): Promise<{tasks:number; plans:number}> {
  return sql.begin(async tx => {
    const tasks=await tx`DELETE FROM collection_tasks t WHERE coalesce(completed_at,cancelled_at) < ${before}
      AND NOT EXISTS (SELECT 1 FROM fetch_runs f WHERE f.collection_task_id=t.id)
      AND NOT EXISTS (SELECT 1 FROM sources s WHERE s.scheduled_collection_task_id=t.id)
      AND NOT EXISTS (SELECT 1 FROM collection_tasks child WHERE child.retry_root_id=t.id)`;
    const plans=await tx`DELETE FROM collection_plan_events p WHERE observed_at < ${before}
      AND id <> (SELECT max(id) FROM collection_plan_events WHERE source_id=p.source_id)`;
    return {tasks:tasks.count,plans:plans.count};
  });
}
