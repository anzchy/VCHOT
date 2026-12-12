// Formal funding windows use the same version guard as the reader API. Their identities hash visible
// content, never the replaceable derived-table IDs or an invented modification timestamp.
import { beijingDate } from "@aihot/contracts/time";
import { sql } from "@aihot/backend/db";
import { sha256, stableJson } from "@aihot/backend/lib/ids";
import { siteUrl } from "@aihot/backend/publication/links";
import { memberIsCurrent } from "./rounds.ts";
import { fundingKey, FUNDING_WINDOWS } from "../windows.ts";

export async function fundingDiscovery(revisions: boolean) {
  const now = new Date();
  const rows = await sql<{ day: string; content: unknown }[]>`
    WITH visible AS MATERIALIZED (
      SELECT r.* FROM funding_rounds r
      WHERE r.disclosed_on <= ${beijingDate(now)}::date AND r.primary_article_id IS NOT NULL
        AND EXISTS (SELECT 1 FROM funding_round_articles m WHERE m.round_id = r.id AND m.article_id = r.primary_article_id)
        AND NOT EXISTS (SELECT 1 FROM funding_round_articles m WHERE m.round_id = r.id AND NOT ${memberIsCurrent(now)})
    )
    SELECT r.disclosed_on::text AS day,
      jsonb_build_object('round', to_jsonb(r) - 'id', 'members', (
        SELECT jsonb_agg(jsonb_build_array(p.article_id, p.revision, s.name) ORDER BY p.article_id)
        FROM funding_round_articles m JOIN publications p ON p.article_id = m.article_id JOIN sources s ON s.id = p.source_id
        WHERE m.round_id = r.id)) AS content
    FROM visible r
    UNION ALL
    SELECT r.disclosed_on::text AS day,
      jsonb_build_object('rumour', p.article_id, 'title', p.title, 'confirmation', (
        SELECT primary_article_id FROM visible WHERE primary_article_id = r.confirmation_article_id), 'members', (
          SELECT jsonb_agg(jsonb_build_array(pp.article_id, pp.revision, ss.name) ORDER BY pp.article_id)
          FROM funding_rumour_articles m JOIN publications pp ON pp.article_id = m.article_id JOIN sources ss ON ss.id = pp.source_id
          WHERE m.rumour_id = r.primary_article_id)) AS content
    FROM funding_rumours r JOIN publications p ON p.article_id = r.primary_article_id
    WHERE r.disclosed_on <= ${beijingDate(now)}::date
      AND EXISTS (SELECT 1 FROM funding_rumour_articles m WHERE m.rumour_id = r.primary_article_id AND m.article_id = r.primary_article_id)
      AND NOT EXISTS (SELECT 1 FROM funding_rumour_articles m WHERE m.rumour_id = r.primary_article_id AND NOT ${memberIsCurrent(now)})
    ORDER BY day`;
  return FUNDING_WINDOWS.flatMap((kind) => {
    const windows = Map.groupBy(rows, (row) => fundingKey(kind, row.day));
    return [...windows].map(([key, entries]) => ({
      loc: `/${kind}/${key}`, revision: revisions ? sha256(stableJson(entries.map((e) => stableJson(e)).sort())) : undefined,
      changefreq: "daily", priority: 0.7,
    }));
  });
}

export function fundingLlms() {
  return {
    pages: FUNDING_WINDOWS.map((kind) => `- [${{ daily: "融资日报", weekly: "融资周报", monthly: "融资月报" }[kind]}](${siteUrl(`/${kind}`)}): 按首次披露时间查看融资轮次与传闻；可选择历史窗口。解析可能有误，请以原文为准。`),
    pace: ["融资窗口访问时重新验证，不按旧报告出刊时间更新；"],
  };
}
