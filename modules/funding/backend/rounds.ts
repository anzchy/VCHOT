// The funding table (ADR-0003): a derived table of the public funding articles, rebuilt whole and read
// through a version guard.
import { beijingDate } from "@aihot/contracts/time";
import { sql, type Tx } from "@aihot/backend/db";
import { publicSourceName } from "@aihot/backend/publication/rules";
import { compositeCondition, listedCondition } from "@aihot/backend/publication/scope";
import type { FundingBucket, FundingWindow, FundingWindowRow } from "../contract.ts";
import { fundingReportSubject, mergeFundingReports, type FundingReport } from "./merge.ts";
import { mergeFundingRumours } from "./rumours.ts";
import { fundingKey, fundingRange, type FundingWindowKind } from "../windows.ts";

/** The category the table is built from (industry/taxonomy.ts). */
export const FUNDING = "funding";

// Use source precision even when a known time is exactly midnight.
const dateOnly = sql`coalesce(a.published_at = p.published_at AND length(a.publication_time) = 10, false)`;

/**
 * An article the table takes, over `publications p JOIN sources s`: listed now (scope.ts), of the funding
 * category, from an editorial source, with a source date. The rebuild reads its input with it and the read
 * guard checks each row's articles against it, so a row shows only while every article it was built from
 * still qualifies. A row is dated by its source (ADR-0003); a historical import listed without one
 * (publishArticle's releasedAt) has no disclosure day, and its discovery time would put it on the wrong one.
 */
function fundingSourceCondition(now: Date, ignoreParticipation = false) {
  const editorial = ignoreParticipation ? sql`` : sql`AND s.participation_mode = 'editorial'`;
  return sql`${listedCondition(now)} ${editorial} AND p.published_at IS NOT NULL`;
}

function fundingArticleCondition(now: Date, ignoreParticipation = false) {
  return sql`${fundingSourceCondition(now, ignoreParticipation)} AND p.category = ${FUNDING}`;
}

/** Whether a source contributes to the current rebuild input. */
export async function hasFundingInput(tx: Tx, sourceId: string, { ignoreParticipation = false } = {}): Promise<boolean> {
  const rows = await tx`SELECT 1 FROM publications p JOIN sources s ON s.id = p.source_id
    WHERE p.source_id = ${sourceId} AND ${fundingArticleCondition(new Date(), ignoreParticipation)} LIMIT 1`;
  return rows.length > 0;
}

/**
 * Replaces the whole table in one transaction (DELETE then insert, never TRUNCATE, which would block readers):
 * readers see the previous table until it commits, and all of it if it fails. Its input is one statement.
 */
export async function rebuildFundingRounds(now?: Date, { pendingOnly = false } = {}) {
  return sql.begin(async (tx) => {
    // One rebuild at a time, taken before reading the input: one started meanwhile waits and then reads what
    // the first committed, so neither inserts beside the other's rows nor replaces them with an older input.
    await tx`SELECT pg_advisory_xact_lock(hashtext('funding.rebuild'))`;
    const snapshot = await tx<Array<({ article_id: null } | (FundingReport & { category: string })) & { requested: number; applied: number }>>`
      WITH state AS (
        SELECT coalesce(requested, 0) AS requested, coalesce(applied, 0) AS applied
        FROM (VALUES (true)) singleton(id) LEFT JOIN funding_rebuild_state USING (id)
      )
      SELECT state.*, articles.*
      FROM state LEFT JOIN LATERAL (
        SELECT p.article_id, p.revision, p.title, p.summary, p.published_at, p.discovered_at, p.tags, p.category,
               ${dateOnly} AS date_only, ${compositeCondition()} AS composite
        FROM publications p JOIN sources s ON s.id = p.source_id JOIN articles a ON a.id = p.article_id
        WHERE ${fundingSourceCondition(now ?? new Date())} AND p.category IS NOT NULL AND (${!pendingOnly} OR state.requested > state.applied)
      ) articles ON true
      ORDER BY articles.published_at, articles.article_id`;
    const { requested, applied } = snapshot[0]!;
    if (pendingOnly && requested <= applied) {
      // A publisher can have deduplicated against this job before we fetched it. Wait for its
      // generation write to commit even when the input snapshot has no pending work.
      await tx`SELECT id FROM funding_rebuild_state FOR SHARE`;
      return { rows: 0, skipped: {} };
    }
    const input: FundingReport[] = [];
    let suspectedMissed = 0;
    for (const article of snapshot) {
      if (article.article_id === null) continue;
      if (article.category === FUNDING) input.push(article);
      else {
        const { company, reason } = fundingReportSubject(article);
        if (company && !reason) suspectedMissed++;
      }
    }
    const { rounds, skipped } = mergeFundingReports(input);
    await tx`DELETE FROM funding_rounds`;
    for (const { companyKey, company, mergeKey, roundLabel, filterBucket, day, main, members, fields } of rounds) {
      const [round] = await tx<{ id: number }[]>`
        INSERT INTO funding_rounds (disclosed_on, disclosed_at, title, summary, primary_article_id, company_name, company_key, round_key, round_label, filter_bucket, amount, amount_tier, amount_disclosures, investors, supplemented_on, sectors)
        VALUES (${day}, ${main.published_at}, ${main.title}, ${main.summary}, ${main.article_id}, ${company}, ${companyKey},
          ${mergeKey}, ${roundLabel}, ${filterBucket}, ${fields.amount?.text ?? null}, ${fields.amount?.tier ?? null},
          ${tx.json(fields.amountConflict ? fields.amountReports : [])}, ${fields.investors}, ${fields.supplementedOn}, ${fields.sectors}) RETURNING id`;
      for (const member of members) {
        await tx`INSERT INTO funding_round_articles (round_id, article_id, revision, date_only, composite)
          VALUES (${round!.id}, ${member.article_id}, ${member.revision}, ${member.date_only}, ${member.composite})`;
      }
    }
    await tx`DELETE FROM funding_rumours`;
    for (const { day, main, members, confirmationArticleId } of mergeFundingRumours(input, rounds)) {
      await tx`INSERT INTO funding_rumours (primary_article_id, disclosed_on, confirmation_article_id)
        VALUES (${main.article_id}, ${day}, ${confirmationArticleId})`;
      for (const member of members) {
        await tx`INSERT INTO funding_rumour_articles (rumour_id, article_id, revision, date_only, composite)
          VALUES (${main.article_id}, ${member.article_id}, ${member.revision}, ${member.date_only}, ${member.composite})`;
      }
    }
    // Publish the metrics with the table; a failed or no-op job cannot replace them.
    await tx`INSERT INTO funding_rebuild_state (applied, last_success)
      VALUES (${requested}, jsonb_build_object('at', clock_timestamp()) ||
        ${tx.json({ suspectedMissed, roundups: skipped["汇总标题"] ?? 0, skipped })}::jsonb)
      ON CONFLICT (id) DO UPDATE SET applied = excluded.applied, last_success = excluded.last_success`;
    await tx`DELETE FROM funding_pending_changes WHERE generation <= ${requested}`;
    await tx`DELETE FROM funding_pending_source_changes WHERE funding_generation <= ${requested}`;
    return { rows: rounds.length, skipped };
  });
}

// Both member tables stand in for m here. Missing publications fail the same guard.
export function memberIsCurrent(now: Date) {
  return sql`EXISTS (
    SELECT 1 FROM publications p JOIN sources s ON s.id = p.source_id JOIN articles a ON a.id = p.article_id
    WHERE p.article_id = m.article_id AND p.revision = m.revision
      AND m.date_only = ${dateOnly} AND m.composite = ${compositeCondition()} AND ${fundingArticleCondition(now)})`;
}

interface WindowRead {
  first_day: string | null;
  opened: string;
  previous_day: string | null;
  options: string[];
  rumours: Array<{
    id: string; title: string; day: string; source_name: string; member_sources: string[];
    confirmation_id: string | null; confirmation_day: string | null;
  }>;
  selected: Array<{
    day: string; disclosed_at: string; title: string; summary: string | null; id: string; source_name: string;
    company_name: string; round_key: string; round_label: string; filter_bucket: FundingBucket; date_only: boolean;
    member_sources: string[];
    amount: string | null; amount_tier: FundingWindowRow["amountTier"];
    investors: string[]; supplemented_on: string | null; sectors: string[];
    amount_disclosures: Array<{ articleId: string; amount: string; source_name: string }>;
  }>;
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
      SELECT r.id, r.primary_article_id, r.disclosed_on, date_trunc(${unit}, r.disclosed_on::timestamp)::date AS bucket
      FROM funding_rounds r
      WHERE r.disclosed_on <= ${requestedDay}::date
        AND r.primary_article_id IS NOT NULL
        AND EXISTS (SELECT 1 FROM funding_round_articles m WHERE m.round_id = r.id AND m.article_id = r.primary_article_id)
        AND NOT EXISTS (
          SELECT 1 FROM funding_round_articles m
          WHERE m.round_id = r.id AND NOT ${memberIsCurrent(now)})
    ), visible_rumours AS MATERIALIZED (
      SELECT r.primary_article_id, r.confirmation_article_id, r.disclosed_on, date_trunc(${unit}, r.disclosed_on::timestamp)::date AS bucket
      FROM funding_rumours r
      WHERE r.disclosed_on <= ${requestedDay}::date
        AND EXISTS (SELECT 1 FROM funding_rumour_articles m WHERE m.rumour_id = r.primary_article_id AND m.article_id = r.primary_article_id)
        AND NOT EXISTS (
          SELECT 1 FROM funding_rumour_articles m
          WHERE m.rumour_id = r.primary_article_id AND NOT ${memberIsCurrent(now)})
    ), disclosure_days AS (
      SELECT disclosed_on, bucket FROM visible
      UNION ALL
      SELECT disclosed_on, bucket FROM visible_rumours
    ), target AS (
      SELECT min(disclosed_on) AS first_day,
             coalesce(${requested?.start ?? null}::date, max(bucket),
                      date_trunc(${unit}, ${requestedDay}::date::timestamp)::date) AS opened
      FROM disclosure_days
    ), populated AS (
      SELECT bucket, max(disclosed_on) AS last_day FROM disclosure_days GROUP BY bucket
    ), options AS (
      (SELECT bucket FROM populated, target WHERE bucket < opened ORDER BY bucket DESC LIMIT 15)
      UNION ALL
      (SELECT bucket FROM populated, target WHERE bucket > opened ORDER BY bucket LIMIT 15)
      UNION ALL
      SELECT bucket FROM populated, target WHERE bucket = opened
    ), selected AS (
      SELECT v.disclosed_on::text AS day, r.disclosed_at, r.title, r.summary, r.company_name, r.round_key, r.round_label, r.filter_bucket,
             r.amount, r.amount_tier, r.investors, r.supplemented_on::text, r.sectors, ARRAY(
               SELECT jsonb_build_object('articleId', pp.article_id, 'source_name', ss.name, 'amount', disclosure->>'amount')
               FROM jsonb_array_elements(r.amount_disclosures) WITH ORDINALITY AS d(disclosure, ord)
               JOIN publications pp ON pp.article_id = disclosure->>'articleId'
               JOIN sources ss ON ss.id = pp.source_id
               ORDER BY d.ord
             ) AS amount_disclosures,
             main.date_only, p.discovered_at, p.article_id AS id, s.name AS source_name, ARRAY(
               SELECT ss.name FROM funding_round_articles m
               JOIN publications pp ON pp.article_id = m.article_id
               JOIN sources ss ON ss.id = pp.source_id
               WHERE m.round_id = r.id ORDER BY ss.name, ss.id
             ) AS member_sources
      FROM visible v
      JOIN target t ON v.bucket = t.opened
      JOIN funding_rounds r ON r.id = v.id
      JOIN funding_round_articles main ON main.round_id = r.id AND main.article_id = r.primary_article_id
      JOIN publications p ON p.article_id = main.article_id
      JOIN sources s ON s.id = p.source_id
    ), selected_rumours AS (
      SELECT v.primary_article_id AS id, v.disclosed_on::text AS day, p.title, p.published_at, p.discovered_at,
             main.date_only, s.name AS source_name,
             confirmation.primary_article_id AS confirmation_id, confirmation.disclosed_on::text AS confirmation_day, ARRAY(
               SELECT ss.name FROM funding_rumour_articles m
               JOIN publications pp ON pp.article_id = m.article_id
               JOIN sources ss ON ss.id = pp.source_id
               WHERE m.rumour_id = v.primary_article_id ORDER BY ss.name, ss.id
             ) AS member_sources
      FROM visible_rumours v
      JOIN target t ON v.bucket = t.opened
      LEFT JOIN visible confirmation ON confirmation.primary_article_id = v.confirmation_article_id
      JOIN funding_rumour_articles main ON main.rumour_id = v.primary_article_id AND main.article_id = v.primary_article_id
      JOIN publications p ON p.article_id = main.article_id
      JOIN sources s ON s.id = p.source_id
    )
    SELECT first_day::text, opened::text,
           (SELECT last_day::text FROM populated WHERE bucket < opened ORDER BY bucket DESC LIMIT 1) AS previous_day,
           ARRAY(SELECT bucket::text FROM options ORDER BY bucket DESC) AS options,
           coalesce((SELECT jsonb_agg(selected ORDER BY day DESC, date_only, disclosed_at DESC, discovered_at DESC, id) FROM selected), '[]'::jsonb) AS selected,
           coalesce((SELECT jsonb_agg(selected_rumours ORDER BY day DESC, date_only, published_at DESC, discovered_at DESC, id)
                     FROM selected_rumours), '[]'::jsonb) AS rumours
    FROM target`;

  const { first_day: firstDay, opened, previous_day: previousDisclosureDay, options, selected, rumours: selectedRumours } = result!;
  const earliest = fundingKey(kind, firstDay ?? requestedDay);
  if (key !== undefined && key < earliest) return null;

  const resolved = key ?? fundingKey(kind, opened);
  const { start, end } = requested ?? fundingRange(kind, resolved)!;
  const rows = selected.map((r) => {
    const source = publicSourceName(r.source_name);
    return {
      id: r.id, title: r.title, summary: r.summary, disclosedOn: r.day, publishedAt: new Date(r.disclosed_at).toISOString(),
      company: r.company_name, roundKey: r.round_key, roundLabel: r.round_label, filterBucket: r.filter_bucket,
      dateOnly: r.date_only, source: { name: source }, amount: r.amount, amountTier: r.amount_tier,
      investors: r.investors, supplementedOn: r.supplemented_on, sectors: r.sectors,
      amountDisclosures: r.amount_disclosures.map(({ source_name, ...disclosure }) => ({
        ...disclosure, publisher: publicSourceName(source_name),
      })),
      publishers: [...new Set([source, ...r.member_sources.map(publicSourceName)])],
    };
  });
  const rumours = selectedRumours.map((r) => ({
    id: r.id, title: r.title, disclosedOn: r.day,
    publishers: [...new Set([r.source_name, ...r.member_sources].map(publicSourceName))],
    confirmation: r.confirmation_id && r.confirmation_day ? { id: r.confirmation_id, disclosedOn: r.confirmation_day } : null,
  }));
  const day = [rows[0]?.disclosedOn, rumours[0]?.disclosedOn]
    .reduce<string | null>((latest, date) => date && (!latest || date > latest) ? date : latest, null);
  return {
    requestedDay, day, previousDisclosureDay, window: { kind, key: resolved, start, end },
    availableKeys: options.map((date) => fundingKey(kind, date)), count: rows.length, rows, rumours,
  };
}
