import "../../../tests/setup.ts";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { setTimeout } from "node:timers/promises";
import { correctPublicationDate, overrideFields, previewPublicationDateCorrection, setVisibility } from "@aihot/backend/admin/content";
import { updateSource } from "@aihot/backend/admin/sources";
import { closeDb, sql } from "@aihot/backend/db";
import { defineServerModule, installModules } from "@aihot/backend/modules";
import { upsertMaterial } from "@aihot/backend/content/materials";
import { getBoss, stopBoss, workModuleQueues } from "@aihot/backend/jobs/queue";
import { QUEUES } from "@aihot/backend/jobs/queue";
import { registerPublicationJobs, republishKey } from "@aihot/backend/jobs/publication";
import { publishArticle } from "@aihot/backend/publication/publish";
import { buildApp } from "../../../apps/api/src/app.ts";
import funding from "../server.ts";
import type { FundingDaily } from "../contract.ts";

const QUEUE = "funding.rebuild";
const PREVIEWER = "funding-lifecycle-previewer=yes";
const changed: string[] = [];
const published: Parameters<NonNullable<NonNullable<typeof funding.on>["articlePublished"]>>[0][] = [];
installModules([funding, defineServerModule({
  name: "previewers",
  on: {
    articleChanged: async (change) => { changed.push(change.id); },
    articlePublished: async (change) => { published.push(change); },
  },
  editorial: { reviewAnalysis: async () => null },
  preview: async (cookie) => cookie === PREVIEWER ? { name: "Previewer", actor: "test:previewer" } : null,
})]);
const app = await buildApp();

after(async () => {
  await app.close();
  await stopBoss();
  await closeDb();
});

async function readDaily(): Promise<FundingDaily> {
  const response = await app.inject({ method: "GET", url: "/api/funding/daily", headers: { cookie: PREVIEWER } });
  assert.equal(response.statusCode, 200);
  return response.json<FundingDaily>();
}

async function fixture(key: string, date = "2025-07-01", category = "funding", sourceId = "test-funding-lifecycle", publicationTime?: string) {
  const title = `虚构样本完成天使轮融资（${key}）`;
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

  await publishArticle(articleId);
  return { articleId, title, sourceId, url, at };
}

async function runNextRebuild(message: string) {
  const boss = await getBoss();
  const [job] = await boss.fetch(QUEUE);
  assert.ok(job, message);
  await funding.queues!.find((queue) => queue.name === QUEUE)!.run([]);
  await boss.complete(QUEUE, job.id);
}

test("the first publication schedules a rebuild that appears in the funding preview", async (t) => {
  const { articleId, title } = await fixture("first");
  assert.equal((await readDaily()).count, 0, "publication returns before the derived table is rebuilt");
  const boss = await getBoss();
  assert.ok(await boss.getQueue(QUEUE), "first publication makes funding rebuild work available");
  await workModuleQueues(boss);
  t.after(() => boss.offWork(QUEUE, { wait: true }));

  const deadline = Date.now() + 12_000;
  let daily = await readDaily();
  while (daily.count === 0 && Date.now() < deadline) {
    await setTimeout(50);
    daily = await readDaily();
  }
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
    const deadline = Date.now() + 12_000;
    let status: string | undefined;
    do {
      const [progress] = await sql<{ status: string }[]>`SELECT value->>'status' AS status FROM settings WHERE key = ${republishKey(sourceId)}`;
      status = progress?.status;
      if (status === "done") break;
      await setTimeout(50);
    } while (Date.now() < deadline);
    assert.equal(status, "done");
    if (mode === "isolated") assert.ok(!(await readDaily()).rows.some((row) => ids.includes(row.id)));
    await runNextRebuild(`${mode} source completed and queued a rebuild`);
    assert.equal((await generations()).requested, before.requested + 1, "one request for a batch of two");
    assert.deepEqual((await readDaily()).rows.map((row) => row.id).filter((id) => ids.includes(id)).sort(),
      mode === "isolated" ? [] : ids);
  }
});
