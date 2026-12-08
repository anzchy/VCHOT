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
      const response = await fetch(`${origin}/preview/daily`, { headers: { cookie: COOKIE } });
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
    assert.doesNotMatch(rebuilt("main").text(), /2亿元|暮湾创投|多源口径不一|半导体/);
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
    ["河桥", "由中金资本旗下远河基金领投，元禾原点和国元创新跟投。", ["远河基金", "元禾原点", "国元创新"]],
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
  const approximate = ["上千万元", "过亿元", "近十亿元", "超过一亿元", "逾两亿元", "近亿元", "超亿元", "近一亿元", "超1亿元", "超六千万元"];
  const fuzzy = ["数十亿元", "亿元级", "千万级", "亿级", "数百万美元"];
  const rejected = [
    "几千万元", "几亿元", "两亿多元", "1亿多元", "5000万元以上", "不低于1亿元", "不超过1亿元",
    "1.2亿-1.5亿元", "1亿元～2亿元", "1亿～2亿元", "一亿到两亿元", "一亿至二亿元", "1亿到2亿元",
    "1亿元至2亿元", "5000万到1亿元", "5000万-1亿元", "五千万至一亿元", "1亿-2亿美元", "数千万-1亿元",
    "1亿元 至 2亿元", "3亿至5亿人民币", "1~2亿元", "1-2亿元", "一到两亿元", "一至两亿元",
    "1到2亿元", "1至2亿元", "两三千万元", "三五千万元", "七八亿元", "1、2亿元", "1或2亿元",
    "一两亿元", "两三亿元", "十几亿元", "几十亿元", "1亿元5000万元", "1亿元～几十亿元", "1亿多至2亿元",
    "2千万至3千万元", "数千万至1亿元", "1亿元以下", "1亿元左右", "1亿元余",
  ];
  const cases = [
    ...exact.map((amount) => [amount, amount, "exact"] as const),
    ...approximate.map((amount) => [amount, amount, "approximate"] as const),
    ...fuzzy.map((amount) => [amount, amount, "fuzzy"] as const),
    ...rejected.map((amount) => [amount, null, null] as const),
    ["百万美元", "百万美元", "fuzzy"], ["千万美元", "千万美元", "fuzzy"], ["亿元人民币", "亿元人民币", "fuzzy"],
  ] as const;
  const ids = [];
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
  const ids = [];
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
