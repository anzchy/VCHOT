// Read-only reconciliation. Never infer scheduled attempts from manual/legacy timestamps.
import { readFile } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";
import type {
  CollectionAttempt,
  CollectionCoverage,
  CollectionCoverageRow,
  CollectionObligation,
  CollectionSwitches,
} from "@aihot/contracts/collection-coverage";
import {
  addDays,
  beijingAt,
  beijingDate,
  beijingMidnight,
  BEIJING_TIMEZONE,
} from "@aihot/contracts/time";
import { sql } from "../db.ts";
import { isRequestTimeout } from "./failure-category.ts";
import {
  collectionEnabled,
  modelCallsEnabled,
  publishAllEnabled,
  fixedSourceIntervals,
} from "../config.ts";
import { readHeartbeat } from "../operations/heartbeat.ts";

type Source = {
  id: string;
  name: string;
  kind: string;
  enabled?: boolean;
  tier: string;
  participation_mode: string;
  interval_minutes: number;
  config: Record<string, unknown>;
};
type Plan = {
  id: number;
  source_id: string;
  observed_at: Date;
  enabled: boolean;
  next_fetch_at: Date | null;
  reason: string;
  plan: { name?: string };
};
type Task = {
  id: number;
  source_id: string;
  due_at: Date;
  due_known: boolean;
  completed_at: Date | null;
  cancelled_at: Date | null;
  observed_at: Date;
  source_snapshot: { name?: string };
  completed_by08: boolean;
  due_by08: boolean;
};
const iso = (date: Date | null) => date?.toISOString() ?? null;
async function queueIndicators() {
  const [exists] =
    await sql`SELECT to_regclass('pgboss.job') IS NOT NULL AS present`;
  if (!exists!.present) return { known: false, rows: [] };
  const rows = await sql<
    { name: string; state: string; count: number; oldestAt: Date | null }[]
  >`SELECT name,state,count(*)::int AS count,min(created_on) AS "oldestAt" FROM pgboss.job WHERE state IN ('created','retry','active') GROUP BY name,state ORDER BY name,state`;
  return { known: true, rows };
}
const snapshot = (): CollectionSwitches => ({
  collectionEnabled: collectionEnabled(),
  modelCallsEnabled: modelCallsEnabled(),
  publishAllEnabled: publishAllEnabled(),
  fixedSourceIntervals: fixedSourceIntervals(),
});
const selectorConfig = (value: unknown): unknown => {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => /selector/i.test(key) || key === "detail")
      .map(([key, item]) => [
        key,
        key === "detail" ? selectorConfig(item) : item,
      ]),
  );
};
const timezoneConfig = (value: unknown): unknown => {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => /timezone|utcOffset/i.test(key) || key === "detail")
      .map(([key, item]) => [
        key,
        key === "detail" ? timezoneConfig(item) : item,
      ]),
  );
};

export async function collectionCoverage(
  day: string,
  now = new Date(),
): Promise<CollectionCoverage> {
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(day) ||
    !Number.isFinite(beijingMidnight(day).getTime()) ||
    beijingDate(beijingMidnight(day)) !== day ||
    day > beijingDate(now)
  ) {
    throw Object.assign(
      new Error("day must be a valid Beijing date no later than today"),
      { statusCode: 400 },
    );
  }
  const start = beijingMidnight(day),
    end = beijingMidnight(addDays(day, 1)),
    cutoff = beijingAt(day, "08:00");
  const horizon = new Date(Math.min(now.getTime(), end.getTime()));
  const [
    { sources: configured },
    live,
    events,
    tasks,
    runs,
    queues,
    heartbeat,
  ] = await Promise.all([
    readFile(
      new URL("../../../../industry/sources.json", import.meta.url),
      "utf8",
    ).then((text) => JSON.parse(text) as { sources: Source[] }),
    sql<
      Source[]
    >`SELECT id,name,kind,enabled,tier,participation_mode,interval_minutes,config FROM sources`,
    // Prior event establishes the day's opening state. Later observations are retained to detect cancellations.
    sql<
      Plan[]
    >`SELECT * FROM collection_plan_events WHERE observed_at <= ${horizon} AND (observed_at >= ${start} OR id IN (SELECT DISTINCT ON (source_id) id FROM collection_plan_events WHERE observed_at < ${start} AND reason NOT IN ('reservation','failed') ORDER BY source_id,observed_at DESC,id DESC)) ORDER BY observed_at,id`,
    sql<
      Task[]
    >`SELECT *,completed_at<=${cutoff} AS completed_by08,due_at<=${cutoff} AS due_by08 FROM collection_tasks WHERE observed_at<=${now} AND (beijing_day=${day}::date OR (due_at<${start} AND completed_at IS NULL AND cancelled_at IS NULL)) ORDER BY due_at,id`,
    sql<
      {
        id: number;
        collection_task_id: number;
        status: string;
        error: string | null;
        started_at: Date;
        finished_at: Date | null;
        found_count: number;
        new_count: number;
        detail: Record<string, unknown> | null;
      }[]
    >`SELECT f.id,f.collection_task_id,f.status,f.error,f.started_at,f.finished_at,f.found_count,f.new_count,f.detail FROM fetch_runs f JOIN collection_tasks t ON t.id=f.collection_task_id WHERE (t.beijing_day=${day}::date OR (t.due_at<${start} AND t.completed_at IS NULL AND t.cancelled_at IS NULL)) AND f.origin='scheduled' AND f.started_at<=${now} ORDER BY f.started_at,f.id`,
    queueIndicators(),
    readHeartbeat("worker"),
  ]);
  const firsts = await sql<
    { source_id: string; at: Date }[]
  >`SELECT source_id,min(observed_at) AS at FROM collection_plan_events GROUP BY source_id`;
  const ids = new Set([
    ...configured.map((s) => s.id),
    ...live.map((s) => s.id),
    ...events.map((s) => s.source_id),
    ...tasks.map((s) => s.source_id),
  ]);
  const rows: CollectionCoverageRow[] = [];
  for (const id of ids) {
    const expected = configured.find((s) => s.id === id),
      current = live.find((s) => s.id === id),
      history = events.filter((p) => p.source_id === id);
    const first = firsts.find((p) => p.source_id === id)?.at ?? null;
    let knowledge: CollectionCoverageRow["knowledge"] =
      first && first <= start
        ? "known"
        : first && first < horizon
          ? "partial"
          : "unknown";
    const recorded: CollectionObligation[] = tasks
      .filter((t) => t.source_id === id)
      .map((t) => {
        const attempts = runs
          .filter((r) => r.collection_task_id === t.id)
          .map<CollectionAttempt>((r) => ({
            id: r.id,
            status: r.status,
            startedAt: r.started_at.toISOString(),
            finishedAt: iso(r.finished_at),
            elapsedMs: r.finished_at
              ? r.finished_at.getTime() - r.started_at.getTime()
              : null,
            foundCount: r.found_count,
            newCount: r.new_count,
            detailPending: Number(r.detail?.detailPending ?? 0),
            detailFailures: Number(r.detail?.detailFailures ?? 0),
            failureCategory:
              r.status === "failed"
                ? isRequestTimeout(r.error)
                  ? "request_timeout"
                  : "collection_failed"
                : r.status === "skipped"
                  ? "skipped"
                  : Number(r.detail?.detailFailures ?? 0) > 0
                    ? "detail_failed"
                    : null,
          }));
        const completed =
          t.completed_at && t.completed_at <= now ? t.completed_at : null;
        return {
          taskId: t.id,
          dueAt: t.due_at.toISOString(),
          dueKnown: t.due_known,
          evidence: "task",
          cancelledAt:
            t.cancelled_at && t.cancelled_at <= now
              ? iso(t.cancelled_at)
              : null,
          completedAt: iso(completed),
          completedBy08: !!completed && t.completed_by08,
          dueBy08: t.due_by08,
          detailGap: (attempts.at(-1)?.detailFailures ?? 0) > 0,
          emptySuccess:
            !!completed &&
            attempts.at(-1)?.status === "ok" &&
            attempts.at(-1)?.newCount === 0 &&
            (attempts.at(-1)?.detailFailures ?? 0) === 0,
          attempts,
        };
      });
    const obligations = recorded.filter((o) => new Date(o.dueAt) >= start);
    const outstandingPrior = recorded.filter((o) => new Date(o.dueAt) < start);
    const normal = history.filter(
      (p) => !["reservation", "failed"].includes(p.reason),
    );
    for (let index = 0; index < normal.length; index++) {
      const plan = normal[index]!,
        due = plan.next_fetch_at;
      if (
        !plan.enabled ||
        !due ||
        due < start ||
        due >= end ||
        plan.observed_at > due ||
        obligations.some(
          (o) =>
            o.dueAt === due.toISOString() &&
            (!o.cancelledAt || plan.observed_at <= new Date(o.cancelledAt)),
        )
      )
        continue;
      // A changed/paused plan before its deadline cancels it; reservation and backoff never create new work.
      if (
        tasks.some(
          (t) =>
            t.source_id === id &&
            t.due_at <= plan.observed_at &&
            (!t.completed_at || t.completed_at > plan.observed_at) &&
            (!t.cancelled_at || t.cancelled_at > plan.observed_at),
        )
      )
        continue;
      const change = normal
        .slice(index + 1)
        .find(
          (p) =>
            p.observed_at <= due &&
            (!p.enabled || p.next_fetch_at?.getTime() !== due.getTime()),
        );
      obligations.push({
        taskId: null,
        dueAt: due.toISOString(),
        dueKnown: true,
        evidence: "plan",
        cancelledAt: iso(change?.observed_at ?? null),
        completedAt: null,
        completedBy08: false,
        dueBy08: due <= cutoff,
        detailGap: false,
        emptySuccess: false,
        attempts: [],
      });
    }
    obligations.sort((a, b) => a.dueAt.localeCompare(b.dueAt));
    const active = obligations.filter((o) => !o.cancelledAt),
      open = active.filter((o) => !o.completedAt),
      lastPlan = history.filter((p) => p.observed_at < horizon).at(-1);
    if (knowledge === "known" && active.some((o) => !o.dueKnown))
      knowledge = "partial";
    const completedCount = active.length - open.length;
    const unresolved = [...open, ...outstandingPrior];
    let state: CollectionCoverageRow["state"];
    const detailGap = [...active, ...outstandingPrior].some((o) => o.detailGap);
    if (detailGap) state = "detail_failed";
    else if (unresolved.some((o) => o.attempts.at(-1)?.detailPending))
      state = "detail_pending";
    else if (unresolved.some((o) => o.attempts.at(-1)?.failureCategory === "request_timeout"))
      state = "timeout";
    else if (unresolved.some((o) => o.attempts.at(-1)?.status === "failed"))
      state = "failed";
    else if (unresolved.some((o) => new Date(o.dueAt) < horizon))
      state = "overdue";
    else if (open.length) state = "scheduled";
    else if (active.length)
      state = active.some((o) => o.dueBy08 && !o.completedBy08)
        ? "late"
        : active.every((o) => o.emptySuccess)
          ? "empty_success"
          : "success";
    else
      state =
        knowledge === "unknown"
          ? "unknown"
          : lastPlan?.enabled === false
            ? "paused"
            : "not_due";
    if (!unresolved.length && knowledge !== "known") state = "unknown";
    const drift =
      expected && current
        ? {
            enabled: current.enabled !== (expected.enabled ?? true),
            kind: current.kind !== expected.kind,
            tier: current.tier !== expected.tier,
            participation:
              current.participation_mode !== expected.participation_mode,
            interval: current.interval_minutes !== expected.interval_minutes,
            timezone: !isDeepStrictEqual(
              timezoneConfig(current.config),
              timezoneConfig(expected.config),
            ),
            selectors: !isDeepStrictEqual(
              selectorConfig(current.config),
              selectorConfig(expected.config),
            ),
            config: !isDeepStrictEqual(current.config, expected.config),
          }
        : null;
    rows.push({
      sourceId: id,
      name:
        expected?.name ??
        current?.name ??
        history.at(-1)?.plan.name ??
        tasks.find((t) => t.source_id === id)?.source_snapshot.name ??
        id,
      configured: !!expected,
      live: !!current,
      knowledge,
      firstObservedAt: iso(first),
      state,
      dueCount: knowledge === "known" ? active.length : null,
      cancelledCount: obligations.length - active.length,
      completedCount,
      completedBy08: active.filter((o) => o.completedBy08).length,
      finalCompletedAt:
        active.length && !open.length && !detailGap
          ? active
              .map((o) => o.completedAt!)
              .sort()
              .at(-1)!
          : null,
      obligations,
      outstandingPrior,
      drift,
    });
  }
  const switches = heartbeat?.value.switches;
  const fresh =
    heartbeat &&
    now.getTime() - heartbeat.updated_at.getTime() < 180_000 &&
    heartbeat.updated_at <= now;
  const valid =
    switches &&
    Object.keys(snapshot()).every(
      (key) => typeof switches[key as keyof CollectionSwitches] === "boolean",
    );
  return {
    day,
    timezone: BEIJING_TIMEZONE,
    checkedAt: now.toISOString(),
    cutoffAt: cutoff.toISOString(),
    cutoffReached: now >= cutoff,
    rows,
    switches: {
      apiConfig: snapshot(),
      worker:
        fresh && valid
          ? {
              collectionEnabled: switches.collectionEnabled,
              modelCallsEnabled: switches.modelCallsEnabled,
              publishAllEnabled: switches.publishAllEnabled,
              fixedSourceIntervals: switches.fixedSourceIntervals,
            }
          : null,
      workerStatus: !heartbeat
        ? "missing"
        : !fresh
          ? "stale"
          : valid
            ? "fresh"
            : "unknown",
      workerAt: iso(heartbeat?.updated_at ?? null),
      workerRelease: heartbeat?.value.release ?? null,
    },
    queuesKnown: queues.known,
    queues: queues.rows.map((q) => ({ ...q, oldestAt: iso(q.oldestAt) })),
  };
}
