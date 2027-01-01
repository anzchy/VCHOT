// A landscape's confirmed fundings in the worker's table (issue #99, ADR-0004), over the real funding module: what a
// refresh writes, and what is still shown once fundings or rosters change. Companies and reports are invented.
import { tag } from "../../../tests/setup.ts";
import assert from "node:assert/strict";
import { after, before, test, type TestContext } from "node:test";
import { overrideFields, setVisibility } from "@aihot/backend/admin/content";
import { config } from "@aihot/backend/config";
import { upsertMaterial } from "@aihot/backend/content/materials";
import { closeDb, sql } from "@aihot/backend/db";
import { stopBoss } from "@aihot/backend/jobs/queue";
import { installModules } from "@aihot/backend/modules";
import { publishArticle } from "@aihot/backend/publication/publish";
import { buildApp } from "../../../apps/api/src/app.ts";
import { rebuildFundingRounds } from "../../funding/backend/rounds.ts";
import { registerFundingCorrections } from "../../funding/api/corrections.ts";
import funding from "../../funding/server.ts";
import { ADMIN } from "@aihot/site";
import { readLandscapeFundings, refreshMatches } from "../backend/matches.ts";
import type { AddedAlias } from "../backend/matching.ts";
import type { Landscape, RosterCompany } from "../backend/roster.ts";

installModules([funding]);
const app = await buildApp();
if (!ADMIN) registerFundingCorrections(app);
before(() => { config.devAdmin = { displayName: `运营${tag()}` }; });
after(async () => {
  await app.close();
  await stopBoss();
  await closeDb();
});

const NOW = new Date("2026-12-13T04:00:00Z");
const company = (id: string, shortName: string, more: Partial<RosterCompany> = {}): RosterCompany => ({
  id, shortName, fullName: null, aliases: [], primary: "body", related: [], website: null, sources: [`https://news.example/${id}`], reviewedOn: "2026-12-01", ...more,
});
const robots = (...companies: RosterCompany[]): Landscape => ({
  slug: "robots", name: "机器人", version: "2026-12-02", sectors: ["具身智能"],
  segments: [{ id: "body", name: "本体", includes: "整机", excludes: "零部件" }], companies,
});

/** A source of its own, with its reports of `sector` fundings; the next test does not see them. */
async function reporter(t: TestContext) {
  t.mock.timers.enable({ apis: ["Date"], now: NOW });
  const T = tag();
  const source = `test-landscape-${T}`;
  await sql`INSERT INTO sources (id, name, kind, tier, participation_mode, next_fetch_at)
            VALUES (${source}, '虚构图谱信源', 'rss', 'T2', 'editorial', '2100-01-01')`;
  t.after(async () => { await sql`UPDATE sources SET participation_mode = 'isolated' WHERE id = ${source}`; });
  let n = 0;
  return async (title: string, { day = "2026-12-10", sector = "具身智能" } = {}) => {
    const at = new Date(`${day}T02:0${n}:00Z`);
    const { articleId } = await upsertMaterial({
      sourceId: source, url: `https://example.com/landscape-${T}-${n++}`, title,
      bodyText: "正文", bodyStatus: "ok", via: "fetch", publishedAt: at, discoveredAt: at,
    });
    await sql`INSERT INTO analyses (article_id, input_revision, origin, relevance, category, title_zh, summary_zh, tags, score, selected)
              VALUES (${articleId}, 1, 'rule', 'pass', 'funding', ${title}, '虚构摘要', ${[sector]}, 60, false)`;
    await publishArticle(articleId);
    return articleId;
  };
}

/** The company each of the landscape's fundings is confirmed for, by report; null while it is confirmed for none. */
const placed = async (landscape: Landscape, aliases: AddedAlias[] = []) =>
  Object.fromEntries((await readLandscapeFundings(landscape, { now: NOW, aliases })).map((funding) => [funding.primaryArticleId, funding.match?.companyId ?? null]));

test("the first refresh places every counted funding of the landscape, and one it cannot confirm stays in sight", async (t) => {
  const report = await reporter(t);
  const roster = robots(company("chengyin", "澄音科技"), company("qingfan", "青帆机器人"));
  const chengyin = await report("澄音科技完成数千万元A轮融资");
  const unlisted = await report("岚汀机器人完成数千万元天使轮融资");
  await report("青帆机器人完成数千万元A轮融资", { sector: "人工智能" });
  await rebuildFundingRounds();
  assert.deepEqual(await placed(roster), { [chengyin]: null, [unlisted]: null }, "nothing is confirmed before the first refresh");
  assert.deepEqual(await refreshMatches([roster], { now: NOW }), { added: 1, changed: 0, removed: 0, refusedAliases: [] });
  assert.deepEqual(await placed(roster), { [chengyin]: "chengyin", [unlisted]: null }, "a funding of another sector is not the landscape's");
  const [shown] = (await readLandscapeFundings(roster, { now: NOW })).filter((funding) => funding.match);
  assert.deepEqual([shown!.match, shown!.company, shown!.disclosedOn], [{ tier: "confirmed", companyId: "chengyin" }, "澄音科技", "2026-12-10"]);
});

test("a refresh writes only what changed: new fundings, and those a changed roster or alias places elsewhere", async (t) => {
  const report = await reporter(t);
  const [chengyin, qingfan] = [company("chengyin", "澄音科技"), company("qingfan", "青帆机器人")];
  const first = await report("澄音科技完成数千万元A轮融资");
  const short = await report("青帆完成数千万元A轮融资");
  await rebuildFundingRounds();
  await refreshMatches([robots(chengyin, qingfan)], { now: NOW });
  const refresh = (roster: Landscape, aliases: AddedAlias[] = []) => refreshMatches([roster], { now: NOW, aliases });
  const nothing = { added: 0, changed: 0, removed: 0, refusedAliases: [] };
  assert.deepEqual(await refresh(robots(chengyin, qingfan)), nothing);
  await rebuildFundingRounds();
  assert.deepEqual(await refresh(robots(chengyin, qingfan)), nothing, "a whole rebuild of the funding table changes no match");

  const later = await report("澄音科技完成2亿元B轮融资", { day: "2026-12-12" });
  await rebuildFundingRounds();
  assert.deepEqual(await refresh(robots(chengyin, qingfan)), { ...nothing, added: 1 });

  // An operator's alias, and taking it back.
  const roster = robots(chengyin, qingfan);
  const aliases = [{ landscape: "robots", companyId: "qingfan", alias: "青帆" }];
  assert.deepEqual(await refresh(roster, aliases), { ...nothing, added: 1 });
  assert.deepEqual(await placed(roster, aliases), { [first]: "chengyin", [later]: "chengyin", [short]: "qingfan" });
  assert.equal((await placed(roster))[short], null, "an alias taken back confirms nothing any more, refreshed or not");
  const refused = { landscape: "robots", companyId: "chengyin", alias: "青帆机器人", reason: "also a name of qingfan" };
  assert.deepEqual(await refresh(roster, [{ landscape: "robots", companyId: "chengyin", alias: "青帆机器人" }]), { ...nothing, removed: 1, refusedAliases: [refused] });
  assert.deepEqual(await refresh(roster), nothing);
  assert.equal((await placed(roster))[short], null);

  // The name moves to another company, which a later version of the roster lists.
  const split = robots(company("chengyin-robot", "澄音科技"), company("chengyin", "澄音传感"), qingfan);
  assert.deepEqual(await refresh(split), { ...nothing, changed: 2 });
  assert.deepEqual(await placed(split), { [first]: "chengyin-robot", [later]: "chengyin-robot", [short]: null });
  const without = robots(qingfan);
  assert.deepEqual(await placed(without), { [first]: null, [later]: null, [short]: null }, "a company no longer listed has no funding, refreshed or not");
  assert.deepEqual(await refresh(without), { ...nothing, removed: 2 });
});

const call = async (url: string, payload: object) => {
  const response = await app.inject({ method: "POST", url: `/api/admin/funding/corrections${url}`, headers: { "x-csrf-token": "dev" }, payload });
  assert.equal(response.statusCode, 200, response.body);
  return response.json<{ id: number; token: string }>();
};
/** An operator's correction of a funding, applied as its queued rebuild would; returns how to take it back. */
async function correct(correction: object) {
  const proposal = { reason: "虚构更正", evidence: { url: "https://example.com/announcement" }, ...correction };
  const { id } = await call("", { proposal, token: (await call("/preview", proposal)).token });
  await rebuildFundingRounds();
  return async () => {
    await call(`/${id}/revoke`, { reason: "撤销测试" });
    await rebuildFundingRounds();
  };
}

test("a funding whose company is corrected is no longer shown under the former one, even before the refresh", async (t) => {
  const report = await reporter(t);
  const roster = robots(company("chengyin", "澄音科技"), company("qingfan", "青帆机器人"));
  const id = await report("澄音科技完成数千万元A轮融资");
  await rebuildFundingRounds();
  await refreshMatches([roster], { now: NOW });
  const revoke = await correct({ articleId: id, kind: "company", company: "青帆机器人" });
  assert.deepEqual(await placed(roster), { [id]: null });
  await refreshMatches([roster], { now: NOW });
  assert.deepEqual(await placed(roster), { [id]: "qingfan" });
  await revoke();
  await refreshMatches([roster], { now: NOW });
  assert.deepEqual(await placed(roster), { [id]: "chengyin" });
  await correct({ articleId: id, kind: "company", company: "澄音" });
  assert.deepEqual(await placed(robots(company("chengyin", "澄音科技", { aliases: ["澄音"] }))), { [id]: "chengyin" }, "another name of the same company is still its match");
});

test("a match is not shown once fundings merged or taken apart leave its funding other names, even before the refresh", async (t) => {
  const report = await reporter(t);
  const roster = robots(company("qingfan", "青帆机器人"), company("lanting", "岚汀机器人"));
  const first = await report("青帆机器人完成数千万元A轮融资", { day: "2026-12-08" });
  const other = await report("岚汀机器人完成数千万元A轮融资", { day: "2026-12-09" });
  // Only the second report of this funding gives the name the roster has.
  const named = await report("澄音科技完成数千万元B轮融资", { day: "2026-12-10" });
  const second = await report("澄音机器人（澄音科技）完成数千万元B轮融资", { day: "2026-12-11" });
  const listed = robots(...roster.companies, company("chengyin", "澄音机器人"));
  await rebuildFundingRounds();
  await refreshMatches([listed], { now: NOW });
  const before = (await readLandscapeFundings(listed, { now: NOW })).map((funding) => [funding.primaryArticleId, funding.company, funding.match?.companyId]);
  assert.deepEqual(before, [[named, "澄音科技", "chengyin"], [other, "岚汀机器人", "lanting"], [first, "青帆机器人", "qingfan"]]);

  // No refresh from here on: the primary reports and the companies they name stay as they were.
  await correct({ articleId: other, kind: "merge", targetArticleId: first });
  await correct({ articleId: second, kind: "split" });
  const after = (await readLandscapeFundings(listed, { now: NOW })).map((funding) => [funding.primaryArticleId, funding.company, funding.match?.companyId]);
  assert.deepEqual(after, [[second, "澄音机器人(澄音科技)", undefined], [named, "澄音科技", undefined], [first, "青帆机器人", undefined]]);
});

test("a match the roster no longer makes is not shown at the next request, and the others are", async (t) => {
  const report = await reporter(t);
  const other = company("qingfan", "青帆机器人");
  const before = company("chengyin", "澄音科技", { aliases: ["澄音"] });
  const byShortName = await report("澄音科技完成数千万元A轮融资");
  const byAlias = await report("澄音完成2亿元C轮融资");
  const byLegal = await report("杭州澄音科技有限公司（澄音科技）完成1亿元B轮融资");
  const untouched = await report("青帆机器人完成数千万元A轮融资");
  await rebuildFundingRounds();
  await refreshMatches([robots(before, other)], { now: NOW });
  const all = { [byShortName]: "chengyin", [byAlias]: "chengyin", [byLegal]: "chengyin", [untouched]: "qingfan" };
  assert.deepEqual(await placed(robots(before, other)), all);

  // No refresh from here on.
  const renamed = robots({ ...before, shortName: "澄音智能" }, other);
  assert.deepEqual(await placed(renamed), { ...all, [byShortName]: null, [byLegal]: null });
  const dropped = robots({ ...before, aliases: [] }, other);
  assert.deepEqual(await placed(dropped), { ...all, [byAlias]: null });
  const moved = robots({ ...before, aliases: [] }, { ...other, aliases: ["澄音"] });
  assert.deepEqual(await placed(moved), { ...all, [byAlias]: null }, "the company it is another's name for now waits for the refresh");
  const conflicting = robots({ ...before, fullName: "苏州澄音科技有限公司" }, other);
  assert.deepEqual(await placed(conflicting), { ...all, [byLegal]: null });
});

test("a match is shown only while its funding counts, and comes back with it", async (t) => {
  const report = await reporter(t);
  const roster = robots(company("chengyin", "澄音科技"), company("qingfan", "青帆机器人"), company("lanting", "岚汀机器人"));
  const withdrawn = await report("澄音科技完成数千万元A轮融资", { day: "2026-12-08" });
  const revised = await report("青帆机器人完成数千万元A轮融资", { day: "2026-12-08" });
  const led = await report("岚汀机器人完成数千万元A轮融资", { day: "2026-12-09" });
  const second = await report("岚汀机器人宣布完成数千万元A轮融资", { day: "2026-12-10" });
  const rebuilt = async () => { await rebuildFundingRounds(); return refreshMatches([roster], { now: NOW }); };
  await rebuilt();
  const all = { [withdrawn]: "chengyin", [revised]: "qingfan", [led]: "lanting" };
  assert.deepEqual(await placed(roster), all);

  // At the next request, before any rebuild or refresh.
  await setVisibility(withdrawn, { visibility: "withdrawn", reason: "撤回", version: 0 }, "test");
  await overrideFields(revised, { fields: { title: "青帆机器人完成数千万元A轮融资，丰禾资本领投" }, version: 0, reason: "原文更正" }, "test");
  assert.deepEqual(await placed(roster), { [led]: "lanting" });
  await rebuildFundingRounds();
  assert.deepEqual(await placed(roster), { [revised]: null, [led]: "lanting" }, "the revised report is a new input");
  assert.deepEqual(await refreshMatches([roster], { now: NOW }), { added: 1, changed: 0, removed: 2, refusedAliases: [] });
  assert.deepEqual(await placed(roster), { [revised]: "qingfan", [led]: "lanting" });

  // Two reports of one funding that an operator takes apart, and back.
  const rejoin = await correct({ articleId: second, kind: "split" });
  await refreshMatches([roster], { now: NOW });
  assert.deepEqual(await placed(roster), { [revised]: "qingfan", [led]: "lanting", [second]: "lanting" });
  await rejoin();
  assert.deepEqual(await placed(roster), { [revised]: "qingfan", [led]: "lanting" }, "the later report leads no funding any more");

  // Two fundings merged have the names of both listed companies, so neither is confirmed until they are parted again.
  const part = await correct({ articleId: led, kind: "merge", targetArticleId: revised });
  await refreshMatches([roster], { now: NOW });
  assert.deepEqual(await placed(roster), { [revised]: null });
  await part();
  await refreshMatches([roster], { now: NOW });
  assert.deepEqual(await placed(roster), { [revised]: "qingfan", [led]: "lanting" });

  const count = await correct({ articleId: led, kind: "exclude" });
  assert.deepEqual(await placed(roster), { [revised]: "qingfan" });
  await count();
  assert.deepEqual(await placed(roster), { [revised]: "qingfan", [led]: "lanting" });
});
