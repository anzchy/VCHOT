import "../../../tests/setup.ts";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { load } from "cheerio";
import { createServer as createViteServer } from "vite";
import { closeDb, sql } from "@aihot/backend/db";
import { setVisibility } from "@aihot/backend/admin/content";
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

async function daily(key?: string): Promise<FundingWindow> {
  const response = await app.inject({ url: key ? `/api/funding/daily?key=${key}` : "/api/funding/daily", headers: { cookie: COOKIE } });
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

test("only later Beijing dates that add investors or improve the amount mark a supplement", async () => {
  const at = "2025-11-01T15:00:00Z";
  await publish({ at, title: "云峤完成B轮融资", summary: "由云杉资本领投，洲台顾问担任财务顾问。" });
  await publish({ at: "2025-11-01T15:30:00Z", title: "云峤完成2亿元B轮融资", summary: "本轮新增投资方包括云杉资本、北岭创投。" });
  const late = await publish({
    at: "2025-11-01T16:00:00Z", title: "云峤完成B轮融资", source: 2,
    summary: "此前由旧湾资本领投，本轮由南汀基金跟投。",
  });
  await publish({ at: "2025-11-03T02:00:00Z", title: "云峤完成约3亿元B轮融资", summary: "本轮由云杉资本跟投。" });
  await publish({ at, title: "云泽完成新一轮融资" });
  await publish({ at: "2025-11-01T15:30:00Z", title: "云泽完成3亿元新一轮融资", summary: "北岭创投跟投。" });
  await publish({ at, title: "云岑获数亿元C轮融资" });
  await publish({ at: "2025-11-03T02:00:00Z", title: "云岑获2亿元C轮融资" });
  await publish({ at, title: "云峪完成A+/A++轮融资", summary: "A+轮由旧湾资本领投。A++轮由南汀基金领投。" });
  await rebuildFundingRounds();

  const byCompany = async () => new Map((await daily()).rows.map((row) => [row.company, row]));
  const rows = await byCompany();
  assert.deepEqual(rows.get("云峤")?.investors, ["云杉资本", "北岭创投", "南汀基金"]);
  assert.equal(rows.get("云峤")?.supplementedOn, "2025-11-02", "the same UTC day crosses Beijing midnight");
  assert.equal(rows.get("云泽")?.amount, "3亿元");
  assert.deepEqual(rows.get("云泽")?.investors, ["北岭创投"]);
  assert.equal(rows.get("云泽")?.supplementedOn, null, "same-day additions get no marker");
  assert.deepEqual(rows.get("云岑")?.investors, []);
  assert.equal(rows.get("云岑")?.supplementedOn, "2025-11-03");
  assert.deepEqual(rows.get("云峪")?.investors, ["南汀基金"]);

  await setVisibility(late, { visibility: "withdrawn", reason: "撤回虚构补充披露", version: 0 }, "test");
  assert.equal((await byCompany()).has("云峤"), false, "a withdrawn supplement hides its whole round before rebuild");
  await rebuildFundingRounds();
  assert.deepEqual((await byCompany()).get("云峤")?.investors, ["云杉资本", "北岭创投"]);
  assert.equal((await byCompany()).get("云峤")?.supplementedOn, null);
});

test("each confirmed round joins every tagged sector once in taxonomy order", async () => {
  const at = "2025-12-01T02:00:00Z";
  await publish({ at, title: "苍湾完成A轮融资", tags: ["具身智能", "A轮", "红杉中国", "半导体"] });
  await publish({
    at: "2025-12-01T03:00:00Z", title: "苍湾获A轮融资", source: 2,
    tags: ["半导体", "B轮", "人工智能", "融资"],
  });
  await publish({ at, title: "青湾完成B轮融资", tags: ["红杉中国", "B轮"] });
  await rebuildFundingRounds();

  const rows = new Map((await daily()).rows.map((row) => [row.company, row]));
  assert.deepEqual(rows.get("苍湾")?.sectors, ["半导体", "人工智能", "具身智能"]);
  assert.deepEqual(rows.get("青湾")?.sectors, []);
});

test("a rumour links to the visible last round with fields from its confirmed members only", async () => {
  const day = "2025-07-11";
  const rumour = await publish({ at: `${day}T02:00:00Z`, title: "鹭岑光学洽谈A++轮融资", tags: ["具身智能"] });
  const pending = await publish({ at: `${day}T03:00:00Z`, title: "群屿科技洽谈B轮融资" });
  await publish({
    at: "2025-07-12T01:00:00Z", title: "“南湾资本”完成对「群屿科技」的股权及B轮投资",
    summary: "群屿科技成立于2020年。B轮拟于5至10个工作日内完成融资。",
  });
  const first = await publish({
    at: "2025-07-12T02:00:00Z", title: "鹭岑光学完成A+/A++轮融资", tags: ["半导体"],
    summary: "A+轮融资8亿元。A++轮融资2亿元。",
  });
  const supplement = await publish({
    at: "2025-07-13T02:00:00Z", title: "鹭岑光学完成3亿元A++轮融资", source: 2,
    summary: "本轮由北岭创投跟投。", tags: ["人工智能"],
  });
  await rebuildFundingRounds();

  const links = async () => new Map((await daily(day)).rumours.map(({ id, confirmation }) => [id, confirmation]));
  const confirmation = { id: first, disclosedOn: "2025-07-12" };
  const target = await daily("2025-07-12");
  assert.equal(target.rows.length, 1);
  const row = target.rows[0]!;
  assert.deepEqual({
    id: row.id, roundKey: row.roundKey, amount: row.amount, amountTier: row.amountTier,
    investors: row.investors, sectors: row.sectors, supplementedOn: row.supplementedOn,
    amountDisclosures: row.amountDisclosures,
  }, {
    id: first, roundKey: "A++", amount: "2亿元", amountTier: "exact",
    investors: ["北岭创投"], sectors: ["半导体", "人工智能"], supplementedOn: "2025-07-13",
    amountDisclosures: [
      { articleId: first, publisher: "虚构创投报", amount: "2亿元" },
      { articleId: supplement, publisher: "虚构商业报", amount: "3亿元" },
    ],
  });
  assert.deepEqual(await links(), new Map([[rumour, confirmation], [pending, null]]));

  await setVisibility(supplement, { visibility: "withdrawn", reason: "撤回补充披露", version: 0 }, "test");
  assert.deepEqual((await daily("2025-07-12")).rows, []);
  assert.deepEqual(await links(), new Map([[rumour, null], [pending, null]]));

  await rebuildFundingRounds();
  const rebuilt = (await daily("2025-07-12")).rows[0]!;
  assert.equal(rebuilt.id, first);
  assert.equal(rebuilt.amount, "2亿元");
  assert.deepEqual(rebuilt.amountDisclosures, []);
  assert.deepEqual(rebuilt.investors, []);
  assert.deepEqual(rebuilt.sectors, ["半导体"]);
  assert.equal(rebuilt.supplementedOn, null);
  assert.deepEqual(await links(), new Map([[rumour, confirmation], [pending, null]]));
});

test("the preview HTML shows guarded amounts, investors, sectors and their confirmation sources", async () => {
  const first = await publish({
    at: "2026-01-01T03:00:00Z", title: "灯涧完成A轮融资", tags: ["人工智能"],
    summary: "灯涧开发工业检测工具。",
  });
  const late = await publish({
    at: "2026-01-02T03:00:00Z", title: "灯涧完成2亿元A轮融资", source: 1,
    summary: "由暮湾创投领投。", tags: ["半导体"],
  });
  const conflicting = await publish({ at: "2026-01-03T03:00:00Z", title: "灯涧完成3亿元A轮融资", source: 2 });
  await publish({ at: "2026-01-01T03:00:00Z", title: "汀石完成B轮融资" });
  await rebuildFundingRounds();

  process.env.API_BASE_URL = await app.listen({ host: "127.0.0.1", port: 0 });
  const web = await createViteServer({
    root: fileURLToPath(new URL("../../../apps/web/", import.meta.url)),
    cacheDir: join(tmpdir(), "funding-vite"),
    envDir: false,
    server: { host: "127.0.0.1", port: 0, hmr: false, watch: null },
  });
  try {
    await web.listen();
    const origin = new URL(web.resolvedUrls!.local[0]!).origin;
    const page = async () => {
      const response = await fetch(`${origin}/daily`, { headers: { cookie: COOKIE } });
      assert.equal(response.status, 200);
      return load(await response.text());
    };

    const $ = await page();
    assert.deepEqual($("main th").map((_, th) => $(th).text()).get(),
      ["项目", "业务简述", "轮次", "赛道", "日期", "金额", "投资方", "来源"]);
    const row = $(`main a[href="/items/${first}"]`).closest("tr");
    assert.match(row.text(), /工业检测工具/);
    assert.match(row.text(), /半导体.*人工智能/);
    assert.match(row.text(), /补充于 01-02/);
    assert.match(row.text(), /暮湾创投/);
    assert.deepEqual(row.find("summary").map((_, summary) => $(summary).text()).get(), ["多源口径不一", "2 家报道"]);
    assert.equal(row.find(`details a[href="/items/${late}"]`).text(), "虚构创投报 · 2亿元");
    assert.equal(row.find(`details a[href="/items/${conflicting}"]`).text(), "虚构商业报 · 3亿元");
    const blank = $("main tr").filter((_, tr) => $(tr).text().includes("汀石"));
    assert.match(blank.text(), /未披露/);
    assert.ok(blank.find("td").toArray().some((td) => $(td).text() === "—"));

    await setVisibility(late, { visibility: "withdrawn", reason: "撤回虚构披露", version: 0 }, "test");
    const hidden = await page();
    assert.doesNotMatch(hidden("main").text(), /灯涧|2亿元|暮湾创投/);
    await rebuildFundingRounds();
    const rebuilt = await page();
    assert.match(rebuilt(`main a[href="/items/${first}"]`).closest("tr").text(), /3亿元/);
    assert.doesNotMatch(rebuilt('main table, main ul[aria-label="融资轮次"]').text(), /2亿元|暮湾创投|多源口径不一|半导体/);
  } finally {
    await web.close();
  }
});

test("ranges, joint totals and tentative investors do not become confirmed fields", async () => {
  const at = "2026-02-01T02:00:00Z";
  await publish({ at, title: "桐湾完成约2至3亿元A轮融资" });
  await publish({ at, title: "石溪完成2亿元至3亿元B轮融资" });
  await publish({ at, title: "远岬完成A+/A++轮融资", summary: "本次两轮融资5亿元，投资方包括南汀基金。" });
  await publish({ at, title: "栖峰完成B轮融资", summary: "本轮拟由北岭资本追加投资，已由松湾资本领投。" });
  await rebuildFundingRounds();
  const rows = new Map((await daily()).rows.map((row) => [row.company, row]));
  assert.equal(rows.get("桐湾")?.amount, null);
  assert.equal(rows.get("石溪")?.amount, null);
  assert.equal(rows.get("远岬")?.amount, null);
  assert.deepEqual(rows.get("远岬")?.investors, []);
  assert.deepEqual(rows.get("栖峰")?.investors, ["松湾资本"]);
});

test("计划 inside a quoted company name does not make the round's amount a plan", async () => {
  const at = "2026-02-02T02:00:00Z";
  await publish({ at, title: "汀岸负责人创业公司“千帆计划”完成超亿元天使轮融资",
    summary: "汀岸负责人创业的具身智能公司“千帆计划”完成超亿元天使轮融资，投资方包括松湾资本、北岭资本。" });
  await publish({ at, title: "“云帆计划”完成A轮融资", summary: "“云帆计划”完成A轮融资，投后估值超10亿元。" });
  await publish({ at, title: "栖湾科技完成A轮融资", summary: "栖湾科技完成A轮融资，公司计划超亿元扩产。" });
  await rebuildFundingRounds();
  const rows = new Map((await daily()).rows.map((row) => [row.company, row]));
  assert.equal(rows.get("千帆计划")?.amount, "超亿元");
  assert.deepEqual(rows.get("千帆计划")?.investors, ["松湾资本", "北岭资本"]);
  assert.equal(rows.get("云帆计划")?.amount, null);
  assert.equal(rows.get("栖湾科技")?.amount, null);
});

test("Chinese amounts keep their full original spelling and the correct precision", async () => {
  const at = "2026-02-02T02:00:00Z";
  const cases = [
    ["青晶完成超六千万元A轮融资", "超六千万元", "approximate"],
    ["青源完成近一亿元A轮融资", "近一亿元", "approximate"],
    ["青原完成三亿元A轮融资", "三亿元", "exact"],
    ["青禾完成五千万元A轮融资", "五千万元", "exact"],
    ["青澜完成两三亿元A轮融资", null, null],
    ["青峰完成千万元A轮融资", "千万元", "fuzzy"],
    ["青石完成约6千万元A轮融资", "约6千万元", "approximate"],
    ["青柏完成超六 千万元A轮融资", "超六 千万元", "approximate"],
    ["青溪完成半亿元A轮融资", null, null],
    ["青桦完成一千二万元A轮融资", null, null],
    ["青枝完成一千零二万元A轮融资", "一千零二万元", "exact"],
  ] as const;
  const ids = await Promise.all(cases.map(([title]) => publish({ at, title })));
  const approx = await publish({ at: "2026-02-03T02:00:00Z", title: "青源完成近二亿元A轮融资", source: 2 });
  await publish({ at: "2026-02-03T02:00:00Z", title: "青原完成3亿元A轮融资", source: 2 });
  await rebuildFundingRounds();

  const rows = new Map((await daily()).rows.map((row) => [row.id, row]));
  assert.deepEqual(rows.get(ids[2]!)?.amountDisclosures, [], "三亿元 and 3亿元 describe the same value");
  for (const [[title, amount, tier], id] of cases.map((item, index) => [item, ids[index]!] as const)) {
    assert.deepEqual([rows.get(id)?.amount, rows.get(id)?.amountTier], [amount, tier], title);
  }
  assert.deepEqual(rows.get(ids[1]!)?.amountDisclosures.map(({ articleId, amount }) => [articleId, amount]), [
    [ids[1], "近一亿元"], [approx, "近二亿元"],
  ]);
});

test("amount ranges stay empty across unit, currency and qualifier spellings", async () => {
  const at = "2026-02-04T02:00:00Z";
  const cases = [
    ["松庭完成2千万至3千万元B轮融资", null],
    ["松枝完成数千万至1亿元B轮融资", null],
    ["松林完成2亿元人民币至3亿元人民币B轮融资", null],
    ["松青完成2亿至约3亿元B轮融资", null],
    ["松岭完成1亿至数亿元B轮融资", null],
    ["松露完成B轮融资2亿元 - 3亿元", null],
    ["松石完成2亿元人民币B轮融资，资金至今已到账", "2亿元人民币"],
    ["松原完成B轮融资3千万元到位", "3千万元"],
  ] as const;
  const ids = await Promise.all(cases.map(([title]) => publish({ at, title })));
  await rebuildFundingRounds();

  const rows = new Map((await daily()).rows.map((row) => [row.id, row]));
  for (const [index, [title, expected]] of cases.entries()) assert.equal(rows.get(ids[index]!)?.amount, expected, title);
});

test("an investor list needs an explicit invitation to names or a stated investor role", async () => {
  const at = "2026-02-05T02:00:00Z";
  const cases = [
    ["蓝亭", "投资方来自北京、上海、广州、无锡和香港。", []],
    ["蓝波", "投资方未披露。", []],
    ["蓝帆", "本轮引入顶尖科学家。", []],
    ["蓝景", "投资方有待确认。", []],
    ["蓝泉", "本轮新增投资方包括上海国投、合肥产投。", ["上海国投", "合肥产投"]],
    ["蓝屿", "本轮引入华宝新能作为产业投资方。", ["华宝新能"]],
    ["蓝谷", "投资方为上海国投。", ["上海国投"]],
    ["蓝川", "本轮引入新加坡投资机构 OCTAVE Capital 及国元创新。", ["OCTAVE Capital", "国元创新"]],
  ] as const;
  const ids = await Promise.all(cases.map(([company, summary]) => publish({ at, title: `${company}完成A轮融资`, summary })));
  await rebuildFundingRounds();

  const rows = new Map((await daily()).rows.map((row) => [row.id, row]));
  for (const [index, [, summary, expected]] of cases.entries()) assert.deepEqual(rows.get(ids[index]!)?.investors, expected, summary);
});

test("places and generic capital are omitted without dropping names that contain them", async () => {
  const at = "2026-02-06T02:00:00Z";
  const cases = [
    ["河庭", "上海、南京、合肥等地方国资平台跟投。", []],
    ["河山", "杭州、宁波两地产业基金参与，合肥、苏州等地国资出资。", []],
    ["河谷", "多方参与，由中金资本旗下基金领投，省市区三级基金、社会资本跟投。", []],
    ["河岸", "上海国投、合肥产投、南京创投基金等共同投资。", ["上海国投", "合肥产投", "南京创投基金"]],
    ["河桥", "由中金资本旗下远河基金领投，元禾原点和国元创新跟投。", ["元禾原点", "国元创新"]],
    ["河湾", "由国家产业投资基金二期领投，省市区三级基金、沐曦股份等联合投资。", ["国家产业投资基金二期", "沐曦股份"]],
  ] as const;
  const ids = await Promise.all(cases.map(([company, summary]) => publish({ at, title: `${company}完成A轮融资`, summary })));
  await rebuildFundingRounds();
  const rows = new Map((await daily()).rows.map((row) => [row.id, row]));
  for (const [index, [, summary, expected]] of cases.entries()) assert.deepEqual(rows.get(ids[index]!)?.investors, expected, summary);
});

test("company completion verbs do not turn the financing company into an investor", async () => {
  const at = "2026-02-07T02:00:00Z";
  const cases = [
    ["星桥", "星桥获战略投资。", []],
    ["星溪", "星溪官宣战略投资，金额未披露。", []],
    ["星亭", "星亭完成首期出资。", []],
    ["星原", "星原获战略投资，本轮由金获资本参与。", ["金获资本"]],
    ["星港", "星港官宣战略投资，投资方包括合肥产投。", ["合肥产投"]],
  ] as const;
  const ids = await Promise.all(cases.map(([company, summary]) => publish({ at, title: `${company}完成战略融资`, summary })));
  await rebuildFundingRounds();
  const rows = new Map((await daily()).rows.map((row) => [row.id, row]));
  for (const [index, [, summary, expected]] of cases.entries()) assert.deepEqual(rows.get(ids[index]!)?.investors, expected, summary);
});

test("investors joined by 联合 can be separated while an organization named 联合 stays intact", async () => {
  const at = "2026-02-08T02:00:00Z";
  const main = await publish({
    at, title: "枫庭完成A轮融资",
    summary: "由上海国投联合深创投共同领投，金沙江联合资本、浙大启真创投联合跟投。",
  });
  const unsure = await publish({
    at, title: "枫原完成A轮融资", summary: "由丙丁联合戊己跟投，上海联合投资跟投。",
  });
  await rebuildFundingRounds();
  const rows = new Map((await daily()).rows.map((row) => [row.id, row]));
  assert.deepEqual(rows.get(main)?.investors, ["上海国投", "深创投", "金沙江联合资本", "浙大启真创投"]);
  assert.deepEqual(rows.get(unsure)?.investors, ["上海联合投资"]);
});

test("a different cumulative total cannot erase the disclosed amount", async () => {
  const at = "2026-02-09T02:00:00Z";
  const cases = [
    ["澄湖", "澄湖累计融资21亿元。", "1亿元"],
    ["澄海", "澄海累计融资1亿2000万元。", "1亿元"],
    ["澄湾", "澄湾累计融资1亿元。", null],
  ] as const;
  const ids = await Promise.all(cases.map(([company, summary]) => publish({ at, title: `${company}完成1亿元A轮融资`, summary })));
  await rebuildFundingRounds();
  const rows = new Map((await daily()).rows.map((row) => [row.id, row]));
  for (const [index, [, summary, expected]] of cases.entries()) assert.equal(rows.get(ids[index]!)?.amount, expected, summary);
});

test("audit amount headlines require a complete disclosure, never an endpoint or a fragment", async () => {
  const exact = [
    "一点五亿元", "1.5亿元", "两千万美元", "二千万美元", "一亿五千万元", "一亿五千万人民币",
    "十亿元", "一百万美元", "三千五百万元", "5千万元", "5 千万元", "5000 万元", "1.5 亿美元",
    "１亿元", "1亿元人民币", "1个亿", "一个亿", "1亿 5000万元", "三亿元", "五千万元",
  ];
  const approximate = ["上千万元", "过亿元", "近十亿元", "超过一亿元", "逾两亿元", "近亿元", "超亿元", "近一亿元", "超1亿元", "超六千万元", "近乎一亿元"];
  const fuzzy = ["数十亿元", "亿元级", "千万级", "亿级", "数百万美元"];
  const rejected = [
    "几千万元", "几亿元", "两亿多元", "1亿多元", "5000万元以上", "不低于1亿元", "不超过1亿元",
    "1.2亿-1.5亿元", "1亿元～2亿元", "1亿～2亿元", "一亿到两亿元", "一亿至二亿元", "1亿到2亿元",
    "1亿元至2亿元", "5000万到1亿元", "5000万-1亿元", "五千万至一亿元", "1亿-2亿美元", "数千万-1亿元",
    "1亿元 至 2亿元", "3亿至5亿人民币", "1~2亿元", "1-2亿元", "一到两亿元", "一至两亿元",
    "1到2亿元", "1至2亿元", "两三千万元", "三五千万元", "七八亿元", "1、2亿元", "1或2亿元",
    "一两亿元", "两三亿元", "十几亿元", "几十亿元", "1亿元5000万元", "1亿元～几十亿元", "1亿多至2亿元",
    "2千万至3千万元", "数千万至1亿元", "1亿元以下", "1亿元左右", "1亿元余", "不 超过1亿元", "1亿元 5000万元",
    "≥5000万元", "≤1亿元", "-1亿元", "~1亿元", "$1亿", "USD 1亿",
  ];
  const cases = [
    ...exact.map((amount) => [amount, amount, "exact"] as const),
    ...approximate.map((amount) => [amount, amount, "approximate"] as const),
    ...fuzzy.map((amount) => [amount, amount, "fuzzy"] as const),
    ...rejected.map((amount) => [amount, null, null] as const),
    ["百万美元", "百万美元", "fuzzy"], ["千万美元", "千万美元", "fuzzy"], ["亿元人民币", "亿元人民币", "fuzzy"],
  ] as const;
  const ids: string[] = [];
  for (const [index, [phrase]] of cases.entries()) {
    ids.push(await publish({ at: "2026-03-01T02:00:00Z", title: `云湾科技${index}完成${phrase}A轮融资` }));
  }
  await rebuildFundingRounds();
  const rows = new Map((await daily()).rows.map((row) => [row.id, row]));
  const failures = cases.flatMap(([phrase, amount, tier], i) => {
    const row = rows.get(ids[i]!);
    return row?.amount === amount && row?.amountTier === tier ? [] : [[phrase, [amount, tier], [row?.amount, row?.amountTier]]];
  });
  assert.deepEqual(failures, []);
});

test("audit amounts require a deal amount context and compare normalized cumulative values", async () => {
  const cases: Array<[string, string, string | null]> = [
    ["，金额1亿至2亿元", "", null],
    ["", "云湾科技完成A轮融资，融资金额1亿至2亿元。", null],
    ["", "云湾科技完成A轮融资，金额在一亿到两亿元之间。", null],
    ["", "云湾科技完成A轮融资，融资金额为一点五亿元。", "一点五亿元"],
    ["", "云湾科技完成A轮融资，融资金额为1.5亿元，其中1亿元为股权融资。", "1.5亿元"],
    ["", "云湾科技完成A轮融资，融资金额达2亿元，由红杉中国领投，此前完成1亿元天使轮。", "达2亿元"],
    ["", "云湾科技完成A轮融资，募资1亿元用于建设年产10亿元的工厂。", "1亿元"],
    ["", "云湾科技完成A轮融资，公司注册资本1亿元。", null],
    ["", "云湾科技完成A轮融资，公司获得10亿元授信。", null],
    ["", "云湾科技完成A轮融资，此轮融资金额1亿元，投后估值10亿元。", "1亿元"],
    ["，金额约1亿至2亿元", "", null],
    ["", "云湾科技完成A轮融资，金额超1亿元，红杉中国领投。", "超1亿元"],
    ["", "云湾科技完成A轮融资，金额约为一亿元。", "约为一亿元"],
    ["", "云湾科技完成A轮融资，金额为1亿元至1.5亿元之间。", null],
    ["", "云湾科技完成A轮融资，融资额从1亿元到2亿元不等。", null],
    ["", "云湾科技完成A轮融资，融资1亿元，较上一轮的2亿元下降。", "1亿元"],
    ["", "云湾科技完成A轮融资，其中领投方出资1亿元。", null],
    ["", "云湾科技完成A轮融资，首期到账5000万元。", null],
    ["", "云湾科技完成A轮融资，红杉中国出资5000万元领投。", null],
    ["", "云湾科技完成A轮融资，融资金额2亿元，至3亿元。", null],
    ["1亿元", "云湾科技累计融资一亿元。", null],
    ["1亿元", "云湾科技累计融资21亿元。", "1亿元"],
    ["1亿元", "云湾科技累计融资1亿2000万元。", "1亿元"],
    ["1亿元", "云湾科技累计融资1亿元。", null],
    ["1亿元", "云湾科技累计融资1亿美元。", "1亿元"],
    ["1亿元| － 产品研发进展", "", "1亿元"],
    ["1亿美元", "公司累计融资超3亿美元。", "1亿美元"],
    ["", "云湾科技近日完成A轮融资，金额为数千万元人民币，由经纬创投独家投资。", "数千万元人民币"],
    ["", "云湾科技完成A轮融资，募集资金1.5亿元，由某某资本领投，员工持股平台参与。", "1.5亿元"],
    ["", "云湾科技完成A轮融资，本轮融资后估值达20亿元。", null],
    ["", "云湾科技完成A轮融资，公司年营收超5000万元，红杉中国领投。", null],
    ["", "云湾科技获得A轮融资，该轮融资由政府引导基金参与，公司今年计划投资2亿元建设新工厂。", null],
    ["|multi", "云湾科技完成A轮及A+轮融资，合计2亿元。", null],
    ["", "云湾科技宣布完成A轮融资，融资金额为1亿元，由红杉中国领投，高瓴跟投。", "1亿元"],
    ["", "云湾科技完成数亿元A轮融资，北京市人工智能产业投资基金、多家知名机构参与。", "数亿元"],
    ["5000万元|获", "云湾科技获5000万元A轮融资，此次融资由红杉中国领投，3亿元B轮正在洽谈。", "5000万元"],
  ];
  const ids: string[] = [];
  for (const [index, [wording, summary]] of cases.entries()) {
    const company = `云湾实业${index}`;
    const [text, tail] = wording.split("|");
    const verb = tail === "获" ? "获" : "完成";
    const stage = tail === "multi" ? "A轮及A+轮融资" : "A轮融资";
    const title = text?.startsWith("，")
      ? `${company}${verb}${stage}${text}`
      : `${company}${verb}${text ?? ""}${stage}${tail?.startsWith(" ") ? tail : ""}`;
    ids.push(await publish({ at: "2026-03-02T02:00:00Z", title, summary: summary ? summary.replaceAll("云湾科技", company) : undefined }));
  }
  await rebuildFundingRounds();
  const rows = new Map((await daily()).rows.map((row) => [row.id, row]));
  const failures = cases.flatMap(([wording, summary, expected], i) => {
    const actual = rows.get(ids[i]!)?.amount;
    return actual === expected ? [] : [[wording, summary, expected, actual]];
  });
  assert.deepEqual(failures, []);
});

test("audit investor probes require a named organization in an explicit investment role", async () => {
  const omitted = [
    "由北京国资领投。", "由北京领投。", "由深圳市引导基金领投。", "由产业资本领投。",
    "由地方国资领投，老股东跟投。", "产业资本、地方国资和老股东共同参与。", "由老股东持续加注。",
    "由多家产业资本参与。", "由某知名产业资本领投。", "由政府引导基金领投。", "由员工持股平台参与。",
    "由国资平台领投。", "由市属国资领投。", "由区属国企领投。", "由知名美元基金领投。",
    "由一家中东主权基金领投。", "由头部美元基金领投。", "由战略投资人领投。", "由产业投资人跟投。",
    "由天使投资人张三领投。", "由创始团队跟投。", "由管理层跟投。", "由上市公司跟投。",
    "由某上市公司领投。", "由多位天使投资人参与。", "云湾科技完成本轮融资后，红杉中国表示将继续支持。",
    "红杉中国合伙人表示看好云湾科技。", "红杉中国已完成对云湾科技的投资。", "投资方为产业资本。",
    "投资方包括地方国资及老股东。", "投资方包括北京、上海。", "投资方包括北京国资、上海国资。",
    "投资方包括北京市属国资。", "由北京、上海等地国资参与。", "本轮引入北京国资。",
    "本轮新增投资方包括多家产业资本。", "本轮引入红杉中国。", "本轮投资方为红杉中国旗下基金。",
    "由红杉中国旗下基金领投。", "由深圳、北京两地基金跟投。", "由北京市、上海市国资参与。",
    "由北京市领投。", "由广东省领投。", "由开曼某基金领投。", "获得战略投资，金额未披露。",
    "本轮获得多家机构追加投资。", "由北京、上海两地国资联合领投。", "由浙江省产业基金领投。",
    "由浙江领投，上海跟投。", "由几家知名机构参与。", "由多家产业资本及地方国资跟投。",
    "由老股东超额跟投。", "由原股东追加投资。", "由一线美元基金领投。", "由某国资背景基金领投。",
    "由某头部券商领投。", "由中东主权基金领投。", "由深圳国资委旗下基金领投。",
    "由政府产业基金领投。", "由国家队领投。", "云湾科技完成本轮融资，投资方未透露。",
    "投资方暂不披露。", "投资方信息未公开。", "投资方为暂未披露。", "云湾科技将完成对外投资。",
    "投资方来自北京、上海、广州、无锡和香港。", "投资方未披露。", "本轮引入顶尖科学家。",
    "由中金资本旗下基金领投。", "老股东加注。", "上海、南京、合肥等地方国资平台跟投。",
    "星河科技获战略投资。", "星河科技官宣战略投资，金额未披露。", "星河科技完成首期出资。",
    "合肥、苏州等地国资参与。", "由老股东加注。", "多方参与。",
    "本轮由杭州、宁波两地产业基金参与。", "由社会资本及政府引导基金共同出资。",
    "资金将用于研发投入，公司创始人张三表示将继续投资研发。",
    "市场人士认为此轮融资将加速国产替代。",
    "该轮融资由政府引导基金参与，公司今年计划投资2亿元建设新工厂。",
    "融资金额为数千万元人民币，由某某资本领投，员工持股平台参与。",
    "由美元基金领投，产业资本和员工持股平台参与。",
    "红杉中国计划跟投。", "投资方包括红杉中国等候选机构。",
    "由头部科技企业战略投资方与全球顶级风投机构联合领投，逾20家机构跟投。",
    "多家机构跟投及老股东加注，多名老股东超额追投，既有股东超额追投。",
    "由知名头部双币基金、产业创投机构、国有资本共同出资。",
  ];
  const keep: Array<[string, string[]]> = [
    ["由上海联合产权交易所领投。", ["上海联合产权交易所"]],
    ["由北京联合资本领投。", ["北京联合资本"]],
    ["由联合利华领投。", ["联合利华"]],
    ["由中关村联合创投领投。", ["中关村联合创投"]],
    ["由上海科创基金领投，北京跟投。", ["上海科创基金"]],
    ["由苏州元禾控股领投。", ["苏州元禾控股"]],
    ["由合肥产投、苏州跟投。", ["合肥产投"]],
    ["星河资本联合红杉中国、高瓴共同领投。", ["星河资本", "红杉中国", "高瓴"]],
    ["由红杉中国联合领投。", ["红杉中国"]],
    ["由高瓴资本与红杉中国联合领投。", ["高瓴资本", "红杉中国"]],
    ["由上海国投联合北京国资领投。", ["上海国投"]],
    ["由红杉联合跟投。", ["红杉"]],
    ["云湾科技获红杉中国领投。", ["红杉中国"]],
    ["公司完成融资，由红杉中国领投。", ["红杉中国"]],
    ["红杉中国完成领投。", ["红杉中国"]],
    ["云湾科技获得政府补贴，红杉中国领投。", ["红杉中国"]],
    ["老股东红杉中国、高瓴持续加注。", ["红杉中国", "高瓴"]],
    ["新股东包括红杉中国。", ["红杉中国"]],
    ["本轮引入战略投资者红杉中国。", ["红杉中国"]],
    ["由红杉中国及旗下基金领投。", ["红杉中国"]],
    ["由上海市国资委领投。", ["上海市国资委"]],
    ["由广东省粤科金融集团领投。", ["广东省粤科金融集团"]],
    ["由江苏省政府投资基金领投。", ["江苏省政府投资基金"]],
    ["由美国红杉领投。", ["美国红杉"]],
    ["由中国国新领投。", ["中国国新"]],
    ["由新加坡淡马锡领投。", ["新加坡淡马锡"]],
    ["获红杉中国战略投资。", ["红杉中国"]],
    ["获得红杉中国战略投资。", ["红杉中国"]],
    ["公司获批专精特新，红杉中国领投。", ["红杉中国"]],
    ["由北京智源领投。", ["北京智源"]],
    ["由上海人工智能实验室参与。", ["上海人工智能实验室"]],
    ["由联合创新资本领投。", ["联合创新资本"]],
    ["由北京联想之星联合深创投领投。", ["北京联想之星", "深创投"]],
    ["由上海科创、北京国管联合领投。", ["上海科创", "北京国管"]],
    ["由华泰紫金联合国投创合领投，老股东持续加注。", ["华泰紫金", "国投创合"]],
    ["由国投创合联合领投，社会资本跟投。", ["国投创合"]],
    ["由现有股东红杉中国追加投资。", ["红杉中国"]],
    ["由北京市政府引导基金领投。", ["北京市政府引导基金"]],
    ["由合肥市产业投资引导基金领投。", ["合肥市产业投资引导基金"]],
    ["由北京高精尖基金领投。", ["北京高精尖基金"]],
    ["由红杉中国领投、IDG资本跟投；公司计划年底前完成B轮融资。", ["红杉中国", "IDG资本"]],
    ["投资方包括红杉中国、尚未披露的两家机构。", ["红杉中国"]],
    ["本轮获得红杉中国战略投资。", ["红杉中国"]],
    ["由深创投联合华泰联合证券领投。", ["深创投", "华泰联合证券"]],
    ["由上海国投联合高瓴领投。", ["上海国投", "高瓴"]],
    ["融资金额为1亿元，由红杉中国领投，高瓴跟投。", ["红杉中国", "高瓴"]],
    ["北京市人工智能产业投资基金、多家知名机构参与。", ["北京市人工智能产业投资基金"]],
    ["由上海国投联合深创投共同领投。", ["上海国投", "深创投"]],
    ["投资方包括红杉中国、高瓴、某知名产业资本等。", ["红杉中国", "高瓴"]],
    ["此前公司曾获红杉中国投资，本轮由高瓴领投。", ["高瓴"]],
    ["金额为数千万元人民币，由经纬创投独家投资。", ["经纬创投"]],
    ["由红杉中国、IDG资本、及多家产业方参与。", ["红杉中国", "IDG资本"]],
    ["公司年营收超5000万元，红杉中国领投。", ["红杉中国"]],
    ["由国家产业投资基金二期领投，省市区三级基金、沐曦股份等联合投资。", ["国家产业投资基金二期", "沐曦股份"]],
    ["由元禾璞华、长江创新联合领投，多家机构跟投，老股东追投。", ["元禾璞华", "长江创新"]],
    ["由红杉中国领投，公司创始人兼CEO李四表示资金将用于研发。", ["红杉中国"]],
    ["此次融资由深创投领投，北京国资跟投。", ["深创投"]],
    ["此次融资由红杉中国领投，3亿元B轮正在洽谈。", ["红杉中国"]],
    ["投资方包括「长鑫芯越」及产业链项目直接股权投资、具身智能相关方。", ["长鑫芯越"]],
    ["同创伟业作为老股东继续追加，北京一轻控股作为产业战略投资方参与。", ["同创伟业", "北京一轻控股"]],
    ["由千骥资本领投、多家全球知名创投机构跟投。", ["千骥资本"]],
    ["由上海国投、合肥产投、南京创投基金、元禾原点、金沙江联合资本共同领投。", ["上海国投", "合肥产投", "南京创投基金", "元禾原点", "金沙江联合资本"]],
  ];
  const cases: Array<[string, string[]]> = [...omitted.map((text): [string, string[]] => [text, []]), ...keep];
  const ids: string[] = [];
  for (const [index, [text]] of cases.entries()) {
    const company = `云湾设备${index}`;
    const title = `${company}完成A轮融资`;
    ids.push(await publish({ at: "2026-03-03T02:00:00Z", title, summary: `${title}，${text.replaceAll("云湾科技", company)}` }));
  }
  const silicon = await publish({
    at: "2026-03-03T02:00:00Z",
    title: "硅基生命完成超六千万元Pre-A轮融资，研发全球首款脑机接口人工膀胱",
    summary: "硅基生命完成超六千万元Pre-A轮融资，由元明资本、鲁信创投共同投资。",
  });
  await rebuildFundingRounds();
  const rows = new Map((await daily()).rows.map((row) => [row.id, row]));
  const failures = cases.flatMap(([text, expected], i) => {
    const actual = rows.get(ids[i]!)?.investors;
    return JSON.stringify(actual) === JSON.stringify(expected) ? [] : [[text, expected, actual]];
  });
  assert.deepEqual(failures, []);
  assert.equal(rows.get(silicon)?.amount, "超六千万元");
  assert.deepEqual(rows.get(silicon)?.investors, ["元明资本", "鲁信创投"]);
});

test("the audit amount sequence uses only a higher tier and keeps competing same-currency reports", async () => {
  const titles = [
    "云湾科技完成数亿元A轮融资", "云湾科技完成约2亿元A轮融资",
    "云湾科技完成2亿元A轮融资", "云湾科技完成3亿元A轮融资",
    "云湾科技完成5000万美元A轮融资", "云湾科技完成约1亿元A轮融资",
  ];
  const ids: string[] = [];
  for (const [index, title] of titles.entries()) {
    const day = [4, 5, 5, 6, 7, 8][index]!;
    ids.push(await publish({ at: `2026-03-0${day}T0${index}:00:00Z`, title, source: index % 3 }));
  }
  await rebuildFundingRounds();
  const row = (await daily()).rows.find((item) => item.id === ids[0]);
  assert.equal(row?.amount, "2亿元");
  assert.equal(row?.amountTier, "exact");
  assert.equal(row?.supplementedOn, "2026-03-05");
  assert.deepEqual(row?.amountDisclosures.map(({ articleId }) => articleId), [ids[2], ids[3]]);
});

test("audited investor clauses return complete contiguous names with their original typography", async () => {
  const cases: Array<[string, string[]]> = [
    ["由综改（西安）基金战略注资。", ["综改（西安）基金"]],
    ["由宁德时代战略注资。", ["宁德时代"]],
    ["由华为哈勃战略入股。", ["华为哈勃"]],
    ["由红杉中国战略领投，高瓴跟投。", ["红杉中国", "高瓴"]],
    ["由红杉中国独家领投。", ["红杉中国"]],
    ["红杉中国独家领投。", ["红杉中国"]],
    ["由红杉中国领衔投资。", ["红杉中国"]],
    ["由红杉中国领投，高瓴资本战略跟投。", ["红杉中国", "高瓴资本"]],
    ["获宁德时代战略入股。", ["宁德时代"]],
    ["获小米战略投资。", ["小米"]],
    ["由小米集团战略投资，红杉中国跟投。", ["小米集团", "红杉中国"]],
    ["由深创投（深圳市创新投资集团）领投。", ["深创投（深圳市创新投资集团）"]],
    ["由国中资本（国家中小企业发展基金）领投。", ["国中资本（国家中小企业发展基金）"]],
    ["由光伏产业投资方哲明惠战略投资。", ["哲明惠"]],
    ["由国家级基金中网投领投。", ["中网投"]],
    ["由创始人张三跟投。", ["张三"]],
    ["由产业方宁德时代领投。", ["宁德时代"]],
    ["由上市公司宁德时代领投。", ["宁德时代"]],
    ["由知名投资人徐小平领投。", []],
    ["由天使投资人徐小平领投。", []],
    ["由上海高等研究院领投。", ["上海高等研究院"]],
    ["由红杉中国领投，高瓴资本、IDG资本等跟投。", ["红杉中国", "高瓴资本", "IDG资本"]],
    ["由红杉中国和高瓴领投。", ["红杉中国", "高瓴"]],
    ["由红杉中国、高瓴资本共同领投，老股东IDG资本持续加注。", ["红杉中国", "高瓴资本", "IDG资本"]],
    ["由红杉中国领投，华兴资本担任独家财务顾问。", ["红杉中国"]],
    ["华兴资本担任独家财务顾问，红杉中国领投。", ["红杉中国"]],
    ["本轮融资由红杉中国领投，光源资本担任财务顾问。", ["红杉中国"]],
    ["由中信建投资本管理的四川省成果转化基金跟投。", []],
    ["由合肥产投集团领投。", ["合肥产投集团"]],
    ["由北京市人工智能产业投资基金领投。", ["北京市人工智能产业投资基金"]],
    ["由红杉中国种子基金领投。", ["红杉中国种子基金"]],
    ["由宁波红土工投璟钰股权投资合伙企业（有限合伙）领投。", ["宁波红土工投璟钰股权投资合伙企业（有限合伙）"]],
    ["由红杉中国领投，多家机构跟投。", ["红杉中国"]],
    ["红杉中国领投，高瓴跟投。", ["红杉中国", "高瓴"]],
    ["红杉中国、高瓴联合领投。", ["红杉中国", "高瓴"]],
    ["此次融资由红杉中国领投。", ["红杉中国"]],
    ["本轮由红杉中国领投。", ["红杉中国"]],
    ["投资方包括红杉中国、高瓴等。", ["红杉中国", "高瓴"]],
    ["投资方为红杉中国。", ["红杉中国"]],
    ["由经纬创投超额认购。", ["经纬创投"]],
    ["由红杉中国携手高瓴领投。", ["红杉中国", "高瓴"]],
    ["由红杉中国领投、高瓴跟投。", ["红杉中国", "高瓴"]],
    ["由红杉中国牵头，高瓴跟投。", ["红杉中国", "高瓴"]],
    ["由红杉中国Sequoia领投。", ["红杉中国Sequoia"]],
    ["由Sequoia China领投。", ["Sequoia China"]],
    ["由a16z领投。", ["a16z"]],
    ["由软银愿景基金二期领投。", ["软银愿景基金二期"]],
    ["由北京国管领投。", ["北京国管"]],
    ["由红杉中国旗下种子基金领投。", []],
    ["由深圳天使母基金领投。", ["深圳天使母基金"]],
    ["由深圳市天使投资引导基金领投。", ["深圳市天使投资引导基金"]],
    ["由杭州市创新投资引导基金领投。", ["杭州市创新投资引导基金"]],
    ["由合肥市创新投资引导基金领投。", ["合肥市创新投资引导基金"]],
    ["由苏州市产业投资引导基金领投。", ["苏州市产业投资引导基金"]],
    ["由深圳市引导基金投资公司领投。", ["深圳市引导基金投资公司"]],
    ["由宁德时代独家领投。", ["宁德时代"]],
    ["由一家大型国资基金领投。", []],
    ["京东关联基金等参与。", ["京东关联基金"]],
    ["投资方包括深创投、华兴资本担任独家财务顾问。", ["深创投"]],
    ["华兴资本作为独家财务顾问参与。", []],
    ["本轮投资方包括远峰创投（深圳）有限公司。", ["远峰创投（深圳）有限公司"]],
    ["由红杉中国（拟领投）及高瓴跟投。", ["高瓴"]],
    ["由和玉资本领投。", ["和玉资本"]],
    ["由深创投与和玉资本联合领投。", ["深创投", "和玉资本"]],
    ["红杉中国将继续跟投。", []],
    ["红杉中国拟于近期跟投。", []],
    ["由红杉中国、高瓴等一批未具名机构跟投。", ["红杉中国"]],
    ["投资方包括远峰创投（深圳）有限公司、和玉资本。", ["远峰创投（深圳）有限公司", "和玉资本"]],
    ["由远峰创投（拟领投、红杉中国领投、和玉资本）跟投、高瓴参投。", ["高瓴"]],
    ["由远峰创投（深圳联合创新区）有限公司领投。", ["远峰创投（深圳联合创新区）有限公司"]],
    ["由远峰创投（情况待核，红杉中国领投，高瓴）跟投。", []],
    ["由鲁信创投、海汇投资、国元创新、唐兴资本投资。", ["鲁信创投", "海汇投资", "国元创新", "唐兴资本"]],
    ["由上海联合投资、红杉中国共同领投。", ["上海联合投资", "红杉中国"]],
    ["由中泰资本、盛堃投资、雄安未来产业基金联合投资。", ["中泰资本", "盛堃投资", "雄安未来产业基金"]],
    ["投资方包括林殿海、中丽基管等战略方。", ["林殿海", "中丽基管"]],
    ["由山东新型工业化基金等多家战略资本共同投资。", ["山东新型工业化基金"]],
    ["高榕创投等现有方继续追投。", ["高榕创投"]],
    ["由毅达资本、梁溪科创产业母基金（博华产投管理）继续追加投资。", ["毅达资本"]],
    ["由东元融科等5家机构投资。", ["东元融科"]],
    ["由广投资本等多家机构联合投资。", ["广投资本"]],
    ["由浦东创投等新老股东跟投。", ["浦东创投"]],
    ["由怡亚通等多家产投方参投。", ["怡亚通"]],
    ["由德礼高（DE RIGO）领投，TCL 等既有股东超额追投。", ["德礼高（DE RIGO）", "TCL"]],
  ];
  const at = "2026-04-01T02:00:00Z";
  const ids: string[] = [];
  for (const [index, [clause]] of cases.entries()) {
    const title = `云湾动力${index}完成A轮融资`;
    ids.push(await publish({ at, title, summary: `${title}，${clause}` }));
  }
  const real = await publish({
    at,
    title: "和其光电完成5000万元股权融资，专注光电量测传感",
    summary: "西安和其光电科技股份有限公司12月4日完成5000万元股权融资，由综改（西安）基金战略注资。公司是半导体设备零部件赛道具备全球交付能力的光电量测传感品牌商，产品已批量供应多家全球知名晶圆厂与半导体设备厂商。",
  });
  await rebuildFundingRounds();
  const rows = new Map((await daily()).rows.map((row) => [row.id, row]));
  assert.deepEqual(cases.flatMap(([clause, expected], i) => {
    const actual = rows.get(ids[i]!)?.investors;
    return JSON.stringify(actual) === JSON.stringify(expected) ? [] : [[clause, expected, actual]];
  }), []);
  assert.deepEqual(rows.get(real)?.investors, ["综改（西安）基金"]);
});

test("audited amount phrases keep only the disclosed currency and exclude combined or tranche figures", async () => {
  const headline: Array<[string, string | null, FundingWindow["rows"][number]["amountTier"]]> = [
    ["完成1.5亿元A轮融资", "1.5亿元", "exact"],
    ["完成1.5亿人民币A轮融资", "1.5亿人民币", "exact"],
    ["完成近2亿人民币A轮融资", "近2亿人民币", "approximate"],
    ["完成2亿美金A轮融资", "2亿美金", "exact"],
    ["完成1亿港元A轮融资", "1亿港元", "exact"],
    ["完成5000万欧元A轮融资", "5000万欧元", "exact"],
    ["完成US$1亿A轮融资", null, null],
    ["完成1亿美元（约7亿元人民币）A轮融资", "1亿美元", "exact"],
    ["完成7亿元人民币（约1亿美元）A轮融资", "7亿元人民币", "exact"],
    ["完成数千万美元A轮融资", "数千万美元", "fuzzy"],
    ["完成超千万美元A轮融资", "超千万美元", "approximate"],
    ["完成千万美元级A轮融资", "千万美元级", "fuzzy"],
    ["完成数亿人民币A轮融资", "数亿人民币", "fuzzy"],
    ["完成近十亿元人民币A轮融资", "近十亿元人民币", "approximate"],
    ["完成10亿+A轮融资", null, null],
    ["完成过亿A轮融资", "过亿", "approximate"],
    ["完成超5亿A轮融资", "超5亿", "approximate"],
    ["完成5亿A轮融资", "5亿", "exact"],
    ["完成五亿A轮融资", "五亿", "exact"],
    ["完成两亿A轮融资", "两亿", "exact"],
    ["完成1亿元及以上A轮融资", null, null],
    ["完成2.3亿A轮融资", "2.3亿", "exact"],
    ["完成100亿日元A轮融资", "100亿日元", "exact"],
    ["完成3000万新加坡元A轮融资", "3000万新加坡元", "exact"],
    ["完成数百万元A轮融资", "数百万元", "fuzzy"],
    ["完成百万级A轮融资", "百万级", "fuzzy"],
    ["完成1500万A轮融资", "1500万", "exact"],
    ["完成1,500万元A轮融资", null, null],
    ["完成1.2亿元Pre-A及Pre-A+A轮融资", null, null],
    ["完成A轮2亿元融资", "2亿元", "exact"],
    ["完成2亿元A轮及A+轮融资", null, null],
    ["累计融资10亿元，最新完成A轮融资", null, null],
    ["估值10亿元，完成A轮融资", null, null],
    ["完成A轮融资，投后估值10亿元", null, null],
    ["获1亿元A轮融资，估值达10亿美元", "1亿元", "exact"],
    ["完成近亿元A+轮融资，半年内连获两轮", "近亿元", "approximate"],
    ["一年内连续完成两轮共3亿元融资", null, null],
    ["完成新一轮2亿元融资", "2亿元", "exact"],
    ["完成B轮融资：2亿元", "2亿元", "exact"],
    ["完成B轮融资（2亿元）", "2亿元", "exact"],
    ["获得亿元A轮融资", "亿元", "fuzzy"],
    ["获得亿元级A轮融资", "亿元级", "fuzzy"],
    ["完成A轮1亿元融资，B轮5亿元正在推进", "1亿元", "exact"],
    ["连获两轮融资共计3亿元", null, null],
    ["完成A轮及A+轮共3亿元融资", null, null],
    ["完成A轮、A+轮两轮合计3亿元融资", null, null],
    ["半年内完成两轮融资，金额超3亿元", null, null],
    ["完成天使轮和天使+轮共计5000万元融资", null, null],
    ["连续完成天使轮、Pre-A轮融资，累计金额近亿元", null, null],
    ["完成数千万元天使+轮融资，半年内连获三轮", "数千万元", "fuzzy"],
    ["完成A轮融资，金额1亿元", "1亿元", "exact"],
    ["完成近2亿元A轮融资，IDG资本领投", "近2亿元", "approximate"],
    ["完成A轮融资，红杉中国独家领投", null, null],
    ["获宁德时代战略入股", null, null],
    ["获红杉中国独家投资", null, null],
    ["完成1亿澳元A轮融资", "1亿澳元", "exact"],
    ["完成1亿余美元A轮融资", "1亿余美元", "approximate"],
    ["完成5000万加元A轮融资", "5000万加元", "exact"],
    ["完成1亿韩元A轮融资", "1亿韩元", "exact"],
    ["完成1亿卢比A轮融资", "1亿卢比", "exact"],
    ["完成1亿瑞士法郎A轮融资", "1亿瑞士法郎", "exact"],
    ["完成1亿暹罗币A轮融资", null, null],
    ["完成2亿星元A轮融资", null, null],
    ["完成2亿XYZ轮融资", null, null],
    ["获数千万元天使投资，纯视觉端侧大脑推进规模化落地", "数千万元", "fuzzy"],
    ["完成数亿元C++++轮融资，推进机器人关节核心部件量产", "数亿元", "fuzzy"],
    ["完成千万级别天使轮融资，打造面向女性的智能饰品品牌", "千万级别", "fuzzy"],
  ];
  const notes: Array<[string, string, string | null, FundingWindow["rows"][number]["amountTier"]]> = [
    ["完成A轮融资", "宣布完成A轮融资，融资金额为2亿元人民币，由红杉中国领投。", "2亿元人民币", "exact"],
    ["完成A轮融资", "完成A轮融资，本轮融资金额达1.5亿元。", "达1.5亿元", "approximate"],
    ["完成A轮融资", "完成A轮融资，募资总额3亿元。", "3亿元", "exact"],
    ["完成A轮融资", "完成A轮融资，投后估值20亿元，融资金额2亿元。", "2亿元", "exact"],
    ["完成A轮融资", "完成A轮和A+轮融资，合计金额3亿元。", null, null],
    ["完成A轮融资", "完成A轮融资，首期资金5000万元已到账。", null, null],
    ["完成A轮融资", "完成A轮融资，其中红杉中国出资1亿元。", null, null],
    ["完成A轮融资", "完成A轮融资，累计融资超5亿元。", null, null],
    ["完成A轮融资", "完成2亿元A轮融资，本轮由红杉中国领投，此前公司曾获5000万元天使轮融资。", "2亿元", "exact"],
    ["完成A轮融资", "完成A轮融资，金额为1亿元，估值较上轮翻倍。", "1亿元", "exact"],
    ["完成A轮融资", "近日完成A轮融资，融资规模数亿元。", "数亿元", "fuzzy"],
    ["完成A轮融资", "近日完成A轮融资，融资规模达数亿元人民币。", "达数亿元人民币", "fuzzy"],
    ["完成A轮融资", "完成A轮融资，融资额1亿美元。", "1亿美元", "exact"],
    ["完成A轮融资", "完成A轮融资，融资1亿美元，折合人民币约7亿元。", "1亿美元", "exact"],
    ["完成A轮融资", "完成A轮融资，募集资金约3亿元，用于建设10亿元产能项目。", "约3亿元", "approximate"],
    ["完成A+轮融资", "近期连续完成A轮及A+轮融资，共计3亿元，由红杉中国领投。", null, null],
    ["完成两轮融资", "完成两轮融资，共3亿元。", null, null],
    ["完成A轮及A+轮融资", "本次A轮及A+轮融资共2亿元。", null, null],
    ["完成A+轮融资", "完成A轮及A+轮融资，本次A轮及A+轮融资共2亿元。", null, null],
    ["完成A轮融资", "完成A轮融资，其中金额5000万元为首期到账资金。", null, null],
    ["完成A轮融资", "完成A轮融资，此前，仍曾完成一笔规模达1亿元的融资。", null, null],
    ["完成A轮融资", "完成A轮融资，本轮融资金额约合1亿元。", null, null],
    ["完成A轮融资", "完成A轮融资，本轮融资金额为5000万元至人民币1亿元。", null, null],
    ["完成A轮融资", "完成A轮融资，由宁德时代独家领投。", null, null],
    ["完成A轮融资", "完成A轮融资，本轮金额2亿元，首期已到账5000万元。", "2亿元", "exact"],
  ];
  const cases = [
    ...headline.map(([title, amount, tier]) => ({ title, summary: undefined, amount, tier })),
    ...notes.map(([title, summary, amount, tier]) => ({ title, summary, amount, tier })),
  ];
  const at = "2026-04-02T02:00:00Z";
  const ids: string[] = [];
  for (const [index, { title, summary }] of cases.entries()) {
    const company = `云湾科技${index}`;
    ids.push(await publish({ at, title: company + title, summary: summary ? company + summary : undefined }));
  }
  const original = await publish({ at, title: "皓星完成约1亿澳元A轮融资" });
  await publish({ at: "2026-04-03T02:00:00Z", title: "皓星完成2亿元A轮融资", source: 2 });
  await rebuildFundingRounds();
  const rows = new Map((await daily()).rows.map((row) => [row.id, row]));
  const failures = cases.flatMap(({ title, summary, amount, tier }, index) => {
    const row = rows.get(ids[index]!);
    const actual = [row?.amount ?? null, row?.amountTier ?? null];
    return actual[0] === amount && actual[1] === tier ? [] : [[title, summary, [amount, tier], actual]];
  });
  assert.deepEqual(failures, []);
  assert.equal(rows.get(original)?.amount, "约1亿澳元", "a more precise RMB report cannot replace AUD");
});

test("short investor names separate at explicit 和 and 及 connections", async () => {
  const examples: [string, string[]][] = [
    ["由小米和华为联合领投", ["小米", "华为"]],
    ["由华为和腾讯联合投资", ["华为", "腾讯"]],
    ["由红杉中国及英诺领投", ["红杉中国", "英诺"]],
    ["由红杉中国和小米联合领投", ["红杉中国", "小米"]],
    ["由深创投与和玉资本联合领投", ["深创投", "和玉资本"]],
    ["由和玉资本领投", ["和玉资本"]],
    ["由金沙江联合资本领投", ["金沙江联合资本"]],
  ];
  const ids: string[] = [];
  for (const [i, [clause]] of examples.entries()) {
    const title = `联名测试公司${i}完成A轮融资`;
    ids.push(await publish({ at: "2026-05-01T02:00:00Z", title, summary: `${title}，${clause}。` }));
  }
  await rebuildFundingRounds();
  const rows = new Map((await daily()).rows.map((row) => [row.id, row]));
  for (const [i, [clause, expected]] of examples.entries()) assert.deepEqual(rows.get(ids[i]!)?.investors, expected, clause);
});

test("complete affirmative investment predicates consume subscription and follow-on modifiers", async () => {
  const clauses: [string, string[]][] = [
    ["由红杉中国参与认购", ["红杉中国"]],
    ["由红杉中国全额认购", ["红杉中国"]],
    ["由红杉中国认购", ["红杉中国"]],
    ["红杉中国并未认购", []],
    ["红杉中国和高瓴并未认购", []],
    ["由公司管理层牵头", []],
    ["红杉中国将于下月跟投", []],
    ["红杉中国将于交割后认购", []],
    ["老股东高瓴持续加码", ["高瓴"]],
    ["高瓴再度加码", ["高瓴"]],
    ["高瓴继续加码", ["高瓴"]],
    ["高瓴连续加码", ["高瓴"]],
    ["高瓴同步跟投", ["高瓴"]],
    ["高瓴积极跟投", ["高瓴"]],
    ["高瓴再次跟投", ["高瓴"]],
    ["高瓴均有参与", ["高瓴"]],
    ["由红杉中国连续领投，高瓴跟投", ["红杉中国", "高瓴"]],
    ["由红杉中国再度领投", ["红杉中国"]],
  ];
  const ids: string[] = [];
  for (const [i, [clause]] of clauses.entries()) {
    const title = `申购测试公司${i}完成A轮融资`;
    ids.push(await publish({ at: "2026-05-02T02:00:00Z", title, summary: `${title}，${clause}。` }));
  }
  await rebuildFundingRounds();
  const rows = new Map((await daily()).rows.map((row) => [row.id, row]));
  assert.deepEqual(clauses.flatMap(([clause, expected], i) => {
    const actual = rows.get(ids[i]!)?.investors;
    return JSON.stringify(actual) === JSON.stringify(expected) ? [] : [[clause, expected, actual]];
  }), []);
});

test("founder descriptor applies to a named person while Founders Fund stays whole", async () => {
  const clauses: [string, string[]][] = [
    ["由创始人基金（Founders Fund）领投", ["创始人基金（Founders Fund）"]],
    ["由创始人基金领投", ["创始人基金"]],
    ["由Founders Fund领投", ["Founders Fund"]],
    ["由创始人创新资本领投", ["创始人创新资本"]],
    ["由创始人张三跟投", ["张三"]],
    ["由Coatue和创始人杰夫·贝索斯领投", ["Coatue", "杰夫·贝索斯"]],
  ];
  const ids: string[] = [];
  for (const [i, [clause]] of clauses.entries()) {
    const title = `创始角色测试公司${i}完成A轮融资`;
    ids.push(await publish({ at: "2026-05-03T02:00:00Z", title, summary: `${title}，${clause}。` }));
  }
  await rebuildFundingRounds();
  const rows = new Map((await daily()).rows.map((row) => [row.id, row]));
  for (const [i, [clause, expected]] of clauses.entries()) assert.deepEqual(rows.get(ids[i]!)?.investors, expected, clause);
});

test("currency equivalents cannot replace the disclosed original amount", async () => {
  const examples: [string, string, string | null][] = [
    ["完成1亿新台币（约合2200万元人民币）A轮融资", "", null],
    ["完成1亿美元及等值5000万欧元A轮融资", "", "1亿美元"],
    ["完成1亿美元（约合7.2亿元人民币）A轮融资", "", "1亿美元"],
    ["完成A轮融资", "完成A轮融资，融资金额为等值1亿元人民币的美元。", null],
    ["完成A轮融资", "完成A轮融资，融资金额1亿元人民币等值美元。", null],
    ["完成A轮融资", "完成A轮融资，融资5000万美元，折合人民币约3.6亿元。", "5000万美元"],
    ["完成A轮融资", "完成A轮融资，融资1亿新台币，约合2200万元人民币。", null],
    ["完成A轮融资", "完成A轮融资，本轮融资金额约合1亿元。", null],
    ["完成约1亿元A轮融资", "", "约1亿元"],
    ["完成30亿美元战略融资：估值升至1880亿美元", "", "30亿美元"],
  ];
  const ids: string[] = [];
  for (const [i, [title, summary]] of examples.entries()) {
    const company = `币种测试公司${i}`;
    ids.push(await publish({
      at: "2026-05-04T02:00:00Z", title: company + title,
      summary: summary ? company + summary : undefined,
    }));
  }
  await rebuildFundingRounds();
  const rows = new Map((await daily()).rows.map((row) => [row.id, row]));
  for (const [i, [title, summary, expected]] of examples.entries()) assert.equal(rows.get(ids[i]!)?.amount, expected, summary || title);
});

test("recognized list tails leave every named investor and generic parties stay blank", async () => {
  const clauses: [string, string[]][] = [
    ["由高瓴、IDG资本等产业资本跟投", ["高瓴", "IDG资本"]],
    ["由高瓴等国资跟投", ["高瓴"]],
    ["由高瓴等多方参与", ["高瓴"]],
    ["由高瓴、IDG资本等机构持续加码", ["高瓴", "IDG资本"]],
    ["由高瓴、IDG资本等知名机构跟投", ["高瓴", "IDG资本"]],
    ["投资方包括高瓴、IDG资本等一线机构", ["高瓴", "IDG资本"]],
    ["由高瓴、IDG资本等投资人跟投", ["高瓴", "IDG资本"]],
    ["由高瓴等知名投资人跟投", ["高瓴"]],
    ["由高瓴等多家知名机构跟投", ["高瓴"]],
    ["由上海高等研究院、IDG资本等机构参与", ["上海高等研究院", "IDG资本"]],
    ["由当地国资平台领投", []],
    ["由市级引导基金领投", []],
    ["由省级母基金跟投", []],
    ["由行业龙头企业领投", []],
    ["由公司管理层牵头", []],
    ["由核心团队跟投", []],
    ["由红杉中国及其关联方领投", ["红杉中国"]],
    ["由其关联方参与", []],
    ["由北京市政府引导基金、南京创投基金领投", ["北京市政府引导基金", "南京创投基金"]],
  ];
  const ids: string[] = [];
  for (const [i, [clause]] of clauses.entries()) {
    const title = `机构名单测试公司${i}完成A轮融资`;
    ids.push(await publish({ at: "2026-05-05T02:00:00Z", title, summary: `${title}，${clause}。` }));
  }
  await rebuildFundingRounds();
  const rows = new Map((await daily()).rows.map((row) => [row.id, row]));
  assert.deepEqual(clauses.flatMap(([clause, expected], i) => {
    const actual = rows.get(ids[i]!)?.investors;
    return JSON.stringify(actual) === JSON.stringify(expected) ? [] : [[clause, expected, actual]];
  }), []);
});

test("history and a first-tranche receipt do not become the current round amount", async () => {
  const cases: [string, string | null][] = [
    ["完成A轮融资，本轮融资首期已到账5000万元。", null],
    ["完成A轮融资，2024年公司曾完成1亿元天使轮融资。", null],
    ["完成A轮融资，成立以来已获得超3亿元融资。", null],
    ["完成A轮融资，成立三年来已获得超3亿元融资。", null],
    ["完成A轮融资，此前完成1亿元天使轮融资。", null],
    ["完成A轮融资，公司去年完成1亿元天使轮融资。", null],
    ["完成A轮融资，至此公司已完成超3亿元融资。", null],
    ["完成A轮融资，今年以来公司已完成两轮共3亿元融资。", null],
    ["完成A轮融资，本轮融资1亿元，公司去年完成5000万元天使轮融资。", "1亿元"],
    ["完成A轮融资，本轮金额2亿元，首期已到账5000万元。", "2亿元"],
    ["完成A轮融资，资金已到账，本轮融资金额5000万元。", "5000万元"],
  ];
  const ids: string[] = [];
  for (const [i, [summary]] of cases.entries()) {
    const company = `阶段金额测试公司${i}`;
    ids.push(await publish({ at: "2026-05-06T02:00:00Z", title: `${company}完成A轮融资`, summary: company + summary }));
  }
  await rebuildFundingRounds();
  const rows = new Map((await daily()).rows.map((row) => [row.id, row]));
  assert.deepEqual(cases.flatMap(([summary, expected], i) => {
    const actual = rows.get(ids[i]!)?.amount;
    return actual === expected ? [] : [[summary, expected, actual]];
  }), []);
});

test("weak investor joins preserve organization names and reject generic co-parties", async () => {
  const cases: [string, string[]][] = [
    ["由中信和业投资有限公司领投", ["中信和业投资有限公司"]],
    ["由国投和谐成长基金领投", ["国投和谐成长基金"]],
    ["由华控和谐基金领投", ["华控和谐基金"]],
    ["由国新和谐基金领投", ["国新和谐基金"]],
    ["由深圳和而泰领投", ["深圳和而泰"]],
    ["由深圳和国资共同投资", []],
    ["由高管和员工持股平台跟投", []],
    ["由团队和员工持股平台跟投", []],
    ["由公司和员工持股平台跟投", []],
    ["由境内和境外投资人共同认购", []],
    ["由高瓴和高管跟投", ["高瓴"]],
    ["由员工和「小米」参投", ["小米"]],
    ["由红杉中国领投，公司和员工持股平台跟投", ["红杉中国"]],
    ["由小米和华为联合领投", ["小米", "华为"]],
    ["由华为和腾讯联合投资", ["华为", "腾讯"]],
    ["由红杉中国及英诺领投", ["红杉中国", "英诺"]],
    ["由小米和顺为资本共同领投", ["小米", "顺为资本"]],
    ["由小米和红杉资本领投", ["小米", "红杉资本"]],
    ["由腾讯和高瓴资本共同领投", ["腾讯", "高瓴资本"]],
    ["由腾讯及红杉资本领投", ["腾讯", "红杉资本"]],
    ["由美团和启明创投领投", ["美团", "启明创投"]],
    ["由百度和IDG资本领投", ["百度", "IDG资本"]],
    ["由阿里和蚂蚁集团领投", ["阿里", "蚂蚁集团"]],
    ["由京东和今日资本领投", ["京东", "今日资本"]],
    ["由联想和君联资本领投", ["联想", "君联资本"]],
    ["由中金和招商局资本领投", ["中金", "招商局资本"]],
    ["由红杉和高瓴资本领投", ["红杉", "高瓴资本"]],
    ["由蔚来和合肥产投领投", ["蔚来", "合肥产投"]],
    ["由小米和红杉资本和晨壹基金领投", ["小米", "红杉资本", "晨壹基金"]],
    ["由合肥和苏州产投共同领投", ["苏州产投"]],
    ["由深圳和南京国投领投", ["南京国投"]],
    ["由国开和农发基金领投", ["国开", "农发基金"]],
    ["由国开和达资本领投", ["国开和达资本"]],
    ["由光合创投和达晨财智共同领投", ["光合创投", "达晨财智"]],
    ["由红杉中国和达晨创投共同领投", ["红杉中国", "达晨创投"]],
    ["由东方富海和达晨领投", ["东方富海", "达晨"]],
    ["由中金资本和信达资本共同领投", ["中金资本", "信达资本"]],
    ["由红杉中国和合肥创投共同领投", ["红杉中国", "合肥创投"]],
    ["由小米和合肥建投共同领投", ["小米", "合肥建投"]],
    ["由高瓴资本和利欧集团共同领投", ["高瓴资本", "利欧集团"]],
    ["由谢诺投资和深创投共同领投", ["谢诺投资", "深创投"]],
    ["由红杉中国及深创投共同领投", ["红杉中国", "深创投"]],
    ["由红杉中国和浙创投共同领投", ["红杉中国", "浙创投"]],
  ];
  const ids: string[] = [];
  for (const [i, [clause]] of cases.entries()) {
    const title = `弱连接测试公司${i}完成A轮融资`;
    ids.push(await publish({ at: "2026-06-01T02:00:00Z", title, summary: `${title}，${clause}。` }));
  }
  await rebuildFundingRounds();
  const rows = new Map((await daily()).rows.map((row) => [row.id, row]));
  assert.deepEqual(cases.flatMap(([clause, expected], i) => {
    const actual = rows.get(ids[i]!)?.investors;
    return JSON.stringify(actual) === JSON.stringify(expected) ? [] : [[clause, expected, actual]];
  }), []);
});

test("discarding an unnamed join side still requires positive evidence for the survivor", async () => {
  const cases: [string, string[]][] = [
    ["由国家和地方引导基金领投", []],
    ["由政府和社会资本合作基金领投", []],
    ["由管理团队和员工持股平台跟投", []],
    ["由政府和企业共同出资", []],
    ["由国资和民营资本共同出资", []],
    ["由产业资本和财务资本共同参与", []],
    ["由公司员工和高管跟投", []],
    ["由央企和地方国资联合投资", []],
    ["由创始人和高管跟投", []],
    ["由地方引导基金和苏州产投领投", ["苏州产投"]],
    ["由员工和小米参投", []],
    ["由员工和「小米」参投", ["小米"]],
    ["投资方包括「长鑫芯越」及产业链项目直接股权投资", ["长鑫芯越"]],
    ["引入新加坡投资机构 OCTAVE Capital 及国元证券全资另类投资子公司国元创新", ["OCTAVE Capital"]],
    ["由小米和华为领投", ["小米", "华为"]],
  ];
  const ids: string[] = [];
  for (const [i, [clause]] of cases.entries()) {
    const title = `具名证据测试公司${i}完成A轮融资`;
    ids.push(await publish({ at: "2026-06-01T02:00:00Z", title, summary: `${title}，${clause}。` }));
  }
  await rebuildFundingRounds();
  const rows = new Map((await daily()).rows.map((row) => [row.id, row]));
  assert.deepEqual(cases.flatMap(([clause, expected], i) => {
    const actual = rows.get(ids[i]!)?.investors;
    return JSON.stringify(actual) === JSON.stringify(expected) ? [] : [[clause, expected, actual]];
  }), []);
});

test("period markers exclude historical amounts while keeping explicit current rounds", async () => {
  const cases: [string, string | null][] = [
    ["今年以来首笔融资金额为1亿元，融资完成后的估值较上次融资时翻了一番并最终达到20亿元。", "1亿元"],
    ["今年以来公司完成1亿元A轮融资。", null],
    ["今年以来公司完成1亿元A轮融资，历史融资金额为5000万元。", "1亿元"],
    ["今年以来公司完成1亿元B轮融资，历史融资金额为5000万元。", null],
    ["完成A轮融资，历史融资金额为5000万元。", null],
    ["今年以来已获得3亿元融资。", null],
    ["今年以来已获得3亿元融资，本轮融资5000万元。", "5000万元"],
    ["今年以来本轮融资金额为1亿元。", "1亿元"],
    ["今年以来此次融资金额为1亿元。", "1亿元"],
    ["今年以来，首笔融资金额为1亿元。", "1亿元"],
    ["今年以来首笔融资总额为1亿元。", "1亿元"],
    ["今年以来首笔融资交易落地后公司融资总额达到3亿元。", null],
    ["今年以来首笔融资交易落地后公司融资总额达到3亿元，本轮融资5000万元。", "5000万元"],
    ["至此本轮融资金额达到1亿元。", null],
    ["今年以来公司融资总额为3亿元。", null],
    ["至此公司融资总计3亿元。", null],
    ["至此公司已完成超3亿元融资，总额为3亿元。", null],
    ["今年以来，公司融资总额为3亿元。", null],
    ["至此公司已完成超3亿元融资。此前融资总额为8亿元。", null],
    ["至此融资规模已达10亿元。", null],
    ["至此公司融资金额达到10亿元。", null],
    ["至此公司已完成超3亿元融资，本轮融资5000万元。", "5000万元"],
    ["公司成立以来已获得3亿元融资。", null],
  ];
  const ids: string[] = [];
  for (const [i, [summary]] of cases.entries()) {
    const title = `期间金额测试公司${i}完成A轮融资`;
    ids.push(await publish({ at: "2026-06-02T02:00:00Z", title, summary }));
  }
  await rebuildFundingRounds();
  const rows = new Map((await daily()).rows.map((row) => [row.id, row]));
  assert.deepEqual(cases.flatMap(([summary, expected], i) => {
    const actual = rows.get(ids[i]!)?.amount;
    return actual === expected ? [] : [[summary, expected, actual]];
  }), []);
});

test("unfulfilled investment predicates do not emit investor names", async () => {
  const cases: [string, string[]][] = [
    ["高瓴未再次投资", []],
    ["高瓴未再跟投", []],
    ["高瓴没有继续追加投资", []],
    ["高瓴暂未跟投", []],
    ["高瓴并未再次投资", []],
    ["由高瓴再次投资", ["高瓴"]],
    ["由未来资产跟投", ["未来资产"]],
    ["红杉中国领投、高瓴暂未跟投", ["红杉中国"]],
  ];
  const ids: string[] = [];
  for (const [i, [clause]] of cases.entries()) {
    const title = `投资否定测试公司${i}完成A轮融资`;
    ids.push(await publish({ at: "2026-06-03T02:00:00Z", title, summary: `${title}，${clause}。` }));
  }
  await rebuildFundingRounds();
  const rows = new Map((await daily()).rows.map((row) => [row.id, row]));
  assert.deepEqual(cases.flatMap(([clause, expected], i) => {
    const actual = rows.get(ids[i]!)?.investors;
    return JSON.stringify(actual) === JSON.stringify(expected) ? [] : [[clause, expected, actual]];
  }), []);
});

test("a financing amount must belong to the current round rather than a year-to-date or post-deal total", async () => {
  const cases: [string, string | null][] = [
    ["今年以来，首笔融资后公司融资总额为3亿元，本轮融资1亿元。", "1亿元"],
    ["今年以来，首笔融资后公司融资总额为3亿元。", null],
    ["今年以来，首笔融资之后公司融资总额为3亿元。", null],
    ["今年以来，首笔融资到账后公司融资规模达到3亿元。", null],
    ["今年以来，首笔融资发生后的公司融资总额为3亿元。", null],
    ["今年以来，首笔融资到账后，公司融资总额为3亿元，本轮融资1亿元。", "1亿元"],
    ["今年以来，首笔融资金额为1亿元，公司融资总额为3亿元。", "1亿元"],
    ["今年以来，首笔融资总额为1亿元。", "1亿元"],
    ["今年以来首笔融资完成，融资金额为1亿元。", "1亿元"],
    ["今年以来A轮融资总额达到3亿元，历史融资金额未披露，本轮融资1亿元。", "1亿元"],
    ["今年以来A轮融资总额达到3亿元，历史融资金额未披露。", null],
    ["今年以来A轮融资规模达到3亿元，历史融资明细未公开。", null],
    ["今年以来公司已完成A轮融资总额3亿元，历史融资金额未披露，本轮融资1亿元。", "1亿元"],
    ["今年以来公司已完成A轮融资规模3亿元，历史融资金额未披露。", null],
    ["今年以来公司完成1亿元A轮融资，历史融资金额为5000万元。", "1亿元"],
    ["今年以来公司完成1亿元B轮融资，历史融资金额为5000万元。", null],
    ["今年以来累计融资3亿元，本次融资规模1亿元。", "1亿元"],
    ["今年以来本轮融资总额为1亿元。", "1亿元"],
  ];
  const ids: string[] = [];
  for (const [i, [summary]] of cases.entries()) {
    ids.push(await publish({ at: "2026-06-04T02:00:00Z", title: `归属测试公司${i}完成A轮融资`, summary }));
  }
  await rebuildFundingRounds();
  const rows = new Map((await daily()).rows.map((row) => [row.id, row]));
  assert.deepEqual(cases.flatMap(([summary, expected], i) => {
    const actual = rows.get(ids[i]!)?.amount;
    return actual === expected ? [] : [[summary, expected, actual]];
  }), []);
});

test("a completed round keeps its own amount when later clauses describe other amounts", async () => {
  const cases: [string, string | null][] = [
    ["今年以来公司完成总额1亿元A轮融资，历史融资明细未公开，公司历年融资规模达到3亿元。", "1亿元"],
    ["今年以来公司完成总额1亿元A轮融资。", "1亿元"],
    ["今年以来公司完成规模超1亿元A轮融资，历史融资明细未公开，旗下子公司融资规模达到3亿元。", "超1亿元"],
    ["今年以来公司完成规模超1亿元A轮融资。", "超1亿元"],
    ["今年以来公司完成总额1亿元B轮融资，历史融资明细未公开，公司历年融资规模达到3亿元。", null],
    ["今年以来公司完成累计总额1亿元A轮融资，本轮融资5000万元。", "5000万元"],
    ["今年以来公司已完成A轮融资总额3亿元，历史融资明细未公开，公司历年融资规模达到5亿元。", null],
    ["今年以来A轮融资规模达到3亿元，历史融资明细未公开，本轮融资5000万元。", "5000万元"],
    ["首笔融资完成后，公司又完成1亿元A轮融资。", "1亿元"],
    ["今年以来，首笔融资到账后，公司又完成1亿元A轮融资。", "1亿元"],
    ["首笔融资完成后，公司又完成1亿元B轮融资。", null],
    ["首笔融资完成后，公司融资总额达到3亿元。", null],
    ["首笔融资完成后，旗下子公司又完成3亿元A轮融资。", null],
    ["公司完成A轮融资，公司历年融资规模达到3亿元。", null],
    ["公司完成A轮融资，旗下子公司融资规模达到3亿元。", null],
    ["公司完成A轮融资，北湾科技又完成3亿元A轮融资。", null],
    ["公司完成A轮融资，北湾科技融资规模达到3亿元。", null],
    ["今年以来旗下子公司完成总额3亿元A轮融资，本轮融资1亿元。", "1亿元"],
    ["公司完成A轮融资，融资金额为1亿元。", "1亿元"],
    ["公司完成A轮融资，公司融资规模为1亿元。", "1亿元"],
    ["公司完成A轮融资，年内融资总额达到3亿元。", null],
  ];
  const ids: string[] = [];
  for (const [i, [summary]] of cases.entries()) {
    ids.push(await publish({ at: "2026-06-05T02:00:00Z", title: `直接披露测试公司${i}完成A轮融资`, summary }));
  }
  await rebuildFundingRounds();
  const rows = new Map((await daily()).rows.map((row) => [row.id, row]));
  assert.deepEqual(cases.flatMap(([summary, expected], i) => {
    const actual = rows.get(ids[i]!)?.amount;
    return actual === expected ? [] : [[summary, expected, actual]];
  }), []);
});

test("the amount must describe a completed financing rather than activity about the round", async () => {
  const cases: [string, string | null][] = [
    ["今年以来公司获得总额3亿元A轮融资意向，本轮融资1亿元。", "1亿元"],
    ["今年以来公司获得总额3亿元A轮融资意向。", null],
    ["今年以来公司获得总额1亿元A轮融资。", "1亿元"],
    ["今年以来公司完成总额3亿元A轮融资路演，本轮融资1亿元。", "1亿元"],
    ["今年以来公司完成总额3亿元A轮融资路演。", null],
    ["今年以来公司完成总额3亿元A轮融资洽谈，本轮融资1亿元。", "1亿元"],
    ["今年以来公司完成规模超1亿元A轮融资。", "超1亿元"],
    ["今年以来公司完成总额3亿元A轮融资的首期交割，本轮融资1亿元。", "1亿元"],
    ["首笔融资完成后，公司又获得3亿元A轮融资意向，本轮融资1亿元。", "1亿元"],
    ["首笔融资完成后，公司又获得3亿元A轮融资意向。", null],
    ["首笔融资完成后，公司又获得3亿元A轮融资授信。", null],
    ["首笔融资完成后，公司又完成3亿元A轮融资的消息不实，本轮融资1亿元。", "1亿元"],
    ["首笔融资完成后，公司又完成3亿元A轮融资的消息不实。", null],
    ["首笔融资完成后，公司又完成1亿元A轮融资。", "1亿元"],
    ["公司否认已经完成3亿元A轮融资，本轮融资1亿元。", "1亿元"],
    ["公司完成3亿元A轮融资路演，本轮融资1亿元。", "1亿元"],
    ["今年以来公司完成3亿元A轮融资路演，历史融资明细未公开，本轮融资1亿元。", "1亿元"],
    ["今年以来公司完成总额3亿元A轮融资的准备工作，本轮融资1亿元。", "1亿元"],
    ["今年以来公司完成总额1亿元A轮融资已交割。", "1亿元"],
    ["今年以来公司完成总额1亿元A轮融资用于扩产。", "1亿元"],
  ];
  const ids: string[] = [];
  for (const [i, [summary]] of cases.entries()) {
    ids.push(await publish({ at: "2026-06-06T02:00:00Z", title: `交易宾语测试公司${i}完成A轮融资`, summary }));
  }
  await rebuildFundingRounds();
  const rows = new Map((await daily()).rows.map((row) => [row.id, row]));
  assert.deepEqual(cases.flatMap(([summary, expected], i) => {
    const actual = rows.get(ids[i]!)?.amount;
    return actual === expected ? [] : [[summary, expected, actual]];
  }), []);
});

test("only statements about the financing itself change a completed round's amount attribution", async () => {
  const completed = "今年以来公司完成总额1亿元A轮融资";
  const cases: [string, string | null][] = [
    ...["并引入新投资方", "并将用于研发", "并宣布扩产", "由新湾资本领投", "但否认此前估值传闻"].flatMap((suffix, i): [string, string | null][] => [
      [completed + suffix + "。", "1亿元"],
      [completed + suffix + (i % 2 ? "，2022年融资规模达到3亿元。" : "，以往融资规模达到3亿元。"), "1亿元"],
    ]),
    ["首笔融资完成后，公司又完成1亿元A轮融资并引入新投资方。", "1亿元"],
    ["今年以来公司完成1亿元A轮融资并引入新投资方，历史融资明细未公开。", "1亿元"],
    ["公司完成1亿元A轮融资但否认红杉资本参与。", "1亿元"],
    ["今年以来公司获得总额3亿元A轮融资意向，以往融资规模达到5亿元。", null],
    ["今年以来公司获得总额3亿元A轮融资意向，2022年融资规模达到5亿元。", null],
    ["今年以来公司获得总额3亿元A轮融资意向，北湾科技融资规模达到5亿元。", null],
    ["今年以来公司获得总额3亿元A轮融资意向，本轮融资1亿元。", "1亿元"],
    ["今年以来公司完成总额3亿元A轮融资但否认已完成该轮融资，本轮融资1亿元。", "1亿元"],
    ["今年以来公司完成总额3亿元A轮融资但否认完成A轮融资，本轮融资1亿元。", "1亿元"],
    ["今年以来公司完成总额3亿元A轮融资并未完成A轮融资。", null],
    [completed + "但否认A轮融资的估值传闻。", "1亿元"],
    [completed + "但否认该轮融资的估值传闻。", "1亿元"],
    ["今年以来公司完成总额3亿元A轮融资但否认这笔融资。", null],
    ["公司否认已完成A轮融资金额为3亿元，本轮融资1亿元。", "1亿元"],
    ["首笔融资完成后，公司又完成3亿元A轮融资的消息不实，本轮融资1亿元。", "1亿元"],
    ["今年以来公司完成总额3亿元A轮融资并未完成交割，本轮融资1亿元。", "1亿元"],
    ["今年以来公司完成总额3亿元A轮融资洽谈，2022年融资规模达到5亿元。", null],
  ];
  const ids: string[] = [];
  for (const [i, [summary]] of cases.entries()) {
    ids.push(await publish({ at: "2026-06-07T02:00:00Z", title: `补述边界测试公司${i}完成A轮融资`, summary }));
  }
  await rebuildFundingRounds();
  const rows = new Map((await daily()).rows.map((row) => [row.id, row]));
  assert.deepEqual(cases.flatMap(([summary, expected], i) => {
    const actual = rows.get(ids[i]!)?.amount;
    return actual === expected ? [] : [[summary, expected, actual]];
  }), []);
});

test("a negated completion or settlement removes only the amount for its own financing", async () => {
  const claimed = "今年以来公司完成总额3亿元A轮融资";
  const completed = "今年以来公司完成总额1亿元A轮融资";
  const cases: [string, string | null][] = [
    ...[
      "但未完成交割",
      "但尚未完成资金交割",
      "但尚未完成股权交割",
      "但尚未完成本轮融资交割",
      "但公司尚未完成交割",
      "但云湾科技未能完成该轮融资",
      "但资金尚未到账",
      "并未实际到账",
      "但资金并未到账",
      "但公司并未实际完成本轮融资",
      "但股权交割尚未完成",
      "但尚未全额到账",
      "但尚未签署增资协议",
      "但否认完成A轮融资的说法",
      "但否认已完成这笔融资的说法",
      "但否认该笔融资已经完成",
    ].flatMap((suffix): [string, string | null][] => [
      [claimed + suffix + "。", null],
      [claimed + suffix + "，本轮融资1亿元。", "1亿元"],
    ]),
    ["首笔融资完成后，公司又完成3亿元A轮融资但尚未完成资金交割，本轮融资1亿元。", "1亿元"],
    [claimed + "但公司尚未完成交割，以往融资规模5亿元。", null],
    [claimed + "但否认完成A轮融资的说法，北湾科技融资规模5亿元。", null],
    ...[
      "但否认A轮融资估值为3亿元的说法",
      "但否认A轮融资的投资人名单",
      "但否认已经完成B轮融资的说法",
      "但尚未完成B轮资金交割",
      "但B轮融资资金尚未到账",
      "但北湾科技尚未完成融资交割",
      "但公司尚未完成研发",
      "但公司并未实际完成扩产",
      "但尚未签署采购协议",
      "并由新湾资本领投",
      "并将用于研发",
      "并已完成资金交割",
    ].map((suffix): [string, string] => [completed + suffix + "。", "1亿元"]),
  ];
  const ids: string[] = [];
  for (const [i, [summary]] of cases.entries()) {
    const company = `云湾${i}科技`;
    ids.push(await publish({
      at: "2026-06-08T02:00:00Z",
      title: `${company}完成A轮融资`,
      summary: summary.replace("云湾科技", company),
    }));
  }
  await rebuildFundingRounds();
  const rows = new Map((await daily()).rows.map((row) => [row.id, row]));
  assert.deepEqual(cases.flatMap(([summary, expected], i) => {
    const actual = rows.get(ids[i]!)?.amount;
    return actual === expected ? [] : [[summary, expected, actual]];
  }), []);
});

test("current-round denials take precedence in either order of the coordinated financing statements", async () => {
  const claimed = "今年以来公司完成总额3亿元A轮融资";
  const completed = "今年以来公司完成总额1亿元A轮融资";
  const otherRound = "否认完成B轮融资";
  const cases: [string, string | null][] = [
    ...["否认完成A轮融资", "尚未完成A轮融资交割", "A轮融资资金尚未到账"].flatMap((currentRound) =>
      [[otherRound, currentRound], [currentRound, otherRound]].flatMap(([first, second]): [string, string | null][] => [
        [`${claimed}但${first}且${second}。`, null],
        [`${claimed}但${first}且${second}，本轮融资1亿元。`, "1亿元"],
      ])),
    [`${claimed}但${otherRound}且否认完成C轮融资且云湾科技尚未完成A轮融资交割。`, null],
    [`${claimed}但${otherRound}且公司并未完成本轮交割，本轮融资1亿元。`, "1亿元"],
    [`${completed}但${otherRound}。`, "1亿元"],
    [`${completed}但B轮融资资金尚未到账。`, "1亿元"],
    [`${completed}但${otherRound}且已完成A轮融资交割。`, "1亿元"],
    [`${completed}但${otherRound}且A轮融资资金已到账。`, "1亿元"],
    [`${completed}但${otherRound}且北湾科技并未完成A轮融资交割。`, "1亿元"],
    [`${completed}但${otherRound}且否认A轮融资的估值传闻。`, "1亿元"],
  ];
  const ids: string[] = [];
  for (const [i, [summary]] of cases.entries()) {
    const company = `浮屿${i}科技`;
    ids.push(await publish({
      at: "2026-06-09T02:00:00Z",
      title: `${company}完成A轮融资`,
      summary: summary.replace("云湾科技", company),
    }));
  }
  await rebuildFundingRounds();
  const rows = new Map((await daily()).rows.map((row) => [row.id, row]));
  assert.deepEqual(cases.flatMap(([summary, expected], i) => {
    const actual = rows.get(ids[i]!)?.amount;
    return actual === expected ? [] : [[summary, expected, actual]];
  }), []);
});

test("a financing reference distinguishes the last named round from the current round", async () => {
  const cases: [string, string, string | null][] = [
    ...["A", "B"].flatMap((round) => {
      const other = round === "A" ? "B" : "A";
      return ([
        ["该轮", true], ["本轮", false], [`${round}轮`, false], [`${other}轮`, true],
      ] as const).flatMap(([reference, preserve]): [string, string, string | null][] => {
        const statement = `今年以来公司完成总额${preserve ? 1 : 3}亿元${round}轮融资但否认完成${other}轮融资且${reference}融资资金尚未到账`;
        return [
          [round, statement + "。", preserve ? "1亿元" : null],
          [round, statement + `，本轮融资${preserve ? 2 : 1}亿元。`, "1亿元"],
        ];
      });
    }),
    ...["该轮", "本轮"].flatMap((reference): [string, string, string | null][] => {
      const statement = `今年以来公司完成总额3亿元A轮融资但尚未完成${reference}融资交割`;
      return [["A", statement + "。", null], ["A", statement + "，本轮融资1亿元。", "1亿元"]];
    }),
    ["A", "今年以来公司完成总额1亿元A轮融资但否认完成B轮融资且尚未完成该轮融资交割。", "1亿元"],
    ["A", "今年以来公司完成总额1亿元A轮融资但否认完成B轮融资且否认完成C轮融资且该轮融资资金尚未到账。", "1亿元"],
    ["A", "今年以来公司完成总额1亿元A轮融资但否认完成B轮融资且A轮融资资金已经到账。", "1亿元"],
  ];
  const ids: string[] = [];
  for (const [i, [round, summary]] of cases.entries()) {
    ids.push(await publish({
      at: "2026-06-10T02:00:00Z",
      title: `松屿${i}科技完成${round}轮融资`,
      summary,
    }));
  }
  await rebuildFundingRounds();
  const rows = new Map((await daily()).rows.map((row) => [row.id, row]));
  assert.deepEqual(cases.flatMap(([, summary, expected], i) => {
    const actual = rows.get(ids[i]!)?.amount;
    return actual === expected ? [] : [[summary, expected, actual]];
  }), []);
});

test("historical financing with a month or stage cannot replace an unsupported round amount", async () => {
  const completed = "今年以来公司完成总额1亿元A轮融资但否认完成B轮融资且该轮融资资金尚未到账";
  const disputed = "今年以来公司完成总额2亿元A轮融资但否认完成B轮融资且本轮融资资金尚未到账";
  const cases: [string, string | null][] = [
    [completed + "。", "1亿元"],
    [disputed + "。", null],
    [disputed + "，本轮融资1亿元。", "1亿元"],
    ...["2022年种子轮融资", "2022年6月融资", "该公司2022年6月的A轮融资"].flatMap((historical): [string, string | null][] => [
      [`${completed}，${historical}规模达到3亿元。`, "1亿元"],
      [`${disputed}，${historical}规模达到3亿元。`, null],
      [`${disputed}，${historical}规模达到3亿元，本轮融资1亿元。`, "1亿元"],
    ]),
    ["2026年6月A轮融资金额为1亿元。", "1亿元"],
    ["2026年A轮融资金额为1亿元。", "1亿元"],
  ];
  const ids: string[] = [];
  for (const [i, [summary]] of cases.entries()) {
    ids.push(await publish({
      at: "2026-06-11T02:00:00Z",
      title: `澄屿${i}科技完成A轮融资`,
      summary,
    }));
  }
  await rebuildFundingRounds();
  const rows = new Map((await daily()).rows.map((row) => [row.id, row]));
  assert.deepEqual(cases.flatMap(([summary, expected], i) => {
    const actual = rows.get(ids[i]!)?.amount;
    return actual === expected ? [] : [[summary, expected, actual]];
  }), []);
});

test("a dated amount belongs to the confirmed funding round across the publication year boundary", async () => {
  const crossYear = "2025年12月A轮融资金额为1亿元";
  const other = "2026年1月B轮融资金额为3亿元";
  const cases: [string, string | null][] = [
    [crossYear + "。", "1亿元"],
    [`${crossYear}，${other}。`, "1亿元"],
    [`${crossYear}，2026年B轮融资规模为3亿元。`, "1亿元"],
    [`${crossYear}，年内累计融资3亿元。`, "1亿元"],
    [`${other}，${crossYear}。`, "1亿元"],
    ["去年12月A轮融资金额为1亿元。", "1亿元"],
    ["2026年1月A轮融资金额为1亿元。", "1亿元"],
    ["B轮融资金额为3亿元。", null],
    [other + "。", null],
    ["公司完成3亿元B轮融资。", null],
    [`${other}，本轮融资金额为1亿元。`, "1亿元"],
    [`上轮A轮融资金额为3亿元，${other}。`, null],
    ["历史A轮融资金额为3亿元，本轮融资金额为1亿元。", "1亿元"],
    [`2025年12月历史A轮融资规模为3亿元，${other}。`, null],
    [`公司完成总额2亿元A轮融资但本轮融资资金尚未到账，${crossYear}。`, null],
    [`公司完成总额2亿元A轮融资但本轮融资资金尚未到账，${crossYear}，本轮融资1亿元。`, "1亿元"],
    ["公司融资情况披露如下，2025年12月A轮融资金额为1亿元。", "1亿元"],
  ];
  const ids: string[] = [];
  for (const [i, [summary]] of cases.entries()) {
    ids.push(await publish({
      at: "2026-01-03T02:00:00Z",
      title: `柏屿${i}科技完成A轮融资`,
      summary,
    }));
  }
  await rebuildFundingRounds();
  const rows = new Map((await daily("2026-01-03")).rows.map((row) => [row.id, row]));
  assert.deepEqual(cases.flatMap(([summary, expected], i) => {
    const actual = rows.get(ids[i]!)?.amount;
    return actual === expected ? [] : [[summary, expected, actual]];
  }), []);
});

test("explicit current funding disclosure takes priority over dated same-label amounts", async () => {
  const current = "本轮融资金额为1亿元";
  const undisclosed = "本轮融资金额未披露";
  const cases: [string, string | null][] = [
    ...["2022年A轮融资金额为3亿元", "2025年12月A轮融资金额为3亿元"].flatMap((dated): [string, string | null][] => [
      [`${dated}，${current}。`, "1亿元"],
      [`${current}，${dated}。`, "1亿元"],
      [`${undisclosed}，${dated}。`, null],
      [`${dated}，${undisclosed}。`, null],
    ]),
    [`2022年A轮融资金额为3亿元（历史披露），${current}。`, "1亿元"],
    ["2022年A轮融资金额为3亿元（上一次交割）。", null],
    ["去年12月A轮融资金额为3亿元（历史披露）。", null],
    [`2022年A轮融资金额为3亿元，以上为历史融资数据，${current}。`, "1亿元"],
    ["2022年A轮融资金额为3亿元，以上为历史融资数据。", null],
    [`2022年A轮融资金额为3亿元。以上为历史融资数据，${current}。`, "1亿元"],
    ["2025年12月A轮融资金额为3亿元。上述为历史披露。", null],
    [`2025年12月A轮融资金额为3亿元。${undisclosed}。`, null],
    [`2025年12月A轮融资金额为3亿元。${current}。`, "1亿元"],
    ["北湾科技2025年12月A轮融资金额为3亿元。", null],
    [`北湾科技2025年12月A轮融资金额为3亿元，${current}。`, "1亿元"],
    ["2025年12月A轮融资金额为1亿元（公司公告），2026年1月B轮融资金额为3亿元。", "1亿元"],
    ["2025年12月A轮融资金额为1亿元，北湾科技本轮融资金额未披露。", "1亿元"],
    ["2025年12月B轮融资金额为3亿元。", null],
    [`2026年1月A轮融资金额为3亿元，${current}。`, "1亿元"],
    [`${undisclosed}，2026年1月A轮融资金额为3亿元。`, null],
    ["2026年1月A轮融资金额为3亿元（历史披露）。", null],
    ["2026年1月A轮融资金额为1亿元。", "1亿元"],
    ["2022年A轮融资金额为3亿元（历史披露），2025年12月A轮融资金额为1亿元。", "1亿元"],
  ];
  const ids: string[] = [];
  for (const [i, [summary]] of cases.entries()) {
    ids.push(await publish({
      at: "2026-01-03T02:00:00Z",
      title: `岚屿${i}科技完成A轮融资`,
      summary,
    }));
  }
  await rebuildFundingRounds();
  const rows = new Map((await daily("2026-01-03")).rows.map((row) => [row.id, row]));
  assert.deepEqual(cases.flatMap(([summary, expected], i) => {
    const actual = rows.get(ids[i]!)?.amount;
    return actual === expected ? [] : [[summary, expected, actual]];
  }), []);
});

test("a funding topic without an amount can change which transaction the next disclosure describes", async () => {
  const cases: [string, string | null][] = [
    ...[true, false].flatMap((hasDatedAmount) => ["，", "。"].flatMap((boundary) =>
      ([
        ["云湾科技完成A轮融资", true],
        ["公司宣布完成B轮融资", false],
        ["北湾科技宣布完成A轮融资", false],
        ["北湾科技完成B轮融资", false],
      ] as const).flatMap(([topic, sameTransaction]): [string, string | null][] => {
        const first = hasDatedAmount ? `2025年12月A轮融资金额为${sameTransaction ? 2 : 1}亿元` : "融资事项见公告";
        const readable = hasDatedAmount || boundary === "，";
        const fallback = hasDatedAmount ? "1亿元" : null;
        return [
          [`${first}${boundary}${topic}，本轮融资金额为${sameTransaction ? 1 : 3}亿元。`, sameTransaction && readable ? "1亿元" : fallback],
          [`${first}${boundary}${topic}，本轮融资金额未披露。`, sameTransaction ? null : fallback],
        ];
      }))),
    ["2026年1月A轮融资金额为1亿元。公司完成B轮融资，本轮融资规模为3亿元。", "1亿元"],
    ["2025年12月A轮融资金额为1亿元。北湾科技宣布完成新一轮融资，本轮融资金额为3亿元。", "1亿元"],
    ["2025年12月A轮融资金额为1亿元。北湾科技本轮融资金额未披露，本轮融资金额为3亿元。", "1亿元"],
    ["2025年12月A轮融资金额为2亿元。公司完成B轮融资，公司确认A轮融资，本轮融资金额为1亿元。", "1亿元"],
    ["2025年12月A轮融资金额为2亿元。北湾科技完成B轮融资，云湾科技披露A轮融资，本轮融资金额为1亿元。", "1亿元"],
    ["2025年12月A轮融资金额为2亿元。北湾科技完成A轮融资，云湾科技披露A轮融资，本轮融资金额未披露。", null],
    ["2025年12月A轮融资金额为1亿元。北湾科技完成B轮融资，该公司完成A轮融资，本轮融资金额为3亿元。", "1亿元"],
    ["2025年12月A轮融资金额为1亿元。公司否认完成B轮融资，本轮融资金额未披露。", null],
    ["2025年12月A轮融资金额为1亿元，北湾科技A轮融资金额为3亿元。", "1亿元"],
    ["2025年12月A轮融资金额为2亿元，云湾科技A轮融资金额为1亿元。", "1亿元"],
    ["2025年12月A轮融资金额为1亿元，北湾科技完成B轮融资，A轮融资金额为3亿元。", "1亿元"],
    ["2025年12月A轮融资金额为2亿元，北湾科技完成B轮融资，云湾科技A轮融资金额为1亿元。", "1亿元"],
    ["2025年12月A轮融资金额为1亿元。北湾科技有限公司完成B轮融资，本轮融资金额为3亿元。", "1亿元"],
    ["2025年12月A轮融资金额为2亿元。北湾科技有限公司完成B轮融资，云湾科技有限公司完成A轮融资，本轮融资金额为1亿元。", "1亿元"],
  ];
  const ids: string[] = [];
  for (const [i, [summary]] of cases.entries()) {
    const company = `溪屿${i}科技`;
    ids.push(await publish({
      at: "2026-01-03T02:00:00Z",
      title: `${company}完成A轮融资`,
      summary: summary.replaceAll("云湾科技", company),
    }));
  }
  await rebuildFundingRounds();
  const rows = new Map((await daily("2026-01-03")).rows.map((row) => [row.id, row]));
  assert.deepEqual(cases.flatMap(([summary, expected], i) => {
    const actual = rows.get(ids[i]!)?.amount;
    return actual === expected ? [] : [[summary, expected, actual]];
  }), []);
});

test("historical financing does not change the active transaction of a later disclosure", async () => {
  const cases: [string, string | null][] = [
    ...[true, false].flatMap((withDate) => ["，", "。"].flatMap((boundary) =>
      [
        "此前公司完成种子轮融资",
        "此前，公司已完成Pre-A轮融资",
        "上轮北湾科技完成种子轮融资",
        "公司以前完成Pre-A轮融资",
      ].flatMap((historical): [string, string | null][] => {
        const opening = withDate ? "2025年12月A轮融资金额为3亿元" : "公司宣布完成A轮融资";
        const readable = withDate || boundary === "，";
        return [
          [`${opening}${boundary}${historical}，本轮融资金额为1亿元。`, readable ? "1亿元" : null],
          [`${opening}${boundary}${historical}，本轮融资金额未披露。`, null],
        ];
      }))),
    ...["公司宣布完成B轮融资", "北湾科技宣布完成B轮融资"].flatMap((other): [string, string | null][] => [
      [`2025年12月A轮融资金额为1亿元。${other}，本轮融资金额为3亿元。`, "1亿元"],
      [`2025年12月A轮融资金额为1亿元。${other}，本轮融资金额未披露。`, "1亿元"],
      [`2025年12月A轮融资金额为2亿元。${other}，云湾科技确认A轮融资，本轮融资金额为1亿元。`, "1亿元"],
      [`2025年12月A轮融资金额为1亿元，此前，公司完成种子轮融资。${other}，本轮融资金额为3亿元。`, "1亿元"],
      [`2025年12月A轮融资金额为1亿元，此前，公司完成种子轮融资。${other}，本轮融资金额未披露。`, "1亿元"],
      [`2025年12月A轮融资金额为1亿元。${other}，此前云湾科技完成种子轮融资，本轮融资金额为3亿元。`, "1亿元"],
    ]),
    ["公司宣布完成A轮融资，此前，公司完成1亿元A轮融资。", null],
    ["2025年12月A轮融资金额为3亿元。此前，公司完成种子轮融资，云湾科技本轮融资金额为1亿元。", "1亿元"],
  ];
  const ids: string[] = [];
  for (const [i, [summary]] of cases.entries()) {
    const company = `澜屿${i}科技`;
    ids.push(await publish({
      at: "2026-01-03T02:00:00Z",
      title: `${company}完成A轮融资`,
      summary: summary.replaceAll("云湾科技", company),
    }));
  }
  await rebuildFundingRounds();
  const rows = new Map((await daily("2026-01-03")).rows.map((row) => [row.id, row]));
  assert.deepEqual(cases.flatMap(([summary, expected], i) => {
    const actual = rows.get(ids[i]!)?.amount;
    return actual === expected ? [] : [[summary, expected, actual]];
  }), []);
});

test("an independent financing announcement ends a historical aside within the same sentence", async () => {
  const dated = "2025年12月A轮融资金额为1亿元";
  const confirmed = "公司完成A轮融资";
  const cases: [string, string | null][] = [
    ...[true, false].flatMap((hasDate) => ["，", "。"].flatMap((boundary) =>
      ["公司又完成B轮融资", "北湾科技宣布完成B轮融资"].flatMap((event): [string, string | null][] => {
        const first = hasDate ? dated : confirmed;
        const fallback = hasDate ? "1亿元" : null;
        const lead = `${first}，公司此前完成种子轮融资${boundary}${event}`;
        return [
          [`${lead}，本轮融资金额为3亿元。`, fallback],
          [`${lead}，本轮融资金额未披露。`, fallback],
        ];
      }))),
    [`${dated}。公司此前完成Pre-A轮融资，公司又完成B轮融资，本轮融资金额为3亿元。`, "1亿元"],
    [`${dated}。此前，公司完成种子轮融资，北湾科技宣布完成B轮融资，本轮融资金额为3亿元。`, "1亿元"],
    [`${dated}。此前，公司宣布完成种子轮融资，本轮融资金额为2亿元。`, "2亿元"],
    [`${dated}。此前，公司又完成Pre-A轮融资，本轮融资金额未披露。`, null],
    [`${dated}，此前，公司完成种子轮融资，公司完成Pre-A轮融资，本轮融资金额为2亿元。`, "2亿元"],
    [`${dated}。公司此前完成种子轮融资，公司又完成交付，本轮融资金额为2亿元。`, "2亿元"],
    [`${confirmed}，公司此前完成种子轮融资，本轮融资金额为1亿元。`, "1亿元"],
    [`${dated}。公司此前完成种子轮融资，本轮融资金额未披露。`, null],
    [`${dated}。公司此前完成种子轮融资，北湾科技宣布完成B轮融资，云湾科技确认A轮融资，本轮融资金额为2亿元。`, "2亿元"],
    [`${dated}，公司此前完成种子轮融资，公司又完成B轮融资，公司确认A轮融资，本轮融资金额未披露。`, null],
    [`${confirmed}，公司此前完成种子轮融资，北湾科技宣布完成B轮融资，云湾科技确认A轮融资，本轮融资金额为1亿元。`, "1亿元"],
  ];
  const ids: string[] = [];
  for (const [i, [summary]] of cases.entries()) {
    const company = `榆屿${i}科技`;
    ids.push(await publish({
      at: "2026-01-03T02:00:00Z",
      title: `${company}完成A轮融资`,
      summary: summary.replaceAll("云湾科技", company),
    }));
  }
  await rebuildFundingRounds();
  const rows = new Map((await daily("2026-01-03")).rows.map((row) => [row.id, row]));
  assert.deepEqual(cases.flatMap(([summary, expected], i) => {
    const actual = rows.get(ids[i]!)?.amount;
    return actual === expected ? [] : [[summary, expected, actual]];
  }), []);
});

test("relative dates preserve the historical financing topic only when anchored to an earlier year", async () => {
  const dated = "2025年12月A轮融资金额为3亿元";
  const confirmed = "公司宣布完成A轮融资";
  const historical = "此前公司于2022年完成种子轮融资";
  const current = "本轮融资金额为1亿元";
  const withheld = "本轮融资金额未披露";
  const cases: [string, string | null][] = [
    ...[true, false].flatMap((hasDate) => ["，", "。"].flatMap((boundary) =>
      ["同年", "同年12月", "次年", "当年"].flatMap((relative): [string, string | null][] => {
        const first = hasDate ? dated : confirmed;
        const lead = `${first}，${historical}${boundary}${relative}公司又完成Pre-A轮融资`;
        return [
          [`${lead}，${current}。`, hasDate || boundary === "，" ? "1亿元" : null],
          [`${lead}，${withheld}。`, null],
        ];
      }))),
    [`${dated}。${historical}，当年公司宣布完成Pre-A轮融资，${current}。`, "1亿元"],
    [`${dated}。${historical}，当时公司又完成Pre-A轮融资，${current}。`, "1亿元"],
    [`${dated}。此前，公司于2022年完成种子轮融资，北湾科技同年确认Pre-A轮融资，${current}。`, "1亿元"],
    [`${dated}。此前，公司于2022年完成种子轮融资，同年公司又完成Pre-A轮融资。`, "3亿元"],
    [`${dated}。${historical}，同年公司完成Pre-A轮融资，${current}。`, "1亿元"],
    [`${dated}。${historical}，公司又完成B轮融资，本轮融资金额为1亿元。`, "3亿元"],
    [`${dated}。${historical}，同年又完成Pre-A轮融资，北湾科技宣布完成B轮融资，${withheld}。`, "3亿元"],
    [`${dated}。${historical}，同年又完成Pre-A轮融资，北湾科技宣布完成B轮融资，云湾科技确认A轮融资，${current}。`, "1亿元"],
    [`${dated}。此前公司于2024年完成种子轮融资，次年公司又完成Pre-A轮融资，次年公司又完成B轮融资，${withheld}。`, "3亿元"],
    [`${dated}。此前公司于2025年完成种子轮融资，次年公司又完成B轮融资，${withheld}。`, "3亿元"],
    [`${dated}。此前公司在2022年营收达3亿元，同年公司又完成B轮融资，${withheld}。`, "3亿元"],
    [`${confirmed}，公司经营情况见公告，同年公司又完成1亿元A轮融资。`, "1亿元"],
    [`${confirmed}，${historical}，2023年公司又完成Pre-A轮融资，${current}。`, "1亿元"],
  ];
  const ids: string[] = [];
  for (const [i, [summary]] of cases.entries()) {
    const company = `槐屿${i}科技`;
    ids.push(await publish({
      at: "2026-01-03T02:00:00Z",
      title: `${company}完成A轮融资`,
      summary: summary.replaceAll("云湾科技", company),
    }));
  }
  await rebuildFundingRounds();
  const rows = new Map((await daily("2026-01-03")).rows.map((row) => [row.id, row]));
  assert.deepEqual(cases.flatMap(([summary, expected], i) => {
    const actual = rows.get(ids[i]!)?.amount;
    return actual === expected ? [] : [[summary, expected, actual]];
  }), []);
});

test("relative years use the date of the financing event within a historical clause", async () => {
  const dated = "2025年12月A轮融资金额为1亿元";
  const confirmed = "公司完成A轮融资";
  const cases: [string, string | null][] = [
    ...[
      "此前公司于2022年成立并于2025年完成种子轮融资",
      "此前公司于2023年完成种子轮融资并于2025年完成Pre-A轮融资",
      "此前公司于2025年完成种子轮融资并于2024年启动研发",
      "此前公司于2024年启动研发并于2025年完成种子轮融资",
      "此前公司于2022年成立，2025年完成种子轮融资",
      "此前公司于2022年成立，种子轮融资发生于2025年",
      "此前公司于2022年成立并完成种子轮融资",
      "此前公司完成种子轮融资并于2022年启动研发",
      "此前公司于2022年完成种子轮融资并完成Pre-A轮融资",
    ].flatMap((history): [string, string | null][] => [
      [`${dated}。${history}，次年公司又完成B轮融资，本轮融资金额为3亿元。`, "1亿元"],
      [`${dated}。${history}，次年北湾科技宣布完成B轮融资，本轮融资金额未披露。`, "1亿元"],
      [`${confirmed}，${history}，次年公司又完成B轮融资，本轮融资金额为3亿元。`, null],
    ]),
    ["2025年12月A轮融资金额为3亿元。此前公司于2022年成立并于2024年完成种子轮融资，次年公司又完成Pre-A轮融资，本轮融资金额为1亿元。", "1亿元"],
    ["2025年12月A轮融资金额为3亿元。此前公司于2023年完成种子轮融资并于2025年启动研发，次年公司又完成Pre-A轮融资，本轮融资金额未披露。", null],
    ["2025年12月A轮融资金额为3亿元。此前公司于2023年完成种子轮融资并于2025年启动研发，同年公司又完成Pre-A轮融资，本轮融资金额为1亿元。", "1亿元"],
    ["2025年12月A轮融资金额为3亿元。此前公司于2023年完成种子轮融资并于2022年完成Pre-A轮融资，次年公司又完成B轮融资，本轮融资金额为1亿元。", "1亿元"],
    [`${dated}，此前公司于2022年成立并于2025年完成种子轮融资。次年公司又完成B轮融资，本轮融资金额为3亿元。`, "1亿元"],
  ];
  const ids: string[] = [];
  for (const [i, [summary]] of cases.entries()) {
    ids.push(await publish({
      at: "2026-01-03T02:00:00Z",
      title: `桂屿${i}科技完成A轮融资`,
      summary,
    }));
  }
  await rebuildFundingRounds();
  const rows = new Map((await daily("2026-01-03")).rows.map((row) => [row.id, row]));
  assert.deepEqual(cases.flatMap(([summary, expected], i) => {
    const actual = rows.get(ids[i]!)?.amount;
    return actual === expected ? [] : [[summary, expected, actual]];
  }), []);
});

test("historical financing dates use the same calendar grammar before and after the event", async () => {
  const dated = "2025年12月A轮融资金额为3亿元";
  const current = "本轮融资金额为1亿元";
  const withheld = "本轮融资金额未披露";
  const cases: [string, string | null][] = [
    ...["2024年", "2024年6月", "2024年6月15日", "2024年底"].flatMap((date) =>
      [`此前公司于${date}完成种子轮融资`, `此前种子轮融资发生于${date}`].flatMap((history) =>
        ["同年", "次年"].flatMap((relative): [string, string | null][] => [
          [`${dated}。${history}，${relative}公司又完成Pre-A轮融资，${current}。`, "1亿元"],
          [`${dated}。${history}，${relative}公司又完成Pre-A轮融资，${withheld}。`, null],
        ]))),
    ...[
      "此前公司于2022年6月15日成立并于2025年12月31日完成种子轮融资",
      "此前公司完成种子轮融资发生于2025年12月31日并于2024年6月15日启动研发",
      "此前公司于2025年底完成种子轮融资",
      "此前种子轮融资发生于2025年底",
    ].flatMap((history): [string, string | null][] => [
      [`2025年12月A轮融资金额为1亿元。${history}，次年公司又完成B轮融资，本轮融资金额为3亿元。`, "1亿元"],
      [`2025年12月A轮融资金额为1亿元。${history}，次年北湾科技宣布完成B轮融资，${withheld}。`, "1亿元"],
    ]),
    [`${dated}。此前公司于2022年成立并于2024年6月15日完成种子轮融资并于2025年12月31日启动研发，次年公司又完成Pre-A轮融资，${current}。`, "1亿元"],
    [`${dated}。此前种子轮融资发生于2024年6月15日并于2025年12月31日启动研发，次年公司又完成Pre-A轮融资，${withheld}。`, null],
    [`${dated}。此前2024年6月15日北湾科技完成种子轮融资，同年北湾科技又完成Pre-A轮融资，${current}。`, "1亿元"],
    [`${dated}。此前2024年北湾科技完成种子轮融资，次年北湾科技又完成Pre-A轮融资，${withheld}。`, null],
    [`公司完成A轮融资，此前公司于2024年6月15日完成种子轮融资，同年公司又完成Pre-A轮融资，${current}。`, "1亿元"],
    ["2025年12月A轮融资金额为1亿元。此前公司于2024年6月15日成立并完成种子轮融资，次年公司又完成B轮融资，本轮融资金额为3亿元。", "1亿元"],
    ["公司完成A轮融资，此前公司完成种子轮融资并于2024年6月15日启动研发，次年公司又完成B轮融资，本轮融资金额为3亿元。", null],
  ];
  const ids: string[] = [];
  for (const [i, [summary]] of cases.entries()) {
    ids.push(await publish({
      at: "2026-01-03T02:00:00Z",
      title: `柚屿${i}科技完成A轮融资`,
      summary,
    }));
  }
  await rebuildFundingRounds();
  const rows = new Map((await daily("2026-01-03")).rows.map((row) => [row.id, row]));
  assert.deepEqual(cases.flatMap(([summary, expected], i) => {
    const actual = rows.get(ids[i]!)?.amount;
    return actual === expected ? [] : [[summary, expected, actual]];
  }), []);
});

test("a funding event date takes precedence over a date describing the issuer", async () => {
  const cases: [string, string | null][] = [
    ...["云湾科技", "北湾科技"].flatMap((issuer) =>
      [
        `成立于2022年的${issuer}种子轮融资完成于2025年12月31日`,
        `成立于2022年6月15日的${issuer}种子轮融资发生于2025年底`,
        `成立于2022年的${issuer}于2025年12月31日完成种子轮融资`,
        `${issuer}成立于2022年，种子轮融资完成于2025年12月31日`,
      ].flatMap((history) => [true, false].flatMap((hasAmount): [string, string | null][] => {
        const opening = hasAmount ? "2025年12月A轮融资金额为1亿元。" : "公司完成A轮融资，";
        const expected = hasAmount ? "1亿元" : null;
        const nextIssuer = issuer === "云湾科技" ? "公司" : issuer;
        const lead = `${opening}此前${history}，次年${nextIssuer}又完成B轮融资，`;
        return [
          [lead + "本轮融资金额为3亿元。", expected],
          [lead + "本轮融资金额未披露。", expected],
        ];
      }))),
    ["2025年12月A轮融资金额为1亿元。此前成立于2022年的北湾科技完成种子轮融资，次年北湾科技又完成B轮融资，本轮融资金额为3亿元。", "1亿元"],
    ["公司完成A轮融资，此前成立于2022年的云湾科技完成种子轮融资，次年公司又完成B轮融资，本轮融资金额为3亿元。", null],
    ["2025年12月A轮融资金额为3亿元。此前成立于2022年的北湾科技种子轮融资完成于2024年12月31日，次年北湾科技又完成Pre-A轮融资，本轮融资金额为1亿元。", "1亿元"],
    ["2025年12月A轮融资金额为3亿元。此前2024年12月31日的北湾科技完成种子轮融资，次年北湾科技又完成Pre-A轮融资，本轮融资金额未披露。", null],
  ];
  const ids: string[] = [];
  const suffixes = "甲乙丙丁戊己";
  for (const [i, [summary]] of cases.entries()) {
    const company = `青屿${suffixes[Math.floor(i / suffixes.length)]}${suffixes[i % suffixes.length]}科技`;
    ids.push(await publish({
      at: "2026-01-03T02:00:00Z",
      title: `${company}完成A轮融资`,
      summary: summary.replaceAll("云湾科技", company),
    }));
  }
  await rebuildFundingRounds();
  const rows = new Map((await daily("2026-01-03")).rows.map((row) => [row.id, row]));
  assert.deepEqual(cases.flatMap(([summary, expected], i) => {
    const actual = rows.get(ids[i]!)?.amount;
    return actual === expected ? [] : [[summary, expected, actual]];
  }), []);
});

test("parity fields require last-round evidence and distinguish cumulative amounts and named investors", async () => {
  const cases = [
    { title: "澄岭科技完成A轮及A+轮融资", summary: "本轮融资3亿元。A+轮融资2亿元。", amount: "2亿元", investors: [] },
    { title: "沧屿科技完成A轮及A+轮融资", summary: "本次由云峰基金投资，A+轮由星湾资本领投。", amount: null, investors: ["星湾资本"] },
    { title: "松屿科技完成A轮及A+轮融资", summary: "本次融资3亿元，本轮由云峰基金投资。", amount: null, investors: [] },
    { title: "雪屿科技完成A轮及A+轮融资", summary: "最新一轮融资2亿元，最新一轮由星湾资本领投。", amount: "2亿元", investors: ["星湾资本"] },
    { title: "霁屿科技完成A轮及A+轮融资", summary: "最新一轮B轮将完成5亿元融资。", amount: null, investors: [] },
    { title: "绿岬科技完成F轮融资", summary: "绿岬科技完成F轮融资，远山科技、云峰科技分别完成G轮、H轮融资，H轮由红杉中国领投。", amount: null, investors: [] },
    { title: "云峰科技完成H轮融资", summary: "H轮由红杉中国领投。", amount: null, investors: ["红杉中国"] },
    { title: "暮岬科技完成A轮及A+轮融资", summary: "最新产业投资方为星湾资本出资2亿元。", amount: null, investors: [] },
    { title: "鹭屿科技完成C轮融资", summary: "鹭屿科技完成2亿元C轮融资，累计融资2亿元。", amount: "2亿元", investors: [] },
    { title: "云岬科技完成1亿美金B轮融资", summary: "B轮融资2千万元，B轮系列融资合计1亿美元。", amount: "2千万元", investors: [] },
    { title: "鲸湾科技完成1亿美金B轮融资", summary: "B轮系列融资合计1亿美元。", amount: null, investors: [] },
    { title: "杉湾科技完成A轮融资", summary: "本轮由粤科联合产业基金、云峰资本联合创投基金和联合资本投资。", amount: null, investors: ["粤科联合产业基金", "云峰资本联合创投基金", "联合资本"] },
    { title: "白榆科技完成A轮融资", summary: "本轮由星湾资本联合云峰基金领投，江北区三级基金和省市区三级基金跟投。", amount: null, investors: ["星湾资本", "云峰基金", "江北区三级基金"] },
  ];
  for (const { title, summary } of cases) await publish({ at: "2018-04-07T02:00:00Z", title, summary });
  await rebuildFundingRounds();
  const rows = new Map((await daily("2018-04-07")).rows.map((row) => [row.company, row]));
  assert.deepEqual(cases.flatMap(({ title, amount, investors }) => {
    const row = rows.get(title.slice(0, 4));
    const actual = row && { amount: row.amount, investors: [...row.investors] };
    return actual?.amount === amount && JSON.stringify(actual.investors) === JSON.stringify(investors)
      ? [] : [{ title, amount, investors, actual }];
  }), []);
});

test("joint disclosures distinguish named final rounds from an earlier investor topic", async () => {
  const cases = [
    ["枫澄科技", "本次A+轮融资2亿元，本次A+轮由星湾资本领投。", "2亿元", ["星湾资本"]],
    ["桦澄科技", "本轮A+轮融资2亿元，本轮A+轮由星湾资本领投。", "2亿元", ["星湾资本"]],
    ["柏澄科技", "本次融资2亿元，本次由星湾资本领投。", null, []],
    ["桂澄科技", "A+轮融资2亿元，A+轮由星湾资本领投。", "2亿元", ["星湾资本"]],
    ["桃澄科技", "A轮投资方名单刚披露，最新投资方为星湾资本。", null, []],
    ["榆澄科技", "A轮投资方名单刚披露，最新一轮投资方为星湾资本。", null, ["星湾资本"]],
    ["松澄科技", "A轮投资方名单刚披露。A+轮融资2亿元，最新投资方为星湾资本。", "2亿元", ["星湾资本"]],
    ["岬澄科技", "岬澄科技完成A轮及A+轮融资，最新产业投资方为星湾资本。", null, ["星湾资本"]],
    ["榕澄科技", "A轮投资方名单刚披露，12月A+轮宣布完成融资，最新投资方为星湾资本。", null, ["星湾资本"]],
    ["杉澄器件", "A轮投资方名单刚披露，2025年12月15日A+轮成功完成融资，最新投资方为星湾资本。", null, ["星湾资本"]],
    ["藻澄科技", "A轮投资方名单刚披露，12月A轮宣布完成融资，最新投资方为星湾资本。", null, []],
    ["汀澄科技", "A轮投资方名单刚披露，12月公司宣布完成融资，最新投资方为星湾资本。", null, []],
    ["梧澄科技", "A轮投资方名单刚披露，12月A+轮仍待交割，最新投资方为星湾资本。", null, []],
  ] as const;
  const expected = new Map<string, [string | null, readonly string[]]>();
  for (const [company, summary, amount, investors] of cases) {
    const id = await publish({ at: "2018-05-06T02:00:00Z", title: company + "完成A轮及A+轮融资", summary });
    expected.set(id, [amount, investors]);
  }
  await rebuildFundingRounds();
  assert.deepEqual(new Map((await daily("2018-05-06")).rows.map(({ id, amount, investors }) => [id, [amount, investors]])), expected);
});

test("a dated disclosure switches investor rounds only with a completed financing", async () => {
  const day = "2018-07-04";
  const cases = [
    ["松汀科技", "12月A+轮披露融资计划", []],
    ["稷汀科技", "12月A+轮披露融资计划且仍待交割", []],
    ["松枫科技", "12月A+轮宣布完成融资计划", []],
    ["绛汀科技", "12月A+轮宣布完成融资", ["星湾资本"]],
    ["乾汀科技", "12月A+轮已完成融资2亿元", ["星湾资本"]],
    ["望汀科技", "12月A轮宣布完成融资", []],
    ["棠汀科技", "12月公司宣布完成融资", []],
    ["槐汀科技", "12月A+轮仍待交割", []],
  ] as const;
  const expected = new Map<string, { round: string; investors: readonly string[] }>();
  for (const [company, disclosure, investors] of cases) {
    const id = await publish({
      at: day + "T02:00:00Z", title: company + "完成A轮及A+轮融资",
      summary: "A轮投资方名单刚披露，" + disclosure + "，最新投资方为星湾资本。",
    });
    expected.set(id, { round: "A+", investors });
  }
  await rebuildFundingRounds();
  const rows = (await daily(day)).rows;
  assert.deepEqual(new Map(rows.map(({ id, roundKey, investors }) => [id, { round: roundKey, investors }])), expected);
});

test("a dated settlement switches investors only for the round actually closed", async () => {
  const day = "2018-07-06";
  const prior = "2018-07-05";
  const cases = [
    ["柏汀科技", "12月A+轮已完成交割", ["星湾资本"]],
    ["芹汀科技", "12月A+轮正式完成交割", ["星湾资本"]],
    ["青榆科技", "12月A+轮已正式完成交割", ["星湾资本"]],
    ["青芷科技", "12月A+轮已正式交割", ["星湾资本"]],
    ["桐芷科技", "12月A+轮已经正式交割", ["星湾资本"]],
    ["杉芷科技", "2026年12月8日A+轮已经正式完成交割", ["星湾资本"]],
    ["木芷科技", "12月A+轮正式交割", []],
    ["柏芷科技", "12月A轮已正式交割", []],
    ["竹榆科技", "12月A+轮已经完成交割", ["星湾资本"]],
    ["莲榆科技", "12月A+轮计划正式完成交割", []],
    ["棠榆科技", "12月A+轮尚未正式交割", []],
    ["樟榆科技", "12月A+轮正式披露融资计划", []],
    ["柏榆科技", "12月A轮正式完成交割", []],
    ["沐汀科技", "2026年12月8日A+轮已交割", ["星湾资本"]],
    ["桂汀科技", "12月A+轮尚未完成交割", []],
    ["青汀科技", "12月A+轮计划完成交割", []],
    ["橙汀科技", "12月A轮已完成交割", []],
  ] as const;
  const expected = new Map<string, { round: string; investors: readonly string[] }>();
  const expectedLinks = new Map<string, string | null>();
  for (const [company, settlement, investors] of cases) {
    const early = await publish({ at: prior + "T01:00:00Z", title: company + "拟完成A轮融资" });
    const final = await publish({ at: prior + "T02:00:00Z", title: company + "拟完成A+轮融资" });
    const id = await publish({
      at: day + "T02:00:00Z", title: company + "完成A轮及A+轮融资",
      summary: "A轮投资方名单刚披露，" + settlement + "，最新投资方为星湾资本。",
    });
    expected.set(id, { round: "A+", investors });
    expectedLinks.set(early, null);
    expectedLinks.set(final, id);
  }
  await rebuildFundingRounds();
  const rumours = (await daily(prior)).rumours;
  assert.deepEqual(new Map(rumours.map(({ id, confirmation }) => [id, confirmation?.id ?? null])), expectedLinks);
  const rows = (await daily(day)).rows;
  assert.deepEqual(new Map(rows.map(({ id, roundKey, investors }) => [id, { round: roundKey, investors }])), expected);
});

test("regional fund conjunctions bind a shared organization head but separate named institutions", async () => {
  const at = "2026-12-01T02:00:00Z";
  const cases: [string, string[]][] = [
    ["由北京市绿色能源和低碳产业基金领投。", ["北京市绿色能源和低碳产业基金"]],
    ["由上海市数字经济与先进制造产业基金领投。", ["上海市数字经济与先进制造产业基金"]],
    ["由北京市绿色能源基金和低碳产业基金共同领投。", ["北京市绿色能源基金", "低碳产业基金"]],
    ["由青岚资本和白湾基金领投。", ["青岚资本", "白湾基金"]],
    ["由小米和华为联合领投。", ["小米", "华为"]],
    ["由和玉资本领投，元禾原点和国元创新跟投。", ["和玉资本", "元禾原点", "国元创新"]],
  ];
  const ids = await Promise.all(cases.map(([summary], i) => publish({ at, title: `枫屿基金边界${i}完成A轮融资`, summary })));
  await rebuildFundingRounds();
  const rows = new Map((await daily()).rows.map(row => [row.id, row]));
  for (const [i, [summary, expected]] of cases.entries()) assert.deepEqual(rows.get(ids[i]!)?.investors, expected, summary);
});

test("investor lists retain named participants across role tails without inventing unnamed actors", async () => {
  const at = "2026-12-02T02:00:00Z";
  const cases: [string, string[]][] = [
    ["投资方包括枫岭资本、Juniper Bio（通过母公司Cedar参与投资）、远溪制药，以及柳杉资本、白湾基金等中国机构，既有投资人也持续跟投。", ["枫岭资本", "Juniper Bio", "远溪制药", "柳杉资本", "白湾基金"]],
    ["由两家人民币基金领投，青溪资本跟投。", ["青溪资本"]],
    ["由岚川创投领投、柳岸基金及老股东参与投资。", ["岚川创投", "柳岸基金"]],
    ["本轮投资方为青溪资本、柳岸基金等参与投资。", ["青溪资本", "柳岸基金"]],
    ["本轮由专注硬科技早期投资的青溪资本领投，同时获得风险投资、产业资本与政府资金等多方参与。", ["青溪资本"]],
    ["由岚川资本（拟参与投资）、柳岸基金跟投。", ["柳岸基金"]],
    ["由韩国远溪制药等全球多地投资者共同投资。", ["韩国远溪制药"]],
    ["由青溪资本、豪景投资等国内知名基金跟投。", ["青溪资本", "豪景投资"]],
    ["获青溪产业资本数千万投资。", ["青溪产业资本"]],
    ["由专注资本领投。", ["专注资本"]],
    ["投资方包括恒等资本、柳岸基金。", ["恒等资本", "柳岸基金"]],
    ["投资方包括海汇投资、上海联合投资。", ["海汇投资", "上海联合投资"]],
    ["投资方包括柳岸基金、恒等资本投资。", ["柳岸基金", "恒等资本投资"]],
    ["由青溪资本（通过母公司Cedar拟参与投资）、柳岸基金跟投。", ["柳岸基金"]],
    ["由青溪资本（通过母公司Cedar未参与投资）、柳岸基金跟投。", ["柳岸基金"]],
  ];
  const ids = await Promise.all(cases.map(([summary], i) => publish({ at, title: `星汀名单边界${i}完成A轮融资`, summary })));
  await rebuildFundingRounds();
  const rows = new Map((await daily()).rows.map(row => [row.id, row]));
  assert.deepEqual(cases.flatMap(([summary, expected], i) => {
    const actual = rows.get(ids[i]!)?.investors;
    return JSON.stringify(actual) === JSON.stringify(expected) ? [] : [{ summary, expected, actual }];
  }), []);
});

test("a level marker before an explicit currency remains a fuzzy amount, not a bound or valuation", async () => {
  const at = "2026-12-03T02:00:00Z";
  const cases: [string, string | null][] = [
    ["芦汀科技完成千万级美元A轮融资", "千万级美元"],
    ["柳岸科技完成千万美元级A轮融资", "千万美元级"],
    ["竹湖科技完成千万级美元级A轮融资", null],
    ["星屿科技完成不少于千万级美元A轮融资", null],
    ["雪杉科技完成A轮融资，估值达千万级美元", null],
  ];
  const ids = await Promise.all(cases.map(([title]) => publish({ at, title })));
  await rebuildFundingRounds();
  const rows = new Map((await daily()).rows.map(row => [row.id, row]));
  for (const [i, [title, amount]] of cases.entries()) assert.deepEqual(
    [rows.get(ids[i]!)?.amount, rows.get(ids[i]!)?.amountTier], [amount, amount ? "fuzzy" : null], title);
});

test("a continued investor list inherits the same explicit final-round ownership", async () => {
  const at = "2026-12-04T02:00:00Z";
  const unspecified = await publish({ at, title: "杉岸科技连续完成A轮和B轮融资",
    summary: "杉岸科技连续完成A轮和B轮融资。投资方包括青溪资本，以及柳岸基金。" });
  const latest = await publish({ at, title: "竹星科技连续完成A轮和B轮融资",
    summary: "竹星科技连续完成A轮和B轮融资。最新一轮B轮投资方包括青溪资本，以及柳岸基金。" });
  await rebuildFundingRounds();
  const rows = new Map((await daily()).rows.map(row => [row.id, row]));
  assert.deepEqual(rows.get(unspecified)?.investors, []);
  assert.deepEqual(rows.get(latest)?.investors, ["青溪资本", "柳岸基金"]);
});

test("a continued name list does not affirm tentative, denied or different-round participants", async () => {
  const at = "2026-12-05T02:00:00Z";
  const cases: [string, string[]][] = [
    ["本轮投资方包括天星资本，以及拟参与的另山资本。", ["天星资本"]],
    ["本轮投资方包括天星资本，以及未参与的云谷基金。", ["天星资本"]],
    ["本轮投资方包括天星资本，以及下一轮投资方山林资本。", ["天星资本"]],
    ["本轮投资方包括天星资本，以及B轮投资方山林资本。", ["天星资本"]],
    ["本轮投资方包括天星资本，以及远峰资本、明海基金。", ["天星资本", "远峰资本", "明海基金"]],
    ["本轮投资方包括天星资本，以及远峰资本、明海基金参与投资。", ["天星资本", "远峰资本", "明海基金"]],
  ];
  const ids = await Promise.all(cases.map(([summary], i) => publish({ at, title: `晨海边界${i}完成五千万元A轮融资`, summary })));
  await rebuildFundingRounds();
  const rows = new Map((await daily()).rows.map(row => [row.id, row]));
  assert.deepEqual(cases.flatMap(([summary, expected], i) => {
    const actual = rows.get(ids[i]!)?.investors;
    return JSON.stringify(actual) === JSON.stringify(expected) ? [] : [{ summary, expected, actual }];
  }), []);
});

test("execution vehicles and continued lists require affirmative investment roles", async () => {
  const at = "2026-12-06T02:00:00Z";
  const cases: [string, string[]][] = [];
  for (const claim of ["未出资", "未投资", "未跟投", "拟参与", "没有参与", "不参与", "不再跟投", "未能完成出资"]) {
    cases.push([`由星岚资本${claim}，柳岸基金跟投。`, ["柳岸基金"]]);
    cases.push([`由星岚资本（通过母公司Elm${claim}）、柳岸基金跟投。`, ["柳岸基金"]]);
    cases.push([`本轮投资方包括天星资本，以及${claim}的云谷基金。`, ["天星资本"]]);
  }
  cases.push(["由星岚资本（通过母公司Elm参与投资）、柳岸基金跟投。", ["星岚资本", "柳岸基金"]]);
  cases.push(["投资方包括天星资本，以及云谷基金参与投资。", ["天星资本", "云谷基金"]]);
  const ids = await Promise.all(cases.map(([summary], i) => publish({ at, title: `云榆角色边界${i}完成A轮融资`, summary })));
  await rebuildFundingRounds();
  const rows = new Map((await daily()).rows.map(row => [row.id, row]));
  assert.deepEqual(cases.flatMap(([summary, expected], i) => {
    const actual = rows.get(ids[i]!)?.investors;
    return JSON.stringify(actual) === JSON.stringify(expected) ? [] : [{ summary, expected, actual }];
  }), []);
});

test("investor role descriptors, composite participation predicates and complete enumeration tails share name boundaries", async () => {
  const at = "2026-12-07T02:00:00Z";
  const cases: [string, string[]][] = [
    ["由战略投资方雾岚投资（Cedar Capital）领投。", ["雾岚投资（Cedar Capital）"]],
    ["由战略投资方 雾岚投资（Cedar Capital）领投。", ["雾岚投资（Cedar Capital）"]],
    ["由产业投资方「云杉资本」领投。", ["云杉资本"]],
    ["由「战略投资方舟资本」领投。", ["战略投资方舟资本"]],
    ["由战略投资方山林资本有限公司领投。", ["战略投资方山林资本有限公司"]],
    ["本轮由战略投资方青溪资本参与联合领投。", ["青溪资本"]],
    ["青溪资本参与联合领投。", ["青溪资本"]],
    ["青溪资本未参与联合领投，雾岚基金跟投。", ["雾岚基金"]],
    ["由青溪资本、白湾基金等十余家机构共同投资。", ["青溪资本", "白湾基金"]],
    ["由青溪资本、白湾基金等二十余家知名投资机构参与联合领投。", ["青溪资本", "白湾基金"]],
    ["由青溪资本、恒等资本领投。", ["青溪资本", "恒等资本"]],
    ["由十余家机构领投，雾岚基金跟投。", ["雾岚基金"]],
    ["由「十余资本」领投。", ["十余资本"]],
    ["由青溪资本领投，白湾基金等十余家意向机构参与。", ["青溪资本"]],
    ["由战略投资方雾岚投资拟参与联合领投。", []],
    ["国开招商、天堂硅谷和长江产投等著名投资机构共同参与投资。", ["国开招商", "天堂硅谷", "长江产投"]],
    ["由青溪资本、HHF雾岚投资/晨华医疗产业基金领投。", ["青溪资本"]],
    ["由Willow（Maple资本）领投。", ["Willow（Maple资本）"]],
  ];
  const ids = await Promise.all(cases.map(([summary], i) => publish({ at, title: `杉岭角色词法${i}完成A轮融资`, summary })));
  await rebuildFundingRounds();
  const rows = new Map((await daily()).rows.map(row => [row.id, row]));
  assert.deepEqual(cases.flatMap(([summary, expected], i) => {
    const actual = rows.get(ids[i]!)?.investors;
    return JSON.stringify(actual) === JSON.stringify(expected) ? [] : [{ summary, expected, actual }];
  }), []);
});
