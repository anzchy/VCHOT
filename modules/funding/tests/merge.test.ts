import "../../../tests/setup.ts";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { closeDb, sql } from "@aihot/backend/db";
import { overrideFields, setVisibility } from "@aihot/backend/admin/content";
import { upsertMaterial } from "@aihot/backend/content/materials";
import { stopBoss } from "@aihot/backend/jobs/queue";
import { defineServerModule, installModules } from "@aihot/backend/modules";
import { publishArticle } from "@aihot/backend/publication/publish";
import { buildApp } from "../../../apps/api/src/app.ts";
import { mergeFundingReports, type FundingReport } from "../backend/merge.ts";
import { rebuildFundingRounds } from "../backend/rounds.ts";
import { readFundingIdentityCandidates } from "../backend/identity.ts";
import type { FundingWindow } from "../contract.ts";
import funding from "../server.ts";

const COOKIE = "funding-merge-preview=yes";
const SOURCE_NAMES = ["虚构创投报（投融资 第 1 页）", "虚构创投报（投融资 第 2 页）", "虚构商业报"];
installModules([funding, defineServerModule({
  name: "merge-previewers",
  preview: async (cookie) => cookie === COOKIE ? { name: "Previewer", actor: "test:previewer" } : null,
})]);
const app = await buildApp();

before(async () => {
  for (const [index, name] of SOURCE_NAMES.entries()) {
    await sql`INSERT INTO sources (id, name, kind, tier, participation_mode, next_fetch_at)
              VALUES (${`funding-merge-${index}`}, ${name}, 'rss', 'T2', 'editorial', '2100-01-01')`;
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
    sourceId: `funding-merge-${source}`, url: `https://example.com/funding-merge/${nextId++}`,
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

async function daily(day?: string): Promise<FundingWindow> {
  const response = await app.inject({ url: "/api/funding/daily" + (day ? "?key=" + day : ""), headers: { cookie: COOKIE } });
  assert.equal(response.statusCode, 200);
  return response.json();
}

test("the earliest confirmation links the round and related reports count once per publisher", async () => {
  const main = await publish({ at: "2025-08-01T02:00:00Z", title: "玄湾科技完成A轮融资" });
  const next = await publish({ at: "2025-08-01T03:00:00Z", title: "玄湾科技获A轮融资", source: 1 });
  const member = await publish({ at: "2025-08-01T04:00:00Z", title: "玄湾科技宣布完成A轮融资", source: 2 });
  await rebuildFundingRounds();

  const result = await daily();
  assert.equal(result.count, 1);
  assert.deepEqual(result.rows.map(({ id, company, publishers }) => ({ id, company, publishers })), [
    { id: main, company: "玄湾科技", publishers: ["虚构创投报", "虚构商业报"] },
  ]);

  await setVisibility(member, { visibility: "withdrawn", reason: "撤回虚构转载", version: 0 }, "test");
  assert.ok(!(await daily()).rows.some(({ id }) => id === main), "withdrawal of a secondary member hides the whole round");
  await rebuildFundingRounds();
  assert.deepEqual((await daily()).rows.map(({ id, publishers }) => ({ id, publishers })), [
    { id: main, publishers: ["虚构创投报"] },
  ], "the withdrawn publisher is excluded when the round reappears");

  await setVisibility(main, { visibility: "withdrawn", reason: "撤回虚构首篇", version: 0 }, "test");
  assert.equal((await daily()).count, 0, "there is no stale primary link before rebuilding");
  await rebuildFundingRounds();
  assert.deepEqual((await daily()).rows.map(({ id, publishers }) => ({ id, publishers })), [
    { id: next, publishers: ["虚构创投报"] },
  ], "the earliest remaining public confirmation takes over");
});

test("company aliases need explicit evidence and cannot bridge two anchors", async () => {
  const time = (hour: string) => `2025-09-01T${hour}:00:00Z`;
  // Insert the roles in reverse chronology. The first two reports each establish a company.
  const ambiguous = await publish({ at: time("04"), title: "玄浦微电（Purlake）完成A轮融资", source: 2 });
  const standalone = await publish({ at: time("03"), title: "Purlake完成A轮融资" });
  const anchor = await publish({ at: time("02"), title: "玄浦微电完成A轮融资" });

  const secondary = await publish({ at: time("04"), title: "GRANITECH完成A轮融资", source: 2 });
  const withAlias = await publish({ at: time("03"), title: "石涧智造（Granitech）完成A轮融资", source: 2 });
  const first = await publish({ at: time("02"), title: "石涧智造完成A轮融资" });

  const explicit = await publish({
    at: time("03"), title: "溪垣完成A轮融资", source: 2,
    summary: "杭州溪垣智能科技有限公司（以下简称“溪垣”）完成A轮融资。",
  });
  const full = await publish({ at: time("02"), title: "杭州溪垣智能科技有限公司完成A轮融资" });
  const mention = await publish({
    at: time("04"), title: "松岑完成A轮融资",
    summary: "投资方是杭州溪垣智能科技有限公司。",
  });
  const suffix = await publish({ at: time("05"), title: "松岑有限公司完成A轮融资", source: 2 });

  const beijing = await publish({ at: time("02"), title: "星河科技（北京）有限公司完成A轮融资" });
  const shanghai = await publish({ at: time("03"), title: "星河科技（上海）有限公司完成A轮融资" });
  const short = await publish({ at: time("02"), title: "岭川完成A轮融资" });
  const longer = await publish({ at: time("03"), title: "岭川汽车完成A轮融资" });
  await rebuildFundingRounds();

  const rows = (await daily()).rows;
  const mainIds = new Set(rows.map(({ id }) => id));
  assert.deepEqual(mainIds, new Set([ambiguous, standalone, anchor, secondary, first, full, mention, beijing, shanghai, short, longer]), rows.map(({ title }) => title).join(" / "));
  for (const id of [first, full, mention]) {
    assert.deepEqual(rows.find((row) => row.id === id)?.publishers, ["虚构创投报", "虚构商业报"]);
  }
  assert.ok([withAlias, explicit, suffix].every((id) => !mainIds.has(id)));
});

test("an earlier late arrival moves the 30-day Beijing window and splits day 31", async () => {
  const day30 = await publish({ at: "2025-10-31T15:59:00Z", title: "北汀材料完成Pre-A轮融资", source: 2 });
  const day31 = await publish({ at: "2025-10-31T16:01:00Z", title: "北汀材料完成Pre-A轮融资" });
  await rebuildFundingRounds();
  assert.equal((await daily()).day, "2025-10-31");
  assert.deepEqual((await daily()).rows.map(({ id }) => id), [day30]);

  const earliest = await publish({ at: "2025-09-30T17:00:00Z", title: "北汀材料完成Pre-A轮融资" });
  await rebuildFundingRounds();
  const split = await daily();
  assert.equal(split.day, "2025-11-01");
  assert.deepEqual(split.rows.map(({ id }) => id), [day31]);
  await rebuildFundingRounds();
  assert.deepEqual(await daily(), split);

  await setVisibility(day31, { visibility: "withdrawn", reason: "撤回虚构转载", version: 0 }, "test");
  const moved = await daily();
  assert.equal(moved.day, "2025-10-01");
  assert.deepEqual(moved.rows.map(({ id, publishers }) => ({ id, publishers })), [
    { id: earliest, publishers: ["虚构创投报", "虚构商业报"] },
  ]);
});

test("source precision and discovery order choose the primary report and stale precision hides a round", async () => {
  const dated = await publish({
    at: "2025-11-10T16:00:00Z", title: "澍湾芯片完成A轮融资", publicationTime: "2025-11-11", source: 2,
  });
  const midnight = await publish({
    at: "2025-11-10T16:00:00Z", title: "澍湾芯片获A轮融资",
    publicationTime: "2025-11-10T16:00:00Z", discoveredAt: "2025-11-10T16:10:00Z",
  });
  await publish({
    at: "2025-11-10T16:00:00Z", title: "澍湾芯片宣布完成A轮融资",
    publicationTime: "2025-11-10T16:00:00Z", discoveredAt: "2025-11-10T16:20:00Z",
  });
  const onlyDate = await publish({
    at: "2025-11-11T05:00:00Z", title: "青屿能源完成B轮融资", publicationTime: "2025-11-11",
  });
  await rebuildFundingRounds();
  assert.deepEqual((await daily()).rows.map(({ id, dateOnly }) => ({ id, dateOnly })), [
    { id: midnight, dateOnly: false }, { id: onlyDate, dateOnly: true },
  ]);

  // Collection can recover precision for the same instant without a publication revision.
  await sql`UPDATE articles SET publication_time = '2025-11-10T16:00:00Z' WHERE id = ${dated}`;
  assert.deepEqual((await daily()).rows.map(({ id }) => id), [onlyDate]);
  await rebuildFundingRounds();
  assert.deepEqual((await daily()).rows.map(({ id }) => id), [dated, onlyDate]);
});

test("displayed, exact and filter round labels stay distinct even for a joint announcement", async () => {
  const at = (hour: string) => `2025-12-01T${hour}:00:00Z`;
  const a = await publish({ at: at("01"), title: "秦岭智算完成A轮融资", tags: ["C轮及以后"] });
  const plus = await publish({ at: at("02"), title: "秦岭智算完成A+轮融资", tags: ["A轮"] });
  const unknown = await publish({ at: at("03"), title: "秦岭智算完成新一轮融资", tags: ["A轮"] });
  const joint = await publish({ at: at("04"), title: "秦岭智算完成A+ / A++ 轮融资" });
  await publish({ at: at("05"), title: "秦岭智算完成A++轮融资", source: 2 });
  const d = await publish({ at: at("06"), title: "秦岭智算获D轮融资", tags: ["B轮"] });
  const g = await publish({ at: at("07"), title: "秦岭智算获G轮融资" });
  const untagged = await publish({ at: at("08"), title: "平澜能源完成首轮融资" });
  await rebuildFundingRounds();

  const byId = new Map((await daily()).rows.map(({ id, roundLabel, roundKey, filterBucket }) => [id, [roundLabel, roundKey, filterBucket]]));
  assert.deepEqual(byId, new Map([
    [a, ["A轮", "A", "A轮"]],
    [plus, ["A+轮", "A+", "A轮"]],
    [unknown, ["新一轮", "未标注", "A轮"]],
    [joint, ["A+/A++轮", "A++", "A轮"]],
    [d, ["D轮", "D", "C轮及以后"]],
    [g, ["G轮", "G", "C轮及以后"]],
    [untagged, ["未标注", "未标注", "未标注"]],
  ]));
  assert.deepEqual((await daily()).rows.find(({ id }) => id === joint)?.publishers, ["虚构创投报", "虚构商业报"]);
});

test("roundups and failed deals never appear, while a company and an investor can share a title", async () => {
  const at = (hour: string) => `2025-12-02T${hour}:00:00Z`;
  await publish({ at: at("01"), title: "本周融资盘点：7家企业获投" });
  await publish({ at: at("02"), title: "松峦科技、溪桥能源完成B轮融资" });
  await publish({ at: at("03"), title: "霁原材料融资遇阻" });
  await publish({ at: at("04"), title: "蓉川医药B轮融资受阻" });
  await publish({ at: at("05"), title: "枫陂智造融资搁浅" });
  await publish({ at: at("06"), title: "韶湾动力融资告吹" });
  await publish({ at: at("07"), title: "临峰光电获投", composite: true });
  const single = await publish({ at: at("08"), title: "青崖能源完成A轮融资，青溪创投领投", composite: true });
  const investorFirst = await publish({ at: at("09"), title: "霜涧资本领投雾汀智造B轮" });
  const inHistory = await publish({ at: at("10"), title: "暮洲智造完成A轮融资，上一轮融资失败后重启" });
  await publish({ at: at("11"), title: "晓岑医疗正在洽谈B轮融资" });
  await rebuildFundingRounds();

  assert.deepEqual((await daily()).rows.map(({ id, company }) => ({ id, company })), [
    { id: inHistory, company: "暮洲智造" }, { id: investorFirst, company: "雾汀智造" }, { id: single, company: "青崖能源" },
  ]);
  const { skipped } = await rebuildFundingRounds();
  assert.deepEqual(skipped, { "汇总标题": 1, "标题列出多家公司": 1, "负面进展": 4, "复合范围且标题没有单笔交易的证据": 1, "传闻": 1 });

  // A changed scope can keep the same publication revision. A stale round must disappear until rebuilt.
  await sql`UPDATE analyses SET output = ${sql.json({ scope: "single" })}
            WHERE article_id = ${single}`;
  assert.deepEqual((await daily()).rows.map(({ id }) => id), [inHistory, investorFirst]);
});

test("single-round reports survive wording that would otherwise suggest a rumour or roundup", async () => {
  const titles = [
    "棱浦数据首轮融资有望超40亿元",
    "白汀精密完成A轮融资，拟投资建设新工厂",
    "传音云栖完成B轮融资",
    "据悉溪云微电已完成C轮融资",
    "云和科技获A轮融资",
    "春与科技获B轮融资",
    "青岬材料完成D轮融资，3家机构联合投资",
  ];
  const ids: string[] = [];
  for (const [index, title] of titles.entries()) {
    ids.push(await publish({ title, at: `2025-12-03T0${index + 1}:00:00Z` }));
  }
  await rebuildFundingRounds();

  assert.deepEqual((await daily()).rows.map(({ id, title }) => ({ id, title })), titles.map((title, index) => ({
    id: ids[index], title,
  })).reverse());
});

test("two unlabelled reports merge even when their model tags disagree", async () => {
  const earliest = await publish({ at: "2025-12-04T02:00:00Z", title: "砾湾智造完成新一轮融资", tags: ["A轮"] });
  await publish({ at: "2025-12-04T03:00:00Z", title: "砾湾智造获新一轮融资", source: 2, tags: ["C轮及以后"] });
  const labelled = await publish({ at: "2025-12-04T04:00:00Z", title: "砾湾智造完成A轮融资" });
  await rebuildFundingRounds();

  assert.deepEqual((await daily()).rows.map(({ id, roundKey, publishers }) => ({ id, roundKey, publishers })), [
    { id: labelled, roundKey: "A", publishers: ["虚构创投报"] },
    { id: earliest, roundKey: "未标注", publishers: ["虚构创投报", "虚构商业报"] },
  ]);
});

test("a first report anchors both aliases and an ambiguous report adds no anchor", async () => {
  const at = (hour: string) => "2025-12-05T" + hour + ":00:00Z";
  const first = await publish({ at: at("01"), title: "雾坡微电（Mistrix）完成A轮融资" });
  await publish({ at: at("02"), title: "雾坡微电获A轮融资", source: 2 });
  await publish({ at: at("03"), title: "Mistrix获A轮融资", source: 2 });
  const chinese = await publish({ at: at("01"), title: "琢泉光子完成B轮融资" });
  const english = await publish({ at: at("02"), title: "Quartzic完成B轮融资" });
  const ambiguous = await publish({ at: at("03"), title: "琢泉光子（Quartzic）（Yukilab）完成B轮融资" });
  const third = await publish({ at: at("04"), title: "Yukilab完成B轮融资", source: 2 });
  await rebuildFundingRounds();

  const rows = (await daily()).rows;
  assert.deepEqual(new Set(rows.map((row) => row.id)), new Set([first, chinese, english, ambiguous, third]));
  assert.deepEqual(rows.find((row) => row.id === first)?.publishers, ["虚构创投报", "虚构商业报"]);
  assert.deepEqual(rows.find((row) => row.id === ambiguous)?.publishers, ["虚构创投报"]);
});

test("a joint announcement in the summary lead chooses the last or explicitly named round", async () => {
  const joint = await publish({
    at: "2025-12-06T01:00:00Z", title: "清垠智感完成天使轮融资",
    summary: "清垠智感连续完成天使轮、天使+轮及天使++轮融资。",
  });
  await publish({ at: "2025-12-06T02:00:00Z", title: "清垠智感获天使++轮融资", source: 2 });
  const latest = await publish({
    at: "2025-12-06T03:00:00Z", title: "霁岭储能完成B轮融资",
    summary: "霁岭储能连续完成两轮融资，最新一轮为B+轮。",
  });
  await rebuildFundingRounds();

  assert.deepEqual((await daily()).rows.map(({ id, roundKey, publishers }) => ({ id, roundKey, publishers })), [
    { id: latest, roundKey: "B+", publishers: ["虚构创投报"] },
    { id: joint, roundKey: "天使++", publishers: ["虚构创投报", "虚构商业报"] },
  ]);
});

test("an explicit full name links reports and a place note on a short name is ignored", async () => {
  const legal = await publish({ at: "2025-12-07T01:00:00Z", title: "苏州灰岭智能有限公司完成B轮融资" });
  await publish({
    at: "2025-12-07T02:00:00Z", title: "灰岭完成B轮融资", source: 2,
    summary: "公司全称为苏州灰岭智能有限公司。",
  });
  const regional = await publish({ at: "2025-12-07T03:00:00Z", title: "澧湾生物（上海）完成B轮融资" });
  await publish({ at: "2025-12-07T04:00:00Z", title: "澧湾生物完成B轮融资", source: 2 });
  await rebuildFundingRounds();

  assert.deepEqual((await daily()).rows.map(({ id, publishers }) => ({ id, publishers })), [
    { id: regional, publishers: ["虚构创投报", "虚构商业报"] },
    { id: legal, publishers: ["虚构创投报", "虚构商业报"] },
  ]);
});

test("publishing identical articles in opposite orders produces the identical guarded window", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-01-01T00:00:00Z") });
  const dateOnly = await prepare({ at: "2025-12-07T16:00:00Z", title: "樾湖微电完成D轮融资", publicationTime: "2025-12-08", source: 2 });
  const primary = await prepare({ at: "2025-12-07T18:00:00Z", title: "樾湖微电获D轮融资" });
  const ids = [dateOnly, primary];
  for (const id of ids) await publishArticle(id);
  await rebuildFundingRounds();
  const forward = await daily();
  assert.deepEqual(forward.rows.map(({ id, publishers }) => ({ id, publishers })), [
    { id: primary, publishers: ["虚构创投报", "虚构商业报"] },
  ]);

  // Keep the same article IDs and source dates while changing the insert order of public projections.
  await sql`DELETE FROM publications WHERE article_id IN ${sql(ids)}`;
  for (const id of ids.toReversed()) await publishArticle(id);
  await rebuildFundingRounds();

  assert.deepEqual(await daily(), forward);
});

test("rule parity keeps round spelling, issuer-owned joint labels and only closed later stages", async () => {
  const day = "2018-04-01";
  const at = day + "T01:00:00Z";
  const cases = [
    ["澄岭智造完成天使+++轮融资", "", "天使+++"],
    ["蓝池智能完成种子++++轮融资", "", "种子++++"],
    ["波湾材料完成天使++轮融资", "", "天使++"],
    ["澄岳科技完成近亿元B轮系列融资", "澄岳科技宣布完成B1、B2轮合计近亿元融资。", "B2"],
    ["清屿光学完成新一轮融资", "清屿光学先后完成B1轮及B2轮融资，合计2亿元，远山科技完成C轮融资。", "B2"],
    ["彤岭完成新一轮融资", "北京彤岭传感器有限公司（以下简称“彤岭”）近日连续完成B1轮、B2轮融资。", "B2"],
    ["鸣沙完成新一轮融资", "专注工业AI的鸣沙近日连续完成B1轮、B2轮融资。", "B2"],
    ["芦屿科技完成新一轮融资", "据悉，公司近期已连续完成B1轮及B2轮融资。", "B2"],
    ["湛峰科技完成新一轮融资", "今年上半年连续完成A轮和A+轮融资，A+轮由星湾资本领投。", "A+"],
    ["岚屿科技完成新一轮融资", "2026年12月初连续完成A轮、A+轮融资。", "A+"],
    ["西岬智造完成新一轮融资", "36氪获悉，具身智能公司西岬智造（Xijia）近日连续完成B1轮、B2轮两轮融资。", "B2"],
    ["镜海科技完成新一轮融资", "江苏镜海科技连续完成B1轮及B2轮融资。", "B2"],
    ["枫朔科技完成新一轮融资", "枫朔科技完成A轮、B轮合计5亿元融资，最新一轮为C轮，C轮融资3亿元。", "C"],
    ["枫湾科技完成新一轮融资", "枫湾科技完成A轮、B轮合计5亿元融资，最新一轮C轮预计下周交割。", "B"],
    ["通源（THYX）完成新一轮融资", "通源控股有限公司连续完成种子轮和天使轮融资。", "天使"],
    ["启桥智能完成天使轮融资", "启桥智能近半年连续完成三轮融资。", "未标注"],
    ["澄湾科技已完成F轮融资", "投资方云杉科技连续完成G轮及H轮融资，最新一轮为H轮。", "F"],
    ["海浦科技完成首轮融资", "云峰科技公告参与海浦科技的A1轮融资。", "A1"],
    ["长屿科技完成F轮融资 G轮或下周关闭", "", "F"],
    ["青屿光学连续完成D轮及F轮融资 最新一轮G轮预计下周关闭", "", "F"],
    ["远岬科技完成F轮融资 将完成G轮融资", "", "F"],
    ["澜岳光学连续完成D轮及F轮融资 最新一轮G轮已交割", "", "G"],
  ] as const;
  const expected = new Map<string, string>();
  for (const [title, summary, round] of cases) expected.set(await publish({ at, title, summary: summary || undefined }), round);
  const signal = await publish({ at, title: "南岬科技拟完成B轮融资" });
  await publish({ at: "2018-04-02T01:00:00Z", title: "南岬科技完成A轮融资" });
  await rebuildFundingRounds();
  const response = await app.inject({ url: `/api/funding/daily?key=${day}`, headers: { cookie: COOKIE } });
  assert.equal(response.statusCode, 200);
  const answer = response.json<FundingWindow>();
  assert.deepEqual(new Map(answer.rows.map(({ id, roundKey }) => [id, roundKey])), expected);
  assert.equal(answer.rumours.find(({ id }) => id === signal)?.confirmation, null);
});

test("rule parity preserves legal-name parentheses and does not merge unrelated full-name declarations", async () => {
  const day = "2018-04-03";
  const at = (hour: string) => day + "T" + hour + ":00:00Z";
  const first = await publish({ title: "棱湾（北京）科技有限公司（棱湾科技）完成B轮融资", at: at("01") });
  const second = await publish({ title: "棱湾（上海）科技有限公司（棱湾科技）完成B轮融资", at: at("02") });
  await publish({ title: "棱湾（北京）科技有限公司完成B轮融资", at: at("03"), source: 2 });
  const investor = await publish({ title: "苏州澄芯科技有限公司完成C轮融资", at: at("04") });
  const investee = await publish({
    title: "舟芯材料完成C轮融资", at: at("05"), source: 2,
    summary: "该公司的投资方为澄芯。澄芯全称为苏州澄芯科技有限公司。",
  });
  const legal = await publish({ title: "江门浦岬仪器有限公司完成A轮融资", at: at("06") });
  await publish({
    title: "浦岬完成A轮融资", at: at("07"), source: 2,
    summary: "浦岬工商全称为江门浦岬仪器有限公司。",
  });
  await rebuildFundingRounds();
  const response = await app.inject({ url: `/api/funding/daily?key=${day}`, headers: { cookie: COOKIE } });
  assert.equal(response.statusCode, 200);
  const rows = new Map(response.json<FundingWindow>().rows.map(({ id, publishers }) => [id, publishers]));
  assert.deepEqual(rows, new Map([
    [first, ["虚构创投报", "虚构商业报"]], [second, ["虚构创投报"]],
    [investor, ["虚构创投报"]], [investee, ["虚构商业报"]], [legal, ["虚构创投报", "虚构商业报"]],
  ]));
});

test("rule parity reads an unquoted directed investee and keeps evidenced 拟 names", async () => {
  const day = "2018-04-05";
  const at = day + "T01:00:00Z";
  const cases = [
    ["广盈基金旗下瑞晨股权完成对铂岬电子C轮投资", undefined, "铂岬电子", "C", null],
    ["“南湾资本”完成对星浦材料B轮投资", undefined, "星浦材料", "B", null],
    ["华拟投资完成B轮融资", "华拟投资有限公司宣布完成B轮融资。", "华拟投资", "B", null],
    ["拟态科技完成亿元A轮融资", undefined, "拟态科技", "A", "亿元"],
  ] as const;
  const expected = new Map<string, [string, string, string | null]>();
  for (const [title, summary, company, round, amount] of cases) {
    expected.set(await publish({ at, title, summary }), [company, round, amount]);
  }
  const proposed = await publish({ at, title: "云峰基金拟投资澄岬B轮融资" });
  await publish({ at, title: "星湾资本完成对某机器人公司C轮投资" });
  await rebuildFundingRounds();
  const response = await app.inject({ url: `/api/funding/daily?key=${day}`, headers: { cookie: COOKIE } });
  assert.equal(response.statusCode, 200);
  const answer = response.json<FundingWindow>();
  assert.deepEqual(new Map(answer.rows.map(({ id, company, roundKey, amount }) => [id, [company, roundKey, amount]])), expected);
  assert.equal(answer.rumours.find(({ id }) => id === proposed)?.confirmation, null);
});

test("dated lead financing changes confirmation links only when the issuer completed the round", async () => {
  const day = "2018-05-02";
  const at = day + "T02:00:00Z";
  const prior = "2018-05-01T02:00:00Z";
  const cases = [
    ["杉澄科技", "B轮系列融资", "杉澄科技完成B1、B2轮合计2亿元融资。", "B2", null],
    ["海澄科技", "B轮系列融资", "海澄科技完成近亿元B轮融资，云峰科技拟于12月启动B1、B2轮合计2亿元融资。", "B", "近亿元"],
    ["石澄科技", "B轮系列融资", "石澄科技完成近亿元B轮融资，拟于12月启动B1、B2轮合计2亿元融资。", "B", "近亿元"],
    ["岑澄光学", "B轮系列融资", "岑澄光学完成近亿元B轮融资，云峰科技完成B1、B2轮合计2亿元融资。", "B", "近亿元"],
    ["青澄科技", "新一轮融资", "青澄科技连续完成A轮及A+轮融资，最新一轮B轮已于12月交割。", "B", null],
    ["芦澄科技", "新一轮融资", "芦澄科技连续完成A轮及A+轮融资，最新一轮B轮计划于12月交割。", "A+", null],
    ["雾澄科技", "新一轮融资", "雾澄科技连续完成A轮及A+轮融资，最新一轮B轮仍待12月交割。", "A+", null],
    ["霁澄科技", "新一轮融资", "霁澄科技连续完成A轮及A+轮融资，最新一轮B轮尚待明年1月完成交割。", "A+", null],
    ["雪澄科技", "新一轮融资", "雪澄科技连续完成A轮及A+轮融资，云峰科技最新一轮B轮已于12月交割。", "A+", null],
  ] as const;
  const stages = ["A+", "B", "B2"];
  const expected = [];
  for (const [company, title, summary, round, amount] of cases) {
    const id = await publish({ at, title: company + "完成" + title, summary });
    const signals = await Promise.all(stages.map((stage) =>
      publish({ at: prior, title: company + "拟完成" + stage + "轮融资" })));
    expected.push({ id, round, amount, links: signals.map((signal, index) => ({
      signal, target: stages[index] === round ? id : null,
    })) });
  }
  await rebuildFundingRounds();
  const get = async (key: string) => {
    const response = await app.inject({ url: "/api/funding/daily?key=" + key, headers: { cookie: COOKIE } });
    assert.equal(response.statusCode, 200);
    return response.json<FundingWindow>();
  };
  const rows = new Map((await get(day)).rows.map((row) => [row.id, row]));
  const rumours = new Map((await get("2018-05-01")).rumours.map((entry) => [entry.id, entry]));
  assert.deepEqual(expected.map(({ id, links }) => ({
    id, round: rows.get(id)?.roundKey, amount: rows.get(id)?.amount,
    links: links.map(({ signal }) => ({ signal, target: rumours.get(signal)?.confirmation?.id ?? (rumours.has(signal) ? null : "missing") })),
  })), expected);
});

test("a comma-delimited legal name belongs to the immediately named company", async () => {
  const day = "2018-05-04";
  const cases = [
    ["澜澄科技", "杭州澜澄传感器有限公司", "澜澄科技，工商全称为杭州澜澄传感器有限公司，宣布完成B轮融资。", true],
    ["岬湾科技", "杭州岬湾传感器有限公司", "岬湾科技工商全称为杭州岬湾传感器有限公司。", true],
    ["沧湾科技", "杭州远湾传感器有限公司", "远湾科技，工商全称为杭州远湾传感器有限公司，参与本轮投资。", false],
    ["浦湾科技", "杭州云湾传感器有限公司", "浦湾科技。工商全称为杭州云湾传感器有限公司。", false],
  ] as const;
  const expected = new Map<string, string[]>();
  for (const [name, legal, summary, merged] of cases) {
    const id = await publish({ at: day + "T01:00:00Z", title: name + "完成B轮融资", summary });
    const full = await publish({ at: day + "T02:00:00Z", title: legal + "完成B轮融资", source: 2 });
    expected.set(id, merged ? ["虚构创投报", "虚构商业报"] : ["虚构创投报"]);
    if (!merged) expected.set(full, ["虚构商业报"]);
  }
  await rebuildFundingRounds();
  const response = await app.inject({ url: "/api/funding/daily?key=" + day, headers: { cookie: COOKIE } });
  assert.equal(response.statusCode, 200);
  assert.deepEqual(new Map(response.json<FundingWindow>().rows.map(({ id, publishers }) => [id, publishers])), expected);
});

test("report digests cannot publish the first deal as a standalone financing", async () => {
  const at = "2025-12-17T02:00:00Z";
  const cases: Fixture[] = [
    { at, title: "创投周报 vol.9｜霁瓷光学完成A轮融资，鹭丘精密完成B轮融资" },
    { at, title: "〖材料周报〗第2周：玄岸微电子完成A轮融资，鹤坡集团收购岩岛智造" },
    { at, title: "2025年5月苏州市发生融资事件83起；人工智能持续吸金丨苏州投融资报告" },
    { at, title: "〖产业情报站〗云泉科技完成A轮融资/江浦拟设50亿智造基金/东南拟设光电基金" },
    { at, title: "沐川光电完成A轮融资", composite: true,
      summary: "本周创投周报汇集多笔交易。沐川光电完成A轮融资，鹤坡精密完成B轮融资。" },
    { at, title: "星垣光电完成D轮融资",
      summary: "本周共披露3笔融资。星垣光电完成D轮融资，悬泉智造完成B轮融资。" },
  ];
  for (const item of cases) await publish(item);
  const single = await publish({ at, title: "材料周报｜柏岑精密完成C轮融资，青涧资本与雨汀资本联合领投",
    summary: "本轮由青涧资本与雨汀资本联合领投。", composite: true });
  const joint = await publish({ at, title: "创投观察｜岩丘半导体连续完成A轮及B轮融资",
    summary: "B轮融资金额为1亿元，由鹤洲资本领投。" });
  await rebuildFundingRounds();

  const answer = await daily();
  assert.deepEqual(answer.rumours, []);
  assert.deepEqual(answer.rows.map(({ id, company, roundKey }) => ({ id, company, roundKey }))
    .sort((a, b) => a.company.localeCompare(b.company)), [
    { id: single, company: "柏岑精密", roundKey: "C" },
    { id: joint, company: "岩丘半导体", roundKey: "B" },
  ].sort((a, b) => a.company.localeCompare(b.company)));
});

test("headline boundaries recover a named issuer without altering its company key", async () => {
  const at = (hour: string) => `2025-12-19T${hour}:00:00Z`;
  const plain = await publish({ title: "青苇能源完成A轮融资", at: at("01") });
  const comma = await publish({ title: "青苇能源，完成A轮融资", at: at("02"), source: 2,
    summary: "本轮金额为1亿元，由北沐资本领投。" });
  await publish({ title: "融资丨青苇能源公布A轮融资", at: at("03"), source: 1 });
  const other = await publish({ title: "青苇生物完成A轮融资", at: at("04") });
  const punctuated = await publish({ title: "产业动态｜云岫·Atlas（苏州）科技有限公司·完成B轮融资", at: at("05") });
  const next = await publish({ title: "一年融六轮，星屿航空完成数亿元Pre-B轮融资", at: at("06") });
  const fallBack = await publish({ title: "1年拿下3轮数亿融资，资本看好一家具身智能公司", at: at("07"),
    summary: "具身智能初创公司璃川智造（Glassbot）宣布完成数亿元Pre-A+轮融资。本轮融资由阔溪资本领投。" });
  await publish({ title: "完成A轮融资，未来扩大产能", at: at("08"),
    summary: "投资方青涧资本成立于2020年。" });
  await publish({ title: "1年拿下3轮数亿融资，公司计划扩张", at: at("09"),
    summary: "另一家光学公司遥岑智造宣布完成A轮融资。" });
  await rebuildFundingRounds();

  const result = await daily();
  assert.deepEqual(new Set(result.rows.map(({ id }) => id)), new Set([plain, other, punctuated, next, fallBack]));
  const byId = new Map(result.rows.map((row) => [row.id, row]));
  assert.deepEqual(result.rows.map(({ company }) => company).sort(),
    ["青苇能源", "青苇生物", "云岫·Atlas(苏州)科技有限公司", "星屿航空", "璃川智造"].sort());
  assert.equal(byId.get(next)?.roundKey, "Pre-B");
  assert.equal(byId.get(fallBack)?.roundKey, "Pre-A+");
  assert.equal(byId.get(plain)?.amount, "1亿元");
  assert.deepEqual(byId.get(plain)?.investors, ["北沐资本"]);
  await setVisibility(comma, { visibility: "withdrawn", reason: "撤回虚构补充披露", version: 0 }, "test");
  assert.ok(!(await daily()).rows.some(({ id }) => id === plain));
  await rebuildFundingRounds();
  assert.ok((await daily()).rows.some(({ id }) => id === plain));
});

test("digest evidence resolves same-company references before counting independent deals", async () => {
  const at = "2025-12-21T02:00:00Z";
  const joint = await publish({ at, composite: true,
    title: "产业周报｜岩蛩微电完成A轮融资；该公司随后完成B轮融资",
    summary: "B轮融资金额为8亿元，B轮由青麓资本领投。" });
  const legacyJoint = await publish({ at, composite: true,
    title: "制造周报｜芦岩科技完成A轮融资；该公司随后完成B轮融资",
    summary: "B轮融资金额为2亿元。B轮融资由雪湾创投领投。" });
  await publish({ at, title: "泊屿科技完成A轮融资，旷江智造完成B轮融资",
    summary: "两笔融资交易分别公告。" });
  await publish({ at, title: "岫霖材料完成A轮融资，檀江智能完成B轮融资",
    summary: "岫霖材料完成A轮融资。檀江智能宣布完成B轮融资。" });
  const single = await publish({ at, title: "行业周报｜苇湾软件完成C轮融资，青麓资本和雪湾创投领投",
    summary: "青麓资本和雪湾创投领投。" });
  await rebuildFundingRounds();

  const answer = await daily();
  assert.deepEqual(answer.rumours, []);
  const rows = new Map(answer.rows.map(({ id, company, roundKey, amount, investors }) =>
    [id, { company, roundKey, amount, investors }]));
  assert.deepEqual(rows, new Map([
    [joint, { company: "岩蛩微电", roundKey: "B", amount: "8亿元", investors: ["青麓资本"] }],
    [legacyJoint, { company: "芦岩科技", roundKey: "B", amount: "2亿元", investors: [] }],
    [single, { company: "苇湾软件", roundKey: "C", amount: null, investors: ["青麓资本", "雪湾创投"] }],
  ]));
});

test("action-boundary colons fold source reports while internal punctuation stays in issuer names", async () => {
  const at = (hour: string) => `2025-12-22T${hour}:00:00Z`;
  const earliest = await publish({ at: at("01"), title: "云岭:Atlas（苏州）科技有限公司完成A轮融资" });
  await publish({ at: at("02"), title: "融资丨云岭:Atlas（苏州）科技有限公司：公布完成A轮融资",
    source: 2, summary: "本轮金额为3亿元，由青麓资本领投。" });
  const other = await publish({ at: at("03"), title: "云岭:Atlas（杭州）科技有限公司完成A轮融资" });
  const distinct = await publish({ at: at("04"), title: "云岭Atlas（苏州）科技有限公司完成A轮融资" });
  await rebuildFundingRounds();

  const rows = new Map((await daily()).rows.map(({ id, company, publishers, amount, investors }) =>
    [id, { company, publishers, amount, investors }]));
  assert.deepEqual(rows, new Map([
    [earliest, { company: "云岭:Atlas(苏州)科技有限公司", publishers: ["虚构创投报", "虚构商业报"],
      amount: "3亿元", investors: ["青麓资本"] }],
    [other, { company: "云岭:Atlas(杭州)科技有限公司", publishers: ["虚构创投报"], amount: null, investors: [] }],
    [distinct, { company: "云岭Atlas(苏州)科技有限公司", publishers: ["虚构创投报"], amount: null, investors: [] }],
  ]));
});

test("publication action-tail punctuation preserves the row and its confirmation link", async (t) => {
  const boundaries = [
    ["公布完成", "无冒号"],
    [":公布完成", "左 ASCII"],
    ["公布:完成", "右 ASCII"],
    [":公布:完成", "双 ASCII"],
    [" ： 公布 完成", "左全角及空格"],
    [" 公布 ： 完成", "右全角及空格"],
    [" ： 公布 ： 完成", "双全角及空格"],
    [" : 公布 ： 完成", "混合及空格"],
    ["：正式公布完成", "左冒号与公告修饰语"],
    [" : 已正式公布 ： 完成", "双冒号与公告修饰语"],
    ["：宣布完成", "冒号在明确完成动作前"],
    ["公布", "直接披露轮次，无完成动词"],
  ] as const;
  for (const [index, [boundary, label]] of boundaries.entries()) {
    await t.test(label, async () => {
      const day = `2025-06-${String(10 + index).padStart(2, "0")}`;
      const at = (hour: string) => `${day}T${hour}:00:00Z`;
      const issuer = `云岭${index}:Atlas（苏州）科技有限公司`;
      const normalized = issuer.normalize("NFKC");
      const otherPlace = issuer.replace("苏州", "杭州");
      const noInternalColon = issuer.replace(":", "");
      const pending = await publish({ at: at("01"), title: `${issuer}洽谈A轮融资` });
      const earliest = await publish({ at: at("02"), title: `${issuer}完成A轮融资` });
      const supplement = await publish({ at: at("03"), title: `融资丨${issuer}${boundary}A轮融资`,
        source: 2, summary: "本轮金额为3亿元，由青麓资本领投。" });
      const other = await publish({ at: at("04"), title: `${otherPlace}完成A轮融资` });
      const distinct = await publish({ at: at("05"), title: `${noInternalColon}完成A轮融资` });
      const read = async () => {
        const response = await app.inject({ url: `/api/funding/daily?key=${day}`, headers: { cookie: COOKIE } });
        assert.equal(response.statusCode, 200, label);
        return response.json<FundingWindow>();
      };
      await rebuildFundingRounds();
      const before = await read();
      assert.deepEqual(new Set(before.rows.map(({ id }) => id)), new Set([earliest, other, distinct]), label);
      const row = before.rows.find(({ id }) => id === earliest)!;
      assert.deepEqual([row.company, row.roundKey, row.publishers, row.amount, row.investors],
        [normalized, "A", ["虚构创投报", "虚构商业报"], "3亿元", ["青麓资本"]], label);
      assert.equal(before.rows.find(({ id }) => id === other)?.company, otherPlace.normalize("NFKC"), label);
      assert.equal(before.rows.find(({ id }) => id === distinct)?.company, noInternalColon.normalize("NFKC"), label);
      assert.equal(before.rumours.find(({ id }) => id === pending)?.confirmation?.id, earliest, label);

      await setVisibility(supplement, { visibility: "withdrawn", reason: "撤回虚构补充披露", version: 0 }, "test");
      const withdrawn = await read();
      assert.ok(!withdrawn.rows.some(({ id }) => id === earliest), label);
      assert.equal(withdrawn.rumours.find(({ id }) => id === pending)?.confirmation, null, label);
      await rebuildFundingRounds();
      const rebuilt = await read();
      const restored = rebuilt.rows.find(({ id }) => id === earliest)!;
      assert.deepEqual([restored.company, restored.publishers, restored.amount, restored.investors],
        [normalized, ["虚构创投报"], null, []], label);
      assert.equal(rebuilt.rumours.find(({ id }) => id === pending)?.confirmation?.id, earliest, label);
    });
  }
});

test("digests count independent current completions rather than plans or history", async () => {
  const at = "2025-12-24T02:00:00Z";
  const planned = await publish({ at, composite: true,
    title: "产业周报｜汀岸医药完成A轮融资；该公司随后拟完成B轮融资",
    summary: "本周汀岸医药已公布A轮融资并计划推进B轮。" });
  const historical = await publish({ at, composite: true,
    title: "硬件月报｜苇榆科技完成C轮融资；岚洲软件去年完成A轮融资",
    summary: "苇榆科技今日披露C轮融资。" });
  const dated = await publish({ at, composite: true,
    title: "硬件月报｜岚涯材料完成C轮融资；白梧软件于2024年6月完成A轮融资" });
  await publish({ at, composite: true,
    title: "产业周报｜谷萤科技完成A轮融资；烟崖软件完成B轮融资",
    summary: "两笔融资分别公告。" });
  await rebuildFundingRounds();

  const answer = await daily();
  assert.deepEqual(answer.rumours, []);
  assert.deepEqual(new Map(answer.rows.map(({ id, company, roundKey }) => [id, { company, roundKey }])), new Map([
    [planned, { company: "汀岸医药", roundKey: "A" }],
    [historical, { company: "苇榆科技", roundKey: "C" }],
    [dated, { company: "岚涯材料", roundKey: "C" }],
  ]));
});

test("a joint disclosure with the same full issuer repeated keeps last-round fields", async () => {
  const at = "2025-12-25T02:00:00Z";
  const scoped = await publish({ at, composite: true,
    title: "硬件月报｜谷凫光电完成A轮融资；谷凫光电完成B轮融资",
    summary: "A轮金额为1亿元。B轮融资金额为5亿元，B轮由青溪资本领投。" });
  const unscoped = await publish({ at, composite: true,
    title: "硬件月报｜雪岭能源完成A轮融资；雪岭能源完成B轮融资",
    summary: "A轮融资3亿元，A轮由云岸资本领投。" });
  await rebuildFundingRounds();

  const answer = await daily();
  assert.deepEqual(new Map(answer.rows.map(({ id, company, roundKey, amount, investors }) =>
    [id, { company, roundKey, amount, investors }])), new Map([
    [scoped, { company: "谷凫光电", roundKey: "B", amount: "5亿元", investors: ["青溪资本"] }],
    [unscoped, { company: "雪岭能源", roundKey: "B", amount: null, investors: [] }],
  ]));
});

test("joint disclosures use an independently completed last-round amount in the headline", async () => {
  const at = "2025-12-26T02:00:00Z";
  const cases = [
    ["松灯光电", "松灯光电获得2亿元A轮融资；该公司同日获6亿元B轮融资", "A轮由柏川资本领投。B轮由青溪资本领投。", "6亿元", ["青溪资本"]],
    ["晚峦能源", "晚峦能源获得2亿元A轮融资；晚峦能源同日获7亿元B轮融资", "B轮由青溪资本领投。", "7亿元", ["青溪资本"]],
    ["鹭汀材料", "鹭汀材料获得2亿元A轮融资；该公司同日获B轮融资", "B轮融资金额为8亿元，B轮由青溪资本领投。", "8亿元", ["青溪资本"]],
    ["玄柳光电", "玄柳光电获得2亿元A轮融资；该公司同日获B轮融资；累计融资总额9亿元", "A轮融资金额为2亿元，A轮由柏川资本领投。", null, []],
  ] as const;
  const expected = new Map();
  for (const [company, title, summary, amount, investors] of cases) {
    const id = await publish({ at, title: "硬件月报｜" + title, summary, composite: true });
    expected.set(id, { company, roundKey: "B", amount, investors });
  }
  await rebuildFundingRounds();
  assert.deepEqual(new Map((await daily()).rows.map(({ id, company, roundKey, amount, investors }) =>
    [id, { company, roundKey, amount, investors }])), expected);
});

test("investor-qualified financing distinguishes completed roundups from current single and joint deals", async () => {
  const at = "2025-12-27T02:00:00Z";
  for (const title of [
    "硬件月报｜曲屿光电完成A轮融资；青湾材料获得由岑沚创投领投的B轮融资",
    "硬件月报｜青湾材料获得由岑沚创投领投的B轮融资；曲屿光电完成A轮融资",
    "曲屿光电完成A轮融资；青湾材料获得由岑沚创投联合领投的B轮融资",
  ]) {
    await publish({ title, at, composite: title.includes("月报"),
      summary: title.includes("月报") ? "曲屿光电完成A轮融资。青湾材料本轮由岑沚创投领投。" : "两笔融资分别公告。" });
  }
  for (const investor of ["Vireo:Capital", "Vireo：Capital"]) {
    const qualified = `栖屿材料获得由${investor}领投的B轮融资`;
    const plain = "榛湾光电完成A轮融资";
    for (const deals of [[plain, qualified], [qualified, plain]]) {
      await publish({ title: "硬件月报｜" + deals.join("；"), at, composite: true,
        summary: `榛湾光电完成A轮融资。栖屿材料本轮由${investor}领投。` });
    }
  }
  const planned = await publish({ at, composite: true,
    title: "硬件月报｜朔谷医药完成A轮融资；远浦生物拟获得由岑沚创投领投的B轮融资",
    summary: "本轮由青溪资本领投。远浦生物拟由岑沚创投领投。" });
  const historical = await publish({ at, composite: true,
    title: "硬件月报｜银岑光电完成A轮融资；浦树材料去年获得由岑沚创投领投的B轮融资",
    summary: "本轮由青溪资本领投。此前浦树材料由岑沚创投领投。" });
  const joint = await publish({ at, composite: true,
    title: "硬件月报｜枫洲光电完成A轮融资；该公司获得由岑沚创投领投的B轮融资",
    summary: "A轮由山桥资本领投。B轮融资金额为5亿元，B轮由岑沚创投领投。" });
  const single = await publish({ at,
    title: "白濑仪器获得由山桥资本领投的C轮融资",
    summary: "本轮由山桥资本领投。" });
  await rebuildFundingRounds();
  const answer = await daily();
  assert.deepEqual(answer.rumours, []);
  assert.deepEqual(new Map(answer.rows.map(({ id, company, roundKey, amount, investors }) =>
    [id, { company, roundKey, amount, investors }])), new Map([
    [planned, { company: "朔谷医药", roundKey: "A", amount: null, investors: ["青溪资本"] }],
    [historical, { company: "银岑光电", roundKey: "A", amount: null, investors: ["青溪资本"] }],
    [joint, { company: "枫洲光电", roundKey: "B", amount: "5亿元", investors: ["岑沚创投"] }],
    [single, { company: "白濑仪器", roundKey: "C", amount: null, investors: ["山桥资本"] }],
  ]));
});

test("the completed financing object owns the stage, amount and investor across headline forms", async () => {
  const day = "2025-12-28";
  const at = day + "T02:00:00Z";
  const cases = [
    ["松澧光电", "松澧光电获得由岳谷医药C轮投资方青溪资本领投的5亿元B轮融资",
      "公司披露本轮融资。", "B轮", "5亿元", ["青溪资本"]],
    ["棠杉能源", "硬件月报｜棠杉能源完成A轮融资；棠杉能源获得由岳谷医药C轮投资方青溪资本领投的6亿元B轮融资",
      "A轮由山桥资本领投。B轮由青溪资本领投。", "A轮、B轮", "6亿元", ["青溪资本"]],
    ["竹玮材料", "硬件月报｜竹玮材料完成A轮融资；该公司同日获得由岳谷医药C轮投资方Vireo：Capital领投的7亿元B轮融资",
      "A轮由山桥资本领投。", "A轮、B轮", "7亿元", ["Vireo:Capital"]],
    ["涌池微电有限公司", "涌池微电有限公司，获得由岳谷医药C轮投资方青溪资本领投的4亿元B轮融资",
      "公司披露本轮融资。", "B轮", "4亿元", ["青溪资本"]],
    ["驰澄能源", "驰澄能源完成A轮融资；驰澄能源获得由岳谷医药C轮投资方青溪资本领投的9亿元B轮融资",
      "最新一轮为B轮。", "B轮", "9亿元", ["青溪资本"]],
    ["雪篱仪器", "雪篱仪器完成B轮融资",
      "雪篱仪器获得由岳谷医药C轮投资方青溪资本领投的3亿元B轮融资。", "B轮", "3亿元", ["青溪资本"]],
    ["青浦能源", "青浦能源完成B轮融资",
      "香屿医疗获得由岳谷医药C轮投资方青溪资本领投的3亿元B轮融资。", "B轮", null, []],
    ["枫潜智造", "1年拿下3轮数亿融资，资本看好一家具身智能公司",
      "具身智能初创公司枫潜智造获得由岳谷医药C轮投资方青溪资本领投的3亿元B轮融资。", "B轮", "3亿元", ["青溪资本"]],
    ["涧汀光学", "硬件月报｜涧汀光学完成A轮融资；该公司同日获得由青溪资本跟投的5亿元B轮融资",
      "A轮由山桥资本领投。B轮由青溪资本领投。", "A轮、B轮", "5亿元", ["青溪资本"]],
  ] as const;
  const expected = new Map();
  for (const [company, title, summary, roundLabel, amount, investors] of cases) {
    const id = await publish({ at, title, summary, composite: title.includes("月报") });
    expected.set(id, { company, roundKey: "B", roundLabel, amount, investors });
  }
  const main = await publish({ at, title: "桦塘仪器完成B轮融资" });
  const supplement = await publish({ at: day + "T03:00:00Z", source: 2,
    title: "桦塘仪器获得由岳谷医药C轮投资方青溪资本领投的8亿元B轮融资", summary: "公司披露本轮融资。" });
  await rebuildFundingRounds();
  const first = await daily();
  const row = first.rows.find(({ id }) => id === main)!;
  assert.deepEqual(new Map(first.rows.filter(({ id }) => id !== main).map(({ id, company, roundKey, roundLabel, amount, investors }) =>
    [id, { company, roundKey, roundLabel, amount, investors }])), expected);
  assert.deepEqual([row.roundKey, row.amount, row.investors, row.publishers],
    ["B", "8亿元", ["青溪资本"], ["虚构创投报", "虚构商业报"]]);

  await setVisibility(supplement, { visibility: "withdrawn", reason: "撤回虚构补充披露", version: 0 }, "test");
  assert.ok(!(await daily()).rows.some(({ id }) => id === main));
  await rebuildFundingRounds();
  const restored = (await daily()).rows.find(({ id }) => id === main)!;
  assert.deepEqual([restored.roundKey, restored.amount, restored.investors, restored.publishers], ["B", null, [], ["虚构创投报"]]);
});

test("modifier investor fallback does not duplicate a fuller bilingual name on the same round", async () => {
  const at = (hour: string) => `2025-12-29T${hour}:00:00Z`;
  const earlier = await publish({ at: at("01"), title: "晴湾光电完成B轮融资",
    summary: "晴湾光电完成由砚谷创投领投的1亿元B轮融资。" });
  await publish({ at: at("02"), source: 2, title: "晴湾光电完成B轮融资",
    summary: "本轮由砚谷创投（INK VALLEY）领投。" });
  const later = await publish({ at: at("03"), title: "滩峦科技完成B轮融资",
    summary: "本轮由雪岭创投（SNOW RIDGE）领投。" });
  await publish({ at: at("04"), source: 2, title: "滩峦科技完成B轮融资",
    summary: "滩峦科技完成由雪岭创投领投的1亿元B轮融资。" });
  await rebuildFundingRounds();
  const answer = await daily();
  assert.deepEqual(new Map(answer.rows.map(({ id, investors }) => [id, investors])), new Map([
    [earlier, ["砚谷创投（INK VALLEY）"]], [later, ["雪岭创投（SNOW RIDGE）"]],
  ]));
});

test("time-like words inside the named issuer are resolved before company keys merge", async () => {
  const at = (hour: string) => `2025-12-30T${hour}:00:00Z`;
  const expected = new Map();
  for (const [i, [verb, boundary, reverse]] of [
    ["宣布", "：", false], ["公布", ":", true], ["披露", "：", false], ["宣布", "", true],
  ].entries()) {
    const company = `柏霖${i}（苏州）科技有限公司`;
    const named = "今日" + company;
    const namedArticle = { title: named + verb + boundary + "完成3亿元B轮融资",
      at: at(reverse ? "02" : "01"), summary: i === 3 ? "本轮由青溪资本领投。" : named + "完成B轮融资，本轮由青溪资本领投。" };
    const plainArticle = { title: company + "完成4亿元B轮融资", at: at(reverse ? "01" : "02"),
      source: 2, summary: "本轮由棠溪创投领投。" };
    const id = await publish(namedArticle);
    const other = await publish(plainArticle);
    const supplemental = await publish({
      title: (i % 2 === 0 ? "今日：" : "今日") + company + "完成B轮融资",
      at: at("04"), source: 1, summary: company + "披露本轮融资。" });
    expected.set(id, { company: named.normalize("NFKC"), amount: "3亿元", investors: ["青溪资本"], members: (i % 2 === 0 ? [id] : [id, supplemental]).sort() });
    expected.set(other, { company: company.normalize("NFKC"), amount: "4亿元", investors: ["棠溪创投"],
      members: (i % 2 === 0 ? [other, supplemental] : [other]).sort() });
  }
  await rebuildFundingRounds();

  const answer = await daily();
  const memberships = await sql<{ primary: string; article: string }[]>`
    SELECT r.primary_article_id AS primary, m.article_id AS article FROM funding_rounds r
    JOIN funding_round_articles m ON m.round_id = r.id WHERE r.primary_article_id = ANY(${[...expected.keys()]})`;
  assert.deepEqual(new Map(answer.rows.map(({ id, company, amount, investors }) =>
    [id, { company, amount, investors, members: memberships.filter((m) => m.primary === id).map((m) => m.article).sort() }])), expected);
});

test("object investor lists split named investors without splitting their internal colons", async () => {
  const at = "2025-12-31T05:00:00Z";
  const cases = [
    ["澄桥材料", "Quartz:Capital与霜原创投", ["Quartz:Capital", "霜原创投"]],
    ["桦塘材料", "霜原创投与Quartz：Capital", ["霜原创投", "Quartz:Capital"]],
    ["烟柳材料", "Quartz:Capital、霜原创投", ["Quartz:Capital", "霜原创投"]],
    ["红崖材料", "Quartz:Capital", ["Quartz:Capital"]],
    ["兰岸材料", "知名机构及Quartz:Capital", ["Quartz:Capital"]],
    ["回洲材料", "柏原创投与霜原创投", ["柏原创投", "霜原创投"]],
  ] as const;
  const expected = new Map();
  for (const [company, list, investors] of cases) {
    const id = await publish({ at, title: `${company}获得由${list}领投的5亿元B轮融资`, summary: "公司披露本轮融资。" });
    expected.set(id, { company, roundKey: "B", amount: "5亿元", investors });
  }
  await rebuildFundingRounds();
  assert.deepEqual(new Map((await daily()).rows.map(({ id, company, roundKey, amount, investors }) =>
    [id, { company, roundKey, amount, investors }])), expected);
});

test("an ambiguous bare investor never consumes either distinct bilingual investor", async () => {
  const day = "2026-01-02";
  const expected = new Map();
  for (const [company, order] of [
    ["霜丘材料", ["short", "green", "tall"]],
    ["青坞材料", ["green", "tall", "short"]],
    ["雨汀材料", ["green", "short", "tall"]],
  ] as const) {
    let first = "";
    for (const [index, kind] of order.entries()) {
      const summary = kind === "short" ? "本轮由河杉创投领投。"
        : `${company}完成由河杉创投（${kind === "green" ? "GREEN RIVER" : "TALL RIVER"}）领投的1亿元B轮融资。`;
      const id = await publish({ at: `${day}T0${index + 1}:00:00Z`, source: index, title: company + "完成B轮融资", summary });
      if (index === 0) first = id;
    }
    expected.set(first, { company, investors: ["河杉创投", "河杉创投(GREEN RIVER)", "河杉创投(TALL RIVER)"].sort() });
  }
  await rebuildFundingRounds();
  assert.deepEqual(new Map((await daily()).rows.map(({ id, company, investors }) =>
    [id, { company, investors: [...investors].sort() }])), expected);
});

test("the scoped investor object survives a summary-derived stage and an initial company reference", async () => {
  const at = "2026-01-03T05:00:00Z";
  const cases = [
    ["木篱材料", "完成融资", "木篱材料", "7亿元", ["澄溪资本"]],
    ["霜汀材料", "完成B轮融资", "该公司", "7亿元", ["澄溪资本"]],
    ["桦屿材料", "完成B轮融资", "另一家公司", null, []],
    ["青池材料", "完成B轮融资", "雾江科技完成A轮融资， 该公司", null, []],
  ] as const;
  const expected = new Map();
  for (const [company, verb, subject, amount, investors] of cases) {
    const id = await publish({ at, title: company + verb,
      summary: subject + "获得由石溪医药C轮投资方澄溪资本领投的7亿元B轮融资。" });
    expected.set(id, { company, roundKey: "B", amount, investors });
  }
  await rebuildFundingRounds();
  assert.deepEqual(new Map((await daily()).rows.map(({ id, company, roundKey, amount, investors }) =>
    [id, { company, roundKey, amount, investors }])), expected);
});

test("an independently described shorter issuer cannot corroborate the title's longer legal name", async () => {
  const day = "2026-01-04";
  const expected = new Map();
  for (const [i, [verb, reverse, evidence]] of [
    ["宣布", false, "same-round-other"],
    ["公布", true, "different-round-other"],
    ["披露", true, "different-round-only"],
  ].entries()) {
    const base = `岩衡${i}（南通）材料有限公司`;
    const full = "今日" + base;
    const lead = evidence === "different-round-only" ? "" : full + "专注新材料。";
    const unrelated = base + "完成" + (evidence === "same-round-other" ? "B" : "A") + "轮融资。";
    const token = (hour: string) => day + "T" + hour + ":00:00Z";
    const long = await publish({ at: token(reverse ? "02" : "01"),
      title: full + verb + "：完成3亿元B轮融资", summary: lead + unrelated });
    const short = await publish({ at: token(reverse ? "01" : "02"), source: 2,
      title: base + "完成4亿元B轮融资", summary: "本轮由松浦创投领投。" });
    const boundary = await publish({ at: token("03"), source: 1,
      title: "今日：" + base + "完成B轮融资", summary: "本轮由松浦创投领投。" });
    const matched = await publish({ at: token("04"), source: 1,
      title: "今日" + base + "完成4亿元B轮融资", summary: base + "完成4亿元B轮融资。这笔B轮融资将用于研发。" });
    expected.set(long, { company: full.normalize("NFKC"), amount: "3亿元", disclosures: [
      { articleId: long, publisher: "虚构创投报", amount: "3亿元" },
      { articleId: matched, publisher: "虚构创投报", amount: "4亿元" },
    ], investors: [], members: [long, matched].sort() });
    expected.set(short, { company: base.normalize("NFKC"), amount: "4亿元", disclosures: [],
      investors: ["松浦创投"], members: [short, boundary].sort() });
  }
  await rebuildFundingRounds();
  const members = await sql<{ primary: string; article: string }[]>`
    SELECT r.primary_article_id AS primary, m.article_id AS article FROM funding_rounds r
    JOIN funding_round_articles m ON m.round_id = r.id WHERE r.primary_article_id = ANY(${[...expected.keys()]})`;
  const answer = await daily();
  assert.deepEqual(new Map(answer.rows.map(({ id, company, amount, amountDisclosures, investors }) => [id, {
    company, amount, disclosures: amountDisclosures, investors,
    members: members.filter((row) => row.primary === id).map((row) => row.article).sort(),
  }])), expected);
});

test("a calendar dateline uses the publication day without entering the issuer key", async () => {
  const day = "2026-01-07";
  const titleIssuer = "溪沚（苏州）科技有限公司";
  const normalized = titleIssuer.normalize("NFKC");
  const summary = titleIssuer + "披露本轮融资。";
  const primary = await publish({ at: day + "T01:00:00Z", title: titleIssuer + "完成B轮融资" });
  const todays = [];
  for (const [i, label] of ["1月7日：", "１月７日: ", "2026年1月7日："].entries()) {
    todays.push(await publish({ at: day + `T0${i + 2}:00:00Z`, source: 2,
      title: label + titleIssuer + "完成4亿元B轮融资", summary: "本轮由松浦创投领投。",
      ...(i === 1 ? { publicationTime: day } : {}) }));
  }
  for (const label of ["1月6日：", "1月8日：", "2025年1月7日："]) {
    await publish({ at: day + "T06:00:00Z", title: label + titleIssuer + "完成6亿元C轮融资", summary });
  }
  const distinct = await publish({ at: day + "T08:00:00Z", title: "今日" + titleIssuer + "宣布：完成3亿元B轮融资",
    summary: "今日" + titleIssuer + "完成B轮融资。" });
  await rebuildFundingRounds();
  const answer = await daily();
  const members = await sql<{ primary: string; article: string }[]>`
    SELECT r.primary_article_id AS primary, m.article_id AS article FROM funding_rounds r
    JOIN funding_round_articles m ON m.round_id = r.id WHERE r.primary_article_id = ANY(${[primary, distinct]})`;
  assert.deepEqual(new Map(answer.rows.map(({ id, company, roundKey, amount, investors }) => [id, {
    company, roundKey, amount, investors, members: members.filter((row) => row.primary === id).map((row) => row.article).sort(),
  }])), new Map([
    [primary, { company: normalized, roundKey: "B", amount: "4亿元", investors: ["松浦创投"], members: [primary, ...todays].sort() }],
    [distinct, { company: "今日" + normalized, roundKey: "B", amount: "3亿元", investors: [], members: [distinct] }],
  ]));
});

test("matching transaction wording does not identify an undelimited time-like issuer", async () => {
  const day = "2026-01-05";
  const expected = new Map();
  for (const [i, [amount, additional, reverse]] of ([
    ["4亿元", "", false],
    ["3亿元", "与完整主体不存在股权或业务关系。", true],
    ["", "两笔融资分别完成。", false],
    ["", "", true],
    ["4亿元", "本轮", true],
    ["3亿元", "这笔B轮融资将用于研发。", false],
  ] as const).entries()) {
    const shorter = `梧屿${i}（苏州）控股有限公司`;
    const whole = "今日" + shorter;
    const at = (hour: string) => day + "T" + hour + ":00:00Z";
    const short = await publish({ at: at(reverse ? "02" : "01"), source: 2,
      title: shorter + "完成" + (i === 5 ? "3亿元" : "4亿元") + "B轮融资", summary: "本轮由松浦创投领投。" });
    const lead = additional === "本轮" ? shorter + "披露本轮融资金额为" + amount
      : shorter + "完成" + amount + "B轮融资。";
    const long = await publish({ at: at(reverse ? "01" : "02"),
      title: whole + "宣布：完成3亿元B轮融资", summary: lead + additional.replace("完整主体", whole).replace(/^本轮$/, "") });
    expected.set(short, { company: shorter.normalize("NFKC"), amount: i === 5 ? "3亿元" : "4亿元",
      investors: ["松浦创投"], members: [short] });
    expected.set(long, { company: whole.normalize("NFKC"), amount: "3亿元", investors: [], members: [long] });
  }
  await rebuildFundingRounds();
  const members = await sql<{ primary: string; article: string }[]>`
    SELECT r.primary_article_id AS primary, m.article_id AS article FROM funding_rounds r
    JOIN funding_round_articles m ON m.round_id = r.id WHERE r.primary_article_id = ANY(${[...expected.keys()]})`;
  assert.deepEqual(new Map((await daily(day)).rows.map(({ id, company, amount, investors }) => [id, {
    company, amount, investors, members: members.filter((row) => row.primary === id).map((row) => row.article).sort(),
  }])), expected);
});

test("transaction amounts and separation wording do not establish an issuer alias", async () => {
  const day = "2026-01-08";
  const cases = [
    "完成3亿元B轮融资。这两笔B轮融资各自进行。",
    "披露本轮融资，融资金额为4亿元。",
    "完成3亿元B轮融资，融资金额为4亿元。",
    "完成30000万元B轮融资。上述两次B轮交易并非同一笔融资。",
    "披露本轮融资，融资金额为30000万元。",
    "完成30000万元B轮融资。这笔B轮融资将用于研发。邻川材料完成5亿元A轮融资，融资金额为5亿元。这两笔A轮融资分别进行。",
    "完成3亿元B轮融资。这两笔A轮与B轮融资分别完成。",
    "完成3亿元B轮融资。这两笔B轮与A轮融资彼此独立。",
    "完成3亿元B轮融资，本轮资金用于研发，融资金额为4亿元。",
    "完成3亿元B轮融资。这笔B轮融资将用于研发。这两笔A轮交易分别完成。",
    "完成3亿元B轮融资，这笔B轮融资将用于研发，另一公司完成6亿元C轮融资，融资金额为6亿元。",
    "完成3亿元B轮融资。这笔B轮融资将用于研发。邻川材料完成5亿元B轮融资且与其合作方没有股权关系。",
  ] as const;
  const expected = new Map();
  for (const [i, lead] of cases.entries()) {
    const short = `珠岭${i}（苏州）控股有限公司`;
    const long = "今日" + short;
    const primary = await publish({ at: day + "T01:00:00Z", title: short + "完成3亿元B轮融资",
      source: 2, summary: "本轮由岚澄投资领投。" });
    const supplemental = await publish({ at: day + "T02:00:00Z", title: long + "宣布：完成3亿元B轮融资", summary: short + lead });
    expected.set(primary, { company: short.normalize("NFKC"), amount: "3亿元", investors: ["岚澄投资"],
      members: [primary] });
    expected.set(supplemental, { company: long.normalize("NFKC"), amount: "3亿元", investors: [], members: [supplemental] });
  }
  await rebuildFundingRounds();

  const members = await sql<{ primary: string; article: string }[]>`
    SELECT r.primary_article_id AS primary, m.article_id AS article FROM funding_rounds r
    JOIN funding_round_articles m ON m.round_id = r.id WHERE r.primary_article_id = ANY(${[...expected.keys()]})`;
  const answer = await daily(day);
  assert.deepEqual(new Map(answer.rows.map(({ id, company, amount, investors }) => [id, {
    company, amount, investors, members: members.filter((row) => row.primary === id).map((row) => row.article).sort(),
  }])), expected);
});

test("attribution and singular transaction references do not establish an issuer alias", async () => {
  const day = "2026-01-09";
  const cases = [
    "完成3亿元B轮融资。",
    "完成30000万元B轮融资。这两笔B轮融资，分别由两家不同公司完成。",
    "完成3亿元B轮融资。据披露，这两笔B轮交易,并非同一笔。",
    "披露本轮融资，据公告，融资金额为4亿元。",
    "披露本轮融资,按公告所述,融资金额为30000万元。",
    "披露本轮融资。这两笔B轮融资，据公司公告，分别完成。",
    "披露本轮融资。这笔B轮融资，据公司公告，由两家机构完成。",
    "完成3亿元B轮融资。这笔B轮融资，由两家不同机构联合完成。",
    "披露本轮融资，据公司披露金额为4亿元。山桥科技完成3亿元B轮融资。",
    "披露本轮融资，据公告，融资金额为30000万元。山桥科技完成4亿元B轮融资且与其合作方没有股权关系。",
  ] as const;
  const expected = new Map();
  for (const [i, lead] of cases.entries()) {
    const short = `锦芦${i}（苏州）控股有限公司`;
    const long = "今日" + short;
    const primary = await publish({ at: day + "T01:00:00Z", title: short + "完成3亿元B轮融资",
      source: 2, summary: "本轮由荇洲投资领投。" });
    const supplemental = await publish({ at: day + "T02:00:00Z", title: long + "宣布：完成3亿元B轮融资", summary: short + lead });
    expected.set(primary, { company: short.normalize("NFKC"), amount: "3亿元", investors: ["荇洲投资"],
      members: [primary] });
    expected.set(supplemental, { company: long.normalize("NFKC"), amount: "3亿元", investors: [], members: [supplemental] });
  }
  await rebuildFundingRounds();
  const members = await sql<{ primary: string; article: string }[]>`
    SELECT r.primary_article_id AS primary, m.article_id AS article FROM funding_rounds r
    JOIN funding_round_articles m ON m.round_id = r.id WHERE r.primary_article_id = ANY(${[...expected.keys()]})`;
  assert.deepEqual(new Map((await daily(day)).rows.map(({ id, company, amount, investors }) => [id, {
    company, amount, investors, members: members.filter((row) => row.primary === id).map((row) => row.article).sort(),
  }])), expected);
});

test("delimited datelines and exact names preserve identity across time-like prefixes", async () => {
  const day = "2026-01-10";
  const cases = [
    { lead: "披露本轮融资，据企业公告，融资金额为4亿元。", amount: "4亿元" },
    { lead: "披露本轮融资。这两笔B轮融资，据企业公告，分别由两家不同公司完成。" },
    { lead: "披露本轮融资。这两笔B轮融资由不同公司完成。" },
    { lead: "披露本轮融资，据企业公告，融资金额为30000万元。" },
    { lead: "完成3亿元B轮融资。这笔B轮融资，据企业公告，由两家不同机构联合完成。" },
    { lead: "披露本轮融资。这笔B轮融资由不同机构共同完成。" },
    { lead: "披露本轮融资。", prefix: "今日：", merge: true },
    { lead: "披露本轮融资。", prefix: "1月10日：", merge: true },
    { lead: "披露本轮融资。", prefix: "相同全名", merge: true },
    { lead: "完成3亿元B轮融资。", naming: (whole: string, short: string) => whole + "（简称“" + short + "”）。" },
    { lead: "披露本轮融资。", naming: (whole: string, short: string) => short + "的工商全称为「" + whole + "」。" },
    { lead: "完成3亿元B轮融资。", naming: (whole: string, short: string) =>
      whole + "（以下简称“" + short + "”）宣布完成3亿元B轮融资。" },
    { lead: "披露本轮融资。", naming: (whole: string, short: string) =>
      whole + "（简称“" + short + "”）。" + short + "和" + whole + "分头完成融资。" },
    { lead: "披露本轮融资。", naming: (whole: string, short: string) => "另一家公司的全称为「" + whole + "」。" + short + "专注研发。" },
    { lead: "完成3亿元B轮融资。", naming: (whole: string, short: string) =>
      whole + "（简称“" + short + "”）。" + whole + "与" + short + "并非同一主体。" },
  ];
  const expected = new Map();
  for (const [i, { lead, naming, prefix = "今日", merge, amount = "3亿元" }] of cases.entries()) {
    const shorter = "涟汀" + i + "(苏州)控股有限公司";
    const whole = "今日" + shorter;
    const shortName = prefix === "相同全名" ? whole : shorter;
    const titleName = prefix === "相同全名" ? whole : prefix + shorter;
    const short = await publish({ at: day + "T01:00:00Z", title: shortName + "完成" + amount + "B轮融资",
      source: 2, summary: "本轮由荇洲投资领投。" });
    const long = await publish({ at: day + "T02:00:00Z", title: titleName + "宣布：完成3亿元B轮融资",
      summary: (naming?.(whole, shorter) ?? "") + shortName + lead });
    expected.set(short, { company: shortName, amount, investors: ["荇洲投资"], publishers: merge ? 2 : 1,
      members: merge ? [short, long].sort() : [short] });
    if (!merge) expected.set(long, { company: whole, amount: "3亿元", investors: [], publishers: 1, members: [long] });
  }
  await rebuildFundingRounds();
  const members = await sql<{ primary: string; article: string }[]> `
    SELECT r.primary_article_id AS primary, m.article_id AS article FROM funding_rounds r
    JOIN funding_round_articles m ON m.round_id = r.id WHERE r.primary_article_id = ANY(${[...expected.keys()]})`;
  assert.deepEqual(new Map((await daily(day)).rows.map(({ id, company, amount, investors, publishers }) => [id, {
    company, amount, investors, publishers: publishers.length,
    members: members.filter((row) => row.primary === id).map((row) => row.article).sort(),
  }])), expected);
});

test("a naming claim cannot replace an attached full legal issuer with another", async () => {
  const day = "2026-01-11";
  const at = (hour: string) => day + "T" + hour + ":00:00Z";
  const expected = new Map();
  const splits = [
    ["沄松", "（简称“", "”）。交易所随后澄清，两家公司并非同一主体。"],
    ["沄槐", "（简称“", "”）。这两笔B轮融资由不同公司完成。"],
    ["沄柳", "（以下简称“", "”），但公告明确两家公司是不同的法人主体。"],
    ["沄杉", "（简称“", "”）。这笔B轮融资由两家机构联合完成。"],
  ] as const;
  for (const [stem, declaration, tail] of splits) {
    const short = stem + "（苏州）控股有限公司";
    const full = "今日" + short;
    const first = await publish({ at: at("01"), title: short + "完成3亿元B轮融资", source: 2,
      summary: "本轮由青帆创投领投。" });
    const second = await publish({ at: at("02"), title: full + "宣布：完成3亿元B轮融资",
      summary: full + declaration + short + tail });
    expected.set(first, { company: short.normalize("NFKC"), amount: "3亿元", investors: ["青帆创投"],
      publishers: ["虚构商业报"], members: [first] });
    expected.set(second, { company: full.normalize("NFKC"), amount: "3亿元", investors: [],
      publishers: ["虚构创投报"], members: [second] });
  }

  for (const [name, other, summary] of [
    ["今日沄樟(苏州)控股有限公司", "今日沄樟(苏州)控股有限公司", "本轮由青帆创投领投。"],
    ["沄桦(苏州)控股有限公司", "1月11日：沄桦(苏州)控股有限公司", "本轮由青帆创投领投。"],
    ["今日涟桥控股有限公司", "涟桥控股", "涟桥控股工商全称为今日涟桥控股有限公司。本轮由青帆创投领投。"],
  ]) {
    const first = await publish({ at: at("01"), title: name + "完成3亿元B轮融资" });
    const second = await publish({ at: at("02"), title: other + "完成3亿元B轮融资", source: 2, summary });
    expected.set(first, { company: name, amount: "3亿元", investors: ["青帆创投"],
      publishers: ["虚构商业报", "虚构创投报"].sort(), members: [first, second].sort() });
  }

  await rebuildFundingRounds();
  const stored = await sql<{ primary: string; company_key: string; article: string }[]>`
    SELECT r.primary_article_id AS primary, r.company_key, m.article_id AS article FROM funding_rounds r
    JOIN funding_round_articles m ON m.round_id = r.id WHERE r.primary_article_id = ANY(${[...expected.keys()]})`;
  assert.deepEqual(new Map((await daily(day)).rows.map(({ id, company, roundKey, amount, investors, publishers }) => {
    assert.equal(roundKey, "B");
    return [id, { company, amount, investors, publishers: [...publishers].sort(),
      members: stored.filter((row) => row.primary === id).map((row) => row.article).sort() }];
  })), expected);
  assert.equal(new Set(stored.map((row) => row.company_key)).size, expected.size);
});

test("legal issuer boundaries preserve independent fields with reversed input and insertion order", async () => {
  for (const [index, reverse] of [false, true].entries()) {
    const day = `2026-01-${12 + index}`;
    const stem = reverse ? "岚榆" : "岚槐";
    const short = stem + "（苏州）控股有限公司";
    const full = "今日" + short;
    const genuineFull = "今日" + stem + "智造有限公司";
    const genuineShort = stem + "智造";
    const reports: Fixture[] = [
      { at: day + "T01:00:00Z", title: short + "完成3亿元B轮融资", source: 2, summary: "本轮由青帆创投领投。" },
      { at: day + "T02:00:00Z", title: full + "宣布：完成5亿元B轮融资", summary: full + "（简称“" + short + "”）。本轮由紫岚资本领投。" },
      { at: day + "T03:00:00Z", title: genuineFull + "完成2亿元A轮融资", summary: "本轮由青帆创投领投。" },
      { at: day + "T04:00:00Z", title: genuineShort + "完成2亿元A轮融资", source: 2, summary: genuineShort + "工商全称为" + genuineFull + "。本轮由青帆创投领投。" },
    ];
    const ids: string[] = [];
    for (const i of reverse ? [3, 2, 1, 0] : [0, 1, 2, 3]) ids[i] = await publish(reports[i]!);
    const input: FundingReport[] = reports.map((r,i)=>({article_id:ids[i]!,revision:1,title:r.title,summary:r.summary??null,published_at:new Date(r.at),discovered_at:new Date(r.at),date_only:false,tags:[],composite:false}));
    assert.deepEqual(mergeFundingReports(input),mergeFundingReports([...input].reverse()));
    await rebuildFundingRounds();
    const members = await sql<{ primary: string; article: string; company_key: string }[]>`
      SELECT r.primary_article_id AS primary, m.article_id AS article, r.company_key FROM funding_rounds r
      JOIN funding_round_articles m ON m.round_id=r.id WHERE r.primary_article_id=ANY(${ids})`;
    const rows = (await daily(day)).rows;
    assert.deepEqual(new Map(rows.map(r => [r.id, { company:r.company, amount:r.amount, investors:r.investors,
      members:members.filter(m=>m.primary===r.id).map(m=>m.article).sort() }])), new Map([
        [ids[0], { company:short.normalize("NFKC"), amount:"3亿元", investors:["青帆创投"], members:[ids[0]] }],
        [ids[1], { company:full.normalize("NFKC"), amount:"5亿元", investors:["紫岚资本"], members:[ids[1]] }],
        [ids[2], { company:genuineFull, amount:"2亿元", investors:["青帆创投"], members:[ids[2],ids[3]].sort() }],
      ]));
    assert.equal(new Set(members.map(m=>m.company_key)).size,3);
  }
});

test("two independently confirmed issuers make a digest without relying on a publication heading", async () => {
  const day = "2026-02-03";
  for (const title of [
    "湾区周讯｜深圳「芦港生物」完成3亿元B轮融资，深圳「柳岬新材」完成亿元A轮融资",
    "芦港生物完成3亿元B轮融资；柳岬新材完成亿元A轮融资",
    "芦港生物获得由青溪资本领投的B轮融资，柳岬新材完成A轮融资",
  ]) await publish({ at: day + "T01:00:00Z", title });
  const same = await publish({ at: day + "T02:00:00Z", title: "叶礁生物完成A轮融资，叶礁生物完成2亿元B轮融资" });
  const pending = await publish({ at: day + "T03:00:00Z", title: "枫垣科技完成A轮融资，竹洲科技拟完成B轮融资" });
  const past = await publish({ at: day + "T04:00:00Z", title: "杉桥科技完成A轮融资，此前竹洲科技完成B轮融资" });
  const investor = await publish({ at: day + "T05:00:00Z", title: "栎湖科技完成A轮融资，青溪资本领投" });
  await rebuildFundingRounds();
  assert.deepEqual(new Map((await daily(day)).rows.map(({ id, company, roundKey }) => [id, [company, roundKey]])), new Map([
    [same, ["叶礁生物", "B"]], [pending, ["枫垣科技", "A"]], [past, ["杉桥科技", "A"]], [investor, ["栎湖科技", "A"]],
  ]));
});

test("publication separators and visibility announcements do not become part of an issuer name", async () => {
  const day = "2026-02-04";
  const cases = [
    ["产业动态｜雾柳科技・完成2亿元A轮融资", "雾柳科技"],
    ["雾・柳科技完成2亿元A轮融资", "雾・柳科技"],
    ["Dawn AI 亮相并完成2000万美元A轮融资", "Dawn AI"],
    ["Aspen Photonics 结束隐身状态，获2000万美元A轮融资", "Aspen Photonics"],
    ["“星舰挑战者”太空雾柳完成2亿元A轮融资", "太空雾柳"],
  ];
  const expected = new Map();
  for (const [title, company] of cases) {
    const id = await publish({ at: day + "T01:00:00Z", title: title! });
    expected.set(id, company);
  }
  await publish({ at: day + "T02:00:00Z", title: "获 2000 万美元A轮融资" });
  await rebuildFundingRounds();
  assert.deepEqual(new Map((await daily(day)).rows.map(({ id, company }) => [id, company])), expected);
});

test("independent financing objects use Chinese numeral and currency-level spellings consistently", async () => {
  const day = "2026-02-06";
  for (const title of [
    "湾区周讯｜香港「星河九洲」完成亿级美元A轮融资，广州「雾象科技」完成近两亿元C轮融资",
    "星河九洲完成近两亿元C轮融资，雾象科技完成亿级美元A轮融资",
    "星河九洲完成七千万元B轮融资，雾象科技完成约三亿元C轮融资",
  ]) await publish({ at: day + "T01:00:00Z", title });
  const same = await publish({ at: day + "T02:00:00Z", title: "叶洲生物完成亿级美元A轮融资，叶洲生物完成近两亿元B轮融资" });
  const pending = await publish({ at: day + "T03:00:00Z", title: "叶湖科技完成亿级美元A轮融资，竹岛科技拟完成近两亿元C轮融资" });
  const historical = await publish({ at: day + "T04:00:00Z", title: "棠洲科技完成亿级美元A轮融资，此前竹岛科技完成近两亿元C轮融资" });
  await rebuildFundingRounds();
  assert.deepEqual(new Map((await daily(day)).rows.map(({ id, company, roundKey }) => [id, [company, roundKey]])), new Map([
    [same, ["叶洲生物", "B"]], [pending, ["叶湖科技", "A"]], [historical, ["棠洲科技", "A"]],
  ]));
});

test("closed editorial wrappers and role prefaces select a deal without shortening legal issuers", async () => {
  const day = "2026-02-07";
  const cases: [string, string, string][] = [
    ["【首发】雾岭制药完成超4亿元A轮融资，青溪资本领投", "雾岭制药", "A"],
    ["创业融资 | 我校孵化企业达湖生物完成2200万美元A轮融资", "达湖生物", "A"],
    ["青溪资本领投，恒林医药旗下松岳生物完成近1亿美元A轮融资", "松岳生物", "A"],
    ["热烈庆祝RDF客户涧源生物完成超5亿元C轮融资", "涧源生物", "C"],
    ["朔源生命科学首次亮相，完成近千万美元的种子轮融资", "朔源生命科学", "种子"],
    ["首发沄樟（苏州）控股有限公司完成3亿元B轮融资", "首发沄樟(苏州)控股有限公司", "B"],
    ["沄樟（苏州）控股有限公司完成3亿元B轮融资", "沄樟(苏州)控股有限公司", "B"],
    ["热烈庆祝RDF客户涧源生物有限公司完成3亿元B轮融资", "热烈庆祝RDF客户涧源生物有限公司", "B"],
  ];
  const expected = new Map();
  const ids: string[] = [];
  for (const [title, company, round] of cases) {
    const id = await publish({ at: day + "T01:00:00Z", title });
    ids.push(id);
    expected.set(id, [company, round]);
  }
  const repeat = await publish({ at: day + "T02:00:00Z", title: "【首发】首发沄樟（苏州）控股有限公司完成3亿元B轮融资", source: 2 });
  await rebuildFundingRounds();
  const rows = (await daily(day)).rows;
  assert.deepEqual(new Map(rows.map(({ id, company, roundKey }) => [id, [company, roundKey]])), expected);
  assert.equal(rows.find(row => row.id === ids[0])?.amount, "超4亿元");
  assert.equal(rows.find(row => row.id === ids[1])?.amount, "2200万美元");
  assert.ok(rows.find(row => row.id === ids[5])?.publishers.includes("虚构商业报"));
  assert.ok(!rows.some(row => row.id === repeat));
});

test("a leading venture-weekly genre remains a roundup even with only one spotlight financing", async () => {
  const day = "2026-02-08";
  const genre = [
    "创投周报 vol.87｜叶河科技完成G2轮10亿美元融资，以及多个早期项目",
    "创投周报 vol.78 | 「竹星科技」完成数亿元A轮融资，云岭推出工业软件",
    "安徽创投周报 | 雾洲半导体完成新一轮融资",
    "江西创投周报｜柳洲科技完成C轮，另有产业基金动态",
  ];
  for (const title of genre) await publish({ at: day + "T01:00:00Z", title });
  const attributed = await publish({ at: day + "T02:00:00Z", title: "叶岬科技完成A轮融资｜安徽创投周报" });
  const cited = await publish({ at: day + "T03:00:00Z", title: "据《安徽创投周报》报道，叶桥科技完成B轮融资" });
  const publication = await publish({ at: day + "T04:00:00Z", title: "行业周报｜叶芦科技完成C轮融资，青溪资本领投" });
  const name = await publish({ at: day + "T05:00:00Z", title: "创投周报科技有限公司完成A轮融资" });
  await rebuildFundingRounds();
  assert.deepEqual(new Set((await daily(day)).rows.map(({ id }) => id)), new Set([attributed, cited, publication, name]));
});

// Issue #70: the issuer is settled before the deal. The fixtures keep the shape of the 2026-12-07/09 production rows
// (a region-prefixed full name in the summary, a 将 headline, a product named as the issuer) under invented names.
const report = (article_id: string, at: string, title: string, summary: string | null = null): FundingReport => ({
  article_id, revision: 1, title, summary, published_at: new Date(at), discovered_at: new Date(at), date_only: false, tags: [], composite: false,
});
const rowsOf = (reports: readonly FundingReport[]) => mergeFundingReports(reports).rounds.map((round) => ({
  company: round.company, mergeKey: round.mergeKey, members: round.members.map(({ article_id }) => article_id).sort(),
  amount: round.fields.amount?.text ?? null, investors: round.fields.investors,
}));

test("a report's own summary names its issuer: a shorter title name joins the full name's row in either order", () => {
  const short = report("short", "2026-03-02T09:16:00Z", "澄音科技完成数千万元天使+轮融资，沐岚股份与孚川资本领投",
    "深圳澄音科技（Lumi AI）完成数千万元天使+轮融资，由沐岚股份与孚川资本领投。该公司为语音基础模型企业。");
  const full = report("full", "2026-03-01T16:00:00Z", "深圳澄音科技完成数千万元天使+轮融资，沐岚股份、孚川资本领投",
    "深圳澄音科技完成数千万元天使+轮融资，由沐岚股份与孚川资本领投，长岳投资参与。本轮融资金额未披露。");
  const expected = [{ company: "深圳澄音科技", mergeKey: "天使+", members: ["full", "short"], amount: "数千万元", investors: ["沐岚股份", "孚川资本", "长岳投资"] }];
  assert.deepEqual(rowsOf([short, full]), expected);
  assert.deepEqual(rowsOf([full, short]), expected);
  const [round] = mergeFundingReports([short, full]).rounds;
  assert.deepEqual(round!.identity.aliases.filter(({ basis }) => basis === "summary_subject"), [
    { name: "lumiai", articleId: "short", basis: "summary_subject" },
    { name: "深圳澄音科技", articleId: "short", basis: "summary_subject" },
  ]);
  assert.deepEqual(round!.identity.members, [
    { articleId: "full", company: "深圳澄音科技", basis: "anchor", name: null },
    { articleId: "short", company: "澄音科技", basis: "name", name: "深圳澄音科技" },
  ]);

  // Without the report saying so, a place prefix, a longer name, another round or another deal links nothing.
  assert.deepEqual(rowsOf([
    report("bare", "2026-03-03T01:00:00Z", "澄岸科技完成天使+轮融资", "本轮由沐岚股份领投。"),
    report("placed", "2026-03-03T02:00:00Z", "深圳澄岸科技完成天使+轮融资", "本轮由沐岚股份领投。"),
    report("round", "2026-03-03T03:00:00Z", "澄川科技完成A轮融资", "深圳澄川科技完成天使轮融资。"),
    report("amount", "2026-03-03T04:00:00Z", "澄河科技完成3亿元A轮融资", "深圳澄河科技完成5亿元A轮融资。"),
    report("other", "2026-03-03T05:00:00Z", "澄溪科技完成A轮融资", "竞争对手深圳澄溪科技完成A轮融资。"),
    report("placed-river", "2026-03-03T06:00:00Z", "深圳澄河科技完成5亿元A轮融资"),
    report("placed-stream", "2026-03-03T07:00:00Z", "深圳澄溪科技完成A轮融资"),
    report("placed-cove", "2026-03-03T08:00:00Z", "深圳澄川科技完成A轮融资"),
    report("unrelated", "2026-03-03T09:00:00Z", "澄港科技完成B轮融资", "青屿科技完成B轮融资。"),
    report("named", "2026-03-03T10:00:00Z", "青屿科技完成B轮融资"),
    report("described", "2026-03-03T10:30:00Z", "Lumora 完成 5000 万美元 A 轮融资", "AI 公司 Lumora 完成 5000 万美元 A 轮融资，投资方包括 FirstPeak。"),
    report("legal-long", "2026-03-03T11:00:00Z", "今日澄林(苏州)控股有限公司完成3亿元C轮融资", "澄林(苏州)控股有限公司完成3亿元C轮融资。"),
    report("legal-short", "2026-03-03T12:00:00Z", "澄林(苏州)控股有限公司完成3亿元C轮融资"),
  ]).map(({ company, members }) => [company, members]), [
    ["澄岸科技", ["bare"]], ["深圳澄岸科技", ["placed"]], ["澄川科技", ["round"]], ["澄河科技", ["amount"]],
    ["澄溪科技", ["other"]], ["深圳澄河科技", ["placed-river"]], ["深圳澄溪科技", ["placed-stream"]], ["深圳澄川科技", ["placed-cove"]],
    ["澄港科技", ["unrelated"]], ["青屿科技", ["named"]], ["Lumora", ["described"]],
    ["今日澄林(苏州)控股有限公司", ["legal-long"]], ["澄林(苏州)控股有限公司", ["legal-short"]],
  ]);
  // A subject the parser left with a descriptor, a relative clause or a date is no name evidence.
  for (const [title, summary] of [["Lumora 完成 A 轮融资", "AI 公司 Lumora 完成 A 轮融资。"], ["三衡万智完成种子轮融资", "专注于生物混合智能的三衡万智完成种子轮融资。"],
    ["开元中国完成 D 轮融资", "开元中国于 2026-12-04 完成 D 轮融资。"], ["宁波澄芯光电完成A轮融资", "宁波澄芯光电完成A轮融资。"],
    ["澄汐医疗完成1亿元A轮融资", "澄汐医疗集团完成1亿元A轮融资，澄汐医疗是其控股子公司。"]]) {
    assert.deepEqual(mergeFundingReports([report("x", "2026-03-03T13:00:00Z", title!, summary!)]).rounds[0]!.identity.aliases
      .filter(({ basis }) => basis === "summary_subject"), [], title);
  }
  assert.deepEqual(mergeFundingReports([report("x", "2026-03-03T13:00:00Z", "澄芯光电完成A轮融资", "宁波澄芯光电完成A轮融资。")]).rounds[0]!
    .identity.aliases.filter(({ basis }) => basis === "summary_subject").map(({ name }) => name), ["宁波澄芯光电"]);
  // An investor's own parent in the same clause relates the investor, not the two names.
  assert.deepEqual(mergeFundingReports([report("x", "2026-03-03T13:00:00Z", "元澈光电获国新基金领投C轮融资",
    "国新基金旗下国风投新智基金联合领投宁波元澈光电C轮融资，资金用于光芯片产线扩产。")]).rounds[0]!
    .identity.aliases.filter(({ basis }) => basis === "summary_subject").map(({ name }) => name), ["宁波元澈光电"]);
  // Nor is another complete legal name recorded as this issuer's alias.
  assert.deepEqual(mergeFundingReports([report("legal-long", "2026-03-03T11:00:00Z", "今日澄林(苏州)控股有限公司完成3亿元C轮融资",
    "澄林(苏州)控股有限公司完成3亿元C轮融资。")]).rounds[0]!.identity.aliases.map(({ basis }) => basis), ["title"]);
  // Unproven overlapping names stay two rows with a hint on the later one; conflicting amounts give none.
  const { rounds } = mergeFundingReports([
    report("bare", "2026-03-03T01:00:00Z", "澄岸科技完成天使+轮融资", "本轮由沐岚股份领投。"),
    report("placed", "2026-03-03T02:00:00Z", "深圳澄岸科技完成天使+轮融资", "本轮由沐岚股份领投。"),
    report("amount", "2026-03-03T04:00:00Z", "澄河科技完成3亿元A轮融资"),
    report("placed-river", "2026-03-03T06:00:00Z", "深圳澄河科技完成5亿元A轮融资"),
  ]);
  assert.deepEqual(rounds.map(({ company, identity: { candidates } }) => [company, candidates.map(({ basis, other }) => [basis, other.company])]), [
    ["澄岸科技", []], ["深圳澄岸科技", [["name_overlap", "澄岸科技"]]], ["澄河科技", []], ["深圳澄河科技", []],
  ]);
});

test("a 将 headline that extends a round keeps the issuer without the particle", () => {
  assert.deepEqual(rowsOf([report("extend", "2026-03-04T00:00:00Z", "Qubrix将A轮融资扩大至1.4亿欧元，加速硅基量子计算机商业化",
    "法国硅基量子计算公司Qubrix完成2,500万欧元A轮追加融资，本轮总额达1.4亿欧元。")]).map(({ company, mergeKey }) => [company, mergeKey]),
  [["Qubrix", "A"]]);
  // A name that really ends in 将 is not cut when no extended round follows.
  assert.deepEqual(rowsOf([report("name", "2026-03-04T01:00:00Z", "百川将完成A轮融资")]).map(({ company }) => company), []);
});

test("a denied completion is no round, while a name or a denial of something else keeps the deal", () => {
  const read = (title: string) => {
    const { rounds, skipped } = mergeFundingReports([report("deny", "2026-03-04T00:00:00Z", title)]);
    return [rounds.map(({ company, mergeKey }) => `${company}/${mergeKey}`), skipped];
  };
  assert.deepEqual(read("山云科技否认完成10亿元A轮融资"), [[], { "负面进展": 1 }]);
  assert.deepEqual(read("山云科技否认已获A轮融资"), [[], { "负面进展": 1 }]);
  assert.deepEqual(read("山云科技否认完成A轮融资，称仍在洽谈"), [[], { "负面进展": 1 }]);
  assert.deepEqual(read("山云科技完成A轮融资，否认此前估值传闻"), [["山云科技/A"], {}]);
  assert.deepEqual(read("否认科技完成A轮融资"), [["否认科技/A"], {}]);
  assert.deepEqual(read("辟谣宝完成A轮融资"), [["辟谣宝/A"], {}]);
});

test("an alias-merged round, its rumour link and its count disappear with a withdrawn member until the rebuild splits it", async () => {
  const rumour = await publish({ at: "2026-03-10T02:00:00Z", title: "澄鸣科技正在洽谈天使+轮融资" });
  const full = await publish({ at: "2026-03-11T01:00:00Z", source: 2, title: "深圳澄鸣科技完成数千万元天使+轮融资",
    summary: "深圳澄鸣科技完成数千万元天使+轮融资，由沐岚股份领投，长岳投资参与。" });
  const short = await publish({ at: "2026-03-11T02:00:00Z", title: "澄鸣科技完成数千万元天使+轮融资",
    summary: "深圳澄鸣科技（Echo AI）完成数千万元天使+轮融资，由沐岚股份与孚川资本领投。" });
  await rebuildFundingRounds();
  const merged = await daily("2026-03-11");
  assert.deepEqual(merged.rows.map(({ id, investors, publishers }) => ({ id, investors, publishers: publishers.length })), [
    { id: full, investors: ["沐岚股份", "长岳投资", "孚川资本"], publishers: 2 },
  ]);
  assert.equal(merged.count, 1);
  const stored = await sql<{ identity: { aliases: unknown[]; members: Array<{ articleId: string; basis: string }> } }[]>`
    SELECT identity FROM funding_rounds WHERE primary_article_id = ${full}`;
  assert.deepEqual(stored[0]!.identity.members.map(({ articleId, basis }) => [articleId, basis]), [[full, "anchor"], [short, "name"]]);
  assert.deepEqual((await daily("2026-03-10")).rumours.map(({ id, confirmation }) => ({ id, confirmation })), [
    { id: rumour, confirmation: { id: full, disclosedOn: "2026-03-11" } },
  ]);

  await setVisibility(full, { visibility: "withdrawn", reason: "撤回虚构全称稿", version: 0 }, "test");
  assert.deepEqual((await daily("2026-03-11")).rows, []);
  assert.equal((await daily("2026-03-11")).count, 0);
  assert.deepEqual((await daily("2026-03-10")).rumours.map(({ confirmation }) => confirmation), [null]);
  await rebuildFundingRounds();
  assert.deepEqual((await daily("2026-03-11")).rows.map(({ id, company, investors }) => ({ id, company, investors })), [
    { id: short, company: "澄鸣科技", investors: ["沐岚股份", "孚川资本"] },
  ]);
  assert.deepEqual((await daily("2026-03-10")).rumours.map(({ confirmation }) => confirmation), [{ id: short, disclosedOn: "2026-03-11" }]);
});

test("the same round and amount under two issuers is a review hint beside two counted rows, never a merge or a deduction", async () => {
  const company = await publish({ at: "2026-03-06T04:00:00Z", title: "苍穹起源完成超100亿美元A轮融资，英澜、OpenSky参投",
    summary: "苍穹起源完成超100亿美元A轮融资，由Coastal和白岳领投，英澜、OpenSky等参投。" });
  const product = await publish({ at: "2026-03-07T03:00:00Z", source: 2, title: "商业航天公司新远航完成超100亿美元A轮融资",
    summary: "商业航天公司新远航完成超100亿美元A轮融资，投资方包括Accel、富岭投资和摩根青川。" });
  // An ordinary coincidence: two companies, the same exact amount and round on the same day.
  const exactA = await publish({ at: "2026-03-07T04:00:00Z", title: "汀岳材料完成3亿元B轮融资", summary: "本轮由青帆创投领投。" });
  const exactB = await publish({ at: "2026-03-07T05:00:00Z", source: 2, title: "苇川光电完成3亿元B轮融资", summary: "本轮由岚澄投资领投。" });
  // No hint: two complete legal names, a vague amount, another round, two days apart.
  const legalA = await publish({ at: "2026-03-07T06:00:00Z", title: "苏州汀澜科技有限公司完成2亿元C轮融资" });
  const legalB = await publish({ at: "2026-03-07T07:00:00Z", source: 2, title: "杭州汀澜科技有限公司完成2亿元C轮融资" });
  const vagueA = await publish({ at: "2026-03-07T08:00:00Z", title: "星岚科技完成数千万元A轮融资" });
  const vagueB = await publish({ at: "2026-03-07T09:00:00Z", title: "月岚科技完成数千万元A轮融资" });
  const nextRound = await publish({ at: "2026-03-07T10:00:00Z", title: "苍穹起源完成超100亿美元B轮融资" });
  const later = await publish({ at: "2026-03-09T04:00:00Z", title: "岳川航天完成超100亿美元A轮融资" });
  // A date held under #69 stays held, and apart from any hint.
  const old = await publish({ at: "2026-03-07T11:00:00Z", title: "砚川科技完成D轮融资", summary: "砚川科技于2019年3月1日宣布完成D轮融资。" });
  await rebuildFundingRounds();

  const ours = new Set([company, product, exactA, exactB, legalA, legalB, vagueA, vagueB, nextRound, later, old]);
  const hints = async () => (await readFundingIdentityCandidates()).filter(({ articleId }) => ours.has(articleId))
    .map(({ articleId, basis, dayGap, amount, other, publishers, otherPublishers, sharedPublishers }) =>
      ({ articleId, basis, dayGap, amount, other, publishers, otherPublishers, sharedPublishers }));
  const expectedHints = [
    { articleId: product, basis: "same_amount", dayGap: 1, amount: { text: "超100亿美元", precision: "approximate" },
      other: { articleId: company, company: "苍穹起源", on: "2026-03-06", amount: { text: "超100亿美元", precision: "approximate" } },
      publishers: ["虚构商业报"], otherPublishers: ["虚构创投报"], sharedPublishers: [] },
    { articleId: exactB, basis: "same_amount", dayGap: 0, amount: { text: "3亿元", precision: "exact" },
      other: { articleId: exactA, company: "汀岳材料", on: "2026-03-07", amount: { text: "3亿元", precision: "exact" } },
      publishers: ["虚构商业报"], otherPublishers: ["虚构创投报"], sharedPublishers: [] },
  ];
  assert.deepEqual(await hints(), expectedHints);

  // Both rows of each pair are counted with their own amounts and investors; only #69's date hold is apart.
  const first = await daily("2026-03-06");
  assert.deepEqual(first.rows.map(({ id, amount, investors }) => ({ id, amount, investors })),
    [{ id: company, amount: "超100亿美元", investors: ["Coastal", "白岳", "英澜", "OpenSky"] }]);
  const second = await daily("2026-03-07");
  assert.deepEqual(new Set(second.rows.map(({ id }) => id)), new Set([product, exactA, exactB, legalA, legalB, vagueA, vagueB, nextRound]));
  assert.equal(second.count, 8);
  assert.deepEqual(second.rows.find(({ id }) => id === product)!.investors, ["Accel", "富岭投资", "摩根青川"]);
  assert.deepEqual(second.rows.find(({ id }) => id === product)!.dates.conflicts, []);
  assert.deepEqual(second.pending.map(({ id, dates: { conflicts } }) => [id, conflicts.map(({ reason }) => reason)]), [[old, ["stated_earlier"]]]);

  // A repeated rebuild stores the same identities.
  const identities = async () => (await sql<{ id: string; identity: unknown }[]>`
    SELECT primary_article_id AS id, identity FROM funding_rounds WHERE primary_article_id = ANY(${[...ours]}) ORDER BY primary_article_id`);
  const stored = await identities();
  await rebuildFundingRounds();
  assert.deepEqual(await identities(), stored);

  // Withdrawing the cited report drops the hint at once, without hiding the counted row; the rebuild keeps it gone.
  await setVisibility(company, { visibility: "withdrawn", reason: "撤回虚构公告", version: 0 }, "test");
  assert.deepEqual(await hints(), expectedHints.slice(1));
  assert.ok((await daily("2026-03-07")).rows.some(({ id }) => id === product));
  await rebuildFundingRounds();
  assert.deepEqual(await hints(), expectedHints.slice(1));
  assert.equal((await daily("2026-03-07")).count, 8);
});

test("identities, aliases and hints do not depend on input order", () => {
  const reports = [
    report("a", "2026-03-12T01:00:00Z", "澄音科技完成数千万元天使+轮融资", "深圳澄音科技（Lumi AI）完成数千万元天使+轮融资。"),
    report("b", "2026-03-12T02:00:00Z", "深圳澄音科技完成数千万元天使+轮融资", "本轮由长岳投资参与。"),
    report("c", "2026-03-12T03:00:00Z", "苍穹起源完成超100亿美元A轮融资"),
    report("d", "2026-03-12T04:00:00Z", "新远航完成超100亿美元A轮融资"),
    report("e", "2026-03-12T05:00:00Z", "澄岸科技完成天使+轮融资"),
    report("f", "2026-03-12T06:00:00Z", "深圳澄岸科技完成天使+轮融资"),
  ];
  const forward = mergeFundingReports(reports);
  assert.deepEqual(mergeFundingReports([...reports].reverse()), forward);
  assert.deepEqual(forward.rounds.map(({ company, members, identity: { candidates } }) =>
    [company, members.map(({ article_id }) => article_id), candidates.map(({ basis, other }) => [basis, other.articleId])]), [
    ["澄音科技", ["a", "b"], []], ["苍穹起源", ["c"], []], ["新远航", ["d"], [["same_amount", "c"]]],
    ["澄岸科技", ["e"], []], ["深圳澄岸科技", ["f"], [["name_overlap", "e"]]],
  ]);
});

test("a summary that names a parent, subsidiary or related company gives no alias; one that only mentions others still does", async () => {
  for (const [index, reverse] of [false, true].entries()) {
    const day = `2026-03-${20 + 6 * index}`;
    const at = (hour: string) => `${day}T${hour}:00:00Z`;
    const stem = reverse ? "星溯" : "星澜";
    const fixtures: Fixture[] = [
      // The summary says the group is a different company: two issuers, a hint, no shared investors.
      { at: at("01"), title: `${stem}科技完成3亿元A轮融资`, summary: `${stem}科技集团完成3亿元A轮融资。双方系母子公司。本轮由青帆创投领投。` },
      { at: at("02"), source: 2, title: `${stem}科技集团完成3亿元A轮融资`, summary: "本轮由紫岚资本领投。" },
      // A related but independent company, said in either direction.
      { at: at("03"), title: `${stem}智能完成2亿元B轮融资`, summary: `${stem}智能控股完成2亿元B轮融资。${stem}智能为${stem}智能控股旗下独立运营的关联公司。` },
      { at: at("04"), source: 2, title: `${stem}智能控股完成2亿元B轮融资` },
      // A relation of someone else (an investor's subsidiary) does not block the report's own alias.
      { at: at("05"), title: `${stem}光电完成1亿元C轮融资`, summary: `深圳${stem}光电完成1亿元C轮融资，由岳谷资本的子公司领投。` },
      { at: at("06"), source: 2, title: `深圳${stem}光电完成1亿元C轮融资` },
    ];
    const ids: string[] = [];
    for (const i of reverse ? [5, 4, 3, 2, 1, 0] : [0, 1, 2, 3, 4, 5]) ids[i] = await publish(fixtures[i]!);
    const input: FundingReport[] = fixtures.map((f, i) => report(ids[i]!, f.at, f.title, f.summary ?? null));
    assert.deepEqual(mergeFundingReports([...input].reverse()), mergeFundingReports(input));
    await rebuildFundingRounds();
    const window = await daily(day);
    const members = await sql<{ primary: string; article: string }[]>`
      SELECT r.primary_article_id AS primary, m.article_id AS article FROM funding_rounds r
      JOIN funding_round_articles m ON m.round_id = r.id WHERE r.primary_article_id = ANY(${ids})`;
    assert.deepEqual(new Map(window.rows.map(({ id, company, amount, investors }) => [id, {
      company, amount, investors, members: members.filter((row) => row.primary === id).map((row) => row.article).sort() }])), new Map([
      // Its summary's financing is the group's, so the investor named there is attributed to neither row's twin.
      [ids[0], { company: `${stem}科技`, amount: "3亿元", investors: [], members: [ids[0]] }],
      [ids[1], { company: `${stem}科技集团`, amount: "3亿元", investors: ["紫岚资本"], members: [ids[1]] }],
      [ids[2], { company: `${stem}智能`, amount: "2亿元", investors: [], members: [ids[2]] }],
      [ids[3], { company: `${stem}智能控股`, amount: "2亿元", investors: [], members: [ids[3]] }],
      [ids[4], { company: `${stem}光电`, amount: "1亿元", investors: [], members: [ids[4], ids[5]].sort() }],
    ]));
    assert.equal(window.count, 5);
    const hints = (await readFundingIdentityCandidates()).filter(({ articleId }) => ids.includes(articleId));
    assert.deepEqual(hints.map(({ articleId, basis, other }) => [articleId, basis, other.articleId]), [
      [ids[1], "name_overlap", ids[0]], [ids[3], "name_overlap", ids[2]],
    ]);
  }
});

test("a hint is served only while both whole rows, every member included, are as they were at the rebuild", async () => {
  const day = "2026-03-23";
  const first = await publish({ at: `${day}T01:00:00Z`, title: "星沅科技完成A轮融资" });
  const amountSource = await publish({ at: `${day}T02:00:00Z`, source: 2, title: "星沅科技完成3亿元A轮融资" });
  const hinted = await publish({ at: `${day}T03:00:00Z`, source: 1, title: "天翼科技完成3亿元A轮融资" });
  // A sound pair on the same day, which nothing below touches.
  const soundA = await publish({ at: `${day}T04:00:00Z`, title: "汀屿材料完成5亿元B轮融资" });
  const soundB = await publish({ at: `${day}T05:00:00Z`, source: 2, title: "苇岚光电完成5亿元B轮融资" });
  await rebuildFundingRounds();
  const ours = [first, amountSource, hinted, soundA, soundB];
  const hints = async () => (await readFundingIdentityCandidates()).filter(({ articleId }) => ours.includes(articleId))
    .map(({ articleId, other, publishers, otherPublishers }) => ({ articleId, other: other.articleId, amount: other.amount?.text ?? null, publishers, otherPublishers }));
  const sound = { articleId: soundB, other: soundA, amount: "5亿元", publishers: ["虚构商业报"], otherPublishers: ["虚构创投报"] };
  // The other row's amount and one of its publishers come from its second member.
  assert.deepEqual(await hints(), [
    { articleId: hinted, other: first, amount: "3亿元", publishers: ["虚构创投报"], otherPublishers: ["虚构创投报", "虚构商业报"] }, sound,
  ]);

  // Revising that member, then withdrawing it, drops the hint before any rebuild.
  await overrideFields(amountSource, { fields: { title: "星沅科技完成4亿元A轮融资" }, reason: "更正金额", version: 0 }, "test");
  assert.deepEqual(await hints(), [sound]);
  await rebuildFundingRounds();
  assert.deepEqual(await hints(), [sound]);
  await overrideFields(amountSource, { fields: { title: "星沅科技完成3亿元A轮融资" }, reason: "改回金额", version: 1 }, "test");
  await rebuildFundingRounds();
  assert.equal((await hints()).length, 2);
  await setVisibility(amountSource, { visibility: "withdrawn", reason: "撤回独立来源", version: 2 }, "test");
  assert.deepEqual(await hints(), [sound]);
  await rebuildFundingRounds();
  assert.deepEqual(await hints(), [sound]);
  assert.ok((await daily(day)).rows.some(({ id }) => id === hinted));

  // The hinted row's own member changing withdraws its hint too; the rebuild brings back the still-sound pair.
  await overrideFields(soundB, { fields: { title: "苇岚光电宣布完成5亿元B轮融资" }, reason: "更正措辞", version: 0 }, "test");
  assert.deepEqual(await hints(), []);
  await rebuildFundingRounds();
  assert.deepEqual(await hints(), [sound]);
});
