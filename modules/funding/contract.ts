// What the funding module's preview API answers and its page reads (plain data, shared over HTTP).

export type FundingBucket = "种子/天使" | "Pre-A" | "A轮" | "B轮" | "C轮及以后" | "战略融资" | "Pre-IPO" | "未标注";

export interface FundingDailyRow {
  /** The primary report's id: its page is /items/<id>. */
  id: string;
  title: string;
  summary: string | null;
  publishedAt: string;
  dateOnly: boolean;
  source: { name: string };
  company: string;
  roundLabel: string;
  roundKey: string;
  filterBucket: FundingBucket;
  publishers: string[];
}

export interface FundingDaily {
  /** The newest Beijing day with a row shown, or null while there is none. */
  day: string | null;
  count: number;
  rows: FundingDailyRow[];
}
