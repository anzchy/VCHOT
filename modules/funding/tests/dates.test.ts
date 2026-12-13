// Funding disclosure dates (#69): source dates, dates the text states, operator evidence, conflicts held for review,
// and the before/after counts of every affected Beijing day, ISO week and month.
import { tag } from "../../../tests/setup.ts";
import assert from "node:assert/strict";
import { after, test, type TestContext } from "node:test";
import { overrideFields, setVisibility } from "@aihot/backend/admin/content";
import { upsertMaterial } from "@aihot/backend/content/materials";
import { closeDb, sql } from "@aihot/backend/db";
import { stopBoss } from "@aihot/backend/jobs/queue";
import { installModules } from "@aihot/backend/modules";
import { publishArticle } from "@aihot/backend/publication/publish";
import { buildApp } from "../../../apps/api/src/app.ts";
import funding from "../server.ts";
import { rebuildFundingRounds } from "../backend/rounds.ts";
import { recordFundingDateReview } from "../backend/date-reviews.ts";
import { readFundingCollectionOutcomes } from "../backend/collection-outcomes.ts";
import { statedFinancingDate } from "../backend/dates.ts";
import type { FundingWindow } from "../contract.ts";

installModules([funding]);
const app = await buildApp();
after(async () => {
  await app.close();
  await stopBoss();
  await closeDb();
});

const NOW = new Date("2026-12-13T04:00:00Z");

async function read(path: string): Promise<FundingWindow> {
  const response = await app.inject({ method: "GET", url: `/api/funding/${path}` });
  assert.equal(response.statusCode, 200, `${path}: ${response.body}`);
  return response.json<FundingWindow>();
}

async function reporter(t: TestContext, name = "日期测试源") {
  const T = tag();
  const source = `test-funding-dates-${T}`;
  await sql`INSERT INTO sources (id, name, kind, tier, participation_mode, next_fetch_at)
            VALUES (${source}, ${name}, 'rss', 'T2', 'editorial', '2100-01-01')`;
  t.after(async () => { await sql`UPDATE sources SET participation_mode = 'isolated' WHERE id = ${source}`; });
  let n = 0;
  return async (title: string, publishedAt: string, summary = "虚构摘要", { discoveredAt = publishedAt, publicationTime }: { discoveredAt?: string; publicationTime?: string } = {}) => {
    const { articleId } = await upsertMaterial({
      sourceId: source, url: `https://example.com/funding-dates-${T}-${n++}`, title, publicationTime,
      bodyText: "正文", bodyStatus: "ok", via: "fetch", publishedAt: new Date(publishedAt), discoveredAt: new Date(discoveredAt),
    });
    await sql`INSERT INTO analyses (article_id, input_revision, origin, relevance, category, title_zh, summary_zh, score, selected)
              VALUES (${articleId}, 1, 'rule', 'pass', 'funding', ${title}, ${summary}, 60, false)`;
    await publishArticle(articleId);
    return articleId;
  };
}

const adjustments = async () => (await sql<{ kind: string; window_key: string; before_count: number; after_count: number }[]>`
  SELECT kind, window_key, before_count, after_count FROM funding_window_adjustments ORDER BY id`)
  .map(({ kind, window_key, before_count, after_count }) => `${kind} ${window_key} ${before_count}->${after_count}`);
const clearAdjustments = () => sql`DELETE FROM funding_window_adjustments`;
const ids = (rows: Array<{ id: string }>) => rows.map(({ id }) => id);

test("stated financing dates come only from a clause that dates this round's financing", () => {
  assert.deepEqual(statedFinancingDate("澄岭科技宣布完成1亿美元C轮融资", "澄岭科技于2016年3月7日宣布完成1亿美元C轮融资，由两家人民币基金领投。", "C", "澄岭科技"),
    { on: "2016-03-07", precision: "day", kind: "disclosed" });
  assert.deepEqual(statedFinancingDate("澄岭科技完成C轮融资", "2016年3月，澄岭科技完成C轮融资。", "C", "澄岭科技"), { on: "2016-03", precision: "month", kind: "completed" });
  assert.deepEqual(statedFinancingDate("澄岭科技完成C轮融资", "澄岭科技已于2016-03-07完成C轮融资。", "C", "澄岭科技"), { on: "2016-03-07", precision: "day", kind: "completed" });
  assert.deepEqual(statedFinancingDate("海山科技完成C轮融资", "海山科技于2024年2月29日完成C轮融资。", "C", "海山科技"), { on: "2024-02-29", precision: "day", kind: "completed" });
  // Founding years, earlier rounds, look-backs and other rounds are not this round's date.
  assert.equal(statedFinancingDate("澄岭科技完成C轮融资", "澄岭科技成立于2016年，近日完成1亿美元C轮融资。", "C", "澄岭科技"), null);
  assert.equal(statedFinancingDate("澄岭科技完成C轮融资", "澄岭科技2018年完成A轮融资。", "C", "澄岭科技"), null);
  assert.equal(statedFinancingDate("澄岭科技完成C轮融资", "此前，澄岭科技曾于2016年完成C轮融资。", "C", "澄岭科技"), null);
  assert.equal(statedFinancingDate("澄岭科技完成C轮融资", "2016年营收增长三倍，本轮融资用于研发。", "C", "澄岭科技"), null);
  assert.equal(statedFinancingDate("澄岭科技完成新一轮融资", "该公司定位为企业级基础云服务商，融资信息于 2026-12-11 披露。", "未标注", "澄岭科技"), null);
  // A date of the project the money goes to, or of someone else's product, is not the financing's date.
  assert.equal(statedFinancingDate("海山科技完成C轮融资，资金用于2016年启动的项目", "", "C", "海山科技"), null);
  assert.equal(statedFinancingDate("合作方于2014年推出首款产品，海山科技完成C轮融资", "", "C", "合作方"), null);
  assert.equal(statedFinancingDate("海山科技完成C轮融资", "海山科技完成C轮融资，用于2016年立项的产线。", "C", "海山科技"), null);
  assert.equal(statedFinancingDate("海山科技完成C轮融资", "海山科技完成C轮融资，行业自2015年起快速增长。", "C", "海山科技"), null);
  assert.equal(statedFinancingDate("海山科技完成C轮融资", "海山科技2016年推出的平台完成C轮融资。", "C", "海山科技"), null);
  // A date that is not on the calendar is no date: it is not read at a coarser precision either.
  assert.equal(statedFinancingDate("海山科技于2019年2月30日完成C轮融资", "", "C", "海山科技"), null);
  assert.equal(statedFinancingDate("海山科技于2023-13-40完成C轮融资", "", "C", "海山科技"), null);
  assert.equal(statedFinancingDate("海山科技于2023年13月完成C轮融资", "", "C", "海山科技"), null);
  assert.equal(statedFinancingDate("海山科技于2023年2月29日完成C轮融资", "", "C", "海山科技"), null);
  // A date belongs to the company the report is about: another company's same round, or an unnamed subject that
  // cannot be tied to it, gives no date.
  assert.equal(statedFinancingDate("海山科技完成C轮融资", "海山科技完成C轮融资。竞争对手青川科技于2017年宣布完成C轮融资。", "C", "海山科技"), null);
  assert.equal(statedFinancingDate("海山科技完成C轮融资", "青川科技于2017年宣布完成C轮融资，海山科技完成C轮融资。", "C", "海山科技"), null);
  assert.equal(statedFinancingDate("海山科技完成C轮融资", "行业里，该公司于2017年宣布完成C轮融资。", "C", "海山科技"), null);
  assert.deepEqual(statedFinancingDate("海山科技完成C轮融资", "海山科技成立于2010年，于2017年宣布完成C轮融资。", "C", "海山科技"),
    { on: "2017", precision: "year", kind: "disclosed" });
  // An explicit first disclosure of the same deal outranks its completion date.
  assert.deepEqual(statedFinancingDate("墨云科技完成C轮融资", "墨云科技于2023年完成C轮融资，该轮于2023年5月1日首次披露。", "C", "墨云科技"),
    { on: "2023-05-01", precision: "day", kind: "disclosed" });
  assert.deepEqual(statedFinancingDate("新雪科技完成C轮融资", "新雪科技于2023年完成C轮融资，直到今天才首次披露。", "C", "新雪科技"),
    { on: "2023", precision: "year", kind: "completed" });
  // 「该轮」 refers to a deal only after this company's deal; after another company's it gives nothing.
  assert.equal(statedFinancingDate("墨云科技完成C轮融资", "青川科技于2023年完成C轮融资，该轮于2023年5月1日首次披露。", "C", "墨云科技"), null);
  assert.equal(statedFinancingDate("墨云科技完成C轮融资", "该轮于2023年5月1日首次披露。", "C", "墨云科技"), null);
  // 「该轮」 refers to the nearest deal: once a clause switches to another company, another round, a look-back or
  // anything that cannot be tied to this deal, the reference no longer reaches this company's round.
  const own = (summary: string) => statedFinancingDate("海山科技完成C轮融资", summary, "C", "海山科技");
  assert.equal(own("海山科技完成C轮融资，竞争对手青川科技于2017年完成C轮融资，该轮于2017年5月1日首次披露。"), null);
  assert.equal(own("海山科技完成C轮融资，海山科技于2017年完成B轮融资，该轮于2017年5月1日首次披露。"), null);
  assert.equal(own("海山科技完成C轮融资，此前曾获B轮投资，该轮于2017年5月1日首次披露。"), null);
  assert.equal(own("海山科技完成C轮融资，青川科技则专注芯片，该轮于2017年5月1日首次披露。"), null);
  assert.equal(own("海山科技完成C轮融资，海山科技此前估值较低，该轮于2017年5月1日首次披露。"), null);
  assert.equal(own("海山科技完成C轮融资，海山科技2016年推出首款产品，该轮于2017年5月1日首次披露。"), null);
  // The same deal referred to directly, or after clauses that only describe this deal, keeps its disclosure date.
  assert.deepEqual(own("海山科技完成C轮融资，该轮于2017年5月1日首次披露。"), { on: "2017-05-01", precision: "day", kind: "disclosed" });
  assert.deepEqual(own("海山科技完成C轮融资，本轮由两家人民币基金领投，资金将用于产品研发，该公司表示将扩大产能，该轮于2017年5月1日首次披露。"),
    { on: "2017-05-01", precision: "day", kind: "disclosed" });
});

test("the QingCloud reprint: operator evidence holds it for review, then marks it historical, without retracting the report", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: NOW });
  const report = await reporter(t, "Koocool 投融资事件");
  const old = await report("青云QingCloud 宣布完成 1 亿美元 C 轮融资", "2026-12-10T16:00:00Z",
    "青云QingCloud 宣布完成 1 亿美元 C 轮融资，本轮由两家人民币基金领投，蓝驰创投跟投。该公司定位为企业级基础云服务商，融资信息于 2026-12-11 披露。",
    { publicationTime: "2026-12-11", discoveredAt: "2026-12-11T13:03:00Z" });
  const fresh = await report("岚岫科技完成数千万元A轮融资", "2026-12-11T03:00:00Z");
  await rebuildFundingRounds();
  await clearAdjustments();

  const before = await read("daily?key=2026-12-11");
  assert.deepEqual(ids(before.rows).sort(), [old, fresh].sort());
  const qing = before.rows.find((row) => row.id === old)!;
  // A source that gives only a day shows only a day, and every date keeps its source and precision.
  assert.equal(qing.dateOnly, true);
  assert.equal(qing.dateStatus, "current");
  assert.deepEqual(qing.dates, {
    discoveredAt: "2026-12-11T13:03:00.000Z",
    sourcePublishedAt: "2026-12-10T16:00:00.000Z",
    sourcePrecision: "day",
    stated: null,
    firstCredible: { on: "2026-12-11", precision: "day", basis: "source", articleId: old },
    conflicts: [],
  });

  // One upstream date never decides the fact: the evidence must name its own source and date.
  await assert.rejects(recordFundingDateReview({ articleId: old, verdict: "historical", reason: "疑似旧闻" }, "test"), /证据/);
  await recordFundingDateReview({
    articleId: old, verdict: "pending", reason: "2016 年公告披露同一轮次、金额和投资方",
    evidenceUrl: "https://www.prnasia.com/story/144024-1.shtml", evidenceOn: "2016-03-07",
  }, "test");
  await rebuildFundingRounds();
  const held = await read("daily?key=2026-12-11");
  assert.deepEqual(ids(held.rows), [fresh]);
  assert.equal(held.count, 1);
  assert.deepEqual(ids(held.pending), [old]);
  assert.equal(held.pending[0]!.dateStatus, "pending");
  assert.deepEqual(held.pending[0]!.dates.conflicts, [{
    reason: "evidence_earlier", articleId: old, on: "2016-03-07", precision: "day", url: "https://www.prnasia.com/story/144024-1.shtml",
  }]);
  assert.equal((await read("weekly?key=2026-W50")).count, 1);
  assert.equal((await read("monthly?key=2026-12")).count, 1);
  assert.deepEqual(await adjustments(), ["daily 2026-12-11 2->1", "weekly 2026-W50 2->1", "monthly 2026-12 2->1"]);
  // Collection reconciliation counts only the current round and names why the held report is not counted.
  const outcomes = await readFundingCollectionOutcomes("2026-12-11", [old, fresh], new Date());
  assert.deepEqual(outcomes.rounds.map((round) => round.articleIds), [[fresh]]);
  assert.equal(outcomes.articles[old]!.reason, "date-pending");
  // The report itself stays public in the feed.
  assert.equal((await sql`SELECT visibility FROM publications WHERE article_id = ${old}`)[0]!.visibility, "public");

  await recordFundingDateReview({
    articleId: old, verdict: "historical", reason: "已核实为 2016 年旧闻转载",
    evidenceUrl: "https://www.prnasia.com/story/144024-1.shtml", evidenceOn: "2016-03-07",
  }, "test");
  await rebuildFundingRounds();
  await rebuildFundingRounds();
  const resolved = await read("daily?key=2026-12-11");
  assert.deepEqual(ids(resolved.rows), [fresh]);
  assert.deepEqual(resolved.pending, []);
  assert.deepEqual(await adjustments(), ["daily 2026-12-11 2->1", "weekly 2026-W50 2->1", "monthly 2026-12 2->1"], "no change, no adjustment");
  assert.equal((await readFundingCollectionOutcomes("2026-12-11", [old], new Date())).articles[old]!.reason, "旧闻");
  const [state] = await sql<{ last_success: { skipped: Record<string, number> } }[]>`SELECT last_success FROM funding_rebuild_state`;
  assert.equal(state!.last_success.skipped["旧闻"], 1);
  const audit = await sql`SELECT action FROM audit_log WHERE subject = ${`content:${old}`} AND action = 'funding.date-review'`;
  assert.equal(audit.length, 2);
});

test("an explicit earlier announcement is held for review however recent; a completion date, project date or founding year is only recorded or ignored", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: NOW });
  const report = await reporter(t);
  const recap = await report("澄岭科技宣布完成1亿美元C轮融资", "2026-12-11T02:00:00Z",
    "澄岭科技于2016年3月7日宣布完成1亿美元C轮融资，由两家人民币基金领投。");
  const late = await report("湖汀科技披露完成B轮融资", "2026-12-11T03:00:00Z", "湖汀科技已于2026年2月完成B轮融资，近日对外披露。");
  const history = await report("溪岸科技完成C轮融资", "2026-12-11T04:00:00Z", "溪岸科技成立于2016年，此前于2018年完成A轮融资。");
  // An explicit earlier announcement conflicts however recent; an old completion first disclosed now does not.
  const announced = await report("海山科技宣布完成C轮融资", "2026-12-11T06:00:00Z", "海山科技于2026年10月9日宣布完成C轮融资。");
  const completedLong = await report("汐屿科技披露C轮融资", "2026-12-11T07:00:00Z", "汐屿科技于2019年完成C轮融资，此前未对外披露。");
  const project = await report("海岳科技完成C轮融资，资金用于2016年启动的项目", "2026-12-11T08:00:00Z");
  await rebuildFundingRounds();
  const day = await read("daily?key=2026-12-11");
  assert.deepEqual(ids(day.rows).sort(), [late, history, completedLong, project].sort());
  assert.deepEqual(ids(day.pending).sort(), [recap, announced].sort());
  const held = (id: string) => day.pending.find((row) => row.id === id)!;
  assert.deepEqual(held(recap).dates.stated, { on: "2016-03-07", precision: "day", kind: "disclosed", articleId: recap });
  assert.deepEqual(held(recap).dates.conflicts, [{ reason: "stated_earlier", articleId: recap, on: "2016-03-07", precision: "day" }]);
  assert.deepEqual(held(announced).dates.conflicts, [{ reason: "stated_earlier", articleId: announced, on: "2026-10-09", precision: "day" }]);
  assert.deepEqual(day.rows.find((row) => row.id === late)!.dates.stated, { on: "2026-02", precision: "month", kind: "completed", articleId: late });
  assert.deepEqual(day.rows.find((row) => row.id === completedLong)!.dates.stated, { on: "2019", precision: "year", kind: "completed", articleId: completedLong });
  assert.equal(day.rows.find((row) => row.id === history)!.dates.stated, null);
  assert.equal(day.rows.find((row) => row.id === project)!.dates.stated, null);

  // An operator who checks the source can count it as a current disclosure.
  await recordFundingDateReview({ articleId: recap, verdict: "current", reason: "原文日期是笔误，已与公司公告核对" }, "test");
  await rebuildFundingRounds();
  assert.deepEqual(ids((await read("daily?key=2026-12-11")).rows).sort(), [recap, late, history, completedLong, project].sort());
});

test("the same company's same labelled round over a year later is a reprint, while the same amount in another round and a real supplement count", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: NOW });
  const report = await reporter(t);
  const first = await report("汀澜科技完成1亿美元C轮融资", "2025-12-08T02:00:00Z");
  const tail = await report("汀澜科技完成1亿美元C轮融资", "2026-03-02T02:00:00Z");
  const reprint = await report("汀澜科技完成1亿美元C轮融资", "2026-12-11T02:00:00Z");
  const another = await report("汀澜科技完成1亿美元D轮融资", "2026-12-11T05:00:00Z");
  // Day 31 of an ordinary deal: a separate counted row, not a reprint (ADR-0003).
  const dayOne = await report("溪桥科技完成B轮融资", "2026-11-01T02:00:00Z");
  const dayThirtyOne = await report("溪桥科技完成B轮融资", "2026-12-02T02:00:00Z");
  const supplemented = await report("屿川科技完成A轮融资", "2026-12-01T02:00:00Z");
  const supplement = await report("屿川科技完成2亿元A轮融资", "2026-12-10T02:00:00Z", "本轮由红杉中国领投。");
  await rebuildFundingRounds();
  await clearAdjustments();

  const december = await read("monthly?key=2026-12");
  assert.deepEqual(ids(december.rows).sort(), [another, supplemented, dayThirtyOne].sort());
  assert.equal(december.count, 3);
  assert.deepEqual(ids((await read("monthly?key=2026-11")).rows), [dayOne]);
  assert.deepEqual(ids(december.pending), [reprint]);
  assert.deepEqual(december.pending[0]!.dates.conflicts, [{
    reason: "same_round_earlier", articleId: reprint, earlierArticleId: first, earlierOn: "2025-12-08",
  }]);
  // A tail report beyond the 30-day window but within the year stays its own counted row (ADR-0003).
  assert.deepEqual(ids((await read("monthly?key=2026-03")).rows), [tail]);
  const row = december.rows.find((r) => r.id === supplemented)!;
  assert.equal(row.supplementedOn, "2026-12-10");
  assert.equal(row.dates.conflicts.length, 0);
  assert.ok(row.publishers.length >= 1 && supplement);
  assert.deepEqual(ids((await read("monthly?key=2025-12")).rows), [first]);

  // Withdrawing the earlier report removes the evidence: the later one counts, and both months are recorded.
  await setVisibility(first, { visibility: "withdrawn", reason: "撤回", version: 0 }, "test");
  // Until the rebuild, the held row is not served with the withdrawn report's id and date as its evidence.
  const stale = await read("daily?key=2026-12-11");
  assert.ok(!JSON.stringify(stale).includes(first), "no withdrawn evidence id");
  assert.deepEqual(ids(stale.rows), [another]);
  assert.deepEqual(stale.pending, []);
  assert.equal(stale.count, 1);
  await rebuildFundingRounds();
  const rebuilt = await read("daily?key=2026-12-11");
  assert.deepEqual(ids(rebuilt.rows).sort(), [reprint, another].sort());
  assert.equal(rebuilt.count, 2);
  assert.deepEqual(await adjustments(), [
    "daily 2025-12-08 1->0", "daily 2026-12-11 1->2", "weekly 2025-W50 1->0", "weekly 2026-W50 1->2", "monthly 2025-12 1->0", "monthly 2026-12 3->4",
  ]);
  await rebuildFundingRounds();
  assert.equal((await adjustments()).length, 6, "a repeated rebuild records nothing");
});

test("a late collection lands on its source date's day, week and month; a day-precise correction moves it and never shows a time", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: NOW });
  const report = await reporter(t);
  await rebuildFundingRounds();
  await clearAdjustments();
  // Published on Monday 30 November (Beijing), collected in December.
  const late = await report("渚清科技完成Pre-A轮融资", "2026-11-30T02:00:00Z", "虚构摘要", { discoveredAt: "2026-12-02T02:00:00Z" });
  await rebuildFundingRounds();
  assert.deepEqual(ids((await read("monthly?key=2026-11")).rows), [late]);
  assert.deepEqual(await adjustments(), ["daily 2026-11-30 0->1", "weekly 2026-W49 0->1", "monthly 2026-11 0->1"]);

  await clearAdjustments();
  const moved = await report("沐汐科技完成A轮融资", "2026-12-01T02:30:00Z");
  await rebuildFundingRounds();
  await clearAdjustments();
  await assert.rejects(recordFundingDateReview({ articleId: moved, verdict: "corrected", reason: "公司公告", evidenceUrl: "https://example.com/notice", evidenceOn: "2026-11" }, "test"), /日/);
  await recordFundingDateReview({ articleId: moved, verdict: "corrected", reason: "公司公告日为 11 月 28 日", evidenceUrl: "https://example.com/notice", evidenceOn: "2026-11-28" }, "test");
  await rebuildFundingRounds();
  const november = await read("daily?key=2026-11-28");
  assert.deepEqual(ids(november.rows), [moved]);
  const row = november.rows[0]!;
  assert.equal(row.disclosedOn, "2026-11-28");
  assert.equal(row.dateOnly, true);
  assert.deepEqual(row.dates.firstCredible, { on: "2026-11-28", precision: "day", basis: "evidence", articleId: moved });
  assert.equal(row.dates.sourcePublishedAt, "2026-12-01T02:30:00.000Z");
  assert.equal(row.dates.sourcePrecision, "minute");
  assert.deepEqual(await adjustments(), [
    "daily 2026-11-28 0->1", "daily 2026-12-01 1->0", "weekly 2026-W48 0->1", "weekly 2026-W49 2->1", "monthly 2026-11 1->2", "monthly 2026-12 1->0",
  ]);
});

test("a verdict binds to the report version it was given on: a revised report is held again, with the audit kept", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: NOW });
  const report = await reporter(t);
  const id = await report("砚川科技宣布完成C轮融资", "2026-12-11T02:00:00Z");
  const other = await report("砚湖科技完成A轮融资", "2026-12-11T03:00:00Z");
  await recordFundingDateReview({
    articleId: id, verdict: "historical", reason: "2018 年公告", evidenceUrl: "https://example.com/2018", evidenceOn: "2018-05-02",
  }, "test");
  await rebuildFundingRounds();
  const excluded = await read("daily?key=2026-12-11");
  assert.deepEqual(ids(excluded.rows), [other]);
  assert.deepEqual(excluded.pending, []);

  // The report is corrected to another round: the old verdict no longer describes it.
  await overrideFields(id, { fields: { title: "砚川科技宣布完成D轮融资" }, version: 0, reason: "更正轮次" }, "test");
  await rebuildFundingRounds();
  const revised = await read("daily?key=2026-12-11");
  assert.deepEqual(ids(revised.rows), [other]);
  assert.equal(revised.count, 1);
  assert.deepEqual(ids(revised.pending), [id]);
  assert.deepEqual(revised.pending[0]!.dates.conflicts, [{ reason: "review_stale", articleId: id, verdict: "historical" }]);
  assert.equal((await readFundingCollectionOutcomes("2026-12-11", [id], new Date())).articles[id]!.reason, "date-pending");
  assert.equal((await sql`SELECT count(*)::int AS n FROM audit_log WHERE subject = ${`content:${id}`} AND action = 'funding.date-review'`)[0]!.n, 1);

  // A verdict on the current version applies again.
  await recordFundingDateReview({ articleId: id, verdict: "current", reason: "更正后的 D 轮是新披露" }, "test");
  await rebuildFundingRounds();
  const settled = await read("daily?key=2026-12-11");
  assert.deepEqual(ids(settled.rows).sort(), [id, other].sort());
  assert.equal(settled.count, 2);
  assert.equal((await sql`SELECT count(*)::int AS n FROM audit_log WHERE subject = ${`content:${id}`} AND action = 'funding.date-review'`)[0]!.n, 2);
});

test("a date counts only for the company and deal it belongs to, and a stated first disclosure outranks a completion date", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: NOW });
  const report = await reporter(t);
  const at = "2026-12-11T04:00:00Z";
  const haishan = await report("海山科技完成C轮融资", at, "海山科技完成C轮融资。竞争对手青川科技于2017年宣布完成C轮融资。");
  const moyun = await report("墨云科技完成C轮融资", at, "墨云科技于2023年完成C轮融资，该轮于2023年5月1日首次披露。");
  const xinxue = await report("新雪科技完成C轮融资", at, "新雪科技于2023年完成C轮融资，直到今天才首次披露。");
  const shanhe = await report("山河科技完成C轮融资", at, "山河科技于2023年5月1日宣布完成C轮融资。");
  await rebuildFundingRounds();
  const membership = (rows: FundingWindow["rows"]) => rows
    .map(({ id, company, dateStatus, dates: { stated, conflicts, firstCredible } }) => ({ id, company, dateStatus, stated, conflicts, firstCredible: firstCredible.on }))
    .sort((a, b) => (a.company < b.company ? -1 : 1));
  for (const path of ["daily?key=2026-12-11", "weekly?key=2026-W50", "monthly?key=2026-12"]) {
    const window = await read(path);
    assert.equal(window.count, 2, path);
    assert.deepEqual(membership(window.rows), [
      { id: haishan, company: "海山科技", dateStatus: "current", stated: null, conflicts: [], firstCredible: "2026-12-11" },
      { id: xinxue, company: "新雪科技", dateStatus: "current", stated: { on: "2023", precision: "year", kind: "completed", articleId: xinxue }, conflicts: [], firstCredible: "2026-12-11" },
    ].sort((a, b) => (a.company < b.company ? -1 : 1)), path);
    assert.deepEqual(membership(window.pending), [
      { id: moyun, company: "墨云科技", dateStatus: "pending", stated: { on: "2023-05-01", precision: "day", kind: "disclosed", articleId: moyun },
        conflicts: [{ reason: "stated_earlier", articleId: moyun, on: "2023-05-01", precision: "day" }], firstCredible: "2026-12-11" },
      { id: shanhe, company: "山河科技", dateStatus: "pending", stated: { on: "2023-05-01", precision: "day", kind: "disclosed", articleId: shanhe },
        conflicts: [{ reason: "stated_earlier", articleId: shanhe, on: "2023-05-01", precision: "day" }], firstCredible: "2026-12-11" },
    ].sort((a, b) => (a.company < b.company ? -1 : 1)), path);
  }
});

test("「该轮」 dates only the nearest deal it can be tied to, not one after another company's or another round's", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: NOW });
  const report = await reporter(t);
  const at = "2026-12-11T04:00:00Z";
  const rival = await report("海山科技完成C轮融资", at, "海山科技完成C轮融资，竞争对手青川科技于2017年完成C轮融资，该轮于2017年5月1日首次披露。");
  const earlier = await report("云岭科技完成C轮融资", at, "云岭科技完成C轮融资，云岭科技于2017年完成B轮融资，该轮于2017年5月1日首次披露。");
  const direct = await report("墨云科技完成C轮融资", at, "墨云科技完成C轮融资，该轮于2017年5月1日首次披露。");
  const described = await report("山河科技完成C轮融资", at, "山河科技完成C轮融资，本轮由两家人民币基金领投，资金将用于产品研发，该轮于2017年5月1日首次披露。");
  await rebuildFundingRounds();
  const membership = (rows: FundingWindow["rows"]) => rows
    .map(({ id, company, dateStatus, dates: { stated, conflicts, firstCredible } }) => ({ id, company, dateStatus, stated, conflicts, firstCredible: firstCredible.on }))
    .sort((a, b) => (a.company < b.company ? -1 : 1));
  const held = (id: string, company: string) => ({
    id, company, dateStatus: "pending", stated: { on: "2017-05-01", precision: "day", kind: "disclosed", articleId: id },
    conflicts: [{ reason: "stated_earlier", articleId: id, on: "2017-05-01", precision: "day" }], firstCredible: "2026-12-11",
  });
  for (const path of ["daily?key=2026-12-11", "weekly?key=2026-W50", "monthly?key=2026-12"]) {
    const window = await read(path);
    assert.equal(window.count, 2, path);
    assert.deepEqual(membership(window.rows), [
      { id: rival, company: "海山科技", dateStatus: "current", stated: null, conflicts: [], firstCredible: "2026-12-11" },
      { id: earlier, company: "云岭科技", dateStatus: "current", stated: null, conflicts: [], firstCredible: "2026-12-11" },
    ].sort((a, b) => (a.company < b.company ? -1 : 1)), path);
    assert.deepEqual(membership(window.pending), [held(direct, "墨云科技"), held(described, "山河科技")]
      .sort((a, b) => (a.company < b.company ? -1 : 1)), path);
  }
});
