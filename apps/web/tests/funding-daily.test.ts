// The gray funding daily (/preview/daily, modules/funding) in front of a synthetic api: only previewers see
// it, nothing keeps it, and every page or .data request reads the api again, so a row the api stops
// answering (a withdrawal under the read guard) is gone from the next page and the next navigation data.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import * as cheerio from "cheerio";
import { titled } from "../app/lib/seo.ts";
import { fakeApi, startWebServer, type WebServer } from "./web-server.ts";

const PREVIEWER = "funding-previewer=yes";
const row = (id: string, title: string) => ({ id, title, summary: `${title}的摘要`, publishedAt: "2025-03-02T02:00:00.000Z", source: { name: "融资测试源" } });
const windowFields = { previousDisclosureDay: null, requestedDay: "2025-03-02", window: { kind: "daily", key: "2025-03-02", start: "2025-03-02", end: "2025-03-02" }, availableKeys: ["2025-03-02"] };
let answer = { day: "2025-03-02", count: 2, rows: [row("kept-1", "甲公司完成A轮融资"), row("withdrawn-1", "乙公司完成5亿元C轮融资")] };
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
  answer = { day: null, count: 0, rows: [] } as unknown as typeof answer;
  const res = await get("/preview/daily", PREVIEWER);
  assert.equal(res.status, 200, web.logs());
  const $ = cheerio.load(await res.text());
  assert.ok($("main").text().includes("还没有融资轮次"));
  assert.equal($("title").text(), titled("融资日报（预览）"), "an empty preview keeps its own title");
});
