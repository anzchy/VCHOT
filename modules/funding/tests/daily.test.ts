// The gray funding daily from the database's articles to the module's preview API (issue #19): a manual
// rebuild turns each public funding article into one row; the read guard hides a row whose article is no
// longer as it was rebuilt, before any rebuild runs; only previewers read it; a failed rebuild leaves the
// previous table; no preview address reaches the sitemap or IndexNow.
import { tag } from "../../../tests/setup.ts";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { closeDb, sql } from "@aihot/backend/db";
import { defineServerModule, installModules } from "@aihot/backend/modules";
import { overrideFields, setVisibility } from "@aihot/backend/admin/content";
import { upsertMaterial } from "@aihot/backend/content/materials";
import { stopBoss } from "@aihot/backend/jobs/queue";
import { publishArticle } from "@aihot/backend/publication/publish";
import { loadDiscoveryEntries } from "@aihot/backend/publication/sitemap";
import { buildApp } from "../../../apps/api/src/app.ts";
import funding from "../server.ts";
import { rebuildFundingRounds } from "../backend/rounds.ts";

const T = tag();
const SOURCE = `test-funding-${T}`;
const PREVIEWER = "funding-previewer=yes";
installModules([funding, defineServerModule({ name: "previewers", preview: async (cookie) => cookie === PREVIEWER ? { name: "Previewer", actor: "test:previewer" } : null })]);
const app = await buildApp();

before(async () => {
  await sql`INSERT INTO sources (id, name, kind, tier, participation_mode, next_fetch_at)
            VALUES (${SOURCE}, '融资测试源（快讯 第 2 页）', 'rss', 'T2', 'editorial', '2100-01-01')`;
});
after(async () => {
  await app.close();
  await stopBoss();
  await closeDb();
});

let n = 0;
/** A public article of `category`, published at `at` (each test uses a later day, so it reads the newest one). */
async function article(at: string, title: string, category = "funding"): Promise<string> {
  n += 1;
  const { articleId } = await upsertMaterial({
    sourceId: SOURCE, url: `https://example.com/funding-${T}-${n}`, title, bodyText: "正文", bodyHtml: "<p>正文</p>", bodyStatus: "ok", via: "fetch",
    publishedAt: new Date(at), discoveredAt: new Date(at),
  });
  await sql`INSERT INTO analyses (article_id, input_revision, origin, relevance, category, title_zh, summary_zh, reason_zh, score, selected)
            VALUES (${articleId}, 1, 'rule', 'pass', ${category}, ${title}, ${`${title}的摘要`}, '理由', 60, false)`;
  await publishArticle(articleId);
  return articleId;
}

interface Daily { day: string | null; count: number; rows: Array<{ id: string; title: string; summary: string | null; publishedAt: string; source: { name: string } }> }
async function daily(headers: Record<string, string> = { cookie: PREVIEWER }) {
  const res = await app.inject({ method: "GET", url: "/api/funding/daily", headers });
  return { status: res.statusCode, etag: res.headers.etag as string | undefined, cacheControl: res.headers["cache-control"], body: res.statusCode === 200 ? res.json() as Daily : null };
}

function assertEmpty(body: Daily | null, message: string) {
  assert.ok(body, message);
  const { day, count, rows } = body;
  assert.deepEqual({ day, count, rows }, { day: null, count: 0, rows: [] }, message);
}

test("a manual rebuild shows each public funding article of the newest Beijing day as one row, to previewers only", async () => {
  // 2025-03-01 23:30 Beijing is still 15:30 UTC on 03-01; 2025-03-02 00:30 Beijing is 16:30 UTC on 03-01.
  const late = await article("2025-03-01T15:30:00Z", `甲公司完成A轮融资-${T}`);
  const early = await article("2025-03-01T16:30:00Z", `乙公司完成天使轮融资-${T}`);
  const later = await article("2025-03-02T02:00:00Z", `丙公司完成B轮融资-${T}`);
  await article("2025-03-02T03:00:00Z", `丁部门发布政策-${T}`, "policy");

  assertEmpty((await daily()).body, "nothing shows before the first rebuild");
  await rebuildFundingRounds();
  const { body } = await daily();
  assert.equal(body!.day, "2025-03-02");
  assert.deepEqual(body!.rows.map((r) => r.id), [later, early], "newest first, Beijing day; the policy article is not a row");
  assert.equal(body!.count, 2);
  assert.equal(body!.rows[0]!.title, `丙公司完成B轮融资-${T}`);
  assert.equal(body!.rows[0]!.summary, `丙公司完成B轮融资-${T}的摘要`);
  assert.equal(body!.rows[0]!.publishedAt, "2025-03-02T02:00:00.000Z");
  assert.equal(body!.rows[0]!.source.name, "融资测试源", "the public source name, without the editor's note");
  assert.ok(!body!.rows.some((r) => r.id === late));

  for (const headers of [{}, { cookie: "funding-previewer=no" }] as Array<Record<string, string>>) assert.equal((await daily(headers)).status, 401);
});

test("a withdrawn, summary-only, recategorised or corrected article, or one whose source left the editorial pool, hides its whole row until the next rebuild", async () => {
  const kept = await article("2025-04-01T01:00:00Z", `戊公司完成Pre-A轮融资-${T}`);
  const withdrawn = await article("2025-04-01T02:00:00Z", `己公司完成5亿元C轮融资-${T}`);
  const summaryOnly = await article("2025-04-01T03:00:00Z", `庚公司完成战略融资-${T}`);
  const recategorised = await article("2025-04-01T04:00:00Z", `辛公司完成种子轮融资-${T}`);
  const corrected = await article("2025-04-01T05:00:00Z", `壬公司完成A+轮融资-${T}`);
  await rebuildFundingRounds();
  const first = await daily();
  assert.equal(first.body!.count, 5);
  assert.equal(first.cacheControl, "private, no-cache", "checked at the origin on every request, never kept by a shared cache");
  assert.equal((await daily({ cookie: PREVIEWER, "if-none-match": first.etag! })).status, 304, "an unchanged answer revalidates");

  // No rebuild runs between these changes and the reads below.
  await setVisibility(withdrawn, { visibility: "withdrawn", reason: "撤回", version: 0 }, "test");
  await setVisibility(summaryOnly, { visibility: "summary-only", reason: "仅摘要", version: 0 }, "test");
  await overrideFields(recategorised, { fields: { category: "policy" }, reason: "改类别", version: 0 }, "test");
  await overrideFields(corrected, { fields: { title: `壬公司完成A+轮融资（更正）-${T}` }, reason: "更正标题", version: 0 }, "test");
  const after = await daily({ cookie: PREVIEWER, "if-none-match": first.etag! });
  assert.equal(after.status, 200, "the guarded answer has a new ETag");
  assert.deepEqual(after.body!.rows.map((r) => r.id), [kept]);
  assert.equal(after.body!.count, 1);
  assert.ok(!JSON.stringify(after.body).includes("5亿元"), "nothing the withdrawn article supplied is in the answer");
  assert.notEqual(after.etag, first.etag);

  await sql`UPDATE sources SET participation_mode = 'isolated' WHERE id = ${SOURCE}`;
  try {
    assertEmpty((await daily()).body, "a source isolated since the rebuild hides its rows");
  } finally {
    await sql`UPDATE sources SET participation_mode = 'editorial' WHERE id = ${SOURCE}`;
  }

  await rebuildFundingRounds();
  const rebuilt = await daily();
  assert.deepEqual(rebuilt.body!.rows.map((r) => r.id), [corrected, kept], "the rebuild takes the correction and leaves out the rest");
  assert.equal(rebuilt.body!.rows[0]!.title, `壬公司完成A+轮融资（更正）-${T}`);
});

test("a rebuild that fails leaves the previous table, and two rebuilds at once leave one copy", async () => {
  const before = await article("2025-05-01T01:00:00Z", `癸公司完成A轮融资-${T}`);
  await rebuildFundingRounds();
  const previous = (await daily()).body;
  await article("2025-05-01T02:00:00Z", `子公司完成B轮融资-${T}`);
  await sql.unsafe(`CREATE FUNCTION fail_funding_${T}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'rebuild broke'; END $$`);
  await sql.unsafe(`CREATE TRIGGER fail_funding_${T} BEFORE INSERT ON funding_round_articles FOR EACH ROW EXECUTE FUNCTION fail_funding_${T}()`);
  try {
    await assert.rejects(rebuildFundingRounds(), /rebuild broke/);
  } finally {
    await sql.unsafe(`DROP TRIGGER fail_funding_${T} ON funding_round_articles`);
    await sql.unsafe(`DROP FUNCTION fail_funding_${T}()`);
  }
  assert.deepEqual((await daily()).body, previous, "readers keep the previous table");
  assert.deepEqual(previous!.rows.map((r) => r.id), [before]);

  await Promise.all([rebuildFundingRounds(), rebuildFundingRounds(), rebuildFundingRounds()]);
  assert.equal((await daily()).body!.count, 2);
});

test("no preview address reaches the sitemap or IndexNow", async () => {
  await article("2025-06-01T01:00:00Z", `丑公司完成天使轮融资-${T}`);
  await rebuildFundingRounds();
  assert.equal((await daily()).body!.count, 1);
  const sitemap = await app.inject({ method: "GET", url: "/sitemap.xml" });
  const parts = [sitemap.body, ...await Promise.all([...sitemap.body.matchAll(/<loc>[^<]*?(\/sitemaps\/[^<]+)<\/loc>/g)].map(async ([, path]) => (await app.inject({ method: "GET", url: path! })).body))];
  for (const text of parts) assert.doesNotMatch(text, /\/preview\/|\/api\/funding/);
  // IndexNow notifies exactly the discovery entries (operations/indexnow.ts).
  assert.deepEqual((await loadDiscoveryEntries()).filter((e) => /^\/preview\/|^\/api\/funding/.test(e.loc)), []);
});

test("an imported article without a source date is not a row and does not stop the rebuild; a dated import keeps its source day", async () => {
  /** A historical import (publishArticle's releasedAt), found on `found`; `published` is its source date, if it has one. */
  async function imported(title: string, found: string, published: string | null): Promise<string> {
    n += 1;
    const { articleId } = await upsertMaterial({
      sourceId: SOURCE, url: `https://example.com/funding-${T}-${n}`, title, bodyText: "正文", bodyHtml: "<p>正文</p>", bodyStatus: "ok", via: "fetch",
      publishedAt: published ? new Date(published) : null, discoveredAt: new Date(found),
    });
    await sql`INSERT INTO analyses (article_id, input_revision, origin, relevance, category, title_zh, summary_zh, reason_zh, score, selected)
              VALUES (${articleId}, 1, 'rule', 'pass', 'funding', ${title}, ${`${title}的摘要`}, '理由', 60, false)`;
    await publishArticle(articleId, { releasedAt: new Date(found) });
    return articleId;
  }
  const dated = await imported(`寅公司完成B轮融资-${T}`, "2025-07-03T02:00:00Z", "2025-07-01T02:00:00Z");
  const undated = await imported(`卯公司完成A轮融资-${T}`, "2025-07-05T02:00:00Z", null);
  const [publication] = await sql<{ visibility: string; eligible: boolean; published_at: Date | null }[]>`
    SELECT visibility, eligible, published_at FROM publications WHERE article_id = ${undated}`;
  assert.deepEqual(publication, { visibility: "public", eligible: true, published_at: null }, "the undated import is public and listed, so it reaches the rebuild's input query");

  await rebuildFundingRounds();
  const { body } = await daily();
  assert.equal(body!.day, "2025-07-01", "dated by its source, not by when it was found");
  assert.deepEqual(body!.rows.map((r) => r.id), [dated]);
});
