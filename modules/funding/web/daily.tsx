// The gray funding daily (/preview/daily): the newest Beijing day's funding articles, one row each, for
// previewers only. Nothing keeps it (GRAY_HEADERS) and the browser never reuses its data (shouldRevalidate),
// so every visit and navigation reads the api, whose read guard hides withdrawn rows at once.
import { data, useLoaderData } from "react-router";
import { monthDay, monthDayTime } from "@aihot/web/lib/format";
import { grayGet, GRAY_HEADERS } from "@aihot/web/lib/admin.server";
import { L, localeOf, translator, useLocale, useT } from "@aihot/web/lib/i18n";
import { Link } from "@aihot/web/lib/link";
import { pageMeta } from "@aihot/web/lib/seo";
import { EmptyState, ReadingLayout } from "@aihot/web/components/ui/Page";
import { PhoneBar } from "@aihot/web/components/shell/PhoneBar";
import type { Screen } from "@aihot/web/components/shell/screens";
import type { FundingDaily } from "../contract.ts";

export const handle: Screen = { name: L("融资日报", "Funding daily") };

// Plain types, not the generated ones: a gray page's route exists only on a site that lists the module.
export async function loader({ request }: { request: Request }) {
  return data(await grayGet<FundingDaily>(request, "/api/funding/daily"), { headers: GRAY_HEADERS });
}

export const headers = () => ({ ...GRAY_HEADERS, "X-Robots-Tag": "noindex, nofollow" });

/** Every navigation reads the api again: a withdrawal shows on the next one. */
export const shouldRevalidate = () => true;

export function meta({ location }: { location: { pathname: string } }) {
  const t = translator(localeOf(location.pathname));
  return pageMeta({ locale: localeOf(location.pathname), title: t("融资日报（预览）", "Funding daily (preview)"), path: "/preview/daily", noindex: true, nofollow: true });
}

export default function FundingDailyPreview() {
  const { day, count, rows } = useLoaderData<typeof loader>();
  const t = useT();
  const locale = useLocale();
  return (
    <>
      <PhoneBar title={t("融资日报", "Funding daily")} />
      <ReadingLayout>
        <header className="pb-5">
          <h1 data-page-title="" className="text-ui-heading-lg font-semibold leading-[1.3] text-ink">{t("融资日报（预览）", "Funding daily (preview)")}</h1>
          {day && (
            <p className="mt-1.5 text-ui-label text-ink-3">
              {t(`${monthDay(day)} · ${count} 篇融资报道`, `${monthDay(day, undefined, "en")} · ${count} funding ${count === 1 ? "report" : "reports"}`)}
            </p>
          )}
          <p className="mt-2 text-ui-label text-ink-4">
            {t("灰度预览：每行是一篇融资报道，同一笔融资的多篇报道还没有归并；解析可能有误，请以原文为准。",
              "Preview: each row is one funding report; reports of the same round are not merged yet, and parsing may be wrong, so check the original.")}
          </p>
        </header>
        {rows.length === 0 ? (
          <div className="card">
            <EmptyState title={t("还没有融资轮次", "No funding rounds yet")}>{t("融资表重建以后，这里显示最近一天的融资报道。", "Once the funding table is rebuilt, the latest day's funding reports show here.")}</EmptyState>
          </div>
        ) : (
          <ol className="divide-y divide-line-soft">
            {rows.map((row) => (
              <li key={row.id} className="py-4">
                <div className="flex items-center gap-2 text-ui-caption-lg text-ink-4">
                  <time className="mono" dateTime={row.publishedAt}>{monthDayTime(row.publishedAt, locale)}</time>
                  <span aria-hidden="true">·</span>
                  <span>{row.source.name}</span>
                </div>
                <Link to={`/items/${row.id}`} className="mt-1 block text-ui-subheading-sm font-[650] leading-[1.5] text-ink hover:text-accent">{row.title}</Link>
                {row.summary && <p className="mt-1 text-ui-body-sm-plus leading-[1.7] text-ink-3 lg:text-ui-body lg:leading-[1.75]">{row.summary}</p>}
              </li>
            ))}
          </ol>
        )}
      </ReadingLayout>
    </>
  );
}
