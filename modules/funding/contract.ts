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
  count: number;
  rows: FundingWindowRow[];
  rumours: FundingWindowRumour[];
}

export interface FilteredFundingWindow extends FundingWindow {
  /** Matching rows; count, navigation and any window summary describe the full window. */
  filteredCount: number;
}
