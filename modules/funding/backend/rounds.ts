// The funding table (ADR-0003): a derived table of the public funding articles, rebuilt whole and read
// through a version guard.
import { sql } from "@aihot/backend/db";
import { publicSourceName } from "@aihot/backend/publication/rules";
import { compositeCondition, listedCondition } from "@aihot/backend/publication/scope";
import type { FundingBucket, FundingDaily } from "../contract.ts";
import { mergeFundingReports, type FundingReport } from "./merge.ts";

/** The category the table is built from (industry/taxonomy.ts). */
const FUNDING = "funding";

// Use the source's original precision, including when an exact time happens to be midnight.
const dateOnly = sql`coalesce(a.published_at = p.published_at AND length(a.publication_time) = 10, false)`;

/**
 * An article the table takes, over `publications p JOIN sources s`: listed now (scope.ts), of the funding
 * category, from an editorial source, with a source date. The rebuild reads its input with it and the read
 * guard checks each row's articles against it, so a row shows only while every article it was built from
 * still qualifies. A row is dated by its source (ADR-0003); a historical import listed without one
 * (publishArticle's releasedAt) has no disclosure day, and its discovery time would put it on the wrong one.
 */
function fundingArticleCondition(now: Date) {
  return sql`${listedCondition(now)} AND p.category = ${FUNDING} AND s.participation_mode = 'editorial' AND p.published_at IS NOT NULL`;
}

/**
 * Replaces the whole table in one transaction (DELETE then insert, never TRUNCATE, which would block readers):
 * readers see the previous table until it commits, and all of it if it fails. Its input is one statement.
 */
export async function rebuildFundingRounds(now = new Date()) {
  return sql.begin(async (tx) => {
    // One rebuild at a time, taken before reading the input: one started meanwhile waits and then reads what
    // the first committed, so neither inserts beside the other's rows nor replaces them with an older input.
    await tx`SELECT pg_advisory_xact_lock(hashtext('funding.rebuild'))`;
    const input = await tx<FundingReport[]>`
      SELECT p.article_id, p.revision, p.title, p.summary, p.published_at, p.discovered_at, p.tags, ${dateOnly} AS date_only,
        ${compositeCondition()} AS composite
      FROM publications p JOIN sources s ON s.id = p.source_id JOIN articles a ON a.id = p.article_id
      WHERE ${fundingArticleCondition(now)}
      ORDER BY p.published_at, p.article_id`;
    const { rounds, skipped } = mergeFundingReports(input);
    await tx`DELETE FROM funding_rounds`;
    for (const { companyKey, company, mergeKey, roundLabel, filterBucket, day, main, members } of rounds) {
      const [round] = await tx<{ id: number }[]>`
        INSERT INTO funding_rounds (disclosed_on, disclosed_at, title, summary, primary_article_id, company_name, company_key, round_key, round_label, filter_bucket)
        VALUES (${day}, ${main.published_at}, ${main.title}, ${main.summary}, ${main.article_id}, ${company}, ${companyKey},
          ${mergeKey}, ${roundLabel}, ${filterBucket}) RETURNING id`;
      for (const member of members) {
        await tx`INSERT INTO funding_round_articles (round_id, article_id, revision, date_only, composite)
          VALUES (${round!.id}, ${member.article_id}, ${member.revision}, ${member.date_only}, ${member.composite})`;
      }
    }
    return { rows: rounds.length, skipped };
  });
}

/**
 * Read one snapshot. Hide a row if any member no longer qualifies or changed revision, scope or precision.
 * Publisher names are read live, since renaming a source does not change the publication revision.
 */
export async function loadFundingDaily(now = new Date()): Promise<FundingDaily> {
  const rows = await sql<Array<{ day: string; disclosed_at: Date; title: string; summary: string | null; id: string; source_name: string; company_name: string; member_sources: string[]; date_only: boolean; round_key: string; round_label: string; filter_bucket: FundingBucket }>>`
    WITH shown AS (
      SELECT r.* FROM funding_rounds r
      WHERE r.primary_article_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM funding_round_articles m
        WHERE m.round_id = r.id AND NOT EXISTS (
          SELECT 1 FROM publications p JOIN sources s ON s.id = p.source_id JOIN articles a ON a.id = p.article_id
          WHERE p.article_id = m.article_id AND p.revision = m.revision
            AND m.date_only = ${dateOnly} AND m.composite = ${compositeCondition()} AND ${fundingArticleCondition(now)})))
    SELECT shown.disclosed_on::text AS day, shown.disclosed_at, shown.title, shown.summary, shown.company_name, shown.round_key, shown.round_label, shown.filter_bucket,
      p.article_id AS id, s.name AS source_name, main.date_only, ARRAY(
        SELECT ss.name FROM funding_round_articles m
        JOIN publications pp ON pp.article_id = m.article_id
        JOIN sources ss ON ss.id = pp.source_id
        WHERE m.round_id = shown.id ORDER BY ss.name, ss.id
      ) AS member_sources
    FROM shown
      JOIN funding_round_articles main ON main.round_id = shown.id AND main.article_id = shown.primary_article_id
      JOIN publications p ON p.article_id = main.article_id
      JOIN sources s ON s.id = p.source_id
    WHERE shown.disclosed_on = (SELECT max(disclosed_on) FROM shown)
    ORDER BY main.date_only, shown.disclosed_at DESC, p.discovered_at DESC, p.article_id`;
  return {
    day: rows[0]?.day ?? null,
    count: rows.length,
    rows: rows.map((r) => {
      const source = publicSourceName(r.source_name);
      return {
        id: r.id, title: r.title, summary: r.summary, publishedAt: r.disclosed_at.toISOString(),
        company: r.company_name, roundKey: r.round_key, roundLabel: r.round_label, filterBucket: r.filter_bucket,
        dateOnly: r.date_only, source: { name: source },
        publishers: [...new Set([source, ...r.member_sources.map(publicSourceName)])],
      };
    }),
  };
}
