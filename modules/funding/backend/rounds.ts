// The funding table (ADR-0003): a derived table of the public funding articles, rebuilt whole and read
// through a version guard. For now one article is one row (issue #19); merging rounds comes later (#21).
import { beijingDate } from "@aihot/contracts/time";
import { sql, type Tx } from "@aihot/backend/db";
import { publicSourceName } from "@aihot/backend/publication/rules";
import { listedCondition } from "@aihot/backend/publication/scope";
import type { FundingWindow } from "../contract.ts";
import { fundingKey, fundingRange, type FundingWindowKind } from "../windows.ts";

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
    if (pendingOnly && requested <= applied) {
      // A publisher can have deduplicated against this job before we fetched it. Wait for its
      // generation write to commit even when the input snapshot has no pending work.
      await tx`SELECT id FROM funding_rebuild_state FOR SHARE`;
      return { rows: 0 };
    }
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

interface WindowRead {
  first_day: string | null;
  opened: string;
  previous_day: string | null;
  options: string[];
  selected: Array<{ day: string; disclosed_at: string; title: string; summary: string | null; id: string; source_name: string }>;
}

/** A row with any stale member stays hidden until rebuild. Every part of the answer uses one guarded snapshot. */
export async function loadFundingWindow(kind: FundingWindowKind, key?: string, now = new Date()): Promise<FundingWindow | null> {
  const requestedDay = beijingDate(now);
  const requested = key === undefined ? null : fundingRange(kind, key);
  if (key !== undefined && (!requested || requested.start > requestedDay)) return null;

  // These are already Beijing calendar dates. Bucket without converting them through the session's time zone.
  const unit = { daily: "day", weekly: "week", monthly: "month" }[kind];
  const [result] = await sql<WindowRead[]>`
    WITH visible AS MATERIALIZED (
      SELECT r.id, r.disclosed_on, date_trunc(${unit}, r.disclosed_on::timestamp)::date AS bucket
      FROM funding_rounds r
      WHERE r.disclosed_on <= ${requestedDay}::date
        AND EXISTS (SELECT 1 FROM funding_round_articles m WHERE m.round_id = r.id)
        AND NOT EXISTS (
          SELECT 1 FROM funding_round_articles m
          WHERE m.round_id = r.id AND NOT EXISTS (
            SELECT 1 FROM publications p JOIN sources s ON s.id = p.source_id
            WHERE p.article_id = m.article_id AND p.revision = m.revision AND ${fundingArticleCondition(now)}))
    ), target AS (
      SELECT min(disclosed_on) AS first_day,
             coalesce(${requested?.start ?? null}::date, max(bucket),
                      date_trunc(${unit}, ${requestedDay}::date::timestamp)::date) AS opened
      FROM visible
    ), populated AS (
      -- Include guarded rumor disclosure dates in the window navigation when #25 introduces them.
      SELECT bucket, max(disclosed_on) AS last_day FROM visible GROUP BY bucket
    ), options AS (
      (SELECT bucket FROM populated, target WHERE bucket < opened ORDER BY bucket DESC LIMIT 15)
      UNION ALL
      (SELECT bucket FROM populated, target WHERE bucket > opened ORDER BY bucket LIMIT 15)
      UNION ALL
      SELECT bucket FROM populated, target WHERE bucket = opened
    ), selected AS (
      SELECT v.disclosed_on::text AS day, r.disclosed_at, r.title, r.summary, lead.id, lead.source_name
      FROM visible v
      JOIN target t ON v.bucket = t.opened
      JOIN funding_rounds r ON r.id = v.id
      CROSS JOIN LATERAL (
        SELECT m.article_id AS id, s.name AS source_name
        FROM funding_round_articles m
        JOIN publications p ON p.article_id = m.article_id
        JOIN sources s ON s.id = p.source_id
        WHERE m.round_id = r.id
        ORDER BY p.published_at, m.article_id
        LIMIT 1
      ) lead
    )
    SELECT first_day::text, opened::text,
           (SELECT last_day::text FROM populated WHERE bucket < opened ORDER BY bucket DESC LIMIT 1) AS previous_day,
           ARRAY(SELECT bucket::text FROM options ORDER BY bucket DESC) AS options,
           coalesce((SELECT jsonb_agg(selected ORDER BY day DESC, disclosed_at DESC, id) FROM selected), '[]'::jsonb) AS selected
    FROM target`;

  const { first_day: firstDay, opened, previous_day: previousDisclosureDay, options, selected } = result!;
  const earliest = fundingKey(kind, firstDay ?? requestedDay);
  if (key !== undefined && key < earliest) return null;

  const resolved = key ?? fundingKey(kind, opened);
  const { start, end } = requested ?? fundingRange(kind, resolved)!;
  const rows = selected.map((r) => ({
    id: r.id, title: r.title, summary: r.summary, publishedAt: new Date(r.disclosed_at).toISOString(),
    source: { name: publicSourceName(r.source_name) },
  }));
  return {
    requestedDay, day: selected[0]?.day ?? null, previousDisclosureDay, window: { kind, key: resolved, start, end },
    availableKeys: options.map((date) => fundingKey(kind, date)), count: rows.length, rows,
  };
}
