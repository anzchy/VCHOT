import { monthDay, monthDayEn } from "@aihot/contracts/time";
import { useT } from "@aihot/web/lib/i18n";
import { Link } from "@aihot/web/lib/link";
import type { FundingWindowRumour } from "../contract.ts";

export function FundingRumours({ rumours, requestedDay }: { rumours: FundingWindowRumour[]; requestedDay: string }) {
  const t = useT();
  const date = (day: string) => t(monthDay(day, requestedDay), monthDayEn(day, requestedDay));
  if (rumours.length === 0) return null;

  return (
    <details className="mt-4 border-t border-line-soft">
      <summary className="cursor-pointer py-3 text-ui-body-sm font-semibold text-ink">
        {t(`传闻（${rumours.length} 条）`, `Rumours (${rumours.length})`)}
      </summary>
      <ul className="divide-y divide-line-soft">
        {rumours.map(({ id, title, disclosedOn, publishers, confirmation }) => (
          <li key={id} className="py-3">
            <Link to={`/items/${id}`} className="text-ui-body-sm font-semibold text-ink hover:text-accent">{title}</Link>
            <p className="mt-1 flex flex-wrap items-baseline gap-x-2 text-ui-caption-lg text-ink-3">
              <time className="mono" dateTime={disclosedOn}>{date(disclosedOn)}</time>
              <span>{publishers.join(t("、", ", "))}</span>
              {confirmation && (
                <Link to={`/items/${confirmation.id}`} className="text-accent underline">
                  {t(`已于 ${date(confirmation.disclosedOn)} 确认`, `Confirmed on ${date(confirmation.disclosedOn)}`)}
                </Link>
              )}
            </p>
          </li>
        ))}
      </ul>
    </details>
  );
}
