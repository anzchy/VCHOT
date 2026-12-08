import "../../../tests/setup.ts";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { closeDb, sql } from "@aihot/backend/db";
import { upsertMaterial } from "@aihot/backend/content/materials";
import { stopBoss } from "@aihot/backend/jobs/queue";
import { defineServerModule, installModules } from "@aihot/backend/modules";
import { publishArticle } from "@aihot/backend/publication/publish";
import { buildApp } from "../../../apps/api/src/app.ts";
import { rebuildFundingRounds } from "../backend/rounds.ts";
import type { FundingWindow } from "../contract.ts";
import funding from "../server.ts";

const COOKIE = "funding-fields-preview=yes";
const SOURCE_NAMES = ["虚构创投报（投融资 第 1 页）", "虚构创投报（投融资 第 2 页）", "虚构商业报"];
installModules([funding, defineServerModule({
  name: "fields-previewers",
  preview: async (cookie) => cookie === COOKIE ? { name: "Previewer", actor: "test:previewer" } : null,
})]);
const app = await buildApp();

before(async () => {
  for (const [index, name] of SOURCE_NAMES.entries()) {
    await sql`INSERT INTO sources (id, name, kind, tier, participation_mode, next_fetch_at)
              VALUES (${`funding-fields-${index}`}, ${name}, 'rss', 'T2', 'editorial', '2100-01-01')`;
  }
});
after(async () => {
  await app.close();
  await stopBoss();
  await closeDb();
});

interface Fixture {
  title: string;
  at: string;
  summary?: string;
  source?: number;
  tags?: string[];
  composite?: boolean;
  publicationTime?: string;
  discoveredAt?: string;
}

let nextId = 0;
async function prepare({ title, at, summary = "本篇为虚构融资披露。", source = 0, tags = [], composite, publicationTime, discoveredAt }: Fixture) {
  const { articleId } = await upsertMaterial({
    sourceId: `funding-fields-${source}`, url: `https://example.com/funding-fields/${nextId++}`,
    title, bodyText: "虚构正文", bodyHtml: "<p>虚构正文</p>", bodyStatus: "ok", via: "fetch",
    publishedAt: new Date(at), discoveredAt: new Date(discoveredAt ?? at), ...(publicationTime ? { publicationTime } : {}),
  });
  await sql`INSERT INTO analyses (article_id, input_revision, origin, relevance, category, title_zh, summary_zh, reason_zh, score, selected, tags, output)
            VALUES (${articleId}, 1, 'rule', 'pass', 'funding', ${title}, ${summary}, '虚构理由', 60, false, ${tags},
                    ${sql.json(composite ? { scope: "composite" } : {})})`;
  return articleId;
}

async function publish(input: Fixture) {
  const articleId = await prepare(input);
  await publishArticle(articleId);
  return articleId;
}

async function daily(): Promise<FundingWindow> {
  const response = await app.inject({ url: "/api/funding/daily", headers: { cookie: COOKIE } });
  assert.equal(response.statusCode, 200);
  return response.json();
}

test("a later amount can replace a less precise amount but cannot downgrade it or cross currencies", async () => {
  const at = (day: number) => `2025-08-0${day}T02:00:00Z`;
  await publish({ at: at(1), title: "玄湾完成数亿元A轮融资" });
  await publish({ at: at(2), title: "玄湾完成约 1 亿元A轮融资" });
  await publish({ at: at(3), title: "玄湾完成 ２ 亿元A轮融资" });
  await publish({ at: at(4), title: "玄湾完成约 3 亿元A轮融资" });
  await publish({ at: at(1), title: "青溪完成约 1 亿美金A轮融资" });
  await publish({ at: at(2), title: "青溪完成2亿元A轮融资" });
  await publish({ at: at(1), title: "石涧完成新一轮融资", summary: "投后估值达3亿元。" });
  await rebuildFundingRounds();
  const rows = new Map((await daily()).rows.map((row) => [row.company, row]));
  assert.equal(rows.get("玄湾")?.amount, "２ 亿元");
  assert.equal(rows.get("玄湾")?.amountTier, "exact");
  assert.equal(rows.get("青溪")?.amount, "约 1 亿美金");
  assert.equal(rows.get("青溪")?.amountTier, "approximate");
  assert.equal(rows.get("石涧")?.amount, null);
});

test("same-tier amount disputes keep the earliest amount and attribute each version to its publisher", async () => {
  const at = (hour: number) => `2025-09-01T0${hour}:00:00Z`;
  const first = await publish({ at: at(1), title: "霁川完成2亿元B轮融资" });
  const same = await publish({ at: at(2), title: "霁川获2亿B轮融资", source: 1 });
  const other = await publish({ at: at(3), title: "霁川完成3亿元B轮融资", source: 2 });
  await publish({ at: at(4), title: "霁川完成4亿美元B轮融资", source: 2 });
  await publish({ at: at(1), title: "海屿完成约1亿元B轮融资" });
  await publish({ at: at(2), title: "海屿完成近2亿元B轮融资", source: 2 });
  await publish({ at: at(3), title: "海屿完成2亿元B轮融资", source: 2 });
  await publish({ at: at(1), title: "江汀完成数亿元B轮融资" });
  await publish({ at: at(2), title: "江汀完成亿元级B轮融资", source: 2 });
  await rebuildFundingRounds();

  const rows = new Map((await daily()).rows.map((row) => [row.company, row]));
  assert.equal(rows.get("霁川")?.amount, "2亿元");
  assert.deepEqual(rows.get("霁川")?.amountDisclosures, [
    { articleId: first, publisher: "虚构创投报", amount: "2亿元" },
    { articleId: same, publisher: "虚构创投报", amount: "2亿" },
    { articleId: other, publisher: "虚构商业报", amount: "3亿元" },
  ]);
  assert.deepEqual(rows.get("海屿")?.amountDisclosures, [], "upgrading to exact clears lower-tier disagreements");
  assert.deepEqual(rows.get("江汀")?.amountDisclosures, [], "vague wording does not establish different concrete amounts");
});

test("joint announcements disclose only an amount explicitly assigned to the last round", async () => {
  const at = "2025-10-01T02:00:00Z";
  await publish({ at, title: "云岬完成A+/A++轮融资合计5亿元", summary: "A+轮融资2亿元。两轮合计5亿元。" });
  await publish({ at, title: "云浦完成A+/A++轮融资合计5亿元", summary: "A+轮融资2亿元。A++轮融资 3 亿元。" });
  await publish({ at, title: "云台完成2亿元A轮融资", summary: "此前完成天使轮融资。" });
  await publish({ at, title: "云栖完成3亿元A轮融资", summary: "云栖连续完成两轮融资，累计3亿元。" });
  await rebuildFundingRounds();
  const amounts = Object.fromEntries((await daily()).rows.map(({ company, amount }) => [company, amount]));
  assert.deepEqual(amounts, { 云岬: null, 云浦: "3 亿元", 云台: "2亿元", 云栖: null });
});
