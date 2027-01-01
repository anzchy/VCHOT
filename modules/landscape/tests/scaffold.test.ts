// The landscape module as the site installs it: its data answers previewers only (issue #106), the site's rosters are
// matched as they are read, and the worker clears what the stored matches had it do (issue #100).
import "../../../tests/setup.ts";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { upsertMaterial } from "@aihot/backend/content/materials";
import { closeDb, sql } from "@aihot/backend/db";
import { registerMediaJobs } from "@aihot/backend/jobs/media";
import { getBoss, stopBoss } from "@aihot/backend/jobs/queue";
import { defineServerModule, installModules } from "@aihot/backend/modules";
import { publishArticle } from "@aihot/backend/publication/publish";
import { SERVER_MODULES } from "@aihot/site/modules/server";
import { buildApp } from "../../../apps/api/src/app.ts";
import { registerSchedules } from "../../../apps/worker/src/schedules.ts";
import { rebuildFundingRounds } from "../../funding/backend/rounds.ts";
import { readLandscapeFundings } from "../backend/matches.ts";
import { loadRosters } from "../backend/roster.ts";

const PREVIEWER = "landscape-previewer=yes";
installModules([...SERVER_MODULES, defineServerModule({ name: "previewers", preview: async (cookie) => cookie === PREVIEWER ? { name: "Previewer", actor: "test:previewer" } : null })]);
const app = await buildApp();
after(async () => { await app.close(); await stopBoss(); await closeDb(); });

test("the landscapes answer previewers and refuse anonymous readers", async () => {
  const roster = loadRosters()[0]!;
  for (const url of ["/api/landscape", `/api/landscape/${roster.slug}`, "/api/landscape/no-such-landscape"]) {
    const denied = await app.inject(url);
    assert.equal(denied.statusCode, 401, url);
    assert.ok(!denied.body.includes(roster.name), url);
  }
  const answer = await app.inject({ url: "/api/landscape", headers: { cookie: PREVIEWER } });
  assert.equal(answer.statusCode, 200);
  assert.deepEqual(answer.json(), { landscapes: [{ slug: roster.slug, name: roster.name, asOf: roster.version, companies: roster.companies.length }] });
  assert.equal(answer.headers["cache-control"], "private, no-cache");
});

test("a rebuilt funding is confirmed for the site's listed company at the next read", async () => {
  const [landscape] = loadRosters();
  const listed = landscape!.companies[0]!;
  const report = async (title: string) => {
    const { articleId } = await upsertMaterial({
      sourceId: "test-landscape-site", url: `https://example.test/landscape-site/${encodeURIComponent(title)}`, title,
      bodyText: "虚构正文", bodyStatus: "ok", via: "fetch", publishedAt: new Date("2025-07-01T01:00:00Z"), discoveredAt: new Date("2025-07-01T01:00:00Z"),
    });
    await sql`INSERT INTO analyses (article_id, input_revision, origin, relevance, category, title_zh, summary_zh, tags, score, selected)
              VALUES (${articleId}, 1, 'rule', 'pass', 'funding', ${title}, '虚构摘要', ${[landscape!.sectors[0]!]}, 60, false)`;
    await publishArticle(articleId);
    return articleId;
  };
  await sql`INSERT INTO sources (id, name, kind, tier, participation_mode, next_fetch_at)
            VALUES ('test-landscape-site', '虚构图谱信源', 'rss', 'T2', 'editorial', '2100-01-01')`;
  const confirmed = await report(`${listed.shortName}完成数千万元A轮融资`);
  const unlisted = await report("虚构未收录机器人完成数千万元天使轮融资");
  await rebuildFundingRounds();
  const placed = (await readLandscapeFundings(landscape!)).map((funding) => [funding.primaryArticleId, funding.match?.companyId] as const);
  assert.deepEqual(new Map(placed), new Map([[confirmed, listed.id], [unlisted, undefined]]));
});

test("a worker started on an earlier release's database leaves no landscape queue, timer or waiting job", async () => {
  const boss = await getBoss();
  const timers = ["cron.landscape.roster-check", "cron.landscape.refresh-daily"];
  for (const name of ["landscape.refresh", ...timers]) {
    await boss.createQueue(name);
    await boss.send(name, {}, { startAfter: "2099-01-01" });
  }
  for (const name of timers) await boss.schedule(name, "0 0 1 1 *");

  // As apps/worker/src/main.ts starts them.
  await registerMediaJobs(boss);
  await registerSchedules(boss);
  const left = (items: Array<{ name: string }>) => items.map(({ name }) => name).filter((name) => name.includes("landscape")).sort();
  assert.deepEqual(left(await boss.getQueues()), []);
  assert.deepEqual(left(await boss.getSchedules()), []);
  assert.deepEqual(left(await sql<{ name: string }[]>`SELECT name FROM pgboss.job`), []);
});
