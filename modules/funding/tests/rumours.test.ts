import "../../../tests/setup.ts";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { setVisibility } from "@aihot/backend/admin/content";
import { upsertMaterial } from "@aihot/backend/content/materials";
import { closeDb, sql } from "@aihot/backend/db";
import { stopBoss } from "@aihot/backend/jobs/queue";
import { defineServerModule, installModules } from "@aihot/backend/modules";
import { publishArticle } from "@aihot/backend/publication/publish";
import { buildApp } from "../../../apps/api/src/app.ts";
import { rebuildFundingRounds } from "../backend/rounds.ts";
import type { FundingWindow } from "../contract.ts";
import funding from "../server.ts";

const cookie = "funding-rumours-preview=yes";
const publishers = ["虚构创投报（第1页）", "虚构创投报（第2页）", "虚构商业报"];
installModules([funding, defineServerModule({
  name: "previewers",
  preview: async (value) => value === cookie ? { name: "Previewer", actor: "test:previewer" } : null,
})]);
const app = await buildApp();
before(async () => {
  for (const [index, name] of publishers.entries()) {
    await sql`INSERT INTO sources (id, name, kind, tier, participation_mode, next_fetch_at)
              VALUES (${`funding-rumours-${index}`}, ${name}, 'rss', 'T2', 'editorial', '2100-01-01')`;
  }
});
after(async () => {
  await app.close();
  await stopBoss();
  await closeDb();
});

let nextId = 0;
async function publish(title: string, at: string, source = 0, summary = "虚构摘要") {
  const { articleId } = await upsertMaterial({
    sourceId: `funding-rumours-${source}`, url: `https://example.com/funding-rumours/${nextId++}`,
    title, bodyText: "正文", bodyHtml: "<p>正文</p>", bodyStatus: "ok", via: "fetch",
    publishedAt: new Date(at), discoveredAt: new Date(at),
  });
  await sql`INSERT INTO analyses (article_id, input_revision, origin, relevance, category, title_zh, summary_zh, reason_zh, score, selected)
            VALUES (${articleId}, 1, 'rule', 'pass', 'funding', ${title}, ${summary}, '理由', 60, false)`;
  await publishArticle(articleId);
  return articleId;
}

function get(path: string, etag?: string) {
  return app.inject({ url: `/api/funding/${path}`, headers: { cookie, ...(etag ? { "if-none-match": etag } : {}) } });
}

async function window(path: string) {
  const response = await get(path);
  assert.equal(response.statusCode, 200, response.body);
  return response.json<FundingWindow>();
}

test("a rumour-only window is populated and groups same-day reports by folded publisher", async () => {
  const title = "砚溪智造洽谈A轮融资";
  const id = await publish(title, "2025-01-02T16:00:00Z");
  await publish("砚溪智造正在洽谈A轮融资", "2025-01-03T01:00:00Z", 1);
  await publish("砚溪智造正洽谈A轮融资", "2025-01-03T02:00:00Z", 2);
  await rebuildFundingRounds();

  const answer = await window("daily?key=2025-01-03");
  assert.deepEqual(answer.rumours, [{ id, title, disclosedOn: "2025-01-03", publishers: ["虚构创投报", "虚构商业报"], confirmation: null }]);
  assert.equal(answer.day, "2025-01-03");
  assert.equal(answer.count, 0);
  assert.deepEqual(answer.rows, []);
  assert.deepEqual(answer.availableKeys, ["2025-01-03"]);
  assert.equal((await get("daily?key=2025-01-02")).statusCode, 404);
  for (const [kind, key] of [["daily", "2025-01-03"], ["weekly", "2025-W01"], ["monthly", "2025-01"]]) {
    const latest = await window(kind!);
    assert.equal(latest.window.key, key);
    assert.deepEqual(latest.availableKeys, [key]);
    assert.deepEqual(latest.rumours, answer.rumours);
    assert.equal(latest.day, "2025-01-03");
  }
});
