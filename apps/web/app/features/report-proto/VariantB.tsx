// PROTOTYPE (throwaway) variant B: calendar-first. Primary affordance: a month calendar whose cells are tinted by how
// many deals landed that day; picking a day, a week row or the month title chooses the report window. Information
// hierarchy: time first, deal details second, in a day-grouped timeline beside the calendar.
import { Link } from "../../lib/link";
import { FIRST_DATE, KIND_LABEL, KIND_UNIT, LAST_DATE, addDays, countsByDate, disclosed, mdLabel, monthEnd, monthStart, shift, weekStart, weekday, windowOf } from "./data";
import { Footnote, KindTabs, useProto } from "./shared";

const WEEK = ["一", "二", "三", "四", "五", "六", "日"];

function Calendar({ date, kind, win, setDate }: { date: string; kind: "daily" | "weekly" | "monthly"; win: { start: string; end: string }; setDate: (d: string) => void }) {
  const counts = countsByDate();
  const first = monthStart(date), last = monthEnd(date);
  const cells: string[] = [];
  for (let d = weekStart(first); d <= addDays(weekStart(last), 6); d = addDays(d, 1)) cells.push(d);
  const max = Math.max(1, ...Object.values(counts));
  const inMonth = (d: string) => d >= first && d <= last;
  const prevM = shift("monthly", date, -1), nextM = shift("monthly", date, 1);
  return (
    <div className="card p-4">
      <div className="mb-2 flex items-center">
        <button type="button" onClick={() => setDate(prevM)} aria-label="上个月" className="grid size-8 place-items-center rounded-full text-ink-3 hover:bg-bg-sunk">‹</button>
        <div className="flex-1 text-center text-ui-body font-semibold">{date.slice(0, 4)}年{Number(date.slice(5, 7))}月</div>
        <button type="button" onClick={() => setDate(nextM)} aria-label="下个月" className="grid size-8 place-items-center rounded-full text-ink-3 hover:bg-bg-sunk">›</button>
      </div>
      <div className="grid grid-cols-7 gap-1 text-center text-ui-caption text-ink-4">{WEEK.map((w) => <div key={w} className="py-1">{w}</div>)}</div>
      <div className="grid grid-cols-7 gap-1">
        {cells.map((d) => {
          const n = counts[d] ?? 0, sel = d >= win.start && d <= win.end, off = d < FIRST_DATE || d > LAST_DATE;
          const tint = n ? { background: `color-mix(in srgb, var(--accent) ${12 + Math.round((n / max) * 50)}%, transparent)` } : undefined;
          return (
            <button key={d} type="button" disabled={off} onClick={() => setDate(d)} aria-label={`${mdLabel(d)}，${n} 笔`} aria-pressed={sel} style={sel ? undefined : tint}
              className={`relative grid h-11 place-items-center rounded-control text-ui-label ${sel ? "bg-accent font-semibold text-accent-contrast" : n ? "text-ink" : "text-ink-4"} ${inMonth(d) ? "" : "opacity-40"} disabled:cursor-default disabled:opacity-25`}>
              {Number(d.slice(8, 10))}
              {n > 0 && <span className={`absolute bottom-0.5 text-ui-micro-8 ${sel ? "text-accent-contrast" : "text-ink-3"}`}>{n}</span>}
            </button>
          );
        })}
      </div>
      <p className="mt-3 text-ui-caption text-ink-4">{kind === "daily" ? "点一天看当天" : kind === "weekly" ? "点任意一天，选中它所在的周" : "点任意一天，选中整个月"}。数字是当天的融资笔数。</p>
    </div>
  );
}

export function VariantB() {
  const p = useProto();
  const days = [...new Set(p.deals.map((d) => d.date))];
  const prev = shift(p.kind, p.date, -1), next = shift(p.kind, p.date, 1);
  return (
    <div className="mx-auto w-full max-w-[var(--page-max-wide)] px-4 pb-24 lg:px-0">
      <div className="flex flex-wrap items-center gap-3 py-4">
        <h1 className="text-ui-heading-lg font-semibold tracking-[-0.01em]">融资{KIND_LABEL[p.kind].slice(0, 1)}报</h1>
        <div className="ml-auto"><KindTabs kind={p.kind} search={p.search} /></div>
      </div>
      <div className="grid gap-6 lg:grid-cols-[320px_1fr]">
        <aside className="lg:sticky lg:top-6 lg:self-start">
          <Calendar date={p.date} kind={p.kind} win={p.win} setDate={p.setDate} />
        </aside>
        <section aria-label="融资列表">
          <div className="mb-2 flex items-center gap-3">
            <div className="text-ui-heading-sm font-semibold">{p.win.label}</div>
            <div className="text-ui-label text-ink-4"><b className="text-ink">{p.deals.length}</b> 笔 · 披露金额 {disclosed(p.deals)} 笔</div>
            <div className="ml-auto flex gap-1">
              <button type="button" onClick={() => p.setDate(prev)} disabled={windowOf(p.kind, prev).end < FIRST_DATE} aria-label={`上一${KIND_UNIT[p.kind]}`} className="grid size-8 place-items-center rounded-full border border-line-strong bg-surface disabled:opacity-40">‹</button>
              <button type="button" onClick={() => p.setDate(next)} disabled={windowOf(p.kind, next).start > LAST_DATE} aria-label={`下一${KIND_UNIT[p.kind]}`} className="grid size-8 place-items-center rounded-full border border-line-strong bg-surface disabled:opacity-40">›</button>
            </div>
          </div>
          {days.length === 0 && <div className="card py-14 text-center text-ui-label text-ink-4">这个{KIND_UNIT[p.kind]}没有融资。</div>}
          {days.map((day) => {
            const list = p.deals.filter((d) => d.date === day);
            return (
              <div key={day} className="mb-5">
                <div className="sticky top-0 z-20 flex h-10 items-center gap-2 bg-bg text-ui-body-sm font-bold">{mdLabel(day)} <span className="font-normal text-ink-4">周{weekday(day)} · {list.length} 笔</span></div>
                <ul className="card divide-y divide-line-soft">
                  {list.map((d) => (
                    <li key={d.id}>
                      <Link to={`/items/${d.id}`} className="grid gap-x-4 gap-y-1 px-4 py-3 hover:bg-bg-sunk/60 sm:grid-cols-[1fr_auto]">
                        <span className="min-w-0"><b className="text-ui-body font-semibold">{d.company}</b><span className="ml-2 text-ui-label text-ink-3">{d.brief}</span></span>
                        <span className="flex items-center gap-2 sm:justify-end">
                          <span className="inline-flex h-5 items-center rounded-full bg-bg-sunk px-2 text-ui-caption-sm font-medium text-ink-3 ring-1 ring-inset ring-line-soft">{d.round}</span>
                          <span className="text-ui-label font-medium">{d.amount ?? <span className="text-ink-4">未披露</span>}</span>
                        </span>
                        <span className="text-ui-caption text-ink-4 sm:col-span-2">{d.investors ? `投资方 ${d.investors} · ` : ""}{d.sectors.slice(0, 2).join("、")}{d.sectors.length ? " · " : ""}{d.sources.length > 1 ? `${d.sources.length} 家报道：${d.sources.join("、")}` : d.source}</span>
                      </Link>
                    </li>
                  ))}
                </ul>
              </div>
            );
          })}
        </section>
      </div>
      <Footnote />
    </div>
  );
}
