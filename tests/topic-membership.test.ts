// Failure cases: a single-topic count disagrees with the membership list; a null company pattern
// still depends on titles; a title match bypasses required tags; one subject differs from several;
// an original-title or case-insensitive match is lost; a company name matches inside another word;
// withdrawn and unreleased reports enter a list or count, or an unselected listed report (every report on
// this site, docs/adr/0002) is left out of the list while the report count takes it.
import { tag } from "./setup.ts";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { closeDb, sql } from "@aihot/backend/db";
import { findTopic, loadTopicPage, topicMembership } from "@aihot/backend/publication/topics";

after(closeDb);

test("topic lists and report counts share the exact membership predicate", async () => {
  const prefix = `membership-${tag()}`;
  const at = new Date("2026-01-01T00:00:00Z");
  const now = new Date(+at + 1000);
  const cases = [
    { title: "", original: null, tags: ["具身智能"], topics: ["embodied-ai"] },
    { title: "Anthropic 具身智能", original: null, tags: [], topics: [] },
    { title: "", original: null, tags: ["entity:anthropic"], topics: ["anthropic"] },
    { title: "Unrelated", original: null, tags: ["entity:anthropic", "entity:openai"], topics: [] },
    { title: "Unrelated", original: "ANTHROPIC launches a model", tags: ["entity:anthropic", "entity:openai"], topics: ["anthropic"] },
    { title: "NVIDIAN", original: null, tags: ["entity:nvidia", "entity:openai"], topics: [] },
    { title: "发布NVIDIA的新芯片", original: null, tags: ["entity:nvidia", "entity:openai"], topics: ["nvidia"] },
    { title: "Unselected", original: null, tags: ["具身智能", "entity:anthropic"], topics: ["embodied-ai", "anthropic"], selected: false },
    { title: "Withdrawn", original: null, tags: ["具身智能", "entity:anthropic"], topics: ["embodied-ai", "anthropic"], visibility: "withdrawn" },
    { title: "Future", original: null, tags: ["具身智能", "entity:anthropic"], topics: ["embodied-ai", "anthropic"], future: true },
  ];
  await sql`INSERT INTO sources (id, name, kind, tier) VALUES (${prefix}, ${prefix}, 'rss', 'T1')`;
  for (const [i, row] of cases.entries()) {
    const id = `${prefix}-${i}`;
    await sql`INSERT INTO articles (id, source_id, identity_key, url, title, discovered_at, timeline_at)
      VALUES (${id}, ${prefix}, ${id}, ${`https://example.org/${id}`}, ${row.title}, ${at}, ${at})`;
    await sql`INSERT INTO publications (article_id, source_id, title, original_title, url, discovered_at, timeline_at,
      sort_at, visible_after, selected, eligible, visibility, channel, tags)
      VALUES (${id}, ${prefix}, ${row.title}, ${row.original}, ${`https://example.org/${id}`}, ${at}, ${at},
        ${at}, ${row.future ? new Date(+now + 1) : at}, ${row.selected ?? true}, true, ${row.visibility ?? "public"}, 'news', ${row.tags})`;
  }
  const topics = ["anthropic", "nvidia", "embodied-ai"].map(slug => findTopic(slug)!);
  const membership = new Map((await sql<{ id: string; topics: string[] }[]>`
    SELECT p.article_id AS id, ${topicMembership(topics)} AS topics FROM publications p WHERE p.source_id = ${prefix}`)
    .map(row => [row.id, row.topics]));
  for (const [i, row] of cases.entries()) assert.deepEqual(new Set(membership.get(`${prefix}-${i}`)), new Set(row.topics));
  for (const topic of topics) {
    const page = await loadTopicPage(topic.slug, 1, now);
    assert.ok(page);
    const visible = cases.map((row, i) => ({ ...row, id: `${prefix}-${i}` }))
      .filter(row => row.topics.includes(topic.slug) && !row.visibility && !row.future);
    assert.equal(page.topic.reports, visible.length, `${topic.slug} reports`);
    assert.equal(page.topic.total, visible.length, `${topic.slug} news cards`);
    assert.deepEqual(page.items.map(row => row.id).sort(), visible.map(row => row.id).sort(), `${topic.slug} list`);
  }
});
