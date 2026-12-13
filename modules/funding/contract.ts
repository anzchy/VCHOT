// What the funding module's preview API answers and its page reads (plain data, shared over HTTP).

import type { FundingWindowKind } from "./windows.ts";

export type FundingBucket = "种子/天使" | "Pre-A" | "A轮" | "B轮" | "C轮及以后" | "战略融资" | "Pre-IPO" | "未标注";

export interface FundingWindowRow {
  /** The primary report's id: its page is /items/<id>. */
  id: string;
  title: string;
  summary: string | null;
  /** Beijing calendar date of the first confirmed disclosure. */
  disclosedOn: string;
  publishedAt: string;
  dateOnly: boolean;
  source: { name: string };
  company: string;
  roundLabel: string;
  roundKey: string;
  filterBucket: FundingBucket;
  publishers: string[];
  amount: string | null;
  amountTier: "fuzzy" | "approximate" | "exact" | null;
  investors: string[];
  /** Distinct sector tags in taxonomy order. Each listed sector counts this round once. */
  sectors: string[];
  /** Latest Beijing date that improved the amount or added an investor, after first disclosure. */
  supplementedOn: string | null;
  /** Competing disclosures at the selected tier and currency. Empty when there is no dispute. */
  amountDisclosures: Array<{ articleId: string; publisher: string; amount: string }>;
  /** `pending`: a date conflict holds it for review; it is listed apart and not counted. */
  dateStatus: "current" | "pending";
  dates: FundingDates;
}

export type FundingDatePrecision = "day" | "month" | "year";

/** Why a round's disclosure date is doubtful (issue #69). `articleId` is the report the doubt is about. */
export type FundingDateConflict =
  /** The report's own text dates this round's announcement before its source date (one day's leeway). */
  | { reason: "stated_earlier"; articleId: string; on: string; precision: FundingDatePrecision }
  /** An operator recorded evidence of an earlier disclosure. */
  | { reason: "evidence_earlier"; articleId: string; on: string; precision: FundingDatePrecision; url: string }
  /** The same company disclosed this labelled round more than a year earlier, with no dated evidence either way. */
  | { reason: "same_round_earlier"; articleId: string; earlierArticleId: string; earlierOn: string }
  /** An operator held it for review without a dated source yet. */
  | { reason: "operator"; articleId: string }
  /** An operator's verdict was given on an earlier version of the report, which has since been revised. */
  | { reason: "review_stale"; articleId: string; verdict: "pending" | "historical" | "corrected" | "current" };

/** Every date a round rests on, each with its basis and precision. Dates of only a day carry no time. */
export interface FundingDates {
  /** When this site first found the primary report (never used to date the round). */
  discoveredAt: string;
  /** The primary report's source date; `day` when the source gave no time. */
  sourcePublishedAt: string;
  sourcePrecision: "minute" | "day";
  /**
   * The earliest financing date a member's own text states for this round, as precise as the text: `disclosed`
   * dates an announcement, `completed` the deal (which may precede its first disclosure and is only recorded).
   */
  stated: { on: string; precision: FundingDatePrecision; kind: "disclosed" | "completed"; articleId: string } | null;
  /** The day the round is counted on: its earliest member's source date, or an operator's day-precise correction. */
  firstCredible: { on: string; precision: "minute" | "day"; basis: "source" | "evidence"; articleId: string };
  conflicts: FundingDateConflict[];
}

export interface FundingWindowRumour {
  /** The first rumour report's article id. */
  id: string;
  title: string;
  disclosedOn: string;
  publishers: string[];
  confirmation: { id: string; disclosedOn: string } | null;
}

export interface FundingWindow {
  requestedDay: string;
  /** Newest disclosure day in this window, or null when it is empty. */
  day: string | null;
  /** Latest visible disclosure before this window, or null if there is none. */
  previousDisclosureDay: string | null;
  window: { kind: FundingWindowKind; key: string; start: string; end: string };
  /** Up to 15 populated windows on each side, plus the selected window if populated, newest first. */
  availableKeys: string[];
  /** Counted rounds only. */
  count: number;
  rows: FundingWindowRow[];
  /** Rounds disclosed in this window whose date awaits review: shown, never counted. */
  pending: FundingWindowRow[];
  rumours: FundingWindowRumour[];
}

export interface FilteredFundingWindow extends FundingWindow {
  /** Matching rows; count, navigation and any window summary describe the full window. */
  filteredCount: number;
}
