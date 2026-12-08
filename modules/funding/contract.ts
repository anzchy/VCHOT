// What the funding module's preview API answers and its page reads (plain data, shared over HTTP).

import type { FundingWindowKind } from "./windows.ts";

export interface FundingWindowRow {
  /** The article's id: its page is /items/<id>. */
  id: string;
  title: string;
  summary: string | null;
  publishedAt: string;
  source: { name: string };
}

export interface FundingWindow {
  requestedDay: string;
  /** Newest disclosure day in this window, or null when it is empty. */
  day: string | null;
  window: { kind: FundingWindowKind; key: string; start: string; end: string };
  /** All windows with visible disclosures, newest first. */
  availableKeys: string[];
  count: number;
  rows: FundingWindowRow[];
}
