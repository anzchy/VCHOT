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

test("a manual rebuild shows each public funding article of the newest Beijing day as one row, to previewers only", async () => {
  // 2025-03-01 23:30 Beijing is still 15:30 UTC on 03-01; 2025-03-02 00:30 Beijing is 16:30 UTC on 03-01.
  const late = await article("2025-03-01T15:30:00Z", `甲公司完成A轮融资-${T}`);
  const early = await article("2025-03-01T16:30:00Z", `乙公司完成天使轮融资-${T}`);
  const later = await article("2025-03-02T02:00:00Z", `丙公司完成B轮融资-${T}`);
  await article("2025-03-02T03:00:00Z", `丁部门发布政策-${T}`, "policy");

  assert.deepEqual((await daily()).body, { day: null, count: 0, rows: [] }, "nothing shows before the first rebuild");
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

  for (const headers of [{}, { cookie: "funding-previewer=no" }]) assert.equal((await daily(headers)).status, 401);
});
