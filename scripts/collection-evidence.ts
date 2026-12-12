// Operational evidence only: no collection, model calls, schedule changes or historical fabrication.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { open, readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { addDays, beijingDate, beijingMidnight } from "@aihot/contracts/time";
import type {
  CollectionCoverage,
  CollectionObligation,
} from "@aihot/contracts/collection-coverage";
import type {
  CollectionOutcomes,
  AdminFundingHealth,
  BeforeJson,
} from "@aihot/contracts/admin";

const configuredSourceIds = (
  JSON.parse(
    readFileSync(new URL("../industry/sources.json", import.meta.url), "utf8"),
  ) as { sources: Array<{ id: string }> }
).sources
  .map((s) => s.id)
  .sort();
type Input = {
  day: string;
  capturedAt: Date;
  environment: "production" | "simulation";
  release: string;
  coverage: CollectionCoverage;
  outcomes: CollectionOutcomes;
  fundingHealth: BeforeJson<AdminFundingHealth> | null;
  releaseProvenance?: "checkout" | "environment" | "simulation";
  legacy: {
    epoch: number;
    overrides: number;
    blocked: number;
    unpublished: number;
  };
};
const token = (value: string) =>
  /^[\p{L}\p{N}_.:-]{1,120}$/u.test(value)
    ? value
    : `sha256:${createHash("sha256").update(value).digest("hex")}`;
function validDay(day: string) {
  return (
    /^\d{4}-\d{2}-\d{2}$/.test(day) &&
    Number.isFinite(beijingMidnight(day).getTime()) &&
    beijingDate(beijingMidnight(day)) === day
  );
}
function obligation(o: CollectionObligation) {
  return {
    taskId: o.taskId,
    dueAt: o.dueAt,
    dueKnown: o.dueKnown,
    evidence: o.evidence,
    cancelledAt: o.cancelledAt,
    completedAt: o.completedAt,
    completedBy08: o.completedBy08,
    dueBy08: o.dueBy08,
    detailGap: o.detailGap,
    emptySuccess: o.emptySuccess,
    attempts: o.attempts.map((a) => ({
      id: a.id,
      status: token(a.status),
      startedAt: a.startedAt,
      finishedAt: a.finishedAt,
      elapsedMs: a.elapsedMs,
      failureCategory: a.failureCategory,
      foundCount: a.foundCount,
      newCount: a.newCount,
      detailPending: a.detailPending,
      detailFailures: a.detailFailures,
    })),
  };
}
function tally(values: Array<string | null>) {
  const result: Record<string, number> = {};
  for (const value of values) {
    const key = token(value ?? "none");
    result[key] = (result[key] ?? 0) + 1;
  }
  return result;
}
export function buildEvidence(input: Input) {
  const { day, capturedAt, coverage: c, outcomes: o } = input;
  if (
    !validDay(day) ||
    !Number.isFinite(capturedAt.getTime()) ||
    day >= beijingDate(capturedAt)
  )
    throw new Error("Capture requires a completed Beijing day");
  if (
    c.day !== day ||
    o.day !== day ||
    c.checkedAt !== capturedAt.toISOString()
  )
    throw new Error("Reader provenance does not match capture");
  if (!/^[a-f0-9]{40}$/.test(input.release))
    throw new Error("release must be a full Git SHA");
  const costs = (values: CollectionOutcomes["costs"]["day"]) =>
    values.map((v) => ({
      sourceId: v.sourceId === null ? null : token(v.sourceId),
      service: token(v.service),
      model: token(v.model),
      currency: v.currency === null ? null : token(v.currency),
      basis: v.basis,
      attempts: v.attempts,
      amount: v.amount,
      estimateBasis:
        v.tariff === null
          ? null
          : v.tariff === "recorded-attempt-estimate"
            ? "recorded-attempt-estimate"
            : (v.tariff.match(
                /input=[\d.]+, cached=[\d.]+, output=[\d.]+ [A-Z]{3}\/1M tokens$/,
              )?.[0] ?? "tariff-unavailable"),
    }));
  return {
    schema: "vchot.collection-evidence/v1" as const,
    day,
    capturedAt: capturedAt.toISOString(),
    environment: input.environment,
    release: input.release,
    releaseProvenance:
      input.releaseProvenance ??
      (input.environment === "simulation" ? "simulation" : "checkout"),
    configuredSourceIds,
    captureKind:
      beijingDate(capturedAt) === addDays(day, 1) ? "observed" : "backfill",
    provenance: {
      coverageCheckedAt: c.checkedAt,
      cutoffAt: c.cutoffAt,
      cutoffReached: c.cutoffReached,
      coverage: "ledger-read",
      outcomes: "current-guarded-read",
      historicalState: "not-reconstructed",
    },
    sources: c.rows.map((r) => ({
      sourceId: token(r.sourceId),
      configured: r.configured,
      live: r.live,
      knowledge: r.knowledge,
      firstObservedAt: r.firstObservedAt,
      state: r.state,
      expected: r.dueCount,
      missing:
        r.dueCount === null ? null : Math.max(0, r.dueCount - r.completedCount),
      cancelled: r.cancelledCount,
      completed: r.completedCount,
      completedBy08: r.completedBy08,
      finalCompletedAt: r.finalCompletedAt,
      detailGaps: [...r.obligations, ...r.outstandingPrior].filter(
        (v) => v.detailGap,
      ).length,
      failedAttempts: [...r.obligations, ...r.outstandingPrior]
        .flatMap((v) => v.attempts)
        .filter((v) => v.failureCategory !== null).length,
      overdue: [...r.obligations, ...r.outstandingPrior].filter(
        (v) =>
          !v.completedAt &&
          !v.cancelledAt &&
          v.dueAt < capturedAt.toISOString(),
      ).length,
      late: r.obligations.filter(
        (v) => v.completedAt && v.dueBy08 && !v.completedBy08 && !v.cancelledAt,
      ).length,
      drift: r.drift,
      obligations: r.obligations.map(obligation),
      outstandingPrior: r.outstandingPrior.map(obligation),
    })),
    switches: {
      currentProcess: { ...c.switches.apiConfig },
      apiStatus: "not-observed" as const,
      worker: c.switches.worker ? { ...c.switches.worker } : null,
      workerStatus: c.switches.workerStatus,
      workerAt: c.switches.workerAt,
      workerRelease:
        c.switches.workerRelease &&
        /^[a-f0-9]{40}$/.test(c.switches.workerRelease)
          ? c.switches.workerRelease
          : null,
    },
    queue: {
      known: c.queuesKnown,
      rows: c.queues.map((q) => ({
        name: token(q.name),
        state: token(q.state),
        count: q.count,
        oldestAt: q.oldestAt,
      })),
    },
    outcomes: {
      discoveredArticles: o.articles.length,
      processing: tally(o.articles.map((a) => a.processingState)),
      publication: tally(o.articles.map((a) => a.publication)),
      category: tally(o.articles.map((a) => a.category)),
      fundingReasons: tally(o.articles.map((a) => a.funding?.reason ?? null)),
      retryOutcomes: tally(o.articles.map((a) => a.retryOutcome)),
      guardedConfirmedRounds: o.funding?.rounds.length ?? null,
      contributions:
        o.funding?.sources.map((s) => ({
          ...s,
          sourceId: token(s.sourceId),
        })) ?? null,
    },
    costs: {
      day: costs(o.costs.day),
      month: costs(o.costs.month),
      budget: { ...o.costs.budget },
    },
    funding: {
      known: input.fundingHealth !== null,
      lastSuccessAt: input.fundingHealth?.lastSuccess?.at
        ? new Date(input.fundingHealth.lastSuccess.at).toISOString()
        : null,
      oldestPendingChangeAt: input.fundingHealth?.oldestPendingChangeAt
        ? new Date(input.fundingHealth.oldestPendingChangeAt).toISOString()
        : null,
    },
    legacy: {
      epoch: input.legacy.epoch,
      overrides: input.legacy.overrides,
      blocked: input.legacy.blocked,
      unpublished: input.legacy.unpublished,
    },
  };
}
export type Evidence = ReturnType<typeof buildEvidence>;
export async function archiveEvidence(file: string, evidence: Evidence) {
  const handle = await open(file, "wx", 0o600);
  try {
    await handle.writeFile(`${JSON.stringify(evidence, null, 2)}\n`, "utf8");
    await handle.sync();
  } finally {
    await handle.close();
  }
}
export function verifyEvidence(snapshots: Evidence[], start: string) {
  if (!validDay(start)) throw new Error("Invalid Beijing start day");
  const days = Array.from({ length: 7 }, (_, i) => addDays(start, i));
  const results = days.map((day) => {
    const candidates = snapshots.filter((s) => s.day === day);
    const acceptable = candidates.filter(
      (s) =>
        s.environment === "production" &&
        s.captureKind === "observed" &&
        Number.isFinite(Date.parse(s.capturedAt)) &&
        beijingDate(s.capturedAt) === addDays(day, 1),
    );
    const unknown: string[] = [],
      gaps: string[] = [],
      reviewFlags: string[] = [];
    if (!acceptable.length)
      return {
        day,
        observation: "missing" as const,
        health: "unknown" as const,
        reasons: ["missing-production-next-day-observation"],
        reviewFlags,
        snapshots: candidates.length,
      };
    // A repeat cannot add an observed day; the last next-day read preserves the ledger's recovery attempts.
    const s = acceptable.sort((a, b) =>
      b.capturedAt.localeCompare(a.capturedAt),
    )[0]!;
    const valid =
      s.schema === "vchot.collection-evidence/v1" &&
      /^[a-f0-9]{40}$/.test(s.release) &&
      s.provenance.coverageCheckedAt === s.capturedAt &&
      s.provenance.cutoffReached;
    if (!valid) unknown.push("invalid-provenance");
    if (
      JSON.stringify(s.configuredSourceIds) !==
      JSON.stringify(configuredSourceIds)
    )
      unknown.push("configured-source-catalog-mismatch");
    for (const id of configuredSourceIds) {
      const matches = s.sources.filter(
        (r) => r.sourceId === id && r.configured,
      );
      if (matches.length !== 1) {
        unknown.push(id + ":missing-or-duplicate-configured-source");
        continue;
      }
      const r = matches[0]!,
        prefix = id + ":";
      if (!r.live || r.knowledge !== "known" || r.expected === null)
        unknown.push(prefix + "unknown-coverage");
      const active = r.obligations.filter((v) => !v.cancelledAt);
      if (
        r.expected !== active.length ||
        r.completed !== active.filter((v) => v.completedAt).length ||
        r.missing !== active.filter((v) => !v.completedAt).length ||
        r.cancelled !== r.obligations.length - active.length ||
        r.completedBy08 !== active.filter((v) => v.completedBy08).length
      )
        unknown.push(prefix + "obligation-count-mismatch");
      if (
        r.obligations.some((v) => !v.dueKnown) ||
        active.some(
          (v) =>
            v.completedAt &&
            (v.evidence !== "task" ||
              !v.attempts.some(
                (a) =>
                  a.status === "ok" &&
                  a.finishedAt !== null &&
                  a.finishedAt <= s.capturedAt,
              )),
        )
      )
        unknown.push(prefix + "unverified-task-outcome");
      const detailGaps = [...r.obligations, ...r.outstandingPrior].filter(
        (v) => v.detailGap || (v.attempts.at(-1)?.detailFailures ?? 0) > 0,
      ).length;
      if (r.detailGaps !== detailGaps)
        unknown.push(prefix + "detail-gap-count-mismatch");
      const final =
        active.length && active.every((v) => v.completedAt) && !detailGaps
          ? active
              .map((v) => v.completedAt!)
              .sort()
              .at(-1)!
          : null;
      if (r.finalCompletedAt !== final)
        unknown.push(prefix + "final-completion-mismatch");
      if (
        r.missing ||
        r.overdue ||
        r.detailGaps ||
        r.outstandingPrior.length ||
        [
          "failed",
          "timeout",
          "detail_pending",
          "detail_failed",
          "overdue",
          "scheduled",
        ].includes(r.state)
      )
        gaps.push(prefix + "recorded-gap");
      if (r.state === "paused") reviewFlags.push(prefix + "paused");
      if (r.late || r.failedAttempts)
        reviewFlags.push(prefix + "late-or-recovered-attempts");
      if (r.drift && Object.values(r.drift).some(Boolean))
        reviewFlags.push(prefix + "configuration-drift");
    }
    if (s.sources.some((r) => !configuredSourceIds.includes(r.sourceId)))
      reviewFlags.push("additional-live-or-historical-sources");
    if (
      s.switches.workerStatus !== "fresh" ||
      !s.switches.worker ||
      s.switches.workerRelease !== s.release
    )
      unknown.push("worker-release-or-switch-evidence-unknown");
    else {
      for (const key of [
        "collectionEnabled",
        "modelCallsEnabled",
        "publishAllEnabled",
        "fixedSourceIntervals",
      ] as const) {
        if (!s.switches.worker[key]) reviewFlags.push(`worker-${key}-disabled`);
      }
    }
    if (
      s.switches.worker &&
      JSON.stringify(s.switches.currentProcess) !==
        JSON.stringify(s.switches.worker)
    )
      reviewFlags.push("cli-worker-switch-difference");
    reviewFlags.push("api-process-switches-not-observed");
    if (!s.queue.known) unknown.push("unknown-queue");
    if (
      !s.funding.known ||
      !s.funding.lastSuccessAt ||
      s.outcomes.guardedConfirmedRounds === null
    )
      unknown.push("funding-state-unknown");
    if (s.funding.oldestPendingChangeAt) gaps.push("funding-changes-pending");
    if (
      s.legacy.blocked ||
      s.legacy.unpublished ||
      s.legacy.epoch ||
      s.legacy.overrides
    )
      reviewFlags.push("historical-or-legacy-records-for-sampling");
    if (
      s.costs.month.some(
        (c) =>
          c.basis === "unpriced" ||
          c.amount === null ||
          c.estimateBasis === "tariff-unavailable",
      )
    )
      reviewFlags.push("unpriced-model-costs-budget-unverified");
    if (s.costs.month.some((c) => c.currency !== "CNY"))
      reviewFlags.push("non-CNY-costs-no-conversion-budget-unverified");
    if (s.costs.month.some((c) => c.basis === "estimated"))
      reviewFlags.push("model-costs-include-explicit-estimates");
    if (
      s.costs.month.reduce(
        (n, c) => n + (c.currency === "CNY" ? (c.amount ?? 0) : 0),
        0,
      ) > 100
    )
      gaps.push("CNY-model-month-budget-exceeded");
    const allPaused = configuredSourceIds.every((id) =>
      s.sources.some(
        (r) => r.sourceId === id && r.configured && r.state === "paused",
      ),
    );
    if (allPaused) reviewFlags.push("all-configured-sources-paused");
    return {
      day,
      observation: valid ? ("complete" as const) : ("invalid" as const),
      health: unknown.length
        ? ("unknown" as const)
        : gaps.length
          ? ("gaps" as const)
          : allPaused
            ? ("paused" as const)
            : ("healthy" as const),
      reasons: [...unknown, ...gaps],
      reviewFlags,
      snapshots: candidates.length,
    };
  });
  const observed = results.filter((r) => r.observation === "complete").length;
  const health = results.some((r) => r.health === "unknown")
    ? "unknown"
    : results.some((r) => r.health === "gaps")
      ? "gaps"
      : results.some((r) => r.health === "paused")
        ? "paused"
        : "healthy";
  return {
    status:
      observed !== 7 || health === "unknown"
        ? ("blocked" as const)
        : health === "gaps" ||
            health === "paused" ||
            results.some((r) =>
              r.reviewFlags.some((f) =>
                /budget-unverified|disabled$|configuration-drift$|all-configured-sources-paused/.test(
                  f,
                ),
              ),
            )
          ? ("needs-review" as const)
          : ("pass" as const),
    observations: {
      status: observed === 7 ? "complete" : "incomplete",
      observed,
      required: 7,
    },
    health,
    start,
    end: days[6]!,
    days: results,
  };
}

export async function captureEvidence(
  day: string,
  release: string,
  environment: "production" | "simulation",
) {
  let releaseProvenance: Input["releaseProvenance"] = "simulation";
  if (environment === "production") {
    const declared = process.env.AIHOT_RELEASE;
    if (declared) {
      if (declared !== release)
        throw new Error("Production release must match AIHOT_RELEASE");
      releaseProvenance = "environment";
    } else {
      const checkout = execFileSync("git", ["rev-parse", "HEAD"], {
        cwd: new URL("..", import.meta.url),
        encoding: "utf8",
      }).trim();
      if (checkout !== release)
        throw new Error("Production release must match checkout");
      releaseProvenance = "checkout";
    }
  }
  const [
    { collectionCoverage },
    { readCollectionOutcomes },
    { installModules, serverModules },
    { SERVER_MODULES },
    { sql, closeDb },
    { retireSelectedState },
  ] = await Promise.all([
    import("@aihot/backend/admin/collection-coverage"),
    import("@aihot/backend/admin/collection-outcomes"),
    import("@aihot/backend/modules"),
    import("../site/modules/server.ts"),
    import("@aihot/backend/db"),
    import("./retire-selected-state.ts"),
  ]);
  installModules(SERVER_MODULES);
  const capturedAt = new Date();
  try {
    const [coverage, outcomes, fundingHealth, legacy, [counts]] =
      await Promise.all([
        collectionCoverage(day, capturedAt),
        readCollectionOutcomes(day, capturedAt),
        serverModules()
          .find((m) => m.fundingHealth)
          ?.fundingHealth?.() ?? null,
        retireSelectedState(sql, false),
        sql<
          { blocked: number; unpublished: number }[]
        >`SELECT count(*) FILTER (WHERE a.processing_state='blocked')::int AS blocked,count(*) FILTER (WHERE p.article_id IS NULL)::int AS unpublished FROM articles a LEFT JOIN publications p ON p.article_id=a.id`,
      ]);
    return buildEvidence({
      day,
      capturedAt,
      release,
      environment,
      releaseProvenance,
      coverage,
      outcomes,
      fundingHealth,
      legacy: {
        ...legacy,
        blocked: counts!.blocked,
        unpublished: counts!.unpublished,
      },
    });
  } finally {
    await closeDb();
  }
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const [command, ...args] = process.argv.slice(2);
  try {
    if (command === "capture" && args.length === 4) {
      const [day, file, release, environment] = args;
      if (environment !== "production" && environment !== "simulation")
        throw new Error("environment must be production or simulation");
      const evidence = await captureEvidence(day!, release!, environment);
      await archiveEvidence(file!, evidence);
      console.log(
        JSON.stringify({
          file,
          day,
          captureKind: evidence.captureKind,
          environment,
        }),
      );
    } else if (command === "verify" && args.length >= 2) {
      const [start, ...files] = args;
      const snapshots = await Promise.all(
        files.map(
          async (f) => JSON.parse(await readFile(f, "utf8")) as Evidence,
        ),
      );
      const result = verifyEvidence(snapshots, start!);
      console.log(JSON.stringify(result, null, 2));
      if (result.status !== "pass") process.exitCode = 2;
    } else
      throw new Error(
        "Usage: collection-evidence.ts capture DAY NEW_FILE FULL_RELEASE_SHA production|simulation | verify START_DAY FILE...",
      );
  } catch {
    console.error(
      "Evidence command failed; check dates, input schema, database access and exclusive output path. No provider error payload is printed.",
    );
    process.exitCode = 1;
  }
}
