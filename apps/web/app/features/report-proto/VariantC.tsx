// PROTOTYPE (throwaway) variant C: stage-first. Primary affordance: a day histogram you click to choose the window
// (the bars inside the window light up), above kanban columns that group the same deals by funding round.
// Information hierarchy: "how busy was it, and at which stage" before any single deal.
import { Link } from "../../lib/link";
import { DEALS, FIRST_DATE, KIND_LABEL, LAST_DATE, ROUNDS, ROUND_OTHER, addDays, countsByDate, disclosed, inWindow, mdLabel, windowOf } from "./data";
import { Footnote, KindTabs, useProto } from "./shared";

export function VariantC() {
  const p = useProto();
  const counts = countsByDate();
  const days: string[] = [];
  for (let d = FIRST_DATE; d <= LAST_DATE; d = addDays(d, 1)) days.push(d);
  const max = Math.max(1, ...days.map((d) => counts[d] ?? 0));
  const cols = [...ROUNDS, ROUND_OTHER].map((r) => ({ round: r, deals: p.deals.filter((d) => d.round === r) }));
  const total = DEALS.filter((d) => inWindow(d, windowOf(p.kind, p.date))).length;

  return (
    <div className="mx-auto w-full max-w-[var(--page-max-wide)] px-4 pb-24 lg:px-0">
      <div className="flex flex-wrap items-center gap-3 py-4">
        <h1 className="text-ui-heading-lg font-semibold tracking-[-0.01em]">融资{KIND_LABEL[p.kind].slice(0, 1)}报</h1>
        <div className="text-ui-label text-ink-4"><b className="text-ink">{total}</b> 笔 · {p.win.label} · 披露金额 {disclosed(p.deals)} 笔</div>
        <div className="ml-auto"><KindTabs kind={p.kind} search={p.search} /></div>
      </div>

      <section aria-label="每天的融资笔数" className="card mb-5 px-4 pb-2 pt-4">
        <div className="mb-2 flex items-baseline text-ui-caption text-ink-4"><span>每天的融资笔数（点柱子选一天，周和月自动扩成整周、整月）</span><span className="ml-auto">{mdLabel(FIRST_DATE)} – {mdLabel(LAST_DATE)}</span></div>
        <div className="flex h-28 items-end gap-1">
          {days.map((d) => {
            const n = counts[d] ?? 0, sel = d >= p.win.start && d <= p.win.end;
            return (
              <button key={d} type="button" onClick={() => p.setDate(d)} aria-pressed={sel} aria-label={`${mdLabel(d)}，${n} 笔`} className="group flex h-full flex-1 flex-col justify-end">
                <span className="mb-0.5 text-center text-ui-micro-8 text-ink-4 opacity-0 group-hover:opacity-100">{n}</span>
                <span className={`block w-full rounded-t-mark ${sel ? "bg-accent" : "bg-ink-4/30 group-hover:bg-ink-4/50"}`} style={{ height: `${Math.max(n ? 6 : 2, (n / max) * 100)}%` }} />
              </button>
            );
          })}
        </div>
        <div className="flex gap-1 pt-1 text-ui-micro-8 text-ink-4">{days.map((d) => <span key={d} className="flex-1 text-center">{Number(d.slice(8, 10)) === 1 || d === FIRST_DATE || d === LAST_DATE || weekdayIsMonday(d) ? Number(d.slice(8, 10)) : ""}</span>)}</div>
      </section>

      <div className="flex gap-3 overflow-x-auto pb-3">
        {cols.map((c) => (
          <section key={c.round} aria-label={c.round} className="w-[260px] shrink-0 rounded-card bg-well p-2 ring-1 ring-inset ring-line-soft">
            <h2 className="flex items-center px-2 py-1.5 text-ui-label font-semibold">{c.round}<span className="ml-auto rounded-full bg-surface px-2 text-ui-caption font-medium text-ink-3 ring-1 ring-line">{c.deals.length}</span></h2>
            <ul className="space-y-2">
              {c.deals.map((d) => (
                <li key={d.id}>
                  <Link to={`/items/${d.id}`} className="card card-hover block px-3 py-2.5">
                    <div className="flex items-baseline gap-2"><b className="truncate text-ui-body-sm font-semibold">{d.company}</b><span className="ml-auto shrink-0 text-ui-label font-medium">{d.amount ?? <span className="font-normal text-ink-4">未披露</span>}</span></div>
                    <p className="mt-1 line-clamp-2 text-ui-caption-lg text-ink-3">{d.brief}</p>
                    <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-ui-caption text-ink-4">
                      <span className="mono">{d.date.slice(5)}</span>{d.sources.length > 1 && <span title={d.sources.join("、")}>{d.sources.length} 家报道</span>}
                      {d.sectors[0] && <span className="chip h-5 px-2 text-ui-caption-sm">{d.sectors[0]}</span>}
                    </div>
                    {d.investors && <div className="mt-1 truncate text-ui-caption text-ink-4">{d.investors}</div>}
                  </Link>
                </li>
              ))}
              {c.deals.length === 0 && <li className="px-2 py-6 text-center text-ui-caption text-ink-4">—</li>}
            </ul>
          </section>
        ))}
      </div>
      <Footnote />
    </div>
  );
}

const weekdayIsMonday = (d: string) => new Date(Date.parse(d + "T00:00:00Z")).getUTCDay() === 1;
