// The gray landscape page (/preview/landscape, modules/landscape) in front of a synthetic api: only previewers
// see it, nothing keeps it, and it renders while there is no landscape to show (issue #106).
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import * as cheerio from "cheerio";
import { titled } from "../app/lib/seo.ts";
import { fakeApi, startWebServer, type WebServer } from "./web-server.ts";

const PREVIEWER = "landscape-previewer=yes";
const api = fakeApi((url, res, req) => {
  if (url.pathname !== "/api/admin/preview" && url.pathname !== "/api/landscape") return;
  if (req.headers.cookie !== PREVIEWER) { res.statusCode = 401; return { code: "unauthorized" }; }
  return url.pathname === "/api/admin/preview" ? { name: "Previewer" } : { landscapes: [] };
});

let web: WebServer;
before(async () => { web = await startWebServer(api); });
after(() => web.stop());

const get = (path: string, cookie?: string) => fetch(`${web.origin}${path}`, { headers: cookie ? { cookie } : {} });

test("a previewer opens the landscape page while there is no landscape yet, and nothing keeps or indexes it", async () => {
  const page = await get("/preview/landscape", PREVIEWER);
  assert.equal(page.status, 200, web.logs());
  assert.equal(page.headers.get("cache-control"), "private, no-store");
  assert.match(page.headers.get("x-robots-tag") ?? "", /noindex/);
  const $ = cheerio.load(await page.text());
  assert.equal($("h1").text(), "图谱（预览）");
  assert.ok($("main").text().includes("还没有图谱"));
  const data = await get("/preview/landscape.data", PREVIEWER);
  assert.equal(data.status, 200);
  assert.equal(data.headers.get("cache-control"), "private, no-store");
});

test("anonymous visitors get the site's 404 for the landscape preview and its data, which do not name it", async () => {
  for (const path of ["/preview/landscape", "/preview/landscape.data"]) {
    const res = await get(path);
    assert.equal(res.status, 404, `${path}: ${web.logs()}`);
    const text = await res.text();
    assert.ok(!text.includes("还没有图谱"));
    if (path.endsWith(".data")) continue;
    const head = cheerio.load(text)("head");
    assert.equal(head.find("title").text(), titled("页面不存在"));
    assert.ok(!head.html()!.includes("/preview/landscape") && !head.html()!.includes("图谱"), head.html()!);
  }
  assert.equal((await get("/landscape", PREVIEWER)).status, 404, "no public address before launch");
});
