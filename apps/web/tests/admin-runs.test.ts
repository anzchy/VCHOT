import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { addDays, beijingDate } from "@aihot/contracts/time";
import { chromium, expect } from "@playwright/test";
import type {
  CollectionCoverage,
  CollectionCoverageRow,
  CollectionObligation,
} from "@aihot/contracts/collection-coverage";
import { load } from "cheerio";
import {
  fakeApi,
  startWebServer,
  type WebServer,
  visit,
} from "./web-server.ts";

const successAt = "2025-03-07T01:00:00.000Z";
const waitingAt = "2025-03-07T02:10:00.000Z";
const outcomeCalls: string[] = [];
function outcomes(day: string) {
  const reasons = [
    null,
    "duplicate-report",
    "withdrawn",
    "not-listed",
    "no-date",
    "pending-publication",
    "传闻",
    "负面进展",
    "汇总标题",
    "suspected-missed",
  ];
  return {
    day,
    articles: reasons.map((reason, i) => ({
      id: `outcome-${i}`,
      revision: 2,
      title: `原始标题 ${i}`,
      url:
        i === 2 ? "javascript:alert(1)" : `https://example.org/original/${i}`,
      publisherId: "publisher-id",
      discoveries: [{ sourceId: "source-a", at: waitingAt }],
      processingState: i === 1 ? "failed" : "analyzed",
      processingReason: day === "2025-03-02" && i < 4
        ? ["extract-timeout", "provider-refused", "budget-wait", "receipt-unknown"][i]
        : i === 1 ? "processing-failed" : null,
      retryOutcome: i === 1 ? "scheduled" : "recovered",
      retryFailures: i === 1 ? 3 : 1,
      retryAt: i === 1 ? waitingAt : null,
      category: "funding",
      publication: i === 2 ? "withdrawn" : "listed",
      funding: { roundIds: i < 2 ? [1] : [], reason },
    })),
    funding: {
      articles: {},
      rounds: [
        { id: 1, disclosedOn: day, articleIds: ["outcome-0", "outcome-1"] },
      ],
      sources: [{ sourceId: "source-a", rounds: 1, uniqueRounds: 1 }],
      publishers: [{ publisher: "测试发布者", rounds: 1, uniqueRounds: 1 }],
    },
    costs: {
      day: [
        {
          sourceId: "publisher-id",
          service: "fixture",
          model: "模型甲",
          currency: "CNY",
          basis: "actual",
          tariff: null,
          attempts: 1,
          amount: 1.25,
        },
        {
          sourceId: null,
          service: "fixture",
          model: "模型乙",
          currency: "USD",
          basis: "estimated",
          tariff: "current service_prices: input=1, output=2 USD/1M tokens",
          attempts: 2,
          amount: 0.5,
        },
        {
          sourceId: null,
          service: "fixture",
          model: "模型丙",
          currency: null,
          basis: "unpriced",
          tariff: null,
          attempts: 3,
          amount: null,
        },
      ],
      month: [
        {
          sourceId: "publisher-id",
          service: "fixture",
          model: "模型甲",
          currency: "CNY",
          basis: "actual",
          tariff: null,
          attempts: 2,
          amount: 9.75,
        },
        {
          sourceId: null,
          service: "fixture",
          model: "模型乙",
          currency: "CNY",
          basis: "estimated",
          tariff: "recorded-attempt-estimate",
          attempts: 1,
          amount: 0.25,
        },
        {
          sourceId: null,
          service: "fixture",
          model: "模型乙",
          currency: "USD",
          basis: "estimated",
          tariff: "recorded-attempt-estimate",
          attempts: 1,
          amount: 0.75,
        },
        {
          sourceId: null,
          service: "fixture",
          model: "模型丙",
          currency: null,
          basis: "unpriced",
          tariff: null,
          attempts: 1,
          amount: null,
        },
      ],
      budget: {
        currency: "CNY",
        amount: 100,
        scope: "model-only",
        month: day.slice(0, 7),
      },
    },
  };
}
const coverageCalls: string[] = [];
function coverage(day: string): CollectionCoverage {
  const task: CollectionObligation = {
    taskId: 71,
    dueAt: `${day}T05:00:00+08:00`,
    dueKnown: true,
    evidence: "task",
    cancelledAt: null,
    completedAt: null,
    completedBy08: false,
    dueBy08: true,
    detailGap: true,
    emptySuccess: false,
    attempts: [
      {
        id: 201,
        status: "failed",
        startedAt: `${day}T05:00:00+08:00`,
        finishedAt: `${day}T05:01:00+08:00`,
        elapsedMs: 60_000,
        foundCount: 4,
        newCount: 1,
        detailPending: 2,
        detailFailures: 1,
        failureCategory: "detail_failed",
      },
    ],
  };
  const row: CollectionCoverageRow = {
    sourceId: "source-a",
    name: "信源甲",
    configured: true,
    live: true,
    knowledge: "known",
    firstObservedAt: "2025-02-01T00:00:00+08:00",
    state: "detail_failed",
    dueCount: 1,
    cancelledCount: 0,
    completedCount: 0,
    completedBy08: 0,
    finalCompletedAt: null,
    obligations: [task],
    outstandingPrior: [
      { ...task, taskId: 70, dueAt: "2025-02-28T05:00:00+08:00" },
    ],
    drift: {
      enabled: false,
      kind: false,
      tier: false,
      participation: false,
      interval: true,
      timezone: true,
      selectors: true,
      config: true,
    },
  };
  const rows: CollectionCoverageRow[] = [
    row,
    ...Array.from({ length: 16 }, (_, index) => ({
      ...row,
      sourceId: `page-${index + 1}`,
      name: `分页 ${index + 1}`,
      knowledge: "known" as const,
      state: "empty_success" as const,
      dueCount: 1,
      completedCount: 1,
      completedBy08: 1,
      finalCompletedAt: `${day}T06:00:00+08:00`,
      obligations: [
        {
          ...task,
          taskId: 80 + index,
          completedAt: `${day}T06:00:00+08:00`,
          completedBy08: true,
          detailGap: false,
          emptySuccess: true,
          attempts: [],
        },
      ],
      outstandingPrior: [],
      drift: null,
    })),
  ];
  rows[1] = {
    ...rows[1]!,
    knowledge: "unknown",
    state: "unknown",
    dueCount: null,
    completedCount: 0,
    completedBy08: 0,
    obligations: [],
    live: false,
    finalCompletedAt: null,
  };
  rows[2] = {
    ...rows[2]!,
    state: "paused",
    dueCount: 0,
    completedCount: 0,
    completedBy08: 0,
    cancelledCount: 1,
    obligations: [
      { ...task, taskId: 72, cancelledAt: `${day}T04:00:00+08:00` },
    ],
    finalCompletedAt: null,
  };
  if (day === "2025-03-06")
    rows[16] = {
      ...rows[16]!,
      name: "失败第 6 页",
      state: "failed",
      completedCount: 0,
      completedBy08: 0,
      finalCompletedAt: null,
      obligations: rows[16]!.obligations.map((task) => ({
        ...task,
        completedAt: null,
        completedBy08: false,
        emptySuccess: false,
      })),
    };
  if (day === "2025-03-02") {
    for (const [index, name, state, category] of [
      [14, "应采逾期来源", "overdue", null],
      [15, "普通失败来源", "failed", "collection_failed"],
      [16, "请求超时来源", "timeout", "request_timeout"],
    ] as const) rows[index] = {
      ...rows[index]!, name, state, completedCount: 0, completedBy08: 0, finalCompletedAt: null,
      obligations: [{ ...task, taskId: 300 + index, detailGap: false, completedAt: null,
        attempts: category ? [Object.assign({ ...task.attempts[0]!, detailPending: 0, detailFailures: 0, failureCategory: category },
          { error: "DO_NOT_DISPLAY_DIAGNOSTIC_ERROR", config: { token: "DO_NOT_DISPLAY_DIAGNOSTIC_SECRET" } })] : [],
      }],
    };
  }
  if (day === "2025-03-04")
    rows[3] = {
      ...rows[3]!,
      obligations: rows[3]!.obligations.map((task) => ({
        ...task,
        dueBy08: false,
      })),
    };
  return {
    day,
    timezone: "Asia/Shanghai",
    checkedAt: `${day}T09:00:00+08:00`,
    cutoffAt: `${day}T08:00:00+08:00`,
    cutoffReached: day !== "2025-03-05",
    rows:
      day === "2025-03-01"
        ? []
        : day === "2025-03-03"
          ? rows.map((row) => ({
              ...row,
              knowledge: "unknown",
              state: "unknown",
              dueCount: null,
              completedCount: 0,
              completedBy08: 0,
              finalCompletedAt: null,
              obligations: [],
              outstandingPrior: [],
            }))
          : rows,
    switches: {
      apiConfig: {
        collectionEnabled: true,
        modelCallsEnabled: false,
        publishAllEnabled: true,
        fixedSourceIntervals: true,
      },
      worker: null,
      workerStatus: "stale",
      workerAt: `${day}T07:00:00+08:00`,
      workerRelease: "fixture-release",
    },
    queuesKnown: true,
    queues: [
      {
        name: "sources.fetch",
        state: "retry",
        count: 2,
        oldestAt: `${day}T06:00:00+08:00`,
      },
    ],
  };
}
const api = fakeApi((url, res, req) => {
  if (!url.pathname.startsWith("/api/admin/")) return;
  const cookie = req.headers.cookie ?? "";
  if (!cookie) {
    res.statusCode = 401;
    return { code: "unauthorized" };
  }
  if (url.pathname === "/api/admin/me")
    return { name: "虚构维护者", csrf: "fixture", dev: false };
  if (url.pathname === "/api/admin/nav-counts") return {};
  if (url.pathname === "/api/admin/runs/collection") {
    const day = url.searchParams.get("day")!;
    coverageCalls.push(day);
    return {
      ...coverage(day),
      error: "DO_NOT_DISPLAY_RAW_ERROR",
      config: { token: "DO_NOT_DISPLAY_SECRET" },
    };
  }
  if (url.pathname === "/api/admin/runs/outcomes") {
    const day = url.searchParams.get("day")!;
    outcomeCalls.push(day);
    const result = outcomes(day);
    if (day === "2025-03-01") {
      result.articles = [];
      result.funding = {
        articles: {},
        rounds: [],
        sources: [],
        publishers: [],
      };
      result.costs.day = [];
      result.costs.month = [];
    }
    return result;
  }
  if (url.pathname === "/api/admin/runs") {
    return {
      checkedAt: waitingAt,
      processes: [],
      jobs: [],
      queues: [],
      failedJobs: [],
      lagging: [],
      grouping: { waiting: 0, needsAttention: 0, items: [] },
      receipts: { counts: {}, issues: [] },
      deliveries: ["selected", "edition"].map((kind, i) => ({
        id: i + 1,
        target_key: `fixture-${kind}`,
        subject_kind: kind,
        subject_id: "history",
        status: "unknown",
        updated_at: waitingAt,
      })),
      errors: [],
      retrying: { count: 0, next: null },
      timeline: [],
      ingest: [],
      fundingHealth: cookie.endsWith("disabled")
        ? null
        : cookie.endsWith("empty")
          ? { lastSuccess: null, oldestPendingChangeAt: null }
          : {
              lastSuccess: {
                at: successAt,
                suspectedMissed: 7,
                roundups: 2,
                skipped: { 汇总标题: 2, 传闻: 3 },
              },
              oldestPendingChangeAt: waitingAt,
            },
    };
  }
});

let web: WebServer;
before(async () => {
  web = await startWebServer(api);
});
after(() => web?.stop());

const runs = (cookie?: string) =>
  fetch(`${web.origin}/admin/runs`, {
    redirect: "manual",
    headers: cookie ? { cookie: `aihot_admin=${cookie}` } : {},
  });

test("the runs page shows the private funding health snapshot and queue age independently of the job list", async () => {
  const denied = await runs();
  assert.equal(denied.status, 302);
  assert.match(denied.headers.get("location") ?? "", /\/api\/auth\/login/);
  const response = await runs("filled");
  assert.equal(response.status, 200, web.logs());
  assert.match(response.headers.get("cache-control") ?? "", /no-store/);
  const $ = load(await response.text());
  const card = $("section").filter((_, el) =>
    $(el).children().first().text().includes("融资解析健康"),
  );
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
    await context.addCookies([
      { name: "aihot_admin", value: "filled", url: web.origin },
    ]);
    const page = await context.newPage();
    await visit(page, `${web.origin}/admin/runs`);
    const rows = page.getByRole("row");
    await rows
      .filter({ hasText: "fixture-edition" })
      .getByRole("button", { name: "处理", exact: true })
      .click();
    await page.getByRole("dialog").getByRole("combobox").selectOption("resend");
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "取消", exact: true })
      .click();
    await rows
      .filter({ hasText: "fixture-selected" })
      .getByRole("button", { name: "处理", exact: true })
      .click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("精选推送已停用");
    await expect(dialog.locator('option[value="resend"]')).toHaveCount(0);
    await expect(dialog.getByRole("combobox")).toHaveValue("sent");
    await expect(dialog.locator("option")).toHaveCount(2);
  } finally {
    await browser.close();
  }
});

test("collection results stay private, distinguish discovery/disclosure and retain currency and unpriced warnings", async () => {
  const denied = await fetch(
    `${web.origin}/admin/runs/collection?day=2025-03-07`,
    {
      redirect: "manual",
    },
  );
  assert.equal(denied.status, 302);
  const res = await fetch(
    `${web.origin}/admin/runs/collection?day=2025-03-07`,
    {
      headers: { cookie: "aihot_admin=filled" },
    },
  );
  assert.equal(res.status, 200);
  assert.match(res.headers.get("cache-control") ?? "", /no-store/);
  const html = await res.text();
  assert.doesNotMatch(html, /DO_NOT_DISPLAY_RAW_ERROR|DO_NOT_DISPLAY_SECRET/);
  const $ = load(html);
  assert.match($("main").text(), /发现日文章/);
  assert.match($("main").text(), /披露日确认轮次/);
  assert.match($("main").text(), /采集覆盖/);
  assert.match($("main").text(), /不能据此判断零融资/);
  assert.match($("main").text(), /CNY.*1.25/);
  assert.match($("main").text(), /USD.*0.5/);
  assert.match($("main").text(), /未计价 3 次尝试/);
  assert.match($("main").text(), /CNY 实际合计 1.250000/);
  assert.match($("main").text(), /USD 估算合计 0.500000/);
  const monthly = $("section").filter(
    (_, el) => $(el).find("h2").first().text() === "北京月模型费用",
  );
  assert.match(monthly.text(), /CNY 实际合计 9.750000/);
  assert.match(monthly.text(), /CNY 估算合计 0.250000/);
  assert.match(monthly.text(), /USD 估算合计 0.750000/);
  assert.match(monthly.text(), /未计价 1 次尝试/);
  assert.equal($('a[href^="javascript:"]').length, 0);
  assert.equal($('a[href="https://example.org/original/0"]').length, 1);
});

test("collection date navigation and source drill-down work at desktop and phone widths without automatic date overwrite", async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    for (const width of [1280, 320]) {
      const context = await browser.newContext({
        viewport: { width, height: 900 },
      });
      await context.addCookies([
        { name: "aihot_admin", value: "filled", url: web.origin },
      ]);
      const page = await context.newPage();
      await visit(page, `${web.origin}/admin/runs/collection?day=2025-03-07`);
      await expect(page.getByLabel("北京日期")).toHaveValue("2025-03-07");
      await page
        .locator("summary")
        .filter({ hasText: "source-a" })
        .last()
        .click();
      await expect(
        page.getByRole("link", { name: "原始标题 0", exact: true }),
      ).toBeVisible();
      await expect(
        page.getByText("融资结果：疑似漏分", { exact: true }).first(),
      ).toBeVisible();
      assert.ok(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth,
        ),
        `${width}px no horizontal page overflow`,
      );
      await expect(page.getByText("关联轮次：#1", { exact: true })).toHaveCount(
        2,
      );
      await page.getByLabel("北京日期").fill("2025-03-05");
      await page.getByRole("button", { name: "查看日期", exact: true }).click();
      await expect(page).toHaveURL(/day=2025-03-05/);
      await page.reload();
      await expect(page.getByLabel("北京日期")).toHaveValue("2025-03-05");
      await page.getByRole("link", { name: "前一天", exact: true }).click();
      await expect(page).toHaveURL(/day=2025-03-04/);
      await page.goBack();
      await expect(page.getByLabel("北京日期")).toHaveValue("2025-03-05");
      await page.getByRole("link", { name: "返回运行页", exact: true }).click();
      await page
        .getByRole("link", { name: "逐源结果对账", exact: true })
        .click();
      await expect(page).toHaveURL(/collection\?day=2025-03-05/);
      await context.close();
    }
  } finally {
    await browser.close();
  }
});

test("collection missing date redirects to yesterday in Beijing on document and data requests", async () => {
  for (const suffix of ["", ".data"]) {
    const response = await fetch(
      `${web.origin}/admin/runs/collection${suffix}`,
      {
        redirect: "manual",
        headers: { cookie: "aihot_admin=filled" },
      },
    );
    const expected = `/admin/runs/collection?day=${addDays(beijingDate(new Date()), -1)}`;
    if (suffix)
      assert.match(
        await response.text(),
        new RegExp(expected.replace("?", "\\?")),
      );
    else {
      assert.equal(response.status, 302);
      assert.equal(response.headers.get("location"), expected);
    }
  }
});

test("empty outcomes retain pending coverage and avoid claiming zero funding or zero cost", async () => {
  const response = await fetch(
    `${web.origin}/admin/runs/collection?day=2025-03-01`,
    {
      headers: { cookie: "aihot_admin=filled" },
    },
  );
  assert.equal(response.status, 200);
  const $ = load(await response.text());
  assert.match($("main").text(), /采集覆盖/);
  assert.match($("main").text(), /暂无发现记录/);
  assert.match($("main").text(), /暂无可见确认轮次/);
  assert.match($("main").text(), /不能据此确认没有费用/);
  assert.doesNotMatch($("main").text(), /0 笔|费用 0/);
});

test("coverage totals keep unknown denominators separate and expand task debt, drift, switches and source result links", async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    for (const width of [1280, 320]) {
      const context = await browser.newContext({
        viewport: { width, height: 900 },
      });
      await context.addCookies([
        { name: "aihot_admin", value: "filled", url: web.origin },
      ]);
      const page = await context.newPage();
      await visit(page, `${web.origin}/admin/runs/collection?day=2025-03-07`);
      await expect(
        page.getByRole("heading", { name: "采集覆盖", exact: true }),
      ).toBeVisible();
      await expect(
        page.getByText("已知应采任务", { exact: true }),
      ).toBeVisible();
      await expect(page.getByText("覆盖未收齐", { exact: true })).toBeVisible();
      await expect(
        page.getByText("15 项（已知部分）", { exact: true }),
      ).toBeVisible();
      await expect(
        page.getByText("14 / 15 项", { exact: true }).first(),
      ).toBeVisible();
      await expect(
        page.getByText("1 个来源历史未知或不完整", { exact: true }),
      ).toBeVisible();
      await expect(
        page.getByText("历史未知", { exact: true }).first(),
      ).toBeVisible();
      await expect(
        page.getByText("worker 心跳已过期", { exact: true }),
      ).toBeVisible();
      assert.ok(
        !(await page
          .getByText("任务 #71", { exact: true })
          .first()
          .isVisible()),
      );
      await page.locator("summary").filter({ hasText: "信源甲" }).click();
      await expect(
        page.getByText("任务 #71", { exact: true }).first(),
      ).toBeVisible();
      await expect(
        page.getByText("详情失败", { exact: true }).first(),
      ).toBeVisible();
      await expect(
        page.getByText("前日未清任务", { exact: true }),
      ).toBeVisible();
      await expect(
        page.getByText("间隔、时区、选择器、完整配置", { exact: true }),
      ).toBeVisible();
      await page
        .getByRole("link", { name: "查看 source-a 文章结果", exact: true })
        .click();
      await expect(
        page.getByRole("link", { name: "原始标题 0", exact: true }),
      ).toBeVisible();
      const text = await page.locator("main").innerText();
      assert.doesNotMatch(
        text,
        /DO_NOT_DISPLAY_RAW_ERROR|DO_NOT_DISPLAY_SECRET|0 笔融资|全部收齐/,
      );
      assert.ok(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth,
        ),
      );
      await page.getByLabel("北京日期").fill("2025-03-05");
      await page.getByRole("button", { name: "查看日期", exact: true }).click();
      await expect(
        page.getByText("08:00 截止尚未到达", { exact: true }),
      ).toBeVisible();
      assert.ok(
        coverageCalls.includes("2025-03-05") &&
          outcomeCalls.includes("2025-03-05"),
      );
      await context.close();
    }
  } finally {
    await browser.close();
  }
});

test("entirely unknown source history never becomes a zero-over-zero completion ratio", async () => {
  const response = await fetch(
    `${web.origin}/admin/runs/collection?day=2025-03-03`,
    { headers: { cookie: "aihot_admin=filled" } },
  );
  assert.equal(response.status, 200);
  const $ = load(await response.text());
  assert.match($("main").text(), /17 个来源历史未知或不完整/);
  assert.doesNotMatch($("main").text(), /0 \/ 0 项|任务无已知缺口/);
});

test("the 08:00 numerator contains only tasks in its due-by-cutoff denominator", async () => {
  const response = await fetch(
    `${web.origin}/admin/runs/collection?day=2025-03-04`,
    { headers: { cookie: "aihot_admin=filled" } },
  );
  assert.equal(response.status, 200);
  const $ = load(await response.text());
  assert.match($("main").text(), /13 \/ 14 项/);
});

test("date links stay paired and attention sources precede healthy sources on phone and desktop", async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    for (const width of [320, 1280]) {
      const context = await browser.newContext({
        viewport: { width, height: 900 },
      });
      await context.addCookies([
        { name: "aihot_admin", value: "filled", url: web.origin },
      ]);
      const page = await context.newPage();
      await visit(page, `${web.origin}/admin/runs/collection?day=2025-03-06`);
      const previous = await page
        .getByRole("link", { name: "前一天", exact: true })
        .boundingBox();
      const next = await page
        .getByRole("link", { name: "后一天", exact: true })
        .boundingBox();
      assert.ok(
        previous && next && previous.y === next.y,
        "previous and next day links share one line",
      );
      const summaries = await page
        .getByRole("heading", { name: "逐源采集任务", exact: true })
        .locator("xpath=ancestor::section")
        .locator("summary")
        .allTextContents();
      assert.match(summaries[0]!, /信源甲/);
      assert.match(summaries[1]!, /分页 1/);
      assert.match(summaries[2]!, /失败第 6 页/);
      assert.match(summaries[3]!, /分页 2/);
      assert.match(summaries[4]!, /分页 3/);
      assert.ok(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      );
      await context.close();
    }
  } finally {
    await browser.close();
  }
});


test("request timeout diagnostics remain distinct from ordinary failure and overdue on desktop and phone", async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    for (const width of [1280, 320]) {
      const context = await browser.newContext({ viewport: { width, height: 900 } });
      await context.addCookies([{ name: "aihot_admin", value: "filled", url: web.origin }]);
      const page = await context.newPage();
      await visit(page, `${web.origin}/admin/runs/collection?day=2025-03-02`);
      const section = page.getByRole("heading", { name: "逐源采集任务", exact: true }).locator("xpath=ancestor::section");
      const summaries = await section.locator("summary").allTextContents();
      const timeoutIndex = summaries.findIndex((text) => text.includes("请求超时来源"));
      const healthyIndex = summaries.findIndex((text) => text.includes("分页 3"));
      assert.ok(timeoutIndex >= 0 && timeoutIndex < healthyIndex, "timeout sources retain attention priority");
      for (const [name, state] of [["请求超时来源", "请求超时"], ["普通失败来源", "采集失败"], ["应采逾期来源", "应采已逾期"]]) {
        const source = section.locator("details").filter({ has: page.locator("summary").filter({ hasText: name }) });
        await expect(source.locator("summary").getByText(state!, { exact: true })).toBeVisible();
        await source.locator("summary").click();
        if (name === "请求超时来源") await expect(source.getByText("原因类别：请求超时", { exact: true })).toBeVisible();
        if (name === "普通失败来源") await expect(source.getByText("原因类别：采集失败", { exact: true })).toBeVisible();
        if (name === "应采逾期来源") await expect(source.getByText("没有已记录的采集尝试；不能推断已执行。", { exact: true })).toBeVisible();
      }
      await expect(page.getByText("15 项（已知部分）", { exact: true })).toBeVisible();
      await expect(page.getByText("11 / 15 项", { exact: true }).first()).toBeVisible();
      await section.locator("summary").filter({ hasText: "信源甲" }).click();
      await page.getByRole("link", { name: "查看 source-a 文章结果", exact: true }).click();
      for (const reason of ["正文提取请求超时", "服务明确拒绝请求", "预算窗口等待", "请求回执结果未知"]) {
        await expect(page.getByText(`原因：${reason}`, { exact: true })).toBeVisible();
      }
      assert.doesNotMatch(await page.content(), /DO_NOT_DISPLAY_DIAGNOSTIC_ERROR|DO_NOT_DISPLAY_DIAGNOSTIC_SECRET/);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await context.close();
    }
  } finally { await browser.close(); }
});
