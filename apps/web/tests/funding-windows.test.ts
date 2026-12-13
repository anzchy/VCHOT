import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import * as cheerio from "cheerio";
import { chromium, expect } from "@playwright/test";
import type { FilteredFundingWindow, FundingWindow } from "../../../modules/funding/contract.ts";
import { fakeApi, startWebServer, visit, type WebServer } from "./web-server.ts";

const PREVIEWER = "funding-previewer=yes";
const snapshotPath = process.env.FUNDING_TEST_SNAPSHOT_PATH;
const captured: FilteredFundingWindow | null = snapshotPath ? JSON.parse(readFileSync(snapshotPath, "utf8")) : null;
const row: FundingWindow["rows"][number] = {
  id: "window-test", title: "星河公司完成融资", company: "星河公司", summary: null,
  disclosedOn: "2025-01-02", publishedAt: "2025-01-02T01:00:00Z", dateOnly: false, source: { name: "窗口测试源" },
  roundLabel: "A轮", roundKey: "A", filterBucket: "A轮", publishers: ["窗口测试源", "补充测试源"], amount: "2亿元", amountTier: "exact",
  amountDisclosures: [{ articleId: "window-test", publisher: "窗口测试源", amount: "2亿元" }, { articleId: "window-other", publisher: "补充测试源", amount: "3亿元" }],
  investors: [], supplementedOn: null, sectors: ["半导体"], dateStatus: "current",
  dates: {
    discoveredAt: "2025-01-02T01:00:00Z", sourcePublishedAt: "2025-01-02T01:00:00Z", sourcePrecision: "minute", stated: null,
    firstCredible: { on: "2025-01-02", precision: "minute", basis: "source", articleId: "window-test" }, conflicts: [],
  },
};
const daily: FundingWindow = {
  requestedDay: "2025-01-06", day: "2025-01-02", previousDisclosureDay: "2024-12-29", count: 1, rows: [row], pending: [], rumours: [],
  window: { kind: "daily", key: "2025-01-02", start: "2025-01-02", end: "2025-01-02" },
  availableKeys: ["2025-01-02", "2024-12-29"],
};
const weekly: FundingWindow = {
  ...daily, count: 2, rows: [
    { ...row, dateOnly: true },
    {
      ...row, id: "window-older", company: "溪湾装备", title: "溪湾装备完成融资",
      dateOnly: true, disclosedOn: "2024-12-31", publishedAt: "2024-12-30T16:00:00Z",
      roundLabel: "B轮", roundKey: "B", filterBucket: "B轮", sectors: ["人工智能"],
    },
  ], window: { kind: "weekly", key: "2025-W01", start: "2024-12-30", end: "2025-01-05" },
  availableKeys: ["2025-W01", "2024-W52"],
};
const monthly: FundingWindow = {
  ...daily, window: { kind: "monthly", key: "2025-01", start: "2025-01-01", end: "2025-01-31" },
  availableKeys: ["2025-01", "2024-12"],
};
let withdrawn = false;
let weeklyQuery = new URLSearchParams();
const api = fakeApi((url, res) => {
  if (url.pathname === "/api/site/reports/daily") return { kind: "daily", items: [] };
  if (url.pathname === "/api/admin/preview" || url.pathname.startsWith("/api/funding/")) {

    if (url.pathname === "/api/admin/preview") return { name: "Previewer" };
    const key = url.searchParams.get("key");
    if (captured && url.pathname === "/api/funding/weekly" && key === captured.window.key) return captured;
    if (url.pathname === "/api/funding/daily") {
      if (key === null || key === "2025-01-02") return withdrawn ? { ...daily, rows: [], count: 0 } : daily;
      if (key === "2024-12-29") return { ...daily, day: key, rows: [{ ...row, disclosedOn: key, publishedAt: "2024-12-29T01:00:00Z" }], window: { kind: "daily", key, start: key, end: key } };
      if (key === "2025-01-06" || key === "2025-01-01") {
        return { ...daily, day: null, count: 0, rows: [], window: { kind: "daily", key, start: key, end: key } };
      }
    }
    if (url.pathname === "/api/funding/weekly" && (key === null || key === weekly.window.key)) {
      weeklyQuery = url.searchParams;
      const rounds = url.searchParams.get("round")?.split(",");
      const sectors = url.searchParams.get("sector")?.split(",");
      const rows = weekly.rows.filter((row) => (!rounds || rounds.includes(row.filterBucket))
        && (!sectors || row.sectors.some((sector) => sectors.includes(sector))));
      return { ...weekly, rows, filteredCount: rows.length };
    }
    if (url.pathname === "/api/funding/monthly" && (key === null || key === monthly.window.key)) return monthly;
    if (url.pathname === "/api/funding/weekly" && key === "2025-W02") {
      return {
        ...weekly, day: null, rows: [], count: 0, previousDisclosureDay: "2025-01-02",
        window: { kind: "weekly", key, start: "2025-01-06", end: "2025-01-12" },
      };
    }
    if (url.pathname === "/api/funding/monthly" && key === "2025-02") {
      return {
        ...monthly, requestedDay: "2025-02-01", day: null, rows: [], count: 0, previousDisclosureDay: null, availableKeys: [],
        window: { kind: "monthly", key, start: "2025-02-01", end: "2025-02-28" },
      };
    }
    res.statusCode = 404;
    return { code: "not_found" };
  }
});

let web: WebServer;
before(async () => { web = await startWebServer(api); });
after(() => web?.stop());

const get = (path: string, cookie?: string) =>
  fetch(`${web.origin}${path}`, { redirect: "manual", headers: cookie ? { cookie } : {} });

test("keyed and unkeyed weekly and monthly previews read the matching windows", async () => {
  for (const [path, label] of [["weekly", "融资周报"], ["weekly/2025-W01", "融资周报"], ["monthly", "融资月报"], ["monthly/2025-01", "融资月报"]]) {
    const res = await get(`/${path}`, PREVIEWER);
    assert.equal(res.status, 200, `${path}: ${web.logs()}`);
    assert.match(res.headers.get("cache-control") ?? "", /no-cache/);

    const $ = cheerio.load(await res.text());
    assert.match($("h1").text(), new RegExp(label!));
    assert.match($("main").text(), /星河公司完成融资/);
  }
});

test("funding window addresses preserve empty pages and propagate 404", async () => {
  for (const key of ["2025-01-01", "2025-01-06"]) {
    const res = await get(`/daily/${key}`, PREVIEWER);
    assert.equal(res.status, 200);
    assert.match(cheerio.load(await res.text())("main").text(), /还没有融资轮次/);
  }
  for (const path of ["daily/2024-12-28", "daily/2025-01-07", "weekly/2025-W00", "monthly/2025-13"]) {
    assert.equal((await get(`/${path}`, PREVIEWER)).status, 404, path);
  }
});

test("default daily explains fallback and navigation only offers populated dates", async () => {
  const res = await get("/daily", PREVIEWER);
  assert.equal(res.status, 200);
  const $ = cheerio.load(await res.text());
  assert.match($("main").text(), /今天还没有新的融资轮次，显示的是 1月2日/);
  assert.deepEqual($("main select option").map((_, option) => $(option).val()).get(), ["2025-01-02", "2024-12-29"]);
  for (const href of ["/daily/2024-12-29", "/weekly/2025-W01", "/monthly/2025-01"]) {
    assert.equal($(`main a[href="${href}"]`).length, 1, href);
  }
  const older = await get("/daily/2024-12-29", PREVIEWER);
  assert.equal(cheerio.load(await older.text())('main a[href="/daily/2025-01-02"]').length, 1);
  const week = await get("/weekly/2025-W01", PREVIEWER);
  assert.equal(cheerio.load(await week.text())('main a[href="/daily/2025-01-02"]').length, 1);
  const keyed = await get("/daily/2025-01-02", PREVIEWER);
  const keyedHtml = cheerio.load(await keyed.text());
  assert.doesNotMatch(keyedHtml("main").text(), /今天还没有新的融资轮次/);
  assert.equal(keyedHtml('main a[href="/daily"]').length, 1, "back to latest");
});

test("archive and trailing slashes redirect once, after authorization for private URLs", async () => {
  for (const [path, location] of [
    ["/daily/archive/", "/daily"],
    ["/daily/2025-01-02/", "/daily/2025-01-02"],
    ["/weekly/2025-W01/?from=old", "/weekly/2025-W01?from=old"],
    ["/monthly/", "/monthly"],
  ]) {
    const res = await get(path!, PREVIEWER);
    assert.equal(res.status, 301, path);
    assert.equal(res.headers.get("location"), location, path);
  }

});


test("changing the date picker stays on the page until the reader submits it", async () => {
  const browser = await chromium.launch({ channel: "chromium" });
  try {
    const context = await browser.newContext();
    await context.addCookies([{ url: web.origin, name: "funding-previewer", value: "yes" }]);
    const page = await context.newPage();
    const current = `${web.origin}/daily`;
    await visit(page, current);
    const picker = page.getByRole("combobox", { name: "选择有融资或传闻的日期" });
    await picker.selectOption("2024-12-29");
    // Changing the selection used to start an asynchronous navigation.
    const unexpected = await page.waitForURL("**/daily/2024-12-29", { timeout: 500 })
      .then(() => true, (error: Error) => {
        if (error.name === "TimeoutError") return false;
        throw error;
      });
    assert.equal(unexpected, false, "changing an option navigated without a submit");
    assert.equal(page.url(), current);
    await page.getByRole("button", { name: "前往" }).press("Enter");
    await page.waitForURL("**/daily/2024-12-29");
  } finally {
    await browser.close();
  }
});

test("from an empty window the daily tab uses the previous disclosure or the unkeyed page", async () => {
  for (const [path, link] of [
    ["/weekly/2025-W02", "/daily/2025-01-02"],
    ["/monthly/2025-02", "/daily"],
  ]) {
    const res = await get(path!, PREVIEWER);
    assert.equal(res.status, 200, path);
    const $ = cheerio.load(await res.text());
    const daily = $('nav[aria-label="融资时间范围"] a').filter((_, item) => $(item).text() === "日");
    assert.equal(daily.attr("href"), link, path);
  }
});

test("date-only disclosures in a week each show their own Beijing date", async () => {
  const res = await get("/weekly/2025-W01", PREVIEWER);
  assert.equal(res.status, 200, web.logs());
  const $ = cheerio.load(await res.text());
  assert.deepEqual($("main table time").map((_, time) => $(time).attr("datetime")).get(), ["2025-01-02", "2024-12-31"]);
});

test("the funding table fills its desktop reading column and gives way to cards on phones", async () => {
  const browser = await chromium.launch({ channel: "chromium" });
  try {
    const context = await browser.newContext();
    await context.addCookies([{ url: web.origin, name: "funding-previewer", value: "yes" }]);
    const page = await context.newPage();
    const table = page.getByRole("region", { name: "融资轮次表" });
    const dimensions = () => table.evaluate((region) => {
      const main = region.closest("main")!;
      const { paddingLeft, paddingRight } = getComputedStyle(main);
      return {
        available: main.clientWidth - parseFloat(paddingLeft) - parseFloat(paddingRight),
        table: region.clientWidth,
        scroll: region.scrollWidth,
        page: document.documentElement.scrollWidth,
      };
    });
    await page.setViewportSize({ width: 1280, height: 900 });
    await visit(page, `${web.origin}/daily`);
    await table.getByRole("columnheader", { name: "来源", exact: true }).waitFor();
    for (const width of [1280, 1536]) {
      await page.setViewportSize({ width, height: 900 });
      const size = await dimensions();
      assert.ok(size.available - size.table <= 2, `the table leaves ${size.available - size.table}px unused at ${width}px`);
      assert.ok(size.scroll <= size.table + 1, "all desktop columns fit");
    }

    await page.setViewportSize({ width: 320, height: 900 });
    assert.equal(await table.isVisible(), false);
    await page.getByRole("button", { name: "星河公司", exact: true }).waitFor();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  } finally {
    await browser.close();
  }
});

test("filter addresses restore selections, silently drop invalid values, and keep navigation and the window total", async () => {
  const query = new URLSearchParams({ round: "A轮,B轮,invalid", sector: "半导体,新材料,invalid" });
  query.append("round", "C轮及以后");
  const res = await get(`/weekly/2025-W01?${query}`, PREVIEWER);
  assert.equal(res.status, 200, web.logs());
  const $ = cheerio.load(await res.text());
  assert.equal(weeklyQuery.get("round"), "A轮,B轮");
  assert.equal(weeklyQuery.get("sector"), "半导体,新材料");
  assert.deepEqual($('input[name="round"][checked]').map((_, node) => $(node).val()).get(), ["A轮", "B轮"]);
  assert.deepEqual($('input[name="sector"][checked]').map((_, node) => $(node).val()).get(), ["半导体", "新材料"]);
  assert.match($("main").text(), /2 笔融资/);
  assert.match($("main").text(), /筛选后 1 笔/);
  assert.match($("table tbody").text(), /星河公司/);
  assert.doesNotMatch($("table tbody").text(), /溪湾装备/);

  assert.equal(new URL($('link[rel="canonical"]').attr("href")!).search, "");
  const older = new URL($('main a').filter((_, node) => $(node).text() === "上一个").attr("href")!, web.origin);
  assert.equal(older.pathname, "/weekly/2024-W52");
  assert.equal(older.searchParams.get("round"), "A轮,B轮");
  assert.equal(older.searchParams.get("sector"), "半导体,新材料");
});

test("phone funding details open by keyboard and return focus after Escape or close", async () => {
  const browser = await chromium.launch({ channel: "chromium" });
  try {
    const context = await browser.newContext({ viewport: { width: 320, height: 760 } });
    await context.addCookies([{ url: web.origin, name: "funding-previewer", value: "yes" }]);
    const page = await context.newPage();
    await visit(page, `${web.origin}/daily`);
    const company = page.getByRole("button", { name: "星河公司", exact: true });
    await company.focus();
    await page.keyboard.press("Enter");
    const sheet = page.getByRole("dialog", { name: "星河公司" });
    await sheet.getByRole("link", { name: "查看确认报道" }).waitFor();
    const focused = await sheet.evaluate((element) => element.contains(document.activeElement));
    assert.equal(focused, true);
    for (const key of ["Tab", "Shift+Tab", "Tab"]) {
      await page.keyboard.press(key);
      assert.equal(await sheet.evaluate((element) => element.contains(document.activeElement)), true);
    }
    await page.keyboard.press("Escape");
    await sheet.waitFor({ state: "hidden" });
    assert.equal(await company.evaluate((element) => element === document.activeElement), true);

    const sources = page.getByRole("button", { name: "2 家报道", exact: true });
    await sources.focus();
    await page.keyboard.press("Space");
    await sheet.getByText("补充测试源", { exact: true }).waitFor();
    await sheet.getByRole("button", { name: "关闭", exact: true }).click();
    await sheet.waitFor({ state: "hidden" });
    assert.equal(await sources.evaluate((element) => element === document.activeElement), true);
  } finally {
    await browser.close();
  }
});

test("applying filters by keyboard updates the address and a reload keeps the result", async () => {
  const browser = await chromium.launch({ channel: "chromium" });
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 840 } });
    await context.addCookies([{ url: web.origin, name: "funding-previewer", value: "yes" }]);
    const page = await context.newPage();
    await visit(page, `${web.origin}/weekly/2025-W01`);
    const table = page.getByRole("table");
    await table.getByRole("link", { name: "溪湾装备" }).waitFor();
    const expand = page.getByText("筛选轮次和赛道", { exact: true });
    await expand.press("Enter");
    await page.getByRole("checkbox", { name: "A轮", exact: true }).press("Space");
    await page.getByRole("checkbox", { name: "B轮", exact: true }).press("Space");
    await page.getByRole("checkbox", { name: "半导体", exact: true }).press("Space");
    await page.getByRole("button", { name: "应用筛选" }).press("Enter");
    await page.waitForURL((url) => url.searchParams.get("round") === "A轮,B轮" && url.searchParams.get("sector") === "半导体");
    await page.reload();
    await table.getByRole("link", { name: "星河公司" }).waitFor();
    assert.equal(await table.getByRole("link", { name: "溪湾装备" }).count(), 0);
    await expand.press("Enter");
    assert.equal(await page.getByRole("checkbox", { name: "半导体", exact: true }).isChecked(), true);
    await page.getByRole("link", { name: "清除筛选" }).press("Enter");
    await page.waitForURL((url) => !url.search);
    await table.getByRole("link", { name: "溪湾装备" }).waitFor();

    await table.getByText("多源口径不一", { exact: true }).first().press("Enter");
    await table.getByRole("link", { name: "补充测试源 · 3亿元" }).first().waitFor();
  } finally {
    await browser.close();
  }
});

test("the captured PostgreSQL window opens filtered phone details and keeps its rumour confirmation", {
  skip: !captured && "set FUNDING_TEST_SNAPSHOT_PATH to the guarded PostgreSQL integration response",
}, async () => {
  const browser = await chromium.launch({ channel: "chromium" });
  try {
    const context = await browser.newContext({ viewport: { width: 320, height: 760 } });
    await context.addCookies([{ url: web.origin, name: "funding-previewer", value: "yes" }]);
    const mobile = await context.newPage();
    const query = new URLSearchParams({ round: "A轮", sector: "半导体" });
    await visit(mobile, `${web.origin}/weekly/${captured!.window.key}?${query}`);
    const opener = mobile.getByRole("button", { name: "潮湾光学", exact: true });
    await opener.press("Enter");
    const drawer = mobile.getByRole("dialog", { name: "潮湾光学" });
    await expect(drawer.getByRole("link", { name: "查看确认报道" })).toHaveAttribute("href", `/items/${captured!.rows[0]!.id}`);
    await expect(drawer.getByText(/暮湾创投/)).toBeVisible();
    await mobile.keyboard.press("Escape");
    await expect(drawer).toBeHidden();
    await expect(opener).toBeFocused();
    await mobile.getByText("传闻（1 条）", { exact: true }).press("Enter");
    await expect(mobile.getByRole("link", { name: /已于.*确认/ })).toHaveAttribute("href", `/items/${captured!.rows[0]!.id}`);
  } finally {
    await browser.close();
  }
});

 test("public funding windows replace all three report pages atomically", async () => {
  for (const path of ["daily", "daily/2025-01-02", "weekly", "weekly/2025-W01", "monthly", "monthly/2025-01"]) {
    const res = await get(`/${path}`);
    assert.equal(res.status, 200, path);
    const $ = cheerio.load(await res.text());
    assert.match($("h1").text(), /融资(日|周|月)报/);
    assert.doesNotMatch($("h1").text(), /预览/);
    assert.match($("main").text(), /解析可能有误/);
    assert.match(res.headers.get("cache-control") ?? "", /no-cache/);
    assert.doesNotMatch(res.headers.get("cache-control") ?? "", /s-maxage/);
    assert.equal($('link[rel="alternate"][type="application/rss+xml"]').filter((_, n) => /feed\/(daily|weekly|monthly)/.test($(n).attr("href") ?? "")).length, 0);
  }
});

test("funding navigation revalidates after withdrawal instead of reusing a visited page", async () => {
  const browser = await chromium.launch({ channel: "chromium" });
  try {
    const page = await browser.newPage();
    await visit(page, `${web.origin}/daily`);
    await expect(page.getByRole("link", { name: "星河公司", exact: true })).toBeVisible();
    await page.getByRole("link", { name: "上一个", exact: true }).click();
    await page.waitForURL("**/daily/2024-12-29");
    withdrawn = true;
    await page.goBack();
    await expect(page.getByText("还没有融资轮次", { exact: true })).toBeVisible();
    assert.equal(await page.getByRole("link", { name: "星河公司", exact: true }).count(), 0);
  } finally { withdrawn = false; await browser.close(); }
});

test("all formal trailing-slash aliases normalize in one hop and preserve query strings", async () => {
  for (const path of ["daily", "daily/2025-01-02", "weekly", "weekly/2025-W01", "monthly", "monthly/2025-01", "daily/archive"]) {
    const target = path === "daily/archive" ? "/daily" : `/${path}`;
    const response = await get(`/${path}/?from=bookmark`);
    assert.equal(response.status, 301, path);
    assert.equal(response.headers.get("location"), `${target}?from=bookmark`);
    const data = await get(`/${path}/.data?from=bookmark`);
    assert.equal(data.status, 202, `${path}: ${await data.clone().text()}`);
    assert.match(await data.text(), /"redirect"/);
  }
});
