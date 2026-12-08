// The funding table (ADR-0003): a derived table of the public funding articles, rebuilt whole and read
// through a version guard. For now one article is one row (issue #19); merging rounds comes later (#21).
import { beijingDate } from "@aihot/contracts/time";
import { sql } from "@aihot/backend/db";
import { publicSourceName } from "@aihot/backend/publication/rules";
import { listedCondition } from "@aihot/backend/publication/scope";
import type { FundingWindow } from "../contract.ts";
import { fundingKey, fundingRange, type FundingWindowKind } from "../windows.ts";

/** The category the table is built from (industry/taxonomy.ts). */
const FUNDING = "funding";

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
export async function rebuildFundingRounds(now = new Date()): Promise<{ rows: number }> {
  return sql.begin(async (tx) => {
    // One rebuild at a time, taken before reading the input: one started meanwhile waits and then reads what
    // the first committed, so neither inserts beside the other's rows nor replaces them with an older input.
    await tx`SELECT pg_advisory_xact_lock(hashtext('funding.rebuild'))`;
    const input = await tx<Array<{ article_id: string; revision: number; title: string; summary: string | null; published_at: Date }>>`
      SELECT p.article_id, p.revision, p.title, p.summary, p.published_at
      FROM publications p JOIN sources s ON s.id = p.source_id
      WHERE ${fundingArticleCondition(now)}
      ORDER BY p.published_at, p.article_id`;
    await tx`DELETE FROM funding_rounds`;
    for (const a of input) {
      const [round] = await tx<{ id: number }[]>`
        INSERT INTO funding_rounds (disclosed_on, disclosed_at, title, summary)
        VALUES (${beijingDate(a.published_at)}, ${a.published_at}, ${a.title}, ${a.summary}) RETURNING id`;
      await tx`INSERT INTO funding_round_articles (round_id, article_id, revision) VALUES (${round!.id}, ${a.article_id}, ${a.revision})`;
    }
    return { rows: input.length };
  });
}

/**
 * A row with any stale member stays hidden until rebuild. Source names are read live. Navigation and
 * the selected window read the same snapshot, including when a rebuild replaces the table between reads.
 */
export async function loadFundingWindow(kind: FundingWindowKind, key?: string, now = new Date()): Promise<FundingWindow | null> {
  const requestedDay = beijingDate(now);
  const requested = key === undefined ? null : fundingRange(kind, key);
  if (key !== undefined && (!requested || requested.start > requestedDay)) return null;

  const shown = sql`
    SELECT r.* FROM funding_rounds r
    WHERE r.disclosed_on <= ${requestedDay}::date
      AND EXISTS (SELECT 1 FROM funding_round_articles m WHERE m.round_id = r.id)
      AND NOT EXISTS (
        SELECT 1 FROM funding_round_articles m
        WHERE m.round_id = r.id AND NOT EXISTS (
          SELECT 1 FROM publications p JOIN sources s ON s.id = p.source_id
          WHERE p.article_id = m.article_id AND p.revision = m.revision AND ${fundingArticleCondition(now)}))`;

  return sql.begin("isolation level repeatable read read only", async (tx) => {
    // Include guarded rumor disclosure days here when their storage is introduced (#25).
    const days = await tx<{ day: string }[]>`
      SELECT DISTINCT disclosed_on::text AS day FROM (${shown}) visible ORDER BY day DESC`;
    const availableKeys = [...new Set(days.map(({ day }) => fundingKey(kind, day)))];
    const current = fundingKey(kind, requestedDay);
    const earliest = availableKeys.at(-1) ?? current;
    if (key !== undefined && key < earliest) return null;

    const resolved = key ?? availableKeys[0] ?? current;
    const { start, end } = requested ?? fundingRange(kind, resolved)!;
    const day = days.find((d) => d.day >= start && d.day <= end)?.day ?? null;
    const selected = day === null ? [] : await tx<Array<{ disclosed_at: Date; title: string; summary: string | null; id: string; source_name: string }>>`
      SELECT r.disclosed_at, r.title, r.summary, lead.id, lead.source_name
      FROM (${shown}) r
      CROSS JOIN LATERAL (
        SELECT m.article_id AS id, s.name AS source_name
        FROM funding_round_articles m
        JOIN publications p ON p.article_id = m.article_id
        JOIN sources s ON s.id = p.source_id
        WHERE m.round_id = r.id
        ORDER BY p.published_at, m.article_id
        LIMIT 1
      ) lead
      WHERE r.disclosed_on BETWEEN ${start}::date AND ${end}::date
      ORDER BY r.disclosed_on DESC, r.disclosed_at DESC, lead.id`;
    const rows = selected.map((r) => ({
      id: r.id, title: r.title, summary: r.summary, publishedAt: r.disclosed_at.toISOString(),
      source: { name: publicSourceName(r.source_name) },
    }));
    return { requestedDay, day, window: { kind, key: resolved, start, end }, availableKeys, count: rows.length, rows };
  });
}
