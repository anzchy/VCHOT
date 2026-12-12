// Explicit operator recovery: enqueue the existing scheduled identity, never a manual/forced fetch.
import { audit, Conflict } from "../audit.ts";
import { collectionEnabled } from "../config.ts";
import { sql } from "../db.ts";
import { enqueue, ensureQueue, QUEUES } from "../jobs/queue.ts";

export async function inspectCollectionTask(taskId: number) {
  const [task] = await sql`SELECT t.id AS "taskId",t.source_id AS "sourceId",t.due_at AS "dueAt",
    t.completed_at AS "completedAt",t.cancelled_at AS "cancelledAt",s.enabled,
    coalesce(s.scheduled_collection_task_id=t.id,false) AS current
    FROM collection_tasks t LEFT JOIN sources s ON s.id=t.source_id WHERE t.id=${taskId}`;
  return task ?? null;
}

export async function recoverCollectionTask(taskId: number, input: {reason:string}, actor: string) {
  if (!Number.isSafeInteger(taskId) || taskId<1) throw new Error("positive task id required");
  if (!input.reason?.trim()) throw new Error("recovery reason required");
  if (!collectionEnabled()) throw new Conflict("collection is disabled");
  await ensureQueue(QUEUES.fetchSource);
  return sql.begin(async tx=>{
    const [source]=await tx`SELECT s.id,s.enabled,s.scheduled_collection_task_id FROM sources s
      JOIN collection_tasks t ON t.source_id=s.id WHERE t.id=${taskId} FOR UPDATE OF s`;
    const [task]=await tx`SELECT *,due_at<=now() AS due FROM collection_tasks WHERE id=${taskId} FOR UPDATE`;
    if (!task) return null;
    if (task.completed_at || task.cancelled_at) return {taskId,sourceId:task.source_id,queued:false,state:"settled"};
    if (!source || !source.enabled) throw new Conflict("source is missing or paused");
    if (!task.due) throw new Conflict("task is not due");
    if (source.scheduled_collection_task_id!==taskId) throw new Conflict("task is not the current scheduled obligation; inspect detail debt separately");
    if ((await tx`SELECT 1 FROM fetch_runs WHERE collection_task_id=${taskId} AND status='running' LIMIT 1`).length)
      return {taskId,sourceId:source.id,queued:false,state:"running"};
    const jobId=await enqueue(QUEUES.fetchSource,{sourceId:source.id,collectionTaskId:taskId},{singletonKey:source.id},tx);
    if (!jobId) return {taskId,sourceId:source.id,queued:false,state:"already-queued"};
    await audit(actor,"collection.recover",`collection-task:${taskId}`,input.reason.trim(),
      {sourceId:source.id,taskId},{sourceId:source.id,taskId,jobId},{db:tx});
    return {taskId,sourceId:source.id,queued:true,state:"queued",jobId};
  });
}
