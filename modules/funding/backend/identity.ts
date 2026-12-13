// Issuer identity hints for operators (issue #70): possible same deals under two issuers, read with the evidence
// they rest on. A hint never merges, deducts or moves a row; operators settle it with the funding corrections (#72).
import { sql } from "@aihot/backend/db";
import { publicSourceName } from "@aihot/backend/publication/rules";
import { roundIsCurrent } from "./rounds.ts";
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
 * Whether hint `c` (a `identity.candidates` element) of round `r` may be shown: both whole rows are as they were at the
 * rebuild, each member and each cited report (the read guard). The identity command and the corrections page read
 * hints only through this, so neither shows or acts on a hint whose other row has a report withdrawn, revised or no
 * longer counted, or whose own row has.
 */
export function candidateIsCurrent(now: Date, c = sql`c`, round = sql`r`) {
  return sql`(${roundIsCurrent(now, round)} AND EXISTS (SELECT 1 FROM funding_rounds o
    WHERE o.primary_article_id = ${c}->'other'->>'articleId' AND ${roundIsCurrent(now, sql`o`)}))`;
}

/**
 * Every hint whose two rows are both still whole: each member and each report a row cites as evidence is as it was at
 * the rebuild. The other row's amount and publishers may come from any of its members, so a withdrawn or revised
 * member of either row withdraws the hint with its id, name, amount and publishers until the next rebuild.
 */
export async function readFundingIdentityCandidates(now = new Date()): Promise<FundingIdentityCandidate[]> {
  const rows = await sql<Array<Omit<FundingIdentityCandidate, "sharedPublishers"> & { candidate: SameDealCandidate }>>`
    SELECT r.disclosed_on::text AS day, r.primary_article_id AS "articleId", r.company_name AS company, r.round_label AS "roundLabel",
      r.date_status AS "dateStatus", c AS candidate, ${publishersOf(sql`r.primary_article_id`)} AS publishers,
      ${publishersOf(sql`o.primary_article_id`)} AS "otherPublishers"
    FROM funding_rounds r CROSS JOIN LATERAL jsonb_array_elements(coalesce(r.identity->'candidates', '[]'::jsonb)) c
    JOIN funding_rounds o ON o.primary_article_id = c->'other'->>'articleId'
    WHERE ${candidateIsCurrent(now)}
    ORDER BY r.disclosed_on DESC, r.disclosed_at, r.primary_article_id, o.primary_article_id`;
  const names = (sources: string[]) => [...new Set(sources.map(publicSourceName))].sort();
  return rows.map(({ candidate: { basis, dayGap, amount, other }, ...row }) => {
    const [publishers, otherPublishers] = [names(row.publishers), names(row.otherPublishers)];
    return {
      ...row, basis, dayGap, amount, other: { articleId: other.articleId, company: other.company, on: other.on, amount: other.amount },
      publishers, otherPublishers, sharedPublishers: publishers.filter((name) => otherPublishers.includes(name)),
    };
  });
}
