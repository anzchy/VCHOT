// One representative per fact, picked when read: several selected reports of one fact give the item page
// and 全部动态 one representative, and the website folds them into one reading group; a later fact of the
// same story is news of its own.
import { tag } from "./setup.ts";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { closeDb, sql } from "@aihot/backend/db";
import { upsertMaterial } from "@aihot/backend/content/materials";
import { stopBoss } from "@aihot/backend/jobs/queue";
import { publishArticle } from "@aihot/backend/publication/publish";
import { ITEM_COPY } from "@aihot/site";
import { encodeCursor, queryBinding } from "@aihot/backend/lib/cursor";
import { loadGroupReports } from "@aihot/backend/publication/groups";
import { buildApp } from "../apps/api/src/app.ts";

const T = tag();
const MEDIA = `test-seats-media-${T}`;
const OFFICIAL = `test-seats-official-${T}`;
const app = await buildApp();

before(async () => {
  await sql`INSERT INTO sources (id, name, kind, tier, participation_mode, next_fetch_at) VALUES
    (${MEDIA}, 'Media', 'rss', 'T2', 'editorial', '2100-01-01'),
    (${OFFICIAL}, 'Official', 'rss', 'T1', 'editorial', '2100-01-01')`;
});
after(async () => {
  await app.close();
  await stopBoss();
  await closeDb();
});

// Reports arrive a second apart, the first a minute ago: their order and the windows that end at the reader's
// clock hold even when the VM's clock steps back (on the CI VMs by as much as 0.4 s).
const start = Date.now() - 60_000;
let n = 0;
async function report(source: string, fact: number) {
  n += 1;
  const at = new Date(start + n * 1000);
  const { articleId } = await upsertMaterial({
    sourceId: source, url: `https://example.com/seats-${T}-${n}`, title: `Seat ${n} ${T}`, bodyText: "body", bodyHtml: "<p>body</p>", bodyStatus: "ok", via: "fetch", publishedAt: at, discoveredAt: at,
  });
  await sql`INSERT INTO analyses (article_id, input_revision, origin, relevance, category, title_zh, summary_zh, reason_zh, score, selected, tags)
            VALUES (${articleId}, 1, 'rule', 'pass', 'industry', ${`标题${n}-${T}`}, ${`摘要${n}-${T}`}, ${`理由${n}`}, 80, true, ${[`t-${T}`]})`;
  await sql`INSERT INTO fact_articles (fact_id, article_id, role) VALUES (${fact}, ${articleId}, 'report')`;
  await sql`UPDATE articles SET grouping_status = 'complete', grouped_at = now() WHERE id = ${articleId}`;
  await publishArticle(articleId, { releasedAt: at });
  return articleId;
}

const get = async (url: string) => {
  const res = await app.inject({ method: "GET", url });
  const json = /json/.test(String(res.headers["content-type"] ?? "")) ? JSON.parse(res.body) : null;
  return { status: res.statusCode, json, body: res.body };
};

test("the selected reports of one fact name one representative, which takes the reason", async () => {
  const [story] = await sql<{ id: number }[]>`INSERT INTO stories (public_id, title, first_report_at, latest_at) VALUES (${randomUUID()}, ${`S-${T}`}, now(), now()) RETURNING id`;
  const [fact] = await sql<{ id: number }[]>`INSERT INTO facts (public_id, story_id, title) VALUES (${`seat-${T}`}, ${story!.id}, 'Acquisition') RETURNING id`;

  const first = await report(MEDIA, fact!.id);
  const second = await report(MEDIA, fact!.id);
  const official = await report(OFFICIAL, fact!.id);

  const all = (await get(`/api/v1/items?window=24h&limit=100&q=${T}`)).json.items as Array<{ id: string; selected: boolean; reason: string | null }>;
  assert.deepEqual(all.map((i) => i.id).filter((id) => [first, second, official].includes(id)).sort(), [first, second, official].sort(), "全部动态 lists every report of the fact");
  // As on the website: only the representative is the fact's selected entry and carries the reason.
  const v1 = (id: string) => all.find((i) => i.id === id)!;
  assert.deepEqual([v1(official).selected, v1(official).reason], [true, "理由3"]);
  for (const id of [first, second]) assert.deepEqual([v1(id).selected, v1(id).reason], [false, null], id);
  const unsearched = (await get(`/api/v1/items?window=24h&limit=100`)).json.items as Array<{ id: string; selected: boolean }>;
  assert.equal(unsearched.find((i) => i.id === first)?.selected, false, "without a search too");

  // 全部动态 and the item page list every report; the others say which report stands for the fact,
  // and the recommendation reason goes with the representative.
  const pool = (await get(`/api/site/pool?q=${T}`)).json.items as Array<{ id: string; reason: string | null; sameEvent?: { id: string } | null }>;
  assert.equal(pool.find((i) => i.id === first)?.sameEvent?.id, official);
  assert.equal(pool.find((i) => i.id === first)?.reason, null);
  assert.equal(pool.find((i) => i.id === official)?.sameEvent ?? null, null);
  const detail = (await get(`/api/site/items/${first}`)).json as { reason: string | null; sameEvent?: { id: string } | null };
  assert.equal(detail.sameEvent?.id, official);
  assert.equal(detail.reason, null);
  assert.ok(!(await get(`/items/${first}/markdown`)).body.includes(ITEM_COPY.reasonLabel));
  assert.ok((await get(`/items/${official}/markdown`)).body.includes(ITEM_COPY.reasonLabel));
  // "另外 N 家也报道了" still opens every report of the fact.
  const group = await loadGroupReports({ factPublicId: `seat-${T}`, channel: "all", category: null, tag: `t-${T}` }, new Date());
  assert.equal(group?.reports.length, 3);

  // A later evaluation of the same product is another news item: it takes neither the launch's place nor its copy.
  const [evaluation] = await sql<{ id: number }[]>`INSERT INTO facts (public_id, story_id, title)
    VALUES (${`evaluation-${T}`}, ${story!.id}, 'New evaluation') RETURNING id`;
  const evaluated = await report(MEDIA, evaluation!.id);
  const evaluatedDetail = (await get(`/api/site/items/${evaluated}`)).json as { source: { name: string }; sameEvent?: { id: string } | null };
  assert.equal(evaluatedDetail.sameEvent ?? null, null);
  assert.equal(evaluatedDetail.source.name, "Media");
  assert.ok((await get(`/items/${official}/markdown`)).body.includes(ITEM_COPY.reasonLabel));
  assert.ok((await get(`/items/${evaluated}/markdown`)).body.includes(ITEM_COPY.reasonLabel), "its own fact's representative keeps its own reason");

});

// A JSON-decodable cursor whose anchor lies outside any window is a client error, never a database error.
test('a v1 items cursor beyond the window is an invalid_cursor client error', async () => {
  const c = queryBinding({ m: 'all', w: '7d', b: 'timeline', c: null, q: null });
  const res = await get(`/api/v1/items?mode=all&cursor=${encodeCursor('it3', { a: 1e100, i: 'anchor', c })}`);
  assert.deepEqual([res.status, res.json.code], [400, 'invalid_cursor']);
});
