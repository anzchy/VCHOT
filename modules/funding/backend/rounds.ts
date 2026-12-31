// The funding table (ADR-0003): a derived table of the public funding articles, rebuilt whole and read
// through a version guard.
import { beijingDate } from "@aihot/contracts/time";
import { sql, type Tx } from "@aihot/backend/db";
import { recordRun } from "@aihot/backend/jobs/queue";
import { logError } from "@aihot/backend/lib/log-error";
import { serverModules, type FundingRound } from "@aihot/backend/modules";
import { itemUrl } from "@aihot/backend/publication/links";
import { publicSourceName } from "@aihot/backend/publication/rules";
import { compositeCondition, listedCondition } from "@aihot/backend/publication/scope";
import type { FundingBucket, FundingDates, FundingWindow, FundingWindowRow } from "../contract.ts";
import { effectiveReport, roundDates, type FundingDateReview, type ReviewedReport } from "./dates.ts";
import { correctFundingRounds, type FundingCorrection } from "./corrections.ts";
import { reportTextHash } from "./evidence.ts";
import { companyAnchor, fundingReportSubject, type FundingReport } from "./merge.ts";
import { mergeFundingRumours } from "./rumours.ts";
import { FUNDING_WINDOWS, fundingKey, fundingRange, type FundingWindowKind } from "../windows.ts";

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

/** A report the rebuild reads, with its category and the operator's verdict on its date, if any. */
export type FundingInputArticle = FundingReport & { category: string } & { [K in keyof FundingDateReview]: FundingDateReview[K] | null };

/**
 * The rebuild's input in one statement: every listed article of an editorial source with a source date and a category
 * (funding builds the table, the others count suspected misses), with the operators' date verdicts. `articleIds`
 * narrows it to those articles.
 */
export async function readFundingInput(tx: Tx, at: Date, { pendingOnly = false, articleIds }: { pendingOnly?: boolean; articleIds?: readonly string[] } = {}) {
  const only = articleIds ? sql`AND p.article_id = ANY(${articleIds as string[]})` : sql``;
  const snapshot = await tx<Array<({ article_id: null } | FundingInputArticle) & { requested: number; applied: number; undated: number }>>`
    WITH state AS (
      SELECT coalesce(requested, 0) AS requested, coalesce(applied, 0) AS applied
      FROM (VALUES (true)) singleton(id) LEFT JOIN funding_rebuild_state USING (id)
    )
    SELECT state.*, articles.*, (
      -- Listed funding without a source date: never dated by when it was collected (ADR-0003).
      SELECT count(*)::int FROM publications p JOIN sources s ON s.id = p.source_id
      WHERE ${listedCondition(at)} AND s.participation_mode = 'editorial' AND p.category = ${FUNDING} AND p.published_at IS NULL
    ) AS undated
    FROM state LEFT JOIN LATERAL (
      SELECT p.article_id, p.revision, p.title, p.summary, p.published_at, p.discovered_at, p.tags, p.category,
             ${dateOnly} AS date_only, ${compositeCondition()} AS composite, fr.verdict, fr.evidence_url, fr.evidence_on,
             fr.revision IS DISTINCT FROM p.revision AS stale
      FROM publications p JOIN sources s ON s.id = p.source_id JOIN articles a ON a.id = p.article_id
      LEFT JOIN funding_date_reviews fr ON fr.article_id = p.article_id
      WHERE ${fundingSourceCondition(at)} AND p.category IS NOT NULL ${only} AND (${!pendingOnly} OR state.requested > state.applied)
    ) articles ON true
    ORDER BY articles.published_at, articles.article_id`;
  const { requested, applied, undated } = snapshot[0]!;
  const articles = snapshot.flatMap(({ requested: _r, applied: _a, undated: _u, ...article }) => article.article_id === null ? [] : [article as FundingInputArticle]);
  return { requested, applied, undated, articles };
}

/** The unrevoked operator corrections (issue #72), oldest first. */
export async function readFundingCorrections(tx: Tx): Promise<FundingCorrection[]> {
  return tx<FundingCorrection[]>`
    SELECT id::int, kind, article_id AS "articleId", revision, text_hash AS "textHash", subject, target_article_id AS "targetArticleId",
           target_revision AS "targetRevision", target_text_hash AS "targetTextHash", target_subject AS "targetSubject", value
    FROM funding_corrections WHERE revoked_at IS NULL ORDER BY id`;
}

/**
 * The table derived from its input and the operators' corrections: each row with its status, dates, the reports it
 * cites and the corrections it was built with. Pure, so that a preview derives exactly what the rebuild would write.
 */
export function deriveFundingTable(articles: readonly FundingInputArticle[], corrections: readonly FundingCorrection[]) {
  const input: FundingReport[] = [];
  const reviewed = new Map<string, ReviewedReport>();
  let suspectedMissed = 0;
  let historical = 0;
  for (const article of articles) {
    if (article.category === FUNDING) {
      const { verdict, evidence_url, evidence_on, stale, category: _, ...report } = article;
      const source: ReviewedReport = { ...report, review: verdict ? { verdict, evidence_url, evidence_on, stale: stale ?? false } : null };
      reviewed.set(report.article_id, source);
      const effective = effectiveReport(source);
      if (effective) input.push(effective);
      else historical++;
    } else {
      const { company, reason } = fundingReportSubject(article);
      if (company && !reason) suspectedMissed++;
    }
  }
  const corrected = correctFundingRounds(input, corrections);
  const skipped: Record<string, number> = { ...corrected.skipped };
  if (historical) skipped["旧闻"] = historical;
  const rounds = corrected.rounds.map((round) => {
    const { status: dated, dates, evidence } = roundDates(round, corrected.rounds, reviewed);
    const held = corrected.conflicts.get(round) ?? [];
    dates.conflicts.push(...held);
    const status: FundingWindowRow["dateStatus"] = held.length ? "pending" : corrected.excluded.has(round) ? "excluded" : dated;
    return { round, status, dates, evidence, corrections: corrected.corrections.get(round) ?? [] };
  });
  return { input, reviewed, rounds, skipped, suspectedMissed };
}

/**
 * Replaces the whole table in one transaction (DELETE then insert, never TRUNCATE, which would block readers):
 * readers see the previous table until it commits, and all of it if it fails. Its input is one statement. Other
 * modules hear of it once it has committed (`fundingRebuilt`), and not of a pending-only run with nothing to do.
 */
export async function rebuildFundingRounds(now?: Date, { pendingOnly = false } = {}) {
  const rebuilt = await sql.begin(async (tx) => {
    // One rebuild at a time, taken before reading the input: one started meanwhile waits and then reads what
    // the first committed, so neither inserts beside the other's rows nor replaces them with an older input.
    await tx`SELECT pg_advisory_xact_lock(hashtext('funding.rebuild'))`;
    const at = now ?? new Date();
    const { requested, applied, undated, articles } = await readFundingInput(tx, at, { pendingOnly });
    if (pendingOnly && requested <= applied) {
      // A publisher can have deduplicated against this job before we fetched it. Wait for its
      // generation write to commit even when the input snapshot has no pending work.
      await tx`SELECT id FROM funding_rebuild_state FOR SHARE`;
      return null;
    }
    const { input, reviewed, rounds, skipped, suspectedMissed } = deriveFundingTable(articles, await readFundingCorrections(tx));
    if (undated) skipped["无来源日期"] = undated;
    const before = await tx<{ day: string; n: number }[]>`
      SELECT disclosed_on::text AS day, count(*)::int AS n FROM funding_rounds WHERE date_status = 'current' GROUP BY disclosed_on`;
    const counted: string[] = [];
    await tx`DELETE FROM funding_rounds`;
    for (const { round: r, status, dates, evidence, corrections } of rounds) {
      const { companyKey, company, mergeKey, roundLabel, filterBucket, day, main, members, fields, identity } = r;
      if (status === "current") counted.push(day);
      const [round] = await tx<{ id: number }[]>`
        INSERT INTO funding_rounds (disclosed_on, disclosed_at, title, summary, primary_article_id, company_name, company_key, round_key, round_label, filter_bucket, amount, amount_tier, amount_disclosures, investors, supplemented_on, sectors, date_status, dates, identity, corrections)
        VALUES (${day}, ${main.published_at}, ${main.title}, ${main.summary}, ${main.article_id}, ${company}, ${companyKey},
          ${mergeKey}, ${roundLabel}, ${filterBucket}, ${fields.amount?.text ?? null}, ${fields.amount?.tier ?? null},
          ${tx.json(fields.amountConflict ? fields.amountReports : [])}, ${fields.investors}, ${fields.supplementedOn}, ${fields.sectors},
          ${status}, ${tx.json(dates as never)}, ${tx.json(identity as never)}, ${tx.json(corrections as never)}) RETURNING id`;
      for (const member of members) {
        // The guard compares the source's own precision, not a correction's.
        await tx`INSERT INTO funding_round_articles (round_id, article_id, revision, date_only, composite)
          VALUES (${round!.id}, ${member.article_id}, ${member.revision}, ${reviewed.get(member.article_id)!.date_only}, ${member.composite})`;
      }
      for (const cited of evidence) {
        await tx`INSERT INTO funding_round_evidence (round_id, article_id, revision, date_only, composite)
          VALUES (${round!.id}, ${cited.article_id}, ${cited.revision}, ${reviewed.get(cited.article_id)!.date_only}, ${cited.composite})`;
      }
    }
    for (const { kind, key, before: was, after: is } of windowAdjustments(before, counted)) {
      await tx`INSERT INTO funding_window_adjustments (generation, kind, window_key, before_count, after_count)
        VALUES (${requested}, ${kind}, ${key}, ${was}, ${is})`;
    }
    await tx`DELETE FROM funding_rumours`;
    for (const { day, main, members, confirmationArticleId } of mergeFundingRumours(input, rounds.filter(({ status }) => status !== "excluded").map(({ round }) => round))) {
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
  if (!rebuilt) return { rows: 0, skipped: {} };
  await tellFundingRebuilt();
  return rebuilt;
}

/**
 * Tells each module that handles it, as a run of its own (`funding.rebuilt.<module>`): the table is committed, so a
 * module's failure is not the rebuild's, and holds up neither changes still waiting nor the next module.
 */
async function tellFundingRebuilt() {
  for (const { name, on } of serverModules()) {
    const handler = on?.fundingRebuilt;
    if (!handler) continue;
    await recordRun(`funding.rebuilt.${name}`, handler).catch((error) => {
      console.error(JSON.stringify({ level: "error", msg: "funding rebuilt handler failed", module: name, err: logError(error) }));
    });
  }
}

/** Every day, ISO week and month whose counted rounds changed, daily first, each in key order. */
export function windowAdjustments(before: ReadonlyArray<{ day: string; n: number }>, after: readonly string[]) {
  return FUNDING_WINDOWS.flatMap((kind) => {
    const counts = new Map<string, { before: number; after: number }>();
    const entry = (day: string) => {
      const key = fundingKey(kind, day);
      return counts.get(key) ?? counts.set(key, { before: 0, after: 0 }).get(key)!;
    };
    for (const { day, n } of before) entry(day).before += n;
    for (const day of after) entry(day).after++;
    return [...counts].filter(([, c]) => c.before !== c.after).sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([key, c]) => ({ kind, key, ...c }));
  });
}

/**
 * Round r shows only while every member and every report it cites as earlier evidence is as it was at the rebuild:
 * a withdrawn or revised one hides it until the next rebuild, so its id and date are never served stale.
 */
export function roundIsCurrent(now: Date, round = sql`r`) {
  return sql`NOT EXISTS (SELECT 1 FROM funding_round_articles m WHERE m.round_id = ${round}.id AND NOT ${memberIsCurrent(now)})
    AND NOT EXISTS (SELECT 1 FROM funding_round_evidence m WHERE m.round_id = ${round}.id AND NOT ${memberIsCurrent(now)})`;
}

// Both member tables and the evidence table stand in for m here. Missing publications fail the same guard.
export function memberIsCurrent(now: Date) {
  return sql`EXISTS (
    SELECT 1 FROM publications p JOIN sources s ON s.id = p.source_id JOIN articles a ON a.id = p.article_id
    WHERE p.article_id = m.article_id AND p.revision = m.revision
      AND m.date_only = ${dateOnly} AND m.composite = ${compositeCondition()} AND ${fundingArticleCondition(now)})`;
}

/** Round r may be shown now: disclosed by today, led by one of its members, and current. */
function roundIsShown(now: Date) {
  return sql`r.disclosed_on <= ${beijingDate(now)}::date
    AND r.primary_article_id IS NOT NULL
    AND EXISTS (SELECT 1 FROM funding_round_articles m WHERE m.round_id = r.id AND m.article_id = r.primary_article_id)
    AND ${roundIsCurrent(now)}`;
}

/** The counted rounds for other modules (ServerModule.fundingRounds), under the same guard as the windows. */
export async function readFundingRounds(now: Date): Promise<FundingRound[]> {
  const rows = await sql<Array<Omit<FundingRound, "textHash" | "url" | "names"> & { names: string[] | null; title: string; summary: string | null }>>`
    SELECT r.primary_article_id AS "primaryArticleId", p.revision, p.title, p.summary, r.disclosed_on::text AS "disclosedOn",
           r.company_name AS company, r.identity->'names' AS names, r.identity->>'legal' AS legal, r.sectors, r.round_label AS "roundLabel", r.amount
    FROM funding_rounds r JOIN publications p ON p.article_id = r.primary_article_id
    WHERE r.date_status = 'current' AND ${roundIsShown(now)}
    ORDER BY r.disclosed_on DESC, r.primary_article_id`;
  return rows.map(({ title, summary, names, legal, ...round }) => {
    // A row from before the identity column (0275) has neither until the next rebuild: read them from its primary report.
    const issuer = names ? { names, legal } : companyAnchor(round.company, summary ?? "");
    return { ...round, names: [...issuer.names], legal: issuer.legal, textHash: reportTextHash({ title, summary }), url: itemUrl(round.primaryArticleId) };
  });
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
    day: string; disclosed_at: string; discovered_at: string; title: string; summary: string | null; id: string; source_name: string;
    date_status: FundingWindowRow["dateStatus"]; dates: FundingDates | Record<string, never>;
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
      SELECT r.id, r.primary_article_id, r.disclosed_on, r.date_status, date_trunc(${unit}, r.disclosed_on::timestamp)::date AS bucket
      FROM funding_rounds r
      WHERE ${roundIsShown(now)}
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
             r.amount, r.amount_tier, r.investors, r.supplemented_on::text, r.sectors, r.date_status, r.dates, ARRAY(
               SELECT jsonb_build_object('articleId', pp.article_id, 'source_name', ss.name, 'amount', disclosure->>'amount')
               FROM jsonb_array_elements(r.amount_disclosures) WITH ORDINALITY AS d(disclosure, ord)
               JOIN publications pp ON pp.article_id = disclosure->>'articleId'
               JOIN sources ss ON ss.id = pp.source_id
               ORDER BY d.ord
             ) AS amount_disclosures,
             coalesce((r.dates->'firstCredible'->>'precision') = 'day', main.date_only) AS date_only, p.discovered_at, p.article_id AS id, s.name AS source_name, ARRAY(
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
  const all = selected.map((r): FundingWindowRow => {
    const source = publicSourceName(r.source_name);
    // A row from before the first rebuild that records dates rests on its source date alone.
    const dates: FundingDates = "firstCredible" in r.dates ? r.dates as FundingDates : {
      discoveredAt: new Date(r.discovered_at).toISOString(), sourcePublishedAt: new Date(r.disclosed_at).toISOString(),
      sourcePrecision: r.date_only ? "day" : "minute", stated: null,
      firstCredible: { on: r.day, precision: r.date_only ? "day" : "minute", basis: "source", articleId: r.id }, conflicts: [],
    };
    return {
      id: r.id, title: r.title, summary: r.summary, disclosedOn: r.day, publishedAt: new Date(r.disclosed_at).toISOString(),
      company: r.company_name, roundKey: r.round_key, roundLabel: r.round_label, filterBucket: r.filter_bucket,
      dateOnly: r.date_only, source: { name: source }, amount: r.amount, amountTier: r.amount_tier,
      investors: r.investors, supplementedOn: r.supplemented_on, sectors: r.sectors,
      amountDisclosures: r.amount_disclosures.map(({ source_name, ...disclosure }) => ({
        ...disclosure, publisher: publicSourceName(source_name),
      })),
      publishers: [...new Set([source, ...r.member_sources.map(publicSourceName)])],
      dateStatus: r.date_status, dates,
    };
  });
  const rows = all.filter((row) => row.dateStatus === "current");
  // Held for review or excluded by an operator: shown apart, never counted.
  const pending = all.filter((row) => row.dateStatus !== "current");
  const rumours = selectedRumours.map((r) => ({
    id: r.id, title: r.title, disclosedOn: r.day,
    publishers: [...new Set([r.source_name, ...r.member_sources].map(publicSourceName))],
    confirmation: r.confirmation_id && r.confirmation_day ? { id: r.confirmation_id, disclosedOn: r.confirmation_day } : null,
  }));
  const day = [rows[0]?.disclosedOn, pending[0]?.disclosedOn, rumours[0]?.disclosedOn]
    .reduce<string | null>((latest, date) => date && (!latest || date > latest) ? date : latest, null);
  return {
    requestedDay, day, previousDisclosureDay, window: { kind, key: resolved, start, end },
    availableKeys: options.map((date) => fundingKey(kind, date)), count: rows.length, rows, pending, rumours,
  };
}
