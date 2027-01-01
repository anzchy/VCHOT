// The landscape module as the site installs it: its data answers previewers only (issue #106), and the worker refreshes
// its matches when the fundings or the rosters change, and nightly (issue #99).
import "../../../tests/setup.ts";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { upsertMaterial } from "@aihot/backend/content/materials";
import { closeDb, sql } from "@aihot/backend/db";
import { getBoss, stopBoss, workModuleQueues } from "@aihot/backend/jobs/queue";
import { defineServerModule, installModules } from "@aihot/backend/modules";
import { publishArticle } from "@aihot/backend/publication/publish";
import { SERVER_MODULES } from "@aihot/site/modules/server";
import { buildApp } from "../../../apps/api/src/app.ts";
import { registerSchedules } from "../../../apps/worker/src/schedules.ts";
import { pollFor } from "../../../tests/poll.ts";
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

const QUEUE = "landscape.refresh";
const waiting = async () => (await sql`SELECT 1 FROM pgboss.job WHERE name = ${QUEUE} AND state = 'created'`).length;
const runSchedule = (name: string) => SERVER_MODULES.find((m) => m.name === "landscape")!.schedules!.find((schedule) => schedule.name === name)!.run();
const lastRun = async () => (await sql<{ detail: Record<string, unknown> }[]>`SELECT detail FROM job_runs WHERE job = ${QUEUE} AND status = 'ok' ORDER BY id DESC LIMIT 1`)[0]?.detail;

test("a committed funding rebuild has the worker confirm the fundings of the site's rosters", async (t) => {
  const [landscape] = loadRosters();
  const listed = landscape!.companies[0]!;
  const report = async (title: string) => {
    const { articleId } = await upsertMaterial({
      sourceId: "test-landscape-refresh", url: `https://example.test/landscape-refresh/${encodeURIComponent(title)}`, title,
      bodyText: "虚构正文", bodyStatus: "ok", via: "fetch", publishedAt: new Date("2025-07-01T01:00:00Z"), discoveredAt: new Date("2025-07-01T01:00:00Z"),
    });
    await sql`INSERT INTO analyses (article_id, input_revision, origin, relevance, category, title_zh, summary_zh, tags, score, selected)
              VALUES (${articleId}, 1, 'rule', 'pass', 'funding', ${title}, '虚构摘要', ${[landscape!.sectors[0]!]}, 60, false)`;
    await publishArticle(articleId);
    return articleId;
  };
  await sql`INSERT INTO sources (id, name, kind, tier, participation_mode, next_fetch_at)
            VALUES ('test-landscape-refresh', '虚构图谱信源', 'rss', 'T2', 'editorial', '2100-01-01')`;
  const confirmed = await report(`${listed.shortName}完成数千万元A轮融资`);
  const unlisted = await report("虚构未收录机器人完成数千万元天使轮融资");
  await rebuildFundingRounds();

  const boss = await getBoss();
  await registerSchedules(boss);
  await workModuleQueues(boss);
  t.after(() => boss.offWork(QUEUE, { wait: true }));
  const detail = await pollFor(async () => await lastRun() ?? null, "the worker's refresh", 12_000);
  assert.deepEqual(detail.landscapes, { [landscape!.slug]: { fundings: 2, confirmed: 1 } }, "the run says how many are still unconfirmed");
  const placed = (await readLandscapeFundings(landscape!)).map((funding) => [funding.primaryArticleId, funding.match?.companyId]);
  assert.deepEqual(new Map(placed as [string, string][]), new Map([[confirmed, listed.id], [unlisted, undefined]] as [string, string][]));
  const schedules = (await boss.getSchedules()).map((schedule) => schedule.name).filter((name) => name.includes("landscape")).sort();
  assert.deepEqual(schedules, ["cron.landscape.refresh-daily", "cron.landscape.roster-check"]);
});

test("rosters other than the last refresh's are refreshed soon after the worker starts with them, and the same ones are not", async () => {
  const check = async () => {
    await runSchedule("landscape.roster-check");
    return waiting();
  };
  const refresh = () => SERVER_MODULES.find((m) => m.name === "landscape")!.queues![0]!.run([]);
  const taken = async () => { await sql`DELETE FROM pgboss.job WHERE name = ${QUEUE}`; };
  await refresh();
  assert.equal(await check(), 0);
  await sql`INSERT INTO job_runs (job, status, finished_at, detail) VALUES (${QUEUE}, 'ok', now(), '{"rosters": "of an earlier release"}')`;
  assert.equal(await check(), 1);
  assert.equal(await check(), 1, "one waiting refresh is enough");
  await taken();
  await sql`INSERT INTO job_runs (job, status, finished_at, error) VALUES (${QUEUE}, 'failed', now(), 'stopped')`;
  assert.equal(await check(), 1, "a refresh that failed has not taken the rosters in");
  await taken();
  await refresh();
  await sql`INSERT INTO job_runs (job, status, finished_at, error) VALUES (${QUEUE}, 'failed', now(), 'stopped')`;
  assert.equal(await check(), 0, "a later failure is the queue's to retry: these rosters are in");
  await sql`DELETE FROM job_runs WHERE job = ${QUEUE}`;
  assert.equal(await check(), 1, "the first release with a landscape");
  await taken();
});
