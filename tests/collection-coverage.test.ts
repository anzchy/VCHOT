import "./setup.ts";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import Fastify from "fastify";
import { closeDb, sql } from "@aihot/backend/db";
import {
  startHeartbeat,
  readHeartbeat,
} from "@aihot/backend/operations/heartbeat";
import { collectionCoverage } from "@aihot/backend/admin/collection-coverage";
import { registerAdmin } from "../apps/api/src/routes/admin.ts";
import { config } from "@aihot/backend/config";
after(closeDb);
const day = "2026-10-10";
const now = new Date("2026-10-12T01:00:00+08:00");
async function source(id: string) {
  await sql`INSERT INTO sources(id,name,kind,next_fetch_at) VALUES (${id},${id},'rss','2026-10-10T05:00:00+08:00')`;
  await sql`INSERT INTO collection_plan_events(source_id,observed_at,enabled,next_fetch_at,plan,reason) VALUES (${id},'2026-10-09T00:00:00+08:00',true,'2026-10-10T05:00:00+08:00','{}','observed')`;
}
test("unknown history is not zero; all configured pages remain separate; future days rejected", async () => {
  const result = await collectionCoverage(day, now);
  assert.equal(result.rows.filter((r) => r.configured).length, 17);
  assert.equal(
    result.rows.filter((r) => /^web-pedaily-t76-p[1-8]$/.test(r.sourceId))
      .length,
    8,
  );
  assert.ok(
    result.rows.every((r) => r.knowledge === "unknown" && r.dueCount === null),
  );
  await assert.rejects(() => collectionCoverage("2026-10-13", now), {
    statusCode: 400,
  });
  await assert.rejects(() => collectionCoverage("2026-02-30", now), {
    statusCode: 400,
  });
});
test("observed due before scheduler outage is an obligation, reservations are not", async () => {
  await source("coverage-outage");
  await sql`INSERT INTO collection_plan_events(source_id,observed_at,enabled,next_fetch_at,plan,reason) VALUES ('coverage-outage','2026-10-10T06:00:00+08:00',true,'2026-10-10T06:10:00+08:00','{}','reservation')`;
  const row = (await collectionCoverage(day, now)).rows.find(
    (r) => r.sourceId === "coverage-outage",
  )!;
  assert.equal(row.dueCount, 1);
  assert.equal(row.state, "overdue");
  assert.equal(row.completedBy08, 0);
});
test("failed scheduled attempt then empty success after midnight retains original day and cutoff", async () => {
  await source("coverage-retry");
  const [t] =
    await sql`INSERT INTO collection_tasks(source_id,source_snapshot,due_at,due_known,beijing_day,completed_at) VALUES ('coverage-retry','{}','2026-10-10T05:00:00+08:00',true,${day},'2026-10-11T01:00:00+08:00') RETURNING id`;
  await sql`UPDATE collection_tasks SET observed_at='2026-10-09T00:00:00+08:00' WHERE id=${t!.id}`;
  await sql`INSERT INTO fetch_runs(source_id,collection_task_id,origin,status,started_at,finished_at,detail) VALUES
    ('coverage-retry',${t!.id},'scheduled','failed','2026-10-10T05:00:00+08:00','2026-10-10T05:01:00+08:00','{}'),
    ('coverage-retry',NULL,'manual','ok','2026-10-10T06:00:00+08:00','2026-10-10T06:01:00+08:00','{}'),
    ('coverage-retry',${t!.id},'scheduled','ok','2026-10-11T00:59:00+08:00','2026-10-11T01:00:00+08:00','{}')`;
  await sql`UPDATE fetch_runs SET error='ETIMEDOUT private-token' WHERE source_id='coverage-retry' AND status='failed'`;
  const row = (await collectionCoverage(day, now)).rows.find(
    (r) => r.sourceId === "coverage-retry",
  )!;
  assert.equal(row.dueCount, 1);
  assert.equal(row.completedBy08, 0);
  assert.equal(row.completedCount, 1);
  assert.equal(row.state, "late");
  assert.equal(row.obligations[0]!.attempts.length, 2);
  assert.equal(row.obligations[0]!.attempts[0]!.failureCategory, "request_timeout");
  assert.equal(row.obligations[0]!.emptySuccess, true);
});
test("detail debt cannot be discharged by unrelated success; cutoff boundary inclusive and today provisional", async () => {
  await source("coverage-detail");
  const [t] =
    await sql`INSERT INTO collection_tasks(source_id,source_snapshot,due_at,due_known,beijing_day) VALUES ('coverage-detail','{}','2026-10-10T05:00:00+08:00',true,${day}) RETURNING id`;
  await sql`UPDATE collection_tasks SET observed_at='2026-10-09T00:00:00+08:00' WHERE id=${t!.id}`;
  await sql`INSERT INTO fetch_runs(source_id,collection_task_id,origin,status,started_at,finished_at,detail) VALUES ('coverage-detail',${t!.id},'scheduled','ok','2026-10-10T05:00:00+08:00','2026-10-10T05:01:00+08:00','{"detailPending":2,"detailFailures":0}')`;
  let row = (await collectionCoverage(day, now)).rows.find(
    (r) => r.sourceId === "coverage-detail",
  )!;
  assert.equal(row.state, "detail_pending");
  assert.equal(row.completedCount, 0);
  await sql`UPDATE collection_tasks SET completed_at='2026-10-10T08:00:00+08:00' WHERE id=${t!.id}`;
  row = (await collectionCoverage(day, now)).rows.find(
    (r) => r.sourceId === "coverage-detail",
  )!;
  assert.equal(row.completedBy08, 1);
  assert.equal(
    (await collectionCoverage(day, new Date("2026-10-10T07:59:59+08:00")))
      .cutoffReached,
    false,
  );
});
test("pause before due cancels future inferred plan, resume introduces its own plan", async () => {
  await source("coverage-pause");
  await sql`INSERT INTO collection_plan_events(source_id,observed_at,enabled,next_fetch_at,plan,reason) VALUES
  ('coverage-pause','2026-10-10T04:00:00+08:00',false,'2026-10-10T05:00:00+08:00','{}','admin'),
  ('coverage-pause','2026-10-10T06:00:00+08:00',true,'2026-10-10T07:00:00+08:00','{}','admin')`;
  const row = (await collectionCoverage(day, now)).rows.find(
    (r) => r.sourceId === "coverage-pause",
  )!;
  assert.equal(row.dueCount, 1);
  assert.equal(row.cancelledCount, 1);
});
test("endpoint requires admin and forbids caching even on invalid day", async () => {
  const app = Fastify();
  registerAdmin(app);
  const saved = config.devAdmin;
  config.devAdmin = null;
  try {
    const response = await app.inject("/api/admin/runs/collection?day=" + day);
    assert.equal(response.statusCode, 401);
    assert.match(response.headers["cache-control"] as string, /no-store/);
  } finally {
    config.devAdmin = saved;
    await app.close();
  }
});
test("worker flags require fresh worker telemetry; return only the four allowed booleans", async () => {
  const checked = new Date();
  const flags = {
    collectionEnabled: false,
    modelCallsEnabled: false,
    publishAllEnabled: true,
    fixedSourceIntervals: true,
  };
  await sql`INSERT INTO settings(key,value,updated_at) VALUES ('heartbeat.worker',${sql.json({ release: "test-worker", switches: { ...flags, secret: "never-return" } })},${checked}) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at`;
  let result = await collectionCoverage(day, checked);
  assert.deepEqual(result.switches.worker, flags);
  assert.equal(result.switches.workerStatus, "fresh");
  assert.ok(!JSON.stringify(result).includes("never-return"));
  result = await collectionCoverage(day, new Date(checked.getTime() + 180_001));
  assert.equal(result.switches.workerStatus, "stale");
  assert.equal(result.switches.worker, null);
  await sql`UPDATE settings SET value='{"release":"old-worker"}',updated_at=${checked} WHERE key='heartbeat.worker'`;
  result = await collectionCoverage(day, checked);
  assert.equal(result.switches.workerStatus, "unknown");
  assert.equal(result.switches.worker, null);
});
test("current config drift is field-level, order independent and does not leak configuration or raw errors", async () => {
  await sql`INSERT INTO sources(id,name,kind,tier,participation_mode,interval_minutes,enabled,config) VALUES ('web-pedaily-t76-p8','changed','rss','T1','editorial',60,false,'{"token":"secret-credential","itemSelector":"changed","publishedAtUtcOffset":"+00:00"}')`;
  const result = await collectionCoverage(day, now),
    row = result.rows.find((r) => r.sourceId === "web-pedaily-t76-p8")!;
  assert.equal(row.drift?.kind, true);
  assert.equal(row.drift?.enabled, true);
  assert.equal(row.drift?.interval, true);
  assert.equal(row.drift?.timezone, true);
  assert.equal(row.drift?.selectors, true);
  assert.equal(row.drift?.config, true);
  assert.ok(!JSON.stringify(result).includes("secret-credential"));
});
test("an earlier detail debt remains visible on a later day and cannot be hidden by not-due status", async () => {
  // Reopen the previous fixture: this is durable debt, not a new occurrence on the 11th.
  await sql`UPDATE collection_tasks SET completed_at=NULL WHERE source_id='coverage-detail'`;
  const row = (await collectionCoverage("2026-10-11", now)).rows.find(
    (r) => r.sourceId === "coverage-detail",
  )!;
  assert.equal(row.dueCount, 0);
  assert.equal(row.outstandingPrior.length, 1);
  assert.equal(row.state, "detail_pending");
});
test("a post-cutoff scheduled occurrence is not late solely because it completes after 08", async () => {
  await source("coverage-afternoon");
  await sql`UPDATE collection_plan_events SET next_fetch_at='2026-10-10T15:00:00+08:00' WHERE source_id='coverage-afternoon'`;
  await sql`INSERT INTO collection_tasks(source_id,source_snapshot,due_at,due_known,beijing_day,observed_at,completed_at) VALUES ('coverage-afternoon','{}','2026-10-10T15:00:00+08:00',true,${day},'2026-10-09T00:00:00+08:00','2026-10-10T15:01:00+08:00')`;
  const row = (await collectionCoverage(day, now)).rows.find(
    (r) => r.sourceId === "coverage-afternoon",
  )!;
  assert.equal(row.state, "success");
  assert.equal(row.completedBy08, 0);
});
test("admin can archive a valid day, while duplicate/missing/invalid/future day values are rejected without caching", async () => {
  const app = Fastify();
  registerAdmin(app);
  const saved = config.devAdmin;
  config.devAdmin = { displayName: "Coverage test" };
  try {
    for (const query of [
      "",
      "?day=bad",
      "?day=2026-02-30",
      "?day=2099-01-01",
      "?day=" + day + "&day=" + day,
    ]) {
      const response = await app.inject("/api/admin/runs/collection" + query);
      assert.equal(response.statusCode, 400);
      assert.match(response.headers["cache-control"] as string, /no-store/);
    }
    const response = await app.inject("/api/admin/runs/collection?day=" + day);
    assert.equal(response.statusCode, 200);
    assert.match(response.headers["cache-control"] as string, /no-store/);
    assert.equal(response.json().day, day);
    assert.ok(response.json().checkedAt);
  } finally {
    config.devAdmin = saved;
    await app.close();
  }
});
test("detail failures remain an explicit coverage gap even when pending is zero; microseconds after 08 miss the cutoff", async () => {
  await source("coverage-detail-failed");
  const [task] =
    await sql`INSERT INTO collection_tasks(source_id,source_snapshot,due_at,due_known,beijing_day,observed_at,completed_at) VALUES ('coverage-detail-failed','{}','2026-10-10T05:00:00+08:00',true,${day},'2026-10-09T00:00:00+08:00','2026-10-10T08:00:00.000001+08:00') RETURNING id`;
  await sql`INSERT INTO fetch_runs(source_id,collection_task_id,origin,status,started_at,finished_at,detail) VALUES ('coverage-detail-failed',${task!.id},'scheduled','ok','2026-10-10T05:00:00+08:00','2026-10-10T08:00:00.000001+08:00','{"detailPending":0,"detailFailures":1}')`;
  const row = (await collectionCoverage(day, now)).rows.find(
    (r) => r.sourceId === "coverage-detail-failed",
  )!;
  assert.equal(row.state, "detail_failed");
  assert.equal(row.completedBy08, 0);
  assert.equal(row.obligations[0]!.emptySuccess, false);
  assert.equal(row.finalCompletedAt, null);
});
test("resume with the same due instant preserves both canceled and replacement occurrence", async () => {
  await source("coverage-same-due");
  await sql`INSERT INTO collection_plan_events(source_id,observed_at,enabled,next_fetch_at,plan,reason) VALUES
  ('coverage-same-due','2026-10-10T03:00:00+08:00',false,'2026-10-10T05:00:00+08:00','{}','admin'),
  ('coverage-same-due','2026-10-10T04:00:00+08:00',true,'2026-10-10T05:00:00+08:00','{}','admin')`;
  const row = (await collectionCoverage(day, now)).rows.find(
    (r) => r.sourceId === "coverage-same-due",
  )!;
  assert.equal(row.dueCount, 1);
  assert.equal(row.cancelledCount, 1);
});
test("the worker heartbeat emits the four opt-in flags and other process roles do not", async () => {
  await sql`DELETE FROM settings WHERE key IN ('heartbeat.worker','heartbeat.api')`;
  const workerTimer = startHeartbeat("worker"),
    apiTimer = startHeartbeat("api");
  try {
    for (let index = 0; index < 50; index++) {
      const worker = await readHeartbeat("worker"),
        api = await readHeartbeat("api");
      if (worker && api) {
        assert.deepEqual(Object.keys(worker.value.switches!).sort(), [
          "collectionEnabled",
          "fixedSourceIntervals",
          "modelCallsEnabled",
          "publishAllEnabled",
        ]);
        assert.equal(api.value.switches, undefined);
        return;
      }
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    assert.fail("heartbeat did not persist");
  } finally {
    clearInterval(workerTimer);
    clearInterval(apiTimer);
  }
});

test("explicit request timeouts are distinct from ordinary failures and overdue schedules without leaking errors", async () => {
  const cases = [
    { suffix: "code", error: "connect ETIMEDOUT private-token", category: "request_timeout" },
    { suffix: "name", error: "TimeoutError: request aborted private-token", category: "request_timeout" },
    { suffix: "timed", error: "request timed out private-token", category: "request_timeout" },
    { suffix: "timeout", error: "request timeout private-token", category: "request_timeout" },
    { suffix: "chinese", error: "请求超时 private-token", category: "request_timeout" },
    { suffix: "generic", error: "fetch failed private-token", category: "collection_failed" },
    { suffix: "abort", error: "operation aborted private-token", category: "collection_failed" },
    { suffix: "url", error: "HTTP 503 at https://timeout.example/private-token", category: "collection_failed" },
    { suffix: "negative", error: "no timeout; response parsing failed private-token", category: "collection_failed" },
    { suffix: "setting", error: "invalid timeout setting private-token", category: "collection_failed" },
    { suffix: "response", error: 'fixture HTTP 503: {"message":"timeout private-token"}', category: "collection_failed" },
    { suffix: "unknown", error: null, category: "collection_failed" },
    { suffix: "long-generic", error: "fetch failed private-token", category: "collection_failed", finished: "2026-10-10T07:00:00+08:00" },
    { suffix: "successful", error: "TimeoutError: stale private-token", status: "ok", category: null, state: "overdue" },
    { suffix: "skipped", error: "timeout stale private-token", status: "skipped", category: "skipped", state: "overdue" },
  ];
  for (const item of cases) {
    const id = `coverage-diagnostic-${item.suffix}`;
    await source(id);
    const [task] = await sql`INSERT INTO collection_tasks(source_id,source_snapshot,due_at,due_known,beijing_day,observed_at)
      VALUES (${id},'{}','2026-10-10T05:00:00+08:00',true,${day},'2026-10-09T00:00:00+08:00') RETURNING id`;
    await sql`INSERT INTO fetch_runs(source_id,collection_task_id,origin,status,started_at,finished_at,error)
      VALUES (${id},${task!.id},'scheduled',${item.status ?? 'failed'},'2026-10-10T05:00:00+08:00',${item.finished ?? '2026-10-10T05:00:01+08:00'},${item.error})`;
  }
  const coverage = await collectionCoverage(day, now);
  for (const item of cases) {
    const row = coverage.rows.find((r) => r.sourceId === `coverage-diagnostic-${item.suffix}`)!;
    assert.equal(row.obligations[0]!.attempts[0]!.failureCategory, item.category, item.suffix);
    assert.equal(row.state, item.state ?? (item.category === "request_timeout" ? "timeout" : "failed"), item.suffix);
    assert.equal(row.completedCount, 0);
  }
  const overdue = coverage.rows.find((r) => r.sourceId === "coverage-outage")!;
  assert.equal(overdue.state, "overdue");
  assert.equal(overdue.obligations[0]!.attempts.length, 0);
  assert.doesNotMatch(JSON.stringify(coverage), /private-token|timeout\.example|processing_error/);
});
