// The gray funding daily (/preview/daily): the newest Beijing day's funding rounds, for
// previewers only. Nothing keeps it (GRAY_HEADERS) and the browser never reuses its data (shouldRevalidate),
// so every visit and navigation reads the api, whose read guard hides withdrawn rows at once.
import { data, useLoaderData } from "react-router";
import { monthDay, monthDayTime } from "@aihot/web/lib/format";
import { grayGet, GRAY_HEADERS } from "@aihot/web/lib/admin.server";
import { L, localeOf, translator, useLocale, useT, zh } from "@aihot/web/lib/i18n";
import { Link } from "@aihot/web/lib/link";
import { pageMeta } from "@aihot/web/lib/seo";
import { EmptyState, ReadingLayout } from "@aihot/web/components/ui/Page";
import { PhoneBar } from "@aihot/web/components/shell/PhoneBar";
import type { Screen } from "@aihot/web/components/shell/screens";
import type { FundingDaily } from "../contract.ts";

const BUCKET_EN: Record<string, string> = {
  [zh("种子/天使")]: "Seed / angel", "Pre-A": "Pre-A", [zh("A轮")]: "Series A", [zh("B轮")]: "Series B",
  [zh("C轮及以后")]: "Series C and later", [zh("战略融资")]: "Strategic", "Pre-IPO": "Pre-IPO", [zh("未标注")]: "Unspecified",
};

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
              {t(`${monthDay(day)} · ${count} 笔融资`, `${monthDay(day, undefined, "en")} · ${count} funding ${count === 1 ? "round" : "rounds"}`)}
            </p>
          )}
          <p className="mt-2 text-ui-label text-ink-4">
            {t("灰度预览。解析可能有误，请以原文为准。",
              "Preview. Parsing may be wrong. Check the original report.")}
          </p>
        </header>
        {rows.length === 0 ? (
          <div className="card">
            <EmptyState title={t("还没有融资轮次", "No funding rounds yet")}>{t("融资表重建以后，这里显示最近一天的融资轮次。", "Once the funding table is rebuilt, the latest day's funding rounds show here.")}</EmptyState>
          </div>
        ) : (
          <ol className="divide-y divide-line-soft">
            {rows.map((row) => (
              <li key={row.id} className="py-4">
                <div className="flex flex-wrap items-center gap-x-2 text-ui-caption-lg text-ink-4">
                  <time className="mono" dateTime={row.dateOnly ? day! : row.publishedAt}>
                    {row.dateOnly ? monthDay(day!, undefined, locale) : monthDayTime(row.publishedAt, locale)}
                  </time>
                  <span aria-hidden="true">·</span>
                  <span>{row.roundKey === zh("未标注") && (row.roundLabel === zh("未标注") || row.roundLabel === zh("新一轮"))
                    ? t("轮次未标注", "Round unspecified")
                    : row.roundLabel}</span>
                  {row.roundKey === zh("未标注") && row.filterBucket !== zh("未标注") && (
                    <span>{t(`${row.filterBucket}（标签来自模型）`, `${BUCKET_EN[row.filterBucket]} (model label)`)}</span>
                  )}
                </div>
                <Link to={`/items/${row.id}`} className="mt-1 block text-ui-subheading-sm font-[650] leading-[1.5] text-ink hover:text-accent">
                  {row.company}
                  {row.title !== row.company && <span className="block text-ui-body-sm text-ink-3">{row.title}</span>}
                </Link>
                {row.summary && <p className="mt-1 text-ui-body-sm-plus leading-[1.7] text-ink-3 lg:text-ui-body lg:leading-[1.75]">{row.summary}</p>}
                {row.publishers.length > 1 ? (
                  <details className="mt-2 text-ui-caption-lg text-ink-3">
                    <summary className="w-fit cursor-pointer">{t(`${row.publishers.length} 家报道`, `${row.publishers.length} publishers`)}</summary>
                    <ul className="mt-1 list-disc ps-5">
                      {row.publishers.map((publisher) => <li key={publisher}>{publisher}</li>)}
                    </ul>
                  </details>
                ) : <p className="mt-2 text-ui-caption-lg text-ink-4">{row.source.name}</p>}
              </li>
            ))}
          </ol>
        )}
      </ReadingLayout>
    </>
  );
}
