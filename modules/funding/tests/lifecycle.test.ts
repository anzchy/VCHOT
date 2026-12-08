import "../../../tests/setup.ts";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { setTimeout } from "node:timers/promises";
import { closeDb, sql } from "@aihot/backend/db";
import { defineServerModule, installModules } from "@aihot/backend/modules";
import { upsertMaterial } from "@aihot/backend/content/materials";
import { getBoss, stopBoss, workModuleQueues } from "@aihot/backend/jobs/queue";
import { publishArticle } from "@aihot/backend/publication/publish";
import { buildApp } from "../../../apps/api/src/app.ts";
import funding from "../server.ts";
import type { FundingDaily } from "../contract.ts";

const PREVIEWER = "funding-lifecycle-previewer=yes";
installModules([funding, defineServerModule({
  name: "previewers",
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

test("the first publication schedules a rebuild that appears in the funding preview", async () => {
  const sourceId = "test-funding-lifecycle";
  const title = "虚构样本甲公司完成天使轮融资";
  const at = new Date("2025-07-01T01:00:00Z");
  await sql`INSERT INTO sources (id, name, kind, tier, participation_mode, next_fetch_at)
            VALUES (${sourceId}, '虚构融资信源', 'rss', 'T2', 'editorial', '2100-01-01')`;
  const { articleId } = await upsertMaterial({
    sourceId, url: "https://example.test/funding-lifecycle/first", title,
    bodyText: "虚构正文", bodyStatus: "ok", via: "fetch", publishedAt: at, discoveredAt: at,
  });
  await sql`INSERT INTO analyses (article_id, input_revision, origin, relevance, category, title_zh, summary_zh, score, selected)
            VALUES (${articleId}, 1, 'rule', 'pass', 'funding', ${title}, '虚构摘要', 60, false)`;

  await publishArticle(articleId);
  assert.equal((await readDaily()).count, 0, "publication returns before the derived table is rebuilt");
  const boss = await getBoss();
  assert.ok(await boss.getQueue("funding.rebuild"), "first publication makes funding rebuild work available");
  await workModuleQueues(boss);

  const deadline = Date.now() + 12_000;
  let daily = await readDaily();
  while (daily.count === 0 && Date.now() < deadline) {
    await setTimeout(50);
    daily = await readDaily();
  }
  assert.equal(daily.day, "2025-07-01");
  assert.deepEqual(daily.rows.map((row) => [row.id, row.title]), [[articleId, title]]);
});
