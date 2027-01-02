// Operators' corrections of funding rows (#72): field corrections, merges, splits and exclusions bound to the report
// they were given on; previews of the reports and day/week/month counts they change; audit, revocation, conflicts
// between operators; and what happens when the report changes, is withdrawn or its source no longer counts.
import { tag } from "../../../tests/setup.ts";
import assert from "node:assert/strict";
import { after, before, test, type TestContext } from "node:test";
import { overrideFields, setVisibility } from "@aihot/backend/admin/content";
import { config } from "@aihot/backend/config";
import { upsertMaterial } from "@aihot/backend/content/materials";
import { closeDb, sql } from "@aihot/backend/db";
import { stopBoss } from "@aihot/backend/jobs/queue";
import { fundingRounds, installModules } from "@aihot/backend/modules";
import { publishArticle } from "@aihot/backend/publication/publish";
import { ADMIN } from "@aihot/site";
import { buildApp } from "../../../apps/api/src/app.ts";
import funding from "../server.ts";
import { registerFundingCorrections } from "../api/corrections.ts";
import { rebuildFundingRounds } from "../backend/rounds.ts";
import { correctFundingRounds, type FundingCorrection } from "../backend/corrections.ts";
import { readFundingIdentityCandidates } from "../backend/identity.ts";
import { reportVersion } from "../backend/evidence.ts";
import type { FundingReport } from "../backend/merge.ts";
import type { FundingCorrectionPreview, FundingCorrectionProposal, FundingCorrectionsPage, FundingWindow } from "../contract.ts";

installModules([funding]);
const app = await buildApp();
// The admin API, which a site without admin pages does not mount.
if (!ADMIN) registerFundingCorrections(app);
const OPERATOR = `运营${tag()}`;
before(() => { config.devAdmin = { displayName: OPERATOR }; });
after(async () => {
  await app.close();
  await stopBoss();
  await closeDb();
});

const NOW = new Date("2026-12-13T04:00:00Z");
const EVIDENCE = { url: "https://example.com/announcement" };

async function read(path: string): Promise<FundingWindow> {
  const response = await app.inject({ method: "GET", url: `/api/funding/${path}` });
  assert.equal(response.statusCode, 200, `${path}: ${response.body}`);
  return response.json<FundingWindow>();
}

async function call(method: "GET" | "POST", url: string, payload?: unknown, headers: Record<string, string> = { "x-csrf-token": "dev" }) {
  return app.inject({ method, url, headers, ...(payload === undefined ? {} : { payload: payload as object }) });
}

async function preview(proposal: FundingCorrectionProposal): Promise<FundingCorrectionPreview> {
  const response = await call("POST", "/api/admin/funding/corrections/preview", proposal);
  assert.equal(response.statusCode, 200, response.body);
  return response.json();
}

/** Previews, submits with the preview's token and applies it as the queued rebuild would. */
async function correct(proposal: FundingCorrectionProposal) {
  const shown = await preview(proposal);
  const response = await call("POST", "/api/admin/funding/corrections", { proposal, token: shown.token });
  assert.equal(response.statusCode, 200, response.body);
  await rebuildFundingRounds(undefined, { pendingOnly: true });
  return { ...response.json<{ id: number | null }>(), preview: shown };
}

async function revoke(id: number, reason = "撤销测试") {
  return call("POST", `/api/admin/funding/corrections/${id}/revoke`, { reason });
}

async function page(q = ""): Promise<FundingCorrectionsPage> {
  const response = await call("GET", `/api/admin/funding/corrections?q=${encodeURIComponent(q)}`);
  assert.equal(response.statusCode, 200, response.body);
  return response.json();
}

async function reporter(t: TestContext, name = "纠错测试源") {
  const T = tag();
  const source = `test-funding-corrections-${T}`;
  await sql`INSERT INTO sources (id, name, kind, tier, participation_mode, next_fetch_at)
            VALUES (${source}, ${name}, 'rss', 'T2', 'editorial', '2100-01-01')`;
  t.after(async () => { await sql`UPDATE sources SET participation_mode = 'isolated' WHERE id = ${source}`; });
  let n = 0;
  const report = async (title: string, publishedAt: string, summary = "虚构摘要", tags: string[] = []) => {
    const { articleId } = await upsertMaterial({
      sourceId: source, url: `https://example.com/funding-corrections-${T}-${n++}`, title,
      bodyText: "正文", bodyStatus: "ok", via: "fetch", publishedAt: new Date(publishedAt), discoveredAt: new Date(publishedAt),
    });
    await sql`INSERT INTO analyses (article_id, input_revision, origin, relevance, category, title_zh, summary_zh, tags, score, selected)
              VALUES (${articleId}, 1, 'rule', 'pass', 'funding', ${title}, ${summary}, ${tags}, 60, false)`;
    await publishArticle(articleId);
    return articleId;
  };
  return Object.assign(report, { source });
}

const all = (window: FundingWindow) => [...window.rows, ...window.pending];
/** The row a report leads (a row is named by its first report). */
const rowOf = (window: FundingWindow, id: string) => all(window).find((row) => row.id === id);
/** Which of these reports lead a row on the day, with how many publishers it has. */
const led = async (day: string, ids: string[]) => all(await read(`daily?key=${day}`)).filter((row) => ids.includes(row.id)).map((row) => [row.id, row.publishers.length]);
/** Counted rounds of a day, week and month; a window before the first disclosure on record has none. */
async function counts(day: string, week: string, month: string) {
  return Promise.all([`daily?key=${day}`, `weekly?key=${week}`, `monthly?key=${month}`].map(async (path) => {
    const response = await app.inject({ method: "GET", url: `/api/funding/${path}` });
    return response.statusCode === 404 ? 0 : response.json<FundingWindow>().count;
  }));
}

test("field corrections bind to the report, show their reach before submission, outlast rebuilds and revoke cleanly", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: NOW });
  const report = await reporter(t);
  const id = await report("岚岫科技完成数千万元A轮融资，丰禾资本领投", "2026-12-11T02:00:00Z", "岚岫科技完成数千万元A轮融资，由丰禾资本领投。");
  await report("溪岸科技完成1亿元B轮融资", "2026-12-11T03:00:00Z");
  await rebuildFundingRounds();
  const parsed = rowOf(await read("daily?key=2026-12-11"), id)!;
  assert.equal(parsed.company, "岚岫科技");

  // Evidence is a public source or the report's own words; reasons and evidence are required.
  const company = { articleId: id, kind: "company", company: "岚岫智能", reason: "工商登记名为岚岫智能，见公告（2026）", evidence: EVIDENCE } as const;
  for (const bad of [{ ...company, reason: " " }, { ...company, evidence: {} }, { ...company, evidence: { quote: "报道里没有的话" } }, { ...company, evidence: { url: "ftp://x" } }]) {
    const response = await call("POST", "/api/admin/funding/corrections/preview", bad);
    assert.equal(response.statusCode, 400, JSON.stringify(bad));
  }
  assert.equal((await call("POST", "/api/admin/funding/corrections/preview", { ...company, evidence: { quote: "由丰禾资本领投" } })).statusCode, 200);

  // The preview names every report whose row changes, with the row before and after, and the counts it changes.
  const shown = await preview(company);
  assert.deepEqual(shown.affected.map(({ articleId, before: was, after: is }) => [articleId, was?.company, is?.company]), [[id, "岚岫科技", "岚岫智能"]]);
  assert.deepEqual(shown.windows, []);
  const tableBefore = await sql`SELECT company_name FROM funding_rounds WHERE primary_article_id = ${id}`;
  assert.equal(tableBefore[0]!.company_name, "岚岫科技", "a preview writes nothing");

  const named = await correct(company);
  assert.equal(rowOf(await read("daily?key=2026-12-11"), id)!.company, "岚岫智能");
  const [audited] = await sql`SELECT actor, reason, before, after FROM audit_log WHERE action = 'funding.correction' AND subject = ${`content:${id}`}`;
  assert.equal(audited!.actor, `dev:${OPERATOR}`);
  assert.equal(audited!.reason, "工商登记名为岚岫智能，见公告（2026）", "the reason as written");
  assert.equal(audited!.before.company, "岚岫科技");
  assert.deepEqual([audited!.after.value, audited!.after.evidence, audited!.after.revision], [{ company: "岚岫智能" }, EVIDENCE, 1]);
  // Stored against the report, not the derived row id the rebuild replaces.
  const [stored] = await sql`SELECT article_id, revision, subject FROM funding_corrections WHERE id = ${named.id}`;
  assert.deepEqual({ ...stored }, { article_id: id, revision: 1, subject: "岚岫科技" });

  await correct({ articleId: id, kind: "round", round: "B轮", reason: "公告为B轮", evidence: EVIDENCE });
  await correct({ articleId: id, kind: "amount", amount: "约5000万元", tier: "approximate", reason: "公告金额", evidence: EVIDENCE });
  await correct({ articleId: id, kind: "investors", investors: ["丰禾资本", "青松基金", "丰禾资本"], reason: "公告名单", evidence: EVIDENCE });
  // Manual and scheduled rebuilds both read the corrections again.
  await rebuildFundingRounds();
  await rebuildFundingRounds(undefined, { pendingOnly: true });
  const corrected = rowOf(await read("daily?key=2026-12-11"), id)!;
  assert.deepEqual([corrected.company, corrected.roundLabel, corrected.filterBucket, corrected.amount, corrected.amountTier, corrected.investors],
    ["岚岫智能", "B轮", "B轮", "约5000万元", "approximate", ["丰禾资本", "青松基金"]]);
  assert.equal((await read("daily?key=2026-12-11&round=B轮")).rows.length, 2);

  // A second correction of the same field replaces the first, which is revoked with a note of what replaced it.
  const renamed = await correct({ ...company, company: "岚岫智能科技" });
  const [replaced] = await sql`SELECT revoked_by, revoke_reason FROM funding_corrections WHERE id = ${named.id}`;
  assert.deepEqual({ ...replaced }, { revoked_by: `dev:${OPERATOR}`, revoke_reason: `被更正 #${renamed.id} 取代` });

  // Two operators: a preview made before another correction was recorded cannot be submitted.
  const stale = { ...company, company: "岚岫" };
  const late = await preview(stale);
  await correct({ articleId: id, kind: "amount", amount: "5000万元", tier: "exact", reason: "精确金额", evidence: EVIDENCE });
  const refused = await call("POST", "/api/admin/funding/corrections", { proposal: stale, token: late.token });
  assert.equal(refused.statusCode, 409);
  assert.match(refused.json().detail, /重新预览/);

  // The page lists the corrections with what the last rebuild did with them.
  const listed = await page("岚岫");
  assert.deepEqual(listed.rows.map((row) => row.primaryArticleId), [id]);
  assert.equal(listed.corrections.find((c) => c.id === renamed.id)!.state, "applied");
  assert.equal(listed.corrections.find((c) => c.id === named.id)!.state, "revoked");

  // Revoking puts back what the report says; a second revocation conflicts, an unknown one is not found.
  for (const c of (await page()).corrections.filter((c) => c.articleId === id && c.state === "applied")) assert.equal((await revoke(c.id)).statusCode, 200);
  assert.equal((await revoke(renamed.id!)).statusCode, 409);
  assert.equal((await revoke(987654321)).statusCode, 404);
  await rebuildFundingRounds(undefined, { pendingOnly: true });
  const restored = rowOf(await read("daily?key=2026-12-11"), id)!;
  assert.deepEqual([restored.company, restored.roundLabel, restored.amount, restored.investors], [parsed.company, parsed.roundLabel, parsed.amount, parsed.investors]);
  assert.ok((await sql`SELECT 1 FROM audit_log WHERE action = 'funding.correction-revoke' AND subject = ${`content:${id}`}`).length >= 4);
});

test("a correction never restores what its report no longer says: a revised report is held for review, a withdrawn or no longer counted one leaves nothing", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: NOW });
  const report = await reporter(t);
  const revised = await report("砚川科技完成数千万元C轮融资", "2026-12-10T02:00:00Z");
  const withdrawn = await report("汀兰科技完成数千万元A轮融资", "2026-12-10T03:00:00Z");
  const other = await reporter(t, "另一个来源");
  const restricted = await other("霁月科技完成数千万元B轮融资", "2026-12-10T04:00:00Z");
  await rebuildFundingRounds();
  const fixed = await correct({ articleId: revised, kind: "company", company: "砚川智能", reason: "更名", evidence: EVIDENCE });
  const excluded = await correct({ articleId: withdrawn, kind: "exclude", reason: "不是融资", evidence: EVIDENCE });
  const named = await correct({ articleId: restricted, kind: "company", company: "霁月智能", reason: "更名", evidence: EVIDENCE });
  assert.equal((await read("daily?key=2026-12-10")).count, 2, "the excluded one is not counted");

  // The report is revised: the correction was made on other words, so the row is held for review, uncorrected.
  await overrideFields(revised, { fields: { title: "砚川科技完成数千万元D轮融资" }, version: 0, reason: "原文更正轮次" }, "test");
  // The source no longer counts and the other report is withdrawn: their corrections have nothing to apply to.
  await setVisibility(withdrawn, { visibility: "withdrawn", reason: "撤回", version: 0 }, "test");
  await sql`UPDATE sources SET participation_mode = 'isolated' WHERE id = ${other.source}`;
  await rebuildFundingRounds();
  const day = await read("daily?key=2026-12-10");
  assert.deepEqual(day.rows.map((row) => row.id), []);
  const held = rowOf(day, revised)!;
  assert.deepEqual([held.dateStatus, held.company, held.roundLabel], ["pending", "砚川科技", "D轮"]);
  assert.deepEqual(held.dates.conflicts, [{ reason: "correction_stale", articleId: revised, kind: "company" }]);
  assert.equal(rowOf(day, withdrawn), undefined);
  assert.equal(rowOf(day, restricted), undefined);
  const states = new Map((await page()).corrections.map((c) => [c.id, c.state]));
  assert.deepEqual([states.get(fixed.id!), states.get(excluded.id!), states.get(named.id!)], ["stale", "inactive", "inactive"]);
  // Nothing new can be corrected on a report out of the table.
  const refused = await call("POST", "/api/admin/funding/corrections/preview", { articleId: restricted, kind: "exclude", reason: "x", evidence: EVIDENCE });
  assert.equal(refused.statusCode, 400);

  // Revoking the stale correction, or correcting the revised report again, releases the row.
  assert.equal((await revoke(fixed.id!)).statusCode, 200);
  await rebuildFundingRounds(undefined, { pendingOnly: true });
  assert.equal(rowOf(await read("daily?key=2026-12-10"), revised)!.dateStatus, "current");
});

test("merge, split and exclusion change rows and the day, week and month counts as previewed, and each can be undone", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: NOW });
  const report = await reporter(t);
  const other = await reporter(t, "第二来源");
  // Two names for one issuer the reports never declare to be one: hinted as a possible same deal, never merged by itself.
  const short = await report("媲岚科技完成数千万元天使+轮融资，沐岚资本领投", "2026-12-09T02:00:00Z", "媲岚科技完成数千万元天使+轮融资，沐岚资本领投。");
  const long = await other("深圳媲岚科技完成数千万元天使+轮融资，沐岚资本、长岚投资参投", "2026-12-09T05:00:00Z", "据了解，本轮融资由沐岚资本领投，长岚投资参投。");
  // Two companies of the same name the parser takes for one.
  const robots = await report("云杉科技完成数千万元A轮融资", "2026-12-08T02:00:00Z", "云杉科技是一家深圳的机器人公司。");
  const imaging = await other("云杉科技完成数千万元A轮融资", "2026-12-08T06:00:00Z", "云杉科技是一家杭州的医疗影像公司。");
  await rebuildFundingRounds();
  const before = await counts("2026-12-09", "2026-W50", "2026-12");
  let day = await read("daily?key=2026-12-09");
  assert.notEqual(rowOf(day, short)!.id, rowOf(day, long)!.id);
  assert.deepEqual((await page("媲岚")).rows.find((row) => row.primaryArticleId === long)!.candidates.map((c) => [c.basis, c.other.articleId]), [["name_overlap", short]]);
  assert.deepEqual(await led("2026-12-08", [robots, imaging]), [[robots, 2]], "one row for two companies");

  // Merge: the preview names both reports and every window count it lowers.
  const merge = { articleId: long, kind: "merge", targetArticleId: short, reason: "工商信息为同一家公司", evidence: { quote: "沐岚资本领投" } } as const;
  const shown = await preview(merge);
  assert.deepEqual(shown.affected.map((a) => a.articleId).sort(), [short, long].sort());
  assert.deepEqual(shown.windows.map(({ kind, key, before: b, after: a }) => [kind, key, b - a]),
    [["daily", "2026-12-09", 1], ["weekly", "2026-W50", 1], ["monthly", "2026-12", 1]]);
  const merged = await correct(merge);
  day = await read("daily?key=2026-12-09");
  assert.equal(rowOf(day, long), undefined, "the later report is a member of the earlier one's row");
  assert.deepEqual(rowOf(day, short)!.publishers.sort(), ["第二来源", "纠错测试源"]);
  assert.deepEqual(await counts("2026-12-09", "2026-W50", "2026-12"), before.map((n) => n - 1));
  const recorded = await sql`SELECT window_key, before_count - after_count AS n FROM funding_window_adjustments WHERE window_key IN ('2026-12-09', '2026-W50', '2026-12') ORDER BY id DESC LIMIT 3`;
  assert.deepEqual(recorded.map((r) => [r.window_key, r.n]).sort(), [["2026-12", 1], ["2026-12-09", 1], ["2026-W50", 1]]);
  assert.equal((await call("POST", "/api/admin/funding/corrections/preview", merge)).statusCode, 400, "already one row");

  // Split: the other company's report leaves the row and counts on its own.
  const split = await correct({ articleId: imaging, kind: "split", reason: "两家不同法人：深圳机器人公司与杭州医疗影像公司", evidence: { quote: "杭州的医疗影像公司" } });
  assert.deepEqual(split.preview.windows.map(({ kind, before: b, after: a }) => [kind, a - b]), [["daily", 1], ["weekly", 1], ["monthly", 1]]);
  assert.deepEqual((await led("2026-12-08", [robots, imaging])).sort(), [[robots, 1], [imaging, 1]].sort());

  // Undo both: the rows and counts are as the reports alone make them.
  assert.equal((await revoke(merged.id!)).statusCode, 200);
  assert.equal((await revoke(split.id!)).statusCode, 200);
  await rebuildFundingRounds(undefined, { pendingOnly: true });
  assert.deepEqual(await counts("2026-12-09", "2026-W50", "2026-12"), before);
  assert.deepEqual(await led("2026-12-08", [robots, imaging]), [[robots, 2]]);
});

test("a row an operator finds is no financing of its own is excluded from the counts, shown apart, its report kept, nothing merged into another row", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: NOW });
  const report = await reporter(t);
  const company = await report("蓝湾航天完成超100亿美元A轮融资，岚峰资本参投", "2026-12-06T02:00:00Z", "蓝湾航天完成超100亿美元A轮融资，岚峰资本参投。");
  const vehicle = await report("商业航天公司新湾号完成超100亿美元A轮融资", "2026-12-07T02:00:00Z", "新湾号完成超100亿美元A轮融资，由澜川资本、汐峰投资参投。");
  await rebuildFundingRounds();
  const listed = await page("新湾号");
  assert.deepEqual(listed.rows[0]!.candidates.map((c) => [c.basis, c.other.articleId]), [["same_amount", company]]);
  const etag = (await app.inject({ method: "GET", url: "/api/funding/daily?key=2026-12-07" })).headers.etag;
  const [day, week] = await counts("2026-12-07", "2026-W50", "2026-12");

  const excluded = await correct({ articleId: vehicle, kind: "exclude", reason: "官方公告的融资方为蓝湾航天，新湾号是其飞行器", evidence: { url: "https://example.com/official" } });
  assert.deepEqual(excluded.preview.windows.map(({ kind, before: b, after: a }) => [kind, b - a]), [["daily", 1], ["weekly", 1], ["monthly", 1]]);
  const window = await read("daily?key=2026-12-07");
  assert.deepEqual([window.count, (await read("weekly?key=2026-W50")).count], [day! - 1, week! - 1]);
  assert.deepEqual(window.pending.map((row) => [row.id, row.dateStatus]), [[vehicle, "excluded"]]);
  // The cached answer changes with it.
  const fresh = await app.inject({ method: "GET", url: "/api/funding/daily?key=2026-12-07", headers: { "if-none-match": etag! } });
  assert.equal(fresh.statusCode, 200);
  // The other row keeps its own investors: nothing unverified is merged into it.
  assert.deepEqual(rowOf(await read("daily?key=2026-12-06"), company)!.investors, ["岚峰资本"]);
  assert.equal((await sql`SELECT visibility FROM publications WHERE article_id = ${vehicle}`)[0]!.visibility, "public");

  assert.equal((await revoke(excluded.id!)).statusCode, 200);
  await rebuildFundingRounds(undefined, { pendingOnly: true });
  assert.equal((await read("daily?key=2026-12-07")).count, day);
});

test("a date verdict through the corrections page previews its windows, is audited and can be revoked", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: NOW });
  const report = await reporter(t);
  const old = await report("澄岭科技宣布完成1亿美元C轮融资", "2026-12-12T02:00:00Z", "澄岭科技宣布完成1亿美元C轮融资，由两家人民币基金领投。");
  await rebuildFundingRounds();
  const before = await counts("2026-12-12", "2026-W50", "2026-12");
  const verdict = {
    articleId: old, kind: "date", verdict: "historical", evidenceOn: "2016-03-07", reason: "2016 年公告已披露同一轮次",
    evidence: { url: "https://example.com/2016-announcement" },
  } as const;
  const done = await correct(verdict);
  assert.equal(done.id, null);
  assert.deepEqual(done.preview.affected.map((a) => [a.articleId, a.after]), [[old, null]]);
  assert.deepEqual(await counts("2026-12-12", "2026-W50", "2026-12"), before.map((n) => n - 1));
  assert.deepEqual((await page()).dateReviews.find((r) => r.articleId === old)!.verdict, "historical");

  const revoked = await call("POST", `/api/admin/funding/date-reviews/${old}/revoke`, { reason: "证据有误" });
  assert.equal(revoked.statusCode, 200);
  assert.equal((await call("POST", `/api/admin/funding/date-reviews/${old}/revoke`, { reason: "再撤一次" })).statusCode, 409);
  await rebuildFundingRounds(undefined, { pendingOnly: true });
  assert.deepEqual(await counts("2026-12-12", "2026-W50", "2026-12"), before);
  assert.equal((await sql`SELECT 1 FROM audit_log WHERE action = 'funding.date-review-revoke' AND subject = ${`content:${old}`}`).length, 1);
});

test("only a signed-in admin sees corrections, and only with the session's CSRF token changes them", async () => {
  const proposal = { articleId: "x", kind: "exclude", reason: "x", evidence: EVIDENCE };
  assert.equal((await call("POST", "/api/admin/funding/corrections/preview", proposal, {})).statusCode, 403);
  assert.equal((await call("POST", "/api/admin/funding/corrections/1/revoke", { reason: "x" }, {})).statusCode, 403);
  const dev = config.devAdmin;
  config.devAdmin = null;
  try {
    assert.equal((await call("GET", "/api/admin/funding/corrections")).statusCode, 401);
    assert.equal((await call("POST", "/api/admin/funding/corrections", { proposal, token: "x" })).statusCode, 401);
  } finally {
    config.devAdmin = dev;
  }
});

// ---------------------------------------------------------------- review round 1 (#72 r2)

const report = (id: string, title: string, minute: number, summary = ""): FundingReport => ({
  article_id: id, title, summary, tags: [], revision: 1, published_at: new Date(1780000000000 + minute * 60_000),
  discovered_at: new Date(1780000000000), composite: false, date_only: false,
});
const fix = (id: number, articleId: string, subject: string, kind: FundingCorrection["kind"], value: FundingCorrection["value"], input: FundingReport[]): FundingCorrection => ({
  id, kind, articleId, revision: 1, subject, textHash: reportVersion(input.find((r) => r.article_id === articleId)!, "zh")!.textHash,
  targetArticleId: null, targetRevision: null, targetSubject: null, targetTextHash: null, value,
});
const hints = (rounds: ReturnType<typeof correctFundingRounds>["rounds"]) =>
  rounds.flatMap((r) => r.identity.candidates.map((c) => [r.company, c.basis, c.other.company]));

test("same-deal hints are read from the corrected rows: a corrected amount, company, round or exclusion leaves no stale hint", () => {
  const input = [
    report("0", "星澜科技完成3亿元A轮融资", 0), report("1", "天翼科技完成3亿元A轮融资", 1),
    // An untouched pair keeps its hint.
    report("2", "雾川科技完成2亿元B轮融资", 2), report("3", "霜岭科技完成2亿元B轮融资", 3),
  ];
  assert.deepEqual(hints(correctFundingRounds(input, []).rounds), [["天翼科技", "same_amount", "星澜科技"], ["霜岭科技", "same_amount", "雾川科技"]]);
  const amount = correctFundingRounds(input, [fix(1, "0", "星澜科技", "amount", { amount: "5亿元", tier: "exact" }, input)]);
  assert.deepEqual(amount.rounds.map((r) => [r.company, r.fields.amount?.text]).slice(0, 2), [["星澜科技", "5亿元"], ["天翼科技", "3亿元"]]);
  assert.deepEqual(hints(amount.rounds), [["霜岭科技", "same_amount", "雾川科技"]]);
  // A corrected amount equal to the other's is the same amount again, read the way the rules read amounts.
  assert.deepEqual(hints(correctFundingRounds(input, [fix(1, "0", "星澜科技", "amount", { amount: "3亿元", tier: "exact" }, input)]).rounds),
    [["天翼科技", "same_amount", "星澜科技"], ["霜岭科技", "same_amount", "雾川科技"]]);
  assert.deepEqual(hints(correctFundingRounds(input, [fix(1, "1", "天翼科技", "round", { round: "B轮" }, input)]).rounds), [["霜岭科技", "same_amount", "雾川科技"]]);
  assert.deepEqual(hints(correctFundingRounds(input, [fix(1, "1", "天翼科技", "exclude", {}, input)]).rounds), [["霜岭科技", "same_amount", "雾川科技"]]);
  assert.deepEqual(hints(correctFundingRounds(input, [fix(1, "0", "星澜科技", "exclude", {}, input)]).rounds), [["霜岭科技", "same_amount", "雾川科技"]]);
  // A corrected company is compared by its corrected name: the hint names it, not the parser's wrong one.
  const named = correctFundingRounds(input, [fix(1, "0", "星澜科技", "company", { company: "天翼科技（深圳）" }, input)]);
  assert.deepEqual(hints(named.rounds), [["天翼科技", "same_amount", "天翼科技（深圳）"], ["霜岭科技", "same_amount", "雾川科技"]]);
});

test("a preview's token covers the proposal, its reason and evidence, every before and after and the counts shown: anything else is refused with no write", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: NOW });
  const report = await reporter(t);
  const id = await report("砺川科技完成3亿元A轮融资", "2026-12-05T02:00:00Z");
  await rebuildFundingRounds();
  const proposal = { articleId: id, kind: "amount", amount: "5亿元", tier: "exact", reason: "公告金额", evidence: EVIDENCE } as const;
  const shown = await preview(proposal);
  const writes = async () => (await sql`SELECT (SELECT count(*)::int FROM funding_corrections) AS c, (SELECT count(*)::int FROM audit_log WHERE action LIKE 'funding.%') AS a`)[0];
  const before = await writes();
  for (const other of [
    { ...proposal, amount: "8亿元" }, { ...proposal, tier: "approximate" }, { ...proposal, reason: "另一个理由" },
    { ...proposal, evidence: { url: "https://example.com/other" } }, { articleId: id, kind: "exclude", reason: "公告金额", evidence: EVIDENCE },
  ] as FundingCorrectionProposal[]) {
    const refused = await call("POST", "/api/admin/funding/corrections", { proposal: other, token: shown.token });
    assert.equal(refused.statusCode, 409, JSON.stringify(other));
  }
  // Another round counted in the same day changes the counts the preview showed, unchanged or not.
  const exclusion = { articleId: id, kind: "exclude", reason: "不是融资", evidence: EVIDENCE } as const;
  const excluding = await preview(exclusion);
  assert.deepEqual(excluding.windows.find((w) => w.kind === "daily"), { kind: "daily", key: "2026-12-05", before: 1, after: 0 });
  await report("砺岩科技完成数千万元天使轮融资", "2026-12-05T03:00:00Z");
  await rebuildFundingRounds();
  assert.equal((await call("POST", "/api/admin/funding/corrections", { proposal, token: shown.token })).statusCode, 409);
  assert.equal((await call("POST", "/api/admin/funding/corrections", { proposal: exclusion, token: excluding.token })).statusCode, 409);
  assert.deepEqual(await writes(), before, "nothing written");
  // Two operators submitting the same preview: one is recorded, the other refused.
  const fresh = await preview(proposal);
  const [first, second] = await Promise.all([0, 1].map(() => call("POST", "/api/admin/funding/corrections", { proposal, token: fresh.token })));
  assert.deepEqual([first!.statusCode, second!.statusCode].sort(), [200, 409]);
  assert.equal((await writes())!.c, before!.c + 1);

  // Revocation keeps what was revoked, by whom and why.
  const [{ id: correction }] = await sql<{ id: number }[]>`SELECT id::int FROM funding_corrections ORDER BY id DESC LIMIT 1`;
  assert.equal((await revoke(correction!, "金额来源有误")).statusCode, 200);
  const [entry] = await sql`SELECT actor, reason, before, after FROM audit_log WHERE action = 'funding.correction-revoke' ORDER BY id DESC LIMIT 1`;
  assert.equal(entry!.actor, `dev:${OPERATOR}`);
  assert.equal(entry!.reason, "金额来源有误");
  assert.deepEqual([entry!.before.id, entry!.before.kind, entry!.before.value, entry!.before.reason, entry!.before.evidence, entry!.before.actor, entry!.before.revokedAt],
    [correction, "amount", { amount: "5亿元", tier: "exact" }, "公告金额", EVIDENCE, `dev:${OPERATOR}`, null]);
  assert.deepEqual([entry!.after.revokedBy, entry!.after.revokeReason, typeof entry!.after.revokedAt], [`dev:${OPERATOR}`, "金额来源有误", "string"]);
});

test("rows, hints and rumour links read through the API, the identity command and the windows follow the corrected issuer, and come back on revocation", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: NOW });
  const report = await reporter(t);
  const other = await reporter(t, "第三来源");
  const star = await report("星岚科技完成3亿元A轮融资", "2026-12-04T02:00:00Z");
  await other("天岚科技完成3亿元A轮融资", "2026-12-04T03:00:00Z");
  const fogA = await report("雾湾科技完成2亿元B轮融资", "2026-12-04T04:00:00Z");
  const fogB = await other("霜湾科技完成2亿元B轮融资", "2026-12-04T05:00:00Z");
  // A rumour the 星岚 row confirms.
  const rumour = await report("据悉，星岚科技正洽谈A轮融资", "2026-12-03T02:00:00Z");
  await rebuildFundingRounds();
  const pairs = async () => (await readFundingIdentityCandidates(NOW)).filter((c) => [star, fogA, fogB].includes(c.other.articleId) || [star, fogA, fogB].includes(c.articleId))
    .map((c) => [c.company, c.basis, c.other.company]).sort();
  assert.deepEqual(await pairs(), [["天岚科技", "same_amount", "星岚科技"], ["霜湾科技", "same_amount", "雾湾科技"]]);
  const rumourOf = async () => (await read("daily?key=2026-12-03")).rumours.find((r) => r.id === rumour)!.confirmation?.id ?? null;
  assert.equal(await rumourOf(), star);

  const amount = await correct({ articleId: star, kind: "amount", amount: "5亿元", tier: "exact", reason: "公告为5亿元", evidence: EVIDENCE });
  assert.deepEqual(await pairs(), [["霜湾科技", "same_amount", "雾湾科技"]], "the corrected pair is no longer hinted; the other pair still is");
  assert.ok(!(await page("星岚")).rows.some((r) => r.candidates.length), "the page shows no stale hint");
  // The issuer was another company: the rumour about 星岚 is no longer confirmed by this row.
  const company = await correct({ articleId: star, kind: "company", company: "岚星智能", reason: "工商主体为岚星智能", evidence: EVIDENCE });
  assert.equal(await rumourOf(), null);
  assert.equal(rowOf(await read("daily?key=2026-12-04"), star)!.company, "岚星智能");
  for (const c of [company, amount]) assert.equal((await revoke(c.id!)).statusCode, 200);
  await rebuildFundingRounds(undefined, { pendingOnly: true });
  assert.equal(await rumourOf(), star);
  assert.deepEqual(await pairs(), [["天岚科技", "same_amount", "星岚科技"], ["霜湾科技", "same_amount", "雾湾科技"]]);
  // An excluded row confirms no rumour and has no hint either way.
  const excluded = await correct({ articleId: star, kind: "exclude", reason: "不是融资", evidence: EVIDENCE });
  assert.equal(await rumourOf(), null);
  assert.deepEqual(await pairs(), [["霜湾科技", "same_amount", "雾湾科技"]]);
  assert.equal((await revoke(excluded.id!)).statusCode, 200);
  await rebuildFundingRounds(undefined, { pendingOnly: true });
  // A row an operator merged is still its issuer's row: it confirms the rumour and leaves no hint between its halves.
  const tian = (await page("天岚")).rows[0]!.primaryArticleId;
  const merged = await correct({ articleId: star, kind: "merge", targetArticleId: tian, reason: "同一笔交易", evidence: EVIDENCE });
  assert.equal(await rumourOf(), star);
  assert.deepEqual(await pairs(), [["霜湾科技", "same_amount", "雾湾科技"]]);
  assert.equal((await revoke(merged.id!)).statusCode, 200);
});

test("each member shows its fields' evidence and missing reasons from its current version; a revised report never shows its old evidence", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: NOW });
  const report = await reporter(t);
  const id = await report("砾溪科技完成2亿元B轮融资，青梧资本领投", "2026-12-02T02:00:00Z", "砾溪科技完成2亿元B轮融资，由青梧资本领投。");
  await rebuildFundingRounds();
  const fields = async () => (await page("砾溪")).rows[0]!.members.find((m) => m.articleId === id)!.evidence
    .map((e) => [e.field, e.status, e.quote?.text ?? null, e.reason, e.version.revision]);
  assert.deepEqual(await fields(), [
    ["round", "read", "砾溪科技完成2亿元B轮融资", null, 1],
    ["amount", "read", "砾溪科技完成2亿元B轮融资", null, 1],
    ["investor", "read", "由青梧资本领投", null, 1],
  ]);
  const correction = await correct({ articleId: id, kind: "investors", investors: ["青梧资本", "澜岸基金"], reason: "公告列出两家", evidence: { quote: "由青梧资本领投" } });
  await overrideFields(id, { fields: { title: "砾溪科技完成B轮融资", summary: "砾溪科技完成B轮融资，金额未披露。" }, version: 0, reason: "原文更正" }, "test");
  // Read before the next rebuild: the evidence is of the report as it is now, never the old quote.
  const now = await fields();
  assert.ok(now.every(([, , , , revision]) => revision === 2));
  assert.ok(!now.some(([, , quote]) => typeof quote === "string" && quote.includes("2亿元")));
  assert.deepEqual(now.find(([field]) => field === "amount"), ["amount", "undisclosed", "金额未披露", "未披露", 2]);
  // The correction's own quote belongs to the old version: it is not shown as current evidence.
  const listed = (await page()).corrections.find((c) => c.id === correction.id)!;
  assert.deepEqual([listed.evidence, listed.version.revision, listed.versionCurrent], [{}, 1, false]);
});

// ---------------------------------------------------------------- review round 2 (#72 r3)

test("the corrections page shows a same-deal hint only while both whole rows are current, exactly as the identity command does", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: NOW });
  const report = await reporter(t);
  const other = await reporter(t, "补充来源");
  /** The hint of a row as the page shows it (and whether the default list selects it), beside the identity command's. */
  const hints = async (q: string, id: string) => {
    const row = (await page(q)).rows.find((r) => r.primaryArticleId === id)!;
    const listed = (await page()).rows.some((r) => r.primaryArticleId === id);
    const command = (await readFundingIdentityCandidates(NOW)).filter((c) => c.articleId === id).map((c) => c.other.company);
    return { page: row.candidates.map((c) => c.other.company), stale: row.staleCandidates, current: row.current, listed, command };
  };
  const pair = async (first: string, second: string, amount: string, at = "2026-12-10T0") => {
    const a = await report(`${first}完成${amount}A轮融资`, `${at}1:00:00Z`);
    const b = await report(`${second}完成${amount}A轮融资`, `${at}2:00:00Z`);
    await rebuildFundingRounds();
    assert.deepEqual(await hints(second, b), { page: [first], stale: 0, current: true, listed: true, command: [first] });
    return [a, b] as const;
  };
  const gone = { page: [], stale: 0, current: true, listed: false, command: [] };

  // The other row's report withdrawn: no name, id or amount of it is returned, and the merge it would offer is gone.
  const [qing, lv] = await pair("晴川科技", "绿海科技", "6亿元");
  assert.equal((await setVisibility(qing, { visibility: "withdrawn", reason: "测试撤回", version: 0 }, "test"))!.visibility, "withdrawn");
  assert.deepEqual(await hints("绿海", lv), { page: [], stale: 1, current: true, listed: false, command: [] });
  const shown = JSON.stringify((await page("绿海")).rows.find((r) => r.primaryArticleId === lv));
  assert.ok(!shown.includes("晴川") && !shown.includes(qing), shown);
  await rebuildFundingRounds();
  assert.deepEqual(await hints("绿海", lv), gone);

  // A supplementary report of the other row revised: hidden until the rebuild, which reads it again.
  const [qingLan, lvAn] = await pair("晴岚科技", "绿岸科技", "7亿元");
  const supplement = await other("晴岚科技完成7亿元A轮融资", "2026-12-10T01:30:00Z");
  await rebuildFundingRounds();
  assert.deepEqual(await hints("绿岸", lvAn), { page: ["晴岚科技"], stale: 0, current: true, listed: true, command: ["晴岚科技"] });
  await overrideFields(supplement, { fields: { title: "晴岚科技宣布完成7亿元A轮融资" }, version: 0, reason: "原文更正" }, "test");
  assert.deepEqual(await hints("绿岸", lvAn), { page: [], stale: 1, current: true, listed: false, command: [] });
  await rebuildFundingRounds();
  assert.deepEqual(await hints("绿岸", lvAn), { page: ["晴岚科技"], stale: 0, current: true, listed: true, command: ["晴岚科技"] });
  assert.ok(qingLan);

  // The other row's source no longer counts.
  const isolated = await reporter(t, "将隔离来源");
  const qingHe = await isolated("晴禾科技完成8亿元A轮融资", "2026-12-11T01:00:00Z");
  const lvHe = await report("绿禾科技完成8亿元A轮融资", "2026-12-11T02:00:00Z");
  await rebuildFundingRounds();
  assert.deepEqual(await hints("绿禾", lvHe), { page: ["晴禾科技"], stale: 0, current: true, listed: true, command: ["晴禾科技"] });
  await sql`UPDATE sources SET participation_mode = 'isolated' WHERE id = ${isolated.source}`;
  assert.deepEqual(await hints("绿禾", lvHe), { page: [], stale: 1, current: true, listed: false, command: [] });
  await rebuildFundingRounds();
  assert.deepEqual(await hints("绿禾", lvHe), gone);
  assert.ok(qingHe);

  // The row itself revised: its hints wait for the rebuild too, and the row says it waits.
  const [, lvYe] = await pair("晴野科技", "绿野科技", "9亿元", "2026-12-12T0");
  await overrideFields(lvYe, { fields: { title: "绿野科技宣布完成9亿元A轮融资" }, version: 0, reason: "原文更正" }, "test");
  assert.deepEqual(await hints("绿野", lvYe), { page: [], stale: 1, current: false, listed: false, command: [] });
  await rebuildFundingRounds();
  assert.deepEqual(await hints("绿野", lvYe), { page: ["晴野科技"], stale: 0, current: true, listed: true, command: ["晴野科技"] });

  // A merge cannot rest on a hint that is no longer current: the preview refuses it until the rebuild.
  await setVisibility(qingLan, { visibility: "withdrawn", reason: "测试撤回", version: 0 }, "test");
  const refused = await call("POST", "/api/admin/funding/corrections/preview", { articleId: lvAn, kind: "merge", targetArticleId: qingLan, reason: "同一笔", evidence: EVIDENCE });
  assert.equal(refused.statusCode, 400, refused.body);
});

// The financings other modules read through the engine (issue #107, ADR-0004), and what they bind their results to:
// the primary report at the version and text they judged.
const shared = async (ids: readonly string[]) => (await fundingRounds(NOW)).filter((round) => ids.includes(round.primaryArticleId));
const bindingOf = ({ primaryArticleId, revision, textHash }: { primaryArticleId: string; revision: number; textHash: string }) => ({ primaryArticleId, revision, textHash });
const holds = async (binding: ReturnType<typeof bindingOf>) =>
  (await fundingRounds(NOW)).some((round) => JSON.stringify(bindingOf(round)) === JSON.stringify(binding));

test("other modules read the counted rounds with their names, sectors, version, text and link", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: NOW });
  const report = await reporter(t);
  const id = await report("汐见机器人完成约2亿元B轮融资，丰禾资本领投", "2026-12-10T02:00:00Z",
    "汐见机器人全称为深圳汐见机器人有限公司，是一家人形机器人公司。", ["人形机器人", "具身智能"]);
  const doubted = await report("汐远科技完成数千万元A轮融资", "2026-12-10T03:00:00Z");
  const excluded = await report("汐明科技完成数千万元A轮融资", "2026-12-10T04:00:00Z");
  await rebuildFundingRounds();
  await correct({ articleId: doubted, kind: "date", verdict: "pending", reason: "日期存疑", evidence: EVIDENCE });
  await correct({ articleId: excluded, kind: "exclude", reason: "不是融资", evidence: EVIDENCE });
  const bare = await report("汐清科技完成数千万元A轮融资", "2026-12-09T02:00:00Z");
  await sql`UPDATE publications SET summary = NULL WHERE article_id = ${bare}`;
  const amount = await correct({ articleId: id, kind: "amount", amount: "2亿元", tier: "exact", reason: "公告金额", evidence: EVIDENCE });
  const [bound] = await sql`SELECT text_hash FROM funding_corrections WHERE id = ${amount.id}`;
  assert.deepEqual(await shared([id, doubted, excluded]), [{
    primaryArticleId: id, revision: 1, textHash: bound!.text_hash, disclosedOn: "2026-12-10", company: "汐见机器人",
    title: "汐见机器人完成约2亿元B轮融资，丰禾资本领投", summary: "汐见机器人全称为深圳汐见机器人有限公司，是一家人形机器人公司。",
    names: ["汐见机器人", "深圳汐见机器人"], legal: null, sectors: ["具身智能", "人形机器人"], roundLabel: "B轮", amount: "2亿元",
    url: `${config.siteUrl}/items/${id}`,
  }], "a round held for review or excluded is not counted");
  assert.deepEqual((await shared([bare])).map(({ title, summary }) => ({ title, summary })), [{ title: "汐清科技完成数千万元A轮融资", summary: null }]);
  // What other modules read is not added to the public answer: its rows keep the fields they have.
  assert.deepEqual(Object.keys(rowOf(await read("daily?key=2026-12-10"), id)!).sort(), ["amount", "amountDisclosures", "amountTier", "company", "dateOnly", "dateStatus", "dates",
    "disclosedOn", "filterBucket", "id", "investors", "publishedAt", "publishers", "roundKey", "roundLabel", "sectors", "source", "summary", "supplementedOn", "title"]);
});

test("a round's legal name is its company's, given by its own report or an earlier one, and a corrected company's once corrected", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: NOW });
  const report = await reporter(t);
  const first = await report("上海汐音科技有限公司（汐音）完成数千万元A轮融资", "2026-12-01T02:00:00Z");
  const later = await report("汐音完成2亿元B轮融资", "2026-12-08T02:00:00Z");
  await rebuildFundingRounds();
  const legal = async () => Object.fromEntries((await shared([first, later])).map((round) => [round.primaryArticleId, round.legal]));
  assert.deepEqual(await legal(), { [first]: "上海汐音科技", [later]: "上海汐音科技" }, "the later title gives only the short name");
  // As migration 0275 leaves existing rows until the next rebuild: only what the row's own company name gives.
  await sql`UPDATE funding_rounds SET identity = DEFAULT WHERE primary_article_id = ANY(${[first, later]})`;
  assert.deepEqual(await legal(), { [first]: "上海汐音科技", [later]: null });
  await rebuildFundingRounds();
  await correct({ articleId: later, kind: "company", company: "北京汐音智能有限公司", reason: "同名的另一家", evidence: EVIDENCE });
  assert.deepEqual(await legal(), { [first]: "上海汐音科技", [later]: "北京汐音智能" });
});

test("a row written before rows kept their issuer's names is read with the names its primary report gives", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: NOW });
  const report = await reporter(t);
  const id = await report("汐泊机器人完成数千万元A轮融资", "2026-12-07T02:00:00Z", "汐泊机器人全称为深圳汐泊机器人有限公司，是一家机器人公司。");
  await rebuildFundingRounds();
  // As migration 0275 leaves an existing row until the next rebuild.
  await sql`UPDATE funding_rounds SET identity = DEFAULT WHERE primary_article_id = ${id}`;
  assert.deepEqual((await shared([id])).map((round) => round.names), [["汐泊机器人", "深圳汐泊机器人"]]);
});

test("what is bound to a counted round outlasts a rebuild, and ends with its report's withdrawal, revision, exclusion or merge", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: NOW });
  const report = await reporter(t);
  const other = await reporter(t, "第二来源");
  const kept = await report("泊云科技完成数千万元A轮融资", "2026-12-06T01:00:00Z");
  const withdrawn = await report("泊岚科技完成数千万元A轮融资", "2026-12-06T02:00:00Z");
  const revised = await report("泊溪科技完成数千万元A轮融资", "2026-12-06T03:00:00Z");
  const seconded = await other("泊溪科技完成数千万元A轮融资", "2026-12-06T04:00:00Z");
  const short = await report("泊屿科技完成数千万元C轮融资", "2026-12-06T05:00:00Z");
  const long = await other("深圳泊屿科技完成数千万元C轮融资", "2026-12-06T06:00:00Z");
  const ids = [kept, withdrawn, revised, seconded, short, long];
  const seen = async () => (await shared(ids)).map((round) => round.primaryArticleId).sort();
  await rebuildFundingRounds();
  assert.deepEqual(await seen(), [kept, withdrawn, revised, short, long].sort(), "a second report of a round is no round");
  const bindings = new Map((await shared(ids)).map((round) => [round.primaryArticleId, bindingOf(round)]));
  const held = async () => {
    const out: string[] = [];
    for (const [id, binding] of bindings) if (await holds(binding)) out.push(id);
    return out.sort();
  };

  // A whole rebuild replaces every row id and no binding.
  const rowIds = async () => (await sql<{ id: number }[]>`SELECT id FROM funding_rounds WHERE primary_article_id = ANY(${ids}) ORDER BY id`).map((row) => row.id);
  const replaced = await rowIds();
  await rebuildFundingRounds();
  assert.ok((await rowIds()).every((id) => !replaced.includes(id)));
  assert.deepEqual(await held(), [kept, withdrawn, revised, short, long].sort());

  // A withdrawal or a revision ends it at once, before any rebuild; the rebuild counts the revised report as new input.
  await setVisibility(withdrawn, { visibility: "withdrawn", reason: "撤回", version: 0 }, "test");
  await overrideFields(revised, { fields: { title: "泊溪科技完成数千万元A轮融资，丰禾资本领投" }, version: 0, reason: "原文更正" }, "test");
  assert.deepEqual(await seen(), [kept, short, long].sort());
  await rebuildFundingRounds();
  assert.deepEqual(await seen(), [kept, revised, short, long].sort());
  assert.deepEqual(await held(), [kept, short, long].sort(), "what was bound to the earlier version does not come back");
  const now = bindingOf((await shared([revised]))[0]!);
  assert.ok(now.revision > bindings.get(revised)!.revision && now.textHash !== bindings.get(revised)!.textHash);

  // A second report revised hides the round until the rebuild; the round's own binding then holds again.
  bindings.set(revised, now);
  await overrideFields(seconded, { fields: { title: "泊溪科技宣布完成数千万元A轮融资" }, version: 0, reason: "原文更正" }, "test");
  assert.deepEqual(await held(), [kept, short, long].sort());
  await rebuildFundingRounds();
  assert.deepEqual(await held(), [kept, revised, short, long].sort());

  // A merge leaves the earlier report's round, under both names; undone, both are back. A split adds the report's own.
  const merge = await correct({ articleId: long, kind: "merge", targetArticleId: short, reason: "同一家公司", evidence: EVIDENCE });
  assert.deepEqual(await held(), [kept, revised, short].sort());
  assert.deepEqual((await shared([short]))[0]!.names, ["泊屿科技", "深圳泊屿科技"]);
  await revoke(merge.id!);
  await rebuildFundingRounds();
  assert.deepEqual(await held(), [kept, revised, short, long].sort());
  await correct({ articleId: seconded, kind: "split", reason: "两家公司", evidence: EVIDENCE });
  assert.deepEqual(await seen(), [kept, revised, seconded, short, long].sort());

  // A corrected company is read under its new name on the same binding; an excluded round is no longer counted.
  await correct({ articleId: kept, kind: "company", company: "泊云智能", reason: "更名", evidence: EVIDENCE });
  assert.deepEqual((await shared([kept])).map(({ company, names }) => [company, names]), [["泊云智能", ["泊云智能"]]]);
  await correct({ articleId: short, kind: "exclude", reason: "不是融资", evidence: EVIDENCE });
  assert.deepEqual(await held(), [kept, revised, long].sort());
});
