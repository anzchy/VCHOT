import { recoveryGraceMs } from "@aihot/backend/operations/collection";
import { sql, type Tx } from "@aihot/backend/db";
import { enqueueOn, recordRun } from "@aihot/backend/jobs/queue";
import type { Finding } from "@aihot/backend/lib/alerts";
import { defineQueue, type EngineHooks } from "@aihot/backend/modules";
import { FUNDING, hasFundingInput, rebuildFundingRounds } from "./rounds.ts";

const REBUILD = "funding.rebuild";
const ENQUEUE = "funding.rebuild.enqueue";

export const fundingRebuild = defineQueue<Record<string, never>>({
  name: REBUILD,
  // Deduplicate waiting jobs, while accepting a successor until pg-boss marks the active job complete.
  options: { policy: "short", retryLimit: 2, retryDelay: 60 },
  worker: { localConcurrency: 1, pollingIntervalSeconds: 2 },
  run: () => recordRun(REBUILD, async () => {
    for (;;) {
      const result = await rebuildFundingRounds(undefined, { pendingOnly: true });
      // Lock the row even if its last committed version appears clean.
      const [state] = await sql<{ pending: boolean }[]>`SELECT requested > applied AS pending FROM funding_rebuild_state FOR SHARE`;
      if (!state?.pending) return result;
    }
  }),
});

export async function requestFundingRebuild(tx: Tx, inputChanged = false) {
  const [request] = await tx<{ requested: number }[]>`INSERT INTO funding_rebuild_state (requested) VALUES (1)
    ON CONFLICT (id) DO UPDATE SET requested = funding_rebuild_state.requested + 1 RETURNING requested`;
  if (inputChanged) await tx`INSERT INTO funding_pending_changes (generation) VALUES (${request!.requested})`;
  try {
    await tx.savepoint((sp) => enqueueOn(fundingRebuild, {}, { singletonKey: REBUILD }, sp));
    // A null pg-boss result under the short policy means a job is already waiting.
    return { queued: true, generation: request!.requested };
  } catch {
    // A SQL failure must roll back its savepoint before we can keep the publication and record the failure.
    await tx`INSERT INTO job_runs (job, status, finished_at, detail, error)
      VALUES (${ENQUEUE}, 'failed', now(), ${tx.json({ generation: request!.requested })}, 'Could not enqueue funding rebuild')`;
    return { queued: false, generation: request!.requested };
  }
}

export const enqueueFundingRebuild = () => sql.begin(async (tx) => (await requestFundingRebuild(tx)).queued);

export const fundingArticlePublished: EngineHooks["articlePublished"] = async ({ before, after }, tx) => {
  if ([before, after].some((state) => state?.listed && state.category === FUNDING)) await requestFundingRebuild(tx, true);
};

export const fundingSourceParticipationChanged: EngineHooks["sourceParticipationChanged"] = async (change, tx) => {
  const { sourceId, before, after, generation } = change;
  if ((before === "editorial") === (after === "editorial")) return;
  // Read the old projection against either participation mode. Also retain a reversal while a
  // prior change is being projected or awaits its funding rebuild.
  if (!await hasFundingInput(tx, sourceId, { ignoreParticipation: true })
      && !(await tx`SELECT 1 FROM funding_pending_source_changes WHERE source_id = ${sourceId} LIMIT 1`).length) return;
  await tx`INSERT INTO funding_pending_source_changes (source_id, republish_generation) VALUES (${sourceId}, ${generation})`;
};

export const fundingSourceRepublished: EngineHooks["sourceRepublished"] = ({ sourceId, previousCategories, changedPublicCategories, generation }) =>
  sql.begin(async (tx) => {
    const waiting = await tx`SELECT 1 FROM funding_pending_source_changes
      WHERE source_id = ${sourceId} AND republish_generation <= ${generation} AND funding_generation IS NULL LIMIT 1`;
    const listedFunding = waiting.length === 0 && await hasFundingInput(tx, sourceId);
    if (!waiting.length && !previousCategories.includes(FUNDING) && !listedFunding) return;
    // A restore can first become visible during projection. A no-op retry adds no new clock.
    const request = await requestFundingRebuild(tx, listedFunding && changedPublicCategories.includes(FUNDING));
    if (waiting.length) {
      await tx`UPDATE funding_pending_source_changes SET funding_generation = ${request.generation}
        WHERE source_id = ${sourceId} AND republish_generation <= ${generation} AND funding_generation IS NULL`;
    }
  });

export async function fundingRebuildAlerts(now: number): Promise<Finding[]> {
  const cutoff = new Date(now);
  const rows = await sql<{ job: string; finished_at: Date }[]>`
    SELECT job, finished_at FROM (
      SELECT job, finished_at, status FROM job_runs
      WHERE job = ${REBUILD} AND status IN ('ok', 'failed') AND finished_at <= ${cutoff}
      ORDER BY finished_at DESC, id DESC LIMIT 1
    ) last_rebuild WHERE status = 'failed'
    UNION ALL
    SELECT job, min(finished_at) AS finished_at FROM job_runs
    WHERE job = ${ENQUEUE} AND status = 'failed' AND finished_at <= ${cutoff}
      AND (detail->>'generation')::bigint > coalesce((SELECT applied FROM funding_rebuild_state), 0)
    GROUP BY job`;
  const findings: Finding[] = rows.map(({ job, finished_at }) => ({
    key: job,
    level: "today",
    title: job === ENQUEUE ? "融资更新未能排队" : "融资表重建失败",
    impact: "融资预览可能缺少最新变化",
    heals: "下一次成功重建会补齐",
    action: "查看后台运行记录，确认融资表恢复更新",
    since: finished_at,
  }));
  const [pending] = await sql<{ requested:number; applied:number; oldest:Date|null; observed_ms:number }[]>`
    SELECT coalesce(state.requested,0) AS requested,coalesce(state.applied,0) AS applied,
      least((SELECT min(changed_at) FROM funding_pending_changes WHERE generation>coalesce(state.applied,0)),
        (SELECT min(changed_at) FROM funding_pending_source_changes)) AS oldest,
      coalesce((SELECT max(extract(epoch FROM (finished_at-started_at))*1000)::double precision FROM (
        SELECT started_at,finished_at FROM job_runs WHERE job=${REBUILD} AND status='ok'
          AND finished_at<=${cutoff} AND finished_at>=started_at ORDER BY finished_at DESC,id DESC LIMIT 20) recent),0) AS observed_ms
    FROM (VALUES (true)) singleton(id) LEFT JOIN funding_rebuild_state state USING(id)`;
  let oldest=pending?.oldest ?? null;
  if (pending && pending.requested>pending.applied && !oldest) {
    const [queue]=await sql`SELECT to_regclass('pgboss.job') IS NOT NULL AS present`;
    if (queue!.present) {
      const [job]=await sql`SELECT min(created_on) AS at FROM pgboss.job WHERE name=${REBUILD}
        AND state IN ('created','retry','active') AND created_on<=${cutoff}`;
      oldest=job?.at ?? null;
    }
  }
  if (pending && (pending.requested>pending.applied || pending.oldest) &&
      (!oldest || now-oldest.getTime()>recoveryGraceMs(Number(pending.observed_ms)))) findings.push({
    key: "funding.rebuild.pending", level: "today", title: "融资更新仍有未应用变化",
    impact: "融资表可能缺少已发现或已更正的文章，不能把当前表当作收齐",
    heals: "来源投影和融资重建追平后恢复；仅重建成功一条日志不代表追平",
    action: "检查 worker 心跳、来源投影队列与重建代次，按恢复手册核对原日及周月窗口",
    since: oldest ?? undefined,
    detail: `requested=${pending.requested} applied=${pending.applied} gap=${Math.max(0,pending.requested-pending.applied)} oldest=${oldest?.toISOString() ?? "unknown-no-pending-job"} graceMs=${recoveryGraceMs(Number(pending.observed_ms))}`,
  });
  return findings;
}
