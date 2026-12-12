import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { chromium, expect } from "@playwright/test";
import { load } from "cheerio";
import { fakeApi, startWebServer, type WebServer, visit } from "./web-server.ts";

const successAt = "2025-03-07T01:00:00.000Z";
const waitingAt = "2025-03-07T02:10:00.000Z";
const api = fakeApi((url, res, req) => {
  if (!url.pathname.startsWith("/api/admin/")) return;
  const cookie = req.headers.cookie ?? "";
  if (!cookie) { res.statusCode = 401; return { code: "unauthorized" }; }
  if (url.pathname === "/api/admin/me") return { name: "虚构维护者", csrf: "fixture", dev: false };
  if (url.pathname === "/api/admin/nav-counts") return {};
  if (url.pathname === "/api/admin/runs") {
    return {
      checkedAt: waitingAt, processes: [], jobs: [], queues: [], failedJobs: [], lagging: [],
      grouping: { waiting: 0, needsAttention: 0, items: [] },
      receipts: { counts: {}, issues: [] }, deliveries: ["selected", "edition"].map((kind, i) => ({ id: i + 1, target_key: `fixture-${kind}`, subject_kind: kind, subject_id: "history", status: "unknown", updated_at: waitingAt })), errors: [], retrying: { count: 0, next: null },
      timeline: [], ingest: [],
      fundingHealth: cookie.endsWith("disabled") ? null : cookie.endsWith("empty")
        ? { lastSuccess: null, oldestPendingChangeAt: null }
        : { lastSuccess: { at: successAt, suspectedMissed: 7, roundups: 2, skipped: { 汇总标题: 2, 传闻: 3 } }, oldestPendingChangeAt: waitingAt },
    };
  }
});

let web: WebServer;
before(async () => { web = await startWebServer(api); });
after(() => web?.stop());

const runs = (cookie?: string) => fetch(`${web.origin}/admin/runs`, {
  redirect: "manual", headers: cookie ? { cookie: `aihot_admin=${cookie}` } : {},
});

test("the runs page shows the private funding health snapshot and queue age independently of the job list", async () => {
  const denied = await runs();
  assert.equal(denied.status, 302);
  assert.match(denied.headers.get("location") ?? "", /\/api\/auth\/login/);
  const response = await runs("filled");
  assert.equal(response.status, 200, web.logs());
  assert.match(response.headers.get("cache-control") ?? "", /no-store/);
  const $ = load(await response.text());
  const card = $("section").filter((_, el) => $(el).children().first().text().includes("融资解析健康"));
  assert.equal(card.length, 1);
  assert.match(card.text(), /疑似漏收\s*7/);
  assert.match(card.text(), /汇总稿\s*2/);
  assert.match(card.text(), /汇总标题\s*2/);
  assert.match(card.text(), /传闻\s*3/);
  assert.equal(card.find(`time[datetime="${successAt}"]`).length, 1);
  assert.equal(card.find(`time[datetime="${waitingAt}"]`).length, 1);
});

test("the runs page shows an empty snapshot or omits the card when the module is not installed", async () => {
  const empty = await runs("empty");
  assert.equal(empty.status, 200, web.logs());
  const $ = load(await empty.text());
  assert.match($("main").text(), /融资解析健康/);
  assert.match($("main").text(), /尚无成功重建/);
  assert.match($("main").text(), /无待处理变化/);
  const disabled = await runs("disabled");
  assert.equal(disabled.status, 200, web.logs());
  assert.doesNotMatch(await disabled.text(), /融资解析健康/);
});


test("38-F3 historical selected delivery can be resolved but cannot offer resend", async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext();
    await context.addCookies([{ name: "aihot_admin", value: "filled", url: web.origin }]);
    const page = await context.newPage();
    await visit(page, `${web.origin}/admin/runs`);
    const rows = page.getByRole("row");
    await rows.filter({ hasText: "fixture-edition" }).getByRole("button", { name: "处理", exact: true }).click();
    await page.getByRole("dialog").getByRole("combobox").selectOption("resend");
    await page.getByRole("dialog").getByRole("button", { name: "取消", exact: true }).click();
    await rows.filter({ hasText: "fixture-selected" }).getByRole("button", { name: "处理", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("精选推送已停用");
    await expect(dialog.locator('option[value="resend"]')).toHaveCount(0);
    await expect(dialog.getByRole("combobox")).toHaveValue("sent");
    await expect(dialog.locator("option")).toHaveCount(2);
  } finally { await browser.close(); }
});
