// Funding window keys are based on Beijing calendar days supplied by contracts/time.
import { isValidDate, isoWeekLabel, isoWeekRange, monthRange } from "@aihot/contracts/time";

export const FUNDING_WINDOWS = ["daily", "weekly", "monthly"] as const;
export type FundingWindowKind = typeof FUNDING_WINDOWS[number];

export function fundingRange(kind: FundingWindowKind, key: string) {
  switch (kind) {
    case "daily": return isValidDate(key) ? { start: key, end: key } : null;
    case "weekly": return isoWeekRange(key);
    case "monthly": return monthRange(key);
  }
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
