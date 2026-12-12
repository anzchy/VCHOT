import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  buildEvidence,
  archiveEvidence,
  verifyEvidence,
} from "../scripts/collection-evidence.ts";
import type { CollectionCoverage } from "@aihot/contracts/collection-coverage";
import type { CollectionOutcomes } from "@aihot/contracts/admin";

const singleCoverage = (day: string): CollectionCoverage => ({
  day,
  timezone: "Asia/Shanghai",
  checkedAt: `${day}T16:05:00.000Z`,
  cutoffAt: `${day}T00:00:00Z`,
  cutoffReached: true,
  rows: [
    {
      sourceId: "source-a",
      name: "secret title https://private.example/key",
      configured: true,
      live: true,
      knowledge: "known",
      firstObservedAt: "2025-01-01T00:00:00Z",
      state: "success",
      dueCount: 1,
      cancelledCount: 0,
      completedCount: 1,
      completedBy08: 1,
      finalCompletedAt: `${day}T00:00:00Z`,
      obligations: [
        {
          taskId: 1,
          dueAt: `${day}T00:00:00Z`,
          dueKnown: true,
          evidence: "task",
          cancelledAt: null,
          completedAt: `${day}T00:00:00Z`,
          completedBy08: true,
          dueBy08: true,
          detailGap: false,
          emptySuccess: false,
          attempts: [
            {
              id: 1,
              status: "ok",
              startedAt: `${day}T00:00:00Z`,
              finishedAt: `${day}T00:00:00Z`,
              elapsedMs: 0,
              failureCategory: null,
              foundCount: 1,
              newCount: 1,
              detailPending: 0,
              detailFailures: 0,
            },
          ],
        },
      ],
      outstandingPrior: [],
      drift: null,
    },
  ],
  switches: {
    apiConfig: {
      collectionEnabled: true,
      modelCallsEnabled: true,
      publishAllEnabled: true,
      fixedSourceIntervals: true,
    },
    worker: {
      collectionEnabled: true,
      modelCallsEnabled: true,
      publishAllEnabled: true,
      fixedSourceIntervals: true,
    },
    workerStatus: "fresh",
    workerAt: `${day}T16:04:00Z`,
    workerRelease: "a".repeat(40),
  },
  queuesKnown: true,
  queues: [],
});
const sourceIds = (
  JSON.parse(
    readFileSync(new URL("../industry/sources.json", import.meta.url), "utf8"),
  ) as { sources: Array<{ id: string }> }
).sources.map((s) => s.id);
const coverage = (day: string): CollectionCoverage => {
  const c = singleCoverage(day);
  c.rows = sourceIds.map((sourceId) => ({
    ...structuredClone(c.rows[0]!),
    sourceId,
  }));
  return c;
};
const outcomes = (day: string): CollectionOutcomes => ({
  day,
  articles: [],
  funding: { articles: {}, rounds: [], sources: [], publishers: [] },
  costs: {
    day: [],
    month: [],
    budget: {
      currency: "CNY",
      amount: 100,
      scope: "model-only",
      month: day.slice(0, 7),
    },
  },
});
const make = (
  day: string,
  capture: string,
  environment: "production" | "simulation" = "production",
) =>
  buildEvidence({
    day,
    capturedAt: new Date(capture),
    environment,
    release: "a".repeat(40),
    coverage: coverage(day),
    outcomes: outcomes(day),
    fundingHealth: {
      lastSuccess: {
        at: `${day}T16:04:00Z`,
        suspectedMissed: 0,
        roundups: 0,
        skipped: {},
      },
      oldestPendingChangeAt: null,
    },
    legacy: { epoch: 0, overrides: 0, blocked: 0, unpublished: 0 },
  });

test("archive is exclusive and strips private source names and article content", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "evidence-"));
  try {
    const snap = make("2025-01-01", "2025-01-01T16:05:00Z");
    const file = path.join(dir, "day.json");
    await archiveEvidence(file, snap);
    await assert.rejects(archiveEvidence(file, snap));
    const text = await readFile(file, "utf8");
    assert.ok(!text.includes("private.example"));
    assert.ok(!text.includes("secret title"));
    assert.equal(JSON.parse(text).captureKind, "observed");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
test("seven distinct next-day observations pass; gaps, backfill and simulation cannot fabricate a pass", () => {
  const snaps = Array.from({ length: 7 }, (_, i) =>
    make(`2025-01-0${i + 1}`, `2025-01-0${i + 1}T16:05:00Z`),
  );
  assert.equal(verifyEvidence(snaps, "2025-01-01").status, "pass");
  assert.equal(
    verifyEvidence([...snaps.slice(0, 6), snaps[0]!], "2025-01-01").status,
    "blocked",
  );
  assert.equal(
    verifyEvidence(
      snaps.map((s) => ({
        ...s,
        capturedAt: "2025-02-01T00:00:00Z",
        captureKind: "observed",
      })),
      "2025-01-01",
    ).status,
    "blocked",
  );
  assert.equal(
    verifyEvidence(
      snaps.map((s) => ({ ...s, environment: "simulation" })),
      "2025-01-01",
    ).status,
    "blocked",
  );
  const broken = structuredClone(snaps);
  broken[3]!.sources[0]!.knowledge = "unknown";
  assert.equal(verifyEvidence(broken, "2025-01-01").status, "blocked");
});

test("budget review flags and config drift stay distinct from missing task evidence", () => {
  const snaps = Array.from({ length: 7 }, (_, i) =>
    make(`2025-01-0${i + 1}`, `2025-01-0${i + 1}T16:05:00Z`),
  );
  const unpriced = structuredClone(snaps);
  unpriced[0]!.costs.month.push({
    sourceId: null,
    service: "test",
    model: "test",
    currency: null,
    basis: "unpriced",
    attempts: 1,
    amount: null,
    estimateBasis: null,
  });
  assert.ok(
    verifyEvidence(unpriced, "2025-01-01").days[0]!.reviewFlags.includes(
      "unpriced-model-costs-budget-unverified",
    ),
  );
  const missing = structuredClone(snaps);
  missing[0]!.sources[0]!.obligations[0]!.attempts = [];
  assert.equal(verifyEvidence(missing, "2025-01-01").status, "blocked");
  const drift = structuredClone(snaps);
  drift[0]!.sources[0]!.drift = {
    enabled: false,
    kind: false,
    tier: false,
    participation: false,
    interval: true,
    timezone: false,
    selectors: false,
    config: false,
  };
  assert.equal(verifyEvidence(drift, "2025-01-01").status, "needs-review");
  assert.throws(() => make("2025-01-01", "2025-01-01T01:00:00Z"));
});

test("seven observations stay complete with documented gaps; omitted configured IDs stay unknown", () => {
  const snaps = Array.from({ length: 7 }, (_, i) =>
    make(`2025-01-0${i + 1}`, `2025-01-0${i + 1}T16:05:00Z`),
  );
  const paused = structuredClone(snaps);
  const p = paused[0]!.sources[0]!;
  p.state = "paused";
  p.expected = 0;
  p.completed = 0;
  p.completedBy08 = 0;
  p.obligations = [];
  p.finalCompletedAt = null;
  assert.equal(
    verifyEvidence(paused, "2025-01-01").observations.status,
    "complete",
  );
  assert.equal(verifyEvidence(paused, "2025-01-01").health, "healthy");
  const omitted = structuredClone(snaps);
  omitted[0]!.sources.pop();
  assert.equal(verifyEvidence(omitted, "2025-01-01").health, "unknown");
  const mismatch = structuredClone(snaps);
  mismatch[0]!.sources[0]!.expected = 2;
  assert.equal(verifyEvidence(mismatch, "2025-01-01").status, "blocked");
});

test("disabled required worker switches and all-paused days require review without losing observations", () => {
  const snaps = Array.from({ length: 7 }, (_, i) =>
    make(`2025-01-0${i + 1}`, `2025-01-0${i + 1}T16:05:00Z`),
  );
  for (const key of [
    "collectionEnabled",
    "modelCallsEnabled",
    "publishAllEnabled",
    "fixedSourceIntervals",
  ] as const) {
    const disabled = structuredClone(snaps);
    disabled[0]!.switches.worker![key] = false;
    const result = verifyEvidence(disabled, "2025-01-01");
    assert.equal(result.status, "needs-review", key);
    assert.equal(result.observations.status, "complete");
  }
  const paused = structuredClone(snaps);
  for (const row of paused[0]!.sources) {
    row.state = "paused";
    row.expected = 0;
    row.completed = 0;
    row.completedBy08 = 0;
    row.obligations = [];
    row.finalCompletedAt = null;
  }
  const result = verifyEvidence(paused, "2025-01-01");
  assert.equal(result.status, "needs-review");
  assert.equal(result.observations.status, "complete");
  assert.equal(result.days[0]!.health, "paused");
});
test("detail failures agree with null API final completion; a claimed final completion remains unknown", () => {
  const snaps = Array.from({ length: 7 }, (_, i) =>
    make(`2025-01-0${i + 1}`, `2025-01-0${i + 1}T16:05:00Z`),
  );
  const r = snaps[0]!.sources[0]!;
  r.state = "detail_failed";
  r.detailGaps = 1;
  r.finalCompletedAt = null;
  r.obligations[0]!.detailGap = true;
  r.obligations[0]!.attempts[0]!.detailFailures = 1;
  let result = verifyEvidence(snaps, "2025-01-01");
  assert.equal(result.status, "needs-review");
  assert.equal(result.days[0]!.health, "gaps");
  assert.ok(
    !result.days[0]!.reasons.some((r) =>
      r.includes("final-completion-mismatch"),
    ),
  );
  r.finalCompletedAt = r.obligations[0]!.completedAt;
  result = verifyEvidence(snaps, "2025-01-01");
  assert.equal(result.status, "blocked");
  assert.ok(
    result.days[0]!.reasons.some((r) =>
      r.includes("final-completion-mismatch"),
    ),
  );
});

test("timeout coverage remains a gap when the attempt status is no longer the generic failed keyword", () => {
  const snapshots = Array.from({ length: 7 }, (_, i) =>
    make(`2025-01-0${i + 1}`, `2025-01-0${i + 1}T16:05:00Z`),
  );
  const row = snapshots[0]!.sources[0]!;
  row.state = "timeout";
  row.failedAttempts = 1;
  row.obligations[0]!.attempts.push({
    ...row.obligations[0]!.attempts[0]!,
    id: 2,
    status: "timeout",
    failureCategory: "request_timeout",
  });
  const result = verifyEvidence(snapshots, "2025-01-01");
  assert.equal(result.observations.status, "complete");
  assert.equal(result.days[0]!.health, "gaps");
  assert.ok(result.days[0]!.reasons.some((reason) => reason.endsWith(":recorded-gap")));
});
