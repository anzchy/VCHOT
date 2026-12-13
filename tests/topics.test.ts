// Topic pages: which articles a topic takes, and their counts.
// Written before the code, from the ways it can go wrong:
// - a company topic takes an article about another company that only mentions it (several subjects,
//   its name nowhere in the title), or drops one about it whose title names it in English, in another
//   case, next to Chinese text, or only by a product (it is the article's only subject);
// - a Latin name matches inside another word ("Metadata" is not Meta); a headline naming a company
//   that is not a subject of the article gets in;
// - a technical-direction topic stops taking its tags;
// - withdrawn or not yet released articles appear in a list or a count;
// - an article or story page names a topic its reports do not belong to;
// - an article page cannot tell which of its tags are a topic's own, so they link to filtered lists;
// - a topic without content has no page, or an unknown slug or a page past the end has one;
// - a topic lists only selected reports, while this site selects none (docs/adr/0002): every topic page
//   says it has reports and shows none, so lists, counts and pages must read what 全部动态 shows;
// - the directory and the page disagree on a topic's count, last 30 days or newest report, or the count
//   of news cards is confused with the count of reports behind them.
import { fact, mediaSource as MEDIA, officialSource as OFFICIAL, report, story, topicTag as T } from "./topic-fixtures.ts";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { closeDb, sql } from "@aihot/backend/db";
import { stopBoss } from "@aihot/backend/jobs/queue";
import { TOPICS, loadTopicPage, listTopicSummaries, topicsOfStory } from "@aihot/backend/publication/topics";
import { buildApp } from "../apps/api/src/app.ts";

const app = await buildApp();

before(async () => {
  await sql`INSERT INTO sources (id, name, kind, tier, participation_mode, next_fetch_at) VALUES
    (${OFFICIAL}, 'Official', 'rss', 'T1', 'editorial', '2100-01-01'),
    (${MEDIA}, 'Media', 'rss', 'T2', 'editorial', '2100-01-01')`;
});
after(async () => {
  await app.close();
  await stopBoss();
  await closeDb();
});

const hoursAgo = (h: number) => new Date(Date.now() - h * 3600_000);
const ids = (items: Array<{ id: string }>) => items.map((i) => i.id);
const page = async (slug: string, p = 1) => {
  const data = await loadTopicPage(slug, p, new Date());
  assert.ok(data, `${slug} page ${p}`);
  return data;
};
/** Every article of a topic, over all its pages. */
async function members(slug: string): Promise<string[]> {
  const first = await page(slug);
  const out = ids(first.items);
  for (let p = 2; p <= first.pageCount; p++) out.push(...ids((await page(slug, p)).items));
  return out;
}

test("a company topic takes the articles about it, not the ones that only mention it", async () => {
  const about = await report({ at: hoursAgo(30), title: `Claude Code 推出插件 ${T}`, subjects: ["anthropic"] });
  const product = await report({ at: hoursAgo(31), title: `Sonnet 新版上线 ${T}`, subjects: ["anthropic"] });
  const english = await report({ at: hoursAgo(32), title: `新融资 ${T}`, originalTitle: `Anthropic launches a model ${T}`, subjects: ["anthropic", "openai"] });
  const subpoena = await report({ at: hoursAgo(33), title: `加州检察长向 OpenAI 发出传票 ${T}`, subjects: ["openai", "anthropic", "deepseek"] });
  const lowerCase = await report({ at: hoursAgo(34), title: `openai 公布新的安全框架 ${T}`, subjects: ["openai", "anthropic"] });
  const pact = await report({ at: hoursAgo(35), title: `二十余家科技公司签署安全协议 ${T}`, subjects: ["openai", "anthropic", "nvidia"] });
  const metadata = await report({ at: hoursAgo(36), title: `NVIDIAN 标准发布，OpenAI 参与 ${T}`, subjects: ["nvidia", "openai"] });
  const adjacent = await report({ at: hoursAgo(37), title: `发布NVIDIA的新芯片 ${T}`, subjects: ["nvidia", "openai"] });
  const headline = await report({ at: hoursAgo(38), title: `Anthropic 被一篇盘点提到 ${T}`, subjects: ["nvidia"] });
  const agent = await report({ at: hoursAgo(39), title: `具身智能大脑发布 ${T}`, tags: ["具身智能"] });

  const anthropic = await members("anthropic");
  for (const id of [about, product, english]) assert.ok(anthropic.includes(id), "about Anthropic");
  for (const id of [subpoena, lowerCase, pact, headline]) assert.ok(!anthropic.includes(id), "only mentions Anthropic");
  const openai = await members("openai");
  for (const id of [subpoena, lowerCase, metadata]) assert.ok(openai.includes(id), "about OpenAI");
  for (const id of [english, pact]) assert.ok(!openai.includes(id), "only mentions OpenAI");
  const nvidia = await members("nvidia");
  assert.ok(nvidia.includes(adjacent), "NVIDIA next to Chinese text");
  assert.ok(!nvidia.includes(metadata), "NVIDIAN is not NVIDIA");
  assert.ok((await members("embodied-ai")).includes(agent), "a technical direction takes its tag");

  // The article page names the topics it belongs to.
  const topicsOf = async (id: string) => {
    const res = await app.inject({ method: "GET", url: `/api/site/items/${id}` });
    return (JSON.parse(res.body) as { topics: Array<{ slug: string }> }).topics.map((t) => t.slug);
  };
  assert.deepEqual(await topicsOf(about), ["anthropic", "funding"]);
  assert.deepEqual(await topicsOf(subpoena), ["openai", "funding"]);
  assert.deepEqual(await topicsOf(pact), ["funding"]);
  assert.deepEqual(await topicsOf(agent), ["embodied-ai", "funding"]);
});

test("an article page says which of its tags are a topic's own", async () => {
  // A direction's or a form's tags, and the tag cards show for a company (its subject tag is never shown).
  const id = await report({ at: hoursAgo(3), title: `Anthropic 开源智能体框架 ${T}`, subjects: ["anthropic", "openai"], tags: ["具身智能", "半导体", "Anthropic", "OpenAI", "框架"] });
  const res = await app.inject({ method: "GET", url: `/api/site/items/${id}` });
  const body = JSON.parse(res.body) as { tags: string[]; tagTopics: Record<string, string>; topics: Array<{ slug: string }> };
  assert.deepEqual(body.tags, ["融资", "具身智能", "半导体", "Anthropic", "OpenAI", "框架"]);
  assert.deepEqual(body.tagTopics, { "融资": "funding", "具身智能": "embodied-ai", "半导体": "semiconductor", Anthropic: "anthropic", OpenAI: "openai" });
  // The company its title does not name is a topic of the tag, not of the article.
  assert.deepEqual(body.topics.map((t) => t.slug), ["anthropic", "semiconductor", "embodied-ai", "funding"]);
});

test("renaming a company topic keeps its old full name usable for search", async () => {
  const id = await report({at: hoursAgo(2), title: `Kimi 新模型上线 ${T}`, subjects: ['kimi'], selected: false});
  for (const query of ['Kimi / 月之暗面', '月之暗面 / Kimi']) {
    const res = await app.inject({method: 'GET', url: `/api/site/pool?q=${encodeURIComponent(query)}`});
    assert.equal(res.statusCode, 200);
    assert.ok(ids(JSON.parse(res.body).items).includes(id), 'full company names must still find subject-tagged reports');
  }
});

test("a story page names the topics of its reports", async () => {
  const launch = await story(`智能体框架 V2 发布 ${T}`);
  await report({ source: OFFICIAL, at: hoursAgo(26), title: `智能体框架 V2 发布 ${T}`, tags: ["具身智能"], fact: await fact(launch.id, "发布 V2") });
  assert.deepEqual(await topicsOfStory(launch.id), [{ slug: "embodied-ai", name: "具身智能" }, { slug: "funding", name: "融资" }]);
});

test("withdrawn articles stay out of lists and counts", async () => {
  const kept = await report({ at: hoursAgo(5), title: `智谱发布新模型 ${T}`, subjects: ["zhipu"] });
  const withdrawn = await report({ at: hoursAgo(4), title: `智谱撤回的消息 ${T}`, subjects: ["zhipu"] });
  await sql`UPDATE publications SET visibility = 'withdrawn' WHERE article_id = ${withdrawn}`;

  const data = await page("zhipu");
  assert.deepEqual(ids(data.items), [kept]);
  assert.deepEqual([data.topic.total, data.topic.reports], [1, 1]);
  const summary = (await listTopicSummaries()).topics.find((t) => t.slug === "zhipu")!;
  assert.equal(summary.latest?.title, `智谱发布新模型 ${T}`, "the index shows the newest public article");
});

test("a fact's reports list once on its topic, under its representative, and count once", async () => {
  const launch = await story(`MiniMax 发布新模型 ${T}`);
  const f = await fact(launch.id, "MiniMax 发布新模型");
  const official = await report({ source: OFFICIAL, at: hoursAgo(8), title: `MiniMax 官方发布新模型 ${T}`, subjects: ["minimax"], fact: f });
  await report({ source: MEDIA, at: hoursAgo(7), title: `MiniMax 新模型发布 ${T}`, subjects: ["minimax"], fact: f });
  const other = await report({ at: hoursAgo(6), title: `MiniMax 另一件事 ${T}`, subjects: ["minimax"] });
  const old = await report({ at: hoursAgo(24 * 40), title: `MiniMax 旧消息 ${T}`, subjects: ["minimax"] });

  const data = await page("minimax");
  assert.deepEqual(ids(data.items), [other, official, old]);
  assert.equal(data.topic.total, 3, "news cards");
  assert.equal(data.topic.reports, 4, "the reports behind them");
  assert.equal(data.topic.recent, 2);
  assert.equal(data.topic.latest?.id, other);
  // The directory says what the page says, read at the same time.
  const at = new Date();
  const [summary, same] = [(await listTopicSummaries(at)).topics.find((t) => t.slug === "minimax")!, (await loadTopicPage("minimax", 1, at))!.topic];
  assert.equal(same.total, 3);
  for (const key of ["total", "reports", "recent", "latest", "indexable"] as const) assert.deepEqual(summary[key], same[key], key);
});

test("a topic shows what 全部动态 shows: unselected and unscored reports, not those under the browse floor", async () => {
  // Production: every source is EXCLUDE_MP, nothing is scored or selected.
  const unscored = await report({ at: hoursAgo(9), title: `Moonshot 发布 Kimi 新版 ${T}`, subjects: ["kimi"], tags: ["半导体"] });
  const selected = await report({ at: hoursAgo(10), title: `Kimi 精选消息 ${T}`, subjects: ["kimi"], score: 80, selected: true });
  const noise = await report({ at: hoursAgo(11), title: `Kimi 低分噪声 ${T}`, subjects: ["kimi"], score: 10 });
  const kimi = await page("kimi");
  assert.ok(ids(kimi.items).includes(unscored), "an unscored, unselected report is listed");
  assert.ok(ids(kimi.items).includes(selected), "a selected report is still listed");
  assert.ok(!ids(kimi.items).includes(noise), "a report under the browse floor is not, as on 全部动态");
  assert.ok(ids((await page("semiconductor")).items).includes(unscored), "a direction takes its tag");
  const pool = await app.inject({ method: "GET", url: "/api/site/pool?tag=" + encodeURIComponent("半导体") });
  assert.ok(ids(JSON.parse(pool.body).items).includes(unscored), "the same report is on 全部动态");
  assert.ok(kimi.topic.total >= 2 && kimi.topic.reports >= kimi.topic.total);
});

test("the funding topic leads to the funding rounds table", async () => {
  assert.deepEqual((await page("funding")).topic.entry, { label: "融资轮次表", path: "/daily" });
  assert.equal((await page("kimi")).topic.entry, null);
});

test("every topic has a page; unknown topics and pages past the end have none", async () => {
  const empty = await page("hydrogen-storage");
  assert.equal(empty.topic.indexable, false, "a topic without content is not indexed");
  assert.deepEqual(empty.items, []);
  assert.deepEqual([empty.topic.total, empty.topic.reports, empty.topic.recent, empty.topic.latest, empty.pageCount], [0, 0, 0, null, 1]);
  assert.equal(await loadTopicPage("not-a-topic", 1, new Date()), null);
  assert.equal(await loadTopicPage("hydrogen-storage", 2, new Date()), null);
  const index = await app.inject({ method: "GET", url: "/api/site/topics" });
  const body = JSON.parse(index.body) as { groups: Array<{ key: string }>; topics: Array<{ slug: string }> };
  assert.deepEqual(body.groups.map((g) => g.key), ["company", "field", "genre"]);
  assert.deepEqual(body.topics.map((t) => t.slug).sort(), TOPICS.map((t) => t.slug).sort(), "the index lists every topic");
});
