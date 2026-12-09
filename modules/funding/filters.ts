import { TOPIC_TAGS } from "@aihot/industry/taxonomy";
import type { FundingBucket } from "./contract.ts";

export const FUNDING_BUCKETS = [
  "种子/天使", "Pre-A", "A轮", "B轮", "C轮及以后", "战略融资", "Pre-IPO", "未标注",
] as const satisfies readonly FundingBucket[];

export const FUNDING_SECTORS = TOPIC_TAGS.filter((tag) => !(FUNDING_BUCKETS as readonly string[]).includes(tag));

function selection<T extends string>(raw: string | null | undefined, options: readonly T[]) {
  const requested = new Set(raw ? raw.split(",") : []);
  const values = options.filter((option) => requested.has(option));
  return { values, invalid: values.length !== requested.size };
}

export function readFundingFilters(query: { round?: string | null; sector?: string | null }) {
  const round = selection(query.round, FUNDING_BUCKETS);
  const sector = selection(query.sector, FUNDING_SECTORS);
  return { round: round.values, sector: sector.values, invalid: round.invalid || sector.invalid };
}

export type FundingFilters = Pick<ReturnType<typeof readFundingFilters>, "round" | "sector">;
