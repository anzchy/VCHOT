import { monthDay, monthDayEn } from "@aihot/contracts/time";
import { useT } from "@aihot/web/lib/i18n";
import { Link } from "@aihot/web/lib/link";
import type { FundingDateConflict, FundingWindowRow } from "../contract.ts";
import { FundingDate } from "./Cards.tsx";

/** Rounds whose date awaits review (issue #69): listed with why, never counted. */
export function FundingPending({ rows, requestedDay }: { rows: FundingWindowRow[]; requestedDay: string }) {
  const t = useT();
  const date = (day: string) => day.length === 10 ? t(monthDay(day, requestedDay), monthDayEn(day, requestedDay)) : day;
  const why = (conflict: FundingDateConflict) => {
    switch (conflict.reason) {
      case "stated_earlier":
        return <span>{t(`原文称已于 ${date(conflict.on)} 宣布`, `The report says it was announced on ${date(conflict.on)}`)}</span>;
      case "evidence_earlier":
        return (
          <a href={conflict.url} target="_blank" rel="noopener noreferrer nofollow" className="text-accent underline">
            {t(`已有 ${date(conflict.on)} 的披露`, `Disclosed on ${date(conflict.on)}`)}
          </a>
        );
      case "same_round_earlier":
        return (
          <Link to={`/items/${conflict.earlierArticleId}`} className="text-accent underline">
            {t(`同轮次已于 ${date(conflict.earlierOn)} 披露`, `Same round disclosed on ${date(conflict.earlierOn)}`)}
          </Link>
        );
      case "operator":
        return <span>{t("人工核查中", "Under review")}</span>;
      case "review_stale":
        return <span>{t("报道已修改，需重新核查", "The report changed and needs a new review")}</span>;
    }
  };
  if (rows.length === 0) return null;

  return (
    <details className="mt-4 border-t border-line-soft">
      <summary className="cursor-pointer py-3 text-ui-body-sm font-semibold text-ink">
        {t(`日期待核（${rows.length} 条，不计入笔数）`, `Date under review (${rows.length}, not counted)`)}
      </summary>
      <ul className="divide-y divide-line-soft">
        {rows.map((row) => (
          <li key={row.id} className="py-3">
            <Link to={`/items/${row.id}`} className="text-ui-body-sm font-semibold text-ink hover:text-accent">{row.title}</Link>
            <p className="mt-1 flex flex-wrap items-baseline gap-x-2 text-ui-caption-lg text-ink-3">
              <FundingDate row={row} requestedDay={requestedDay} />
              <span>{row.publishers.join(t("、", ", "))}</span>
              {row.dates.conflicts.map((conflict) => <span key={`${conflict.reason}-${conflict.articleId}`}>{why(conflict)}</span>)}
            </p>
          </li>
        ))}
      </ul>
    </details>
  );
}
