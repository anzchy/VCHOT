// PROTOTYPE (throwaway): state and the floating variant switcher shared by the three 日报/周报/月报 variants.
// Layout is NOT shared on purpose: each variant owns its structure.
import { useEffect } from "react";
import { useLocation, useSearchParams } from "react-router";
import { Link } from "../../lib/link";
import { DEALS, KINDS, KIND_LABEL, LAST_DATE, inWindow, windowOf, type Kind } from "./data";

export type Variant = "A" | "B" | "C";
export const VARIANTS: { key: Variant; name: string }[] = [
  { key: "A", name: "融资事件表" },
  { key: "B", name: "日历加时间线" },
  { key: "C", name: "轮次看板加日期直方图" },
];

/** The kind comes from the route (/daily, /weekly, /monthly), the date and variant from the URL so a view can be shared. */
export function useProto() {
  const { pathname } = useLocation();
  const [sp, setSp] = useSearchParams();
  const kind: Kind = pathname.startsWith("/weekly") ? "weekly" : pathname.startsWith("/monthly") ? "monthly" : "daily";
  const raw = sp.get("date") ?? "";
  const date = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw : LAST_DATE;
  const variant = (VARIANTS.some((v) => v.key === sp.get("variant")) ? sp.get("variant") : "A") as Variant;
  const win = windowOf(kind, date);
  const deals = DEALS.filter((d) => inWindow(d, win));
  const setDate = (d: string) => { const n = new URLSearchParams(sp); n.set("date", d); setSp(n, { replace: true, preventScrollReset: true }); };
  const setVariant = (v: Variant) => { const n = new URLSearchParams(sp); n.set("variant", v); setSp(n, { replace: true, preventScrollReset: true }); };
  return { kind, date, variant, win, deals, setDate, setVariant, search: sp.toString() };
}

/** 日｜周｜月: three real routes, so the address says which window the reader is in. Keeps variant and date. */
export function KindTabs({ kind, search }: { kind: Kind; search: string }) {
  return (
    <nav aria-label="时间范围" className="inline-flex rounded-full bg-well p-0.5 ring-1 ring-inset ring-line-soft">
      {KINDS.map((k) => (
        <Link key={k} to={{ pathname: `/${k}`, search }} replace preventScrollReset
          className={`grid h-9 place-items-center rounded-full px-4 text-ui-body-sm font-medium ${k === kind ? "bg-surface text-ink shadow-[var(--shadow-thumb)] ring-1 ring-line dark:bg-raised" : "text-ink-3"}`}
          aria-current={k === kind ? "page" : undefined}>{KIND_LABEL[k]}</Link>
      ))}
    </nav>
  );
}

export function Footnote() {
  return (
    <p className="mt-8 text-ui-caption text-ink-4">
      原型 · 数据是 2026-12-06 的线上快照（融资类条目，同一公司同一天的多源报道已粗略合并为一笔）。轮次和赛道来自模型标签；金额、投资方、简述是用规则从标题和摘要粗解析的，
      对应 issue #13 要做的结构化抽取，可能出错。
    </p>
  );
}

/** Bottom-centre pill, obviously not part of the design under review. Development builds only. */
export function PrototypeSwitcher({ variant, setVariant }: { variant: Variant; setVariant: (v: Variant) => void }) {
  const i = VARIANTS.findIndex((v) => v.key === variant);
  const go = (d: number) => setVariant(VARIANTS[(i + d + VARIANTS.length) % VARIANTS.length]!.key);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
      if (e.key === "ArrowLeft") go(-1);
      if (e.key === "ArrowRight") go(1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });
  if (!import.meta.env.DEV) return null;
  return (
    <div role="group" aria-label="原型版式切换" className="fixed inset-x-0 bottom-4 z-[90] flex justify-center">
      <div className="flex items-center gap-1 rounded-full bg-ink px-2 py-1.5 text-bg shadow-[var(--shadow-pop)]">
        <button type="button" onClick={() => go(-1)} aria-label="上一个版式" className="grid size-8 place-items-center rounded-full hover:bg-white/15">‹</button>
        <span className="min-w-52 px-2 text-center text-ui-label font-semibold">{variant}（{VARIANTS[i]!.name}）</span>
        <button type="button" onClick={() => go(1)} aria-label="下一个版式" className="grid size-8 place-items-center rounded-full hover:bg-white/15">›</button>
      </div>
    </div>
  );
}
