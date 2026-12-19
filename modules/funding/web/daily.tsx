// Public funding windows. Revalidate on every navigation so withdrawn rows disappear on the next request.
import { data, redirect, useLoaderData } from "react-router";
import { displayTagIn } from "@aihot/contracts/taxonomy";
import { monthDay, monthDayEn } from "@aihot/contracts/time";
import { loadOr404, pagePathname } from "@aihot/web/lib/api.server";
import { pagePath, inLanguage } from "@aihot/contracts/i18n";
import { L, localeOf, translator, useLocale, useT } from "@aihot/web/lib/i18n";
import { Link, useNavigate } from "@aihot/web/lib/link";
import { listPath, pageMeta } from "@aihot/web/lib/seo";
import { buttonClass, Select } from "@aihot/web/components/ui/Controls";
import { EmptyState } from "@aihot/web/components/ui/Page";
import { PillTabs } from "@aihot/web/components/ui/Tabs";
import { PhoneBar } from "@aihot/web/components/shell/PhoneBar";
import type { Screen } from "@aihot/web/components/shell/screens";
import type { FilteredFundingWindow, FundingWindow, FundingWindowRow } from "../contract.ts";
import { FUNDING_BUCKETS, FUNDING_SECTORS, readFundingFilters, type FundingFilters } from "../filters.ts";
import { fundingExportName, fundingKey, FUNDING_WINDOWS, type FundingWindowKind } from "../windows.ts";
import { BUCKET_EN, FundingCards, FundingDate, FundingDisclosures, FundingRound } from "./Cards.tsx";
import { FundingPending } from "./pending.tsx";
import { FundingRumours } from "./rumours.tsx";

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
const windowPath = (kind: FundingWindowKind, key?: string) => `/${kind}${key ? `/${key}` : ""}`;
const filterQuery = ({ round, sector }: FundingFilters) => ({ round: round.join(","), sector: sector.join(",") });

function kindOf(path: string) {
  const name = pagePath(path).split("/")[1]?.toLowerCase();
  return FUNDING_WINDOWS.find((kind) => kind === name);
}

export const handle: Screen = { tab: "daily", name: (path) => TITLES[kindOf(path) ?? "daily"] };

export async function loader({ request, params }: { request: Request; params: { key?: string } }) {
  const rawPath = pagePathname(request);
  const locale = localeOf(rawPath);
  const pathname = pagePath(rawPath);
  const kind = kindOf(pathname);
  if (!kind) throw data({ message: "not_found" }, { status: 404 });

  const key = kind === "daily" && params.key === "archive" ? undefined : params.key;
  const url = new URL(request.url);
  const { round, sector } = readFundingFilters({ round: url.searchParams.get("round"), sector: url.searchParams.get("sector") });
  const filters = { round, sector };
  const answer = await loadOr404<FilteredFundingWindow>(listPath(`/api/funding/${kind}`, { key, ...filterQuery(filters) }), { signal: request.signal });
  // Canonicalize aliases after validating the requested window.
  const path = windowPath(kind, key === undefined ? undefined : answer.window.key);
  if (pathname !== path) {
    return redirect(inLanguage(path, locale) + url.search, { status: 301, headers: headers() });
  }
  return data({ ...answer, explicit: key !== undefined, path, filters }, { headers: headers() });
}

export const headers = () => ({ "Cache-Control": "public, no-cache", "X-Accel-Expires": "0" });

export const shouldRevalidate = () => true;

export function meta({ location, loaderData }: { location: { pathname: string }; loaderData?: FundingWindow & { path: string; filters: FundingFilters } }) {
  if (!loaderData) return [];
  const locale = localeOf(location.pathname);
  const t = translator(locale);
  const { zh, en } = TITLES[loaderData.window.kind];
  return pageMeta({ locale, title: t(zh, en), path: loaderData.path, image: `/og/pages/${loaderData.window.kind}.png`, noindex: loaderData.filters.round.length > 0 || loaderData.filters.sector.length > 0 });
}

function FundingNavigation({ answer }: { answer: FundingWindow & { explicit: boolean; filters: FundingFilters } }) {
  const { window: { kind, key, end }, day, previousDisclosureDay, requestedDay, availableKeys, explicit, filters } = answer;
  const t = useT();
  const navigate = useNavigate();
  const anchor = day ?? (end < requestedDay ? end : requestedDay);
  const older = availableKeys.find((k) => k < key);
  const newer = availableKeys.findLast((k) => k > key);
  const button = buttonClass("secondary", "sm");
  const available = availableKeys.includes(key);
  const toWindow = (candidate: FundingWindowKind, selected?: string) =>
    listPath(windowPath(candidate, selected), filterQuery(filters));

  function tabPath(candidate: FundingWindowKind) {
    if (candidate === "daily" && kind !== "daily" && day === null) {
      return toWindow(candidate, previousDisclosureDay ?? undefined);
    }
    return toWindow(candidate, candidate === kind && !explicit ? undefined : fundingKey(candidate, anchor));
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
          {older && <Link className={button} to={toWindow(kind, older)}>{t("上一个", "Previous")}</Link>}
          {availableKeys.length > 0 && (
            <form
              key={key}
              className="flex flex-wrap items-center gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                const selected = new FormData(event.currentTarget).get("key");
                if (typeof selected === "string" && availableKeys.includes(selected)) {
                  void navigate(toWindow(kind, selected));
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
          {newer && <Link className={button} to={toWindow(kind, newer)}>{t("下一个", "Next")}</Link>}
          {explicit && <Link className={button} to={toWindow(kind)}>{t("回到最新", "Back to latest")}</Link>}
        </nav>
      )}
    </div>
  );
}

function FundingFilterForm({ path, filters }: { path: string; filters: FundingFilters }) {
  const t = useT();
  const locale = useLocale();
  const navigate = useNavigate();
  const active = filters.round.length > 0 || filters.sector.length > 0;
  const checkbox = "flex min-h-11 items-center gap-2 text-ui-label text-ink-2 lg:min-h-8";
  return (
    <details className="mt-3 border-y border-line-soft">
      <summary className="cursor-pointer py-3 font-semibold text-ink">{t("筛选轮次和赛道", "Filter rounds and sectors")}</summary>
      <form className="space-y-3 pb-4" onSubmit={(event) => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        const selections = readFundingFilters({ round: form.getAll("round").join(","), sector: form.getAll("sector").join(",") });
        void navigate(listPath(path, filterQuery(selections)));
      }}>
        <fieldset>
          <legend className="text-ui-label font-semibold">{t("轮次", "Rounds")}</legend>
          <div className="flex flex-wrap gap-x-4">
            {FUNDING_BUCKETS.map((bucket) => (
              <label key={bucket} className={checkbox}>
                <input className="accent-accent" name="round" type="checkbox" value={bucket} defaultChecked={filters.round.includes(bucket)} />
                {t(bucket, BUCKET_EN[bucket])}
              </label>
            ))}
          </div>
        </fieldset>
        <fieldset>
          <legend className="text-ui-label font-semibold">{t("赛道", "Sectors")}</legend>
          <div className="flex flex-wrap gap-x-4">
            {FUNDING_SECTORS.map((sector) => (
              <label key={sector} className={checkbox}>
                <input className="accent-accent" name="sector" type="checkbox" value={sector} defaultChecked={filters.sector.includes(sector)} />
                {displayTagIn(sector, locale)}
              </label>
            ))}
          </div>
        </fieldset>
        <div className="flex flex-wrap gap-2">
          <button type="submit" className={buttonClass("primary", "sm")}>{t("应用筛选", "Apply filters")}</button>
          {active && <Link to={path} className={buttonClass("secondary", "sm")}>{t("清除筛选", "Clear filters")}</Link>}
        </div>
      </form>
    </details>
  );
}

/**
 * The result bar (issue #85): plain download links to the API's CSV, no script. Built from the normalized view with the
 * resolved window key, so a bare /daily downloads the day it shows. A link shows only when it has rows to carry.
 */
function FundingExport({ answer }: { answer: FilteredFundingWindow & { filters: FundingFilters } }) {
  const t = useT();
  const { window: { kind, key }, rows, pending, filters } = answer;
  const filtered = filters.round.length > 0 || filters.sector.length > 0;
  const held = pending.filter((row) => row.dateStatus === "pending").length;
  const link = (withPending: boolean) => ({
    href: listPath(`/api/funding/${kind}/export.csv`, { key, ...filterQuery(filters), pending: withPending ? 1 : null }),
    name: fundingExportName(kind, key, { filtered, pending: withPending }),
  });
  const plain = link(false);
  const withHeld = link(true);
  const button = buttonClass("secondary", "sm");
  const noteId = "funding-export-note";
  const nothing = rows.length === 0 && held === 0;
  // role="status" is the page's one live count: it speaks only once a filter has changed it.
  const count = t(filtered ? `筛选后 ${rows.length} 笔` : `本窗口 ${rows.length} 笔`, `${rows.length} ${filtered ? "matching" : "in this window,"} ${rows.length === 1 ? "round" : "rounds"}`);
  const heldLabel = t(`导出（含日期待核 ${held} 笔）`, `Export (with ${held} under date review)`);
  return (
    <section aria-label={t("导出", "Export")} className="mt-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-y border-line-soft py-3">
      <div className="min-w-0 basis-60 flex-1">
        <p role={filtered ? "status" : undefined} className="text-ui-label font-semibold text-ink">{count}</p>
        <p id={noteId} className="mt-0.5 text-ui-caption-lg text-ink-4">
          {nothing
            ? t("没有可导出的融资轮次", "No funding rounds to export")
            : t("默认仅导出已计入的融资轮次。传闻及排除统计的记录始终不导出。", "Only counted funding rounds are exported by default. Rumours and rounds excluded from the counts never are.")}
        </p>
      </div>
      {!nothing && (
        <div className="flex flex-wrap items-center gap-2">
          {rows.length > 0
            ? <a href={plain.href} download={plain.name} aria-describedby={noteId} className={buttonClass("primary", "sm")}>{t("导出 CSV", "Export CSV")}</a>
            : <a href={withHeld.href} download={withHeld.name} aria-describedby={noteId} className={buttonClass("primary", "sm")}>{heldLabel}</a>}
          {rows.length > 0 && held > 0 && (
            <details>
              <summary className={`${button} cursor-pointer list-none [&::-webkit-details-marker]:hidden`}>{t("选项", "Options")}</summary>
              <div className="mt-2 space-y-1">
                <a href={withHeld.href} download={withHeld.name} aria-describedby={noteId} className={button}>{heldLabel}</a>
                <p className="text-ui-caption-lg text-ink-4 wrap-anywhere">{t("文件名：", "File name: ")}<span className="mono">{withHeld.name}</span></p>
              </div>
            </details>
          )}
        </div>
      )}
    </section>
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
    <div role="region" aria-label={t("融资轮次表", "Funding rounds")} tabIndex={0} className="hidden overflow-x-auto lg:block">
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
              <td><FundingRound row={row} /></td>
              <td>{row.sectors.map((sector) => displayTagIn(sector, locale)).join(t("、", ", ")) || "—"}</td>
              <td><FundingDate row={row} requestedDay={requestedDay} /></td>
              <td>
                <span className="whitespace-pre-wrap">{row.amount ?? t("未披露", "Undisclosed")}</span>
                {row.amountDisclosures.length > 0 && (
                  <details className="mt-1 text-ui-caption-lg">
                    <summary className="cursor-pointer text-accent">{t("多源口径不一", "Reports disagree")}</summary>
                    <FundingDisclosures row={row} />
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

export default function FundingWindowPage() {
  const answer = useLoaderData<typeof loader>();
  const { requestedDay, day, window, count, rows, pending, rumours, explicit, filters, path } = answer;
  const active = filters.round.length > 0 || filters.sector.length > 0;
  const view = listPath(path, filterQuery(filters));
  const onlyRumours = count === 0 && pending.length === 0 && rumours.length > 0;
  const onlyPending = count === 0 && pending.length > 0;
  const onlyExcluded = onlyPending && pending.every((row) => row.dateStatus === "excluded");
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
          <h1 data-page-title="" className="text-ui-heading-lg font-semibold leading-[1.3] text-ink">{t(zhTitle, en)}</h1>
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
            {t("解析可能有误，请以原文为准。",
              "Parsing may be wrong. Check the original report.")}
          </p>
          <FundingNavigation answer={answer} />
          <FundingFilterForm key={view} path={path} filters={filters} />
          <FundingExport answer={answer} />
        </header>
        {rows.length === 0 ? (
          <div className="card">
            {active && count > 0
              ? <EmptyState title={t("没有符合筛选的融资轮次", "No matching funding rounds")}>
                  <Link to={path} className="text-accent hover:underline">{t("清除筛选", "Clear filters")}</Link>
                </EmptyState>
              : <EmptyState title={onlyRumours ? t("所选时段仅有传闻", "This period contains only rumours")
                  : onlyExcluded ? t("所选时段的融资均已排除统计", "Every funding round in this period is excluded from the counts")
                  : onlyPending ? t("所选时段只有日期待核的融资", "This period only has rounds whose date is under review")
                  : t("还没有融资轮次", "No funding rounds yet")}>
                  {!onlyRumours && !onlyPending && t("所选时段没有融资轮次。", "There are no funding rounds in this period.")}
                </EmptyState>}
          </div>
        ) : (
          <>
            <FundingTable rows={rows} requestedDay={requestedDay} />
            <FundingCards key={view} rows={rows} requestedDay={requestedDay} />
          </>
        )}
        <FundingPending rows={pending} requestedDay={requestedDay} />
        <FundingRumours rumours={rumours} requestedDay={requestedDay} />
      </div>
    </>
  );
}
