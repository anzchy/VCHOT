import {
  beijingDate,
  beijingMidnight,
  BEIJING_OFFSET_MS,
} from "@aihot/contracts/time";
import type {
  CollectionCost,
  CollectionOutcomes,
} from "@aihot/contracts/admin";
import { sql } from "../db.ts";
import { processingFailureReason } from "./failure-category.ts";
import { serverModules } from "../modules.ts";
import { listedCondition } from "../publication/scope.ts";
import {
  cachedTokensSql,
  estimatedCharge,
  freshTokens,
  priceFor,
} from "../providers/prices.ts";

/** Read-only admin data. Never expose through a public outlet; raw provider errors are deliberately omitted. */
export async function readCollectionOutcomes(
  day: string,
  now = new Date(),
): Promise<CollectionOutcomes> {
  const start = beijingMidnight(day);
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(day) ||
    !Number.isFinite(start.getTime()) ||
    beijingDate(start) !== day
  )
    throw new Error("Invalid Beijing day");
  const end = new Date(start.getTime() + 86400000);
  const month = day.slice(0, 7),
    monthStart = beijingMidnight(`${month}-01`);
  const monthEnd = new Date(
    Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)), 1) -
      BEIJING_OFFSET_MS,
  );
  const rows = await sql<
    {
      id: string;
      revision: number;
      title: string;
      url: string;
      publisher_id: string;
      discoveries: Array<{ sourceId: string; at: string }>;
      processing_state: string;
      retry_recovered: boolean;
      processing_error: string | null;
      processing_attempts: number;
      processing_retry_at: Date | null;
      category: string | null;
      publication: string;
    }[]
  >`SELECT a.id,a.revision,a.title,a.url,a.source_id AS publisher_id,
    jsonb_agg(jsonb_build_object('sourceId',d.source_id,'at',d.at) ORDER BY d.source_id) AS discoveries,
    a.processing_state,EXISTS (
      SELECT 1 FROM receipts failed JOIN receipt_attempts fa ON fa.receipt_id=failed.id
      JOIN receipts succeeded ON succeeded.subject=failed.subject AND succeeded.purpose=failed.purpose
      JOIN receipt_attempts sa ON sa.receipt_id=succeeded.id
      WHERE failed.subject='article:' || a.id || '@' || a.revision::text
        AND fa.origin='live' AND sa.origin='live' AND fa.status='failed' AND sa.status='received'
        AND (sa.started_at,sa.id)>(fa.started_at,fa.id)
    ) AS retry_recovered,a.processing_error,a.processing_attempts,a.processing_retry_at,
    coalesce(p.category,(SELECT an.category FROM analyses an WHERE an.article_id=a.id AND an.input_revision=a.revision ORDER BY an.id DESC LIMIT 1)) AS category,
    CASE WHEN p.article_id IS NULL THEN 'unpublished' WHEN ${listedCondition(now)} THEN 'listed' ELSE p.visibility END AS publication
    FROM (SELECT article_id,source_id,min(discovered_at) AS at FROM article_discoveries WHERE discovered_at>=${start} AND discovered_at<${end} GROUP BY article_id,source_id) d
    JOIN articles a ON a.id=d.article_id LEFT JOIN publications p ON p.article_id=a.id GROUP BY a.id,p.article_id`;
  const funding = await (serverModules()
    .find((m) => m.collectionOutcomes)
    ?.collectionOutcomes?.(
      day,
      rows.map((r) => r.id),
      now,
    ) ?? null);
  const [attempts, prices] = await Promise.all([
    sql<
      {
        source_id: string | null;
        service: string;
        model: string;
        cost: number | null;
        currency: string | null;
        cost_basis: string | null;
        prompt: number | null;
        cached: number;
        output: number | null;
        at: Date;
      }[]
    >`
      SELECT ar.source_id,a.service,a.model,a.cost,a.currency,a.cost_basis,
        (a.usage->>'prompt_tokens')::bigint AS prompt,${cachedTokensSql(sql`a.usage`)} AS cached,
        (a.usage->>'completion_tokens')::bigint AS output,a.started_at AS at
      FROM receipt_attempts a JOIN receipts r ON r.id=a.receipt_id
      LEFT JOIN articles ar ON r.subject ~ '^article:[a-zA-Z0-9_-]+@[0-9]+$' AND ar.id=substring(r.subject FROM '^article:([a-zA-Z0-9_-]+)@[0-9]+$')
      WHERE a.origin='live' AND a.model IS NOT NULL AND a.started_at>=${monthStart} AND a.started_at<${monthEnd}`,
    sql<
      {
        service: string;
        model: string;
        currency: string;
        input_per_mtok: number | null;
        cached_per_mtok: number | null;
        output_per_mtok: number | null;
      }[]
    >`SELECT service,model,currency,input_per_mtok,cached_per_mtok,output_per_mtok FROM service_prices`,
  ]);
  function costs(input: Array<(typeof attempts)[number]>): CollectionCost[] {
    const groups = new Map<string, CollectionCost>();
    for (const a of input) {
      const p = priceFor(prices, a.service, a.model);
      let basis: CollectionCost["basis"] = "unpriced",
        amount: number | null = null,
        currency = a.currency,
        tariff: string | null = null;
      if (
        a.cost !== null &&
        a.currency &&
        (a.cost_basis === "actual" || a.cost_basis === "estimated")
      ) {
        basis = a.cost_basis;
        amount = a.cost;
        tariff = basis === "estimated" ? "recorded-attempt-estimate" : null;
      } else if (
        a.cost === null &&
        p &&
        a.prompt !== null &&
        a.output !== null &&
        p.input_per_mtok !== null &&
        p.output_per_mtok !== null
      ) {
        basis = "estimated";
        currency = p.currency;
        amount = estimatedCharge(p, {
          fresh: freshTokens(a.prompt, a.cached),
          cached: a.cached,
          output: a.output,
        });
        tariff = `current service_prices ${p.service}/${p.model || "(default)"}: input=${p.input_per_mtok}, cached=${p.cached_per_mtok ?? p.input_per_mtok}, output=${p.output_per_mtok} ${p.currency}/1M tokens`;
      }
      const key = JSON.stringify([
        a.source_id,
        a.service,
        a.model,
        currency,
        basis,
        tariff,
      ]);
      const group = groups.get(key) ?? {
        sourceId: a.source_id,
        service: a.service,
        model: a.model,
        currency,
        basis,
        tariff,
        attempts: 0,
        amount: amount === null ? null : 0,
      };
      group.attempts++;
      if (amount !== null) group.amount = (group.amount ?? 0) + amount;
      groups.set(key, group);
    }
    return [...groups.values()];
  }
  return {
    day,
    articles: rows.map((r) => ({
      id: r.id,
      revision: r.revision,
      title: r.title,
      url: r.url,
      publisherId: r.publisher_id,
      discoveries: r.discoveries,
      processingState: r.processing_state,
      processingReason: processingFailureReason(r.processing_error, r.processing_state === "failed", r.processing_state === "new" && !!r.processing_retry_at) ??
        (r.processing_state === "failed"
          ? "processing-failed"
          : r.processing_state === "blocked"
            ? "processing-blocked"
            : r.processing_state === "skipped"
              ? "processing-skipped"
              : r.processing_retry_at
                ? "retry-scheduled"
                : null),
      retryOutcome: r.processing_retry_at
        ? "scheduled"
        : r.processing_state === "failed"
          ? "failed"
          : r.retry_recovered && r.processing_state === "analyzed"
            ? "recovered"
            : "none",
      retryFailures: r.processing_attempts,
      retryAt: r.processing_retry_at?.toISOString() ?? null,
      category: r.category,
      publication: r.publication,
      funding: funding?.articles[r.id] ?? null,
    })),
    funding,
    costs: {
      day: costs(attempts.filter((a) => a.at >= start && a.at < end)),
      month: costs(attempts),
      budget: { currency: "CNY", amount: 100, scope: "model-only", month },
    },
  };
}
