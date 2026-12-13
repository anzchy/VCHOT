import "../../../tests/setup.ts";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { addDays } from "@aihot/contracts/time";
import { setVisibility } from "@aihot/backend/admin/content";
import { upsertMaterial } from "@aihot/backend/content/materials";
import { closeDb, sql } from "@aihot/backend/db";
import { stopBoss } from "@aihot/backend/jobs/queue";
import { defineServerModule, installModules } from "@aihot/backend/modules";
import { publishArticle } from "@aihot/backend/publication/publish";
import { buildApp } from "../../../apps/api/src/app.ts";
import { rebuildFundingRounds } from "../backend/rounds.ts";
import type { FilteredFundingWindow, FundingWindow } from "../contract.ts";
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
const published: string[] = [];
/**
 * These parser tests reuse a company's labelled round in windows years apart, so reports left by earlier tests in
 * this file would hold their rows as reprints (dates.test.ts). Withdraw them so the test reads only its own reports;
 * holds among its own reports are asserted where they arise.
 */
async function ownReportsOnly() {
  for (const id of published.splice(0)) {
    const [override] = await sql<{ version: number; visibility: string | null }[]>`SELECT version, visibility FROM editorial_overrides WHERE article_id = ${id}`;
    if (override?.visibility === "withdrawn") continue;
    await setVisibility(id, { visibility: "withdrawn", reason: "隔离测试", version: override?.version ?? 0 }, "test");
  }
}
async function publish(title: string, at: string, source = 0, summary = "虚构摘要", publicationTime?: string, tags: string[] = []) {
  const { articleId } = await upsertMaterial({
    sourceId: `funding-rumours-${source}`, url: `https://example.com/funding-rumours/${nextId++}`,
    title, bodyText: "正文", bodyHtml: "<p>正文</p>", bodyStatus: "ok", via: "fetch",
    publishedAt: new Date(at), discoveredAt: new Date(at), publicationTime,
  });
  await sql`INSERT INTO analyses (article_id, input_revision, origin, relevance, category, title_zh, summary_zh, reason_zh, score, selected, tags)
            VALUES (${articleId}, 1, 'rule', 'pass', 'funding', ${title}, ${summary}, '理由', 60, false, ${tags})`;
  await publishArticle(articleId);
  published.push(articleId);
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

test("only the earliest later confirmation within 60 Beijing days can annotate a rumour", async () => {
  const at = "2024-12-31T16:00:00Z"; // January 1 in Beijing.
  const earlier = await publish("霜湾智造完成新一轮融资", "2024-12-30T16:00:00Z");
  const awaiting = await publish("霜湾智造洽谈新一轮融资", at);
  const edge = await publish("雾溪智造洽谈A轮融资", at);
  await publish("雾溪智造正在洽谈A轮融资", "2025-01-01T02:00:00Z", 2);
  const expired = await publish("晴浦智造洽谈A轮融资", at);
  const conflict = await publish("雪原智造洽谈A轮融资", at);
  const missedAlias = await publish("远山生物洽谈A轮融资", at);
  const alias = await publish("月湾智造洽谈A轮融资", at, 0, "其全称为苏州月湾智造有限公司。");
  const unspecified = await publish("澄谷智造洽谈B轮融资", at);
  const edgeConfirmation = await publish("雾溪智造完成A轮融资", "2025-03-01T16:00:00Z");
  const repeatConfirmation = await publish("雾溪智造获A轮融资", "2025-03-02T02:00:00Z", 1);
  await publish("晴浦智造完成A轮融资", "2025-03-02T16:00:00Z");
  await publish("雪原智造完成B轮融资", "2025-01-09T16:00:00Z");
  await publish("雪原智造完成A轮融资", "2025-01-10T16:00:00Z");
  await publish("远山科技完成A轮融资", "2025-01-09T16:00:00Z");
  const aliasConfirmation = await publish("苏州月湾智造完成A轮融资", "2025-01-09T16:00:00Z");
  const unspecifiedConfirmation = await publish("澄谷智造完成新一轮融资", "2025-01-09T16:00:00Z");
  const laterConfirmation = await publish("霜湾智造完成C轮融资", "2025-02-08T16:00:00Z");

  const sameDay = await publish("暮潮智造洽谈B轮融资", "2025-01-01T04:00:00Z");
  const sameDayConfirmation = await publish("暮潮智造完成B轮融资", "2025-01-01T05:00:00Z");

  await rebuildFundingRounds();
  const path = "daily?key=2025-01-01";
  const initial = await get(path);
  assert.equal(initial.statusCode, 200);
  const initialEtag = String(initial.headers.etag);
  assert.equal((await get(path, initialEtag)).statusCode, 304);
  const answer = initial.json<FundingWindow>();
  assert.deepEqual(Object.fromEntries(answer.rumours.map(({ id, confirmation }) => [id, confirmation])), {
    [edge]: { id: edgeConfirmation, disclosedOn: "2025-03-02" },
    [expired]: null,
    [conflict]: null,
    [awaiting]: { id: laterConfirmation, disclosedOn: "2025-02-09" },
    [missedAlias]: null,
    [alias]: { id: aliasConfirmation, disclosedOn: "2025-01-10" },
    [unspecified]: { id: unspecifiedConfirmation, disclosedOn: "2025-01-10" },
    [sameDay]: { id: sameDayConfirmation, disclosedOn: "2025-01-01" },
  });
  assert.equal(answer.count, 1);
  assert.deepEqual((await window("daily?key=2024-12-31")).rows.map(({ id }) => id), [earlier]);
  const confirmed = (await window("daily?key=2025-03-02")).rows.find(({ id }) => id === edgeConfirmation);
  assert.deepEqual(confirmed?.publishers, ["虚构创投报"], "rumour publishers do not contribute to confirmed rounds");

  // Withdrawing a secondary confirmed member invalidates the row even though the linked article remains public.
  await setVisibility(repeatConfirmation, { visibility: "withdrawn", reason: "撤回", version: 0 }, "test");
  const refreshed = await get(path, initialEtag);
  assert.equal(refreshed.statusCode, 200);
  assert.notEqual(refreshed.headers.etag, initialEtag);
  assert.deepEqual(refreshed.json<FundingWindow>().rumours.find(({ id }) => id === edge), {
    ...answer.rumours.find(({ id }) => id === edge),
    confirmation: null,
  });
  assert.ok(!(await window("daily?key=2025-03-02")).rows.some(({ id }) => id === edgeConfirmation));
});

test("withdrawing one rumour report hides its entire derived row until rebuild", async () => {
  const day = "2025-05-20";
  const first = await publish("砾溪光学洽谈新一轮融资", day + "T01:00:00Z");
  const member = await publish("砾溪光学正在洽谈新一轮融资", day + "T02:00:00Z", 1);
  await rebuildFundingRounds();
  const path = `daily?key=${day}`;
  const initial = await get(path);
  assert.equal(initial.statusCode, 200);
  assert.deepEqual(initial.json<FundingWindow>().rumours.map(({ id }) => id), [first]);

  await setVisibility(member, { visibility: "withdrawn", reason: "撤回", version: 0 }, "test");
  const stale = await get(path, String(initial.headers.etag));
  assert.equal(stale.statusCode, 200);
  assert.deepEqual(stale.json<FundingWindow>().rumours, []);
  assert.ok(!stale.json<FundingWindow>().availableKeys.includes(day));
  await rebuildFundingRounds();
  assert.deepEqual((await window(path)).rumours.map(({ id }) => id), [first]);
});

test("only wording attached to the transaction puts a title among rumours", async () => {
  const day = "2025-07-18";
  const at = day + "T01:00:00Z";
  const withName = await publish("华拟智能完成数千万元天使轮融资，专注研发高拟真度的人形机器人头产品", at, 0, "近日，华拟智能宣布完成数千万元天使轮融资。");
  const settled = await publish("流湾智造据悉已完成C轮融资", at);
  const laterListing = await publish("溪海智造拟启动IPO但已完成A轮融资", at);
  const hedgeAmount = await publish("棱浦数据首轮融资有望超40亿元", at, 0, "棱浦数据正在洽谈下一轮融资。");
  const inline = await publish("OpenAI据悉以1.25万亿美元估值融资150亿美元", at);
  const listingContext = await publish("月之暗面Kimi将以投前500亿美元估值洽谈IPO前最后一轮融资", at);
  await rebuildFundingRounds();

  const answer = await window(`daily?key=${day}`);
  assert.deepEqual(new Set(answer.rows.map(({ id }) => id)), new Set([withName, settled, laterListing, hedgeAmount]));
  assert.equal(answer.rows.find(({ id }) => id === withName)?.company, "华拟智能");
  assert.deepEqual(new Set(answer.rumours.map(({ id }) => id)), new Set([inline, listingContext]));
});

test("拟 keeps its deal meaning across time, methods and IPO context", async () => {
  const day = "2025-07-19";
  const at = day + "T01:00:00Z";
  const titles = [
    "星河智造拟于年内完成B轮融资",
    "岚河智造拟再融资10亿元",
    "星辰科技拟议A轮融资",
    "星汀智造拟赴港IPO前完成最后一轮融资",
    "溪谷智造拟通过增资引入战投",
    "山湾科技拟定增募资10亿",
    "月之暗面Kimi正洽谈赴港IPO前最后一轮融资",
    "雾海智造计划赴美上市前融资5亿美元",
  ];
  for (const title of titles) await publish(title, at);
  const completed = await publish("澄海智造完成IPO前最后一轮融资", at);
  const name = await publish("华拟真科技完成B轮融资", at, 0, "华拟真科技成立于2019年。");
  await rebuildFundingRounds();

  const answer = await window(`daily?key=${day}`);
  assert.deepEqual(new Set(answer.rumours.map(({ title }) => title)), new Set(titles));
  assert.deepEqual(new Map(answer.rows.map(({ id, company }) => [id, company])),
    new Map([[completed, "澄海智造"], [name, "华拟真科技"]]));
});

test("拟 defaults to a hedge and keeps the proposing company across audit wordings", async () => {
  const company = "星河智造";
  const suffixes = [
    "拟于年内完成B轮融资", "拟再融资10亿元", "拟赴港IPO前完成最后一轮融资", "拟通过增资引入战投", "拟定增募资10亿",
    "拟在年内完成B轮融资", "拟今年完成新一轮融资", "拟年内完成B轮融资", "拟明年完成C轮融资", "拟上半年完成B轮融资",
    "拟近期完成B轮融资", "拟尽快完成新一轮融资", "拟在年底前完成新一轮融资", "拟年底前完成新一轮融资",
    "拟开展新一轮融资", "拟展开新一轮融资", "拟进一步融资", "拟分拆子公司融资", "拟冲刺IPO前完成最后一轮融资",
    "拟在港上市前完成融资", "拟由红杉领投新一轮融资", "拟以10亿元增资岩谷科技", "拟引进战略投资者",
    "拟今年内启动新一轮融资", "拟寻求新一轮融资", "拟引入战投", "拟B+轮融资", "拟Pre-A轮融资",
    "拟以现金认购股份", "拟出资5亿元入股岩谷科技", "拟定向增发募资", "拟非公开发行股票募资", "拟追加投资", "拟受让股权",
    "拟2027年完成B轮融资", "拟3月完成B轮融资", "拟Q3完成B轮融资",
    "拟三季度完成B轮融资", "拟下周完成B轮融资", "拟与红杉签约完成B轮融资",
    "拟两个月内完成B轮融资", "拟于下月完成B轮融资", "拟于本月底完成B轮融资",
    "拟今年内完成数亿元B轮融资", "拟今日完成B轮融资", "拟今秋完成B轮融资",
    "拟从红杉获得5亿元融资", "拟以20亿估值完成B轮融资", "拟以现金认购岩谷科技新增股份",
    "拟估值20亿完成B轮融资", "拟借新一轮融资扩产", "拟全面完成B轮融资",
    "拟再次完成融资", "拟再融资", "拟分两期完成B轮融资",
    "拟分批完成B轮融资", "拟募集B轮融资", "拟发起B轮融资",
    "拟受让岩谷科技股权", "拟同步完成B轮融资", "拟同红杉完成B轮融资",
    "拟向现有股东完成新一轮融资", "拟向红杉融资5亿元", "拟启动新一轮融资",
    "拟在近期完成新一轮融资", "拟季度内完成B轮融资", "拟定向增发募资10亿元",
    "拟定增募资10亿元", "拟将完成新一轮融资", "拟年中完成B轮融资",
    "拟引入红杉完成B轮融资", "拟按20亿估值完成B轮融资", "拟按投前估值完成B轮融资",
    "拟接受红杉领投完成B轮融资", "拟携手红杉完成B轮融资", "拟数月内完成B轮融资",
    "拟日内完成B轮融资", "拟春节前完成B轮融资", "拟最快年内完成B轮融资",
    "拟最早下月完成融资", "拟最终完成B轮融资", "拟月底完成B轮融资",
    "拟本周完成B轮融资", "拟正式完成B轮融资", "拟牵手红杉完成B轮融资",
    "拟率先完成B轮融资", "拟筹集新一轮融资", "拟继续完成B轮融资",
    "拟联合红杉完成B轮融资", "拟获得B轮融资", "拟获批完成B轮融资",
    "拟获数亿元融资", "拟获红杉5亿元投资", "拟议A轮融资",
    "拟近日完成B轮融资", "拟追加投资岩谷科技", "拟通过增资引入战略投资者",
    "拟非公开发行股票募资10亿元", "拟顺利完成B轮融资", "拟首次完成外部融资",
  ];
  const cases = [
    ...suffixes.map((suffix) => [company + suffix, company] as const),
    ["星辰科技拟议A轮融资", "星辰科技"],
    ["星河科技拟由红杉领投B轮融资", "星河科技"],
    ["星河科技拟在年底前完成B轮融资", "星河科技"],
    ["快讯：据悉星河智造拟年内完成B轮融资", company],
    ["「星河智造」拟年内完成B轮融资", company],
    ["星河智造股份拟以2亿元增资岩谷科技", "星河智造股份"],
    ["星河智造B轮融资拟于年内完成", company],
    ["星河智造新一轮融资拟年内完成", company],
    ["星河智造或拟完成新一轮融资", company],
    ["星河智造据悉拟完成新一轮融资", company],
    ["星河智造计划拟完成B轮融资", company],
    ["星河智造正拟完成B轮融资", company],
    ["星河智模拟完成A轮融资", "星河智模"],
    ["「星河智模」拟完成A轮融资", "星河智模"],
    ["拟合数据拟完成B轮融资", "拟合数据"],
    ["拟境科技拟年内完成B轮融资", "拟境科技"],
  ] as const;
  const expected = [];
  // Space confirmations far enough apart to remain separate rounds, with rumours inside their own 60-day window.
  for (let offset = 0; offset < cases.length; offset += 35) {
    const batch = cases.slice(offset, offset + 35);
    const firstDay = addDays("2021-02-01", offset + Math.floor(offset / 35));
    const confirmationDay = addDays(firstDay, 35);
    const confirmationIds = new Map<string, string>();
    for (const name of new Set(batch.map(([, company]) => company))) {
      confirmationIds.set(name, await publish(`${name}完成新一轮融资`, confirmationDay + "T02:00:00Z", 0, `${name}成立于2019年。`));
    }
    for (const [index, [title, name]] of batch.entries()) {
      const day = addDays(firstDay, index);
      const id = await publish(title, day + "T01:00:00Z");
      expected.push({ day, rows: [], rumours: [{ id, title, confirmation: { id: confirmationIds.get(name), disclosedOn: confirmationDay } }] });
    }
  }
  await rebuildFundingRounds();

  const actual = [];
  for (const { day } of expected) {
    const answer = await window(`daily?key=${day}`);
    actual.push({ day, rows: answer.rows.map(({ company }) => company),
      rumours: answer.rumours.map(({ id, title, confirmation }) => ({ id, title, confirmation })) });
  }
  assert.deepEqual(actual, expected);
});

test("拟 in company names survives time modifiers and unfamiliar name endings", async () => {
  await ownReportsOnly();
  // Separate disclosure windows so the 华拟智能 A-round reports each become their own primary report.
  const cases = [
    ["2023-01-10", "华拟智能近日完成A轮融资", "华拟智能", "2022-01-01"],
    ["2023-02-20", "华拟智能已于近日完成A轮融资", "华拟智能", "2022-01-01"],
    ["2023-04-01", "华拟智能于近日获数千万元融资", "华拟智能"],
    ["2023-05-12", "华拟智能今日宣布完成A轮融资", "华拟智能", "2022-01-01"],
    ["2023-06-22", "华拟医疗完成A轮融资", "华拟医疗"],
    ["2023-08-02", "华拟智能科技完成A轮融资", "华拟智能科技"],
    ["2023-09-12", "拟合数据完成A轮融资", "拟合数据"],
    ["2023-10-23", "拟境科技获得B轮融资", "拟境科技", "2022-03-24"],
    ["2023-11-15", "华拟获数千万元融资", "华拟"],
    ["2023-11-16", "华拟完成A轮融资", "华拟"],
    ["2023-12-27", "华拟于近日完成A轮融资", "华拟"],
    ["2024-01-02", "华拟真于近日完成A轮融资", "华拟真"],
    ["2024-01-03", "虚拟投资顾问平台「投研云」完成A轮融资", "投研云"],
    ["2024-01-04", "虚拟现实公司星河科技完成A轮融资", "星河科技"],
    ["2023-10-28", "模拟芯片公司星河科技完成A轮融资", "星河科技"],
    ["2024-01-06", "拟上市公司星河智造完成Pre-IPO轮融资", "星河智造"],
    ["2024-01-07", "模拟议价平台「砾湾报价」完成A轮融资", "砾湾报价"],
    ["2022-01-01", "「华拟智能」完成A轮融资", "华拟智能"],
    ["2022-02-04", "“华拟智能”完成A轮融资", "华拟智能"],
    ["2022-02-11", "华拟AI完成A轮融资", "华拟AI"],
    ["2022-03-24", "拟境科技拿下B轮融资", "拟境科技"],
    ["2022-04-29", "拟境科技完成B轮融资 拟年内赴港上市", "拟境科技"],
    ["2022-06-04", "拟境科技获得B轮融资，拟赴港上市", "拟境科技"],
    ["2022-07-10", "拟态智能完成A轮融资", "拟态智能"],
    ["2022-08-15", "拟态科技获数亿元B轮融资", "拟态科技"],
    ["2022-09-20", "比拟科技完成A轮融资", "比拟科技"],
    ["2022-10-26", "摹拟智能完成A轮融资", "摹拟智能"],
    ["2022-12-01", "华拟智能科技完成B轮融资", "华拟智能科技"],
  ] as const satisfies ReadonlyArray<readonly [string, string, string, string?]>;
  // The same company's same round over a year after its first report is held as a reprint (dates.test.ts): its name
  // is still read in full, and it is asserted apart from the counted rows.
  const ids = new Map<string, string>();
  for (const [day, title, company] of cases) {
    const summary = company.startsWith("拟") ? "虚构摘要" : `${company}（总部位于苏州）是一家科技企业。`;
    ids.set(day, await publish(title, day + "T01:00:00Z", 0, summary));
  }
  const expected = cases.map(([day, title, company, reprintOf]: readonly [string, string, string, string?]) => {
    const id = ids.get(day)!;
    return reprintOf
      ? { day, rows: [], held: [{ id, title, company, conflicts: [{ reason: "same_round_earlier", articleId: id, earlierArticleId: ids.get(reprintOf)!, earlierOn: reprintOf }] }], rumours: [] }
      : { day, rows: [{ id, title, company }], held: [], rumours: [] };
  });
  await rebuildFundingRounds();

  const actual = [];
  for (const [day] of cases) {
    const answer = await window(`daily?key=${day}`);
    actual.push({
      day, rows: answer.rows.map(({ id, title, company }) => ({ id, title, company })),
      held: answer.pending.map(({ id, title, company, dates }) => ({ id, title, company, conflicts: dates.conflicts })),
      rumours: answer.rumours.map(({ title }) => title),
    });
  }
  assert.deepEqual(actual, expected);
});

test("leading 拟 cannot turn an announcement or a long subject into a confirmed deal", async () => {
  const titles = [
    "岩谷股份公告，拟增资星河科技获得51%股权",
    "独家｜拟增资星河科技获得控股权",
    "快讯：拟增资星河科技获得控股权",
    "岩谷股份，拟投资星河科技获得20%股权",
    "岩谷股份公告，拟发行股份获得10亿元融资",
    "拟通过发行股份获得10亿元融资",
    "拟于下月完成新一轮融资的星河科技",
    "拟年内完成B轮融资：星河智造",
    "拟月底完成B轮融资：星河智造",
    "拟下周完成B轮融资：星河智造",
    "拟领投星河科技完成B轮融资",
    "拟出资设立合资公司 获得51%股权",
    "拟云岬远岭科技完成A轮融资",
  ];
  const day = "2024-06-03";
  for (const title of titles) await publish(title, day + "T01:00:00Z");
  await rebuildFundingRounds();

  const answer = await window(`daily?key=${day}`);
  assert.deepEqual(answer.rows, []);
  assert.deepEqual(new Set(answer.rumours.map(({ title }) => title)), new Set(titles));
});

test("a clause-opening 拟 needs positive company-name evidence", async () => {
  await ownReportsOnly();
  const day = "2024-06-10";
  const at = day + "T01:00:00Z";
  const planned = [
    ["星河科技公告，拟近期完成B轮融资", "星河科技公告，拟近期完成B轮融资，募集资金用于研发。"],
    ["据悉，拟尽快完成新一轮融资", ""],
    ["独家｜拟本月底完成B轮融资", ""],
    ["星河科技公告，拟本月内完成B轮融资", ""],
    ["星河科技公告，拟六月完成B轮融资", ""],
    ["星河科技公告，拟三月完成B轮融资", ""],
    ["快讯：拟两周内完成新一轮融资", ""],
    ["快讯：拟本周完成B轮融资", "拟本周（具体日期待定）完成B轮融资。"],
    ["星河科技公告，拟争取完成B轮融资", ""],
    ["岩谷股份公告，拟募资完成10亿元定增", ""],
    ["拟定增完成B轮融资", ""],
  ] as const;
  for (const [title, summary] of planned) await publish(title, at, 0, summary || "报告描述拟议融资。");
  const repeated = await publish("拟募资拟完成A轮融资", at);
  await publish("拟募资完成A轮融资", "2024-06-11T01:00:00Z", 0, "拟募资成立于2019年。");

  const named = [
    ["拟合数据完成A轮融资", "拟合数据", "虚构摘要"],
    ["拟境科技获得B轮融资", "拟境科技", "虚构摘要"],
    ["拟云动力完成A轮融资", "拟云动力", "虚构摘要"],
    ["「拟白鹭」完成A轮融资", "拟白鹭", "虚构摘要"],
    ["拟蓝星完成A轮融资", "拟蓝星", "拟蓝星成立于2019年。"],
    ["拟青禾完成A轮融资", "拟青禾", "公告介绍「拟青禾」完成本轮融资。"],
  ] as const;
  const expectedRows = new Map<string, string>();
  for (const [title, company, summary] of named) expectedRows.set(await publish(title, at, 0, summary), company);
  await rebuildFundingRounds();

  const answer = await window(`daily?key=${day}`);
  assert.deepEqual(new Map(answer.rows.map(({ id, company }) => [id, company])), expectedRows);
  assert.deepEqual(new Set(answer.rumours.map(({ title }) => title)), new Set([
    ...planned.map(([title]) => title), "拟募资拟完成A轮融资",
  ]));
  assert.equal(answer.rumours.find(({ id }) => id === repeated)?.confirmation, null);
});

test("a middle 拟 needs independent full-name evidence in the summary", async () => {
  const day = "2022-11-04";
  const reports = [
    ["华拟智能完成A轮融资", "报道未提供独立名称证据。"],
    ["华拟科技完成A轮融资", "华拟科技完成A轮融资。"],
    ["华拟医疗完成A轮融资", "中华拟医疗成立于2019年。"],
    ["华拟光学完成A轮融资", "华拟光学科技成立于2019年。"],
    ["星河智造拟下周完成A轮融资", "星河智造拟下周宣布完成A轮融资。"],
    ["星河智造拟引入红杉完成B轮融资", "星河智造拟引入红杉、深创投等投资方，计划于三季度完成本轮融资。"],
    ["岭川科技拟领投云岬完成B轮融资", "岭川科技拟领投云岬（总部位于苏州）是一家企业。"],
    ["华拟工控完成A轮融资", "华拟工控、星河科技等参与融资。"],
  ] as const;
  const ids = [];
  for (const [title, summary] of reports) ids.push(await publish(title, day + "T01:00:00Z", 0, summary));
  await rebuildFundingRounds();

  const answer = await window(`daily?key=${day}`);
  assert.deepEqual(answer.rows, []);
  assert.deepEqual(new Set(answer.rumours.map(({ id }) => id)), new Set(ids));
});

test("inline 据悉 keeps the investee of a completed lead and does not link a pending lead to the investor", async () => {
  const day = "2025-07-20";
  const at = day + "T01:00:00Z";
  const completed = await publish("智元据悉领投星辰科技A轮融资", at);
  const title = "红杉资本据悉拟领投岩谷科技A轮融资";
  const pending = await publish(title, at);
  await publish("红杉资本完成A轮融资", "2025-07-21T01:00:00Z");
  await rebuildFundingRounds();

  const answer = await window(`daily?key=${day}`);
  assert.deepEqual(answer.rows.map(({ id, company }) => ({ id, company })), [{ id: completed, company: "星辰科技" }]);
  assert.deepEqual(answer.rumours.map(({ id, confirmation }) => ({ id, confirmation })), [{ id: pending, confirmation: null }]);
});

test("attributed investment headlines name the investee across quotes, first rounds and amounts", async () => {
  const cases = [
    ["2024-08-14", "「智元」据悉领投星辰科技A轮融资"],
    ["2024-09-24", "智元据悉领投星辰科技首轮融资"],
    ["2024-11-04", "智元据悉投资数亿元参与星辰科技A轮融资"],
  ] as const;
  const expected = [];
  for (const [day, title] of cases) {
    const id = await publish(title, day + "T01:00:00Z");
    expected.push({ day, rows: [{ id, company: "星辰科技" }] });
  }
  const pending = await publish("「红杉资本」据悉拟领投岩谷科技A轮融资", "2024-08-14T02:00:00Z");
  await publish("红杉资本完成A轮融资", "2024-08-15T01:00:00Z");
  await rebuildFundingRounds();

  const actual = [];
  for (const [day] of cases) {
    const answer = await window(`daily?key=${day}`);
    actual.push({ day, rows: answer.rows.map(({ id, company }) => ({ id, company })) });
  }
  assert.deepEqual(actual, expected);
  assert.deepEqual((await window("daily?key=2024-08-14")).rumours.map(({ id, confirmation }) => ({ id, confirmation })),
    [{ id: pending, confirmation: null }]);
});

test("investor probes resolve quoted leads and merge hyphenated stages under the right company", async () => {
  const day = "2024-07-03";
  const b1 = await publish("星河科技完成B-1轮融资", day + "T01:00:00Z");
  await publish("红杉资本领投星河科技B-1轮融资", day + "T02:00:00Z", 2);
  await publish("红杉资本据悉领投星河科技B-1轮融资", day + "T03:00:00Z", 2);
  const b2 = await publish("星河科技完成B-2轮融资", day + "T04:00:00Z");
  const a1 = await publish("腾讯领投星河科技A-1轮融资", day + "T05:00:00Z");
  const plainQuote = await publish("「智元」领投星辰科技A轮融资", day + "T06:00:00Z");
  const quotedInvestee = await publish("红杉据悉领投「岩谷科技」首轮融资", day + "T07:00:00Z");
  const withAmount = await publish("智元据悉投资约5亿元参与星辰科技B轮融资", day + "T08:00:00Z");
  const firstRoundWithAmount = await publish("智元据悉投资数亿元参与星辰科技首轮融资", day + "T09:00:00Z");
  const pending = await publish("智元据悉参与星辰科技A轮融资", day + "T10:00:00Z");
  await publish("智元完成A轮融资", "2024-07-04T01:00:00Z");
  const before = (await rebuildFundingRounds()).skipped["读不出公司"] ?? 0;
  const unnamed = [
    "高瓴据悉投资数亿元参与一家机器人公司B轮融资",
    "高瓴据悉投资数亿元参与未披露名称的机器人公司B轮融资",
    "高瓴据悉投资数亿元参与未公开名称的机器人企业B轮融资",
    "高瓴据悉投资数亿元参与不具名机器人公司B轮融资",
    "智元据悉投资数亿元参与未具名企业B轮融资",
    "智元据悉投资数亿元参与B轮融资",
    "智元据悉投资数亿元参与某机器人公司B轮融资",
  ];
  for (const title of unnamed) await publish(title, day + "T11:00:00Z");
  const { skipped } = await rebuildFundingRounds();

  const answer = await window(`daily?key=${day}`);
  assert.deepEqual(new Map(answer.rows.map(({ id, company, roundKey }) => [id, [company, roundKey]])), new Map([
    [b1, ["星河科技", "B-1"]], [b2, ["星河科技", "B-2"]], [a1, ["星河科技", "A-1"]],
    [plainQuote, ["星辰科技", "A"]], [quotedInvestee, ["岩谷科技", "未标注"]],
    [withAmount, ["星辰科技", "B"]], [firstRoundWithAmount, ["星辰科技", "未标注"]],
  ]));
  assert.deepEqual(answer.rows.find(({ id }) => id === b1)?.publishers, ["虚构创投报", "虚构商业报"]);
  assert.deepEqual(answer.rumours.map(({ id, confirmation }) => ({ id, confirmation })), [{ id: pending, confirmation: null }]);
  assert.equal(skipped["读不出公司"], before + unnamed.length);
});

test("a headline editorial prefix leaves attributed completed funding unchanged", async () => {
  await ownReportsOnly();
  const day = "2024-12-16";
  const plain = await publish("据传华拟智能完成A轮融资", day + "T01:00:00Z", 0, "华拟智能成立于2019年。");
  await publish("独家 据传华拟智能完成A轮融资", day + "T02:00:00Z", 2, "华拟智能成立于2019年。");
  await rebuildFundingRounds();

  const answer = await window(`daily?key=${day}`);
  assert.deepEqual(answer.rumours, []);
  assert.deepEqual(answer.rows.map(({ id, company, publishers }) => ({ id, company, publishers })), [
    { id: plain, company: "华拟智能", publishers: ["虚构创投报", "虚构商业报"] },
  ]);
});

test("quoted descriptions do not replace the company or make an undetermined deal count", async () => {
  const day = "2024-12-18";
  const origin = await publish("“中国版星舰”太空起源完成数千万元两轮融资，分享投资、天使基石联合投资", day + "T01:00:00Z");
  const databricks = await publish("“Snowflake劲敌”Databricks完成30亿美元战略融资：估值跃升至1880亿美元，AI数据平台价值持续重估", day + "T02:00:00Z");
  await publish("143亿美元投资换一员“大将”！Meta与Scale AI之间完成交易", day + "T03:00:00Z");
  await rebuildFundingRounds();

  const answer = await window(`daily?key=${day}`);
  assert.deepEqual(answer.rumours, []);
  assert.deepEqual(new Map(answer.rows.map(({ id, company }) => [id, company])), new Map([
    [origin, "太空起源"], [databricks, "Databricks"],
  ]));
});

test("ordinary quotes do not make a generic investor or tentative phrase a company", async () => {
  const day = "2024-12-19";
  const lead = await publish("“青湾资本”完成对星辰科技的战略投资", day + "T01:00:00Z");
  const named = await publish("“洁映光学”完成A轮融资", day + "T02:00:00Z");
  const before = (await rebuildFundingRounds()).skipped["读不出公司"] ?? 0;
  await publish("“国家队”完成对某机器人企业的战略投资", day + "T03:00:00Z");
  await publish("“青湾资本”完成对某机器人企业的B轮投资", day + "T04:00:00Z");
  await publish("“国家队”完成A轮融资", day + "T05:00:00Z");
  const pending = await publish("“拟引入国资”宣布完成A轮融资", day + "T06:00:00Z");
  const separated = await publish("“华拟智能”近日完成A轮融资", day + "T07:00:00Z", 0, "华拟智能成立于2019年。");
  const { skipped } = await rebuildFundingRounds();

  const answer = await window(`daily?key=${day}`);
  assert.deepEqual(new Map(answer.rows.map(({ id, company }) => [id, company])), new Map([
    [lead, "星辰科技"], [named, "洁映光学"],
  ]));
  assert.deepEqual(new Set(answer.rumours.map(({ id }) => id)), new Set([pending, separated]));
  assert.equal(skipped["读不出公司"], before + 3);
});

test("a quoted investor needs a completed investment and an identified recipient", async () => {
  const day = "2024-12-21";
  const at = day + "T01:00:00Z";
  const accepted = [
    ["“国资”完成对星河光学的战略投资，资金用于研发", "星河光学"],
    ["“青湾资本”完成对云岬科技的B轮融资", "云岬科技"],
    ["“红杉中国”完成对岚海科技的入股", "岚海科技"],
    ["“青湾资本”完成对明汐科技的投资", "明汐科技"],
  ] as const;
  const expectedRows = new Map<string, string>();
  for (const [title, company] of accepted) expectedRows.set(await publish(title, at), company);
  const before = (await rebuildFundingRounds()).skipped["读不出公司"] ?? 0;
  const rejected = [
    "“红杉中国和高瓴资本”完成对星河科技战略投资的尽调",
    "“红杉中国和高瓴资本”完成对星河科技B轮投资的评估",
    "“红杉中国”完成对星河科技战略投资的尽调",
    "“红杉中国和高瓴资本”完成对机器人企业的战略投资",
    "“青湾资本”完成对旗下子公司的战略投资",
    "“青湾资本”完成对目标公司的投资",
    "“青湾资本”完成对标的公司的投资",
    "“青湾资本”完成对未命名科技公司的投资",
    "“青湾资本”完成对某机器人企业的B轮投资",
  ];
  for (const title of rejected) await publish(title, at);
  const { skipped } = await rebuildFundingRounds();

  const answer = await window(`daily?key=${day}`);
  assert.deepEqual(new Map(answer.rows.map(({ id, company }) => [id, company])), expectedRows);
  assert.deepEqual(answer.rumours, []);
  assert.equal(skipped["读不出公司"], before + rejected.length);
});

test("quoted investment clauses exclude non-deals and keep modifiers out of the company key", async () => {
  const day = "2024-12-23";
  const at = day + "T01:00:00Z";
  const control = await publish("云湾光学完成A轮融资", at);
  const before = (await rebuildFundingRounds()).skipped["读不出公司"] ?? 0;
  const rejected = [
    "“腾讯”完成对星河科技的收购投资",
    "“红杉中国”完成对星河科技的并购投资",
    "“腾讯”完成对星河科技的控股权收购与投资",
    "“红杉中国”完成对星河科技的控股投资",
    "“社保基金”完成对旗下基金的投资",
    "“红杉中国”完成对新基金的投资",
    "“青湾资本”完成对新基金的认缴投资",
    "“青湾资本”完成对旗下基金的出资承诺投资",
    "“红杉中国”完成对两家机器人公司的投资",
    "“红杉中国”完成对三家公司的投资",
    "“红杉中国”完成对5家公司的投资",
    "“红杉中国”完成对数家初创公司的投资",
    "“红杉中国”完成对星河科技等三家公司的投资",
    "“红杉中国”完成对该公司的投资",
    "“红杉中国”完成对其的投资",
    "“红杉中国”完成对本轮的投资",
    "“红杉中国”完成对初创公司的投资",
    "“红杉中国”完成对AI公司的投资",
    "“红杉中国”完成对孵化企业的投资",
    "“红杉中国”完成对首批企业的投资",
    "“红杉中国”完成对具身智能公司的投资",
    "“红杉中国”完成对机器人初创企业的投资",
    "“红杉中国”完成对被投企业的追加投资",
  ];
  for (const title of rejected) await publish(title, at);
  const pending = await publish("“青湾资本”完成对星河科技的拟议投资", at);

  const accepted = [
    "“红杉中国”完成对星河科技的天使投资",
    "“红杉中国”完成对星河科技的种子轮投资",
    "“红杉中国”完成对星河科技的财务投资",
    "“红杉中国”完成对星河科技的追加投资",
    "“红杉中国”完成对星河科技的二次投资",
    "“红杉中国”完成对星河科技的战略投资",
    "“红杉中国”完成对星河科技的Pre-IPO投资",
    "“红杉中国”完成对星河科技的股权融资",
    "“红杉中国”完成对星河科技B轮的投资",
    "“红杉中国”完成对星河科技的Pre-A轮投资",
    "“红杉中国”完成对拟上市公司星河科技的投资",
    "“国资”完成对星河科技的投资",
  ];
  const expected = [];
  for (const [i, title] of accepted.entries()) {
    const date = addDays("2020-01-01", i * 35);
    expected.push({ date, id: await publish(title, date + "T01:00:00Z"), company: "星河科技" });
  }

  const { skipped } = await rebuildFundingRounds();
  const answer = await window(`daily?key=${day}`);
  assert.deepEqual(answer.rows.map(({ id }) => id), [control]);
  assert.deepEqual(answer.rumours.map(({ id }) => id), [pending]);
  assert.equal(skipped["读不出公司"], before + rejected.length);
  for (const { date, id, company } of expected) {
    const funding = await window(`daily?key=${date}`);
    assert.deepEqual(funding.rows.map(({ id, company }) => ({ id, company })), [{ id, company }]);
  }
});

test("directed investment preserves bounded trade names and rejects anonymous targets", async () => {
  const day = "2024-12-27";
  const at = day + "T01:00:00Z";
  // Public headlines and audit rewrites are kept separate from the constructed boundary controls.
  const publicHeadline = await publish("的卢深视完成A+轮融资，如何护航港珠澳大桥安防建设？", at);
  const rewrites = [
    ["“阿里巴巴”完成对居然之家的战略投资", "居然之家"],
    ["“创东方”完成对的卢深视的A轮投资", "的卢深视"],
    ["“深创投”完成对其域创新的A轮投资", "其域创新"],
    ["“复星锐正”完成对广东金晟新能源股份有限公司的B轮投资", "广东金晟新能源股份有限公司"],
  ] as const;
  const expected = new Map([[publicHeadline, "的卢深视"]]);
  for (const [title, company] of rewrites) expected.set(await publish(title, at), company);
  // The registered name is real; this investor and financing statement are a constructed pair.
  const legalName = "湖南同创等离子科技有限公司";
  expected.set(await publish(`“某机构”完成对${legalName}的战略投资`, at), legalName);
  await publish("“创东方”完成对「的卢深视」的A轮投资", day + "T02:00:00Z", 2);

  const before = (await rebuildFundingRounds()).skipped["读不出公司"] ?? 0;
  const rejected = [
    "“红杉中国”完成对两家机器人公司的投资",
    "“红杉中国”完成对星河科技等三家公司的投资",
    "“红杉中国”完成对该公司的投资",
    "“红杉中国”完成对其的投资",
    "“红杉中国”完成对本轮的投资",
    "“红杉中国”完成对初创公司的投资",
    "“红杉中国”完成对某某科技有限公司的投资",
  ];
  for (const title of rejected) await publish(title, at);
  const signal = await publish("的卢深视洽谈B轮融资", at);
  const confirmed = await publish("“创东方”完成对的卢深视B轮的投资", "2024-12-28T01:00:00Z");
  const { skipped } = await rebuildFundingRounds();

  const answer = await window(`daily?key=${day}`);
  assert.deepEqual(new Map(answer.rows.map(({ id, company }) => [id, company])), expected);
  assert.deepEqual(answer.rumours.map(({ id, confirmation }) => ({ id, confirmation })), [
    { id: signal, confirmation: { id: confirmed, disclosedOn: "2024-12-28" } },
  ]);
  assert.equal(skipped["读不出公司"], before + rejected.length);
});

test("directed investment reads transaction modifiers outside investor and recipient names", async () => {
  await ownReportsOnly();
  const day = "2024-12-29";
  const at = day + "T01:00:00Z";
  // Audit rewrite of the reported financing, followed by constructed transaction-boundary controls.
  const expected = new Map([
    [await publish("“东莞科创集团”完成对华拟智能的天使轮投资", at), "华拟智能"],
    [await publish("“中金资本”完成对拟上市企业星河科技的B轮投资", at), "星河科技"],
    [await publish("“中国信达控股有限公司”完成对岬湾芯片的战略投资", at), "岬湾芯片"],
    [await publish("“阿里巴巴”完成对北京居然之家投资控股集团有限公司的战略投资", at), "北京居然之家投资控股集团有限公司"],
    [await publish("“华拟投资公司”完成对云岬光学的战略投资", at), "云岬光学"],
    [await publish("“某机构”完成对岸岬控股的投资", at), "岸岬控股"],
  ]);
  const before = (await rebuildFundingRounds()).skipped["读不出公司"] ?? 0;
  const pending = await publish("“中国信达控股有限公司”完成对华拟智能B轮的拟议投资", at);
  const rejected = [
    "“腾讯”完成对华拟智能的收购投资",
    "“青湾资本”完成对岸岬控股的控股投资",
    "“红杉中国”完成对星河科技的并购投资",
    "“青湾资本”完成对新基金的认缴投资",
  ];
  for (const title of rejected) await publish(title, at);
  const { skipped } = await rebuildFundingRounds();

  const answer = await window(`daily?key=${day}`);
  assert.deepEqual(new Map(answer.rows.map(({ id, company }) => [id, company])), expected);
  assert.deepEqual(answer.rumours.map(({ id, confirmation }) => ({ id, confirmation })), [{ id: pending, confirmation: null }]);
  assert.equal(skipped["读不出公司"], before + rejected.length);
});

test("directed-investment suffixes keep acquisition actions out of company names", async () => {
  const day = "2019-06-06";
  const at = day + "T01:00:00Z";
  const expected = new Map([
    [await publish("“某机构”完成对岸岬控股的投资", at), "岸岬控股"],
    [await publish("“中国信达控股有限公司”完成对岬湾芯片的战略投资", at), "岬湾芯片"],
    [await publish("“青湾资本”完成对拟赴港上市的星河科技的B轮投资", at), "星河科技"],
  ]);
  const before = (await rebuildFundingRounds()).skipped["读不出公司"] ?? 0;
  const rejected = [
    "“青湾资本”完成对星河科技控股权收购及战略投资",
    "“青湾资本”完成对星河科技的控股权收购及战略投资",
    "“青湾资本”完成对星河科技控股权的投资",
    "“青湾资本”完成对星河科技收购的投资",
    "“青湾资本”完成对星河科技等数个项目的投资",
    "“青湾资本”完成对机器人等产业的投资",
    "“青湾资本”完成对星河并购基金（有限合伙）的投资",
  ];
  for (const title of rejected) await publish(title, at);
  const { skipped } = await rebuildFundingRounds();

  const answer = await window(`daily?key=${day}`);
  assert.deepEqual(new Map(answer.rows.map(({ id, company }) => [id, company])), expected);
  assert.deepEqual(answer.rumours, []);
  assert.equal(skipped["读不出公司"], before + rejected.length);
});

test("equity and round suffixes share a company key and link only the matching confirmation", async () => {
  // Keep this set outside the preceding test’s 30-day grouping window.
  const day = "2019-07-10";
  const nextDay = "2019-07-11";
  const pending = await publish("星河科技洽谈B轮融资", day + "T01:00:00Z");
  // These are constructed reports of a new equity issue, rather than a stake acquisition.
  const summary = "星河科技发行新增股份，资金用于研发。";
  const main = await publish("“青湾资本”完成对星河科技股权的B轮投资", nextDay + "T01:00:00Z", 0, summary);
  await rebuildFundingRounds();

  const checkLink = async () => {
    const earlier = await window(`daily?key=${day}`);
    assert.deepEqual(earlier.rumours.map(({ id, confirmation }) => ({ id, confirmation })), [
      { id: pending, confirmation: { id: main, disclosedOn: nextDay } },
    ]);
  };
  await checkLink();
  await publish("“青湾资本”完成对星河科技B轮投资", nextDay + "T02:00:00Z", 2, summary);
  await publish("“青湾资本”完成对星河科技B轮的投资", nextDay + "T03:00:00Z", 1, summary);
  const unspecified = await publish("“青湾资本”完成对星河科技股权投资", nextDay + "T04:00:00Z", 0, summary);
  await publish("“青湾资本”完成对星河科技股权的投资", nextDay + "T05:00:00Z", 2, summary);
  await rebuildFundingRounds();

  const answer = await window(`daily?key=${nextDay}`);
  const expectedPublishers = ["虚构创投报", "虚构商业报"];
  assert.deepEqual(new Map(answer.rows.map(({ id, company, roundKey, publishers }) => [id, { company, roundKey, publishers }])), new Map([
    [main, { company: "星河科技", roundKey: "B", publishers: expectedPublishers }],
    [unspecified, { company: "星河科技", roundKey: "未标注", publishers: expectedPublishers }],
  ]));
  await checkLink();
});

test("investment connectors preserve trade-name endings and do not hide acquisition actions", async () => {
  const day = "2018-11-10";
  const nextDay = "2018-11-11";
  // The trade names are from the audit. The B round, investor and dates are constructed.
  const pending = await publish("万和洽谈B轮融资", day + "T01:00:00Z");
  const main = await publish("“南湾资本”完成对万和的B轮投资", nextDay + "T01:00:00Z");
  await publish("“南湾资本”完成对万和B轮的投资", nextDay + "T02:00:00Z", 2);
  await publish("“南湾资本”完成对万和B轮投资", nextDay + "T03:00:00Z", 1);
  const yuanhe = await publish("“太平人寿”完成对圆和的战略投资", nextDay + "T04:00:00Z");
  await publish("“太平人寿”完成对「圆和」的战略投资", nextDay + "T05:00:00Z", 2);
  const yu = await publish("“南湾资本”完成对岬与的战略投资", nextDay + "T06:00:00Z");
  const ji = await publish("“南湾资本”完成对青及的战略投资", nextDay + "T07:00:00Z");
  const legal = await publish("“南湾资本”完成对北京居然之家投资控股集团有限公司的战略投资", nextDay + "T07:10:00Z");
  const combined = await publish("“中国信达控股有限公司”完成对独立对照科技的B轮和战略投资", nextDay + "T07:20:00Z");
  const quotedTradeName = await publish("“南湾资本”完成对「远洋并购和」的战略投资", nextDay + "T07:30:00Z");
  await publish("“南湾资本”完成对「远洋并购和」的B轮及战略投资", nextDay + "T07:40:00Z", 2);
  const before = (await rebuildFundingRounds()).skipped;

  const rejected = [
    "“南湾资本”完成对星河科技控股权收购和战略投资",
    "“南湾资本”完成对星河科技控股权收购以及战略投资",
    "“南湾资本”完成对星河科技控股权收购及战略投资",
    "“南湾资本”完成对星河科技的收购及战略投资",
    "“南湾资本”完成对星河科技控股权收购交割及战略投资",
    "“南湾资本”完成对「星河科技」的控股权收购交割及战略投资",
    "“南湾资本”完成对星河科技股份受让和战略投资",
    "“南湾资本”完成对「星河科技」的股份受让和战略投资",
    "“南湾资本”完成对星河科技并购整合与战略投资",
    "“南湾资本”完成对「星河科技」的并购整合与战略投资",
    "“南湾资本”完成对新基金认缴出资及财务投资",
    "“南湾资本”完成对「新基金」的认缴出资及财务投资",
    "“南湾资本”完成对星河科技股份受让登记和战略投资",
    "“南湾资本”完成对「星河科技」的并购审查以及战略投资",
    "“南湾资本”完成对星河科技控股权收购交割战略及财务投资",
    "“南湾资本”完成对等数个项目的投资",
    "“南湾资本”完成对某机器人公司的战略投资",
  ];
  for (const title of rejected) await publish(title, nextDay + "T08:00:00Z");
  await publish("“南湾资本”完成对星河科技和云泽科技的战略投资", nextDay + "T09:00:00Z");
  const { skipped } = await rebuildFundingRounds();

  const earlier = await window(`daily?key=${day}`);
  const answer = await window(`daily?key=${nextDay}`);
  const twoPublishers = ["虚构创投报", "虚构商业报"];
  assert.deepEqual({
    rows: new Map(answer.rows.map(({ id, company, roundKey, publishers }) => [id, { company, roundKey, publishers }])),
    links: earlier.rumours.map(({ id, confirmation }) => ({ id, confirmation })),
  }, {
    rows: new Map([
      [main, { company: "万和", roundKey: "B", publishers: twoPublishers }],
      [yuanhe, { company: "圆和", roundKey: "战略", publishers: twoPublishers }],
      [yu, { company: "岬与", roundKey: "战略", publishers: ["虚构创投报"] }],
      [ji, { company: "青及", roundKey: "战略", publishers: ["虚构创投报"] }],
      [legal, { company: "北京居然之家投资控股集团有限公司", roundKey: "战略", publishers: ["虚构创投报"] }],
      [combined, { company: "独立对照科技", roundKey: "战略", publishers: ["虚构创投报"] }],
      [quotedTradeName, { company: "远洋并购和", roundKey: "战略", publishers: twoPublishers }],
    ]),
    links: [{ id: pending, confirmation: { id: main, disclosedOn: nextDay } }],
  });
  assert.deepEqual(answer.rumours, []);
  assert.equal(skipped["读不出公司"], (before["读不出公司"] ?? 0) + rejected.length);
  assert.equal(skipped["标题列出多家公司"], (before["标题列出多家公司"] ?? 0) + 1);
});

test("coordinated secondary transfers stay out of the confirmation table in either direction", async () => {
  const day = "2018-11-16";
  const at = day + "T01:00:00Z";
  const addedCapital = "本轮认购公司新增股份，资金用于研发。";
  const expected = new Map([
    [await publish("“南湾资本”完成对星河科技股权的B轮及战略投资", at, 0, addedCapital), "星河科技"],
    [await publish("“南湾资本”完成对「长湾股权转让服务」的B轮及战略投资", at, 0, addedCapital), "长湾股权转让服务"],
    [await publish("“南湾资本”完成对远洋股权转让服务有限公司B轮及战略投资", at, 0, addedCapital), "远洋股权转让服务有限公司"],
    [await publish("“南湾资本”完成对「长湾老股协议转让服务」的B轮及战略投资", at, 0, addedCapital), "长湾老股协议转让服务"],
    [await publish("“南湾资本”完成对远洋股份协议转让服务有限公司B轮及战略投资", at, 0, addedCapital), "远洋股份协议转让服务有限公司"],
  ]);
  const before = (await rebuildFundingRounds()).skipped["读不出公司"] ?? 0;
  const shareDisposals = ["股权", "股份", "老股"].flatMap((asset) =>
    ["", "协议"].flatMap((method) => ["转让", "受让"].map((action) => asset + method + action)));
  const matrix = shareDisposals.flatMap((disposal) => [
    `“南湾资本”完成对星河科技${disposal}及战略投资`,
    `“南湾资本”完成对「星河科技」${disposal}以及战略投资`,
    `“南湾资本”完成对星河科技${disposal}战略及财务投资`,
    `“南湾资本”完成对「星河科技」${disposal}交割和战略投资`,
  ]);
  const rejected = new Set([...matrix,
    "“南湾资本”完成对星河科技股权转让及战略投资",
    "“南湾资本”完成对「星河科技」股权转让及战略投资",
    "“南湾资本”完成对星河科技股权转让交割战略及财务投资",
    "“南湾资本”完成对「星河科技」转让交割和战略投资",
    "“南湾资本”完成对星河科技股权受让及战略投资",
    "“南湾资本”完成对「星河科技」股权受让交割战略及财务投资",
    "“南湾资本”完成对「星河科技」以协议方式转让老股以及战略投资",
    "“南湾资本”完成对星河科技协议转让及战略投资",
  ]);
  for (const title of rejected) await publish(title, day + "T02:00:00Z", 0, "原股东转让存量股权，价款支付给原股东，公司未增资。");
  const { skipped } = await rebuildFundingRounds();

  const answer = await window(`daily?key=${day}`);
  assert.deepEqual(new Map(answer.rows.map(({ id, company }) => [id, company])), expected);
  assert.deepEqual(answer.rumours, []);
  assert.equal(skipped["读不出公司"], before + rejected.size);
});

test("coordinated share residuals require a named recipient and new financing evidence", async () => {
  const day = "2018-10-01";
  const at = day + "T01:00:00Z";
  const addedCapital = "公司发行新增股份，价款计入公司资本。";
  const expected = new Map([
    [await publish("“南湾资本”完成对新澜股份的B轮及战略投资", at, 0, `新澜股份成立于2016年。${addedCapital}`), "新澜股份"],
    [await publish("“南湾资本”完成对澄浦科技增资及战略投资", at, 0, addedCapital), "澄浦科技"],
    [await publish("“南湾资本”完成对「星河科技」发行新增股份及战略投资", at, 0, addedCapital), "星河科技"],
    [await publish("“南湾资本”完成对「长湾股权出让服务」的B轮及战略投资", at, 0, addedCapital), "长湾股权出让服务"],
    [await publish("“南湾资本”完成对远洋股份出售服务有限公司B轮及战略投资", at, 0, addedCapital), "远洋股份出售服务有限公司"],
  ]);
  const before = (await rebuildFundingRounds()).skipped["读不出公司"] ?? 0;

  // Adapted from the audited secondary-sale disclosure, rather than source headlines.
  const secondary = [
    "洛轴有限股权出让及战略投资",
    "「洛轴有限」股份出让以及战略投资",
    "洛轴有限股权出让交割以及战略投资",
    "洛轴有限股份出售及战略投资",
  ];
  for (const title of secondary) {
    await publish(`“产业联合体”完成对${title}`, at, 0, "收购原股东持有的股份，价款付给原股东，公司未发行新股。");
  }
  // New-capital wording alone does not make the whole unresolved object a company name.
  await publish("“南湾资本”完成对洛轴有限待划拨老股及战略投资", at, 0, addedCapital);
  await publish("“南湾资本”完成对「洛轴有限」待划拨老股及战略投资", at, 0, addedCapital);
  // Independent naming alone does not establish that the unclear deal raised new capital.
  await publish("“南湾资本”完成对澜浦股份的B轮及战略投资", at, 0, "澜浦股份成立于2016年。公司未发行新增股份。");

  const negated = [
    "星河科技未发行新增股份及战略投资",
    "星河科技并未增资及战略投资",
    "「星河科技」尚未发行新增股份及战略投资",
    "星河科技未实际发行新增股份及战略投资",
    "星河科技暂未完成现金增资及战略投资",
  ];
  for (const title of negated) await publish(`“南湾资本”完成对${title}`, at);

  const { skipped } = await rebuildFundingRounds();
  const answer = await window(`daily?key=${day}`);
  assert.deepEqual(new Map(answer.rows.map(({ id, company }) => [id, company])), expected);
  assert.deepEqual(answer.rumours, []);
  assert.equal(skipped["读不出公司"], before + secondary.length + 3 + negated.length);
});

test("coordinated share deals retain named companies with completed financing", async () => {
  const day = "2018-03-17";
  const next = "2018-03-18";
  const at = next + "T01:00:00Z";
  const signal = await publish("润宇股份洽谈B轮融资", day + "T01:00:00Z");
  const confirmed = await publish("“深创投”完成对润宇股份股权及B轮投资", at, 0,
    "润宇股份，完成4000万元B轮融资，投资方为深创投和中心聚源。");
  await publish("“工银投资”完成对永祥股份的股权及战略投资", at, 0,
    "永祥股份，已完成增资扩股，收到本次投资人支付的49.16亿元增资款。");
  await publish("“南湾资本”完成对独立对照科技的B轮投资", at);
  await publish("“南湾资本”完成对云湾股份的B轮及战略投资", at, 0,
    "云湾股份，本次发行新增股份，资金计入公司资本。");
  await publish("“南湾资本”完成对北川股份的B轮及战略投资", at, 0,
    "北川股份，原股东未参与本次现金增资，但公司已增资扩股。");
  await publish("“南湾资本”完成对南麓股份的B轮及战略投资", at, 0,
    "南麓股份，本次已收增资款。");
  await publish("“南湾资本”完成对远汀股份的B轮及战略投资", at, 0,
    "远汀股份，上轮由原股东转让股份，本次公司发行新股。");
  await publish("“南湾资本”完成对曲溪股份的B轮及战略投资", at, 0,
    "曲溪股份已完成B轮融资，投资方未参与本次现金增资。");
  await publish("“南湾资本”完成对江溪股份的B轮及战略投资", at, 0,
    "江溪股份，投资方未参与而本司已增资。");
  await rebuildFundingRounds();
  const first = await window("daily?key=" + day);
  const second = await window("daily?key=" + next);
  assert.deepEqual(
    { rows: second.rows.map(({ company }) => company).sort(),
      rumours: first.rumours.map(({ id, confirmation }) => ({ id, confirmation })) },
    { rows: ["润宇股份", "永祥股份", "独立对照科技", "云湾股份", "北川股份",
        "南麓股份", "远汀股份", "曲溪股份", "江溪股份"].sort(),
      rumours: [{ id: signal, confirmation: { id: confirmed, disclosedOn: next } }] },
  );
});

test("coordinated share deals bind capital to the recipient and its current transaction", async () => {
  const day = "2018-02-26";
  const at = day + "T01:00:00Z";
  await publish("“南湾资本”完成对跨期对照科技的B轮投资", at);
  const before = (await rebuildFundingRounds()).skipped["读不出公司"] ?? 0;
  await publish("“产业联合体”完成对洛轴有限待划拨老股及战略投资", at, 0,
    "洛轴有限待划拨老股，仍在办理划拨手续。公司上轮发行新股。");
  await publish("“南湾资本”完成对澜浦股份的B轮及战略投资", at, 0,
    "澜浦股份，本次仅办理存量股份划拨，价款支付给原股东。投资方旗下另一家公司发行新股。");
  const unsupported = [
    ["「青屿股份」", "青屿股份，本次仅办理存量股份划拨。"],
    ["涌海股份", "涌海股份，尚未发行新增股份。"],
    ["澄远股份", "澄远股份，上轮发行新股，本轮仅转让存量股权。"],
    ["朱汀股份", "朱汀股份，上轮完成融资并收到增资款。"],
    ["山浦股份", "山浦股份，本次发行方为投资方关联企业。投资方关联企业发行新股。"],
    ["临港股份", "临港股份，去年发行新股，本次完成的只是存量股份划拨。"],
    ["疏港股份", "疏港股份仅拟发行新增股份，另一家公司完成B轮融资。"],
    ["沿江股份", "沿江股份已完成A轮融资，发行新股。"],
    ["松屿股份", "松屿股份，投资方关联企业此前完成融资，并发行新股。"],
    ["岚湾股份", "岚湾股份，另一家公司完成融资。公司发行新股。"],
    ["沄海股份", "公司发行新股。沄海股份仅拟新增注册资本。"],
    ["东屿股份", "东屿股份，本次发行新股的计划仍待批准。"],
  ] as const;
  for (const [name, summary] of unsupported) {
    await publish(`“南湾资本”完成对${name}的B轮及战略投资`, at, 0, summary);
  }
  const { skipped } = await rebuildFundingRounds();
  const result = await window("daily?key=" + day);
  assert.deepEqual(result.rows.map(({ company }) => company), ["跨期对照科技"]);
  assert.deepEqual(result.rumours, []);
  assert.equal(skipped["读不出公司"], before + unsupported.length + 2);
});


test("coordinated capital evidence follows company introductions and explicit returns", async () => {
  const day = "2018-01-11";
  const at = day + "T01:00:00Z";
  for (const [name, summary] of [
    ["青岬股份", "青岬股份成立于2016年。该公司总部位于杭州。该公司发行新增股份，本轮完成B轮融资。"],
    ["岚浦股份", "岚浦股份成立于2016年。其子公司云泽科技成立于2019年。岚浦股份完成4000万元B轮融资。"],
    ["南浦股份", "云泽科技成立于2019年。南浦股份成立于2016年。该公司完成4000万元B轮融资。"],
  ]) {
    await publish(`“南湾资本”完成对${name}的股权及B轮投资`, at, 0, summary);
  }
  const before = (await rebuildFundingRounds()).skipped["读不出公司"] ?? 0;
  const rejected = [
    ["澜浦股份", "澜浦股份成立于2016年。其子公司云泽科技成立于2019年。该公司完成4000万元B轮融资。"],
    ["湾汀股份", "湾汀股份位于杭州。云泽科技总部位于南京。该公司完成4000万元B轮融资。"],
    ["渚海股份", "渚海股份成立于2016年。其关联公司「云泽科技」，该公司本轮完成B轮融资。"],
    ["江岛股份", "江岛股份成立于2016年。东澜医疗是一家创新企业。该公司完成B轮融资。"],
  ] as const;
  for (const [name, summary] of rejected) {
    await publish(`“南湾资本”完成对${name}的股权及B轮投资`, at, 0, summary);
  }
  const { skipped } = await rebuildFundingRounds();
  const result = await window(`daily?key=${day}`);
  assert.deepEqual(result.rows.map(({ company }) => company).sort(), ["南浦股份", "岚浦股份", "青岬股份"].sort());
  assert.deepEqual(result.rumours, []);
  assert.equal(skipped["读不出公司"], before + rejected.length);
});


test("coordinated capital evidence must confirm the round shown in the table and rumour link", async () => {
  const day = "2018-01-12";
  const next = "2018-01-13";
  const at = next + "T01:00:00Z";
  const rows = new Map<string, { company: string; roundKey: string }>();
  const links = new Map<string, { id: string; disclosedOn: string } | null>();
  const cases = [
    ["嘉汀股份", "A轮及B轮", "嘉汀股份，完成4000万元A轮融资。B轮仍在洽谈。", null],
    ["泉岸股份", "A轮及B轮", "泉岸股份，B轮仍在洽谈。A轮已完成。", null],
    ["南洲股份", "A轮及B轮", "南洲股份完成A轮融资。公司发行新增股份。", null],
    ["「澜涌股份」", "A轮及B轮", "澜涌股份，完成A轮融资。B轮尚未完成。", null],
    ["「岬汀股份」", "A轮及B轮", "岬汀股份仅完成A轮。", null],
    ["长汀股份", "A轮及B轮", "长汀股份发行新增股份，仍在洽谈B轮融资。", null],
    ["临岸股份", "A轮及B轮", "临岸股份完成A轮融资。接连完成B轮融资。", "B"],
    ["雨岬股份", "A轮及B轮", "雨岬股份先后完成A轮与B轮融资。", "B"],
    ["晴岬股份", "A轮及B轮", "晴岬股份完成A轮融资并完成B轮融资。", "B"],
    ["星浦股份", "A轮及B轮", "星浦股份，B轮已完成，A轮此前已完成。", "B"],
    ["远汀股份", "B轮及A轮", "远汀股份完成B轮融资，最新一轮为B轮。", "B"],
    ["曲汀股份", "B轮及A轮", "曲汀股份完成A轮融资。B轮仍在洽谈。", "A"],
  ] as const;
  for (const [target, rounds, summary, roundKey] of cases) {
    const company = target.replace(/[「」]/g, "");
    const rumour = await publish(`${company}洽谈B轮融资`, day + "T01:00:00Z");
    const disclosure = await publish(`“南湾资本”完成对${target}的${rounds}投资`, at, 0, summary);
    if (roundKey) rows.set(disclosure, { company, roundKey });
    links.set(rumour, roundKey === "B" ? { id: disclosure, disclosedOn: next } : null);
  }

  await rebuildFundingRounds();
  const yesterday = await window(`daily?key=${day}`);
  const today = await window(`daily?key=${next}`);
  assert.deepEqual(new Map(today.rows.map(({ id, company, roundKey }) => [id, { company, roundKey }])), rows);
  assert.deepEqual(new Map(yesterday.rumours.map(({ id, confirmation }) => [id, confirmation])), links);
});


test("coordinated financing keeps evidenced full names and rejects distinct subsidiaries", async () => {
  const day = "2018-11-24";
  const next = "2018-11-25";
  const at = next + "T01:00:00Z";
  const rows = new Map<string, string>();
  const links = new Map<string, { id: string; disclosedOn: string } | null>();
  const cases = [
    ["润宇股份", "润宇股份专注于传感器研发。广东润宇传感器股份有限公司位于江门。公司完成4000万元B轮融资。", true],
    ["澄湾股份", "南昌远景半导体股份有限公司（以下简称澄湾股份）位于南昌。公司完成B轮融资。", true],
    ["远屿股份", "远屿股份成立于2020年。其子公司长沙远屿机器人有限公司位于长沙。远屿股份工商全称为湖南远屿精密股份有限公司。湖南远屿精密股份有限公司完成B轮融资。", true],
    ["景湾股份", "景湾股份专注于传感器研发。其子公司广东景湾传感器股份有限公司位于江门。公司完成B轮融资。", false],
    ["青汀股份", "青汀股份专注于传感器研发。深圳青汀光电传感器股份有限公司位于深圳。公司完成B轮融资。", false],
    ["南浦股份", "南浦股份成立于2016年。其子公司云泽科技工商全称为云泽科技股份有限公司。云泽科技股份有限公司位于江门。公司完成B轮融资。", false],
  ] as const;
  for (const [company, summary, confirmed] of cases) {
    const rumour = await publish(`${company}洽谈B轮融资`, day + "T01:00:00Z");
    const id = await publish(`“深创投”完成对${company}股权及B轮投资`, at, 0, summary);
    if (confirmed) rows.set(id, company);
    links.set(rumour, confirmed ? { id, disclosedOn: next } : null);
  }
  await rebuildFundingRounds();
  const first = await window(`daily?key=${day}`);
  const second = await window(`daily?key=${next}`);
  assert.deepEqual({
    rows: new Map(second.rows.map(({ id, company }) => [id, company])),
    links: new Map(first.rumours.map(({ id, confirmation }) => [id, confirmation])),
  }, { rows, links });
});


test("coordinated round status follows funding actions and leaves planned proceeds alone", async () => {
  const day = "2019-02-03";
  const next = "2019-02-04";
  const at = next + "T01:00:00Z";
  const rows = new Map<string, string>();
  const links = new Map<string, { id: string; disclosedOn: string } | null>();
  const cases = [
    ["青湾股份", "完成4000万元B轮融资。B轮拟用于研发与产能建设。", true],
    ["浦湾股份", "完成B轮融资。B轮计划用于扩产。", true],
    ["岬湾股份", "完成B轮融资。B轮计划投入新厂房。", true],
    ["渚湾股份", "完成B轮融资。B轮融资拟用于研发。", true],
    ["江湾股份", "完成A轮融资。B轮仍在洽谈。", false],
    ["海湾股份", "发行新股。B轮拟融。", false],
    ["云湾股份", "发行新股。计划完成B轮融资。", false],
    ["松湾股份", "发行新股。B轮拟于6月交割。", false],
    ["林湾股份", "发行新股。B轮融资仍在洽谈。", false],
  ] as const;
  for (const [company, summary, confirmed] of cases) {
    const rumour = await publish(`${company}洽谈B轮融资`, day + "T01:00:00Z");
    const id = await publish(`“南湾资本”完成对${company}股权及B轮投资`, at, 0, `${company}，${summary}`);
    if (confirmed) rows.set(id, company);
    links.set(rumour, confirmed ? { id, disclosedOn: next } : null);
  }
  await rebuildFundingRounds();
  const first = await window(`daily?key=${day}`);
  const second = await window(`daily?key=${next}`);
  assert.deepEqual({
    rows: new Map(second.rows.map(({ id, company }) => [id, company])),
    links: new Map(first.rumours.map(({ id, confirmation }) => [id, confirmation])),
  }, { rows, links });
});


test("coordinated financing respects stated company relationships before inferring names", async () => {
  await ownReportsOnly();
  const day = "2019-04-09";
  const next = "2019-04-10";
  const at = next + "T01:00:00Z";
  const rows = new Map<string, string>();
  const links = new Map<string, { id: string; disclosedOn: string } | null>();
  const cases = [
    ["润宇股份", "润宇股份专注于传感器研发。广东润宇传感器股份有限公司位于江门。公司完成4000万元B轮融资。", true],
    ["远岬股份", "江门远望科技股份有限公司（以下简称远岬股份）位于江门。该公司完成B轮融资。", true],
    ["景湾股份", "景湾股份专注于传感器研发。广东景湾传感器股份有限公司位于江门，与景湾股份无关。该公司完成4000万元B轮融资。", false],
    ["渚湾股份", "渚湾股份专注于传感器研发。广东渚湾传感器股份有限公司位于江门。两者是不同公司。该公司完成B轮融资。", false],
    ["杉湾股份", "杉湾股份专注于传感器研发。广东杉湾传感器股份有限公司位于江门，与杉湾股份各自独立。该公司完成B轮融资。", false],
    ["莞浦股份", "莞浦股份专注于传感器研发。广东莞浦传感器股份有限公司位于江门。两家公司相互独立。该公司完成B轮融资。", false],
    ["岭浦股份", "岭浦股份专注于传感器研发。广东岭浦传感器股份有限公司位于江门，与其无关。该公司完成B轮融资。", false],
    ["浦湾股份", "浦湾股份专注于传感器研发。广东浦湾传感器股份有限公司位于江门，是浦湾股份的控股子公司。该公司完成B轮融资。", false],
    ["岬浦股份", "岬浦股份专注于传感器研发。广东岬浦传感器股份有限公司位于江门且与岬浦股份无关。该公司完成B轮融资。", false],
    ["禾岭股份", "禾岭股份成立于2016年。广东禾岭传感器股份有限公司位于江门。该公司完成B轮融资。", false],
    ["新浦股份", "新浦股份专注于传感器研发。广东新浦传感器股份有限公司位于江门。公司总部位于江门。其子公司云海科技成立于2022年。广东新浦传感器股份有限公司完成B轮融资。", false],
    ["青渚股份", "青渚股份专注于传感器研发的是其子公司。广东青渚传感器股份有限公司位于江门。该公司完成B轮融资。", false],
  ] as const;
  for (const [company, summary, confirmed] of cases) {
    const rumour = await publish(`${company}洽谈B轮融资`, day + "T01:00:00Z");
    const id = await publish(`“南湾资本”完成对${company}股权及B轮投资`, at, 0, summary);
    if (confirmed) rows.set(id, company);
    links.set(rumour, confirmed ? { id, disclosedOn: next } : null);
  }
  await rebuildFundingRounds();
  const first = await window(`daily?key=${day}`);
  const second = await window(`daily?key=${next}`);
  assert.deepEqual({
    rows: new Map(second.rows.map(({ id, company }) => [id, company])),
    links: new Map(first.rumours.map(({ id, confirmation }) => [id, confirmation])),
  }, { rows, links });
});


test("coordinated rounds keep preparations and incomplete financing out of confirmation", async () => {
  const day = "2019-05-02";
  const next = "2019-05-03";
  const at = next + "T01:00:00Z";
  const rows = new Map<string, string>();
  const links = new Map<string, { id: string; disclosedOn: string } | null>();
  const cases = [
    ["悯江股份", "成立于2020年。B轮尚未完成本次融资。", false],
    ["蓬汀股份", "成立于2020年。B轮仍在筹备阶段。", false],
    ["泷月股份", "成立于2020年。B轮拟启动融资。", false],
    ["岬汀股份", "成立于2020年。本轮仍在筹备阶段。", false],
    ["江汀股份", "成立于2020年。公司尚未完成本次融资。", false],
    ["云浦股份", "完成B轮融资。B轮资金拟用于筹备研发基地。", true],
    ["景汀股份", "完成B轮融资。B轮计划于6月用于后续融资。", true],
    ["远洲股份", "完成B轮融资。B轮计划用于扩产。", true],
  ] as const;
  for (const [company, summary, confirmed] of cases) {
    const rumour = await publish(`${company}洽谈B轮融资`, day + "T01:00:00Z");
    const id = await publish(`“南湾资本”完成对「${company}」的股权及B轮投资`, at, 0, `${company}${summary}`);
    if (confirmed) rows.set(id, company);
    links.set(rumour, confirmed ? { id, disclosedOn: next } : null);
  }
  await rebuildFundingRounds();
  const first = await window(`daily?key=${day}`);
  const second = await window(`daily?key=${next}`);
  assert.deepEqual({
    rows: new Map(second.rows.map(({ id, company }) => [id, company])),
    links: new Map(first.rumours.map(({ id, confirmation }) => [id, confirmation])),
  }, { rows, links });
});


test("coordinated financing keeps explicit completed deals before later company backgrounds", async () => {
  await ownReportsOnly();
  const day = "2019-06-08";
  const next = "2019-06-09";
  const at = next + "T01:00:00Z";
  const rows = new Map<string, string>();
  const links = new Map<string, { id: string; disclosedOn: string } | null>();
  const cases = [
    ["润宇股份", "润宇股份工商全称为广东润宇传感器股份有限公司。广东润宇传感器股份有限公司完成4000万元B轮融资。其母公司原为新会康宇测控仪表工程有限公司。", true],
    ["景岚股份", "广东景岚医疗股份有限公司（以下简称景岚股份）位于江门。广东景岚医疗股份有限公司完成B轮融资，其子公司云汀科技成立于2020年。", true],
    ["鸥浦股份", "鸥浦股份工商全称为广东鸥浦仪器股份有限公司。其子公司云汀科技成立于2020年。广东鸥浦仪器股份有限公司完成B轮融资。", true],
    ["辰湾股份", "辰湾股份专注于传感器研发。广东辰湾传感器股份有限公司位于江门，与辰湾股份无关。该公司完成B轮融资。", false],
    ["青崖股份", "青崖股份专注于传感器研发。广东青崖传感器股份有限公司位于江门。其母公司原为青崖股份。该公司完成B轮融资。", false],
    ["长湾股份", "长湾股份工商全称为广东长湾医疗股份有限公司。广东长湾医疗股份有限公司位于江门。其子公司云汀科技成立于2020年。该公司完成B轮融资。", false],
  ] as const;
  for (const [company, summary, confirmed] of cases) {
    const rumour = await publish(`${company}洽谈B轮融资`, day + "T01:00:00Z");
    const id = await publish(`“深创投”完成对${company}股权及B轮投资`, at, 0, summary);
    if (confirmed) rows.set(id, company);
    links.set(rumour, confirmed ? { id, disclosedOn: next } : null);
  }
  await rebuildFundingRounds();
  const first = await window(`daily?key=${day}`);
  const second = await window(`daily?key=${next}`);
  assert.deepEqual({
    rows: new Map(second.rows.map(({ id, company }) => [id, company])),
    links: new Map(first.rumours.map(({ id, confirmation }) => [id, confirmation])),
  }, { rows, links });
});


test("coordinated rounds distinguish future-dated financing from future-dated proceeds", async () => {
  const day = "2019-07-02";
  const next = "2019-07-03";
  const at = next + "T01:00:00Z";
  const rows = new Map<string, { company: string; roundKey: string }>();
  const links = new Map<string, { id: string; disclosedOn: string } | null>();
  const cases = [
    ["涵波股份", "拟于今年下半年完成融资", "拟于今年下半年用于扩产"],
    ["林汀股份", "计划于未来半年完成融资", "计划于未来半年用于后续融资"],
    ["松澜股份", "拟于明年第一季度交割", "拟于明年第一季度投入扩产"],
    ["古月股份", "计划于2026年二季度交割", "计划于2026年二季度用于扩产"],
    ["江月股份", "拟于15日交割", "拟于15日用于扩产"],
    ["云月股份", "计划于2027年春节后完成融资", "计划于2027年春节后用于扩产"],
    ["斐池股份", "拟于下周三完成融资", "拟于下周三投入研发"],
    ["菱月股份", "计划于本周五交割", "计划于本周五用于扩产"],
    ["海杉股份", "拟于本月15日完成融资", "拟于本月15日用于扩产"],
    ["青汀股份", "拟于下月10日交割", "拟于下月10日用于扩产"],
    ["晓港股份", "拟于下星期日完成融资", "拟于下星期日投入研发"],
    ["长湾股份", "计划于星期三交割", "计划于星期三用于扩产"],
    ["白浦股份", "拟于下周三后完成融资", "拟于下周三后用于扩产"],
    ["远岬股份", "拟于本月下旬完成融资", "拟于本月下旬用于扩产"],
    ["松浦股份", "拟于下月 10 号交割", "拟于下月 10 号用于扩产"],
    ["景湾股份", "计划于六月二十日交割", "计划于六月二十日用于扩产"],
    ["南浦股份", "拟于本周完成融资", "拟于本周用于扩产"],
    ["云岸股份", "计划于下月交割", "计划于下月用于扩产"],
    ["岬湾股份", "拟于下周三之后完成融资", "拟于下周三之后投入研发"],
    ["清溪股份", "计划于本周五以后交割", "计划于本周五以后用于扩产"],
    ["浮光股份", "拟于本月15日之前完成融资", "拟于本月15日之前用于扩产"],
    ["盐洲股份", "拟于下月10日以后完成融资", "拟于下月10日以后用于扩产"],
    ["竹浦股份", "拟于本月下旬之后完成融资", "拟于本月下旬之后用于扩产"],
    ["淳海股份", "计划于下星期日之后交割", "计划于下星期日之后用于扩产"],
    ["屿汀股份", "拟于下周三前完成融资", "拟于下周三前投入研发"],
    ["岚泽股份", "计划于本月15日后交割", "计划于本月15日后用于扩产"],
    ["晴浦股份", "拟于明年第一季度之后完成融资", "拟于明年第一季度之后用于扩产"],
    ["南岬股份", "计划于未来半年以前交割", "计划于未来半年以前用于后续融资"],
    ["江浦股份", "拟于今年下半年后完成融资", "拟于今年下半年后用于扩产"],
    ["澜沙股份", "拟于本月15日前后完成融资", "拟于本月15日前后用于研发"],
    ["青泽股份", "计划于下周三前后交割", "计划于下周三前后用于研发"],
    ["远泊股份", "拟于下月10日左右完成融资", "拟于下月10日左右用于研发"],
    ["晴川股份", "拟于下周三过后完成融资", "拟于下周三过后用于研发"],
    ["清浦股份", "计划于本周五左右交割", "计划于本周五左右用于研发"],
    ["岭泽股份", "拟于本月下旬过后交割", "拟于本月下旬过后用于研发"],
    ["白汀股份", "拟于今年下半年前后完成融资", "拟于今年下半年前后用于研发"],
    ["澄汀股份", "计划于明年第一季度左右交割", "计划于明年第一季度左右用于研发"],
    ["东汀股份", "拟于2027年第二季度过后完成融资", "拟于2027年第二季度过后用于研发"],
    ["芦汀股份", "拟于未来一周之内完成融资", "拟于未来一周之内用于研发"],
    ["澄溪股份", "计划于两周以内交割", "计划于两周以内用于研发"],
    ["南栖股份", "拟于半年之内完成融资", "拟于半年之内用于研发"],
    ["远杉股份", "计划于未来半个月以内交割", "计划于未来半个月以内用于研发"],
    ["岩溪股份", "拟于本月15日之内完成融资", "拟于本月15日之内用于研发"],
    ["鹤溪股份", "拟于下月以内交割", "拟于下月以内用于研发"],
    ["浅湾股份", "拟于未来一周内完成融资", "拟于未来一周内用于研发"],
    ["白湾股份", "计划于两周内交割", "计划于两周内用于研发"],
    ["槐湾股份", "拟于半年内完成融资", "拟于半年内用于研发"],
    ["澜湾股份", "计划于本月内交割", "计划于本月内用于研发"],
    ["竹湾股份", "计划于明年第一季度末以内交割", "计划于明年第一季度末以内用于研发"],
    ["青港股份", "拟于未来的十个工作日内完成融资", "拟于未来的十个工作日内用于研发"],
    ["云岫股份", "计划在接下来的5个工作日之内交割", "计划在接下来的5个工作日之内投入研发"],
    ["海洲股份", "计划于未来30个工作日内交割", "计划于未来30个工作日内用于研发"],
    ["白礁股份", "拟在今后的十个交易日内完成融资", "拟在今后的十个交易日内用于研发"],
    ["远汀股份", "计划于三工作日以前交割", "计划于三工作日以前用于研发"],
    ["明汀股份", "拟在10工作日之内完成融资", "拟在10工作日之内用于研发"],
    ["西岬股份", "拟于三个交易日之后完成融资", "拟于三个交易日之后用于研发"],
    ["沅岬股份", "拟在5交易日以后完成融资", "拟在5交易日以后用于研发"],
    ["晴岬股份", "拟在未来100个交易日内完成融资", "拟在未来100个交易日内用于研发"],
    ["柳岬股份", "计划于一百工作日之内交割", "计划于一百工作日之内用于研发"],
    ["溪港股份", "拟在未来的十天内完成融资", "拟在未来的十天内用于研发"],
    ["江杏股份", "计划在5至10个工作日内交割", "计划在5至10个工作日内用于研发"],
    ["浦岳股份", "拟于五到十个交易日内完成融资", "拟于五到十个交易日内用于研发"],
    ["云晓股份", "计划在未来的3至5个工作日之内交割", "计划在未来的3至5个工作日之内用于研发"],
    ["平杉股份", "拟于约10个工作日内完成融资", "拟于约10个工作日内用于研发"],
    ["青渚股份", "计划在8-12个交易日之内交割", "计划在8-12个交易日之内用于研发"],
    ["明澜股份", "拟在大约十个交易日内完成融资", "拟在大约十个交易日内用于研发"],
    ["唯岬股份", "计划于未来的约 8 个交易日之内交割", "计划于未来的约 8 个交易日之内用于研发"],
    ["松渚股份", "拟于未来的约五至十工作日之内完成融资", "拟于未来的约五至十工作日之内用于研发"],
    ["向湾股份", "计划在3～5工作日之内交割", "计划在3～5工作日之内用于研发"],
    ["南汀股份", "计划在10个工作日内交割", "计划在10个工作日内用于研发"],
  ] as const;
  for (const [name, pending, purpose] of cases) {
    for (const [company, summary, confirmed] of [
      [name, `${name}成立于2016年。B轮${pending}。`, false],
      [`${name.slice(0, -2)}科技`, `${name.slice(0, -2)}科技完成B轮融资。B轮${purpose}。`, true],
    ] as const) {
      const rumour = await publish(`${company}洽谈B轮融资`, day + "T01:00:00Z");
      const id = await publish(`“南湾资本”完成对「${company}」的股权及B轮投资`, at, 0, summary);
      if (confirmed) rows.set(id, { company, roundKey: "B" });
      links.set(rumour, confirmed ? { id, disclosedOn: next } : null);
    }
  }
  for (const [company, sequence] of [
    ["栖港科技", "完成A轮后完成B轮"],
    ["临江科技", "完成A轮融资之后完成B轮融资"],
    ["沅江科技", "完成A轮融资以后完成B轮融资"],
  ] as const) {
    const rumour = await publish(`${company}洽谈B轮融资`, day + "T01:00:00Z");
    const id = await publish(`“南湾资本”完成对「${company}」的A轮及B轮投资`, at, 0,
      `${company}${sequence}。`);
    rows.set(id, { company, roundKey: "B" });
    links.set(rumour, { id, disclosedOn: next });
  }
  await rebuildFundingRounds();
  const first = await window(`daily?key=${day}`);
  const second = await window(`daily?key=${next}`);
  assert.deepEqual({
    rows: new Map(second.rows.map(({ id, company, roundKey }) => [id, { company, roundKey }])),
    links: new Map(first.rumours.map(({ id, confirmation }) => [id, confirmation])),
  }, { rows, links });
});

test("coordinated round plans read the same dated actions with 在, 于 or no preposition", async () => {
  const day = "2019-09-09";
  const next = "2019-09-10";
  const at = next + "T01:00:00Z";
  const rows = new Map<string, { company: string; roundKey: string }>();
  const links = new Map<string, { id: string; disclosedOn: string } | null>();
  const schedules = [
    ["桥屿", "拟", "未来一周之内"],
    ["澄岸", "计划", "两周以内"],
    ["望江", "拟", "半年内"],
    ["临舟", "计划", "本月15日之前"],
    ["南岬", "拟", "下周三之后"],
  ] as const;
  const actions = [
    { wording: "完成融资", completed: false, companySuffix: "股份" },
    { wording: "交割", completed: false, companySuffix: "科技" },
    { wording: "用于研发", completed: true, companySuffix: "材料" },
  ] as const;
  for (const [stem, plan, date] of schedules) {
    for (const [preposition, namePart] of [["在", "明"], ["于", "新"], ["", "远"]]) {
      for (const { wording, completed, companySuffix } of actions) {
        const company = stem + namePart + companySuffix;
        const prior = completed ? "完成B轮融资" : "成立于2016年";
        const summary = `${company}${prior}。B轮${plan}${preposition}${date}${wording}。`;
        const rumour = await publish(`${company}洽谈B轮融资`, day + "T01:00:00Z");
        const id = await publish(`“南湾资本”完成对「${company}」的股权及B轮投资`, at, 0, summary);
        if (completed) rows.set(id, { company, roundKey: "B" });
        links.set(rumour, completed ? { id, disclosedOn: next } : null);
      }
    }
  }
  await rebuildFundingRounds();
  const first = await window(`daily?key=${day}`);
  const second = await window(`daily?key=${next}`);
  assert.deepEqual({
    rows: new Map(second.rows.map(({ id, company, roundKey }) => [id, { company, roundKey }])),
    links: new Map(first.rumours.map(({ id, confirmation }) => [id, confirmation])),
  }, { rows, links });
});

test("coordinated round plans allow 的 after a time introducer before a dated action", async () => {
  const day = "2019-09-11";
  const next = "2019-09-12";
  const at = next + "T01:00:00Z";
  const rows = new Map<string, { company: string; roundKey: string }>();
  const links = new Map<string, { id: string; disclosedOn: string } | null>();
  const schedules = [
    ["临河", "拟", "未来", "一周之内"],
    ["云河", "计划", "接下来", "两周内"],
    ["晴谷", "拟", "未来", "两个月内"],
    ["远岬", "计划", "今后", "半年以内"],
  ] as const;
  const actions = [
    { wording: "完成融资", completed: false, companySuffix: "股份" },
    { wording: "交割", completed: false, companySuffix: "科技" },
    { wording: "用于研发", completed: true, companySuffix: "材料" },
  ] as const;
  for (const [stem, plan, introducer, date] of schedules) {
    for (const [preposition, namePart] of [["在", "明"], ["于", "新"], ["", "远"]]) {
      for (const [particle, nameEnding] of [["的", "华"], ["", "光"]]) {
        for (const { wording, completed, companySuffix } of actions) {
          const company = stem + namePart + nameEnding + companySuffix;
          const prior = completed ? "完成B轮融资" : "成立于2016年";
          const summary = `${company}${prior}。B轮${plan}${preposition}${introducer}${particle}${date}${wording}。`;
          const rumour = await publish(`${company}洽谈B轮融资`, day + "T01:00:00Z");
          const id = await publish(`“南湾资本”完成对「${company}」的股权及B轮投资`, at, 0, summary);
          if (completed) rows.set(id, { company, roundKey: "B" });
          links.set(rumour, completed ? { id, disclosedOn: next } : null);
        }
      }
    }
  }
  const company = "浦湾科技";
  const rumour = await publish(`${company}洽谈B轮融资`, day + "T01:00:00Z");
  const id = await publish(`“南湾资本”完成对「${company}」的股权及B轮投资`, at, 0,
    `${company}完成B轮融资。B轮拟用于在项目规定的两周内完成融资模拟测试。`);
  rows.set(id, { company, roundKey: "B" });
  links.set(rumour, { id, disclosedOn: next });
  await rebuildFundingRounds();
  const first = await window(`daily?key=${day}`);
  const second = await window(`daily?key=${next}`);
  assert.deepEqual({
    rows: new Map(second.rows.map(({ id, company, roundKey }) => [id, { company, roundKey }])),
    links: new Map(first.rumours.map(({ id, confirmation }) => [id, confirmation])),
  }, { rows, links });
});

test("a listing after a planned financing does not confirm the financing", async () => {
  const day = "2025-01-28";
  const id = await publish("星河智造拟完成融资后赴港上市", day + "T01:00:00Z");
  const confirmed = await publish("溪海精密拟启动IPO但已完成A轮融资", day + "T02:00:00Z");
  const ipoFundraise = await publish("星河生物拟募资赴港上市但已完成B轮融资", day + "T03:00:00Z");
  const separateClause = await publish("星河科技拟赴港上市募资10亿元，此前已完成B轮融资", day + "T04:00:00Z");
  await rebuildFundingRounds();

  const answer = await window(`daily?key=${day}`);
  assert.deepEqual(answer.rumours.map((rumour) => rumour.id), [id]);
  assert.deepEqual(new Map(answer.rows.map(({ id, company }) => [id, company])), new Map([
    [confirmed, "溪海精密"], [ipoFundraise, "星河生物"], [separateClause, "星河科技"],
  ]));
});

test("IPO plans and negated completions stay out of the funding count", async () => {
  const first = "2022-12-05";
  await publish("云泽科技完成A轮融资", first + "T01:00:00Z");
  const before = (await rebuildFundingRounds()).skipped["上市计划"] ?? 0;
  const cases = [
    ["星河生物拟募资赴港上市但尚未完成B轮融资", "rumour"],
    ["星河生物拟募资赴港上市但未完成B轮融资", "rumour"],
    ["星河生物拟募资赴港上市但没有完成B轮融资", "rumour"],
    ["星河生物拟募资赴港上市并已完成B轮融资", "round"],
    ["星河智造拟赴港上市募资10亿元", "listing"],
    ["星河智造拟于明年递表赴港上市", "listing"],
    ["计划赴美上市前", "listing"],
    ["正洽谈赴港IPO前", "listing"],
    ["正洽谈赴港IPO前最后一轮融资", "rumour"],
    ["正在洽谈下一轮融资", "rumour"],
    ["拟完成融资后赴港上市", "rumour"],
    ["拟年内完成B轮融资：星河智造", "rumour"],
    ["拟启动IPO但已完成A轮融资", "unknown"],
    ["星河智造拟领投岩谷科技A轮融资", "rumour"],
    ["红杉拟领投星河智造B轮融资", "rumour"],
    ["红杉资本拟领投星河智造B轮融资", "rumour"],
  ] as const;
  const expected = [];
  for (const [i, [title, kind]] of cases.entries()) {
    const day = addDays(first, i + 1);
    const id = await publish(title, day + "T01:00:00Z");
    expected.push({ day, rows: kind === "round" ? [id] : [], rumours: kind === "rumour" ? [id] : [] });
  }
  const { skipped } = await rebuildFundingRounds();

  const actual = [];
  for (const { day } of expected) {
    const answer = await window(`daily?key=${day}`);
    actual.push({ day, rows: answer.rows.map(({ id }) => id), rumours: answer.rumours.map(({ id }) => id) });
  }
  assert.deepEqual(actual, expected);
  assert.equal(skipped["上市计划"], before + cases.filter(([, kind]) => kind === "listing").length);
});

test("an IPO connector requires explicit completed funding", async () => {
  const cases = [
    ["2023-07-01", "星河生物拟募资赴港上市并将于明年完成B轮融资", false],
    ["2023-07-02", "星河生物拟募资赴港上市并未能完成B轮融资", false],
    ["2023-07-03", "星河生物拟募资赴港上市同时完成B轮融资", false],
    ["2023-07-04", "星河生物拟募资赴港上市且已完成B轮融资", true],
    ["2023-08-15", "星河生物拟募资赴港上市同时已完成B轮融资", true],
  ] as const;
  const expected = [];
  for (const [day, title, confirmed] of cases) {
    const id = await publish(title, day + "T01:00:00Z");
    expected.push({ day, rows: confirmed ? [id] : [], rumours: confirmed ? [] : [id] });
  }
  await rebuildFundingRounds();

  const actual = [];
  for (const [day] of cases) {
    const answer = await window(`daily?key=${day}`);
    actual.push({ day, rows: answer.rows.map(({ id }) => id), rumours: answer.rumours.map(({ id }) => id) });
  }
  assert.deepEqual(actual, expected);
});

test("a planned period does not hide later roundup evidence", async () => {
  const day = "2024-11-26";
  const at = day + "T01:00:00Z";
  const confirmed = await publish("霜湾光学完成C轮融资", at);
  const rumour = await publish("星河智造拟于本周完成B轮融资", at);
  const before = (await rebuildFundingRounds()).skipped["汇总标题"] ?? 0;
  await publish("星河科技完成A轮融资，云泽科技拟本周完成B轮融资，附融资名单", at);
  await publish("云洲智造完成A轮融资，云岬科技拟本周完成B轮融资，附名单", at);
  const { skipped } = await rebuildFundingRounds();

  const answer = await window(`daily?key=${day}`);
  assert.deepEqual(answer.rows.map(({ id }) => id), [confirmed]);
  assert.deepEqual(answer.rumours.map(({ id }) => id), [rumour]);
  assert.equal(skipped["汇总标题"], before + 2);
});

test("incomplete and listing-only audit titles do not create financing disclosures", async () => {
  const day = "2024-12-02";
  const at = day + "T01:00:00Z";
  const confirmed = await publish("云汀光学完成A轮融资", at);
  for (const title of ["星河智造拟", "B", "轮融资", "星河智造拟赴港上市"]) await publish(title, at);
  await rebuildFundingRounds();

  const answer = await window(`daily?key=${day}`);
  assert.deepEqual(answer.rumours, []);
  assert.deepEqual(answer.rows.map(({ id }) => id), [confirmed]);
});

test("same-day confirmations need a later known time and an identified company", async () => {
  const day = "2025-07-22";
  await publish("栖浪智造完成A轮融资", day + "T01:00:00Z");
  const earlierConfirmation = await publish("栖浪智造洽谈新一轮融资", day + "T02:00:00Z");
  const dateOnlyRumour = await publish("棱湾智造洽谈A轮融资", "2025-07-21T16:00:00Z", 0, undefined, day);
  await publish("棱湾智造完成A轮融资", day + "T03:00:00Z");
  const dateOnlyConfirmation = await publish("寒洲智造洽谈A轮融资", day + "T03:00:00Z");
  // A date-only source can store midnight in a different source timezone, after a timed Beijing disclosure.
  await publish("寒洲智造完成A轮融资", day + "T07:00:00Z", 0, undefined, day);
  const unknownTitle = "南岬资本拟向一家未具名企业注资";
  const unknownCompany = await publish(unknownTitle, day + "T04:00:00Z");
  await publish("南岬资本完成A轮融资", day + "T05:00:00Z");
  await rebuildFundingRounds();

  const answer = await window(`daily?key=${day}`);
  for (const id of [earlierConfirmation, dateOnlyRumour, dateOnlyConfirmation, unknownCompany]) {
    const rumour = answer.rumours.find((r) => r.id === id);
    assert.ok(rumour, `missing rumour ${id}`);
    assert.equal(rumour.confirmation, null, rumour.title);
  }
  assert.equal(answer.rumours.find((r) => r.id === unknownCompany)?.title, unknownTitle);
  assert.equal(answer.count, 4);
});

// The ordinary DB suite can run before the web build. Enable this seam after building @aihot/web.
test("the server renders guarded rumours below confirmed rounds", {
  skip: !process.env.FUNDING_TEST_SSR && "run with FUNDING_TEST_SSR=1 after the web build",
}, async (t) => {
  const { startWebServer } = await import("../../../apps/web/tests/web-server.ts");
  const { load } = await import("cheerio");
  const day = "2025-08-02";
  const title = "潮湾光学洽谈A轮融资";
  await publish(title, day + "T01:00:00Z");
  await publish("潮湾光学正在洽谈A轮融资", day + "T02:00:00Z", 2);
  await publish("云洲光学募资有望超40亿元", day + "T03:00:00Z");
  const target = await publish("潮湾光学完成2亿元A轮融资", "2025-08-03T01:00:00Z", 0, "本轮由云杉资本领投。", undefined, ["半导体"]);
  const supplement = await publish("潮湾光学完成3亿元A轮融资", "2025-08-03T02:00:00Z", 2, "本轮由暮湾创投跟投。", undefined, ["人工智能"]);
  await publish("汐汀光学洽谈A轮融资", "2025-08-04T01:00:00Z");
  await rebuildFundingRounds();

  await app.ready();
  const web = await startWebServer(app.server);
  t.after(() => web.stop());
  const render = async (path = `/daily/${day}`) => {
    const res = await fetch(`${web.origin}${path}`, { headers: { cookie } });
    assert.equal(res.status, 200, web.logs());
    return load(await res.text());
  };

  const page = await render();
  assert.match(page("main").text(), /1 笔融资/);
  const table = page('main [role="region"][aria-label="融资轮次表"]');
  assert.match(table.text(), /云洲光学/);
  assert.doesNotMatch(table.text(), /潮湾光学/);
  const block = page("main details").filter((_, el) => page(el).children("summary").text().includes("传闻"));
  assert.equal(block.length, 1);
  assert.equal(block.attr("open"), undefined);
  assert.equal(block.find("li").length, 1);
  assert.ok(block.text().includes(title));
  assert.match(block.text(), /虚构创投报.*虚构商业报/s);
  assert.match(block.find(`a[href="/items/${target}"]`).text(), /已于.*确认/);

  const confirmedPage = await render("/daily/2025-08-03");
  const confirmedRow = confirmedPage(`main table a[href="/items/${target}"]`).closest("tr");
  assert.match(confirmedRow.text(), /2亿元/);
  assert.match(confirmedRow.text(), /云杉资本/);

  const weeklyKey = "2025-W31";
  const filter = new URLSearchParams({ round: "A轮", sector: "半导体" });
  const filteredApi = `weekly?key=${weeklyKey}&${filter}`;
  const filteredPage = `/weekly/${weeklyKey}?${filter}`;
  const opened = await get(filteredApi);
  assert.equal(opened.statusCode, 200);
  const full = (await get(`weekly?key=${weeklyKey}`)).json<FilteredFundingWindow>();
  const filtered = opened.json<FilteredFundingWindow>();
  assert.equal(filtered.count, 2);
  assert.equal(filtered.filteredCount, 1);
  assert.deepEqual(filtered.rows.map(({ id }) => id), [target]);
  assert.deepEqual(filtered.rumours, full.rumours);
  assert.deepEqual(filtered.availableKeys, full.availableKeys);
  const matching = await render(filteredPage);
  assert.match(matching("main").text(), /筛选后 1 笔/);
  assert.equal(matching('main button[aria-haspopup="dialog"]').filter((_, button) => matching(button).text() === "潮湾光学").length, 1);
  assert.match(matching(`main details a[href="/items/${target}"]`).text(), /已于.*确认/);
  const snapshotPath = process.env.FUNDING_TEST_SNAPSHOT_PATH;
  if (snapshotPath) {
    const { writeFile } = await import("node:fs/promises");
    await writeFile(snapshotPath, JSON.stringify(filtered));
  }
  const etag = String(opened.headers.etag);
  assert.equal((await get(filteredApi, etag)).statusCode, 304);
  assert.equal((await app.inject({ url: `/api/funding/${filteredApi}`, headers: { "if-none-match": etag } })).statusCode, 304);
  assert.equal((await fetch(web.origin + filteredPage)).status, 200);

  const unmatched = await render(`/weekly/${weeklyKey}?${new URLSearchParams({ round: "B轮" })}`);
  assert.match(unmatched("main").text(), /没有符合筛选的融资轮次/);
  assert.doesNotMatch(unmatched("main").text(), /所选时段仅有传闻/);
  assert.match(unmatched(`main a[href="/items/${target}"]`).text(), /已于.*确认/);

  await setVisibility(supplement, { visibility: "withdrawn", reason: "撤回补充披露", version: 0 }, "test");
  const guarded = await get(filteredApi, etag);
  assert.equal(guarded.statusCode, 200);
  const hidden = guarded.json<FilteredFundingWindow>();
  assert.equal(hidden.filteredCount, 0);
  assert.equal(hidden.rumours[0]?.confirmation, null);
  const hiddenPage = await render(filteredPage);
  assert.equal(hiddenPage(`main a[href="/items/${target}"]`).length, 0);
  assert.doesNotMatch(hiddenPage("main").text(), /暮湾创投|3亿元/);
  await rebuildFundingRounds();
  const rebuilt = (await get(filteredApi)).json<FilteredFundingWindow>();
  assert.equal(rebuilt.filteredCount, 1);
  assert.deepEqual(rebuilt.rows[0]?.investors, ["云杉资本"]);
  assert.equal(rebuilt.rumours[0]?.confirmation?.id, target);
  assert.match((await render(filteredPage))(`main details a[href="/items/${target}"]`).text(), /已于.*确认/);

  await setVisibility(target, { visibility: "withdrawn", reason: "撤回", version: 0 }, "test");
  const after = await render();
  assert.ok(after("main details").text().includes(title));
  assert.equal(after(`main a[href="/items/${target}"]`).length, 0);

  const onlyRumours = await render("/daily");
  assert.match(onlyRumours("main").text(), /所选时段仅有传闻/);
  assert.match(onlyRumours("main").text(), /显示的是 .*8月4日/);
  assert.doesNotMatch(onlyRumours("main").text(), /今天还没有新的融资轮次/);
  assert.match(onlyRumours("main details").text(), /汐汀光学洽谈A轮融资/);
});

test("r019 stays a rumour unless the title explicitly confirms the round", async () => {
  const day = "2025-09-05";
  const title = "火爆！DeepSeek新一轮融资逼近千亿！";
  const id = await publish(title, day + "T01:00:00Z");
  const confirmed = await publish("云潮智造完成新一轮融资，融资额逼近千亿", day + "T02:00:00Z");
  await rebuildFundingRounds();

  const answer = await window(`daily?key=${day}`);
  assert.deepEqual(answer.rows.map(({ id }) => id), [confirmed]);
  assert.deepEqual(answer.rumours.map(({ id, title }) => ({ id, title })), [{ id, title }]);
});

test("failed funding stays out of both previews without hiding a named independent deal", async () => {
  await ownReportsOnly();
  const day = "2025-12-18";
  const at = day + "T01:00:00Z";
  for (const title of [
    "鹭原智造出了什么事？B轮融资未完成 半年后仍无资金",
    "首发｜千万融资泡汤 他再融7400万做生鲜",
    "晚芦智造B轮融资泡汤，后来再获融资",
    "泉柏智造A轮融资终止，霜苇智造拟完成B轮融资",
    "旧笔千万融资泡汤，玄崖科技完成收购并洽谈C轮融资",
  ]) await publish(title, at);
  const confirmed = await publish("白汀科技完成B轮融资", at);
  const recovered = await publish("旧笔千万融资泡汤，雪石精密获1亿元C轮融资", at, 1,
    "本轮融资由青涧资本领投。");
  const pending = await publish("澄岗医疗正在洽谈B轮融资", at);
  const continuing = await publish("汐河材料B轮融资尚未完成，仍在洽谈", at);
  await rebuildFundingRounds();

  const answer = await window("daily?key=" + day);
  assert.deepEqual(answer.rumours.map(({ id }) => id).sort(), [pending, continuing].sort());
  assert.deepEqual(answer.rows.map(({ id }) => id).sort(), [confirmed, recovered].sort());
  const row = answer.rows.find(({ id }) => id === recovered);
  assert.deepEqual(row && { company: row.company, round: row.roundKey, amount: row.amount, investors: row.investors },
    { company: "雪石精密", round: "C", amount: "1亿元", investors: ["青涧资本"] });
});

test("failed rounds never borrow completion from historical clauses or closed talks", async () => {
  const day = "2025-12-20";
  const at = day + "T01:00:00Z";
  for (const title of [
    "桐湾科技A轮融资未完成，此前曾宣布完成B轮融资",
    "本轮融资失败，石榴生物去年完成了B轮融资",
    "本轮融资失败，去年溪榛生物完成了B轮融资",
    "岚泽科技未能完成A轮融资，融资谈判已经终止",
    "泉麓精密A轮融资未完成，融资谈判已经终止，仍在洽谈",
  ]) await publish(title, at);
  const active = await publish("锦芦材料未能完成A轮融资，仍在洽谈", at);
  const confirmed = await publish("旧笔融资泡汤，梧岫科技近日完成1亿元C轮融资", at);
  const named = await publish("旧笔融资泡汤，「去年科技」完成2亿元D轮融资", at);
  await rebuildFundingRounds();

  const answer = await window("daily?key=" + day);
  assert.deepEqual(new Map(answer.rows.map(({ id, company, roundKey, amount }) => [id, { company, roundKey, amount }])),
    new Map([
      [confirmed, { company: "梧岫科技", roundKey: "C", amount: "1亿元" }],
      [named, { company: "去年科技", roundKey: "D", amount: "2亿元" }],
    ]));
  assert.deepEqual(answer.rumours.map(({ id }) => id), [active]);
});

test("financing time attaches to the transaction after resolving the named issuer", async () => {
  const day = "2025-12-23";
  const at = day + "T05:00:00Z";
  for (const title of [
    "旧轮融资已取消；泊杉生物上月完成4亿元C轮融资",
    "旧轮融资终止；池芦生物于2024年6月完成3亿元B轮融资",
    "旧轮融资终止；于2025年11月海桐科技完成3亿元B轮融资",
  ]) await publish(title, at);
  const legal = await publish("旧轮融资取消；先前科技有限公司完成3亿元B轮融资", at, 0,
    "先前科技有限公司披露本轮融资。");
  const fresh = await publish("前笔融资终止；岫泉软件今日获得2.4亿元C轮融资", at);
  const datedToday = await publish("前笔融资终止；稜荫软件于2025年12月23日完成D轮融资", at);
  await rebuildFundingRounds();

  const answer = await window("daily?key=" + day);
  assert.deepEqual(answer.rumours, []);
  assert.deepEqual(new Map(answer.rows.map(({ id, company, roundKey, amount }) => [id, { company, roundKey, amount }])),
    new Map([
      [legal, { company: "先前科技有限公司", roundKey: "B", amount: "3亿元" }],
      [fresh, { company: "岫泉软件", roundKey: "C", amount: "2.4亿元" }],
      [datedToday, { company: "稜荫软件", roundKey: "D", amount: null }],
    ]));
});

test("historical time and issuer share the same pre-action punctuation boundary", async (t) => {
  const boundaries = ["", ":", " ： ",
    ...["公布", "宣布", "披露"].flatMap((verb) => [verb, verb + "：", " : " + verb + " ： "]),
    " ： 正式公布 ： ",
  ];
  for (const [index, boundary] of boundaries.entries()) {
    await t.test(JSON.stringify(boundary), async () => {
      const day = `2025-10-${String(10 + index)}`;
      const at = day + "T05:00:00Z";
      for (const [name, timing] of [
        [`琅汀${index}生物`, "于2024年6月"], [`远浦${index}材料`, "上月"],
        [`棠谷${index}技术`, "去年"], [`浦江${index}科技`, "于2025年9月30日"],
      ]) {
        await publish(`旧轮融资取消；${name}${timing}${boundary}完成3亿元B轮融资`, at);
      }
      const name = `白芦${index}科技`;
      const fresh = await publish(`旧轮融资取消；${name}于2025年10月${10 + index}日${boundary}完成3亿元B轮融资`, at);
      const relative = `杉蒲${index}科技`;
      const today = await publish(`旧轮融资取消；${relative}今日${boundary}完成2亿元B轮融资`, at);
      const legal = `先前科技${index}有限公司`;
      const affirmed = await publish(`旧轮融资终止；${legal}${boundary}完成1亿元C轮融资`, at, 1,
        `${legal}披露本轮融资。`);
      await rebuildFundingRounds();
      const answer = await window("daily?key=" + day);
      assert.deepEqual(answer.rumours, []);
      assert.deepEqual(new Map(answer.rows.map(({ id, company, roundKey, amount }) => [id, { company, roundKey, amount }])),
        new Map([[fresh, { company: name, roundKey: "B", amount: "3亿元" }],
          [today, { company: relative, roundKey: "B", amount: "2亿元" }],
          [affirmed, { company: legal, roundKey: "C", amount: "1亿元" }]]));
    });
  }
});

test("a disclosure reference retains its named issuer and the same clause's time", async () => {
  const day = "2025-10-24";
  const at = day + "T05:00:00Z";
  for (const title of [
    "旧轮融资取消；榆溪材料上周披露：其已完成2亿元B轮融资",
    "旧轮融资取消；峦谷材料于2024年6月披露 : 该公司已完成2亿元B轮融资",
    "旧轮融资取消；今日披露：其已完成2亿元B轮融资",
    "旧轮融资取消；烟岭材料上周披露其已完成2亿元B轮融资",
    "旧轮融资取消；涧洲材料于2024年6月披露该公司已完成2亿元B轮融资",
    "旧轮融资取消；鹭杉材料10月23日披露：该公司已完成2亿元B轮融资",
  ]) await publish(title, at);
  const same = await publish("旧轮融资取消；梨湾材料今日披露：其已完成2亿元B轮融资", at);
  const control = await publish("旧轮融资取消；石屿技术今日披露：完成3亿元C轮融资", at);
  const noColon = await publish("旧轮融资取消；白垣材料今日披露其已完成2亿元B轮融资", at);
  const named = await publish("旧轮融资取消；白瓷材料今日披露：该公司已完成2亿元B轮融资", at);
  const dated = await publish("旧轮融资取消；林绡材料10月24日披露：该公司已完成2亿元B轮融资", at);
  await rebuildFundingRounds();
  const answer = await window("daily?key=" + day);
  assert.deepEqual(answer.rumours, []);
  assert.deepEqual(new Map(answer.rows.map(({ id, company, roundKey, amount }) => [id, { company, roundKey, amount }])),
    new Map([[same, { company: "梨湾材料", roundKey: "B", amount: "2亿元" }],
      [control, { company: "石屿技术", roundKey: "C", amount: "3亿元" }],
      [noColon, { company: "白垣材料", roundKey: "B", amount: "2亿元" }],
      [named, { company: "白瓷材料", roundKey: "B", amount: "2亿元" }],
      [dated, { company: "林绡材料", roundKey: "B", amount: "2亿元" }]]));
});

test("a completed disclosure reference retains a full legal issuer and its stated fields", async () => {
  const day = "2025-10-26";
  const at = day + "T05:00:00Z";
  for (const timing of ["上周", "于2024年6月", "上周刚刚", "于2025年10月25日当天"]) {
    await publish(`旧轮融资取消；白槿（苏州）控股有限公司${timing}披露：该公司已完成2亿元B轮融资`,
      at, 0, "本轮由东崖控股领投。");
  }
  const expected = new Map();
  for (const [issuer, timing] of [
    ["青槿（苏州）控股有限公司", "今日"],
    ["青槿（无锡）控股有限公司", "于2025年10月26日"],
    ["青槿材料", "今日"],
    ["青淮（苏州）控股有限公司", "刚刚"],
    ["青漾（苏州）控股有限公司", "当日"],
    ["刚刚新材有限公司", "刚刚"],
    ["青棠（苏州）控股有限公司", "于2025年10月26日当天"],
    ["青棠（无锡）控股有限公司", "在2025年10月26日当日正式"],
    ["青棠（嘉兴）控股有限公司", "于2025年10月26日同日"],
  ]) {
    const id = await publish(`旧轮融资取消；${issuer}${timing}披露：该公司已完成2亿元B轮融资`, at, 0, "本轮由松泽控股领投。");
    expected.set(id, { company: issuer.normalize("NFKC"), roundKey: "B", amount: "2亿元", investors: ["松泽控股"], members: [id] });
  }
  await rebuildFundingRounds();

  const members = await sql<{ primary: string; article: string }[]>`
    SELECT r.primary_article_id AS primary, m.article_id AS article FROM funding_rounds r
    JOIN funding_round_articles m ON m.round_id = r.id WHERE r.primary_article_id = ANY(${[...expected.keys()]})`;
  const answer = await window("daily?key=" + day);
  assert.deepEqual(answer.rumours, []);
  assert.deepEqual(new Map(answer.rows.map(({ id, company, roundKey, amount, investors }) => [id,
    { company, roundKey, amount, investors, members: members.filter((row) => row.primary === id).map((row) => row.article) }])), expected);
});

test("planning words inside an evidenced quoted issuer do not hedge its completed financing", async () => {
  const day = "2026-02-01";
  const plain = await publish("创业公司“千帆计划”完成2亿元A轮融资", day + "T01:00:00Z");
  const corner = await publish("「远景准备」完成3亿元B轮融资", day + "T02:00:00Z");
  const ascii = await publish('"星桥计划"完成4亿元C轮融资', day + "T03:00:00Z");
  const pending = await publish("创业公司“千帆计划”拟完成2亿元A轮融资", day + "T04:00:00Z");
  const description = await publish("“中国版星舰”星帆航天计划完成B轮融资", day + "T05:00:00Z");
  const investment = await publish("“拟引入国资”宣布完成A轮融资", day + "T06:00:00Z");
  await rebuildFundingRounds();
  const answer = await window(`daily?key=${day}`);
  assert.deepEqual(new Map(answer.rows.map(({ id, company, roundKey }) => [id, [company, roundKey]])), new Map([
    [plain, ["千帆计划", "A"]], [corner, ["远景准备", "B"]], [ascii, ["星桥计划", "C"]],
  ]));
  assert.deepEqual(new Set(answer.rumours.map(({ id }) => id)), new Set([pending, description, investment]));
});

test("cancelled placements remain negative when another clause describes future operations", async () => {
  const day = "2026-02-02";
  const cancelled = [
    "海岑股份终止2026年度定增，拟建设研发基地",
    "云榭材料：拟终止向特定对象发行A股股票并撤回申请文件",
    "松渡环保撤回筹备近两年的3亿元定增申请",
    "竹洲科技终止定增事项 拟1亿元投建生产基地",
    "砚岭科技关于终止公司2026年度向不特定对象发行可转换公司债券的公告",
    "岚滩汽车30亿元融资暂遭搁置",
  ];
  const before = (await rebuildFundingRounds()).skipped["负面进展"] ?? 0;
  for (const title of cancelled) await publish(title, day + "T01:00:00Z");
  const confirmed = await publish("叶岬科技完成A轮融资，取消旧生产线建设计划", day + "T02:00:00Z");
  const laterConfirmed = await publish("鹿湾科技终止定增，鹿湾科技完成2亿元B轮融资", day + "T03:00:00Z");
  const pending = await publish("砾湖科技拟完成A轮融资，终止旧产品研发", day + "T04:00:00Z");
  const plannedPlacement = await publish("雪屿股份拟发行可转债融资", day + "T05:00:00Z");
  const { skipped } = await rebuildFundingRounds();
  assert.equal(skipped["负面进展"], before + cancelled.length);
  const answer = await window(`daily?key=${day}`);
  assert.deepEqual(new Set(answer.rows.map(({ id }) => id)), new Set([confirmed, laterConfirmed]));
  assert.deepEqual(new Set(answer.rumours.map(({ id }) => id)), new Set([pending, plannedPlacement]));
});

test("a terminated fundraising plan remains negative across intervening issuer description", async () => {
  const day = "2026-02-05";
  const negative = [
    "3.5亿元定增突踩刹车 “工业互联”概念股星岬材料终止“补血”计划",
    "3亿元定增方案调整 星岬材料取消补血计划",
    "青峡科技融资进展受关注 公司终止「补血」计划",
    "星岬材料终止旧生产线项目融资，拟建设新工厂",
  ];
  const before = (await rebuildFundingRounds()).skipped["负面进展"] ?? 0;
  for (const title of negative) await publish(title, day + "T01:00:00Z");
  const factory = await publish("星浦科技拟完成B轮融资，终止旧生产线计划", day + "T02:00:00Z");
  const brake = await publish("星浦科技生产线踩刹车，拟完成B轮融资", day + "T03:00:00Z");
  const distinct = await publish("松峡科技完成A轮融资，终止下一轮B轮补血计划", day + "T04:00:00Z");
  const future = await publish("松峡科技终止补血计划，竹岬科技拟完成B轮融资", day + "T05:00:00Z");
  const unrelated = await publish("叶峡科技3亿元定增支持生产改造 终止旧生产线计划，拟完成B轮融资", day + "T06:00:00Z");
  const { skipped } = await rebuildFundingRounds();
  assert.equal(skipped["负面进展"], before + negative.length);
  const answer = await window(`daily?key=${day}`);
  assert.deepEqual(answer.rows.map(({ id }) => id), [distinct]);
  assert.equal(answer.rows[0]?.roundKey, "A");
  assert.deepEqual(new Set(answer.rumours.map(({ id }) => id)), new Set([factory, brake, future, unrelated]));
});

test("ongoing fundraising is not completion evidence and a company-ending 正 remains an issuer character", async () => {
  const day = "2026-02-09";
  const pendingTitles = [
    "松港科技正融资20亿美元 计划年底前IPO",
    "竹湖科技正在进行融资，资金规模约2亿元",
    "柏河科技正进行融资",
    "叶洲科技正在融资，计划用于研发",
    "岚屿科技正募资2亿元",
    "远正正融资2亿元",
    "Cedar正融资20亿美元，松峦科技已完成A轮融资",
    "柏洲科技正融资B轮，但此前已完成A轮融资",
    "榆湖科技融资进行中",
  ];
  const pendingIds: string[] = [];
  for (const title of pendingTitles) pendingIds.push(await publish(title, day + "T01:00:00Z"));
  const completedTitles = [
    "桦林科技已完成A轮融资，正推进产线扩建",
    "枫洲科技完成B轮融资，正在进行研发投入",
    "长正完成2亿元A轮融资",
    "星岩科技完成A轮融资，竹川科技正融资B轮",
    "远正融资已完成交割",
    "榆正融资2亿元已完成交割",
  ];
  const completedIds: string[] = [];
  for (const title of completedTitles) completedIds.push(await publish(title, day + "T02:00:00Z"));
  await rebuildFundingRounds();
  const answer = await window(`daily?key=${day}`);
  assert.deepEqual(new Set(answer.rumours.map(({ id }) => id)), new Set(pendingIds));
  assert.deepEqual(new Set(answer.rows.map(({ id }) => id)), new Set(completedIds));
  const companies = new Map(answer.rows.map(({ id, company }) => [id, company]));
  assert.equal(companies.get(completedIds[2]!), "长正");
  assert.equal(companies.get(completedIds[4]!), "远正");
  assert.equal(companies.get(completedIds[5]!), "榆正");
});
