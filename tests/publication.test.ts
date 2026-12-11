// Public scope through the real api routes: a licence revocation or a withdrawal reaches
// every exit, reports stop quoting withdrawn items, the hot board drops a withdrawn item at once, item
// pages follow one rule, browsing 全部动态 leaves out low scores that a search still finds, and every
// exit lists 全部动态 by default (#34).
import { tag } from "./setup.ts";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import * as cheerio from "cheerio";
import { marked } from "marked";
import { after, before, test } from "node:test";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { MCP_TOOL_NAMES } from "@aihot/contracts/mcp";
import { config } from "@aihot/backend/config";
import { closeDb, sql } from "@aihot/backend/db";
import { overrideFields, setVisibility } from "@aihot/backend/admin/content";
import { updateSource } from "@aihot/backend/admin/sources";
import { upsertMaterial } from "@aihot/backend/content/materials";
import { stopBoss } from "@aihot/backend/jobs/queue";
import { publishArticle, republishSource } from "@aihot/backend/publication/publish";
import { computeHotRanking } from "@aihot/backend/events/hot";
import { latestHotRanking } from "@aihot/backend/publication/hot";
import { loadPool } from "@aihot/backend/publication/pool";
import { digestReports } from "@aihot/backend/publication/story-evidence";
import { v1Items } from "@aihot/backend/publication/v1";
import { SELECTION } from "@aihot/industry/selection";
import { loadItemShare } from "@aihot/backend/publication/og";
import { buildApp } from "../apps/api/src/app.ts";

const T = tag();
const SOURCE = `test-publication-${T}`;
const BODY = `FULLTEXT-${T} `.repeat(40);
const REPORT_KEY = `2099-12-${String(10 + Math.floor(Math.random() * 19))}`;
const app = await buildApp();

before(async () => {
  await sql`INSERT INTO sources (id, name, kind, tier, participation_mode, site_fulltext, syndicate_fulltext, next_fetch_at)
            VALUES (${SOURCE}, 'Test publication', 'rss', 'T1', 'editorial', true, true, '2100-01-01')`;
});
after(async () => {
  await app.close();
  await stopBoss();
  await closeDb();
});

let n = 0;
/** A selected article with full text and a summary, found and published a minute ago: a rolling window that ends at the reader's clock holds it. */
async function article(): Promise<string> {
  n += 1;
  const minuteAgo = new Date(Date.now() - 60_000);
  const { articleId } = await upsertMaterial({
    sourceId: SOURCE, url: `https://example.com/${T}-${n}`, title: `Test ${n}`, bodyText: BODY, bodyHtml: `<p>${BODY}</p>`, bodyStatus: "ok", via: "fetch", publishedAt: minuteAgo, discoveredAt: minuteAgo,
  });
  await sql`INSERT INTO analyses (article_id, input_revision, origin, relevance, category, title_zh, summary_zh, reason_zh, score, selected)
            VALUES (${articleId}, 1, 'rule', 'pass', 'funding', ${`标题${n}-${T}`}, ${`SUMMARY-${n}-${T}`}, '理由', 90, true)`;
  return articleId;
}

async function storyFor(id: string, role: "report" | "mention" = "report"): Promise<string> {
  const publicId = randomUUID();
  const [story] = await sql<{ id: number }[]>`
    INSERT INTO stories (public_id, title, first_report_at, latest_at) VALUES (${publicId}, ${`STORY-${T}`}, now(), now()) RETURNING id`;
  const [fact] = await sql<{ id: number }[]>`
    INSERT INTO facts (public_id, story_id, title) VALUES (${`fact-${publicId}`}, ${story!.id}, ${`FACT-${T}`}) RETURNING id`;
  await sql`INSERT INTO fact_articles (fact_id, article_id, role) VALUES (${fact!.id}, ${id}, ${role})`;
  return publicId;
}

let address: Promise<string> | null = null;
/** The api on a real port, for clients that speak HTTP themselves (MCP); started once per file. */
const listening = () => (address ??= app.listen({ host: "127.0.0.1", port: 0 }));

const released = () => ({ releasedAt: new Date(Date.now() - 60_000) });
async function get(url: string, headers: Record<string, string> = {}) {
  const res = await app.inject({ method: "GET", url, headers });
  return { status: res.statusCode, body: res.body, etag: res.headers.etag as string | undefined };
}

// Failure modes: a revoked score falls back to the erroneous model score, zero is treated as
// missing, republishing loses a correction, invalid scores or stale edits alter public state,
// or removing a correction cannot restore the saved model result without paying again.
test("manual score corrections, including no score, survive every public projection and rebuild", async () => {
  const id = await article();
  await sql`UPDATE articles SET grouping_status = 'complete' WHERE id = ${id}`;
  await publishArticle(id, released());
  assert.equal(JSON.parse((await get(`/api/site/items/${id}`)).body).score, 90);
  for (const score of [-1, 101, "0", Number.NaN]) {
    await assert.rejects(overrideFields(id, { fields: { score }, reason: "invalid score", version: 0 }, "test"));
  }
  await overrideFields(id, { fields: { score: null, selected: false }, reason: "unsupported launch revoked", version: 0 }, "test");
  await publishArticle(id);
  const detail = JSON.parse((await get(`/api/site/items/${id}`)).body);
  assert.equal(detail.score, null);
  assert.equal(detail.selected, false);
  const items = JSON.parse((await get(`/api/v1/items?mode=all&q=${encodeURIComponent(detail.title)}&limit=10`)).body).items;
  assert.equal(items.find((i: { id: string }) => i.id === id)?.score, null);
  assert.equal((await loadItemShare(id))?.score, null);
  assert.equal(Number((await sql`SELECT score FROM analyses WHERE article_id = ${id}`)[0]!.score), 90, "the paid result stays intact");
  await assert.rejects(overrideFields(id, { fields: { score: 99 }, reason: "stale correction", version: 0 }, "test"));
  await overrideFields(id, { fields: { score: 0 }, reason: "verified zero score", version: 1 }, "test");
  assert.equal(JSON.parse((await get(`/api/site/items/${id}`)).body).score, 0);
  await overrideFields(id, { fields: {}, clear: ["score"], reason: "restore saved scoring", version: 2 }, "test");
  assert.equal(JSON.parse((await get(`/api/site/items/${id}`)).body).score, 90);
});

// Export failures to guard before changing conversion: flattened table relationships, invented
// headings/merged cells, lost numeric units, and full text leaking after a licence reduction.
test("Markdown preserves a table's headings, caption, links, alignment and multiline cells in both languages", async () => {
  const id = await article();
  const table = '<table><caption>Benchmark results</caption><thead><tr><th>Model</th><th align="right">Score</th></tr></thead><tbody><tr><td><a href="https://example.com/model">A|B</a></td><td>90<br>±1</td></tr></tbody></table>';
  await sql`UPDATE articles SET language = 'en', body_html = ${table} WHERE id = ${id}`;
  await sql`INSERT INTO translations (article_id, revision, body_html, body_text, origin) VALUES (${id}, 1, ${table.replace('Benchmark results', '基准结果').replace('Model', '模型').replace('Score', '分数')}, '基准结果', 'source')`;
  await publishArticle(id, released());
  const raw = await app.inject({ method: "GET", url: `/items/${id}/markdown` });
  assert.equal(raw.statusCode, 200);
  assert.equal(raw.headers.link, `<${config.siteUrl}/items/${id}>; rel="canonical"`);
  const $ = cheerio.load(marked.parse(raw.body, { async: false, gfm: true }));
  assert.equal($('table').length, 2, 'both original and translated tables survive export');
  assert.deepEqual($('table th').toArray().map((node) => $(node).text()), ['模型', '分数', 'Model', 'Score']);
  assert.equal($('table th').last().attr('align'), 'right');
  assert.equal($('table td a').last().text(), 'A|B');
  assert.equal($('table td a').last().attr('href'), 'https://example.com/model');
  assert.equal($('table td').last().find('br').length, 1);
  assert.ok($.text().includes('基准结果') && $.text().includes('Benchmark results'));
});

test("Markdown retains tables that cannot be represented without changing their meaning", async () => {
  const id = await article();
  const html = '<table><tr><td>Region</td><td>Value</td></tr><tr><td>CN</td><td>1</td></tr></table><table><tr><th colspan="2">Merged</th></tr><tr><td rowspan="2">A</td><td>2</td></tr><tr><td>3</td></tr></table><table><tr><th>Example</th></tr><tr><td><pre><code class="language-python">print(1)\nprint(2)</code></pre></td></tr></table>';
  await sql`UPDATE articles SET language = 'zh', body_html = ${html} WHERE id = ${id}`;
  await publishArticle(id, released());
  const $ = cheerio.load(marked.parse((await get(`/items/${id}/markdown`)).body, { async: false, gfm: true }));
  assert.equal($('table').length, 3);
  assert.equal($('table').first().find('th').length, 0, 'a data row must not become an invented heading');
  assert.equal($('th[colspan="2"]').text(), 'Merged');
  assert.equal($('td[rowspan="2"]').text(), 'A');
  assert.equal($('table pre code').text(), 'print(1)\nprint(2)');
});

test("Markdown retains numeric superscripts, subscripts and fenced code while respecting full-text permission", async () => {
  const id = await article();
  const html = '<p>Compute 10<sup>24</sup> FLOP; H<sub>2</sub>O.</p><pre><code class="language-python">print(2 ** 3)\n</code></pre>';
  await sql`UPDATE articles SET language = 'zh', body_html = ${html} WHERE id = ${id}`;
  await publishArticle(id, released());
  const response = await get(`/items/${id}/markdown`);
  const $ = cheerio.load(marked.parse(response.body, { async: false, gfm: true }));
  assert.equal($('sup').text(), '24');
  assert.equal($('sub').text(), '2');
  assert.equal($('pre code').attr('class'), 'language-python');
  assert.equal($('pre code').text(), 'print(2 ** 3)\n');
  await sql`UPDATE sources SET site_fulltext = false WHERE id = ${SOURCE}`;
  await publishArticle(id, released());
  const limited = await get(`/items/${id}/markdown`);
  assert.equal(limited.status, 200);
  assert.ok(limited.body.includes('SUMMARY-'));
  assert.ok(!limited.body.includes('FLOP') && !limited.body.includes('print(2'));
  await sql`UPDATE sources SET site_fulltext = true WHERE id = ${SOURCE}`;
});

test("site reading sends one language while exports retain both, including after withdrawal", async () => {
  const id = await article();
  await sql`UPDATE articles SET language = 'en', body_html = '<h2>Original heading</h2><p>Original full body</p>' WHERE id = ${id}`;
  await sql`INSERT INTO translations (article_id, revision, body_html, body_text, origin) VALUES (${id}, 1, '<h2>译文标题</h2><p>中文完整正文</p>', '中文完整正文', 'source')`;
  await publishArticle(id, released());
  const normal = JSON.parse((await get(`/api/site/items/${id}`)).body);
  const original = JSON.parse((await get(`/api/site/items/${id}/original`)).body);
  assert.equal(normal.bodyLanguage, 'zh');
  assert.equal(normal.hasTranslation, true);
  assert.equal(normal.body.original, null);
  assert.ok(normal.body.zh.includes('中文完整正文'));
  assert.equal(normal.outline[0].text, '译文标题');
  assert.equal(original.bodyLanguage, 'original');
  assert.equal(original.body.zh, null);
  assert.ok(original.body.original.includes('Original full body'));
  assert.equal(original.outline[0].text, 'Original heading');
  const md = (await get(`/items/${id}/markdown`)).body;
  assert.ok(md.includes('Original full body') && md.includes('中文完整正文'));
  await setVisibility(id, { visibility: 'withdrawn', reason: 'test', version: 0 }, 'test');
  assert.equal((await get(`/api/site/items/${id}/original`)).status, 404);
});

test("revoking a source's licence takes its articles off every exit", async () => {
  const id = await article();
  await publishArticle(id, released());
  const story = await storyFor(id);
  assert.equal((await get(`/api/site/items/${id}`)).status, 200);
  assert.equal((await get(`/api/site/stories/${story}`)).status, 200);
  assert.ok((await get("/feed/full.xml")).body.includes(`FULLTEXT-${T}`), "full feed carries the body before");
  assert.ok((await get("/api/v1/items")).body.includes(id), "v1 lists the item before");

  const [source] = await sql<{ updated_at: Date }[]>`SELECT updated_at FROM sources WHERE id = ${SOURCE}`;
  const patch = { participation_mode: "isolated", site_fulltext: false, syndicate_fulltext: false };
  await updateSource(SOURCE, { patch, version: source!.updated_at.toISOString(), reason: "test" }, "test");
  const [queued] = await sql<{ value: { status: string } }[]>`SELECT value FROM settings WHERE key = ${`republish.source:${SOURCE}`}`;
  assert.equal(queued?.value.status, "queued", "the admin change queues a background republish");

  const result = await republishSource(SOURCE); // what the queued job runs
  assert.ok(result.reduced >= 1);
  assert.equal((await get(`/api/site/items/${id}`)).status, 404);
  assert.equal((await get(`/items/${id}/markdown`)).status, 404);
  assert.equal((await get(`/api/site/stories/${story}`)).status, 404, "the story drops an isolated source's last report");
  assert.equal((await get(`/api/v1/stories/${story}`)).status, 404);
  assert.ok(!(await get("/feed/full.xml")).body.includes(`FULLTEXT-${T}`), "full feed drops the body");
  assert.ok(!(await get("/api/v1/items")).body.includes(id), "v1 drops the item");

  await sql`UPDATE sources SET participation_mode = 'editorial', site_fulltext = true, syndicate_fulltext = true WHERE id = ${SOURCE}`;
});

// Losing redistribution permission must remove the RSS body without also withdrawing the item or
// its licensed website body. Revoking all three source permissions at once cannot exercise this case.
test("revoking only redistribution keeps the website body and removes it from full RSS", async () => {
  const id = await article();
  await sql`UPDATE articles SET grouping_status = 'complete' WHERE id = ${id}`;
  await publishArticle(id, released());
  const feedItem = async () => (await get("/feed/full.xml")).body.split("<item>").find((item) => item.includes(`<guid isPermaLink="false">${id}</guid>`));
  assert.ok((await feedItem())?.includes(`FULLTEXT-${T}`));

  const [source] = await sql<{ updated_at: Date }[]>`SELECT updated_at FROM sources WHERE id = ${SOURCE}`;
  try {
    await updateSource(SOURCE, { patch: { syndicate_fulltext: false }, version: source!.updated_at.toISOString(), reason: "test" }, "test");
    await republishSource(SOURCE);
    const item = await feedItem();
    assert.ok(item, "the article remains in RSS");
    assert.ok(!item.includes(`FULLTEXT-${T}`), "RSS no longer carries the body");
    assert.ok(!item.includes("<content:encoded>"));
    const detail = await get(`/api/site/items/${id}`);
    assert.equal(detail.status, 200);
    assert.ok(detail.body.includes(`FULLTEXT-${T}`), "the website retains its separate full-text permission");
  } finally {
    await sql`UPDATE sources SET syndicate_fulltext = true WHERE id = ${SOURCE}`;
  }
});

test("a withdrawn item leaves every report exit", async () => {
  const id = await article();
  await publishArticle(id, released());
  const content = {
    sections: [{ label: "模型", items: [{ itemId: id, title: `LEAD-${T}`, summary: `QUOTED-${T}`, sourceUrl: `https://example.com/original-${T}`, sourceName: "Test" }] }],
    flashes: [],
  };
  await sql`INSERT INTO reports (kind, key, window_start, window_end, content, generated_at)
            VALUES ('daily', ${REPORT_KEY}, now() - interval '1 day', now(), ${sql.json(content as never)}, now())
            ON CONFLICT (kind, key) DO UPDATE SET content = EXCLUDED.content`;
  assert.ok((await get(`/api/v1/dailies/${REPORT_KEY}`)).body.includes(`QUOTED-${T}`), "the report quotes the item before");

  await setVisibility(id, { visibility: "withdrawn", reason: "test", version: 0 }, "test");
  const reports = [`/api/v1/dailies/${REPORT_KEY}`, `/api/site/reports/daily/${REPORT_KEY}`, `/api/v1/agent/daily/${REPORT_KEY}`, "/api/v1/agent/daily"];
  for (const url of reports) {
    const res = await get(url);
    assert.equal(res.status, 200, url);
    assert.ok(!res.body.includes(`QUOTED-${T}`) && !res.body.includes(`original-${T}`), `${url} still quotes the withdrawn item`);
  }
  const list = await get("/api/v1/dailies");
  assert.ok(list.body.includes(REPORT_KEY), "/api/v1/dailies lists the report");
  assert.ok(!list.body.includes(`LEAD-${T}`), "/api/v1/dailies headlines the withdrawn title");
});

test("story changes refresh share images and a withdrawal takes down only the stories citing it", async () => {
  const id = await article();
  await publishArticle(id, released());
  const stories = [await storyFor(id), await storyFor(id, "mention")];
  const other = await article();
  await publishArticle(other, released());
  const unrelated = await storyFor(other);
  const imageUrl = `/og/stories/${stories[0]}.png`;
  const image = await app.inject({ method: "GET", url: imageUrl });
  assert.equal(image.statusCode, 200);
  assert.equal(image.headers["content-type"], "image/png");
  const cachedImage = await app.inject({ method: "GET", url: imageUrl, headers: { "if-none-match": String(image.headers.etag) } });
  assert.equal(cachedImage.statusCode, 304);
  for (const response of [image, cachedImage]) {
    assert.equal(response.headers["cache-control"], "public, max-age=300, s-maxage=3600, must-revalidate");
  }
  await sql`UPDATE stories SET title = 'Corrected event identity' WHERE public_id = ${stories[0]!}`;
  const corrected = await app.inject({ method: "GET", url: imageUrl, headers: { "if-none-match": String(image.headers.etag) } });
  assert.equal(corrected.statusCode, 200);
  assert.notEqual(corrected.headers.etag, image.headers.etag, "the earlier image validator cannot retain a corrected title");
  assert.notDeepEqual(corrected.rawPayload, image.rawPayload);
  for (const [index, story] of stories.entries()) {
    for (const prefix of ["/api/site/stories/", "/api/v1/stories/", "/api/v1/agent/stories/"]) {
      const response = await get(`${prefix}${story}`);
      assert.equal(response.status, index === 0 ? 200 : 404, "mention-only links do not make a factual public event");
      if (index === 0) assert.ok(response.body.includes(id));
    }
  }

  await setVisibility(id, { visibility: "withdrawn", reason: "test", version: 0 }, "test");
  assert.equal((await get(imageUrl, { "if-none-match": String(corrected.headers.etag) })).status, 404, "the old image validator cannot bypass withdrawal");
  for (const story of stories) {
    assert.equal((await get(`/api/site/stories/${story}`)).status, 404);
    assert.equal((await get(`/api/v1/stories/${story}`)).status, 404);
    assert.equal((await get(`/api/v1/agent/stories/${story}?limit=3`)).status, 404);
  }
  assert.equal((await get(`/api/site/stories/${unrelated}`)).status, 200);
});

test("a withdrawn item leaves the hot board and the hot APIs at once, not at the next ranking", async () => {
  const publicId = randomUUID();
  const [story] = await sql<{ id: number }[]>`
    INSERT INTO stories (public_id, title, first_report_at, latest_at) VALUES (${publicId}, ${`HOT-${T}`}, now() - interval '2 hours', now()) RETURNING id`;
  const [fact] = await sql<{ id: number }[]>`INSERT INTO facts (public_id, story_id, title) VALUES (${`fact-${T}`}, ${story!.id}, ${`HOT-${T}`}) RETURNING id`;
  // Two independent participants (heat counts sources, not reports).
  const second = `${SOURCE}-hot-b`;
  await sql`INSERT INTO sources (id, name, kind, tier, participation_mode, next_fetch_at) VALUES (${second}, 'Test publication B', 'rss', 'T1', 'editorial', '2100-01-01')`;
  for (const [i, id] of [await article(), await article()].entries()) {
    if (i) await sql`UPDATE articles SET source_id = ${second} WHERE id = ${id}`;
    await sql`INSERT INTO fact_articles (fact_id, article_id, role) VALUES (${fact!.id}, ${id}, 'report')`;
    await sql`INSERT INTO story_signals (story_id, article_id, participant_key, source_id, kind, observed_at)
              VALUES (${story!.id}, ${id}, ${`participant-${id}`}, ${i ? second : SOURCE}, 'editorial', now() - interval '1 hour')`;
    await publishArticle(id, released());
  }
  await computeHotRanking();
  const rep = (await latestHotRanking())!.entries.find((e) => e.storyId === story!.id)?.representativeItemId;
  assert.ok(rep, "the story is on the board with a representative item");
  // The machine exits name the item; the hot board names the event it stands for.
  const exits = ["/api/v1/hot-topics", "/api/v1/agent/hot?limit=3"];
  for (const url of exits) assert.ok((await get(url)).body.includes(rep!), `${url} shows the item before`);
  assert.ok((await get("/api/site/hot")).body.includes(publicId), "/api/site/hot shows the event before");

  await setVisibility(rep!, { visibility: "withdrawn", reason: "test", version: 0 }, "test");
  for (const url of exits) assert.ok(!(await get(url)).body.includes(rep!), `${url} still shows the withdrawn item`);
  assert.ok(!(await get("/api/site/hot")).body.includes(publicId), "/api/site/hot still shows the event of the withdrawn item");
});

test("item pages follow one rule: unsummarised editorial items keep one, hot_signal items have none", async () => {
  const SIGNAL = `${SOURCE}-signal`;
  await sql`INSERT INTO sources (id, name, kind, tier, participation_mode, site_fulltext, syndicate_fulltext, next_fetch_at)
            VALUES (${SIGNAL}, 'Test signal', 'rss', 'T1', 'hot_signal', true, false, '2100-01-01')`;
  const material = (sourceId: string, name: string) =>
    upsertMaterial({ sourceId, url: `https://example.com/${T}-${name}`, title: `${name} ${T}`, bodyText: BODY, bodyHtml: `<p>${BODY}</p>`, bodyStatus: "ok", via: "fetch", publishedAt: new Date(Date.now() - 60_000) });
  // An editorial item the model never summarised, and a hot_signal item carrying an imported summary.
  const { articleId: plain } = await material(SOURCE, "plain");
  await publishArticle(plain);
  const { articleId: signal } = await material(SIGNAL, "signal");
  await sql`INSERT INTO analyses (article_id, input_revision, origin, relevance, category, title_zh, summary_zh, score, selected)
            VALUES (${signal}, 1, 'replay', 'pass', 'industry', ${`信号-${T}`}, ${`SIGNAL-SUMMARY-${T}`}, 80, false)`;
  await publishArticle(signal);

  const page = await get(`/api/site/items/${plain}`);
  assert.equal(page.status, 200, "an unsummarised editorial item keeps its page");
  const detail = JSON.parse(page.body) as { summary: string | null; indexable: boolean; markdownAvailable: boolean };
  assert.deepEqual([detail.summary, detail.indexable, detail.markdownAvailable], [null, false, true], "noindex, with its body for export");
  assert.equal((await get(`/items/${plain}/markdown`)).status, 200);
  assert.equal((await get(`/api/site/items/${signal}`)).status, 404, "hot_signal material has no page");
  assert.equal((await get(`/items/${signal}/markdown`)).status, 404);

  const publicId = randomUUID();
  const [story] = await sql<{ id: number }[]>`INSERT INTO stories (public_id, title, first_report_at, latest_at) VALUES (${publicId}, ${`事件-${T}`}, now(), now()) RETURNING id`;
  const [fact] = await sql<{ id: number }[]>`INSERT INTO facts (public_id, story_id, title) VALUES (${`f-${T}`}, ${story!.id}, ${`事实-${T}`}) RETURNING id`;
  await sql`INSERT INTO fact_articles (fact_id, article_id, role) VALUES (${fact!.id}, ${plain}, 'report'), (${fact!.id}, ${signal}, 'report')`;
  const storyPage = await get(`/api/site/stories/${publicId}`);
  assert.equal(storyPage.status, 200, "a story whose only page is unsummarised still has a page");
  assert.ok(storyPage.body.includes(plain), "it lists the unsummarised editorial report");
  assert.ok(!storyPage.body.includes(signal) && !storyPage.body.includes(`SIGNAL-SUMMARY-${T}`), "and not the hot_signal one");
});

test("v1 story matches the website's content and fallback ordering", async () => {
  const first = await article();
  const second = await article();
  await publishArticle(first, released());
  await publishArticle(second, released());
  const publicId = await storyFor(first);
  const [story] = await sql<{ id: number }[]>`SELECT id FROM stories WHERE public_id = ${publicId}`;
  const [fact] = await sql<{ id: number }[]>`INSERT INTO facts (public_id, story_id, title)
    VALUES (${`v1-development-${T}`}, ${story!.id}, 'Latest development fallback') RETURNING id`;
  await sql`INSERT INTO fact_articles (fact_id, article_id, role) VALUES (${fact!.id}, ${second}, 'report')`;
  await sql`UPDATE publications SET published_at = now() - interval '1 hour' WHERE article_id = ${first}`;
  await sql`UPDATE stories SET first_report_at = NULL, latest_at = NULL WHERE id = ${story!.id}`;
  const site = JSON.parse((await get(`/api/site/stories/${publicId}`)).body);
  const v1 = JSON.parse((await get(`/api/v1/stories/${publicId}`)).body).story;
  assert.deepEqual({ publicId: v1.publicId, title: v1.title, sourceCount: v1.sourceCount, reportCount: v1.reportCount,
    firstReportAt: v1.firstReportAt, latestAt: v1.latestAt, digest: v1.digest, digestUpdatedAt: v1.digestUpdatedAt },
  { publicId: site.publicId, title: site.title, sourceCount: site.sourceCount, reportCount: site.reportCount,
    firstReportAt: site.firstReportAt, latestAt: site.latestAt, digest: site.digest, digestUpdatedAt: site.digestUpdatedAt });
  assert.equal(v1.latest, site.latest);
  assert.equal(site.latestReport.id, second);
  assert.deepEqual(v1.reports.map(({ links: { original: _, ...links }, ...r }: any) => ({ ...r, links })), site.timeline.slice(0, 50).map((r: any) => ({ id: r.id, title: r.title, summary: r.summary,
    source: { id: r.source.id, name: r.source.name, firstParty: r.source.firstParty }, publishedAt: r.publishedAt, links: { aihot: `${config.siteUrl}/items/${r.id}` } })));
});

// An event's public id is kept by search engines and installed clients: once merged, it must lead to the
// event that took it in, through a relative Location that keeps the reader on the domain they asked.
test("a merged event's old public id answers 308 to the surviving event", async () => {
  const id = await article();
  await publishArticle(id, released());
  const current = await storyFor(id);
  const old = randomUUID();
  const [intermediate] = await sql<{ id: number }[]>`INSERT INTO stories (public_id, title, merged_into)
    SELECT ${old}, 'Historical merged story', id FROM stories WHERE public_id = ${current} RETURNING id`;
  const merged = randomUUID();
  await sql`INSERT INTO story_aliases (public_id, story_id) VALUES (${merged}, ${intermediate!.id})`;
  const res = await app.inject({ method: "GET", url: `/api/v1/stories/${merged}` });
  assert.equal(res.statusCode, 308, "a merged public id is a permanent redirect, not a 404");
  assert.equal(res.headers.location, `/api/v1/stories/${current}`, "relative Location to the surviving event");
  const og = await app.inject({ method: "GET", url: `/og/stories/${merged}.png` });
  assert.equal(og.statusCode, 308, "a merged story OG image redirects to the surviving story");
  assert.equal(og.headers.location, `/og/stories/${current}.png`);
  const answer = await get(`/api/v1/agent/stories/${current}`);
  assert.equal(answer.status, 200);
  for (const oldId of [merged, old]) {
    const followed = await get(`/api/v1/agent/stories/${oldId}`);
    assert.equal(followed.status, 200);
    assert.equal(followed.body, answer.body, "the Agent address reads the surviving story directly");
  }
});

test('event neighbors disappear when their last readable evidence is withdrawn', async () => {
  const id = await article();
  const neighborId = await article();
  await publishArticle(id, released());
  await publishArticle(neighborId, released());
  const current = await storyFor(id);
  const neighbor = await storyFor(neighborId);
  await sql`INSERT INTO story_links (story_id, other_id, relation)
    SELECT s.id, n.id, 'related' FROM stories s, stories n WHERE s.public_id = ${current} AND n.public_id = ${neighbor}`;
  const exits = [`/api/site/stories/${current}`, `/api/v1/stories/${current}`, `/api/v1/agent/stories/${current}`];
  for (const url of exits) assert.ok((await get(url)).body.includes(neighbor), 'public neighbor is linked');
  await sql`UPDATE publications SET visibility = 'withdrawn' WHERE article_id = ${neighborId}`;
  assert.equal((await get(`/api/v1/stories/${neighbor}`)).status, 404);
  for (const url of exits) assert.ok(!(await get(url)).body.includes(neighbor), `${url} must not advertise an unreadable neighbor`);
});

test("unchanged republishing preserves freshness, while URL-only changes still reach the projection", async () => {
  const id = await article();
  await publishArticle(id, released());
  const state = async () => (await sql`SELECT updated_at, revision, url FROM publications WHERE article_id = ${id}`)[0]!;
  const before = await state();
  const unchanged = await publishArticle(id);
  assert.equal(unchanged!.changed, false);
  assert.deepEqual({ ...await state() }, { ...before }, "no new freshness timestamp or revision for identical content");

  // Last refreshed a minute ago: the refresh shows even when the VM's clock steps back between the two publications.
  await sql`UPDATE publications SET updated_at = updated_at - interval '1 minute' WHERE article_id = ${id}`;
  const aged = await state();
  const url = `https://example.com/${T}-corrected`;
  await sql`UPDATE articles SET url = ${url} WHERE id = ${id}`;
  const result = await publishArticle(id);
  assert.equal(result!.changed, true, "URL changes are public changes and refresh dependent exits");
  const changed = await state();
  assert.equal(changed.url, url);
  assert.ok(changed.updated_at > aged.updated_at);
  assert.equal(changed.revision, before.revision + 1);
});

test("a cached share-image validator never outlives the selected verdict or a withdrawal", async () => {
  const id = await article();
  await publishArticle(id, released());
  const paths: Array<[string, string]> = [];
  for (const path of [`/og/items/${id}.png`, `/og/posters/${id}.png`]) paths.push([path, String((await app.inject({ method: "GET", url: path })).headers.etag)]);
  await sql`UPDATE publications SET visibility = 'summary-only' WHERE article_id = ${id}`;
  assert.equal((await get(paths[0]![0], { "if-none-match": paths[0]![1] })).status, 200, "summary-only images remove the former selected verdict");
  await sql`UPDATE publications SET visibility = 'withdrawn' WHERE article_id = ${id}`;
  for (const [path, etag] of paths) assert.equal((await get(path, { "if-none-match": etag })).status, 404, "cached ETags never bypass current visibility");
});

// Restricting a selected item to a neutral summary must also remove its selected badge, score,
// classification and story links from the detail and both share-image projections.
test("summary-only detail and sharing keep neutral metadata without a selected verdict", async () => {
  const id = await article();
  await storyFor(id);
  await publishArticle(id, released());
  const before = JSON.parse((await get(`/api/site/items/${id}`)).body);
  assert.equal(before.selected, true);
  assert.ok(before.story);
  await setVisibility(id, { visibility: "summary-only", reason: "neutral summary", version: 0 }, "test");
  for (const suffix of ["", "/original"]) {
    const item = JSON.parse((await get(`/api/site/items/${id}${suffix}`)).body);
    assert.equal(item.title, before.title);
    assert.equal(item.summary, before.summary);
    assert.equal(item.links.original, before.links.original);
    assert.equal(item.selected, false);
    for (const field of ["score", "reason", "category", "story", "body", "x"]) assert.equal(item[field], null, field);
    assert.deepEqual(item.tags, []);
    assert.deepEqual(item.topics, []);
    assert.equal(item.markdownAvailable, false);
  }
  const share = (await loadItemShare(id))!;
  assert.equal(share.selected, false);
  assert.equal(share.score, null);
  assert.equal(share.category, null);
  assert.equal(share.summary, before.summary);
});

test("browsing 全部动态 on every exit leaves out items below the floor, which a search still finds", async () => {
  const source = `${SOURCE}-floor`;
  const at = new Date(Date.now() - 3600_000);
  const floor = SELECTION.browseFloor;
  const scores: Array<[string, number | null]> = [["low", floor - 1], ["edge", floor], ["unscored", null]];
  const id = (name: string) => `${T}-floor-${name}`;
  await sql`INSERT INTO sources (id, name, kind, tier, participation_mode, next_fetch_at) VALUES (${source}, 'Floor fixture', 'rss', 'T2', 'editorial', '2100-01-01')`;
  for (const [name, score] of scores) {
    await sql`INSERT INTO articles (id, source_id, identity_key, url, title, discovered_at, timeline_at, published_at)
      VALUES (${id(name)}, ${source}, ${id(name)}, ${`https://example.org/${id(name)}`}, ${id(name)}, ${at}, ${at}, ${at})`;
    await sql`INSERT INTO publications (article_id, title, summary, source_id, channel, url, discovered_at, timeline_at, published_at, sort_at,
        eligible, selected, visibility, tags, score, search_text)
      VALUES (${id(name)}, ${id(name)}, 'fixture summary', ${source}, 'news', ${`https://example.org/${id(name)}`}, ${at}, ${at}, ${at}, ${at},
        true, false, 'public', ${[`${T}-floor`]}, ${score}, ${id(name)})`;
    await sql`INSERT INTO pool_search (article_id, direct, body) VALUES (${id(name)}, ${id(name)}, '')`;
  }
  const shown = [id("edge"), id("unscored")];
  const ours = (ids: string[]) => ids.filter((i) => i.startsWith(`${T}-floor-`)).sort();
  const now = new Date();

  const pool = JSON.parse((await get(`/api/site/pool?tag=${T}-floor`)).body);
  assert.deepEqual(ours(pool.items.map((i: { id: string }) => i.id)), shown, "网页列表请通过 loadPool 使用 browsedCondition");
  assert.equal(pool.total, shown.length, "web page count");
  const v1 = JSON.parse((await get("/api/v1/items?mode=all&limit=50")).body);
  assert.deepEqual(ours(v1.items.map((i: { id: string }) => i.id)), shown, "公开接口请通过 v1Items 使用 browsedCondition");
  const client = new Client({ name: "publication-test", version: "1.0.0" });
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL("/api/mcp", await listening())));
    const result = await client.callTool({ name: MCP_TOOL_NAMES.latest, arguments: { mode: "all", limit: 30 } });
    assert.equal(result.isError, undefined);
    assert.deepEqual(ours((result.structuredContent as { items: { id: string }[] }).items.map(i => i.id)), shown, "MCP 最新动态请读取 v1Items");
  } finally { await client.close(); }
  const agent = await get("/api/v1/agent/latest?mode=all&limit=30");
  assert.equal(agent.status, 200);
  assert.ok(shown.every(item => agent.body.includes(item)) && !agent.body.includes(id("low")), "Agent 最新动态请读取 v1Items");
  const rss = (await get("/feed/all.xml")).body;
  assert.ok(rss.includes(id("edge")) && rss.includes(id("unscored")) && !rss.includes(id("low")), "全部动态 RSS 请使用 browsedCondition");

  const found = await loadPool({ channel: "all", category: null, tag: `${T}-floor`, q: id("low"), now });
  assert.deepEqual(ours(found.items.map((i) => i.id)), [id("low")], "web search");
  const searched = await v1Items({ mode: "all", window: "24h", by: "timeline", category: null, q: id("low"), limit: 100, cursor: null }, now);
  assert.deepEqual(ours(searched.items.map((i) => i.id)), [id("low")], "v1 search");
});

test("suppressOriginal keeps compliant Chinese copy selected while withholding raw titles, bodies, X posts, search text and raw story evidence", async () => {
  const minuteAgo = new Date(Date.now() - 60_000);
  const rawToken = `RAWSECRET-${T}`;
  const rawBody = `RAWBODY-${T} `.repeat(30);
  const cleanTitle = `合规中文标题-${T}`;
  const cleanSummary = `合规中文摘要-${T}`;

  const { articleId: webId } = await upsertMaterial({
    sourceId: SOURCE,
    url: `https://example.com/${T}-suppress-web`,
    title: `Original ${rawToken}`,
    bodyText: rawBody,
    bodyHtml: `<p>${rawBody}</p>`,
    bodyStatus: "ok",
    via: "fetch",
    publishedAt: minuteAgo,
    discoveredAt: minuteAgo,
  });
  await sql`INSERT INTO analyses (article_id, input_revision, origin, relevance, category, title_zh, summary_zh, reason_zh, score, selected, output)
            VALUES (${webId}, 1, 'rule', 'pass', 'funding', ${`初版标题-${T}`}, ${`初版摘要-${T}`}, '推荐理由', 91, true,
                    ${sql.json({ scope: "single", fact: { subject: "Lab", action: "released", object: "Model", conditions: rawToken, occurredAt: null, title: cleanTitle, evidence: rawToken } })})`;
  await sql`INSERT INTO translations (article_id, lang, revision, title, body_html, body_text, complete, origin)
            VALUES (${webId}, 'zh', 1, ${cleanTitle}, ${`<p>译文 ${rawBody}</p>`}, ${`译文 ${rawBody}`}, true, 'model')`;
  await sql`UPDATE articles SET grouping_status = 'complete' WHERE id = ${webId}`;
  await publishArticle(webId, released());

  const storyPublicId = await storyFor(webId, "report");
  const [storyRow] = await sql<{ id: number }[]>`SELECT id FROM stories WHERE public_id = ${storyPublicId}`;
  await sql`UPDATE facts SET conditions = ${rawToken} WHERE story_id = ${storyRow!.id}`;
  await sql`UPDATE fact_articles SET evidence = ${rawToken} WHERE article_id = ${webId}`;

  await overrideFields(webId, {
    fields: { title: cleanTitle, summary: cleanSummary, suppressOriginal: true },
    reason: "suppress raw material",
    version: 0,
  }, "test");

  const detailZh = JSON.parse((await get(`/api/site/items/${webId}`)).body);
  assert.equal(detailZh.title, cleanTitle);
  assert.equal(detailZh.summary, cleanSummary);
  assert.equal(detailZh.originalTitle, null, "originalTitle withheld on detail");
  assert.equal(detailZh.body, null, "stored translation withheld when suppressOriginal is set");

  const detailOrig = JSON.parse((await get(`/api/site/items/${webId}?view=original`)).body);
  assert.equal(detailOrig.originalTitle, null);
  assert.equal(detailOrig.body, null, "raw original body withheld on original view");

  const md = await get(`/items/${webId}/markdown`);
  assert.equal(md.status, 200);
  assert.ok(md.body.includes(cleanTitle) && md.body.includes(cleanSummary));
  assert.ok(!md.body.includes(rawToken) && !md.body.includes(`RAWBODY-${T}`), "markdown omits original title and body");

  assert.ok((await get("/feed.xml")).body.includes(cleanTitle), "remains in summary RSS");
  const fullRss = (await get("/feed/full.xml")).body;
  assert.ok(fullRss.includes(cleanTitle), "remains in full RSS item list with compliant summary");
  assert.ok(!fullRss.includes(`RAWBODY-${T}`), "withholds body content:encoded from full RSS");

  const v1 = JSON.parse((await get(`/api/v1/items?q=${encodeURIComponent(cleanTitle)}&limit=10`)).body);
  const v1Item = v1.items.find((i: { id: string }) => i.id === webId);
  assert.ok(v1Item, "searchable by compliant Chinese title");
  assert.equal(v1Item.originalTitle, null);
  assert.equal((await loadPool({ channel: "all", category: null, tag: null, q: rawToken })).items.length, 0, "raw original title is removed from search");
  assert.equal((await loadPool({ channel: "all", category: null, tag: null, q: `RAWBODY-${T}` })).items.length, 0, "raw body is removed from search");

  const evidence = await digestReports(sql, [storyRow!.id]);
  const ev = evidence.find((r) => r.title === cleanTitle);
  assert.ok(ev, "story evidence still includes compliant Chinese report");
  assert.equal(ev.evidence, null);
  assert.equal(ev.fact_conditions, null);
  assert.equal(ev.structured_fact, null);

  // X post with raw text, media, and quoted post also withholds its post payload when analysis sets suppressOriginal.
  const xSource = `${SOURCE}-x`;
  await sql`INSERT INTO sources (id, name, kind, tier, participation_mode, next_fetch_at)
            VALUES (${xSource}, 'Test X', 'x_search', 'T1', 'editorial', '2100-01-01')
            ON CONFLICT (id) DO NOTHING`;
  const { articleId: xId } = await upsertMaterial({
    sourceId: xSource,
    url: `https://x.com/example/status/999001`,
    title: `@example: ${rawToken}`,
    bodyText: `Post ${rawToken}`,
    bodyStatus: "pending",
    via: "fetch",
    publishedAt: minuteAgo,
    discoveredAt: minuteAgo,
    xPost: {
      id: "999001",
      text: `Post ${rawToken}`,
      authorHandle: "example",
      authorName: "Example",
      media: [{ kind: "image", url: "https://pbs.twimg.com/media/raw.jpg", width: 800, height: 600 }],
      quoted: { url: "https://x.com/other/status/888001", authorHandle: "other", authorName: "Other", text: `Quoted ${rawToken}` },
    } as never,
  });
  await sql`INSERT INTO analyses (article_id, input_revision, origin, relevance, category, title_zh, summary_zh, reason_zh, score, selected, output)
            VALUES (${xId}, 1, 'model', 'pass', 'policy', ${`X合规标题-${T}`}, ${`X合规摘要-${T}`}, '理由', 88, true,
                    ${sql.json({ suppressOriginal: true })})`;
  await sql`UPDATE articles SET grouping_status = 'complete' WHERE id = ${xId}`;
  await publishArticle(xId, released());

  const xDetail = JSON.parse((await get(`/api/site/items/${xId}`)).body);
  assert.equal(xDetail.title, `X合规标题-${T}`);
  assert.equal(xDetail.x, null, "X post text, media, and quoted post withheld");
  assert.equal(xDetail.body, null, "X post body withheld");
  assert.equal(xDetail.originalTitle, null);
  const xList = await loadPool({ channel: "x", category: null, tag: null, q: `X合规标题-${T}` });
  assert.equal(xList.items.find((i) => i.id === xId)?.x ?? null, null, "X card in pool also withholds post");
});

test("an analysis marked withdrawn publishes directly as withdrawn unless an admin overrides visibility", async () => {
  const minuteAgo = new Date(Date.now() - 60_000);
  const { articleId } = await upsertMaterial({
    sourceId: SOURCE,
    url: `https://example.com/${T}-auto-withdrawn`,
    title: `Blocked ${T}`,
    bodyText: "blocked body",
    bodyHtml: "<p>blocked body</p>",
    bodyStatus: "ok",
    via: "fetch",
    publishedAt: minuteAgo,
    discoveredAt: minuteAgo,
  });
  await sql`INSERT INTO analyses (article_id, input_revision, origin, relevance, title_zh, summary_zh, score, selected, output)
            VALUES (${articleId}, 1, 'model', 'block', '', '', null, false, ${sql.json({ withdrawn: true })})`;
  await publishArticle(articleId, released());

  assert.equal((await get(`/api/site/items/${articleId}`)).status, 404, "detail returns 404 when analysis sets withdrawn");
  const [pub] = await sql<{ visibility: string }[]>`SELECT visibility FROM publications WHERE article_id = ${articleId}`;
  assert.equal(pub!.visibility, "withdrawn");
});

test("mode=selected is refused with a 400 that names mode=all, on the API and the Agent address", async () => {
  for (const url of ["/api/v1/items?mode=selected", "/api/v1/agent/latest?mode=selected"]) {
    const res = await get(url);
    assert.equal(res.status, 400, url);
    assert.match(res.body, /mode/, url);
    assert.match(res.body, /\ball\b/, `${url} points to mode=all`);
  }
});

test("the selected sync is gone: its addresses answer 404 like any unknown v1 path", async () => {
  for (const url of ["/api/v1/selected/snapshot", "/api/v1/selected/snapshot?fields=minimal&limit=10", "/api/v1/selected/changes?cursor=x"]) {
    assert.equal((await get(url)).status, 404, url);
  }
});

test("with only EXCLUDE_MP sources every public exit lists items by default", async () => {
  // This file has its own database. Run last so earlier fixtures cannot mask the one-tier case.
  await sql`TRUNCATE sources CASCADE`;
  const source = `${SOURCE}-exclude-mp`;
  await sql`INSERT INTO sources (id, name, kind, tier, participation_mode, site_fulltext, syndicate_fulltext, next_fetch_at)
            VALUES (${source}, 'Exclude MP fixture', 'rss', 'EXCLUDE_MP', 'editorial', true, true, '2100-01-01')`;
  assert.deepEqual((await sql`SELECT DISTINCT tier FROM sources ORDER BY tier`).map(({ tier }) => tier), ["EXCLUDE_MP"]);
  const minuteAgo = new Date(Date.now() - 60_000);
  const { articleId: id } = await upsertMaterial({
    sourceId: source, url: `https://example.com/${T}-exclude-mp`, title: `Exclude MP ${T}`, bodyText: BODY, bodyHtml: `<p>${BODY}</p>`, bodyStatus: "ok", via: "fetch", publishedAt: minuteAgo, discoveredAt: minuteAgo,
  });
  // No score and no selection verdict: the tier has no threshold, so the scoring model is never asked.
  await sql`INSERT INTO analyses (article_id, input_revision, origin, relevance, category, title_zh, summary_zh)
            VALUES (${id}, 1, 'rule', 'pass', 'funding', ${`全部-${T}`}, ${`EXCLUDE-MP-SUMMARY-${T}`})`;
  await sql`UPDATE articles SET grouping_status = 'complete' WHERE id = ${id}`;
  await publishArticle(id, released());

  for (const url of ["/feed.xml", "/feed/full.xml", "/feed/all.xml", "/feed/category/funding.xml", "/feed/full/category/funding.xml"]) {
    const res = await get(url);
    assert.equal(res.status, 200, url);
    assert.ok(res.body.includes(id), `${url} lists the item`);
  }
  const v1 = await get("/api/v1/items");
  assert.equal(v1.status, 200);
  assert.deepEqual(JSON.parse(v1.body).items.map((i: { id: string }) => i.id), [id], "/api/v1/items lists the item by default");
  const agent = await get("/api/v1/agent/latest");
  assert.equal(agent.status, 200);
  assert.ok(agent.body.includes(id), "Agent latest lists the item by default");
  const client = new Client({ name: "publication-test", version: "1.0.0" });
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL("/api/mcp", await listening())));
    const result = await client.callTool({ name: MCP_TOOL_NAMES.latest, arguments: {} });
    assert.equal(result.isError, undefined);
    assert.deepEqual((result.structuredContent as { items: { id: string }[] }).items.map((i) => i.id), [id], "MCP latest lists the item by default");
  } finally { await client.close(); }
});
