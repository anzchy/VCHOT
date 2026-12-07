// PROTOTYPE (throwaway): data for the 日报/周报/月报 variants. Reads a frozen snapshot of the funding items on
// vchot.jackcheng.tech (fixture.json, 2026-12-06), no API calls. Round and sector come from the model's tags; amount,
// investors and the one-line brief are rough regex guesses from the title and summary, which is exactly what issue #13
// (structured funding fields) would replace. Nothing here is meant to survive into production.
import raw from "./fixture.json";

export type Kind = "daily" | "weekly" | "monthly";
export const KINDS: Kind[] = ["daily", "weekly", "monthly"];
export const KIND_LABEL: Record<Kind, string> = { daily: "日报", weekly: "周报", monthly: "月报" };
export const KIND_UNIT: Record<Kind, string> = { daily: "日", weekly: "周", monthly: "月" };

export const ROUNDS = ["种子/天使", "Pre-A", "A轮", "B轮", "C轮及以后", "战略融资", "Pre-IPO"] as const;
export const ROUND_OTHER = "未标注";
const NOT_SECTOR = new Set<string>(["融资", "其他", ...ROUNDS]);

export interface Deal {
  id: string;
  title: string;
  company: string;
  brief: string;
  round: string;
  sectors: string[];
  amount: string | null;
  investors: string | null;
  source: string;
  sources: string[]; // every source that reported this deal (merged, see mergeDuplicates)
  date: string; // Beijing date, YYYY-MM-DD
  time: string; // Beijing time, HH:mm ("00:00" when the source only gave a date)
}

const DAY = 86_400_000;
/** Beijing is UTC+8 with no daylight saving. */
function beijing(iso: string): { date: string; time: string } {
  const d = new Date(new Date(iso).getTime() + 8 * 3_600_000).toISOString();
  return { date: d.slice(0, 10), time: d.slice(11, 16) };
}

const AMOUNT = /(?:近|约|超|逾|超过)?(?:\d+(?:\.\d+)?|数)(?:十|百|千)?(?:万|亿)(?:元|美元|欧元)?(?:人民币)?/;
const COMPANY_CUT = /(完成|获|宣布|拿下|获得|再获|斩获|连续|成功|提前|新一轮|入股|领投)/;

function parse(it: (typeof raw.items)[number]): Deal {
  const when = beijing(it.publishedAt ?? it.timelineAt);
  const cut = it.title.search(COMPANY_CUT);
  const company = (cut > 1 ? it.title.slice(0, cut) : it.title).replace(/[，,：:]/g, "").trim().slice(0, 14);
  const amount = it.title.match(AMOUNT)?.[0] ?? it.summary.match(AMOUNT)?.[0] ?? null;
  const inv = it.summary.match(/由(.{2,40}?)(?:领投|联合投资|独家投资|共同投资|战略投资|投资)/)?.[1] ?? it.summary.match(/(.{2,24}?)领投/)?.[1] ?? null;
  return {
    id: it.id,
    title: it.title,
    company,
    brief: (it.summary.split("。")[0] ?? it.summary).slice(0, 72),
    round: ROUNDS.find((r) => it.tags.includes(r)) ?? ROUND_OTHER,
    sectors: it.tags.filter((t) => !NOT_SECTOR.has(t)).slice(0, 3),
    amount,
    investors: inv ? inv.replace(/^[，、；\s]+/, "").slice(0, 28) : null,
    source: it.source.name.replace(/（.*?）/g, ""),
    sources: [it.source.name.replace(/（.*?）/g, "")],
    date: when.date,
    time: when.time,
  };
}

/** Crude de-duplication: the same company on the same Beijing day is one deal reported by several sources. The richest
 * record (most text, an amount, a known round) wins. Issue #13 asks for the real rule (company + round + date). */
function mergeDuplicates(deals: Deal[]): Deal[] {
  const key = (d: Deal) => d.company.toLowerCase().replace(/（.*?）|\(.*?\)|\s/g, "") + "|" + d.date;
  const groups = new Map<string, Deal[]>();
  for (const d of deals) groups.set(key(d), [...(groups.get(key(d)) ?? []), d]);
  return [...groups.values()].map((g) => {
    const score = (d: Deal) => d.brief.length + (d.amount ? 40 : 0) + (d.round !== ROUND_OTHER ? 40 : 0) + (d.investors ? 20 : 0);
    const best = [...g].sort((a, b) => score(b) - score(a))[0]!;
    return { ...best, sources: [...new Set(g.flatMap((d) => d.sources))] };
  });
}

export const RAW_COUNT = raw.items.length;
export const DEALS: Deal[] = mergeDuplicates(raw.items.map(parse)).sort((a, b) => (a.date + a.time < b.date + b.time ? 1 : -1));
export const SNAPSHOT_AT = raw.fetchedAt;
export const FIRST_DATE = DEALS[DEALS.length - 1]!.date;
export const LAST_DATE = DEALS[0]!.date;

// ---- dates (all Beijing calendar dates as YYYY-MM-DD strings, computed in UTC so no machine time zone leaks in) ----
const ms = (d: string) => Date.parse(d + "T00:00:00Z");
const fmt = (t: number) => new Date(t).toISOString().slice(0, 10);
export const addDays = (d: string, n: number) => fmt(ms(d) + n * DAY);
export const weekday = (d: string) => "日一二三四五六"[new Date(ms(d)).getUTCDay()]!;
export const weekStart = (d: string) => addDays(d, -((new Date(ms(d)).getUTCDay() + 6) % 7));
export const monthStart = (d: string) => d.slice(0, 8) + "01";
export function monthEnd(d: string): string { const x = new Date(ms(d)); return fmt(Date.UTC(x.getUTCFullYear(), x.getUTCMonth() + 1, 0)); }
export const mdLabel = (d: string) => `${Number(d.slice(5, 7))}月${Number(d.slice(8, 10))}日`;

export interface Window { start: string; end: string; label: string }
export function windowOf(kind: Kind, anchor: string): Window {
  if (kind === "daily") return { start: anchor, end: anchor, label: `${mdLabel(anchor)} 周${weekday(anchor)}` };
  if (kind === "weekly") { const s = weekStart(anchor); const e = addDays(s, 6); return { start: s, end: e, label: `${mdLabel(s)} – ${mdLabel(e)}` }; }
  const s = monthStart(anchor); return { start: s, end: monthEnd(anchor), label: `${anchor.slice(0, 4)}年${Number(anchor.slice(5, 7))}月` };
}
export function shift(kind: Kind, anchor: string, dir: 1 | -1): string {
  if (kind === "daily") return addDays(anchor, dir);
  if (kind === "weekly") return addDays(anchor, 7 * dir);
  const x = new Date(ms(anchor)); return fmt(Date.UTC(x.getUTCFullYear(), x.getUTCMonth() + dir, 1));
}
export const inWindow = (d: Deal, w: Window) => d.date >= w.start && d.date <= w.end;
export const countsByDate = (): Record<string, number> => DEALS.reduce<Record<string, number>>((m, d) => ((m[d.date] = (m[d.date] ?? 0) + 1), m), {});

export function topSectors(deals: Deal[], n = 8): string[] {
  const c = new Map<string, number>();
  for (const d of deals) for (const s of d.sectors) c.set(s, (c.get(s) ?? 0) + 1);
  return [...c.entries()].sort((a, b) => b[1] - a[1]).slice(0, n).map(([s]) => s);
}
export const disclosed = (deals: Deal[]) => deals.filter((d) => d.amount).length;
