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
  /** Latest visible disclosure before this window, or null if there is none. */
  previousDisclosureDay: string | null;
  window: { kind: FundingWindowKind; key: string; start: string; end: string };
  /** Up to 15 populated windows on each side, plus the selected window if populated, newest first. */
  availableKeys: string[];
  count: number;
  rows: FundingWindowRow[];
}
