// Per-source deadline evidence. Other sources succeeding cannot recover this source's obligation.
import { sql } from "../db.ts";
import type { Finding } from "../lib/alerts.ts";

/** Queue expiry is ten minutes; allow up to three observed runs, bounded to an hour. */
export const recoveryGraceMs = (observedMs: number) => Math.min(3600_000, Math.max(600_000, observedMs * 3));

export async function collectionDeadlineFindings(now: number, announcedSources: string[] = []): Promise<Finding[]> {
  const at = new Date(now);
  const rows = await sql<{
    id: string; enabled: boolean; task_id: number | null; due_at: Date | null; status: string | null;
    run_id: number | null; started_at: Date | null; detail_pending: number; observed_ms: number;
  }[]>`SELECT s.id,s.enabled,t.id AS task_id,coalesce(t.due_at,p.next_fetch_at) AS due_at,
      r.status,r.id AS run_id,r.started_at,coalesce((r.detail->>'detailPending')::int,0) AS detail_pending,
      coalesce(samples.observed_ms,0) AS observed_ms
    FROM sources s
    LEFT JOIN LATERAL (SELECT id,due_at FROM collection_tasks WHERE source_id=s.id AND due_known
      AND completed_at IS NULL AND cancelled_at IS NULL AND due_at<=${at} ORDER BY due_at,id LIMIT 1) t ON true
    LEFT JOIN LATERAL (SELECT next_fetch_at FROM collection_plan_events WHERE source_id=s.id
      AND observed_at<=${at} AND enabled AND next_fetch_at IS NOT NULL AND observed_at<=next_fetch_at
      AND reason NOT IN ('reservation','failed') ORDER BY observed_at DESC,id DESC LIMIT 1) p ON true
    LEFT JOIN LATERAL (SELECT id,status,started_at,detail FROM fetch_runs WHERE collection_task_id=t.id
      AND origin='scheduled' AND started_at<=${at} ORDER BY started_at DESC,id DESC LIMIT 1) r ON true
    LEFT JOIN LATERAL (SELECT max(extract(epoch FROM (finished_at-started_at))*1000)::double precision AS observed_ms
      FROM (SELECT started_at,finished_at FROM fetch_runs WHERE source_id=s.id AND status='ok'
        AND finished_at<=${at} AND finished_at>=started_at ORDER BY finished_at DESC,id DESC LIMIT 20) recent) samples ON true
    WHERE (s.enabled OR s.id=ANY(${announcedSources}::text[])) AND s.participation_mode='editorial' AND s.kind IN ('rss','web_list','json_list','x_search')
      AND (t.id IS NOT NULL OR (s.kind IN ('rss','web_list','json_list') AND s.next_fetch_at=p.next_fetch_at
        AND NOT EXISTS (SELECT 1 FROM collection_tasks done WHERE done.source_id=s.id
          AND done.due_at=p.next_fetch_at AND (done.completed_at IS NOT NULL OR done.cancelled_at IS NOT NULL))))`;
  return rows.flatMap((r) => {
    if (!r.due_at || r.due_at.getTime() > now) return [];
    const grace = recoveryGraceMs(Number(r.observed_ms));
    const failed = r.status === "failed";
    if (!failed && now-r.due_at.getTime() <= grace) return [];
    const reason = !r.enabled ? "paused_unresolved" : failed ? "failed" : r.detail_pending > 0 ? "detail_pending" : "overdue";
    return [{
      key: `collection.source.${r.id}`, level: "today" as const,
      title: "单页采集有未清任务",
      impact: `${r.id} 的应采任务尚未收齐，其他页面成功不能补齐这一页`,
      heals: "该任务成功完成后恢复；历史详情缺口仍需逐项核对",
      action: "在逐源对账页核对任务与尝试，按采集恢复手册处理这一页",
      since: r.due_at,
      detail: `source=${r.id} task=${r.task_id ?? "plan"} attempt=${r.run_id ?? "none"} reason=${reason} due=${r.due_at.toISOString()} graceMs=${grace} observedMs=${Number(r.observed_ms)}`,
    }];
  });
}
