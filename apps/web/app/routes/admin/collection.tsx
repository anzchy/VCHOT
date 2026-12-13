import { coverageForDisplay } from "../../features/admin/collection-coverage-view";
import { useState } from "react";
import { Form, redirect } from "react-router";
import type { Route } from "./+types/collection";
import type { CollectionCoverage } from "@aihot/contracts/collection-coverage";
import {
  Coverage,
  sourceResultsId,
} from "../../features/admin/collection-coverage";
import type {
  CollectionCost,
  CollectionOutcomes,
} from "@aihot/contracts/admin";
import { addDays, beijingDate } from "@aihot/contracts/time";
import { CATEGORIES } from "@aihot/industry/taxonomy";
import { SITE } from "@aihot/site";
import { pagePathname } from "../../lib/api.server";
import { adminGet } from "../../lib/admin.server";
import { Link } from "../../lib/link";
import {
  AdminPage,
  Badge,
  Button,
  Card,
  Empty,
  Input,
  Stat,
} from "../../features/admin/ui";
import { bj, num } from "../../features/admin/format";

export async function loader({ request }: Route.LoaderArgs) {
  const url = new URL(request.url);
  if (!url.searchParams.has("day")) {
    // Canonical date in the address survives reloads and browser history, even after Beijing midnight.
    url.searchParams.set("day", addDays(beijingDate(new Date()), -1));
    throw redirect(pagePathname(request) + url.search);
  }
  const [result, coverage] = await Promise.all([
    adminGet<CollectionOutcomes>(
      request,
      `/api/admin/runs/outcomes?${url.searchParams}`,
    ),
    adminGet<CollectionCoverage>(
      request,
      `/api/admin/runs/collection?${url.searchParams}`,
    ),
  ]);
  return {
    result,
    coverage: coverageForDisplay(coverage),
    today: beijingDate(new Date()),
  };
}
export const meta: Route.MetaFunction = () => [
  { title: `逐源结果对账 · ${SITE.name} 后台` },
];
export const headers: Route.HeadersFunction = () => ({
  "Cache-Control": "no-store",
});

const LABELS: Record<string, string> = {
  analyzed: "已分析",
  failed: "处理失败",
  blocked: "已拦截",
  skipped: "已跳过",
  pending: "待处理",
  queued: "已排队",
  extracting: "正文处理中",
  analyzing: "分析中",
  listed: "公开列表可见",
  unpublished: "未发布",
  public: "未进入公开列表",
  "summary-only": "仅摘要",
  withdrawn: "已撤回",
  "extract-timeout": "正文提取请求超时",
  "provider-refused": "服务明确拒绝请求",
  "budget-wait": "预算窗口等待",
  "receipt-unknown": "请求回执结果未知",
  "extract-failed": "正文提取失败",
  "processing-failed": "处理失败",
  "processing-blocked": "处理拦截",
  "processing-skipped": "处理跳过",
  "retry-scheduled": "已安排重试",
  scheduled: "已安排重试",
  recovered: "失败后已恢复",
  none: "无重试结果",
  "duplicate-report": "重复报道",
  "not-listed": "隐藏或不可见",
  "no-date": "无日期",
  "pending-publication": "待发布",
  "suspected-missed": "疑似漏分",
  "not-confirmed": "尚未确认轮次",
  "date-pending": "日期待核",
  "operator-excluded": "人工排除统计",
};
const label = (value: string) => LABELS[value] ?? value;
function originalUrl(value: string) {
  try {
    const url = new URL(value);
    return ["https:", "http:"].includes(url.protocol) &&
      !url.username &&
      !url.password
      ? url.href
      : null;
  } catch {
    return null;
  }
}
function Costs({ title, rows }: { title: string; rows: CollectionCost[] }) {
  const totals = new Map<
    string,
    { currency: string; basis: string; amount: number }
  >();
  let unpriced = 0;
  for (const row of rows) {
    if (row.amount === null || row.basis === "unpriced") {
      unpriced += row.attempts;
      continue;
    }
    const key = `${row.currency}:${row.basis}`;
    const total = totals.get(key) ?? {
      currency: row.currency ?? "币种未知",
      basis: row.basis,
      amount: 0,
    };
    total.amount += row.amount;
    totals.set(key, total);
  }
  return (
    <Card title={title} className="min-w-0">
      <p className="mb-3 text-ui-caption-lg text-ink-3">
        按币种、计价依据和发布者来源分别列出；失败与重试也列入核对。不换汇、不合并币种，未计价不代表免费。
      </p>
      <div className="mb-4 flex flex-wrap gap-2">
        {[...totals].map(([key, total]) => (
          <Badge key={key}>
            {total.currency}{" "}
            {total.basis === "actual" ? "实际合计" : "估算合计"}{" "}
            {num(total.amount, 6)}
          </Badge>
        ))}
        <Badge tone={unpriced ? "warn" : "muted"}>
          未计价 {unpriced} 次尝试
        </Badge>
      </div>
      {!rows.length ? (
        <Empty>没有已记录的模型尝试，不能据此确认没有费用。</Empty>
      ) : (
        <ul className="space-y-3">
          {rows.map((row, i) => (
            <li
              key={i}
              className="break-words rounded-control bg-surface-2 p-3 text-ui-label"
            >
              <div className="mb-1 flex flex-wrap items-center gap-2">
                <Badge tone={row.basis === "unpriced" ? "warn" : "muted"}>
                  {row.basis === "actual"
                    ? "实际费用"
                    : row.basis === "estimated"
                      ? "估算费用"
                      : "未计价"}
                </Badge>
                <strong>
                  {row.currency ?? "币种未知"}{" "}
                  {row.amount === null ? "金额未知" : num(row.amount, 6)}
                </strong>
                <span>{row.attempts} 次尝试</span>
              </div>
              <p>
                {row.service} / {row.model}
              </p>
              <p className="text-ink-3">
                归属发布者来源：{row.sourceId ?? "未归属（不能分摊给发现页面）"}
              </p>
              {row.tariff && (
                <p className="mt-1 break-all text-ui-caption text-ink-3">
                  价格依据：
                  {row.tariff === "recorded-attempt-estimate"
                    ? "原尝试记录的估算金额"
                    : row.tariff}
                </p>
              )}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
export default function CollectionAdmin({ loaderData }: Route.ComponentProps) {
  const { result: r, coverage, today } = loaderData;
  const [openSource, setOpenSource] = useState<string | null>(null);
  const bySource = new Map<string, CollectionOutcomes["articles"]>();
  for (const article of r.articles)
    for (const discovery of article.discoveries) {
      const articles = bySource.get(discovery.sourceId) ?? [];
      articles.push(article);
      bySource.set(discovery.sourceId, articles);
    }
  for (const source of r.funding?.sources ?? [])
    if (!bySource.has(source.sourceId)) bySource.set(source.sourceId, []);
  for (const source of coverage.rows)
    if (!bySource.has(source.sourceId)) bySource.set(source.sourceId, []);
  const countReasons = (articles: CollectionOutcomes["articles"]) => {
    const counts = new Map<string, number>();
    for (const article of articles) {
      const reason =
        article.funding?.reason ??
        (article.funding?.roundIds.length
          ? "确认轮次成员"
          : "融资分类结果不可用");
      counts.set(reason, (counts.get(reason) ?? 0) + 1);
    }
    return counts;
  };
  const reasons = countReasons(r.articles);
  return (
    <AdminPage
      title="逐源结果对账"
      subtitle={`${r.day} · 北京日；当前读取结果，撤回、修订和重建会改变归属。`}
      actions={
        <Link to={`/admin/runs?day=${r.day}`} className="text-accent">
          返回运行页
        </Link>
      }
    >
      <Form
        method="get"
        key={r.day}
        className="mb-5 flex flex-wrap items-end gap-3"
      >
        <div className="flex min-w-0 items-end gap-3">
          <label className="min-w-0" htmlFor="collection-day">
            <span className="mb-1 block text-ui-caption-lg">北京日期</span>
            <Input
              id="collection-day"
              type="date"
              name="day"
              required
              max={today}
              defaultValue={r.day}
            />
          </label>
          <Button type="submit">查看日期</Button>
        </div>
        <nav
          aria-label="日期翻页"
          className="flex h-9 items-center gap-3 whitespace-nowrap"
        >
          <Link
            className="text-ui-label text-accent"
            to={`?day=${addDays(r.day, -1)}`}
          >
            前一天
          </Link>
          {r.day < today && (
            <Link
              className="text-ui-label text-accent"
              to={`?day=${addDays(r.day, 1)}`}
            >
              后一天
            </Link>
          )}
        </nav>
      </Form>
      <Coverage value={coverage} onShowResults={setOpenSource} />
      <div className="mb-5 grid gap-3 sm:grid-cols-2">
        <Stat
          label="发现日文章"
          value={r.articles.length ? `${r.articles.length} 篇` : "暂无发现记录"}
          hint="按当天发现账本去重；不推断缺失的历史发现。"
        />
        <Stat
          label="披露日确认轮次"
          value={
            r.funding
              ? r.funding.rounds.length
                ? `${r.funding.rounds.length} 笔`
                : "暂无可见确认轮次"
              : "融资结果不可用"
          }
          hint="按北京首次披露日和当前可见性守卫计数，与发现日文章不是同一集合。"
        />
      </div>
      <Card title="披露日轮次成员" className="mb-5">
        <ul className="space-y-3 text-ui-label">
          {r.funding?.rounds.map((round) => (
            <li key={round.id} className="break-words">
              <strong>轮次 #{round.id}</strong> · 首次披露 {round.disclosedOn}
              <div className="mt-1 flex flex-wrap gap-2">
                {round.articleIds.map((id) => (
                  <Link
                    key={id}
                    className="break-all text-accent"
                    to={`/admin/content/${encodeURIComponent(id)}`}
                  >
                    {id}
                  </Link>
                ))}
              </div>
            </li>
          ))}
        </ul>
        {!r.funding?.rounds.length && (
          <Empty>暂无通过当前守卫的披露日轮次成员。</Empty>
        )}
      </Card>
      <Card title="发现文章的当前结果" className="mb-5">
        <div className="flex flex-wrap gap-2">
          {[...reasons].map(([reason, count]) => (
            <Badge
              key={reason}
              tone={reason === "suspected-missed" ? "warn" : "muted"}
            >
              {label(reason)} {count} 篇
            </Badge>
          ))}
        </div>
        {!reasons.size && <Empty>无可核对的发现记录。</Empty>}
        <p className="mt-3 text-ui-caption-lg text-ink-3">
          传闻、负面、汇总、重复报道、无日期、隐藏与疑似漏分均按当前结果列出；不把待处理条目视为确认融资。
        </p>
      </Card>
      <Card title="逐源查看" className="mb-5">
        <p className="mb-3 text-ui-caption-lg text-ink-3">
          按独立来源 ID
          计发现；同一文章可由多个来源发现。贡献轮次按披露日，不是文章数量；多源轮次可在多源分别出现，全局只计一笔。
        </p>
        <div className="space-y-3">
          {[...bySource]
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([id, articles]) => {
              const contribution = r.funding?.sources.find(
                (source) => source.sourceId === id,
              );
              return (
                <details
                  key={id}
                  open={openSource === id || undefined}
                  className="min-w-0 rounded-control border border-line p-3"
                >
                  <summary className="cursor-pointer break-all text-ui-label-lg font-medium">
                    <span>{id}</span>
                    <span className="ml-2 text-ui-caption text-ink-3">
                      发现 {articles.length} 篇 ·{" "}
                      {contribution
                        ? `贡献 ${contribution.rounds} 笔 / 独有 ${contribution.uniqueRounds} 笔`
                        : "无已记录的披露日贡献"}
                    </span>
                  </summary>
                  <div
                    id={sourceResultsId(id)}
                    className="mt-3 flex flex-wrap gap-2"
                  >
                    {[...countReasons(articles)].map(([reason, count]) => (
                      <Badge key={reason}>
                        {label(reason)} {count} 篇
                      </Badge>
                    ))}
                  </div>
                  {!articles.length && (
                    <p className="mt-3 text-ui-label text-ink-3">
                      当天无发现文章，贡献可能来自跨日发现；不推断采集完整。
                    </p>
                  )}
                  <ul className="mt-3 divide-y divide-line">
                    {articles.map((article) => {
                      const url = originalUrl(article.url);
                      return (
                        <li
                          key={article.id}
                          className="min-w-0 py-3 text-ui-label"
                        >
                          <div className="break-words font-medium">
                            {url ? (
                              <a
                                href={url}
                                target="_blank"
                                rel="noreferrer noopener"
                                className="text-accent"
                              >
                                {article.title || "无原始标题"}
                              </a>
                            ) : (
                              article.title || "无原始标题"
                            )}
                          </div>
                          <Link
                            className="mt-1 block break-all text-ui-caption text-accent"
                            to={`/admin/content/${encodeURIComponent(article.id)}`}
                          >
                            文章 ID：{article.id} · 版本 {article.revision}
                          </Link>
                          <p className="mt-2 break-all text-ink-3">
                            发布者来源：{article.publisherId} · 发现{" "}
                            {bj(
                              article.discoveries.find((d) => d.sourceId === id)
                                ?.at,
                              true,
                            )}
                          </p>
                          <p className="mt-1">
                            {label(article.processingState)} · 分类{" "}
                            {CATEGORIES.find(
                              (category) => category.key === article.category,
                            )?.label ??
                              article.category ??
                              "未分类"}{" "}
                            · {label(article.publication)}
                          </p>
                          <p className="mt-1">
                            融资结果：
                            {article.funding
                              ? article.funding.reason
                                ? label(article.funding.reason)
                                : article.funding.roundIds.length
                                  ? `确认轮次 #${article.funding.roundIds.join("、#")}`
                                  : "尚未确认轮次"
                              : "不可用"}
                          </p>
                          {!!article.funding?.roundIds.length && (
                            <p className="mt-1">
                              关联轮次：#{article.funding.roundIds.join("、#")}
                            </p>
                          )}
                          <p className="mt-1">
                            重试：{label(article.retryOutcome)} · 当前连续失败{" "}
                            {article.retryFailures} 次（恢复后重置）
                            {article.retryAt
                              ? ` · 下次 ${bj(article.retryAt, true)}`
                              : ""}
                          </p>
                          {article.processingReason && (
                            <p className="mt-1 text-ink-3">
                              原因：{label(article.processingReason)}
                            </p>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </details>
              );
            })}
        </div>
        {!bySource.size && <Empty>没有可展示的来源记录，覆盖仍待核对。</Empty>}
      </Card>
      <Card title="发布者贡献（合并分页）" className="mb-5">
        <p className="mb-3 text-ui-caption-lg text-ink-3">
          独有指仅由该发布者贡献的确认轮次；同一发布者的多个页面合并，不将页面数当来源数。
        </p>
        <ul className="space-y-2 text-ui-label">
          {r.funding?.publishers.map((p) => (
            <li key={p.publisher} className="break-words">
              {p.publisher} · 贡献 {p.rounds} 笔 · 独有 {p.uniqueRounds} 笔
            </li>
          ))}
        </ul>
        {!r.funding?.publishers.length && (
          <Empty>暂无已记录的发布者贡献。</Empty>
        )}
      </Card>
      <Card title={`${r.costs.budget.month} 模型预算约束`} className="mb-5">
        <p className="text-ui-label">
          每月
          ¥100（CNY），仅模型调用，不含正文抓取等外部服务。当前页面不作预算通过判定；其他币种、未计价和未归属费用必须另行核对。
        </p>
      </Card>
      <div className="grid min-w-0 gap-5 lg:grid-cols-2">
        <Costs title="北京日模型费用" rows={r.costs.day} />
        <Costs title="北京月模型费用" rows={r.costs.month} />
      </div>
    </AdminPage>
  );
}
