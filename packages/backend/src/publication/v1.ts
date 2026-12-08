// v1 items: 全部动态, read from the public read layer.
import { ARTICLE_ID_PATTERN, type PublicApiCategoryKey } from "@aihot/contracts/taxonomy";
import { sql, type Db } from "../db.ts";
import { decodeCursor, encodeCursor, InvalidCursorError, queryBinding } from "../lib/cursor.ts";
import { publicCategoryCondition, API_ITEM_COLUMNS, API_ITEM_FROM, rowToV1, seatHolders, type V1ItemPayload, type ApiItemRow } from "./items.ts";
import { browsedCondition, listedCondition } from "./scope.ts";
import { searchTerms, withSearchCapacity } from "./pool.ts";
import { searchV1Ids } from "./search-index.ts";
import { sharedSearch } from "../lib/cache.ts";

export interface V1ItemsQuery {
  /** The only scope is 全部动态; the parameter stays so that mode=selected is refused, not ignored. */
  mode: "all";
  window: "24h" | "7d";
  by: "timeline" | "published";
  category: PublicApiCategoryKey | null;
  q: string | null;
  limit: number;
  cursor: string | null;
}

export interface V1ItemsResult {
  schemaVersion: 1;
  query: { mode: string; category: string | null; window: string; q: string | null; by: string; ordering: string };
  items: V1ItemPayload[];
  page: { count: number; hasMore: boolean; nextCursor: string | null };
}

/** Search callers across HTTP and tools share one read. */
export const v1Items = sharedSearch(
  (q: V1ItemsQuery) => JSON.stringify([q.mode, q.window, q.by, q.category, q.q, q.limit, q.cursor]),
  queryItems, (q) => !!q.q?.trim(),
);

async function queryItems(query: V1ItemsQuery, now: Date): Promise<V1ItemsResult> {
  const windowMs = query.window === "24h" ? 86400000 : 7 * 86400000;
  const windowStart = new Date(now.getTime() - windowMs);
  const binding = queryBinding({ m: query.mode, w: query.window, b: query.by, c: query.category, q: query.q });
  // by=timeline is the site's own order (全部动态's timeline time).
  const sortCol = query.by === "published" ? sql`coalesce(p.published_at, p.discovered_at)` : sql`p.timeline_at`;
  let after: { a: number; i: string } | null = null;
  if (query.cursor) {
    const c = decodeCursor<{ a: number; i: string; c: string }>("it3", query.cursor);
    if (c.c !== binding || !Number.isSafeInteger(c.a) || !Number.isFinite(new Date(c.a).getTime())
      || typeof c.i !== "string" || !ARTICLE_ID_PATTERN.test(c.i)) throw new InvalidCursorError("cursor does not belong to this query");
    // The rolling window slid past the anchor: tell the client instead of returning an empty page.
    if (c.a < windowStart.getTime()) throw new InvalidCursorError("the rolling window moved past this cursor");
    after = { a: c.a, i: c.i };
  }
  const scope = query.q ? listedCondition(now) : browsedCondition(now);
  const terms = query.q ? searchTerms(query.q) : [];

  const run = async (db: Db) => {
    if (terms.length > 0) {
      const ids = await searchV1Ids(db, {
        by: query.by,
        category: query.category,
        terms,
        windowStartMs: windowStart.getTime(),
        nowMs: now.getTime(),
        after,
        limit: query.limit + 1,
      });
      if (ids.length === 0) return [];
      const fetched = await db<(ApiItemRow & { sort_at: Date })[]>`
        SELECT ${API_ITEM_COLUMNS}, ${sortCol} AS sort_at ${API_ITEM_FROM}
        WHERE p.article_id = ANY(${ids}::text[]) AND ${scope} ${publicCategoryCondition(query.category)}
          AND ${sortCol} >= ${windowStart} AND ${sortCol} <= ${now}`;
      const byId = new Map(fetched.map((r) => [r.id, r]));
      return ids.flatMap((id) => {
        const row = byId.get(id);
        return row ? [row] : [];
      });
    }
    return db<(ApiItemRow & { sort_at: Date })[]>`
      SELECT ${API_ITEM_COLUMNS}, ${sortCol} AS sort_at ${API_ITEM_FROM}
      WHERE ${scope} ${publicCategoryCondition(query.category)}
        AND ${sortCol} >= ${windowStart} AND ${sortCol} <= ${now}
        ${after ? sql`AND (${sortCol}, p.article_id) < (${new Date(after.a)}, ${after.i})` : sql``}
      ORDER BY ${sortCol} DESC, p.article_id DESC
      LIMIT ${query.limit + 1}`;
  };
  const rows = terms.length ? await withSearchCapacity(run) : await run(sql);

  const page = rows.slice(0, query.limit);
  const holders = await seatHolders(page, now);
  const hasMore = rows.length > query.limit;
  const last = page[page.length - 1];
  return {
    schemaVersion: 1,
    query: {
      mode: query.mode, category: query.category, window: query.window, q: query.q, by: query.by,
      ordering: query.by === "published" ? "publishedAtDesc" : "timelineDesc",
    },
    // As on the website, a fact's selected entry and its reason are its representative's (items.ts seatHolders).
    items: page.map((r) => rowToV1(holders.has(r.id) ? { ...r, selected: false, reason: null } : r)),
    page: {
      count: page.length,
      hasMore,
      nextCursor: hasMore && last ? encodeCursor("it3", { a: last.sort_at.getTime(), i: last.id, c: binding }) : null,
    },
  };
}
