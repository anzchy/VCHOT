// What the funding module's preview API answers and its page reads (plain data, shared over HTTP).

export interface FundingDailyRow {
  /** The article's id: its page is /items/<id>. */
  id: string;
  title: string;
  summary: string | null;
  publishedAt: string;
  source: { name: string };
}

export interface FundingDaily {
  /** The newest Beijing day with a row shown, or null while there is none. */
  day: string | null;
  count: number;
  rows: FundingDailyRow[];
}
