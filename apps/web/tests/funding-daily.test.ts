// The gray funding daily (/daily, modules/funding) in front of a synthetic api: only previewers see
// it, nothing keeps it, and every page or .data request reads the api again, so a row the api stops
// answering (a withdrawal under the read guard) is gone from the next page and the next navigation data.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import * as cheerio from "cheerio";
import type { FundingDates, FundingWindow, FundingWindowRow } from "../../../modules/funding/contract.ts";
import { titled } from "../app/lib/seo.ts";
import { fakeApi, startWebServer, type WebServer } from "./web-server.ts";

const PREVIEWER = "funding-previewer=yes";
const dates = (id: string, on: string, dateOnly: boolean): FundingDates => ({
  discoveredAt: `${on}T02:00:00.000Z`, sourcePublishedAt: `${on}T02:00:00.000Z`, sourcePrecision: dateOnly ? "day" : "minute", stated: null,
  firstCredible: { on, precision: dateOnly ? "day" : "minute", basis: "source", articleId: id }, conflicts: [],
});
const row = (id: string, title: string, fields: Partial<FundingWindowRow> = {}): FundingWindowRow => ({
  id, title, summary: `${title}的摘要`, disclosedOn: "2025-03-02", publishedAt: "2025-03-02T02:00:00.000Z", dateOnly: false,
  company: "虚构公司", roundLabel: "A轮", roundKey: "A", filterBucket: "A轮",
  source: { name: "融资测试源" }, publishers: ["融资测试源"], amount: null, amountTier: null,
  amountDisclosures: [], investors: [], supplementedOn: null, sectors: [],
  dateStatus: "current", dates: dates(id, "2025-03-02", fields.dateOnly ?? false), ...fields,
});
const windowFields: Pick<FundingWindow, "previousDisclosureDay" | "requestedDay" | "window" | "availableKeys" | "rumours" | "pending"> = {
  rumours: [], pending: [], previousDisclosureDay: null, requestedDay: "2025-03-02", window: { kind: "daily", key: "2025-03-02", start: "2025-03-02", end: "2025-03-02" }, availableKeys: ["2025-03-02"],
};
let answer: Pick<FundingWindow, "day" | "count" | "rows"> & Partial<Pick<FundingWindow, "rumours" | "requestedDay" | "pending">> = { day: "2025-03-02", count: 2, rows: [row("kept-1", "甲公司完成A轮融资"), row("withdrawn-1", "乙公司完成5亿元C轮融资")] };
let reads = 0;
const api = fakeApi((url) => {
  if (url.pathname === "/api/admin/preview" || url.pathname === "/api/funding/daily") {
    if (url.pathname === "/api/admin/preview") return { name: "Previewer" };
    reads += 1;
    return { ...windowFields, ...answer, availableKeys: answer.day ? windowFields.availableKeys : [] };
  }
});

let web: WebServer;
before(async () => { web = await startWebServer(api); });
after(() => web.stop());

const get = (path: string, cookie?: string) => fetch(`${web.origin}${path}`, { headers: cookie ? { cookie } : {} });

test("retired preview pages and data are absent", async () => {
  for (const path of ["/preview/daily", "/preview/daily.data"]) assert.equal((await get(path)).status, 404);
});

test("a previewer sees each row with its source and a link to its article; a withdrawn row is gone from the next page and the next navigation data", async () => {
  answer = { day: "2025-03-02", count: 2, rows: [row("kept-1", "甲公司完成A轮融资"), row("withdrawn-1", "乙公司完成5亿元C轮融资")] };
  const page = await get("/daily", PREVIEWER);
  assert.equal(page.status, 200, web.logs());
  assert.equal(page.headers.get("cache-control"), "no-cache");
  const tag = page.headers.get("etag");
  assert.ok(tag);
  const html = await page.text();
  for (const text of ["甲公司完成A轮融资", "乙公司完成5亿元C轮融资", "融资测试源", 'href="/items/kept-1"', "解析可能有误"]) assert.ok(html.includes(text), text);
  const data = await get("/daily.data", PREVIEWER);
  assert.equal(data.status, 200);
  assert.equal(data.headers.get("cache-control"), "no-cache");
  assert.ok((await data.text()).includes("5亿元"));

  answer = { day: "2025-03-02", count: 1, rows: [row("kept-1", "甲公司完成A轮融资")] };
  const before = reads;
  const revalidated = await fetch(`${web.origin}/daily`, { headers: { "if-none-match": tag! } });
  assert.equal(revalidated.status, 200);
  assert.notEqual(revalidated.headers.get("etag"), tag);
  const again = await revalidated.text();
  const dataAgain = await (await get("/daily.data", PREVIEWER)).text();
  assert.equal(reads, before + 2, "each request reads the api again");
  for (const text of [again, dataAgain]) {
    assert.ok(text.includes("甲公司完成A轮融资"));
    assert.ok(!text.includes("乙公司") && !text.includes("5亿元"), "nothing of the withdrawn row");
  }
});

test("before the first rebuild the page says there is no row yet", async () => {
  answer = { day: null, count: 0, rows: [] };
  const res = await get("/daily", PREVIEWER);
  assert.equal(res.status, 200, web.logs());
  const $ = cheerio.load(await res.text());
  assert.ok($("main").text().includes("还没有融资轮次"));
  assert.equal($("title").text(), titled("融资日报"), "an empty preview keeps its own title");
});

test("the preview names the round, opens its primary report and lists its unique publishers", async () => {
  answer = { day: "2025-03-02", count: 1, rows: [row("primary-1", "虚构行业动态", {
    company: "云湾科技", roundLabel: "新一轮", roundKey: "未标注", filterBucket: "A轮", dateOnly: true,
    publishers: ["融资测试源", "虚构商业报"],
  })] };
  const res = await get("/daily", PREVIEWER);
  assert.equal(res.status, 200, web.logs());
  const $ = cheerio.load(await res.text());
  assert.match($("main").text(), /1 笔融资/);
  const link = $('a[href="/items/primary-1"]');
  assert.equal(link.text().trim(), "云湾科技");
  assert.equal(link.next("p").text(), "虚构行业动态", "the headline is ordinary text below the company link");
  assert.match($("main").text(), /轮次未标注/);
  assert.match($("main").text(), /标签来自模型/);
  assert.match($("details > summary").text(), /2 家报道/);
  assert.match($("details").text(), /融资测试源.*虚构商业报/s);
  assert.equal($("main time").attr("datetime"), "2025-03-02");
});

test("joint reports with an unknown last round show an unspecified round and a separate model label", async () => {
  answer = { day: "2025-03-02", count: 2, rows: [
    row("joint-first", "第一篇联合披露", { roundKey: "未标注", roundLabel: "天使轮", filterBucket: "A轮" }),
    row("joint-second", "第二篇联合披露", { roundKey: "未标注", roundLabel: "多轮", filterBucket: "未标注" }),
  ] };
  const res = await get("/daily", PREVIEWER);
  assert.equal(res.status, 200, web.logs());
  const $ = cheerio.load(await res.text());
  const first = $('a[href="/items/joint-first"]').closest("tr");
  const second = $('a[href="/items/joint-second"]').closest("tr");
  assert.match(first.text(), /轮次未标注/);
  assert.match(first.text(), /A轮（标签来自模型）/);
  assert.doesNotMatch(first.text(), /天使轮/);
  assert.match(second.text(), /轮次未标注/);
  assert.doesNotMatch(second.text(), /多轮|标签来自模型/);
});

test("a rumour-only preview renders closed details and only the supplied confirmation link", async () => {
  answer = { day: "2025-03-02", requestedDay: "2025-03-03", count: 0, rows: [], rumours: [
    {
      id: "rumour-linked", title: "雾屿科技洽谈A轮融资", disclosedOn: "2025-03-02",
      publishers: ["虚构创投报", "虚构商业报"], confirmation: { id: "confirmation", disclosedOn: "2025-03-03" },
    },
    {
      id: "rumour-open", title: "雪岬科技洽谈B轮融资", disclosedOn: "2025-03-02",
      publishers: ["虚构创投报"], confirmation: null,
    },
  ] };
  const res = await get("/daily", PREVIEWER);
  assert.equal(res.status, 200, web.logs());
  const $ = cheerio.load(await res.text());
  const block = $("main details").filter((_, el) => $(el).children("summary").text().includes("传闻"));
  assert.equal(block.length, 1);
  assert.equal(block.attr("open"), undefined);
  assert.equal(block.find("li").length, 2);
  const linked = block.find('a[href="/items/rumour-linked"]').closest("li");
  assert.match(linked.text(), /雾屿科技洽谈A轮融资.*虚构创投报、虚构商业报/s);
  assert.match(linked.find('a[href="/items/confirmation"]').text(), /已于.*确认/);
  const pending = block.find('a[href="/items/rumour-open"]').closest("li");
  assert.match(pending.text(), /雪岬科技洽谈B轮融资/);
  assert.equal(pending.find("a").length, 1);
  assert.doesNotMatch(pending.text(), /已于.*确认/);
  assert.match($("main").text(), /0 笔融资.*所选时段仅有传闻/s);
  assert.match($("main").text(), /显示的是 3月2日/);
  assert.doesNotMatch($("main").text(), /今天还没有新的融资轮次/);
});

test("a round whose date is under review is listed apart with its evidence, shows only its day and is not counted", async () => {
  const held = row("held-1", "青云QingCloud 宣布完成 1 亿美元 C 轮融资", {
    dateOnly: true, dateStatus: "pending",
    dates: { ...dates("held-1", "2025-03-02", true), conflicts: [
      { reason: "evidence_earlier", articleId: "held-1", on: "2016-03-07", precision: "day", url: "https://www.prnasia.com/story/144024-1.shtml" },
    ] },
  });
  const reprint = row("held-2", "虚构公司完成C轮融资", {
    dateStatus: "pending",
    dates: { ...dates("held-2", "2025-03-02", false), conflicts: [
      { reason: "same_round_earlier", articleId: "held-2", earlierArticleId: "first-2", earlierOn: "2023-11-02" },
    ] },
  });
  answer = { day: "2025-03-02", count: 0, rows: [], pending: [held, reprint] };
  const res = await get("/daily", PREVIEWER);
  assert.equal(res.status, 200, web.logs());
  const $ = cheerio.load(await res.text());
  const main = $("main");
  assert.ok(main.text().includes("0 笔融资"));
  assert.ok(main.text().includes("所选时段只有日期待核的融资"));
  const details = main.find("details").filter((_, el) => $(el).find("summary").text().includes("日期待核（2 条，不计入笔数）"));
  assert.equal(details.length, 1);
  assert.equal(details.attr("open"), undefined, "closed by default");
  assert.equal(details.find('a[href="/items/held-1"]').text(), "青云QingCloud 宣布完成 1 亿美元 C 轮融资");
  const evidence = details.find('a[href="https://www.prnasia.com/story/144024-1.shtml"]');
  assert.equal(evidence.text(), "已有 2016年3月7日 的披露");
  assert.equal(evidence.attr("rel"), "noopener noreferrer nofollow");
  assert.equal(details.find('a[href="/items/first-2"]').text(), "同轮次已于 2023年11月2日 披露");
  assert.equal(details.find('time[datetime="2025-03-02"]').length, 1, "a source that gave only a day shows no time");
});

test("a round an operator excluded is listed apart from those under review, and a stale correction says why it is held", async () => {
  const excluded = row("excluded-1", "商业航天公司新湾号完成超100亿美元A轮融资", { dateStatus: "excluded" });
  const stale = row("stale-1", "砚川科技完成数千万元D轮融资", {
    dateStatus: "pending",
    dates: { ...dates("stale-1", "2025-03-02", false), conflicts: [{ reason: "correction_stale", articleId: "stale-1", kind: "company" }] },
  });
  answer = { day: "2025-03-02", count: 0, rows: [], pending: [excluded] };
  let $ = cheerio.load(await (await get("/daily", PREVIEWER)).text());
  assert.ok($("main").text().includes("所选时段的融资均已排除统计"));
  answer = { day: "2025-03-02", count: 1, rows: [row("kept-1", "甲公司完成A轮融资")], pending: [excluded, stale] };
  $ = cheerio.load(await (await get("/daily", PREVIEWER)).text());
  const fold = (title: string) => $("main details").filter((_, el) => $(el).find("summary").text().includes(title));
  assert.equal(fold("已排除统计（1 条，经人工核实不计入笔数，原报道保留）").find('a[href="/items/excluded-1"]').length, 1);
  const held = fold("日期待核（1 条，不计入笔数）");
  assert.equal(held.find('a[href="/items/excluded-1"]').length, 0);
  assert.match(held.find("li").text(), /报道已修改，人工更正需重新核查/);
});

/** The result bar (issue #85): plain download links built from the loader's normalized data. */
async function exportBar(path: string) {
  const res = await get(path, PREVIEWER);
  assert.equal(res.status, 200, web.logs());
  const $ = cheerio.load(await res.text());
  const bar = $('section[aria-label="导出"]');
  return { $, bar, links: bar.find("a[download]").map((_, el) => [[$(el).attr("href"), $(el).attr("download"), $(el).text().trim()]]).get() as string[][] };
}

test("the export bar links to the resolved window key, the applied filters and the held rounds, with no script", async () => {
  answer = { day: "2025-03-02", count: 1, rows: [row("kept-1", "甲公司完成A轮融资")], pending: [
    row("held-1", "乙公司完成A轮融资", { dateStatus: "pending" }), row("held-2", "丙公司完成A轮融资", { dateStatus: "pending" }), row("gone-1", "丁公司完成A轮融资", { dateStatus: "excluded" }),
  ] };
  const plain = await exportBar("/daily");
  assert.deepEqual(plain.links, [
    ["/api/funding/daily/export.csv?key=2025-03-02", "funding-daily-2025-03-02.csv", "导出 CSV"],
    ["/api/funding/daily/export.csv?key=2025-03-02&pending=1", "funding-daily-2025-03-02-with-pending.csv", "导出（含日期待核 2 笔）"],
  ], "a bare /daily links the day it shows; excluded rounds are not offered");
  assert.equal(plain.bar.find("details > summary").text().trim(), "选项");
  assert.match(plain.bar.find("details").text(), /funding-daily-2025-03-02-with-pending\.csv/);
  assert.match(plain.bar.text(), /本窗口 1 笔.*默认仅导出已计入的融资轮次。传闻及排除统计的记录始终不导出。/s);
  assert.equal(plain.$('[role="status"]').length, 0, "the count is announced only once a filter changes it");
  const note = plain.bar.find("p[id]").attr("id");
  assert.ok(note);
  assert.equal(plain.bar.find("a[download]").first().attr("aria-describedby"), note);
  assert.equal(plain.bar.find("button, input").length, 0, "no checkbox or script-only control");

  const filtered = await exportBar("/daily?round=A%E8%BD%AE&sector=%E5%8D%8A%E5%AF%BC%E4%BD%93");
  assert.deepEqual(filtered.links.map(([href, name]) => [href, name]), [
    ["/api/funding/daily/export.csv?key=2025-03-02&round=A%E8%BD%AE&sector=%E5%8D%8A%E5%AF%BC%E4%BD%93", "funding-daily-2025-03-02-filtered.csv"],
    ["/api/funding/daily/export.csv?key=2025-03-02&round=A%E8%BD%AE&sector=%E5%8D%8A%E5%AF%BC%E4%BD%93&pending=1", "funding-daily-2025-03-02-filtered-with-pending.csv"],
  ]);
  assert.match(filtered.$('[role="status"]').text(), /筛选后 1 笔/);
  assert.equal(filtered.$('[role="status"]').length, 1);
});

test("a window with only held rounds still offers the held export; an empty one offers none", async () => {
  answer = { day: "2025-03-02", count: 0, rows: [], pending: [row("held-1", "乙公司完成A轮融资", { dateStatus: "pending" }), row("gone-1", "丁公司完成A轮融资", { dateStatus: "excluded" })] };
  const held = await exportBar("/daily");
  assert.deepEqual(held.links, [["/api/funding/daily/export.csv?key=2025-03-02&pending=1", "funding-daily-2025-03-02-with-pending.csv", "导出（含日期待核 1 笔）"]]);
  assert.equal(held.bar.find("details").length, 0);

  answer = { day: "2025-03-02", count: 0, rows: [], pending: [row("gone-1", "丁公司完成A轮融资", { dateStatus: "excluded" })] };
  const excluded = await exportBar("/daily");
  assert.deepEqual(excluded.links, []);
  assert.match(excluded.bar.text(), /没有可导出的融资轮次/);

  answer = { day: null, count: 0, rows: [] };
  const empty = await exportBar("/daily");
  assert.deepEqual(empty.links, []);
  assert.match(empty.bar.text(), /没有可导出的融资轮次/);
});
