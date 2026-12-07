// Measures the funding-round rule prototype (scripts/funding-prototype.ts) against the labelled samples in
// tests/fixtures/funding/ and prints the numbers docs/funding-rules.md reports. No database, network or model.
//
//   node scripts/eval-funding.ts --set dev              tune on this one
//   node scripts/eval-funding.ts --set holdout --final  once, after the parser and gates are frozen
//   node scripts/eval-funding.ts --set rumours --final  the blind rumour set, once, after the freeze
//   node scripts/eval-funding.ts --set audit --final    every merge over all snapshot reports, after the freeze
//   node scripts/eval-funding.ts --set order            the A / AB / ABC cases and input-order independence
//   node scripts/eval-funding.ts --set history          gaps for the 30-day merge and 60-day rumour windows
//   node scripts/eval-funding.ts --set roundups         roundup titles and two-organisation single-deal titles (tuned on)
// Add --json for machine output, --show for per-report detail.
import { readFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { beijingDate, beijingMidnight } from "@aihot/contracts/time";
import { buildTable, normalizeName, parseReport, type Report, type Table } from "./funding-prototype.ts";

const DIR = path.join(import.meta.dirname, "..", "tests", "fixtures", "funding");
const read = <T>(file: string): T => JSON.parse(readFileSync(path.join(DIR, file), "utf8")) as T;

interface Label { id: string; split: "dev" | "holdout" | "pool"; round: string; kind: string; company: string; label: string; amount?: string | null; investors?: string[] }

const { values } = parseArgs({
  options: {
    set: { type: "string", default: "dev" },
    final: { type: "boolean", default: false },
    json: { type: "boolean", default: false },
    show: { type: "boolean", default: false },
  },
});

const frac = (n: number, d: number) => ({ n, d, rate: d ? Math.round((n / d) * 1000) / 1000 : null });
const sameAmount = (a: string, b: string) => normalizeName(a).replace(/人民币|元$/g, "") === normalizeName(b).replace(/人民币|元$/g, "");
const companyMatches = (parsed: string, gold: string) => gold.split("/").some((g) => normalizeName(g) === normalizeName(parsed));

function snapshot(): { reports: Report[]; labels: Map<string, Label> } {
  const snap = read<{ items: Report[] }>("snapshot-2026-12-06.json");
  const labels = new Map(read<{ items: Label[] }>("labels.json").items.map((l) => [l.id, l]));
  return { reports: snap.items, labels };
}

/** Field precision (denominator: reports where the parser read a non-empty value) and fill, grouping quality. */
function evaluateSplit(split: "dev" | "holdout") {
  const { reports, labels } = snapshot();
  // The table is always built from every snapshot report, as the rebuild will; only the split's reports are scored.
  const table = buildTable(reports);
  const inSplit = reports.filter((r) => labels.get(r.id)?.split === split);
  const detail: Record<string, unknown>[] = [];
  const f = { company: [0, 0], label: [0, 0], amount: [0, 0], investors: [0, 0] };
  const fill = { company: [0, 0], label: [0, 0], amount: [0, 0], investors: [0, 0] };
  const kinds = { wrong: 0, d: 0 };
  for (const r of inSplit) {
    const g = labels.get(r.id)!;
    const p = parseReport(r);
    kinds.d++;
    if (p.kind !== g.kind) kinds.wrong++;
    const row: Record<string, unknown> = { id: r.id, title: r.title };
    if (g.kind !== "confirmed" || p.kind !== "confirmed") { row.kind = `${p.kind} (gold ${g.kind})`; detail.push(row); continue; }
    fill.company[1]++;
    if (p.company) { f.company[1]++; const ok = companyMatches(p.company, g.company); if (ok) { f.company[0]++; fill.company[0]++; } else row.company = `${p.company} ≠ ${g.company}`; }
    else row.company = `— (gold ${g.company})`;
    if (g.label !== "未标注") fill.label[1]++;
    if (p.label.key !== "未标注") { f.label[1]++; if (p.label.key === g.label) { f.label[0]++; fill.label[0]++; } else row.label = `${p.label.key} ≠ ${g.label}`; }
    else if (g.label !== "未标注") row.label = `未标注 (gold ${g.label})`;
    if (g.amount) fill.amount[1]++;
    if (p.amount) { f.amount[1]++; if (g.amount && sameAmount(p.amount.text, g.amount)) { f.amount[0]++; fill.amount[0]++; } else row.amount = `${p.amount.text} ≠ ${g.amount}`; }
    else if (g.amount) row.amount = `— (gold ${g.amount})`;
    const gi = (g.investors ?? []).map(normalizeName);
    if (gi.length) fill.investors[1]++;
    if (p.investors?.length) {
      f.investors[1]++;
      const wrong = p.investors.filter((i) => !gi.includes(normalizeName(i)));
      if (!wrong.length) { f.investors[0]++; if (gi.length) fill.investors[0]++; } else row.investors = `wrong: ${wrong.join("、")} (gold ${(g.investors ?? []).join("、") || "—"})`;
    } else if (gi.length) row.investors = `— (gold ${(g.investors ?? []).join("、")})`;
    if (Object.keys(row).length > 2) detail.push(row);
  }
  return {
    set: split,
    reports: inSplit.length,
    kindErrors: frac(kinds.wrong, kinds.d),
    precision: Object.fromEntries(Object.entries(f).map(([k, [n, d]]) => [k, frac(n!, d!)])),
    fill: Object.fromEntries(Object.entries(fill).map(([k, [n, d]]) => [k, frac(n!, d!)])),
    grouping: grouping(table, labels, (id) => labels.get(id)?.split === split),
    detail,
  };
}

/**
 * Wrong merges (a row whose members belong to two real rounds; every member counts, also outside the split), recall
 * (real confirmed rounds with a row), mis-splits (one real round in two rows although each report's own company and
 * label agree and they lie within 30 days) and rule-internal splits (the reports' own texts disagree, so the rules
 * keep them apart on purpose: B vs 新一轮, 翱捷创芯 vs 翱捷科技).
 */
function grouping(table: Table, labels: Map<string, Label>, scored: (id: string) => boolean) {
  const rowOf = new Map<string, number>();
  table.rounds.forEach((r, i) => r.members.forEach((m) => rowOf.set(m, i)));
  const touched = table.rounds.filter((r) => r.members.some(scored));
  const merges = touched.filter((r) => r.members.length > 1);
  const wrong = merges.filter((r) => new Set(r.members.map((m) => labels.get(m)?.round)).size > 1);
  const clusters = new Map<string, Label[]>();
  for (const l of labels.values()) if (scored(l.id) && l.kind === "confirmed") clusters.set(l.round, [...(clusters.get(l.round) ?? []), l]);
  let found = 0, multi = 0, missplit = 0, ruleSplit = 0;
  const splits: string[] = [];
  for (const [round, members] of clusters) {
    const rows = new Set(members.map((m) => rowOf.get(m.id)).filter((x) => x !== undefined));
    if (rows.size) found++;
    if (members.length < 2) continue;
    multi++;
    if (rows.size < 2) continue;
    const agree = new Set(members.map((m) => `${normalizeName(m.company.split("/")[0]!)}|${m.label}`)).size === 1;
    if (agree) { missplit++; splits.push(`误拆 ${round}`); } else { ruleSplit++; splits.push(`规则内拆分 ${round}`); }
  }
  return {
    merges: merges.length,
    wrongMerges: frac(wrong.length, merges.length),
    wrongMergeRows: wrong.map((r) => `${r.company}|${r.key}: ${r.members.map((m) => labels.get(m)?.round).join(" + ")}`),
    recall: frac(found, clusters.size),
    misSplit: frac(missplit, multi),
    ruleInternalSplit: frac(ruleSplit, multi),
    splits,
  };
}

function audit() {
  const { reports, labels } = snapshot();
  const table = buildTable(reports);
  return {
    set: "audit",
    reports: reports.length,
    rows: table.rounds.length,
    skipped: table.skipped,
    rumours: table.rumours.length,
    grouping: grouping(table, labels, () => true),
    mergedRows: table.rounds.filter((r) => r.members.length > 1).map((r) => ({ row: `${r.company}|${r.label}`, rounds: [...new Set(r.members.map((m) => labels.get(m)?.round))] })),
  };
}

interface RumourItem { id: string; title: string; publishedAt: string; source: string; gold: "rumour" | "confirmed" | "negative"; pair: string | null; company: string; trap?: string | null }

function rumours() {
  const set = read<{ items: RumourItem[] }>("rumours.json").items;
  const rows = set.map((x) => ({ x, p: parseReport({ title: x.title, summary: "" }) }));
  const gold = (g: string) => rows.filter((r) => r.x.gold === g);
  const called = (k: string) => rows.filter((r) => r.p.kind === k);
  const falseRumour = rows.filter((r) => r.p.kind === "rumour" && r.x.gold !== "rumour");
  const byTrap: Record<string, { n: number; misread: number }> = {};
  for (const r of rows.filter((r) => r.x.gold !== "rumour")) {
    const t = r.x.trap ?? (r.x.gold === "negative" ? "negative" : "none");
    byTrap[t] ??= { n: 0, misread: 0 };
    byTrap[t].n++;
    if (r.p.kind !== r.x.gold) byTrap[t].misread++;
  }
  // Pairs: the rumour and its confirmation through the same grouping (both dated), absorbed within the window or not.
  const reports: Report[] = set.map((x) => ({ id: x.id, title: x.title, summary: "", source: { id: x.source, name: x.source }, publishedAt: x.publishedAt.length === 10 ? beijingMidnight(x.publishedAt).toISOString() : x.publishedAt }));
  const table = buildTable(reports);
  const pairs = new Map<string, RumourItem[]>();
  for (const x of set) if (x.pair) pairs.set(x.pair, [...(pairs.get(x.pair) ?? []), x]);
  let absorbed = 0, pairCount = 0;
  for (const members of pairs.values()) {
    const rumour = members.find((m) => m.gold === "rumour");
    const confirmed = members.find((m) => m.gold === "confirmed");
    if (!rumour || !confirmed) continue;
    pairCount++;
    const entry = table.rumours.find((r) => r.members.includes(rumour.id));
    if (entry?.confirmedBy != null && table.rounds[entry.confirmedBy]!.members.includes(confirmed.id)) absorbed++;
  }
  return {
    set: "rumours",
    items: rows.length,
    rumourRecall: frac(gold("rumour").filter((r) => r.p.kind === "rumour").length, gold("rumour").length),
    rumourPrecision: frac(called("rumour").filter((r) => r.x.gold === "rumour").length, called("rumour").length),
    falseRumours: frac(falseRumour.length, rows.length - gold("rumour").length),
    negativeRecall: frac(gold("negative").filter((r) => r.p.kind === "negative").length, gold("negative").length),
    confirmedKeptConfirmed: frac(gold("confirmed").filter((r) => r.p.kind === "confirmed").length, gold("confirmed").length),
    byTrap,
    pairsAbsorbed: frac(absorbed, pairCount),
    detail: rows.filter((r) => r.p.kind !== r.x.gold).map((r) => ({ id: r.x.id, title: r.x.title, gold: r.x.gold, called: r.p.kind, reason: r.p.reason })),
  };
}

interface RoundupItem { id: string; title: string; gold: "roundup" | "single"; company: string | null }

/** Roundups build no row; a single deal naming its investor too keeps the company, not the investor. */
function roundups() {
  const items = read<{ items: RoundupItem[] }>("roundups.json").items.map((x) => ({ x, p: parseReport({ title: x.title, summary: "" }) }));
  const gold = (g: string) => items.filter((i) => i.x.gold === g);
  return {
    set: "roundups",
    items: items.length,
    roundupsCaught: frac(gold("roundup").filter((i) => i.p.kind === "roundup").length, gold("roundup").length),
    roundupsBuildingARow: frac(gold("roundup").filter((i) => i.p.kind === "confirmed" && i.p.company).length, gold("roundup").length),
    singleKept: frac(gold("single").filter((i) => i.p.kind !== "roundup" && i.p.company && normalizeName(i.p.company) === normalizeName(i.x.company ?? "")).length, gold("single").length),
    detail: items.filter((i) => (i.x.gold === "roundup") !== (i.p.kind === "roundup") || (i.x.gold === "single" && normalizeName(i.p.company ?? "") !== normalizeName(i.x.company ?? ""))).map((i) => ({ id: i.x.id, title: i.x.title, gold: i.x.gold, called: i.p.kind, company: i.p.company })),
  };
}

interface HistoryEvent { date: string; kind: "rumour" | "confirmed"; round: string; title: string; source: string }

function history() {
  const data = read<{ companies: { company: string; events: HistoryEvent[] }[] }>("history.json").companies;
  const rumourToConfirm: number[] = [];
  const nextRound: number[] = [];
  const days = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
  for (const c of data) {
    const ev = [...c.events].sort((a, b) => (a.date < b.date ? -1 : 1));
    const confirmed = ev.filter((e) => e.kind === "confirmed");
    for (const r of ev.filter((e) => e.kind === "rumour")) {
      const next = confirmed.find((e) => e.date >= r.date);
      if (next) rumourToConfirm.push(days(r.date, next.date));
    }
    for (let i = 1; i < confirmed.length; i++) if (confirmed[i]!.round !== confirmed[i - 1]!.round) nextRound.push(days(confirmed[i - 1]!.date, confirmed[i]!.date));
  }
  const within = (xs: number[], n: number) => frac(xs.filter((x) => x <= n).length, xs.length);
  // With each window: rumours whose first later confirmation falls inside (absorbable) and next rounds that come
  // sooner than the window after the previous round (a rumour of the next round could be swallowed by the earlier one
  // only if its confirmation is dated before the rumour, which the rule forbids; the risk left is an unlabelled rumour
  // followed first by an unrelated confirmed round inside the window).
  const windows = [30, 45, 60, 90, 120].map((n) => ({ days: n, rumourConfirmedWithin: within(rumourToConfirm, n), nextRoundWithin: within(nextRound, n) }));
  // Through the prototype itself: each company's events as reports, then whether every rumour is absorbed by the right round.
  const checks = [30, 60, 90].map((n) => {
    let right = 0, wrong = 0, none = 0;
    for (const c of data) {
      const reports: Report[] = c.events.map((e, i) => ({ id: `${c.company}#${i}`, title: e.title, summary: "", source: { id: e.source, name: e.source }, publishedAt: beijingMidnight(e.date).toISOString() }));
      const table = buildTable(reports, { rumourDays: n });
      const sorted = [...c.events].map((e, i) => ({ e, id: `${c.company}#${i}` })).sort((a, b) => (a.e.date < b.e.date ? -1 : 1));
      for (const rumour of table.rumours) {
        const at = sorted.findIndex((s) => s.id === rumour.id);
        const truth = sorted.slice(at + 1).find((s) => s.e.kind === "confirmed" && (s.e.round === sorted[at]!.e.round || /新一?轮|未披露/.test(sorted[at]!.e.round)));
        if (rumour.confirmedBy == null) { none++; continue; }
        if (truth && table.rounds[rumour.confirmedBy]!.members.includes(truth.id)) right++; else wrong++;
      }
    }
    return { rumourDays: n, absorbedRight: right, absorbedWrong: wrong, notAbsorbed: none };
  });
  return { set: "history", companies: data.length, rumourToConfirmDays: rumourToConfirm.sort((a, b) => a - b), nextRoundDays: nextRound.sort((a, b) => a - b), windows, checks };
}

interface OrderCase { name: string; expect: string[][]; reports: Report[] }

/** Every permutation (or 200 seeded shuffles of larger cases) must give the same rows, and the expected ones. */
function order() {
  const cases = read<{ cases: OrderCase[] }>("order-cases.json").cases;
  const { reports } = snapshot();
  const results = cases.map((c) => {
    const rows = (t: Table) => t.rounds.map((r) => [...r.members].sort().join("+")).sort();
    const base = rows(buildTable(c.reports));
    const expect = c.expect.map((g) => [...g].sort().join("+")).sort();
    let stable = true;
    for (const perm of permutations(c.reports)) if (JSON.stringify(rows(buildTable(perm))) !== JSON.stringify(base)) stable = false;
    return { name: c.name, ok: JSON.stringify(base) === JSON.stringify(expect), stable, rows: base, expect };
  });
  const canon = (t: Table) => JSON.stringify({ r: t.rounds, m: t.rumours, s: [...t.skipped].sort((a, b) => (a.id < b.id ? -1 : 1)) });
  const base = canon(buildTable(reports));
  let seed = 20261206;
  const rand = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
  let snapshotStable = true;
  for (let i = 0; i < 50; i++) {
    const shuffled = [...reports].map((r) => ({ r, k: rand() })).sort((a, b) => a.k - b.k).map((x) => x.r);
    if (canon(buildTable(shuffled)) !== base) snapshotStable = false;
  }
  return { set: "order", cases: results, snapshotShuffles: 50, snapshotStable };
}

function* permutations<T>(xs: T[]): Generator<T[]> {
  if (xs.length <= 1) { yield xs; return; }
  for (let i = 0; i < xs.length; i++) for (const rest of permutations([...xs.slice(0, i), ...xs.slice(i + 1)])) yield [xs[i]!, ...rest];
}

const set = values.set!;
if (["holdout", "rumours", "audit"].includes(set) && !values.final) {
  console.error(`--set ${set} is the frozen evaluation: run it once, after the parser and gates are committed, with --final.`);
  process.exit(2);
}
const result =
  set === "dev" || set === "holdout" ? evaluateSplit(set)
  : set === "audit" ? audit()
  : set === "rumours" ? rumours()
  : set === "history" ? history()
  : set === "roundups" ? roundups()
  : set === "order" ? order()
  : (() => { console.error(`unknown --set ${set}`); process.exit(2); })();

if (!values.show && "detail" in result) delete (result as { detail?: unknown }).detail;
console.log(values.json ? JSON.stringify(result) : JSON.stringify(result, null, 2));
// Beijing dates only: the snapshot's first and last day, so a run on any machine reads the same calendar.
if (!values.json && set === "audit") {
  const { reports } = snapshot();
  const dates = reports.map((r) => beijingDate(r.publishedAt)).sort();
  console.log(`snapshot ${dates[0]} … ${dates[dates.length - 1]} (Beijing)`);
}
