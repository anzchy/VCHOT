// Operators' corrections of funding rows (issue #72), applied by every rebuild to the rows derived from the reports as
// they are now. Pure: the rebuild supplies the reports and the unrevoked corrections (correction-records.ts).
//
// A correction is bound to the report it was given on (article id, publication revision, the version of its text as
// #71's evidence names it, and the issuer the parser read then), never to a row id the next rebuild replaces. It applies only while that report is still in the table's input
// as it was: a withdrawn report, or one whose source no longer qualifies, leaves nothing for it to apply to, so it
// never brings old content back; a revised report, or one now read as another issuer, holds its row for review
// (`correction_stale`) instead of carrying a correction made on other words.
import type { FundingCorrectionKind, FundingDateConflict } from "../contract.ts";
import { reportVersion } from "./evidence.ts";
import { parseFundingAmount } from "./fields.ts";
import { companyAnchor, filterBucket, fundingReportSubject, mergeFundingReports, readLabel, sameDealCandidates, type FundingReport } from "./merge.ts";

export type FundingAmountTier = "fuzzy" | "approximate" | "exact";

export type FundingCorrectionValue =
  | { company: string }
  | { round: string }
  | { amount: string | null; tier: FundingAmountTier | null }
  | { investors: string[] }
  | Record<string, never>;

export interface FundingCorrection {
  id: number;
  kind: FundingCorrectionKind;
  articleId: string;
  revision: number;
  /** The text hash of the report version (`reportVersion(report, "zh")`) the correction was given on. */
  textHash: string;
  /** The issuer the parser read from the report when the correction was given. */
  subject: string | null;
  /** A merge's other row, by one of its reports. */
  targetArticleId: string | null;
  targetRevision: number | null;
  targetTextHash: string | null;
  targetSubject: string | null;
  value: FundingCorrectionValue;
}

/** What became of a correction in a rebuild, recorded on the rows it touched. */
export interface RoundCorrection {
  id: number;
  kind: FundingCorrectionKind;
  state: "applied" | "stale";
}

type Round = ReturnType<typeof mergeFundingReports>["rounds"][number];
type Binding = "ok" | "stale" | "inactive";

export const subjectOf = (report: FundingReport) => fundingReportSubject(report).company;

/** The round label an operator wrote, as the table keys it, or null when it names no round. */
export function correctedLabel(text: string): { key: string; display: string } | null {
  const label = readLabel(text.trim(), "");
  if (label.key !== "未标注") return label;
  return ["未标注", "新一轮"].includes(text.trim()) ? { key: "未标注", display: text.trim() } : null;
}

/**
 * The rows with the operators' corrections applied, oldest correction first, and what each did:
 * - a split takes the report out of its row into a row of its own (several reports of another issuer split from one
 *   row are put back together by merging them);
 * - a merge puts the two rows its reports are in into one, the earlier report leading;
 * - the field corrections then replace the company, round, amount or investors of the row the report is in, and an
 *   exclusion keeps that row out of the counts.
 * Rows no correction regroups are exactly the rows without corrections.
 */
export function correctFundingRounds(input: readonly FundingReport[], corrections: readonly FundingCorrection[]) {
  const reports = new Map(input.map((report) => [report.article_id, report]));
  const subjects = new Map<string, string | null>();
  const subject = (id: string) => subjects.get(id) ?? subjects.set(id, subjectOf(reports.get(id)!)).get(id)!;
  const bound = (id: string, revision: number, textHash: string | null, given: string | null): Binding => {
    const report = reports.get(id);
    if (!report) return "inactive";
    return report.revision === revision && reportVersion(report, "zh")!.textHash === textHash && subject(id) === given ? "ok" : "stale";
  };
  const ordered = [...corrections].sort((a, b) => a.id - b.id);
  const binding = new Map(ordered.map((c) => {
    const own = bound(c.articleId, c.revision, c.textHash, c.subject);
    const other = c.kind === "merge" ? bound(c.targetArticleId!, c.targetRevision!, c.targetTextHash, c.targetSubject) : "ok";
    return [c.id, own === "inactive" || other === "inactive" ? "inactive" : own === "stale" || other === "stale" ? "stale" : "ok"] as const;
  }));

  let merged = mergeFundingReports(input);
  const regroups = ordered.filter((c) => binding.get(c.id) === "ok" && (c.kind === "merge" || c.kind === "split"));
  if (regroups.length) {
    const groups = merged.rounds.map((round) => round.members.map((member) => member.article_id));
    const touched = new Set<number>();
    const at = (id: string) => groups.findIndex((group) => group.includes(id));
    for (const c of regroups) {
      const from = at(c.articleId);
      if (from < 0) continue;
      if (c.kind === "split") {
        if (groups[from]!.length === 1) continue;
        groups[from] = groups[from]!.filter((id) => id !== c.articleId);
        touched.add(from).add(groups.push([c.articleId]) - 1);
      } else {
        const to = at(c.targetArticleId!);
        if (to < 0 || to === from) continue;
        groups[from]!.push(...groups[to]!);
        groups[to] = [];
        touched.add(from);
      }
    }
    const grouped = new Map<string, string>();
    for (const index of touched) for (const id of groups[index]!) grouped.set(id, `operator:${groups[index]![0]}`);
    merged = mergeFundingReports(input, grouped);
  }

  const { rounds, skipped } = merged;
  const roundOf = (id: string) => rounds.find((round) => round.members.some((member) => member.article_id === id));
  const notes = new Map<Round, RoundCorrection[]>();
  const conflicts = new Map<Round, FundingDateConflict[]>();
  const excluded = new Set<Round>();
  const note = (round: Round, c: FundingCorrection, state: RoundCorrection["state"]) =>
    (notes.get(round) ?? notes.set(round, []).get(round)!).push({ id: c.id, kind: c.kind, state });
  for (const c of ordered) {
    const state = binding.get(c.id);
    if (state === "inactive") continue;
    if (state === "stale") {
      for (const id of c.kind === "merge" ? [c.articleId, c.targetArticleId!] : [c.articleId]) {
        const round = roundOf(id);
        if (!round || notes.get(round)?.some((n) => n.id === c.id)) continue;
        note(round, c, "stale");
        (conflicts.get(round) ?? conflicts.set(round, []).get(round)!).push({ reason: "correction_stale", articleId: id, kind: c.kind });
      }
      continue;
    }
    const round = roundOf(c.articleId);
    if (!round) continue;
    const value = c.value as Record<string, unknown>;
    if (c.kind === "company") {
      // The corrected issuer replaces every name the reports gave it: hints and rumour links compare this one.
      const anchor = companyAnchor(value.company as string, "");
      round.company = value.company as string;
      round.identity.names = [...anchor.names].sort();
      round.identity.legal = anchor.legal;
    } else if (c.kind === "round") {
      const label = correctedLabel(value.round as string)!;
      round.mergeKey = label.key;
      round.roundLabel = label.display;
      round.filterBucket = filterBucket(label.key, round.main.tags);
    } else if (c.kind === "amount") {
      const text = value.amount as string | null;
      // Read as the rules read an amount, so that it compares with other rows' amounts; the precision is the operator's.
      const read = text ? parseFundingAmount(text) : null;
      round.fields.amount = text ? { text, tier: value.tier as FundingAmountTier, currency: read?.currency ?? "", value: read?.value ?? null } : null;
      round.fields.amountConflict = false;
      round.fields.amountReports = [];
    } else if (c.kind === "investors") round.fields.investors = [...value.investors as string[]];
    else if (c.kind === "exclude") excluded.add(round);
    note(round, c, "applied");
  }
  // Same-deal hints (#70) of the rows as corrected: none from or to an excluded row, none resting on a replaced value.
  const counted = rounds.filter((round) => !excluded.has(round));
  for (const round of rounds) {
    round.identity.candidates = excluded.has(round) ? [] : sameDealCandidates(round, counted.slice(0, counted.indexOf(round)));
  }
  return { rounds, skipped, corrections: notes, conflicts, excluded };
}
