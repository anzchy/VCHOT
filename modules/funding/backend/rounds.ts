// The funding table (ADR-0003): a derived table of the public funding articles, rebuilt whole and read
// through a version guard. For now one article is one row (issue #19); merging rounds comes later (#21).
import { beijingDate } from "@aihot/contracts/time";
import { sql, type Tx } from "@aihot/backend/db";
import { publicSourceName } from "@aihot/backend/publication/rules";
import { listedCondition } from "@aihot/backend/publication/scope";
import type { FundingDaily } from "../contract.ts";

/** The category the table is built from (industry/taxonomy.ts). */
export const FUNDING = "funding";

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

/** Whether a source contributes to the current rebuild input. */
export async function hasFundingInput(tx: Tx, sourceId: string): Promise<boolean> {
  const rows = await tx`SELECT 1 FROM publications p JOIN sources s ON s.id = p.source_id
    WHERE p.source_id = ${sourceId} AND ${fundingArticleCondition(new Date())} LIMIT 1`;
  return rows.length > 0;
}

interface RoundInput {
  article_id: string;
  revision: number;
  title: string;
  summary: string | null;
  published_at: Date;
}

/**
 * Replaces the whole table in one transaction (DELETE then insert, never TRUNCATE, which would block readers):
 * readers see the previous table until it commits, and all of it if it fails. Its input is one statement.
 */
export async function rebuildFundingRounds(now?: Date, { pendingOnly = false } = {}): Promise<{ rows: number }> {
  return sql.begin(async (tx) => {
    // One rebuild at a time, taken before reading the input: one started meanwhile waits and then reads what
    // the first committed, so neither inserts beside the other's rows nor replaces them with an older input.
    await tx`SELECT pg_advisory_xact_lock(hashtext('funding.rebuild'))`;
    const snapshot = await tx<Array<({ article_id: null } | RoundInput) & { requested: number; applied: number }>>`
      WITH state AS (
        SELECT coalesce(requested, 0) AS requested, coalesce(applied, 0) AS applied
        FROM (VALUES (true)) singleton(id) LEFT JOIN funding_rebuild_state USING (id)
      )
      SELECT state.*, articles.*
      FROM state LEFT JOIN LATERAL (
        SELECT p.article_id, p.revision, p.title, p.summary, p.published_at
        FROM publications p JOIN sources s ON s.id = p.source_id
        WHERE ${fundingArticleCondition(now ?? new Date())} AND (${!pendingOnly} OR state.requested > state.applied)
      ) articles ON true
      ORDER BY articles.published_at, articles.article_id`;
    const { requested, applied } = snapshot[0]!;
    if (pendingOnly && requested === applied) return { rows: 0 };
    const input = snapshot.filter((article): article is RoundInput & { requested: number; applied: number } => article.article_id !== null);
    await tx`DELETE FROM funding_rounds`;
    for (const a of input) {
      const [round] = await tx<{ id: number }[]>`
        INSERT INTO funding_rounds (disclosed_on, disclosed_at, title, summary)
        VALUES (${beijingDate(a.published_at)}, ${a.published_at}, ${a.title}, ${a.summary}) RETURNING id`;
      await tx`INSERT INTO funding_round_articles (round_id, article_id, revision) VALUES (${round!.id}, ${a.article_id}, ${a.revision})`;
    }
    await tx`INSERT INTO funding_rebuild_state (applied) VALUES (${requested})
      ON CONFLICT (id) DO UPDATE SET applied = excluded.applied`;
    return { rows: input.length };
  });
}

/**
 * The newest day's rows, newest first, in one statement (one snapshot). A row whose article is no longer the
 * revision it was built from, or no longer qualifies, is hidden until the next rebuild; the source's name is
 * read as it is now, since renaming a source does not change an article's revision.
 */
export async function loadFundingDaily(now = new Date()): Promise<FundingDaily> {
  const rows = await sql<Array<{ day: string; disclosed_at: Date; title: string; summary: string | null; id: string; source_name: string }>>`
    WITH shown AS (
      SELECT r.* FROM funding_rounds r
      WHERE NOT EXISTS (
        SELECT 1 FROM funding_round_articles m
        WHERE m.round_id = r.id AND NOT EXISTS (
          SELECT 1 FROM publications p JOIN sources s ON s.id = p.source_id
          WHERE p.article_id = m.article_id AND p.revision = m.revision AND ${fundingArticleCondition(now)})))
    SELECT shown.disclosed_on::text AS day, shown.disclosed_at, shown.title, shown.summary, m.article_id AS id, s.name AS source_name
    FROM shown
      JOIN funding_round_articles m ON m.round_id = shown.id
      JOIN publications p ON p.article_id = m.article_id
      JOIN sources s ON s.id = p.source_id
    WHERE shown.disclosed_on = (SELECT max(disclosed_on) FROM shown)
    ORDER BY shown.disclosed_at DESC, m.article_id`;
  return {
    day: rows[0]?.day ?? null,
    count: rows.length,
    rows: rows.map((r) => ({ id: r.id, title: r.title, summary: r.summary, publishedAt: r.disclosed_at.toISOString(), source: { name: publicSourceName(r.source_name) } })),
  };
}
