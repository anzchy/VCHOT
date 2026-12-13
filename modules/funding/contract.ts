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
  /**
   * `pending`: a date conflict, or an operator's correction made on an earlier version of a report, holds it for
   * review; `excluded`: an operator found it is no financing of its own to count (issue #72). Either is listed apart
   * and not counted.
   */
  dateStatus: "current" | "pending" | "excluded";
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
  | { reason: "review_stale"; articleId: string; verdict: "pending" | "historical" | "corrected" | "current" }
  /** An operator corrected the row on an earlier version of the report, or on another issuer it was read as (issue #72). */
  | { reason: "correction_stale"; articleId: string; kind: FundingCorrectionKind };

/** What an operator may correct in a funding row (issue #72). */
export type FundingCorrectionKind = "company" | "round" | "amount" | "investors" | "merge" | "split" | "exclude";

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
  /** Rounds disclosed in this window held for review or excluded by an operator (`dateStatus`): shown, never counted. */
  pending: FundingWindowRow[];
  rumours: FundingWindowRumour[];
}

export interface FilteredFundingWindow extends FundingWindow {
  /** Matching rows; count, navigation and any window summary describe the full window. */
  filteredCount: number;
}

/** An operator's correction as submitted to the admin API (issue #72). `date` records a #69 date verdict. */
export type FundingCorrectionProposal = {
  /** The report the correction is given on: it binds to this report's current version. */
  articleId: string;
  reason: string;
  /** A public source (`url`) or words quoted from the bound report's own title or summary (`quote`); at least one. */
  evidence: { url?: string; quote?: string };
} & (
  | { kind: "company"; company: string }
  | { kind: "round"; round: string }
  | { kind: "amount"; amount: string | null; tier: "fuzzy" | "approximate" | "exact" | null }
  | { kind: "investors"; investors: string[] }
  /** The other row, by any of its reports. */
  | { kind: "merge"; targetArticleId: string }
  | { kind: "split" }
  | { kind: "exclude" }
  | { kind: "date"; verdict: "pending" | "historical" | "corrected" | "current"; evidenceOn?: string }
);

/** A funding row as the corrections page shows it, before or after a correction. */
export interface FundingCorrectionRow {
  primaryArticleId: string;
  disclosedOn: string;
  company: string;
  roundLabel: string;
  amount: string | null;
  investors: string[];
  status: FundingWindowRow["dateStatus"];
  members: string[];
}

export interface FundingCorrectionPreview {
  /** Send it back with the submission: it fails with 409 if the rows, reports or corrections changed meanwhile. */
  token: string;
  /** Every report whose row the correction changes, with its row before and after (null: in no row). */
  affected: Array<{ articleId: string; title: string; before: FundingCorrectionRow | null; after: FundingCorrectionRow | null }>;
  /** The counted rounds of every Beijing day, ISO week and month it changes. */
  windows: Array<{ kind: FundingWindowKind; key: string; before: number; after: number }>;
}

/** A field reading with its evidence (#71, backend/evidence.ts `FieldEvidence`), as the admin shows it. */
export interface FundingFieldEvidence {
  field: "amount" | "round" | "investor";
  status: "read" | "undisclosed" | "unread" | "conflict" | "insufficient";
  value: { text: string } | { name: string | null; role: string } | null;
  version: { articleId: string; revision: number; layer: "zh" | "original"; textHash: string };
  method: "rule" | "model";
  quote: { source: "title" | "summary"; text: string; start: number; end: number } | null;
  reason: string | null;
}

export interface FundingCorrectionsPage {
  csrf: string;
  q: string;
  rows: Array<{
    primaryArticleId: string;
    disclosedOn: string;
    company: string;
    roundLabel: string;
    amount: string | null;
    amountTier: string | null;
    investors: string[];
    status: FundingWindowRow["dateStatus"];
    /** Every member and cited report is as it was at the rebuild (the read guard): false until the next rebuild. */
    current: boolean;
    conflicts: FundingDateConflict[];
    /** Same-deal hints whose two whole rows are both current, as `npm run identity-candidates` lists them. */
    candidates: Array<{ basis: string; other: { articleId: string; company: string; on: string } }>;
    /** Hints recorded at the last rebuild whose own or other row has changed since: not shown until the next rebuild. */
    staleCandidates: number;
    corrections: Array<{ id: number; kind: FundingCorrectionKind; state: "applied" | "stale" }>;
    members: Array<{
      articleId: string; revision: number; title: string; summary: string | null; publisher: string; publishedAt: string;
      /** The rules' reading of each field of the report as it is now (#71), with its words or why it is empty. */
      evidence: FundingFieldEvidence[];
    }>;
  }>;
  corrections: Array<{
    id: number; kind: FundingCorrectionKind; articleId: string; title: string | null; revision: number;
    targetArticleId: string | null; value: Record<string, unknown>; before: Record<string, unknown>;
    /** The evidence as given; a quote of the report is left out once the report is no longer that version. */
    reason: string; evidence: { url?: string; quote?: string }; actor: string; createdAt: string;
    /** The report version (#71) the correction was given on, and whether the report is still that version. */
    version: { articleId: string; revision: number; layer: "zh"; textHash: string }; versionCurrent: boolean;
    revokedAt: string | null; revokedBy: string | null; revokeReason: string | null;
    /** `applied`/`stale` as the last rebuild recorded it; `waiting` until a rebuild reads it; `inactive`: its report is out of the table. */
    state: "applied" | "stale" | "waiting" | "inactive" | "revoked";
  }>;
  dateReviews: Array<{
    articleId: string; title: string | null; revision: number; verdict: string; reason: string;
    evidenceUrl: string | null; evidenceOn: string | null; actor: string; updatedAt: string;
  }>;
}
