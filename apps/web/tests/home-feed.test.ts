// The front page has no feed of its own since 精选 was removed (#34): it sends readers to the whole feed
// (全部动态), keeping the filters and a search, in every language. No setting changes this.
// A site that hides 精选 (site.ts NAV.hidden has "/", #35) offers no way to it: not the desktop sidebar, the
// narrow rail, the phone tabs or the phone 精选 | 全部 switch; backs and fallbacks that went to 精选 go to
// 全部动态, and the about page promises no picks and shows no counts of picks or of the old reports.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import * as cheerio from "cheerio";
import { ENGLISH } from "@aihot/contracts/english";
import type { SiteStats } from "@aihot/contracts/site";
import { NAV } from "@aihot/site";
import { fakeApi, itemDetail, startWebServer, type WebServer } from "./web-server.ts";

let web: WebServer;

const stats: SiteStats = {
  sources: 17, sourceKinds: { rss: 17 }, items: 1234, selected: 0, dailies: 0, day: { collected: 56, selected: 0 },
  sampleSources: [{ name: "Fixture", kind: "rss", heatOnly: false }], latest: [],
};
const picked = itemDetail({ id: "nav-picked", title: "一篇旧报道" });

before(async () => {
  web = await startWebServer(fakeApi((url) => {
    if (url.pathname === "/api/site/stats") return stats;
    if (url.pathname === `/api/site/items/${picked.id}`) return picked;
    return undefined;
  }));
});
after(async () => { await web.stop(); });

const manual = (path: string) => fetch(`${web.origin}${path}`, { redirect: "manual" });

test("the front page redirects to /all and keeps the filters and a search", async () => {
  for (const [from, to] of [["/", "/all"], ["/?channel=news&category=funding", "/all?channel=news&category=funding"], ["/?q=chip", "/all?q=chip"]]) {
    const res = await manual(from!);
    assert.equal(res.status, 302, `${from}: ${web.logs()}`);
    assert.equal(res.headers.get("location"), to, from);
  }
  if (ENGLISH) {
    const en = await manual("/en?category=funding");
    assert.equal(en.status, 302, web.logs());
    assert.equal(en.headers.get("location"), "/en/all?category=funding");
  }
});

const page = async (path: string) => {
  const res = await fetch(`${web.origin}${path}`);
  return { status: res.status, $: cheerio.load(await res.text()) };
};

test("a site that hides 精选 offers no way to it, and leads back to 全部动态", { skip: !(NAV.hidden as readonly string[]).includes("/") }, async () => {
  const { $ } = await page("/more");
  const nav = (label: string) => $(`nav[aria-label="${label}"]`);
  // Desktop sidebar and narrow rail (both 主导航), and the phone tabs.
  assert.equal(nav("主导航").length, 2, web.logs());
  for (const el of [...nav("主导航").toArray(), ...nav("底部导航").toArray()]) {
    const links = $(el).find("a").toArray().map((a) => ({ href: $(a).attr("href"), text: $(a).text().trim() }));
    assert.ok(!links.some((l) => l.href === "/" || l.text.includes("精选")), JSON.stringify(links));
    assert.equal(links.filter((l) => l.href === "/all").length, 1, `one way to 全部动态: ${JSON.stringify(links)}`);
  }
  const tabs = nav("底部导航").find("a").toArray().map((a) => $(a).attr("href"));
  assert.equal(tabs[0], "/all", "the first phone tab is 全部动态");
  assert.equal(tabs.at(-1), "/more");

  // The phone bar of 全部动态 has no 精选 | 全部 switch.
  const all = await fetch(`${web.origin}/all`).then((r) => r.text());
  assert.doesNotMatch(all, /看精选或全部/);

  // An old pick's article leads back to 全部动态.
  const item = await page(`/items/${picked.id}`);
  assert.equal(item.status, 200, web.logs());
  assert.ok(item.$('a[href="/all"]').length > 0, "back to 全部动态");
  assert.equal(item.$('a[href="/"]').filter((_, a) => item.$(a).text().includes("精选")).length, 0);
  assert.match(item.$('script[type="application/ld+json"]').text(), /"item":"[^"]*\/all"/, "its breadcrumb names 全部动态");

  // Not found: back to 全部动态.
  const missing = await page("/no-such-page");
  assert.equal(missing.status, 404);
  assert.ok(missing.$("a").toArray().some((a) => missing.$(a).attr("href") === "/all" && missing.$(a).text().includes("全部动态")), missing.$("main").text());
  assert.doesNotMatch(missing.$("main").text(), /精选/);
});

test("the about page promises no picks and counts neither picks nor the old reports", { skip: !(NAV.hidden as readonly string[]).includes("/") }, async () => {
  const { status, $ } = await page("/about");
  assert.equal(status, 200, web.logs());
  const main = $("main").text();
  for (const gone of ["精选", "期日报", "成刊"]) assert.ok(!main.includes(gone), `${gone}: ${main}`);
  assert.ok($('main a[href="/all"]').length > 0, "a way to 全部动态");
  assert.match(main, /1,234|1234/, "the stored count, a real one, stays");
  const title = $("title").text();
  assert.doesNotMatch(title, /精选/);
});

test("the front page's title and share card promise no daily picks", async () => {
  const res = await fetch(`${web.origin}/all`).then((r) => r.text());
  assert.doesNotMatch(cheerio.load(res)("title").text(), /每日精选/);
  const { SITE, CARDS } = await import("@aihot/site");
  assert.doesNotMatch(SITE.homeTitle, /精选/);
  assert.doesNotMatch(CARDS.site!.kicker, /精选/);
});
