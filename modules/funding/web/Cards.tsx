import { useState } from "react";
import { displayTagIn } from "@aihot/contracts/taxonomy";
import { monthDay, monthDayEn } from "@aihot/contracts/time";
import { buttonClass } from "@aihot/web/components/ui/Controls";
import { Sheet } from "@aihot/web/components/ui/Sheet";
import { monthDayTime } from "@aihot/web/lib/format";
import { useLocale, useT, zh } from "@aihot/web/lib/i18n";
import { Link } from "@aihot/web/lib/link";
import type { FundingWindowRow } from "../contract.ts";

export const BUCKET_EN: Record<string, string> = {
  [zh("种子/天使")]: "Seed / angel", "Pre-A": "Pre-A", [zh("A轮")]: "Series A", [zh("B轮")]: "Series B",
  [zh("C轮及以后")]: "Series C and later", [zh("战略融资")]: "Strategic", "Pre-IPO": "Pre-IPO", [zh("未标注")]: "Unspecified",
};

export function FundingRound({ row }: { row: FundingWindowRow }) {
  const t = useT();
  return (
    <>
      {row.roundKey === zh("未标注") ? t("轮次未标注", "Round unspecified") : row.roundLabel}
      {row.roundKey === zh("未标注") && row.filterBucket !== zh("未标注") && (
        <span className="mt-1 block text-ui-caption-lg text-ink-4">{t(`${row.filterBucket}（标签来自模型）`, `${BUCKET_EN[row.filterBucket]} (model label)`)}</span>
      )}
    </>
  );
}

export function FundingDate({ row, requestedDay }: { row: FundingWindowRow; requestedDay: string }) {
  const t = useT();
  const locale = useLocale();
  return (
    <>
      <time className="mono" dateTime={row.dateOnly ? row.disclosedOn : row.publishedAt}>
        {row.dateOnly ? t(monthDay(row.disclosedOn, requestedDay), monthDayEn(row.disclosedOn, requestedDay)) : monthDayTime(row.publishedAt, locale)}
      </time>
      {row.dates.firstCredible.basis === "evidence" && (
        <span className="block text-ui-caption-lg text-ink-4">{t("按核实的披露日", "Verified disclosure date")}</span>
      )}
    </>
  );
}

export function FundingDisclosures({ row }: { row: FundingWindowRow }) {
  return (
    <ul className="mt-1 space-y-1">
      {row.amountDisclosures.map(({ articleId, publisher, amount }) => (
        <li key={articleId}>
          <Link to={`/items/${articleId}`} className="whitespace-pre-wrap hover:text-accent">{publisher} · {amount}</Link>
        </li>
      ))}
    </ul>
  );
}

export function FundingCards({ rows, requestedDay }: { rows: FundingWindowRow[]; requestedDay: string }) {
  const t = useT();
  const locale = useLocale();
  const [selection, setSelection] = useState<{ id: string; section: "round" | "sources" | "amount" } | null>(null);
  const [open, setOpen] = useState(false);
  function show(opener: HTMLButtonElement, row: FundingWindowRow, section: "round" | "sources" | "amount") {
    opener.focus({ preventScroll: true });
    setSelection({ id: row.id, section });
    setOpen(true);
  }
  const row = rows.find(({ id }) => id === selection?.id);
  const sectors = (row: FundingWindowRow) => row.sectors.map((sector) => displayTagIn(sector, locale)).join(t("、", ", "));

  return (
    <div className="lg:hidden">
      <ul aria-label={t("融资轮次", "Funding rounds")} className="divide-y divide-line-soft">
        {rows.map((round) => (
          <li key={round.id} className="min-w-0 py-3 wrap-anywhere">
            <div className="flex flex-wrap items-baseline justify-between gap-x-3">
              <button type="button" aria-haspopup="dialog" className="min-h-11 text-start text-ui-heading-sm font-semibold text-ink hover:text-accent"
                onClick={(event) => show(event.currentTarget, round, "round")}>{round.company}</button>
              <p className="text-ui-label font-semibold text-ink whitespace-pre-wrap">{round.amount ?? t("未披露", "Undisclosed")}</p>
            </div>
            <p className="text-ui-label text-ink-3"><FundingRound row={round} /> · <FundingDate row={round} requestedDay={requestedDay} /></p>
            {round.sectors.length > 0 && <p className="mt-1 text-ui-caption-lg text-ink-4">{sectors(round)}</p>}
            <div className="flex flex-wrap gap-x-4 text-ui-caption-lg text-ink-3">
              {round.publishers.length > 1
                ? <button type="button" aria-haspopup="dialog" className="min-h-11 text-accent" onClick={(event) => show(event.currentTarget, round, "sources")}>
                    {t(`${round.publishers.length} 家报道`, `${round.publishers.length} publishers`)}
                  </button>
                : <span className="py-2">{round.source.name}</span>}
              {round.amountDisclosures.length > 0 && (
                <button type="button" aria-haspopup="dialog" className="min-h-11 text-accent" onClick={(event) => show(event.currentTarget, round, "amount")}>
                  {t("多源口径不一", "Reports disagree")}
                </button>
              )}
            </div>
          </li>
        ))}
      </ul>
      {row && (
        <Sheet open={open} onClose={() => setOpen(false)} title={row.company}>
          <div className="space-y-4 pb-2 wrap-anywhere">
            {selection?.section === "round" && (
              <>
                {row.summary && <p className="text-ink-3">{row.summary}</p>}
                <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 text-ui-body-sm">
                  <dt>{t("轮次", "Round")}</dt><dd><FundingRound row={row} /></dd>
                  <dt>{t("日期", "Date")}</dt><dd><FundingDate row={row} requestedDay={requestedDay} /></dd>
                  <dt>{t("金额", "Amount")}</dt><dd className="whitespace-pre-wrap">{row.amount ?? t("未披露", "Undisclosed")}</dd>
                  <dt>{t("赛道", "Sectors")}</dt><dd>{sectors(row) || "—"}</dd>
                  <dt>{t("投资方", "Investors")}</dt><dd>{row.investors.join(t("、", ", ")) || "—"}</dd>
                  {row.supplementedOn && <><dt>{t("补充于", "Updated")}</dt><dd><time dateTime={row.supplementedOn}>{row.supplementedOn}</time></dd></>}
                </dl>
              </>
            )}
            {selection?.section !== "amount" && (
              <section>
                <h2 className="font-semibold text-ink">{t("报道来源", "Publishers")}</h2>
                <ul className="mt-1 space-y-1 text-ink-3">
                  {row.publishers.map((publisher) => <li key={publisher}>{publisher}</li>)}
                </ul>
              </section>
            )}
            {selection?.section !== "sources" && row.amountDisclosures.length > 0 && (
              <section>
                <h2 className="font-semibold text-ink">{t("多源口径不一", "Reports disagree")}</h2>
                <FundingDisclosures row={row} />
              </section>
            )}
            <Link className={buttonClass("secondary", "sm")} to={`/items/${row.id}`}>{t("查看确认报道", "Read the confirmed report")}</Link>
          </div>
        </Sheet>
      )}
    </div>
  );
}
