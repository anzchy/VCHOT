// PROTOTYPE (throwaway) variant A: one dense table, like a funding database. Primary affordance: a date stepper + filters
// above a sortable-looking table. Information hierarchy: the row is the deal; nothing else competes with it.
import { useState } from "react";
import { Link } from "../../lib/link";
import { FIRST_DATE, KIND_LABEL, KIND_UNIT, LAST_DATE, ROUNDS, ROUND_OTHER, disclosed, shift, topSectors, DEALS, inWindow, windowOf } from "./data";
import { Footnote, KindTabs, useProto } from "./shared";

const chip = (on: boolean) =>
  `inline-flex h-8 items-center rounded-full px-3 text-ui-caption-lg font-medium ring-1 ring-inset ${on ? "bg-accent-soft text-accent ring-accent/35" : "bg-bg-sunk text-ink-3 ring-line-soft hover:text-ink"}`;

export function VariantA() {
  const p = useProto();
  const [rounds, setRounds] = useState<Set<string>>(new Set());
  const [sector, setSector] = useState<string | null>(null);
  const toggle = (r: string) => setRounds((s) => { const n = new Set(s); n.has(r) ? n.delete(r) : n.add(r); return n; });

  const inRange = DEALS.filter((d) => inWindow(d, p.win));
  const shown = inRange.filter((d) => (rounds.size === 0 || rounds.has(d.round)) && (!sector || d.sectors.includes(sector)));
  const roundNames = [...ROUNDS, ROUND_OTHER].filter((r) => inRange.some((d) => d.round === r));
  const prev = shift(p.kind, p.date, -1), next = shift(p.kind, p.date, 1);
  const canPrev = windowOf(p.kind, prev).end >= FIRST_DATE, canNext = windowOf(p.kind, next).start <= LAST_DATE;

  return (
    <div className="mx-auto w-full max-w-[var(--page-max-wide)] px-4 pb-24 lg:px-0">
      <div className="flex flex-wrap items-center gap-3 py-4">
        <h1 className="text-ui-heading-lg font-semibold tracking-[-0.01em]">融资{KIND_LABEL[p.kind].slice(0, 1)}报</h1>
        <div className="ml-auto"><KindTabs kind={p.kind} search={p.search} /></div>
      </div>

      <div className="mb-3 flex flex-wrap items-center gap-2">
        <button type="button" disabled={!canPrev} onClick={() => p.setDate(prev)} aria-label={`上一${KIND_UNIT[p.kind]}`} className="grid size-9 place-items-center rounded-full border border-line-strong bg-surface text-ink-2 disabled:opacity-40">‹</button>
        <div className="min-w-44 text-center text-ui-heading-sm font-semibold">{p.win.label}</div>
        <button type="button" disabled={!canNext} onClick={() => p.setDate(next)} aria-label={`下一${KIND_UNIT[p.kind]}`} className="grid size-9 place-items-center rounded-full border border-line-strong bg-surface text-ink-2 disabled:opacity-40">›</button>
        <input type="date" aria-label="跳到日期" value={p.date} min={FIRST_DATE} max={LAST_DATE} onChange={(e) => e.target.value && p.setDate(e.target.value)}
          className="h-9 rounded-full border border-line-strong bg-surface px-3 text-ui-label text-ink-2" />
        <button type="button" onClick={() => p.setDate(LAST_DATE)} className="text-ui-label text-accent">回到最新</button>
        <div className="ml-auto text-ui-label text-ink-4"><b className="text-ink">{shown.length}</b> 笔 · 披露金额 {disclosed(shown)} 笔</div>
      </div>

      <div className="mb-4 space-y-2">
        <div className="flex flex-wrap items-center gap-2"><span className="w-10 text-ui-caption text-ink-4">轮次</span>
          {roundNames.map((r) => <button key={r} type="button" aria-pressed={rounds.has(r)} onClick={() => toggle(r)} className={chip(rounds.has(r))}>{r} <span className="ml-1 text-ink-4">{inRange.filter((d) => d.round === r).length}</span></button>)}
        </div>
        <div className="flex flex-wrap items-center gap-2"><span className="w-10 text-ui-caption text-ink-4">赛道</span>
          {topSectors(inRange, 10).map((s) => <button key={s} type="button" aria-pressed={sector === s} onClick={() => setSector(sector === s ? null : s)} className={chip(sector === s)}>{s}</button>)}
        </div>
      </div>

      <div className="overflow-x-auto rounded-card border border-line bg-surface">
        <table className="w-full min-w-[980px] border-collapse text-left text-ui-label">
          <thead className="bg-accent-soft/50 text-ui-caption text-ink-3">
            <tr>{["项目", "业务简述", "轮次", "赛道", "日期", "金额", "投资方", "来源"].map((h) => <th key={h} scope="col" className="px-4 py-3 font-medium">{h}</th>)}</tr>
          </thead>
          <tbody>
            {shown.map((d) => (
              <tr key={d.id} className="border-t border-line-soft align-top hover:bg-bg-sunk/60">
                <td className="px-4 py-3 font-semibold"><Link to={`/items/${d.id}`} className="text-accent hover:underline">{d.company}</Link></td>
                <td className="max-w-[300px] px-4 py-3 text-ink-3">{d.brief}</td>
                <td className="whitespace-nowrap px-4 py-3">{d.round}</td>
                <td className="px-4 py-3 text-ink-3">{d.sectors.slice(0, 2).join("、") || "—"}</td>
                <td className="whitespace-nowrap px-4 py-3 mono text-ink-3">{d.date.slice(5)}</td>
                <td className="whitespace-nowrap px-4 py-3">{d.amount ?? <span className="text-ink-4">未披露</span>}</td>
                <td className="max-w-[200px] px-4 py-3 text-ink-3">{d.investors ?? <span className="text-ink-4">—</span>}</td>
                <td className="whitespace-nowrap px-4 py-3 text-ink-4" title={d.sources.join("、")}>{d.source}{d.sources.length > 1 && <span className="ml-1 rounded-full bg-bg-sunk px-1.5 text-ui-caption-sm text-ink-3">+{d.sources.length - 1}</span>}</td>
              </tr>
            ))}
            {shown.length === 0 && <tr><td colSpan={8} className="px-4 py-14 text-center text-ink-4">这个{KIND_UNIT[p.kind]}没有符合条件的融资。换一天，或清掉筛选。</td></tr>}
          </tbody>
        </table>
      </div>
      <Footnote />
    </div>
  );
}
