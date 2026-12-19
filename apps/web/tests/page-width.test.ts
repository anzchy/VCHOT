// Failures: an unbroken URL in a report's lead widened the phone layout and pushed the fifth tab off
// screen; an open "另外 N 家也报道了" took its longest title's width and scrolled a narrow desktop window
// sideways (2026-10-16). Pages must fit the window at phone, narrow-phone, unfolded-foldable (669 upright,
// 711 for an Android foldable, which reads the desktop pages beside the rail) and full-sidebar (941) widths.
// Narrow desktops read in one column (2026-10-30): what a side column holds there (an article's reason,
// topics, original and outline; the switch between reports) must stay within reach.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { chromium, webkit, expect, type Browser, type Page } from "@playwright/test";
import type { ReportDetail, ReportKind } from "@aihot/contracts/reports";
import type { FilteredFundingWindow } from "../../../modules/funding/contract.ts";
import { FIXTURE_AT as at, fakeApi, itemDetail, startWebServer, visit, type WebServer } from "./web-server.ts";

const longText = "查看完整说明 https://example.org/announcements/" + "a".repeat(100) + "。";
const longTitle = "一条很长的标题".repeat(30);
const keys = { daily: "2026-10-15", weekly: "2026-W42", monthly: "2026-10" };
const grouped = itemDetail({ id: "rep-1", title: "代表文章", group: { factId: "f1", additionalSourceCount: 1, reportCount: 2 } });
const outline = Array.from({ length: 4 }, (_, i) => ({ id: `part-${i}`, level: 2, text: `第${i + 1}部分` }));
const article = itemDetail({
  id: "fit", title: "宽度检查文章", topics: [{ slug: "fixture-topic", name: "固定主题" }], outline,
  body: { zh: outline.map((o) => `<h2 id="${o.id}">${o.text}</h2><p>${"固定正文。".repeat(40)}</p>`).join(""), original: null, zhKind: "original", complete: true },
});
const funding: FilteredFundingWindow = {
  requestedDay: "2026-10-15", day: "2026-10-15", previousDisclosureDay: null,
  window: { kind: "daily", key: keys.daily, start: keys.daily, end: keys.daily },
  availableKeys: [keys.daily], count: 1, filteredCount: 1, rumours: [], rows: [{
    id: "funding-width", title: longTitle, company: "图南装备", summary: longText,
    disclosedOn: keys.daily, publishedAt: at, dateOnly: true,
    source: { name: "创投测试源" }, roundLabel: "A轮", roundKey: "A", filterBucket: "A轮",
    publishers: ["创投测试源", longTitle], amount: "1亿元", amountTier: "exact", amountDisclosures: [],
    investors: [longTitle], sectors: ["半导体", "航空航天"], supplementedOn: null, dateStatus: "current",
    dates: {
      discoveredAt: at, sourcePublishedAt: at, sourcePrecision: "day", stated: null,
      firstCredible: { on: keys.daily, precision: "day", basis: "source", articleId: "funding-width" }, conflicts: [],
    },
  }],
  pending: [],
};
funding.pending = [{ ...funding.rows[0]!, id: "funding-held", dateStatus: "pending" }];

const api = fakeApi((url) => {
  const path = url.pathname;
  if (path === "/api/admin/preview" || path.startsWith("/api/funding/")) {
    const kind = path.split("/").at(-1) as "daily" | "weekly" | "monthly";
    return { ...funding, window: { ...funding.window, kind, key: keys[kind] } };
  }
  if (path === "/api/site/items/fit") return article;
  if (path === "/api/site/topics") return { groups: [], topics: [] };
  if (path === "/api/site/hot") return { computedAt: at, windowHours: 48, entries: [] };
  if (path === "/api/site/items/rep-1") return grouped;
  if (path === "/api/site/groups/f1/reports") {
    return { factId: "f1", reports: [
      { id: "rep-1", title: "代表文章", source: { name: "Fixture" }, timelineAt: at, originalUrl: "https://example.org/1" },
      { id: "other-2", title: longTitle, source: { name: "Fixture" }, timelineAt: at, originalUrl: "https://example.org/2" },
    ] };
  }
  const match = /^\/api\/site\/reports\/(daily|weekly|monthly)\/latest-page$/.exec(path);
  if (match) {
    const kind = match[1] as ReportKind;
    const report: ReportDetail = {
      kind, key: keys[kind], issueNumber: 1, title: "报告宽度", generatedAt: "2026-10-15T00:00:00Z",
      lead: { title: "今日头条", leadParagraph: longText }, leadItemId: "fixture", overview: longText,
      highlights: [], sections: [{ label: "动态", summary: null, items: [{ itemId: "fixture", title: "今日头条", summary: longText, sourceName: "Fixture", sourceUrl: "https://example.org/article", sourceIconUrl: null, firstParty: true, publishedAt: null, available: true }] }],
      flashes: [], cover: null, metrics: {}, readingMinutes: 1, prev: null, next: null, mentions: [],
    };
    return { index: [{ key: report.key, issueNumber: 1 }], report };
  }
});
let web: WebServer;
let chrome: Browser;
let safari: Browser;
before(async () => {
  web = await startWebServer(api);
  chrome = await chromium.launch({ channel: "chromium" });
  safari = await webkit.launch();
});
after(async () => { await chrome?.close(); await safari?.close(); await web?.stop(); });

/** Each page with what widened it: a report's long lead, and an article with its other reports open. */
const PAGES: Array<{ path: string; preview?: boolean; ready: (page: Page, width: number) => Promise<void> }> = [
  ...["daily", "weekly", "monthly"].map((kind) => ({
    path: `/${kind}`,
    ready: async (page: Page) => {
      await expect(page.getByRole("heading", { name: /融资(日|周|月)报/ })).toBeVisible();
    },
  })),
  {
    path: "/items/fit",
    ready: async (page: Page) => {
      await expect(page.getByText("固定推荐理由", { exact: true }).filter({ visible: true })).toBeVisible();
      await expect(page.getByRole("link", { name: "固定主题" }).filter({ visible: true })).toBeVisible();
      await expect(page.getByRole("link", { name: /原文/ }).filter({ visible: true }).first()).toBeVisible();
      await page.getByRole("button", { name: "目录", exact: true }).filter({ visible: true }).click();
      await expect(page.getByRole("dialog", { name: "目录" }).getByRole("link", { name: "第4部分" })).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(page.getByRole("dialog", { name: "目录" })).toBeHidden();
    },
  },
  {
    path: "/items/rep-1",
    ready: async (page: Page, width: number) => {
      // Desktop opens the group in place; phones open it in a sheet.
      if (width < 700) return expect(page.getByRole("heading", { name: "代表文章", exact: true })).toBeVisible();
      await page.getByRole("button", { name: "另外 1 家也报道了" }).filter({ visible: true }).click();
      await expect(page.getByRole("link", { name: longTitle })).toBeVisible();
    },
  },
  {
    path: "/daily",
    preview: true,
    ready: async (page, width) => {
      await expect(page.getByRole("heading", { name: "融资日报" })).toBeVisible();
      await expect(page.getByRole("link", { name: "导出 CSV" })).toBeVisible();
      // The options hold a second link and the file name, which has no break points.
      await page.getByText("选项", { exact: true }).click();
      await expect(page.getByRole("link", { name: /导出（含日期待核 1 笔）/ })).toBeVisible();
      if (width >= 700) {
        await expect(page.getByRole("columnheader", { name: "来源" })).toBeVisible();
      } else {
        await page.getByRole("button", { name: "图南装备" }).click();
        await expect(page.getByRole("dialog", { name: "图南装备" })).toBeVisible();
      }
    },
  },
];

/**
 * What reaches past the screen's right edge: the page's own scrolling width (overflowing text), and boxes
 * drawn past it outside the ones that scroll or clip their content sideways.
 */
function pastEdge(width: number): string[] {
  const clipped = (el: Element) => {
    for (let box = el.parentElement; box; box = box.parentElement) if (getComputedStyle(box).overflowX !== "visible") return true;
    return false;
  };
  const page = document.documentElement.scrollWidth;
  return [
    ...(page > width + 1 ? [`the page scrolls to ${page}px`] : []),
    ...[...document.body.querySelectorAll("*")].flatMap((el) => {
      const box = el.getBoundingClientRect();
      return box.width > 0 && box.right > width + 1 && !clipped(el) ? [`${el.tagName.toLowerCase()} "${el.textContent!.slice(0, 20)}" ends at ${Math.round(box.right)}px`] : [];
    }),
  ];
}

for (const engine of ["Chromium", "WebKit"] as const) test(`${engine}: pages stay within the screen at 320 through 1280 pixels`, async () => {
  for (const width of [393, 320, 669, 711, 941, 1280]) {
    const context = await (engine === "Chromium" ? chrome : safari).newContext({ viewport: { width, height: 873 }, isMobile: width < 941, reducedMotion: "reduce" });
    try {
      const page = await context.newPage();
      for (const { path, preview, ready } of PAGES) {
        if (width === 1280 && !preview) continue;
        if (preview) await context.addCookies([{ url: web.origin, name: "funding-width", value: "yes" }]);
        await visit(page, web.origin + path);
        if (path === "/daily" && (width === 320 || width === 711)) {
          const nav = page.getByRole("navigation", { name: width === 320 ? "底部导航" : "主导航", exact: true }).filter({ visible: true });
          const label = nav.getByRole("link", { name: "融资日报", exact: true }).getByText("融资日报", { exact: true });
          assert.ok(await label.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), `daily tab label at ${width}px`);
        }
        await ready(page, width);
        assert.deepEqual(await page.evaluate(pastEdge, width), [], `${path} at ${width}px`);
      }
    } finally { await context.close(); }
  }
});
