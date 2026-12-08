// A page of reports grouped by Beijing day: a time rail with rows on desktop, rows under grey day bars on
// phones (全部动态, topics, search results).
import { IntentLink } from "../../components/ui/IntentLink";
import { useMemo } from "react";
import type { FeedItemSummary } from "@aihot/contracts/site";
import { IconChevronRight } from "../../components/icons";
import { beijingDate, beijingTime, monthDay, monthDayEn } from "@aihot/contracts/time";
import { byBeijingDay, formatCount, weekdayLong, weekdayShort } from "../../lib/format";
import { markRead, useReadSet } from "../../lib/local-state";
import { FeedItem } from "./FeedItem";
import { useLocale, useT } from "../../lib/i18n";

export function DayList({ items, todayCount = null, headerAside, tagTopics, currentTopicSlug }: {
  items: FeedItemSummary[];
  todayCount?: number | null;
  headerAside?: React.ReactNode;
  tagTopics?: Record<string, string>;
  currentTopicSlug?: string;
}) {
  const readSet = useReadSet();
  const today = beijingDate(Date.now());
  const days = useMemo(() => byBeijingDay(items, (it) => it.timelineAt), [items]);
  return (
    <div>
      {days.map(({ day, entries: list }, i) => (
        <section key={day} aria-label={day}>
          <DayHeader day={day} today={today} count={day === today ? todayCount : null} aside={i === 0 ? headerAside : undefined} />
          <ol className="lg:pt-1">
            {list.map((it) => (
              <TimelineSlot key={it.id} at={it.timelineAt}>
                <FeedItem item={it} read={readSet.has(it.id)} onOpen={markRead} showTags tagTopics={tagTopics} currentTopicSlug={currentTopicSlug} at={it.timelineAt} />
              </TimelineSlot>
            ))}
          </ol>
        </section>
      ))}
    </div>
  );
}

/**
 * Numbered pages (the list stays crawlable), with previous / next at the ends. Phones show previous,
 * "2 / 50" and next as large buttons; the numbers stay in the page for crawlers.
 */
export function Pagination({ page, pageCount, href }: { page: number; pageCount: number; href: (p: number) => string }) {
  const t = useT();
  if (pageCount <= 1) return null;
  const pages = [...new Set([1, pageCount, page - 2, page - 1, page, page + 1, page + 2].filter((p) => p >= 1 && p <= pageCount))].sort((a, b) => a - b);
  const btn = "inline-flex h-9 min-w-9 items-center justify-center rounded-full px-2.5 transition-colors touch:h-11 touch:min-w-11";
  return (
    <nav aria-label={t("分页", "Pages")} className="mt-6 flex flex-wrap items-center justify-center gap-3 lg:gap-1">
      {page > 1 && (
        <IntentLink to={href(page - 1)} className={`${btn} h-11 border border-line-strong bg-surface px-5 text-ui-body-sm text-ink-2 active:bg-bg-sunk lg:h-9 touch:h-11 lg:px-3 lg:text-ui-label lg:text-ink-3 lg:hover:border-ink-4 lg:hover:text-ink`}>
          {t("上一页", "Previous")}
        </IntentLink>
      )}
      <span className="num px-1 text-ui-label text-ink-4 lg:hidden">
        {page} / {pageCount}
      </span>
      {pages.map((p, i) => (
        <span key={p} className="hidden items-center gap-1 lg:flex">
          {i > 0 && p - pages[i - 1]! > 1 && <span className="px-0.5 text-ink-4">…</span>}
          <IntentLink
            to={href(p)}
            aria-current={p === page ? "page" : undefined}
            className={`num ${btn} text-ui-label ${p === page ? "bg-ink font-semibold text-bg" : "text-ink-3 hover:bg-bg-sunk hover:text-ink"}`}
          >
            {p}
          </IntentLink>
        </span>
      ))}
      {page < pageCount && (
        <IntentLink to={href(page + 1)} className={`${btn} h-11 gap-0.5 border border-line-strong bg-surface px-5 text-ui-body-sm text-ink-2 active:bg-bg-sunk lg:h-9 touch:h-11 lg:px-3 lg:text-ui-label lg:text-ink-3 lg:hover:border-ink-4 lg:hover:text-ink`}>
          {t("下一页", "Next")} <IconChevronRight size={14} />
        </IntentLink>
      )}
    </nav>
  );
}

/** Sticky day header under the phone bar: a quiet row on desktop, a grey full-width bar on phones; `aside` ends the row. */
function DayHeader({ day, today, count, aside }: { day: string; today: string; count: number | null; aside?: React.ReactNode }) {
  const t = useT();
  const locale = useLocale();
  const date = t(monthDay(day, today), monthDayEn(day, today));
  const items = (n: number) => t(<><span className="num">{n}</span> 条</>, <><span className="num">{formatCount(n, "en")}</span> {n === 1 ? "item" : "items"}</>);
  return (
    <div className="bleed sticky top-[var(--bar-h)] z-20 bg-daybar lg:mx-0 lg:bg-bg lg:px-0">
      <div className="flex h-9 items-center gap-2 lg:hidden">
        <span className="text-ui-body-sm font-bold text-ink">{day === today ? t("今天", "Today") : date}</span>
        {day === today && <span className="text-ui-caption-lg text-ink-4">{date}</span>}
        <span className="text-ui-caption-lg text-ink-4">{weekdayShort(day, locale)}</span>
        <span className="ml-auto flex items-center gap-1 text-ui-caption-lg text-ink-4">
          {aside}
          {count !== null && <span>{items(count)}</span>}
        </span>
      </div>
      {/* Desktop: date text shares the page's left edge, regardless of how many digits it has. */}
      <div className="hidden h-11 items-center gap-3 lg:flex">
        <time dateTime={day} className="whitespace-nowrap text-ui-heading-sm font-semibold leading-6 text-ink">{date}</time>
        <span className="text-ui-label text-ink-4">
          {weekdayLong(day, locale)}
          {count !== null && (
            <>
              {" · "}
              {items(count)}
            </>
          )}
        </span>
        {aside && <span className="ml-auto text-ui-caption text-ink-4">{aside}</span>}
      </div>
    </div>
  );
}

/**
 * One dated slot: the time, the rail (desktop) and the item. The rail is a 1px line from this node's
 * centre to the next one's, so the day reads as one continuous thread.
 */
function TimelineSlot({ at, children }: { at: string; children: React.ReactNode }) {
  return (
    <li className="group/slot bleed touch:has-[a:active]:bg-bg-sunk/70 lg:mx-0 lg:px-0 lg:touch:has-[a:active]:bg-transparent">
      {/* Phones: the row without the rail (the item shows its time); a hairline between rows. */}
      <div className="grid grid-cols-[minmax(0,1fr)] border-b border-line-soft py-3.5 group-last/slot:border-b-0 lg:grid-cols-[64px_22px_minmax(0,1fr)] lg:border-b-0 lg:py-0 lg:pb-3 lg:group-last/slot:pb-0">
        <time dateTime={at} className="mono hidden text-ink-3 lg:block lg:pt-[17px] lg:text-ui-caption-lg lg:font-semibold lg:leading-6">
          {beijingTime(at)}
        </time>
        <span aria-hidden="true" className="relative hidden lg:block">
          <span className="absolute -bottom-[41px] left-[10.5px] top-[29px] w-px bg-line-strong group-last/slot:hidden" />
          <span className="absolute left-[7.5px] top-[25.5px] size-[7px] rounded-full bg-accent shadow-[0_0_0_4px_var(--bg)] transition-transform group-hover/slot:scale-[1.15]" />
        </span>
        {children}
      </div>
    </li>
  );
}
