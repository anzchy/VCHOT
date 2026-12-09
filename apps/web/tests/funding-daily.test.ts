// The gray funding daily (/preview/daily, modules/funding) in front of a synthetic api: only previewers see
// it, nothing keeps it, and every page or .data request reads the api again, so a row the api stops
// answering (a withdrawal under the read guard) is gone from the next page and the next navigation data.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import * as cheerio from "cheerio";
import type { FundingWindow, FundingWindowRow } from "../../../modules/funding/contract.ts";
import { titled } from "../app/lib/seo.ts";
import { fakeApi, startWebServer, type WebServer } from "./web-server.ts";

const PREVIEWER = "funding-previewer=yes";
const row = (id: string, title: string, fields: Partial<FundingWindowRow> = {}): FundingWindowRow => ({
  id, title, summary: `${title}的摘要`, disclosedOn: "2025-03-02", publishedAt: "2025-03-02T02:00:00.000Z", dateOnly: false,
  company: "虚构公司", roundLabel: "A轮", roundKey: "A", filterBucket: "A轮",
  source: { name: "融资测试源" }, publishers: ["融资测试源"], amount: null, amountTier: null,
  amountDisclosures: [], investors: [], supplementedOn: null, sectors: [], ...fields,
});
const windowFields: Pick<FundingWindow, "previousDisclosureDay" | "requestedDay" | "window" | "availableKeys" | "rumours"> = {
  rumours: [], previousDisclosureDay: null, requestedDay: "2025-03-02", window: { kind: "daily", key: "2025-03-02", start: "2025-03-02", end: "2025-03-02" }, availableKeys: ["2025-03-02"],
};
let answer: Pick<FundingWindow, "day" | "count" | "rows"> & Partial<Pick<FundingWindow, "rumours" | "requestedDay">> = { day: "2025-03-02", count: 2, rows: [row("kept-1", "甲公司完成A轮融资"), row("withdrawn-1", "乙公司完成5亿元C轮融资")] };
let reads = 0;
const api = fakeApi((url, res, req) => {
  const previewer = req.headers.cookie === PREVIEWER;
  if (url.pathname === "/api/admin/preview" || url.pathname === "/api/funding/daily") {
    if (!previewer) { res.statusCode = 401; return { code: "unauthorized" }; }
    if (url.pathname === "/api/admin/preview") return { name: "Previewer" };
    reads += 1;
    return { ...windowFields, ...answer, availableKeys: answer.day ? windowFields.availableKeys : [] };
  }
});

let web: WebServer;
before(async () => { web = await startWebServer(api); });
after(() => web.stop());

const get = (path: string, cookie?: string) => fetch(`${web.origin}${path}`, { headers: cookie ? { cookie } : {} });

test("anonymous visitors get the site's 404 for the preview page and its data, whose head does not name the preview", async () => {
  for (const path of ["/preview/daily", "/preview/daily.data"]) {
    const res = await get(path);
    assert.equal(res.status, 404, `${path}: ${web.logs()}`);
    const text = await res.text();
    assert.ok(!text.includes("甲公司"));
    if (path.endsWith(".data")) continue;
    const head = cheerio.load(text)("head");
    assert.equal(head.find("title").text(), titled("页面不存在"));
    assert.match(head.find('meta[name="robots"]').attr("content") ?? "", /noindex/);
    assert.ok(!head.html()!.includes("/preview/daily") && !head.html()!.includes("融资日报"), head.html()!);
  }
});

test("a previewer sees each row with its source and a link to its article; a withdrawn row is gone from the next page and the next navigation data", async () => {
  answer = { day: "2025-03-02", count: 2, rows: [row("kept-1", "甲公司完成A轮融资"), row("withdrawn-1", "乙公司完成5亿元C轮融资")] };
  const page = await get("/preview/daily", PREVIEWER);
  assert.equal(page.status, 200, web.logs());
  assert.equal(page.headers.get("cache-control"), "private, no-store");
  assert.match(page.headers.get("x-robots-tag") ?? "", /noindex/);
  const html = await page.text();
  for (const text of ["甲公司完成A轮融资", "乙公司完成5亿元C轮融资", "融资测试源", 'href="/items/kept-1"', "解析可能有误"]) assert.ok(html.includes(text), text);
  const data = await get("/preview/daily.data", PREVIEWER);
  assert.equal(data.status, 200);
  assert.equal(data.headers.get("cache-control"), "private, no-store");
  assert.ok((await data.text()).includes("5亿元"));

  answer = { day: "2025-03-02", count: 1, rows: [row("kept-1", "甲公司完成A轮融资")] };
  const before = reads;
  const again = await (await get("/preview/daily", PREVIEWER)).text();
  const dataAgain = await (await get("/preview/daily.data", PREVIEWER)).text();
  assert.equal(reads, before + 2, "each request reads the api again");
  for (const text of [again, dataAgain]) {
    assert.ok(text.includes("甲公司完成A轮融资"));
    assert.ok(!text.includes("乙公司") && !text.includes("5亿元"), "nothing of the withdrawn row");
  }
});

test("before the first rebuild the page says there is no row yet", async () => {
  answer = { day: null, count: 0, rows: [] };
  const res = await get("/preview/daily", PREVIEWER);
  assert.equal(res.status, 200, web.logs());
  const $ = cheerio.load(await res.text());
  assert.ok($("main").text().includes("还没有融资轮次"));
  assert.equal($("title").text(), titled("融资日报（预览）"), "an empty preview keeps its own title");
});

test("the preview names the round, opens its primary report and lists its unique publishers", async () => {
  answer = { day: "2025-03-02", count: 1, rows: [row("primary-1", "虚构行业动态", {
    company: "云湾科技", roundLabel: "新一轮", roundKey: "未标注", filterBucket: "A轮", dateOnly: true,
    publishers: ["融资测试源", "虚构商业报"],
  })] };
  const res = await get("/preview/daily", PREVIEWER);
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
  const res = await get("/preview/daily", PREVIEWER);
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
  const res = await get("/preview/daily", PREVIEWER);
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
