// Funding window keys are based on Beijing calendar days supplied by contracts/time.
import { isValidDate, isoWeekLabel, isoWeekRange, monthRange } from "@aihot/contracts/time";

export const FUNDING_WINDOWS = ["daily", "weekly", "monthly"] as const;
export type FundingWindowKind = typeof FUNDING_WINDOWS[number];

export function fundingRange(kind: FundingWindowKind, key: string) {
  const range = kind === "daily" ? (isValidDate(key) ? { start: key, end: key } : null) : kind === "weekly" ? isoWeekRange(key) : monthRange(key);
  // PostgreSQL has no year 0, so a key in it names no window rather than failing the query (issue #87).
  return range && range.start >= "0001-01-01" ? range : null;
}

export function fundingKey(kind: FundingWindowKind, day: string): string {
  switch (kind) {
    case "daily": return day;
    case "weekly": return isoWeekLabel(day);
    case "monthly": return day.slice(0, 7);
  }
}

/** The CSV download's file name: ASCII only, shared by the API's Content-Disposition and the page's preview. */
export function fundingExportName(kind: FundingWindowKind, key: string, { filtered, pending }: { filtered: boolean; pending: boolean }): string {
  return `funding-${kind}-${key}${filtered ? "-filtered" : ""}${pending ? "-with-pending" : ""}.csv`;
}
