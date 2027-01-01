// Invented listed companies and reports of fundings for the landscape's database tests.
import { tag } from "../../../tests/setup.ts";
import type { TestContext } from "node:test";
import { upsertMaterial } from "@aihot/backend/content/materials";
import { sql } from "@aihot/backend/db";
import { publishArticle } from "@aihot/backend/publication/publish";
import type { RosterCompany } from "../backend/roster.ts";

/** The time in every test that has a `reporter`: 12:00 on 2026-12-13 in Beijing. */
export const NOW = new Date("2026-12-13T04:00:00Z");

export const company = (id: string, shortName: string, more: Partial<RosterCompany> = {}): RosterCompany => ({
  id, shortName, fullName: null, aliases: [], primary: "body", related: [], website: null, sources: [`https://news.example/${id}`], reviewedOn: "2026-12-01", ...more,
});

/** A source of its own, with its reports of fundings; the next test does not see them. */
export async function reporter(t: TestContext) {
  t.mock.timers.enable({ apis: ["Date"], now: NOW });
  const T = tag();
  const source = `test-landscape-${T}`;
  await sql`INSERT INTO sources (id, name, kind, tier, participation_mode, next_fetch_at)
            VALUES (${source}, '虚构图谱信源', 'rss', 'T2', 'editorial', '2100-01-01')`;
  t.after(async () => { await sql`UPDATE sources SET participation_mode = 'isolated' WHERE id = ${source}`; });
  let n = 0;
  return async (title: string, { day = "2026-12-10", sectors = ["具身智能"] } = {}) => {
    const at = new Date(`${day}T02:0${n}:00Z`);
    const { articleId } = await upsertMaterial({
      sourceId: source, url: `https://example.com/landscape-${T}-${n++}`, title,
      bodyText: "正文", bodyStatus: "ok", via: "fetch", publishedAt: at, discoveredAt: at,
    });
    await sql`INSERT INTO analyses (article_id, input_revision, origin, relevance, category, title_zh, summary_zh, tags, score, selected)
              VALUES (${articleId}, 1, 'rule', 'pass', 'funding', ${title}, '虚构摘要', ${sectors}, 60, false)`;
    await publishArticle(articleId);
    return articleId;
  };
}
