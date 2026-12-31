import { gate } from "../../../tests/setup.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { after, test } from "node:test";
import { pollFor } from "../../../tests/poll.ts";
import { correctPublicationDate, overrideFields, previewPublicationDateCorrection, setSeoIndexed, setVisibility } from "@aihot/backend/admin/content";
import { updateSource } from "@aihot/backend/admin/sources";
import { closeDb, sql } from "@aihot/backend/db";
import { config } from "@aihot/backend/config";
import type { AdminFundingHealth } from "@aihot/contracts/admin";
import { defineServerModule, fundingRounds, installModules } from "@aihot/backend/modules";
import { upsertMaterial } from "@aihot/backend/content/materials";
import { getBoss, QUEUES, stopBoss, workModuleQueues } from "@aihot/backend/jobs/queue";
import { registerPublicationJobs, republishKey } from "@aihot/backend/jobs/publication";
import { requestRegroup } from "@aihot/backend/events/corrections";
import { collectFindings } from "@aihot/backend/operations/alerts";
import { publishArticle, publishArticleTx, republishTx } from "@aihot/backend/publication/publish";
import { buildApp } from "../../../apps/api/src/app.ts";
import funding from "../server.ts";
import { rebuildFundingRounds } from "../backend/rounds.ts";
import type { FundingWindow } from "../contract.ts";

const QUEUE = "funding.rebuild";
const PREVIEWER = "funding-lifecycle-previewer=yes";
const changed: string[] = [];
let onRebuilt: () => Promise<void> = async () => {};
let heardNext = 0;
const published: Parameters<NonNullable<NonNullable<typeof funding.on>["articlePublished"]>>[0][] = [];
installModules([funding, defineServerModule({
  name: "previewers",
  on: {
    articleChanged: async (change) => { changed.push(change.id); },
    articlePublished: async (change) => { published.push(change); },
    fundingRebuilt: () => onRebuilt(),
  },
  editorial: { reviewAnalysis: async () => null },
  preview: async (cookie) => cookie === PREVIEWER ? { name: "Previewer", actor: "test:previewer" } : null,
}), defineServerModule({ name: "next-listener", on: { fundingRebuilt: async () => { heardNext++; } } })]);
const app = await buildApp();

after(async () => {
  await app.close();
  await stopBoss();
  await closeDb();
});

async function readDaily(): Promise<FundingWindow> {
  const response = await app.inject({ method: "GET", url: "/api/funding/daily", headers: { cookie: PREVIEWER } });
  assert.equal(response.statusCode, 200);
  return response.json<FundingWindow>();
}

async function prepareArticle(key: string, date = "2025-07-01", category = "funding", sourceId = "test-funding-lifecycle", publicationTime?: string, title = `虚构样本${key}完成天使轮融资`) {
  const at = new Date(`${date}T01:00:00Z`);
  await sql`INSERT INTO sources (id, name, kind, tier, participation_mode, next_fetch_at)
            VALUES (${sourceId}, '虚构融资信源', 'rss', 'T2', 'editorial', '2100-01-01') ON CONFLICT (id) DO NOTHING`;
  const url = `https://example.test/funding-lifecycle/${key}`;
  const { articleId } = await upsertMaterial({
    sourceId, url, title, publicationTime,
    bodyText: "虚构正文", bodyStatus: "ok", via: "fetch", publishedAt: at, discoveredAt: at,
  });
  await sql`INSERT INTO analyses (article_id, input_revision, origin, relevance, category, title_zh, summary_zh, score, selected)
            VALUES (${articleId}, 1, 'rule', 'pass', ${category}, ${title}, '虚构摘要', 60, false)`;

  return { articleId, title, sourceId, url, at };
}

async function fixture(...options: Parameters<typeof prepareArticle>) {
  const article = await prepareArticle(...options);
  await publishArticle(article.articleId);
  return article;
}

const runRebuild = () => funding.queues!.find((queue) => queue.name === QUEUE)!.run([]);

async function runNextRebuild(message: string) {
  const boss = await getBoss();
  const [job] = await boss.fetch(QUEUE);
  assert.ok(job, message);
  await runRebuild();
  await boss.complete(QUEUE, job.id);
}

let adminCookie: string | undefined;
async function readRuns(): Promise<{ fundingHealth: AdminFundingHealth; timeline: Array<{ job: string; status: string; error: string | null }> }> {
  await getBoss(); // The runs overview already reads pg-boss tables.
  if (!adminCookie) {
    const password = "funding-metrics-test-only";
    config.adminPassword = password;
    const login = await app.inject({
      method: "POST", url: "/api/auth/password",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: new URLSearchParams({ password, return: "/admin/runs" }).toString(),
    });
    assert.equal(login.statusCode, 303, login.body);
    adminCookie = String(login.headers["set-cookie"]).split(";", 1)[0]!;
  }
  const response = await app.inject({ url: "/api/admin/runs", headers: { cookie: adminCookie } });
  assert.equal(response.statusCode, 200, response.body);
  assert.equal(response.headers["cache-control"], "no-store");
  return response.json();
}
const readFundingHealth = async () => (await readRuns()).fundingHealth;

test("funding health starts empty and requires an admin rather than preview access", async () => {
  for (const cookie of ["", PREVIEWER]) {
    const response = await app.inject({ url: "/api/admin/runs", headers: { cookie } });
    assert.equal(response.statusCode, 401);
    assert.doesNotMatch(response.body, /fundingHealth/);
  }
  assert.deepEqual(await readFundingHealth(), { lastSuccess: null, oldestPendingChangeAt: null });
});

test("the first publication schedules a rebuild that appears in the funding preview", async (t) => {
  const { articleId, title } = await fixture("first");
  assert.equal((await readDaily()).count, 0, "publication returns before the derived table is rebuilt");
  const boss = await getBoss();
  assert.ok(await boss.getQueue(QUEUE), "first publication makes funding rebuild work available");
  await workModuleQueues(boss);
  t.after(() => boss.offWork(QUEUE, { wait: true }));

  const daily = await pollFor(async () => {
    const page = await readDaily();
    return page.count > 0 ? page : null;
  }, "the first worker result to appear", 12_000);
  assert.equal(daily.day, "2025-07-01");
  assert.deepEqual(daily.rows.map((row) => [row.id, row.title]), [[articleId, title]]);
});

for (const visibility of ["withdrawn", "summary-only"] as const) {
  test(`${visibility} hides the article immediately and schedules rebuilding`, async () => {
    const { articleId } = await fixture(visibility, "2025-08-01");
    await runNextRebuild("initial publication queues a rebuild");
    assert.ok((await readDaily()).rows.some((row) => row.id === articleId));
    await setVisibility(articleId, { visibility, reason: "人工调整可见性", version: 0 }, "test");
    assert.ok(!(await readDaily()).rows.some((row) => row.id === articleId));
    await runNextRebuild(`${visibility} queues a rebuild`);
    assert.ok(!(await readDaily()).rows.some((row) => row.id === articleId));
  });
}

test("a category correction schedules a rebuild into and out of the funding table", async () => {
  const { articleId } = await fixture("category", "2025-08-01", "policy");
  assert.equal((await (await getBoss()).fetch(QUEUE)).length, 0, "an unrelated first publication does not queue a rebuild");
  await overrideFields(articleId, { fields: { category: "funding" }, version: 0, reason: "更正分类" }, "test");
  await runNextRebuild("recategorising into funding queues a rebuild");
  assert.ok((await readDaily()).rows.some((row) => row.id === articleId));
  await overrideFields(articleId, { fields: { category: "policy" }, version: 1, reason: "撤销分类更正" }, "test");
  await runNextRebuild("recategorising out of funding queues a rebuild");
  assert.ok(!(await readDaily()).rows.some((row) => row.id === articleId));
});

test("a manual correction reappears in the funding preview after rebuilding", async () => {
  const { articleId } = await fixture("manual", "2025-08-01");
  await runNextRebuild("initial publication queues a rebuild");
  const summary = "投资金额已核实";
  const previous = await generations();
  const changedBefore = changed.length;
  const publishedBefore = published.length;
  await overrideFields(articleId, { fields: { summary }, version: 0, reason: "更正摘要" }, "test");
  assert.ok(!(await readDaily()).rows.some((row) => row.id === articleId));
  await runNextRebuild("correcting the summary queues a rebuild");
  assert.equal((await generations()).requested, previous.requested + 1);
  assert.deepEqual(changed.slice(changedBefore), [articleId], "the existing subscriber still receives its original event");
  const [projection] = published.slice(publishedBefore);
  assert.equal(published.length, publishedBefore + 1);
  assert.equal(projection?.before?.category, "funding");
  assert.equal(projection?.after.category, "funding");
  assert.equal(projection?.before?.listed, true);
  assert.equal(projection?.after.listed, true);
  assert.equal(projection?.after.revision, projection!.before!.revision + 1);
  assert.equal((await readDaily()).rows.find((row) => row.id === articleId)?.summary, summary);
});

test("a corrected publication date is used on the next funding rebuild", async () => {
  const { articleId } = await fixture("date", "2025-08-01");
  await runNextRebuild("initial publication queues a rebuild");
  const publishedAt = "2025-08-02T01:00:00.000Z";
  const preview = (await previewPublicationDateCorrection(articleId, publishedAt))!;
  await correctPublicationDate(articleId, {
    publishedAt, version: preview.version, hash: preview.hash, requestId: `date-${articleId}`, reason: "核对原文日期",
  }, "test");
  await runNextRebuild("date correction queues a rebuild");
  const daily = await readDaily();
  assert.equal(daily.day, "2025-08-02");
  assert.equal(daily.rows.find((row) => row.id === articleId)?.publishedAt, publishedAt);
});

async function generations() {
  const [state] = await sql<{ requested: number; applied: number }[]>`SELECT requested, applied FROM funding_rebuild_state`;
  assert.ok(state);
  return state;
}

test("a material revision queues a rebuild after invalidating the prior publication", async () => {
  const { articleId, sourceId, url, title, at } = await fixture("material", "2025-08-03");
  await runNextRebuild("initial publication queues a rebuild");
  assert.ok((await readDaily()).rows.some((row) => row.id === articleId));
  const revision = await upsertMaterial({
    sourceId, url, title, bodyText: "补充新的实质材料", bodyStatus: "ok", via: "fetch", publishedAt: at,
  });
  assert.equal(revision.revised, true);
  assert.ok(!(await readDaily()).rows.some((row) => row.id === articleId));
  await runNextRebuild("material revision queues a rebuild");
});

test("more precise source time wakes the rebuild without changing the reported instant", async () => {
  const date = "2025-08-03";
  const { articleId, sourceId, url, title, at } = await fixture("precision", date, "funding", undefined, date);
  await runNextRebuild("initial publication queues a rebuild");
  const before = await generations();
  await upsertMaterial({
    sourceId, url, title, bodyText: "虚构正文", via: "fetch", publishedAt: at, publicationTime: at.toISOString(),
  });
  await runNextRebuild("a precision-only correction queues a rebuild");
  assert.equal((await generations()).applied, before.applied + 1);
  assert.equal((await readDaily()).rows.find((row) => row.id === articleId)?.publishedAt, at.toISOString());
});

test("reattributing an article schedules the funding table refresh with its original publisher", async () => {
  const { articleId, sourceId, url, title, at } = await fixture("publisher", "2025-08-04");
  await runNextRebuild("initial publication queues a rebuild");
  assert.equal((await readDaily()).rows.find((row) => row.id === articleId)?.source.name, "虚构融资信源");
  const publisher = "test-funding-original-publisher";
  await sql`INSERT INTO sources (id, name, kind, tier, participation_mode, config, next_fetch_at)
    VALUES (${publisher}, '虚构原发机构', 'rss', 'T1', 'editorial', ${sql.json({ publisherUrlPrefixes: [url] })}, '2100-01-01')`;
  await upsertMaterial({ sourceId, url, title, bodyText: "虚构正文", publishedAt: at, via: "fetch" });
  await runNextRebuild("verified change of publisher queues a rebuild");
  assert.equal((await readDaily()).rows.find((row) => row.id === articleId)?.source.name, "虚构原发机构");
});

test("isolating and restoring a funding source each requests one rebuild after the batch", async (t) => {
  const boss = await getBoss();
  await registerPublicationJobs(boss);
  t.after(() => boss.offWork(QUEUES.republishSource, { wait: true }));
  const sourceId = "test-funding-batch";
  const first = await fixture("source-first", "2025-08-05", "funding", sourceId);
  const second = await fixture("source-second", "2025-08-05", "funding", sourceId);
  const ids = [first.articleId, second.articleId].sort();
  await runNextRebuild("the two initial publications share a waiting job");
  assert.deepEqual((await readDaily()).rows.map((row) => row.id).sort(), ids);

  for (const mode of ["isolated", "editorial"] as const) {
    const before = await generations();
    const [source] = await sql<{ updated_at: Date }[]>`SELECT updated_at FROM sources WHERE id = ${sourceId}`;
    await updateSource(sourceId, {
      patch: { participation_mode: mode }, version: source!.updated_at.toISOString(), reason: "测试信源生命周期",
    }, "test");
    await pollFor(async () => {
      const [progress] = await sql<{ status: string }[]>`SELECT value->>'status' AS status FROM settings WHERE key = ${republishKey(sourceId)}`;
      return progress?.status === "done";
    }, "the publication worker to complete the source batch", 12_000);
    if (mode === "isolated") assert.ok(!(await readDaily()).rows.some((row) => ids.includes(row.id)));
    await runNextRebuild(`${mode} source completed and queued a rebuild`);
    assert.equal((await generations()).requested, before.requested + 1, "one request for a batch of two");
    assert.deepEqual((await readDaily()).rows.map((row) => row.id).filter((id) => ids.includes(id)).sort(),
      mode === "isolated" ? [] : ids);
  }
});

async function holdAdvisoryLock(key: string) {
  const locked = gate();
  const release = gate();
  const transaction = sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtext(${key}))`;
    locked.open();
    await release.promise;
  });
  await Promise.race([transaction, locked.promise]);
  return async () => {
    release.open();
    await transaction;
  };
}

async function lockWaiters(key: string) {
  const [row] = await sql<{ count: number }[]>`SELECT count(*)::int AS count FROM pg_locks
    WHERE locktype = 'advisory' AND objsubid = 1 AND NOT granted
      AND objid::bigint = (hashtext(${key})::bigint & 4294967295)
      AND classid::bigint = CASE WHEN hashtext(${key}) < 0 THEN 4294967295 ELSE 0 END
      AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`;
  return row!.count;
}

test("a rebuild catches a committed change after its snapshot even if the waiting job disappears", async (t) => {
  const previous = await fixture("snapshot-before", "2025-08-06");
  await runNextRebuild("publish the initial view");
  const oldDaily = await readDaily();
  assert.deepEqual(oldDaily.rows.map(({ id }) => id), [previous.articleId]);
  const first = await fixture("snapshot-active", "2025-08-06");
  const boss = await getBoss();
  const [active] = await boss.fetch(QUEUE);
  assert.ok(active);
  await sql.unsafe(`CREATE FUNCTION pause_funding_insert() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN PERFORM pg_advisory_xact_lock(hashtext('funding20.pause-insert')); RETURN NEW; END $$`);
  await sql.unsafe(`CREATE TRIGGER pause_funding_insert BEFORE INSERT ON funding_rounds
    FOR EACH STATEMENT EXECUTE FUNCTION pause_funding_insert()`);
  t.after(async () => {
    await sql`DROP TRIGGER pause_funding_insert ON funding_rounds`;
    await sql`DROP FUNCTION pause_funding_insert()`;
  });
  const unlock = await holdAdvisoryLock("funding20.pause-insert");
  const running = runRebuild();
  // Attach a handler while waiting for the database gate. The original promise is checked below.
  void running.catch(() => {});
  let second: Awaited<ReturnType<typeof fixture>>;
  try {
    await pollFor(async () => (await lockWaiters("funding20.pause-insert")) === 1, "rebuild is paused after reading its input");
    assert.deepEqual(await readDaily(), oldDaily, "no intermediate result is visible");
    second = await fixture("snapshot-successor", "2025-08-06");
    assert.deepEqual(await readDaily(), oldDaily);
    const [waiting] = await boss.fetch(QUEUE);
    assert.ok(waiting, "a second job can be waiting while the first is active");
    await boss.complete(QUEUE, waiting.id);
  } finally {
    await unlock();
    await running;
    await boss.complete(QUEUE, active.id);
  }
  assert.deepEqual((await readDaily()).rows.map(({ id }) => id).sort(),
    [previous.articleId, first.articleId, second.articleId].sort(), "the worker reapplies when the newer generation is pending");
});

test("two concurrent jobs apply the newest generation in one committed replacement", async (t) => {
  const first = await fixture("concurrent-first", "2025-08-07");
  const boss = await getBoss();
  const [left] = await boss.fetch(QUEUE);
  const second = await fixture("concurrent-second", "2025-08-07");
  const [right] = await boss.fetch(QUEUE);
  assert.ok(left && right);

  await sql`CREATE TABLE funding_test_replacements (id int)`;
  await sql.unsafe(`CREATE FUNCTION count_funding_delete() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN INSERT INTO funding_test_replacements VALUES (1); RETURN NULL; END $$`);
  await sql.unsafe(`CREATE TRIGGER count_funding_delete AFTER DELETE ON funding_rounds
    FOR EACH STATEMENT EXECUTE FUNCTION count_funding_delete()`);
  t.after(async () => {
    await sql`DROP TRIGGER count_funding_delete ON funding_rounds`;
    await sql`DROP FUNCTION count_funding_delete()`;
    await sql`DROP TABLE funding_test_replacements`;
  });
  const unlock = await holdAdvisoryLock(QUEUE);
  const running = Promise.all([runRebuild(), runRebuild()]);
  void running.catch(() => {});
  let third: Awaited<ReturnType<typeof fixture>>;
  try {
    await pollFor(async () => (await lockWaiters(QUEUE)) === 2, "both rebuilds wait before reading input");
    third = await fixture("concurrent-third", "2025-08-07");
  } finally {
    await unlock();
    await running;
    await boss.complete(QUEUE, [left.id, right.id]);
  }
  const ids = [first.articleId, second.articleId, third.articleId].sort();
  assert.deepEqual((await readDaily()).rows.map(({ id }) => id).sort(), ids);
  await runNextRebuild("a redundant waiting job drains without rewriting the table");
  const [row] = await sql<{ count: number }[]>`SELECT count(*)::int AS count FROM funding_test_replacements`;
  assert.equal(row?.count, 1, "only one table replacement committed");
});

test("a publication after the worker returns and before the job completes has a successor", async () => {
  const first = await fixture("finishing", "2025-08-08");
  const boss = await getBoss();
  const [active] = await boss.fetch(QUEUE);
  assert.ok(active);
  await runRebuild();
  const afterCheck = await fixture("after-final-check", "2025-08-08");
  await boss.complete(QUEUE, active.id);
  await runNextRebuild("a publication at the end of an active job leaves a successor");
  assert.deepEqual((await readDaily()).rows.map(({ id }) => id).sort(), [first.articleId, afterCheck.articleId].sort());
});

test("a failed rebuild keeps the prior API result and raises an operational alert until recovery", async () => {
  const previous = await fixture("before-failure", "2025-08-09");
  await runNextRebuild("publish the initial view");
  const newArticle = await fixture("after-failure", "2025-08-09");
  const boss = await getBoss();
  const [job] = await boss.fetch(QUEUE);
  assert.ok(job);
  const before = await generations();
  const health = await readFundingHealth();
  await sql.unsafe(`CREATE FUNCTION reject_funding_insert() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'fixture cannot replace the rounds'; END $$`);
  await sql.unsafe(`CREATE TRIGGER reject_funding_insert BEFORE INSERT ON funding_round_articles
    FOR EACH ROW EXECUTE FUNCTION reject_funding_insert()`);
  try {
    await assert.rejects(runRebuild(), /fixture cannot replace the rounds/);
    assert.deepEqual(await generations(), before, "the applied generation rolls back with the table");
    assert.deepEqual(await readFundingHealth(), health, "a failed attempt preserves the successful snapshot and pending change");
    assert.deepEqual((await readDaily()).rows.map(({ id }) => id), [previous.articleId]);
    assert.ok((await collectFindings()).some(({ key }) => key === QUEUE), "the existing incident collector sees the failed rebuild");
  } finally {
    await sql`DROP TRIGGER reject_funding_insert ON funding_round_articles`;
    await sql`DROP FUNCTION reject_funding_insert()`;
    await runRebuild();
    await boss.complete(QUEUE, job.id);
  }
  assert.deepEqual((await readDaily()).rows.map(({ id }) => id).sort(), [previous.articleId, newArticle.articleId].sort());
  assert.ok(!(await collectFindings()).some(({ key }) => key === QUEUE), "a successful rebuild resolves the alert");
});

test("failed enqueue retains the withdrawal, dirty generation and an alert", async () => {
  const { articleId } = await fixture("enqueue-failure", "2025-08-10");
  await runNextRebuild("initial publication queues a rebuild");
  assert.ok((await readDaily()).rows.some((row) => row.id === articleId));
  const before = await generations();
  await sql.unsafe(`CREATE FUNCTION reject_funding_enqueue() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN IF NEW.name = 'funding.rebuild' THEN RAISE EXCEPTION 'fixture queue unavailable'; END IF; RETURN NEW; END $$`);
  await sql.unsafe(`CREATE TRIGGER reject_funding_enqueue BEFORE INSERT ON pgboss.job
    FOR EACH ROW EXECUTE FUNCTION reject_funding_enqueue()`);
  try {
    await setVisibility(articleId, { visibility: "withdrawn", reason: "测试撤回", version: 0 }, "test");
    assert.ok(!(await readDaily()).rows.some((row) => row.id === articleId));
    assert.deepEqual(await generations(), { requested: before.requested + 1, applied: before.applied });
    assert.ok((await collectFindings()).some(({ key }) => key === `${QUEUE}.enqueue`), "the queue failure reaches operations");
  } finally {
    await sql`DROP TRIGGER reject_funding_enqueue ON pgboss.job`;
    await sql`DROP FUNCTION reject_funding_enqueue()`;
  }
});

test("the daily schedule uses the same queue and backfills an article with a missed notification", async () => {
  const { articleId } = await prepareArticle("missed-notification", "2025-08-11");
  await sql.begin((tx) => publishArticleTx(tx, articleId));
  const boss = await getBoss();
  assert.ok(!(await readDaily()).rows.some((row) => row.id === articleId));
  assert.equal(await boss.getQueue(QUEUE) ? (await boss.fetch(QUEUE)).length : 0, 0, "no article notification was emitted");
  const schedule = funding.schedules?.find(({ name }) => name === "funding.rebuild-daily");
  assert.equal(schedule?.cron, "0 0 * * *", "the worker runs the fallback at Beijing midnight");
  await schedule!.run();
  await runNextRebuild("the daily trigger submits a normal funding job");
  assert.ok((await readDaily()).rows.some((row) => row.id === articleId));
  const state = await generations();
  assert.equal(state.applied, state.requested);
  assert.ok(!(await collectFindings()).some(({ key }) => key === `${QUEUE}.enqueue`), "applying the failed generation resolves its alert");
});

test("the deployment command can request the initial rebuild through the queue", async () => {
  const { articleId } = await prepareArticle("initial-backfill", "2025-08-12");
  await sql.begin((tx) => publishArticleTx(tx, articleId));
  const script = fileURLToPath(new URL("../scripts/rebuild.ts", import.meta.url));
  execFileSync(process.execPath, [script, "--enqueue"], { timeout: 10_000 });
  assert.ok(!(await readDaily()).rows.some((row) => row.id === articleId), "the deployment command only submits the job");
  await runNextRebuild("explicit enqueue reaches the funding worker");
  assert.ok((await readDaily()).rows.some((row) => row.id === articleId));
});

test("an indexing decision cannot leave a published funding row hidden until the nightly rebuild", async () => {
  const { articleId } = await fixture("indexing", "2025-08-13");
  await runNextRebuild("initial publication queues a rebuild");
  assert.ok((await readDaily()).rows.some((row) => row.id === articleId));
  await setSeoIndexed(articleId, { indexed: true, reason: "测试索引决定" }, "test");
  assert.ok(!(await readDaily()).rows.some((row) => row.id === articleId), "indexing revised the projection");
  await runNextRebuild("the new projection revision queues a rebuild");
  assert.ok((await readDaily()).rows.some((row) => row.id === articleId));
});

test("requesting regrouping still refreshes the funding preview before the grouping job completes", async () => {
  const { articleId } = await fixture("regroup", "2025-08-14");
  await sql`UPDATE articles SET grouping_status = 'complete' WHERE id = ${articleId}`;
  await overrideFields(articleId, { fields: { selected: true }, version: 0, reason: "测试精选" }, "test");
  await runNextRebuild("the completed projection has a funding row");
  assert.ok((await readDaily()).rows.some((row) => row.id === articleId));
  assert.ok(await requestRegroup(articleId, "test-funding-regroup"));
  await runNextRebuild("the regroup request changed the published revision");
  assert.ok((await readDaily()).rows.some((row) => row.id === articleId));
});

test("a job deduplicated before activation waits for the publishing transaction", async () => {
  const date = "2025-08-15";
  await fixture("dedup-active", date);
  const boss = await getBoss();
  const [active] = await boss.fetch(QUEUE);
  assert.ok(active);
  await fixture("dedup-waiting", date);
  // The active job applies this generation, leaving a redundant job in the created state.
  await runRebuild();
  await boss.complete(QUEUE, active.id);
  const initial = await generations();
  assert.equal(initial.requested, initial.applied);

  const { articleId } = await prepareArticle("dedup-uncommitted", date);
  const sent = gate<number>();
  const release = gate();
  const publication = sql.begin(async (tx) => {
    const [connection] = await tx<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
    await republishTx(tx, articleId);
    sent.open(connection!.pid);
    await release.promise;
  });
  let running: Promise<unknown> | undefined;
  let outcome: string | undefined;
  try {
    const pid = await Promise.race([sent.promise, publication.then(() => { throw new Error("publication committed before its gate"); })]);
    const [redundant] = await boss.fetch(QUEUE);
    assert.ok(redundant, "the publication attempted to enqueue before the redundant job was fetched");
    let completed = false;
    running = runRebuild().then(async () => {
      await boss.complete(QUEUE, redundant.id);
      completed = true;
    });
    void running.catch(() => {});
    outcome = await pollFor(async () => {
      if (completed) return "completed";
      const [wait] = await sql<{ blocked: boolean }[]>`SELECT EXISTS (
        SELECT 1 FROM pg_stat_activity a WHERE a.datname = current_database()
          AND ${pid} = ANY(pg_blocking_pids(a.pid))
      ) AS blocked`;
      return wait?.blocked ? "waiting" : null;
    }, "the redundant job to finish or wait for the publication");
  } finally {
    release.open();
    await publication;
    await running;
  }

  assert.ok((await readDaily()).rows.some((row) => row.id === articleId),
    `the deduplicated publication must be applied after the job ${outcome}`);
  assert.deepEqual(await generations(), { requested: initial.requested + 1, applied: initial.applied + 1 });
  assert.equal((await boss.fetch(QUEUE)).length, 0, "the deduplicated wake did not create another job");
});

test("a job with requested below applied keeps the current funding table", async () => {
  const { articleId } = await fixture("applied-ahead", "2025-08-16");
  await runNextRebuild("initial publication queues a rebuild");
  const previous = await readDaily();
  assert.ok(previous.rows.some((row) => row.id === articleId));
  const initial = await generations();
  await sql`UPDATE funding_rebuild_state SET applied = requested + 1`;
  try {
    await runRebuild();
    assert.deepEqual(await readDaily(), previous, "an already applied generation cannot clear the table");
  } finally {
    await sql`UPDATE funding_rebuild_state SET applied = ${initial.applied}`;
  }
});

test("a resumed source isolation requests a rebuild after funding articles were already withdrawn", async (t) => {
  const sourceId = "test-funding-interrupted-batch";
  const { articleId } = await fixture("interrupted-funding", "2025-08-17", "funding", sourceId);
  await fixture("interrupted-policy", "2025-08-17", "policy", sourceId);
  await runNextRebuild("initial funding publication queues the rebuild");
  assert.ok((await readDaily()).rows.some((row) => row.id === articleId));
  const before = await generations();
  const [source] = await sql<{ updated_at: Date }[]>`SELECT updated_at FROM sources WHERE id = ${sourceId}`;
  await updateSource(sourceId, {
    patch: { participation_mode: "isolated" }, version: source!.updated_at.toISOString(), reason: "测试中途隔离",
  }, "test");

  // The first attempt committed one article in its own transaction and stopped before the completion event.
  const partial = await sql.begin((tx) => publishArticleTx(tx, articleId));
  assert.equal(partial?.visibility, "withdrawn");
  assert.deepEqual(await generations(), before);

  const boss = await getBoss();
  await registerPublicationJobs(boss);
  t.after(() => boss.offWork(QUEUES.republishSource, { wait: true }));
  await pollFor(async () => {
    const [progress] = await sql<{ status: string }[]>`SELECT value->>'status' AS status FROM settings WHERE key = ${republishKey(sourceId)}`;
    return progress?.status === "done";
  }, "the retried isolation to complete", 12_000);
  await runNextRebuild("the restarted source batch queues a rebuild after withdrawing its last funding article earlier");
  assert.deepEqual(await generations(), { requested: before.requested + 1, applied: before.applied + 1 });
  assert.ok(!(await readDaily()).rows.some((row) => row.id === articleId));
});

test("an admin precision-only correction requests one rebuild without moving the publication instant", async () => {
  const date = "2025-08-18";
  const { articleId, at } = await fixture("admin-precision", date, "funding", undefined, date);
  await runNextRebuild("initial publication queues a rebuild");
  const before = await generations();
  const publishedBefore = published.length;
  const publishedAt = at.toISOString();
  const preview = (await previewPublicationDateCorrection(articleId, publishedAt))!;
  const result = await correctPublicationDate(articleId, {
    publishedAt, version: preview.version, hash: preview.hash, requestId: `precision-${articleId}`, reason: "核对原文的准确时刻",
  }, "test");

  assert.equal(result.status, "corrected", "the admin accepts a date-only precision upgrade at the same instant");
  await runNextRebuild("the admin precision-only change queues a funding rebuild");
  assert.deepEqual(await generations(), { requested: before.requested + 1, applied: before.applied + 1 });
  const [event] = published.slice(publishedBefore);
  assert.equal(published.length, publishedBefore + 1, "the correction emits one publication event");
  assert.equal(event?.before?.publicationTime, date);
  assert.equal(event?.after.publicationTime, publishedAt);
  assert.equal(event?.after.revision, event?.before?.revision);
  assert.equal((await readDaily()).rows.find((row) => row.id === articleId)?.publishedAt, publishedAt);
  assert.equal((await previewPublicationDateCorrection(articleId, publishedAt))?.changed, false);
});

test("a new analysis with changed scope refreshes funding at the same publication revision", async () => {
  const { articleId } = await fixture("new-scope", "2025-08-19");
  await runNextRebuild("initial publication queues a rebuild");
  const previous = await readDaily();
  assert.ok(previous.rows.some((row) => row.id === articleId));
  const before = await generations();

  await sql`INSERT INTO analyses (article_id, input_revision, origin, relevance, category, title_zh, summary_zh, score, selected, output)
    SELECT article_id, input_revision, origin, relevance, category, title_zh, summary_zh, score, selected,
           '{"scope":"composite"}'::jsonb
    FROM analyses WHERE article_id = ${articleId}`;
  await publishArticle(articleId);

  assert.ok(!(await readDaily()).rows.some((row) => row.id === articleId), "the scope guard hides the stale round before rebuilding");
  await runNextRebuild("the new analysis scope queues a rebuild without a publication revision change");
  assert.deepEqual(await generations(), { requested: before.requested + 1, applied: before.applied + 1 });
  const event = published.findLast((change) => change.id === articleId);
  assert.equal(event?.before?.revision, event?.after.revision);
  assert.notEqual(event?.before?.analysisId, event?.after.analysisId);
  assert.deepEqual(await readDaily(), previous, "the explicit single deal in the composite report still qualifies");
});

test("funding health counts only the last successful snapshot and tracks the oldest unapplied publication", async () => {
  await rebuildFundingRounds();
  const previous = (await readFundingHealth()).lastSuccess!;
  const suspect = await fixture("health-other-category", "2025-07-03", "policy");
  await fixture("health-policy-only", "2025-07-03", "policy", undefined, undefined, "虚构机构发布行业政策");
  await fixture("health-unconfirmed", "2025-07-03", "policy", undefined, undefined, "晓浦科技洽谈B轮融资");
  assert.equal((await readFundingHealth()).oldestPendingChangeAt, null);
  const afterChange = Date.now();
  await fixture("health-roundup", "2025-07-03", "funding", undefined, undefined, "本周融资汇总：两家企业获得投资");
  const waiting = await readFundingHealth();
  assert.deepEqual(waiting.lastSuccess, previous, "pending changes do not replace the published metrics");
  assert.ok(waiting.oldestPendingChangeAt);
  assert.ok(Date.parse(waiting.oldestPendingChangeAt) >= afterChange - 1);
  await fixture("health-negative", "2025-07-03", "funding", undefined, undefined, "岩汀科技B轮融资告吹");
  const confirmed = await fixture("health-confirmed", "2025-07-03");
  assert.equal((await readFundingHealth()).oldestPendingChangeAt, waiting.oldestPendingChangeAt);
  await rebuildFundingRounds();
  const complete = await readFundingHealth();
  assert.equal(complete.oldestPendingChangeAt, null);
  assert.ok(Date.parse(complete.lastSuccess!.at) >= Date.parse(waiting.oldestPendingChangeAt));
  assert.equal(complete.lastSuccess!.suspectedMissed, previous.suspectedMissed + 1);
  assert.equal(complete.lastSuccess!.roundups, previous.roundups + 1);
  assert.equal(complete.lastSuccess!.skipped["汇总标题"], (previous.skipped["汇总标题"] ?? 0) + 1);
  assert.equal(complete.lastSuccess!.skipped["负面进展"], (previous.skipped["负面进展"] ?? 0) + 1);
  const fundingResponse = await app.inject({ url: "/api/funding/daily?key=2025-07-03", headers: { cookie: PREVIEWER } });
  assert.equal(fundingResponse.statusCode, 200);
  const preview = fundingResponse.json<FundingWindow>();
  assert.ok(preview.rows.some(row => row.id === confirmed.articleId));
  assert.ok(!preview.rows.some(row => row.id === suspect.articleId));
  assert.doesNotMatch(fundingResponse.body, /suspectedMissed|oldestPendingChangeAt/);
});

test("funding health preserves the timestamp of a publication newer than the applied snapshot", async (t) => {
  await rebuildFundingRounds();
  await fixture("health-earlier-generation", "2025-07-03");
  const earlier = (await readFundingHealth()).oldestPendingChangeAt;
  assert.ok(earlier);
  await sql.unsafe(`CREATE FUNCTION pause_funding_health_insert() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN PERFORM pg_advisory_xact_lock(hashtext('funding-health.pause-insert')); RETURN NEW; END $$`);
  await sql.unsafe(`CREATE TRIGGER pause_funding_health_insert BEFORE INSERT ON funding_rounds
    FOR EACH STATEMENT EXECUTE FUNCTION pause_funding_health_insert()`);
  t.after(async () => {
    await sql`DROP TRIGGER pause_funding_health_insert ON funding_rounds`;
    await sql`DROP FUNCTION pause_funding_health_insert()`;
  });

  const unlock = await holdAdvisoryLock("funding-health.pause-insert");
  const running = rebuildFundingRounds();
  void running.catch(() => {});
  try {
    await pollFor(async () => (await lockWaiters("funding-health.pause-insert")) === 1, "the rebuild has captured its input");
    await pollFor(() => Date.now() > Date.parse(earlier) + 1, "a distinct publication time");
    await fixture("health-later-generation", "2025-07-03");
    assert.equal((await readFundingHealth()).oldestPendingChangeAt, earlier);
  } finally {
    await unlock();
    await running;
  }
  const later = (await readFundingHealth()).oldestPendingChangeAt;
  assert.ok(later && Date.parse(later) > Date.parse(earlier), "only the earlier generation was applied");
  await rebuildFundingRounds();
  assert.equal((await readFundingHealth()).oldestPendingChangeAt, null);
});

test("funding health follows the source change from isolation commit through retry and rebuild", async (t) => {
  const sourceId = "test-funding-health-isolation";
  const day = "2025-08-27";
  const { articleId } = await fixture("health-isolation", day, "funding", sourceId);
  const unrelated = await fixture("health-policy-isolation", day, "policy", "health-policy-isolation");
  await rebuildFundingRounds();

  async function changeSource(id: string, participation_mode: "editorial" | "isolated") {
    const [source] = await sql<{ updated_at: Date }[]>`SELECT updated_at FROM sources WHERE id = ${id}`;
    await updateSource(id, { patch: { participation_mode }, version: source!.updated_at.toISOString() }, "test");
  }

  await changeSource(unrelated.sourceId, "isolated");
  await changeSource(sourceId, "editorial");
  assert.equal((await readFundingHealth()).oldestPendingChangeAt, null, "unrelated and unchanged inputs leave the time empty");
  const before = Date.now();
  await changeSource(sourceId, "isolated");
  const after = Date.now();
  const [queued] = await sql<{ status: string }[]>`SELECT value->>'status' AS status FROM settings WHERE key = ${republishKey(sourceId)}`;
  assert.equal(queued?.status, "queued");
  assert.ok(!(await readDaily()).rows.some(row => row.id === articleId), "the source commit already changed what readers can see");
  const oldest = (await readFundingHealth()).oldestPendingChangeAt;
  assert.ok(oldest, "the source commit is pending before the worker starts");
  assert.ok(Date.parse(oldest) >= before - 1 && Date.parse(oldest) <= after);

  let renderOldest: (() => Promise<string | undefined>) | undefined;
  if (process.env.FUNDING_TEST_SSR) {
    const { startWebServer } = await import("../../../apps/web/tests/web-server.ts");
    const { load } = await import("cheerio");
    await app.ready();
    const web = await startWebServer(app.server);
    t.after(() => web.stop());
    renderOldest = async () => {
      const response = await fetch(`${web.origin}/admin/runs`, { headers: { cookie: adminCookie! } });
      assert.equal(response.status, 200, web.logs());
      const $ = load(await response.text());
      return $("dt").filter((_, el) => $(el).text() === "最旧未处理变化").next().find("time").attr("datetime");
    };
    assert.equal(await renderOldest(), oldest);
  }

  await rebuildFundingRounds();
  assert.equal((await readFundingHealth()).oldestPendingChangeAt, oldest, "a separate rebuild cannot consume an unprojected source");

  const boss = await getBoss();
  await sql.unsafe(`CREATE FUNCTION fail_funding_source_projection() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN IF NEW.source_id = 'test-funding-health-isolation' THEN RAISE EXCEPTION 'fixture source projection failure'; END IF;
    RETURN NEW; END $$`);
  await sql.unsafe(`CREATE TRIGGER fail_funding_source_projection BEFORE UPDATE ON publications
    FOR EACH ROW EXECUTE FUNCTION fail_funding_source_projection()`);
  await registerPublicationJobs(boss);
  let worker = true;
  t.after(async () => { if (worker) await boss.offWork(QUEUES.republishSource, { wait: true }); });
  try {
    await pollFor(async () => {
      const [job] = await sql`SELECT id FROM pgboss.job
        WHERE name = ${QUEUES.republishSource} AND data->>'sourceId' = ${sourceId} AND state = 'retry'`;
      return job;
    }, "the source batch to fail and be held for retry", 12_000);
    await rebuildFundingRounds();
    assert.equal((await readFundingHealth()).oldestPendingChangeAt, oldest);
  } finally {
    await sql`DROP TRIGGER fail_funding_source_projection ON publications`;
    await sql`DROP FUNCTION fail_funding_source_projection()`;
  }
  await sql`UPDATE pgboss.job SET start_after = '2000-01-01T00:00:00Z' WHERE name = ${QUEUES.republishSource}
    AND data->>'sourceId' = ${sourceId} AND state = 'retry'`;
  await pollFor(async () => {
    const [row] = await sql<{ status: string }[]>`SELECT value->>'status' AS status FROM settings WHERE key = ${republishKey(sourceId)}`;
    return row?.status === "done";
  }, "the successful source projection retry", 12_000);
  assert.equal((await readFundingHealth()).oldestPendingChangeAt, oldest, "the projection hands off the original timestamp");
  if (renderOldest) assert.equal(await renderOldest(), oldest);
  await boss.offWork(QUEUES.republishSource, { wait: true });
  worker = false;

  await changeSource(sourceId, "editorial");
  assert.equal((await readFundingHealth()).oldestPendingChangeAt, oldest);
  await rebuildFundingRounds();
  const later = (await readFundingHealth()).oldestPendingChangeAt;
  assert.ok(later && Date.parse(later) > Date.parse(oldest), "only the projected source request is cleared");
  await registerPublicationJobs(boss);
  worker = true;
  await pollFor(async () => {
    const [row] = await sql<{ status: string }[]>`SELECT value->>'status' AS status FROM settings WHERE key = ${republishKey(sourceId)}`;
    return row?.status === "done";
  }, "the later restoration to finish projecting", 12_000);
  assert.equal((await readFundingHealth()).oldestPendingChangeAt, later);
  await rebuildFundingRounds();
  assert.equal((await readFundingHealth()).oldestPendingChangeAt, null);
  assert.ok((await readDaily()).rows.some(row => row.id === articleId));
  if (renderOldest) assert.equal(await renderOldest(), undefined);

  // A fully applied isolation leaves no listed projection to mark on the later restore.
  // The job still reports real funding work when that restoration actually publishes it.
  for (const next of ["isolated", "editorial"] as const) {
    await changeSource(sourceId, next);
    await pollFor(async () => {
      const [row] = await sql<{ status: string }[]>`SELECT value->>'status' AS status FROM settings WHERE key = ${republishKey(sourceId)}`;
      return row?.status === "done";
    }, `the later ${next} projection to complete`, 12_000);
    assert.ok((await readFundingHealth()).oldestPendingChangeAt, "a real restored projection still needs funding rebuild");
    await rebuildFundingRounds();
    assert.equal((await readFundingHealth()).oldestPendingChangeAt, null);
  }
});

test("a rolled-back source edit leaves no health change and a later queued edit survives the older batch", async (t) => {
  const sourceId = "test-funding-health-source-generation";
  await fixture("health-source-generation", "2025-08-28", "funding", sourceId);
  await rebuildFundingRounds();
  const boss = await getBoss();
  const mode = async () => (await sql<{ participation_mode: string; updated_at: Date }[]>`
    SELECT participation_mode, updated_at FROM sources WHERE id = ${sourceId}`)[0]!;
  async function edit(next: "isolated" | "editorial") {
    await updateSource(sourceId, {
      patch: { participation_mode: next }, version: (await mode()).updated_at.toISOString(),
    }, "test");
  }

  await sql.unsafe(`CREATE FUNCTION reject_funding_source_metric() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'fixture pending source write failure'; END $$`);
  await sql.unsafe(`CREATE TRIGGER reject_funding_source_metric BEFORE INSERT ON funding_pending_source_changes
    FOR EACH ROW EXECUTE FUNCTION reject_funding_source_metric()`);
  try {
    await assert.rejects(edit("isolated"), /fixture pending source write failure/);
    assert.equal((await mode()).participation_mode, "editorial");
    assert.equal((await readFundingHealth()).oldestPendingChangeAt, null);
    assert.equal((await sql`SELECT 1 FROM settings WHERE key = ${republishKey(sourceId)}`).length, 0);
  } finally {
    await sql`DROP TRIGGER reject_funding_source_metric ON funding_pending_source_changes`;
    await sql`DROP FUNCTION reject_funding_source_metric()`;
  }

  await edit("isolated");
  const first = (await readFundingHealth()).oldestPendingChangeAt;
  assert.ok(first);
  await sql.unsafe(`CREATE FUNCTION pause_funding_source_generation() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN IF NEW.source_id = 'test-funding-health-source-generation' THEN
      PERFORM pg_advisory_xact_lock(hashtext('funding-health.source-generation'));
    END IF; RETURN NEW; END $$`);
  await sql.unsafe(`CREATE TRIGGER pause_funding_source_generation BEFORE UPDATE ON publications
    FOR EACH ROW EXECUTE FUNCTION pause_funding_source_generation()`);
  t.after(async () => {
    await boss.offWork(QUEUES.republishSource, { wait: true });
    await sql`DROP TRIGGER pause_funding_source_generation ON publications`;
    await sql`DROP FUNCTION pause_funding_source_generation()`;
  });

  const before = await generations();
  const unlock = await holdAdvisoryLock("funding-health.source-generation");
  try {
    await registerPublicationJobs(boss);
    await pollFor(async () => (await lockWaiters("funding-health.source-generation")) === 1,
      "isolation worker to capture the first generation");
    await edit("editorial");
    // Keep the successor queued so only the first worker can report completion.
    await sql`UPDATE pgboss.job SET start_after = now() + interval '1 hour' WHERE name = ${QUEUES.republishSource}
      AND data->>'sourceId' = ${sourceId} AND state = 'created'`;
  } finally {
    await unlock();
  }
  await pollFor(async () => (await generations()).requested === before.requested + 1, "only the earlier source request to finish");
  await rebuildFundingRounds();
  const later = (await readFundingHealth()).oldestPendingChangeAt;
  assert.ok(later && Date.parse(later) > Date.parse(first), "a worker must not transfer a source generation queued after it started");
  const [queued] = await sql<{ status: string }[]>`SELECT value->>'status' AS status FROM settings WHERE key = ${republishKey(sourceId)}`;
  assert.equal(queued?.status, "queued", "older progress must not replace the successor status");
  await sql`UPDATE pgboss.job SET start_after = '2000-01-01T00:00:00Z' WHERE name = ${QUEUES.republishSource}
    AND data->>'sourceId' = ${sourceId} AND state = 'created'`;
  await pollFor(async () => {
    const [row] = await sql<{ status: string }[]>`SELECT value->>'status' AS status FROM settings WHERE key = ${republishKey(sourceId)}`;
    return row?.status === "done";
  }, "the successor to complete");
  assert.equal((await readFundingHealth()).oldestPendingChangeAt, later);
  await rebuildFundingRounds();
  assert.equal((await readFundingHealth()).oldestPendingChangeAt, null);
});

test("old pending generations and unprojected source changes alert even without a failed rebuild run", async () => {
  await rebuildFundingRounds();
  const { articleId } = await fixture("backlog-clock", "2025-12-31");
  const [pending] = await sql`SELECT requested,applied FROM funding_rebuild_state`;
  assert.ok(pending!.requested > pending!.applied);
  await sql`UPDATE funding_pending_changes SET changed_at=now()-interval '2 hours' WHERE generation>${pending!.applied}`;
  let findings = await collectFindings();
  const alert = findings.find((f) => f.key === "funding.rebuild.pending");
  assert.ok(alert, "a worker which never runs must not need a failed job to expose its backlog");
  assert.match(alert!.detail!, /requested=\d+ applied=\d+ gap=\d+/);
  await rebuildFundingRounds();
  findings = await collectFindings();
  assert.ok(!findings.some((f) => f.key === "funding.rebuild.pending"));
  const sourceId = (await sql`SELECT source_id FROM articles WHERE id=${articleId}`)[0]!.source_id;
  await sql`INSERT INTO funding_pending_source_changes(source_id,republish_generation,changed_at) VALUES (${sourceId},999,now()-interval '2 hours')`;
  try {
    assert.ok((await collectFindings()).some((f) => f.key === "funding.rebuild.pending"), "source projection debt is independent of requested=applied");
  } finally { await sql`DELETE FROM funding_pending_source_changes WHERE source_id=${sourceId} AND republish_generation=999`; }
  await funding.schedules!.find((schedule)=>schedule.name==='funding.rebuild-daily')!.run();
  assert.ok(!(await collectFindings()).some((f)=>f.key==='funding.rebuild.pending'), 'a just-enqueued normal rebuild has time to run');
  await sql`UPDATE pgboss.job SET created_on=now()-interval '2 hours' WHERE name='funding.rebuild' AND state IN ('created','retry','active')`;
  assert.ok((await collectFindings()).some((f)=>f.key==='funding.rebuild.pending'), 'a stale requested/applied gap is visible even without an input-change clock');
  await sql`DELETE FROM pgboss.job WHERE name='funding.rebuild' AND state IN ('created','retry','active')`;
  assert.match((await collectFindings()).find((f)=>f.key==='funding.rebuild.pending')!.detail!, /oldest=unknown-no-pending-job/);
  await rebuildFundingRounds();
});

test("other modules hear of each committed rebuild and read its rounds, never of one that failed or had nothing to do", async (t) => {
  await runRebuild(); // Apply what earlier tests left pending.
  const heard: string[][] = [];
  onRebuilt = async () => { heard.push((await fundingRounds(new Date())).map((round) => round.primaryArticleId)); };
  t.after(() => { onRebuilt = async () => {}; });
  const { articleId } = await fixture("heard", "2025-08-20");
  assert.equal(heard.length, 0, "a publication only requests the rebuild");

  await sql.unsafe(`CREATE FUNCTION reject_funding_heard() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'fixture cannot finish the rebuild'; END $$`);
  await sql.unsafe(`CREATE TRIGGER reject_funding_heard BEFORE INSERT ON funding_round_articles
    FOR EACH ROW EXECUTE FUNCTION reject_funding_heard()`);
  try {
    await assert.rejects(runRebuild(), /fixture cannot finish the rebuild/);
  } finally {
    await sql`DROP TRIGGER reject_funding_heard ON funding_round_articles`;
    await sql`DROP FUNCTION reject_funding_heard()`;
  }
  assert.equal(heard.length, 0);

  await runRebuild();
  assert.equal(heard.length, 1);
  assert.ok(heard[0]!.includes(articleId), "the rebuilt table is committed when they hear of it");
  await runRebuild();
  assert.equal(heard.length, 1, "nothing was pending");
  await rebuildFundingRounds();
  assert.equal(heard.length, 2, "a rebuild run by hand counts too");
});

test("a module failing on a rebuild holds up neither the rebuilding nor the next module, and is recorded as its own failure", async (t) => {
  await runRebuild(); // Apply what earlier tests left pending.
  const first = await fixture("listener-failing", "2025-08-20");
  let meanwhile: string | undefined;
  onRebuilt = async () => {
    // Another financing arrives while the first rebuild is being told.
    meanwhile ??= (await fixture("listener-meanwhile", "2025-08-20", "funding", "test-funding-lifecycle", undefined, "虚构星屿科技完成A轮融资")).articleId;
    throw new Error("fixture listener failed");
  };
  t.after(() => { onRebuilt = async () => {}; });
  heardNext = 0;
  await runRebuild();
  const counted = (await fundingRounds(new Date())).map((round) => round.primaryArticleId);
  assert.ok(counted.includes(first.articleId) && counted.includes(meanwhile!), "the same run also applies what arrived during it");
  assert.equal(heardNext, 2, "the module after the failing one hears of both rebuilds");
  assert.ok(!(await collectFindings()).some((finding) => finding.key === QUEUE), "the funding table did rebuild");
  const { timeline } = await readRuns();
  assert.equal(timeline.find((run) => run.job === QUEUE)!.status, "ok");
  const told = timeline.find((run) => run.job === "funding.rebuilt.previewers");
  assert.equal(told?.status, "failed");
  assert.match(told!.error!, /fixture listener failed/);

  // By hand too: the rebuild returns its result, and the failure is on the same record.
  const { rows } = await rebuildFundingRounds();
  assert.ok(rows > 0);
  assert.equal((await readRuns()).timeline.filter((run) => run.job === "funding.rebuilt.previewers" && run.status === "failed").length, 3);
});
