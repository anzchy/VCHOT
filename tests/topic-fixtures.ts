import { randomUUID } from "node:crypto";
import { upsertMaterial } from "@aihot/backend/content/materials";
import { sql } from "@aihot/backend/db";
import { publishArticle } from "@aihot/backend/publication/publish";
import { tag } from "./setup.ts";

export const topicTag = tag();
export const officialSource = `test-topics-official-${topicTag}`;
export const mediaSource = `test-topics-media-${topicTag}`;

let n = 0;
interface Report {
  source?: string;
  at: Date;
  title: string;
  originalTitle?: string;
  subjects?: string[];
  tags?: string[];
  /** Unscored and unselected by default, as every report on this site is (docs/adr/0002). */
  score?: number | null;
  selected?: boolean;
  fact?: number;
  category?: string;
}

/** A published report; `fact` links it to a fact before publishing, as grouping would. */
export async function report(r: Report): Promise<string> {
  n += 1;
  const { articleId } = await upsertMaterial({
    sourceId: r.source ?? mediaSource, url: `https://example.com/topics-${topicTag}-${n}`, title: r.originalTitle ?? r.title, bodyText: "body", bodyHtml: "<p>body</p>", bodyStatus: "ok", via: "fetch", publishedAt: r.at,
  });
  await sql`UPDATE articles SET discovered_at = ${r.at}, timeline_at = ${r.at}, grouped_at = now() WHERE id = ${articleId}`;
  await sql`INSERT INTO analyses (article_id, input_revision, origin, relevance, category, title_zh, summary_zh, score, selected, subjects, tags)
            VALUES (${articleId}, 1, 'rule', 'pass', ${r.category ?? "funding"}, ${r.title}, ${`摘要 ${n}`}, ${r.score ?? null}, ${r.selected ?? false}, ${r.subjects ?? []}, ${[r.category === "policy" ? "政策" : r.category === "ma-ipo" ? "并购" : r.category === "fund" ? "募资" : r.category === "industry" ? "技术突破" : r.category === "opinion" ? "研报观点" : "融资", ...(r.tags ?? [])]})`;
  if (r.fact) await sql`INSERT INTO fact_articles (fact_id, article_id, role) VALUES (${r.fact}, ${articleId}, 'report')`;
  await publishArticle(articleId, { releasedAt: new Date(r.at.getTime() + 60_000) });
  return articleId;
}

/** Reports used by withdrawal and correction scenarios in the topic directory and chronicle. */
export async function withdrawalReports() {
  await sql`INSERT INTO sources (id, name, kind, tier, participation_mode, next_fetch_at) VALUES (${mediaSource}, 'Media', 'rss', 'T2', 'editorial', '2100-01-01')`;
  const publish = (n: number, hoursAgo: number, subject = "minimax") => report({
    at: new Date(Date.now() - hoursAgo * 3600_000), originalTitle: `MiniMax report ${n}`,
    title: `${subject} 消息 ${n}`, subjects: [subject],
  });
  return { older: await publish(1, 3), newer: await publish(2, 1), corrected: await publish(3, 2, "deepseek") };
}

export async function story(title: string): Promise<{ id: number; publicId: string }> {
  const publicId = randomUUID();
  const [s] = await sql<{ id: number }[]>`INSERT INTO stories (public_id, title, first_report_at, latest_at) VALUES (${publicId}, ${title}, now(), now()) RETURNING id`;
  return { id: s!.id, publicId };
}

export async function fact(storyId: number | null, title: string): Promise<number> {
  const [f] = await sql<{ id: number }[]>`INSERT INTO facts (public_id, story_id, title) VALUES (${`f-${topicTag}-${randomUUID()}`}, ${storyId}, ${title}) RETURNING id`;
  return f!.id;
}
