// Issuer identity hints for operators (issue #70): possible same deals under two issuers, read with the evidence
// they rest on. A hint never merges, deducts or moves a row; operators settle it with the funding corrections (#72).
import { sql } from "@aihot/backend/db";
import { publicSourceName } from "@aihot/backend/publication/rules";
import { memberIsCurrent, roundIsCurrent } from "./rounds.ts";
import type { SameDealCandidate } from "./merge.ts";

export interface FundingIdentityCandidate {
  day: string;
  articleId: string;
  company: string;
  roundLabel: string;
  dateStatus: string;
  basis: SameDealCandidate["basis"];
  dayGap: number;
  amount: SameDealCandidate["amount"];
  other: { articleId: string; company: string; on: string; amount: SameDealCandidate["amount"] };
  publishers: string[];
  otherPublishers: string[];
  /** Publishers that reported both rows: their reports of the two are not independent of each other. */
  sharedPublishers: string[];
}

const publishersOf = (primary: ReturnType<typeof sql>) => sql`ARRAY(
  SELECT DISTINCT s.name FROM funding_rounds x JOIN funding_round_articles a ON a.round_id = x.id
  JOIN publications p ON p.article_id = a.article_id JOIN sources s ON s.id = p.source_id
  WHERE x.primary_article_id = ${primary} ORDER BY s.name)`;

/**
 * Every hint on a row that is still current, whose cited report is still as it was at the rebuild: a withdrawn or
 * revised report's id, name and amount are not served.
 */
export async function readFundingIdentityCandidates(now = new Date()): Promise<FundingIdentityCandidate[]> {
  const rows = await sql<Array<Omit<FundingIdentityCandidate, "sharedPublishers"> & { candidate: SameDealCandidate }>>`
    SELECT r.disclosed_on::text AS day, r.primary_article_id AS "articleId", r.company_name AS company, r.round_label AS "roundLabel",
      r.date_status AS "dateStatus", c AS candidate, ${publishersOf(sql`r.primary_article_id`)} AS publishers,
      ${publishersOf(sql`m.article_id`)} AS "otherPublishers"
    FROM funding_rounds r CROSS JOIN LATERAL jsonb_array_elements(coalesce(r.identity->'candidates', '[]'::jsonb)) c
    CROSS JOIN LATERAL (SELECT c->'other'->>'articleId' AS article_id, (c->'other'->>'revision')::int AS revision,
      (c->'other'->>'dateOnly')::boolean AS date_only, (c->'other'->>'composite')::boolean AS composite) m
    WHERE ${roundIsCurrent(now)} AND ${memberIsCurrent(now)}
    ORDER BY r.disclosed_on DESC, r.disclosed_at, r.primary_article_id, m.article_id`;
  const names = (sources: string[]) => [...new Set(sources.map(publicSourceName))].sort();
  return rows.map(({ candidate: { basis, dayGap, amount, other }, ...row }) => {
    const [publishers, otherPublishers] = [names(row.publishers), names(row.otherPublishers)];
    return {
      ...row, basis, dayGap, amount, other: { articleId: other.articleId, company: other.company, on: other.on, amount: other.amount },
      publishers, otherPublishers, sharedPublishers: publishers.filter((name) => otherPublishers.includes(name)),
    };
  });
}
