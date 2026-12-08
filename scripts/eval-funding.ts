// Measures the funding-round rule prototype (scripts/funding-prototype.ts) against the labelled samples in
// tests/fixtures/funding/ and prints the numbers docs/funding-rules.md reports. No database, network or model.
//
// Development and calibration (run any time; every one of these has been seen while writing the rules):
//   node scripts/eval-funding.ts --set dev            the 40-report development split of the 2026-12-06 snapshot
//   node scripts/eval-funding.ts --set holdout-r1     round 1's holdout (used once in round 1, now development)
//   node scripts/eval-funding.ts --set audit-r1       every merge over all 122 snapshot reports (used in round 1)
//   node scripts/eval-funding.ts --set rumours-r1     round 1's rumour set (used, overlaps history.json)
//   node scripts/eval-funding.ts --set roundups-r1    roundup titles and company-plus-investor titles (tuned on)
//   node scripts/eval-funding.ts --set order          A / AB / ABC / BC cases and input-order independence
//   node scripts/eval-funding.ts --set cases          fictional parse cases (fields a rule must keep or drop)
//   node scripts/eval-funding.ts --set history        hand-paired gaps for the 30-day merge and 60-day rumour windows
// Archived development material: holdout-r2 | rumours-r2 | negatives-r2 | roundups-r2
// Frozen (once each, after the parser and the gates are committed, with --final):
//   --set holdout-r3 | rumours-r3 | negatives-r3 | roundups-r3
// --final includes all per-report details. Outside final runs, --show displays discrepancies.
import { readFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { beijingDate, beijingMidnight } from "@aihot/contracts/time";
import { amountText, buildTable, days, MERGE_DAYS, nameKey, normalizeName, parseReport, RUMOUR_DAYS, type Report, type Table } from "./funding-prototype.ts";

const DIR = path.join(import.meta.dirname, "..", "tests", "fixtures", "funding");
const read = <T>(file: string): T => JSON.parse(readFileSync(path.join(DIR, file), "utf8")) as T;

interface Label { id: string; split?: string; round: string; kind: string; company: string; label: string; amount?: string | null; investors?: string[] }

const { values } = parseArgs({
  options: {
    set: { type: "string", default: "dev" },
    final: { type: "boolean", default: false },
    json: { type: "boolean", default: false },
    show: { type: "boolean", default: false },
  },
});

// ---------------------------------------------------------------- verdicts

/**
 * One measured number and its verdict (docs/funding-rules.md 「门槛」). A zero-tolerance gate that has seen an error
 * fails whatever the sample size; otherwise a denominator under its minimum is 样本不足 and never passes. 报数 = no gate.
 */
type Verdict = "通过" | "失败" | "样本不足" | "报数";
interface Measure { n: number; d: number; rate: number | null; min: number | null; gate: string; verdict: Verdict }

const rate = (n: number, d: number) => (d ? Math.round((n / d) * 1000) / 1000 : null);
const report = (n: number, d: number): Measure => ({ n, d, rate: rate(n, d), min: null, gate: "报数", verdict: "报数" });
const atLeast = (n: number, d: number, line: number, min: number): Measure => ({
  n, d, rate: rate(n, d), min, gate: `≥ ${line * 100}%`,
  verdict: d < min ? "样本不足" : n / d >= line ? "通过" : "失败",
});
const atMost = (n: number, d: number, line: number, min: number): Measure => ({
  n, d, rate: rate(n, d), min, gate: `≤ ${line * 100}%`,
  verdict: d < min ? "样本不足" : n / d <= line ? "通过" : "失败",
});
const zero = (n: number, d: number, min: number, enough = d >= min): Measure => ({
  n, d, rate: rate(n, d), min, gate: "= 0",
  verdict: n > 0 ? "失败" : enough ? "通过" : "样本不足",
});

/** The minimum denominators (decision 3 of round 2; the same numbers are in docs/funding-rules.md). */
export const MIN = { merges: 10, company: 20, label: 20, amount: 15, investors: 15, rounds: 10, multiRounds: 10, rumours: 20, confusers: 20, negatives: 20, controls: 20, roundups: 20 };

// ---------------------------------------------------------------- reports with labels

const sameAmount = (a: string, b: string) => amountText(a) === amountText(b);
const companyMatches = (parsed: string, gold: string) => gold.split("/").some((g) => nameKey(g) === nameKey(parsed));
const aliases = (gold: string) => new Set(gold.split("/").map(nameKey));

function snapshot(): { reports: Report[]; labels: Map<string, Label> } {
  const snap = read<{ items: Report[] }>("snapshot-2026-12-06.json");
  const labels = new Map(read<{ items: Label[] }>("labels.json").items.map((l) => [l.id, l]));
  return { reports: snap.items, labels };
}

/** A frozen file: reports in the snapshot's shape, each with its label under `gold`. */
function labelledFile(file: string): { reports: Report[]; labels: Map<string, Label> } {
  const items = read<{ items: (Report & { gold: Omit<Label, "id"> })[] }>(file).items;
  return { reports: items.map(({ gold: _g, ...r }) => r), labels: new Map(items.map((x) => [x.id, { id: x.id, ...x.gold }])) };
}

/**
 * Fields, kinds and grouping on one set of reports. The table is built from these reports only (a split never sees
 * another split's anchors). Field precision counts every report the parser calls confirmed and reads the field from;
 * a report that is not really a confirmed round counts as wrong there.
 */
function evaluate(set: string, reports: Report[], labels: Map<string, Label>) {
  const table = buildTable(reports);
  const detail: Record<string, unknown>[] = [];
  const counts = (): Record<"company" | "label" | "amount" | "investors", [number, number]> => ({ company: [0, 0], label: [0, 0], amount: [0, 0], investors: [0, 0] });
  const f = counts();
  const fill = counts();
  const inv = { found: 0, gold: 0 };
  let kindWrong = 0;
  for (const r of reports) {
    const g = labels.get(r.id)!;
    const p = parseReport(r);
    if (p.kind !== g.kind) kindWrong++;
    const row: Record<string, unknown> = { id: r.id, title: r.title };
    if (values.final) Object.assign(row, {
      gold: g,
      called: { kind: p.kind, company: p.company, label: p.label.key, amount: p.amount?.text ?? null, investors: p.investors, reason: p.reason },
    });
    if (p.kind !== g.kind) row.kind = `${p.kind} (gold ${g.kind})`;
    const real = g.kind === "confirmed";
    if (real) {
      fill.company[1]++;
      if (g.label !== "未标注") fill.label[1]++;
      if (g.amount) fill.amount[1]++;
      if (g.investors?.length) fill.investors[1]++;
      inv.gold += g.investors?.length ?? 0;
    }
    if (p.kind !== "confirmed") { if (values.final || row.kind) detail.push(row); continue; }
    if (p.company) {
      f.company[1]++;
      if (real && companyMatches(p.company, g.company)) { f.company[0]++; fill.company[0]++; } else row.company = `${p.company} ≠ ${g.company}`;
    } else if (real) row.company = `— (gold ${g.company})`;
    if (p.label.key !== "未标注") {
      f.label[1]++;
      if (real && p.label.key === g.label) { f.label[0]++; fill.label[0]++; } else row.label = `${p.label.key} ≠ ${g.label}`;
    } else if (real && g.label !== "未标注") row.label = `未标注 (gold ${g.label})`;
    if (p.amount) {
      f.amount[1]++;
      if (real && g.amount && sameAmount(p.amount.text, g.amount)) { f.amount[0]++; fill.amount[0]++; } else row.amount = `${p.amount.text} ≠ ${g.amount}`;
    } else if (real && g.amount) row.amount = `— (gold ${g.amount})`;
    const gi = (g.investors ?? []).map(normalizeName);
    const read = (p.investors ?? []).map(normalizeName);
    if (real) inv.found += gi.filter((x) => read.includes(x)).length;
    if (read.length) {
      f.investors[1]++;
      const wrong = (p.investors ?? []).filter((i) => !gi.includes(normalizeName(i)));
      if (real && !wrong.length) { f.investors[0]++; if (gi.length) fill.investors[0]++; } else row.investors = `wrong: ${wrong.join("、")} (gold ${(g.investors ?? []).join("、") || "—"})`;
    } else if (gi.length) row.investors = `— (gold ${(g.investors ?? []).join("、")})`;
    if (gi.length && read.length && gi.some((x) => !read.includes(x))) row.investorsMissed = (g.investors ?? []).filter((x) => !read.includes(normalizeName(x))).join("、");
    if (Object.keys(row).length > 2) detail.push(row);
  }
  const [cn, cd] = f.company, [ln, ld] = f.label, [an, ad] = f.amount, [vn, vd] = f.investors;
  return {
    set,
    reports: reports.length,
    kindErrors: report(kindWrong, reports.length),
    precision: {
      company: atLeast(cn, cd, 0.95, MIN.company),
      label: atLeast(ln, ld, 0.95, MIN.label),
      amount: atLeast(an, ad, 0.9, MIN.amount),
      investors: atLeast(vn, vd, 0.9, MIN.investors),
    },
    investorRecall: report(inv.found, inv.gold),
    fill: Object.fromEntries(Object.entries(fill).map(([k, [n, d]]) => [k, report(n, d)])),
    grouping: grouping(table, reports, labels),
    detail,
  };
}

/**
 * Wrong merges (a row whose members belong to two real rounds), recall (real confirmed rounds with a row), mis-splits
 * (one real round in two rows although every report's own company aliases meet, its own label agrees and the reports
 * lie within 30 days) and rule-internal splits (the texts disagree, or lie further apart than the window, so the rules
 * keep them apart on purpose: B vs 新一轮, 翱捷科技 vs 翱捷创芯).
 */
function grouping(table: Table, reports: Report[], labels: Map<string, Label>) {
  const date = new Map(reports.map((r) => [r.id, beijingDate(r.publishedAt)]));
  const rowOf = new Map<string, number>();
  table.rounds.forEach((r, i) => r.members.forEach((m) => rowOf.set(m, i)));
  const merges = table.rounds.filter((r) => r.members.length > 1);
  const wrong = merges.filter((r) => new Set(r.members.map((m) => labels.get(m)?.round)).size > 1);
  const clusters = new Map<string, Label[]>();
  for (const l of labels.values()) if (l.kind === "confirmed") clusters.set(l.round, [...(clusters.get(l.round) ?? []), l]);
  let found = 0, multi = 0, missplit = 0, ruleSplit = 0;
  const splits: string[] = [];
  for (const [round, members] of clusters) {
    const rows = new Set(members.map((m) => rowOf.get(m.id)).filter((x) => x !== undefined));
    if (rows.size) found++;
    if (members.length < 2) continue;
    const built = members.filter((m) => rowOf.has(m.id));
    const missing = members.filter((m) => !rowOf.has(m.id)).map((m) => m.id);
    if (missing.length) splits.push(`缺行 ${round}: ${missing.join(", ")}`);
    if (built.length < 2) continue;
    multi++;
    if (rows.size < 2) continue;
    const sets = built.map((m) => aliases(m.company));
    const namesMeet = sets.every((a) => sets.every((b) => [...a].some((x) => b.has(x))));
    const dates = built.map((m) => date.get(m.id)!).sort();
    const within = days(dates[0]!, dates[dates.length - 1]!) <= MERGE_DAYS;
    if (namesMeet && new Set(built.map((m) => m.label)).size === 1 && within) { missplit++; splits.push(`误拆 ${round}`); }
    else { ruleSplit++; splits.push(`规则内拆分 ${round}${within ? "" : "（超出 30 天）"}`); }
  }
  return {
    wrongMerges: zero(wrong.length, merges.length, MIN.merges),
    ...(values.final ? { mergedRows: merges.map((r) => ({ company: r.company, label: r.key, members: r.members })) } : {}),
    wrongMergeRows: wrong.map((r) => `${r.company}|${r.key}: ${r.members.map((m) => labels.get(m)?.round).join(" + ")}`),
    recall: atLeast(found, clusters.size, 0.9, MIN.rounds),
    misSplit: atMost(missplit, multi, 0.1, MIN.multiRounds),
    ruleInternalSplit: report(ruleSplit, multi),
    splits,
  };
}

function split(name: "dev" | "holdout") {
  const { reports, labels } = snapshot();
  const inSplit = reports.filter((r) => labels.get(r.id)?.split === name);
  return evaluate(name === "dev" ? "dev" : "holdout-r1", inSplit, new Map(inSplit.map((r) => [r.id, labels.get(r.id)!])));
}

function audit() {
  const { reports, labels } = snapshot();
  const table = buildTable(reports);
  return {
    set: "audit-r1",
    reports: reports.length,
    rows: table.rounds.length,
    skipped: table.skipped,
    rumours: table.rumours.length,
    grouping: grouping(table, reports, labels),
    mergedRows: table.rounds.filter((r) => r.members.length > 1).map((r) => ({ row: `${r.company}|${r.label}`, rounds: [...new Set(r.members.map((m) => labels.get(m)?.round))] })),
  };
}

// ---------------------------------------------------------------- kinds: rumours, negative progress, roundups

interface KindItem { id: string; title: string; summary?: string; publishedAt: string; source: string; gold: string; pair?: string | null; company?: string | null; trap?: string | null }

const asReport = (x: KindItem): Report => ({
  id: x.id, title: x.title, summary: x.summary ?? "", source: { id: x.source, name: x.source },
  publishedAt: x.publishedAt.length === 10 ? beijingMidnight(x.publishedAt).toISOString() : x.publishedAt,
});

/** Ids that end up as a member of a confirmed row when the whole set is built into one table. */
const inRows = (t: Table) => new Set(t.rounds.flatMap((r) => r.members));

/**
 * Rumours: false rumours over the confusers (gold confirmed or negative), recall over the true rumours. Pairs are
 * scored per rumour: inside the 60-day window it should be absorbed by its own confirmation, outside it should not.
 */
function rumours(set: string, file: string) {
  const items = read<{ items: KindItem[] }>(file).items;
  const rows = items.map((x) => ({ x, p: parseReport(asReport(x)) }));
  const gold = (g: string) => rows.filter((r) => r.x.gold === g);
  const confusers = rows.filter((r) => r.x.gold !== "rumour");
  const falseRumour = confusers.filter((r) => r.p.kind === "rumour");
  const enough = gold("rumour").length >= MIN.rumours && confusers.length >= MIN.confusers;
  const byTrap: Record<string, { n: number; misread: number }> = {};
  for (const r of confusers) {
    const t = r.x.trap ?? (r.x.gold === "negative" ? "negative" : "none");
    byTrap[t] ??= { n: 0, misread: 0 };
    byTrap[t].n++;
    if (r.p.kind !== r.x.gold) byTrap[t].misread++;
  }
  const table = buildTable(items.map(asReport));
  const built = inRows(table);
  const byId = new Map(items.map((x) => [x.id, x]));
  const confirmations = new Map<string, KindItem[]>();
  for (const x of items) if (x.pair && x.gold === "confirmed") confirmations.set(x.pair, [...(confirmations.get(x.pair) ?? []), x]);
  const pairs: Record<"inside" | "outside", [number, number]> = { inside: [0, 0], outside: [0, 0] };
  for (const x of items.filter((i) => i.gold === "rumour" && i.pair && confirmations.has(i.pair))) {
    const own = confirmations.get(x.pair!)!;
    const first = own.map((c) => beijingDate(asReport(c).publishedAt)).sort()[0]!;
    const gap = days(beijingDate(asReport(x).publishedAt), first);
    const entry = table.rumours.find((r) => r.members.includes(x.id));
    const absorbedRight = entry?.confirmedBy != null && table.rounds[entry.confirmedBy]!.members.every((id) => byId.get(id)?.pair === x.pair);
    const inside = gap >= 0 && gap <= RUMOUR_DAYS;
    const side = inside ? pairs.inside : pairs.outside;
    side[1]++;
    if (inside ? absorbedRight : entry?.confirmedBy == null) side[0]++;
  }
  return {
    set,
    items: rows.length,
    truths: gold("rumour").length,
    confusers: confusers.length,
    falseRumours: zero(falseRumour.length, confusers.length, MIN.confusers, enough),
    rumourRecall: { ...report(gold("rumour").filter((r) => r.p.kind === "rumour").length, gold("rumour").length), min: MIN.rumours },
    rumourPrecision: report(rows.filter((r) => r.p.kind === "rumour" && r.x.gold === "rumour").length, rows.filter((r) => r.p.kind === "rumour").length),
    truthsInConfirmedRows: report(gold("rumour").filter((r) => built.has(r.x.id)).length, gold("rumour").length),
    negativesInConfirmedRows: report(gold("negative").filter((r) => built.has(r.x.id)).length, gold("negative").length),
    confirmedKeptConfirmed: report(gold("confirmed").filter((r) => r.p.kind === "confirmed").length, gold("confirmed").length),
    byTrap,
    pairsAbsorbedInsideWindow: report(...pairs.inside),
    pairsLeftAloneOutsideWindow: report(...pairs.outside),
    detail: rows.filter((r) => values.final || r.p.kind !== r.x.gold).map((r) => ({ id: r.x.id, title: r.x.title, gold: r.x.gold, called: r.p.kind, reason: r.p.reason })),
  };
}

/** Negative progress (gold negative) must not be a member of any confirmed row; confirmed controls (gold control) should be. */
function negatives(set: string, file: string) {
  const items = read<{ items: KindItem[] }>(file).items;
  const built = inRows(buildTable(items.map(asReport)));
  const neg = items.filter((x) => x.gold === "negative"), ctl = items.filter((x) => x.gold === "control");
  return {
    set,
    items: items.length,
    negativesInConfirmedRows: zero(neg.filter((x) => built.has(x.id)).length, neg.length, MIN.negatives, neg.length >= MIN.negatives && ctl.length >= MIN.controls),
    controlsKept: { ...report(ctl.filter((x) => built.has(x.id)).length, ctl.length), min: MIN.controls },
    detail: items.filter((x) => values.final || (x.gold === "negative") === built.has(x.id)).map((x) => ({ id: x.id, title: x.title, gold: x.gold, called: parseReport(asReport(x)).kind, built: built.has(x.id) })),
  };
}

/** Roundups build no row; a single deal naming its investor too keeps the company, not the investor. */
function roundups(set: string, file: string) {
  const items = read<{ items: KindItem[] }>(file).items.map((x) => ({ ...x, publishedAt: x.publishedAt ?? "2026-01-01", source: x.source ?? "?" }));
  const table = buildTable(items.map(asReport));
  const built = inRows(table);
  const rowCompany = new Map(table.rounds.flatMap((r) => r.members.map((m) => [m, r.company] as const)));
  const ru = items.filter((x) => x.gold === "roundup"), single = items.filter((x) => x.gold === "single");
  const kept = single.filter((x) => rowCompany.has(x.id) && nameKey(rowCompany.get(x.id)!) === nameKey(x.company ?? ""));
  return {
    set,
    items: items.length,
    roundupsInConfirmedRows: zero(ru.filter((x) => built.has(x.id)).length, ru.length, MIN.roundups, ru.length >= MIN.roundups && single.length >= MIN.controls),
    singleKeptWithItsCompany: { ...report(kept.length, single.length), min: MIN.controls },
    detail: items.filter((x) => values.final || (x.gold === "roundup" ? built.has(x.id) : !kept.includes(x))).map((x) => ({ id: x.id, title: x.title, gold: x.gold, company: rowCompany.get(x.id) ?? null })),
  };
}

// ---------------------------------------------------------------- calibration

interface HistoryEvent { date: string; deal: string; unsure?: boolean; kind: "rumour" | "confirmed"; round: string; title: string; source: string }

/**
 * The 60-day rumour cap and the 30-day merge window on hand-paired deals: a rumour counts only with the first confirmed
 * event of its own deal; next rounds are the gaps between the first confirmed events of consecutive distinct deals.
 * Events marked unsure stay out of both lists.
 */
function history() {
  const data = read<{ companies: { company: string; events: HistoryEvent[] }[] }>("history.json").companies;
  const rumourToConfirm: { company: string; days: number }[] = [];
  const nextRound: { company: string; days: number }[] = [];
  let unpaired = 0;
  for (const c of data) {
    const ev = c.events.filter((e) => !e.unsure);
    const confirmedOn = new Map<string, string>();
    for (const e of ev) if (e.kind === "confirmed" && (!confirmedOn.has(e.deal) || e.date < confirmedOn.get(e.deal)!)) confirmedOn.set(e.deal, e.date);
    for (const r of ev.filter((e) => e.kind === "rumour")) {
      const on = confirmedOn.get(r.deal);
      if (on) rumourToConfirm.push({ company: c.company, days: days(r.date, on) }); else unpaired++;
    }
    const firsts = [...confirmedOn.values()].sort();
    for (let i = 1; i < firsts.length; i++) nextRound.push({ company: c.company, days: days(firsts[i - 1]!, firsts[i]!) });
  }
  const within = (xs: { days: number }[], n: number) => report(xs.filter((x) => x.days >= 0 && x.days <= n).length, xs.length);
  const windows = [30, 45, 60, 90, 120].map((n) => ({ days: n, rumourConfirmedWithin: within(rumourToConfirm, n), nextRoundWithin: within(nextRound, n) }));
  // Through the prototype itself: every rumour (not unsure) absorbed by a round of its own deal, by another deal's round, or not at all.
  const checks = [30, 60, 90].map((n) => {
    let right = 0, wrong = 0, none = 0;
    for (const c of data) {
      const reports: Report[] = c.events.map((e, i) => ({ id: `${c.company}#${i}`, title: e.title, summary: "", source: { id: e.source, name: e.source }, publishedAt: beijingMidnight(e.date).toISOString() }));
      const table = buildTable(reports, { rumourDays: n });
      for (const rumour of table.rumours) {
        const own = c.events[Number(rumour.id.split("#")[1])]!;
        if (own.unsure) continue;
        if (rumour.confirmedBy == null) { none++; continue; }
        const absorbedBy = table.rounds[rumour.confirmedBy]!.members.map((m) => c.events[Number(m.split("#")[1])]!);
        if (absorbedBy.every((e) => !e.unsure && e.deal === own.deal)) right++; else wrong++;
      }
    }
    return { rumourDays: n, absorbedRight: right, absorbedWrong: wrong, notAbsorbed: none };
  });
  const sorted = (xs: { company: string; days: number }[]) => [...xs].sort((a, b) => a.days - b.days).map((x) => `${x.days} ${x.company}`);
  return { set: "history", companies: data.length, unpairedRumours: unpaired, rumourToConfirmDays: sorted(rumourToConfirm), nextRoundDays: sorted(nextRound), windows, checks };
}

// ---------------------------------------------------------------- deterministic cases

interface OrderCase { name: string; expect: string[][]; reports: Report[] }

/** Every permutation of small cases (200 seeded shuffles above 6 reports) must give the same rows, and the expected ones. */
function order() {
  const cases = read<{ cases: OrderCase[] }>("order-cases.json").cases;
  const { reports } = snapshot();
  let seed = 20261206;
  const rand = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
  const shuffles = <T>(xs: T[], k: number) => Array.from({ length: k }, () => [...xs].map((x) => ({ x, k: rand() })).sort((a, b) => a.k - b.k).map((y) => y.x));
  const results = cases.map((c) => {
    const rows = (t: Table) => t.rounds.map((r) => [...r.members].sort().join("+")).sort();
    const base = rows(buildTable(c.reports));
    const expect = c.expect.map((g) => [...g].sort().join("+")).sort();
    let stable = true;
    for (const perm of c.reports.length <= 6 ? permutations(c.reports) : shuffles(c.reports, 200)) if (JSON.stringify(rows(buildTable(perm))) !== JSON.stringify(base)) stable = false;
    return { name: c.name, ok: JSON.stringify(base) === JSON.stringify(expect), stable, rows: base, expect };
  });
  const canon = (t: Table) => JSON.stringify({ r: t.rounds, m: t.rumours, s: [...t.skipped].sort((a, b) => (a.id < b.id ? -1 : 1)) });
  const base = canon(buildTable(reports));
  let snapshotStable = true;
  for (const shuffled of shuffles(reports, 50)) if (canon(buildTable(shuffled)) !== base) snapshotStable = false;
  return { set: "order", cases: results, snapshotShuffles: 50, snapshotStable };
}

function* permutations<T>(xs: T[]): Generator<T[]> {
  if (xs.length <= 1) { yield xs; return; }
  for (let i = 0; i < xs.length; i++) for (const rest of permutations([...xs.slice(0, i), ...xs.slice(i + 1)])) yield [xs[i]!, ...rest];
}

interface ParseCase { name: string; title: string; summary?: string; expect: { kind?: string; company?: string | null; key?: string; amount?: string | null; tier?: string; currency?: string; investors?: string[] | null } }

/** Fictional reports with the fields a rule must read, keep or drop; each case lists only the fields it is about. */
function cases() {
  const list = read<{ cases: ParseCase[] }>("parse-cases.json").cases;
  const results = list.map((c) => {
    const p = parseReport({ title: c.title, summary: c.summary ?? "" });
    const got = { kind: p.kind, company: p.company, key: p.label.key, amount: p.amount?.text ?? null, tier: p.amount?.tier, currency: p.amount?.currency, investors: p.investors };
    const wrong = Object.entries(c.expect).filter(([k, v]) => JSON.stringify(got[k as keyof typeof got] ?? null) !== JSON.stringify(v ?? null)).map(([k, v]) => `${k}: ${JSON.stringify(got[k as keyof typeof got] ?? null)} ≠ ${JSON.stringify(v)}`);
    return { name: c.name, ok: !wrong.length, wrong };
  });
  return { set: "cases", cases: results.length, failed: results.filter((r) => !r.ok) };
}

// ---------------------------------------------------------------- main

const FROZEN = ["holdout-r3", "rumours-r3", "negatives-r3", "roundups-r3"];
const set = values.set!;
if (FROZEN.includes(set) && !values.final) {
  console.error(`--set ${set} is a frozen evaluation: run it once, after the parser and gates are committed, with --final.`);
  process.exit(2);
}
const result =
  set === "dev" ? split("dev")
  : set === "holdout-r1" ? split("holdout")
  : set === "audit-r1" ? audit()
  : set === "rumours-r1" ? rumours(set, "rumours.json")
  : set === "roundups-r1" ? roundups(set, "roundups.json")
  : set === "history" ? history()
  : set === "order" ? order()
  : set === "cases" ? cases()
  : (set === "holdout-r2" || set === "holdout-r3") ? (({ reports, labels }) => evaluate(set, reports, labels))(labelledFile(`${set}.json`))
  : (set === "rumours-r2" || set === "rumours-r3") ? rumours(set, `${set}.json`)
  : (set === "negatives-r2" || set === "negatives-r3") ? negatives(set, `${set}.json`)
  : (set === "roundups-r2" || set === "roundups-r3") ? roundups(set, `${set}.json`)
  : (() => { console.error(`unknown --set ${set}`); process.exit(2); })();

if (!values.show && !values.final && "detail" in result) delete (result as { detail?: unknown }).detail;
console.log(values.json ? JSON.stringify(result) : JSON.stringify(result, null, 2));
// Beijing dates only: the snapshot's first and last day, so a run on any machine reads the same calendar.
if (!values.json && set === "audit-r1") {
  const { reports } = snapshot();
  const dates = reports.map((r) => beijingDate(r.publishedAt)).sort();
  console.log(`snapshot ${dates[0]} … ${dates[dates.length - 1]} (Beijing)`);
}
