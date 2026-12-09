// Gray funding windows. Revalidate on every navigation so withdrawn rows disappear on the next request.
import { data, redirect, useLoaderData } from "react-router";
import { displayTagIn } from "@aihot/contracts/taxonomy";
import { monthDay, monthDayEn } from "@aihot/contracts/time";
import { monthDayTime } from "@aihot/web/lib/format";
import { pagePathname } from "@aihot/web/lib/api.server";
import { grayGet, GRAY_HEADERS } from "@aihot/web/lib/admin.server";
import { L, localeOf, translator, useLocale, useT, zh } from "@aihot/web/lib/i18n";
import { Link, useNavigate } from "@aihot/web/lib/link";
import { pageMeta } from "@aihot/web/lib/seo";
import { buttonClass, Select } from "@aihot/web/components/ui/Controls";
import { EmptyState } from "@aihot/web/components/ui/Page";
import { PillTabs } from "@aihot/web/components/ui/Tabs";
import { PhoneBar } from "@aihot/web/components/shell/PhoneBar";
import type { Screen } from "@aihot/web/components/shell/screens";
import type { FundingWindow, FundingWindowRow } from "../contract.ts";
import { fundingKey, FUNDING_WINDOWS, type FundingWindowKind } from "../windows.ts";

import { FundingRumours } from "./rumours.tsx";

const BUCKET_EN: Record<string, string> = {
  [zh("种子/天使")]: "Seed / angel", "Pre-A": "Pre-A", [zh("A轮")]: "Series A", [zh("B轮")]: "Series B",
  [zh("C轮及以后")]: "Series C and later", [zh("战略融资")]: "Strategic", "Pre-IPO": "Pre-IPO", [zh("未标注")]: "Unspecified",
};

const TITLES = {
  daily: L("融资日报", "Funding daily"),
  weekly: L("融资周报", "Funding weekly"),
  monthly: L("融资月报", "Funding monthly"),
} as const;
const TABS = {
  daily: L("日", "Day"),
  weekly: L("周", "Week"),
  monthly: L("月", "Month"),
} as const;
const previewPath = (kind: FundingWindowKind, key?: string) => `/preview/${kind}${key ? `/${key}` : ""}`;

function kindOf(path: string) {
  const name = path.split("/")[2]?.toLowerCase();
  return FUNDING_WINDOWS.find((kind) => kind === name);
}

export const handle: Screen = { name: (path) => TITLES[kindOf(path) ?? "daily"] };

export async function loader({ request, params }: { request: Request; params: { key?: string } }) {
  const pathname = pagePathname(request);
  const kind = kindOf(pathname);
  if (!kind) throw data({ message: "not_found" }, { status: 404 });

  const key = kind === "daily" && params.key === "archive" ? undefined : params.key;
  const query = key === undefined ? "" : `?${new URLSearchParams({ key })}`;
  const answer = await grayGet<FundingWindow>(request, `/api/funding/${kind}${query}`);
  // Keep aliases behind preview access too, so an anonymous request never learns their destinations.
  const path = previewPath(kind, key === undefined ? undefined : answer.window.key);
  if (pathname !== path) {
    return redirect(path + new URL(request.url).search, { status: 301, headers: headers() });
  }
  return data({ ...answer, explicit: key !== undefined, path }, { headers: GRAY_HEADERS });
}

export const headers = () => ({ ...GRAY_HEADERS, "X-Robots-Tag": "noindex, nofollow" });

export const shouldRevalidate = () => true;

export function meta({ location, loaderData }: { location: { pathname: string }; loaderData?: FundingWindow & { path: string } }) {
  if (!loaderData) return [];
  const locale = localeOf(location.pathname);
  const t = translator(locale);
  const { zh, en } = TITLES[loaderData.window.kind];
  return pageMeta({ locale, title: t(`${zh}（预览）`, `${en} (preview)`), path: loaderData.path, noindex: true, nofollow: true });
}

function FundingNavigation({ answer }: { answer: FundingWindow & { explicit: boolean } }) {
  const { window: { kind, key, end }, day, previousDisclosureDay, requestedDay, availableKeys, explicit } = answer;
  const t = useT();
  const navigate = useNavigate();
  const anchor = day ?? (end < requestedDay ? end : requestedDay);
  const older = availableKeys.find((k) => k < key);
  const newer = availableKeys.findLast((k) => k > key);
  const button = buttonClass("secondary", "sm");
  const available = availableKeys.includes(key);

  function tabPath(candidate: FundingWindowKind) {
    if (candidate === "daily" && kind !== "daily" && day === null) {
      return previewPath(candidate, previousDisclosureDay ?? undefined);
    }
    return previewPath(candidate, candidate === kind && !explicit ? undefined : fundingKey(candidate, anchor));
  }

  return (
    <div className="mt-4 flex flex-wrap items-center gap-2">
      <PillTabs items={FUNDING_WINDOWS.map((candidate) => ({
        key: candidate,
        label: t(TABS[candidate]),
        to: tabPath(candidate),
      }))} active={kind} layoutId="funding-window-tabs" size="sm" label={t("融资时间范围", "Funding period")} />
      {(availableKeys.length > 0 || explicit) && (
        <nav className="flex flex-wrap items-center gap-2" aria-label={t("融资窗口翻页", "Browse funding windows")}>
          {older && <Link className={button} to={previewPath(kind, older)}>{t("上一个", "Previous")}</Link>}
          {availableKeys.length > 0 && (
            <form
              key={key}
              className="flex flex-wrap items-center gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                const selected = new FormData(event.currentTarget).get("key");
                if (typeof selected === "string" && availableKeys.includes(selected)) {
                  void navigate(previewPath(kind, selected));
                }
              }}
            >
              <Select
                name="key"
                required
                aria-label={t("选择有融资或传闻的日期", "Choose a date with funding or rumours")}
                defaultValue={available ? key : ""}
              >
                {!available && <option value="" disabled>{t("选择日期", "Choose a date")}</option>}
                {availableKeys.map((option) => <option value={option} key={option}>{option}</option>)}
              </Select>
              <button className={button} type="submit">{t("前往", "Go")}</button>
            </form>
          )}
          {newer && <Link className={button} to={previewPath(kind, newer)}>{t("下一个", "Next")}</Link>}
          {explicit && <Link className={button} to={previewPath(kind)}>{t("回到最新", "Back to latest")}</Link>}
        </nav>
      )}
    </div>
  );
}

function FundingTable({ rows, requestedDay }: { rows: FundingWindowRow[]; requestedDay: string }) {
  const t = useT();
  const locale = useLocale();
  const columns = [
    L("项目", "Company"), L("业务简述", "Business summary"), L("轮次", "Round"), L("赛道", "Sectors"),
    L("日期", "Date"), L("金额", "Amount"), L("投资方", "Investors"), L("来源", "Sources"),
  ];
  return (
    <div role="region" aria-label={t("融资轮次表", "Funding rounds")} tabIndex={0} className="overflow-x-auto">
      <table className="w-full min-w-[680px] table-fixed text-start text-ui-body-sm wrap-anywhere">
        <colgroup>
          <col className="w-[15%]" />
          <col className="w-[23%]" />
          <col className="w-[9%]" />
          <col className="w-[11%]" />
          <col className="w-[10%]" />
          <col className="w-[11%]" />
          <col className="w-[12%]" />
          <col className="w-[9%]" />
        </colgroup>
        <thead className="border-b border-line text-ui-caption-lg text-ink-3">
          <tr>{columns.map((column) => <th key={column.zh} scope="col" className="px-2 py-2 text-start font-semibold">{t(column)}</th>)}</tr>
        </thead>
        <tbody className="divide-y divide-line-soft align-top text-ink-3">
          {rows.map((row) => (
            <tr key={row.id} className="[&>td]:px-2 [&>td]:py-4">
              <td>
                <Link to={`/items/${row.id}`} className="font-semibold text-ink hover:text-accent">{row.company}</Link>
                {row.title !== row.company && <p className="mt-1 text-ui-caption-lg">{row.title}</p>}
                {row.supplementedOn && (
                  <p className="mt-1 text-ui-caption-lg text-ink-4">
                    <time dateTime={row.supplementedOn}>{t(`补充于 ${row.supplementedOn.slice(5)}`, `Updated ${row.supplementedOn.slice(5)}`)}</time>
                  </p>
                )}
              </td>
              <td>{row.summary ?? "—"}</td>
              <td>
                {row.roundKey === zh("未标注") ? t("轮次未标注", "Round unspecified") : row.roundLabel}
                {row.roundKey === zh("未标注") && row.filterBucket !== zh("未标注") && (
                  <p className="mt-1 text-ui-caption-lg text-ink-4">{t(`${row.filterBucket}（标签来自模型）`, `${BUCKET_EN[row.filterBucket]} (model label)`)}</p>
                )}
              </td>
              <td>{row.sectors.map((sector) => displayTagIn(sector, locale)).join(t("、", ", ")) || "—"}</td>
              <td>
                <time className="mono" dateTime={row.dateOnly ? row.disclosedOn : row.publishedAt}>
                  {row.dateOnly ? t(monthDay(row.disclosedOn, requestedDay), monthDayEn(row.disclosedOn, requestedDay)) : monthDayTime(row.publishedAt, locale)}
                </time>
              </td>
              <td>
                <span className="whitespace-pre-wrap">{row.amount ?? t("未披露", "Undisclosed")}</span>
                {row.amountDisclosures.length > 0 && (
                  <details className="mt-1 text-ui-caption-lg">
                    <summary className="cursor-pointer text-accent">{t("多源口径不一", "Reports disagree")}</summary>
                    <ul className="mt-1 space-y-1">
                      {row.amountDisclosures.map(({ articleId, publisher, amount }) => (
                        <li key={articleId}>
                          <Link to={`/items/${articleId}`} className="whitespace-pre-wrap hover:text-accent">{publisher} · {amount}</Link>
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
              </td>
              <td>{row.investors.join(t("、", ", ")) || "—"}</td>
              <td>
                {row.publishers.length > 1 ? (
                  <details className="text-ui-caption-lg">
                    <summary className="cursor-pointer">{t(`${row.publishers.length} 家报道`, `${row.publishers.length} publishers`)}</summary>
                    <ul className="mt-1 space-y-1">
                      {row.publishers.map((publisher) => <li key={publisher}>{publisher}</li>)}
                    </ul>
                  </details>
                ) : row.source.name}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default function FundingWindowPreview() {
  const answer = useLoaderData<typeof loader>();
  const { requestedDay, day, window, count, rows, rumours, explicit } = answer;
  const onlyRumours = rows.length === 0 && rumours.length > 0;
  const t = useT();
  const { zh: zhTitle, en } = TITLES[window.kind];
  const label = window.kind === "daily"
    ? t(monthDay(window.key, requestedDay), monthDayEn(window.key, requestedDay))
    : window.key;
  return (
    <>
      <PhoneBar title={t(zhTitle, en)} />
      <div className="mx-auto max-w-[var(--page-max-reading)] pb-14 pt-5 lg:pt-0">
        <header className="pb-5">
          <h1 data-page-title="" className="text-ui-heading-lg font-semibold leading-[1.3] text-ink">{t(`${zhTitle}（预览）`, `${en} (preview)`)}</h1>
          <p className="mt-1.5 text-ui-label text-ink-3">
            {label} · {t(`${count} 笔融资`, `${count} funding ${count === 1 ? "round" : "rounds"}`)}
          </p>
          {!explicit && window.kind === "daily" && day && day !== requestedDay && (
            <p className="mt-2 text-ui-label text-ink-3">
              {onlyRumours
                ? t(`显示的是 ${label}`, `Showing ${label}.`)
                : t(`今天还没有新的融资轮次，显示的是 ${label}`, `No new funding rounds today. Showing ${label}.`)}
            </p>
          )}
          <p className="mt-2 text-ui-label text-ink-4">
            {t("灰度预览。解析可能有误，请以原文为准。",
              "Preview. Parsing may be wrong. Check the original report.")}
          </p>
          <FundingNavigation answer={answer} />
        </header>
        {rows.length === 0 ? (
          <div className="card">
            <EmptyState title={onlyRumours ? t("所选时段仅有传闻", "This period contains only rumours") : t("还没有融资轮次", "No funding rounds yet")}>
              {!onlyRumours && t("所选时段没有融资轮次。", "There are no funding rounds in this period.")}
            </EmptyState>
          </div>
        ) : (
          <FundingTable rows={rows} requestedDay={requestedDay} />
        )}
        <FundingRumours rumours={rumours} requestedDay={requestedDay} />
      </div>
    </>
  );
}
