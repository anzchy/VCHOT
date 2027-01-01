// What /api/landscape/<slug> answers (issue #101, ADR-0004), over the real funding module: an invented roster, its
// fundings of the last 30 days and its counts. Companies and reports are invented.
import { company, NOW, reporter } from "./fixtures.ts";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { overrideFields, setVisibility } from "@aihot/backend/admin/content";
import { closeDb } from "@aihot/backend/db";
import { stopBoss } from "@aihot/backend/jobs/queue";
import { defineServerModule, installModules } from "@aihot/backend/modules";
import { itemUrl } from "@aihot/backend/publication/links";
import { buildApp } from "../../../apps/api/src/app.ts";
import { rebuildFundingRounds } from "../../funding/backend/rounds.ts";
import funding from "../../funding/server.ts";
import { registerLandscapeApi } from "../api/landscape.ts";
import type { Landscape } from "../backend/roster.ts";
import type { LandscapeDetail } from "../contract.ts";

const PREVIEWER = { cookie: "landscape-previewer=yes" };
const LANDSCAPE: Landscape = {
  slug: "robots", name: "机器人", version: "2026-12-02", sectors: ["具身智能", "人形机器人"],
  segments: [
    { id: "body", name: "本体", includes: "整机", excludes: "零部件" },
    { id: "hand", name: "灵巧手", includes: "灵巧手", excludes: "通用夹爪" },
    { id: "chip", name: "芯片", includes: "专用芯片", excludes: "通用芯片" },
  ],
  companies: [
    company("lanting", "岚汀机器人", { primary: "hand", reviewedOn: undefined, pending: true, vertical: true }),
    company("chengyin", "澄音科技", { fullName: "杭州澄音科技有限公司", aliases: ["澄音"], related: ["hand"] }),
    company("qingfan", "青帆机器人"),
  ],
};
/** The roster the api reads at each request. */
let roster = LANDSCAPE;
installModules([funding, defineServerModule({
  name: "landscape",
  http: (app) => registerLandscapeApi(app, () => [roster]),
  preview: async (cookie) => cookie === PREVIEWER.cookie ? { name: "Previewer", actor: "test:previewer" } : null,
})]);
const app = await buildApp();
after(async () => { await app.close(); await stopBoss(); await closeDb(); });

const get = (headers: Record<string, string> = {}) => app.inject({ url: "/api/landscape/robots", headers: { ...PREVIEWER, ...headers } });
async function read() {
  const answer = await get();
  assert.equal(answer.statusCode, 200, answer.body);
  return answer.json<LandscapeDetail>();
}

test("a landscape answers its segments and every listed company, with its confirmed fundings counted in its primary segment only", async (t) => {
  const report = await reporter(t);
  const seed = await report("澄音科技完成数千万元A轮融资", { day: "2026-12-03", sectors: ["具身智能", "人形机器人"] });
  const next = await report("澄音完成2亿元B轮融资", { day: "2026-12-11" });
  const hand = await report("岚汀机器人完成数千万元天使轮融资", { day: "2026-12-10" });
  await report("虚构未收录机器人完成数千万元天使轮融资");
  await rebuildFundingRounds();

  const { slug, name, asOf, totals, segments, companies } = await read();
  // The fundings are read with their reports' text, for the worker's model step only.
  for (const url of ["/api/landscape", "/api/landscape/robots"]) {
    assert.doesNotMatch((await app.inject({ url, headers: PREVIEWER })).body, /虚构摘要|完成数千万元A轮融资|完成2亿元B轮融资/, url);
  }
  assert.deepEqual({ slug, name, asOf }, { slug: "robots", name: "机器人", asOf: "2026-12-02" });
  // Two rounds are two fundings, one of two sectors is one, and a company is not counted again where it is related.
  assert.deepEqual(segments, [
    { id: "body", name: "本体", includes: "整机", excludes: "零部件", companies: 2, confirmed: 2 },
    { id: "hand", name: "灵巧手", includes: "灵巧手", excludes: "通用夹爪", companies: 1, confirmed: 1 },
    { id: "chip", name: "芯片", includes: "专用芯片", excludes: "通用芯片", companies: 0, confirmed: 0 },
  ]);
  assert.deepEqual(totals, { companies: 3, confirmed: 3 });
  assert.deepEqual(companies, [
    { id: "lanting", shortName: "岚汀机器人", fullName: null, aliases: [], primary: "hand", related: [], pending: true, vertical: true, reviewedOn: null,
      fundings: [{ tier: "confirmed", roundLabel: "天使轮", disclosedOn: "2026-12-10", url: itemUrl(hand) }] },
    { id: "chengyin", shortName: "澄音科技", fullName: "杭州澄音科技有限公司", aliases: ["澄音"], primary: "body", related: ["hand"], pending: false, vertical: false, reviewedOn: "2026-12-01",
      fundings: [
        { tier: "confirmed", roundLabel: "B轮", disclosedOn: "2026-12-11", url: itemUrl(next) },
        { tier: "confirmed", roundLabel: "A轮", disclosedOn: "2026-12-03", url: itemUrl(seed) },
      ] },
    { id: "qingfan", shortName: "青帆机器人", fullName: null, aliases: [], primary: "body", related: [], pending: false, vertical: false, reviewedOn: "2026-12-01", fundings: [] },
  ]);
});

test("a landscape the site does not have is not found", async () => {
  const answer = await app.inject({ url: "/api/landscape/no-such-landscape", headers: PREVIEWER });
  assert.equal(answer.statusCode, 404);
  assert.equal(answer.json().detail, "No such landscape.");
});

test("only the fundings disclosed in the last 30 Beijing days, today among them, are answered and counted", async (t) => {
  const report = await reporter(t);
  await report("澄音科技完成数千万元天使轮融资", { day: "2026-11-13" });
  await report("澄音科技完成数千万元A轮融资", { day: "2026-11-14" });
  await report("澄音科技完成2亿元B轮融资", { day: "2026-12-13" });
  await rebuildFundingRounds();
  const shown = async () => {
    const { window, totals, segments, companies } = await read();
    return { window, counted: [totals.confirmed, segments[0]!.confirmed], days: companies.flatMap(({ fundings }) => fundings.map(({ disclosedOn }) => disclosedOn)) };
  };
  assert.deepEqual(await shown(), { window: { start: "2026-11-14", end: "2026-12-13" }, counted: [2, 2], days: ["2026-12-13", "2026-11-14"] });
  // Half past midnight in Beijing, still the day before in UTC.
  t.mock.timers.setTime(Date.parse("2026-12-13T16:30:00Z"));
  assert.deepEqual(await shown(), { window: { start: "2026-11-15", end: "2026-12-14" }, counted: [1, 1], days: ["2026-12-13"] });
});

test("the companies last reviewed more than three months ago are counted, not those of exactly three months or never reviewed", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: NOW });
  t.after(() => { roster = LANDSCAPE; });
  const reviewed = (...days: Array<string | null>) => {
    roster = { ...LANDSCAPE, companies: days.map((day, i) => company(`company-${i}`, `虚构${i}号机器人`, day ? { reviewedOn: day } : { reviewedOn: undefined, pending: true })) };
  };
  reviewed("2026-09-13", "2026-12-01", null);
  assert.equal((await read()).overdue, 0);
  reviewed("2026-09-12", "2026-09-13", "2026-12-01", null);
  assert.equal((await read()).overdue, 1);
  // February has no 30th: three months from November 30 are over with its last day.
  reviewed("2026-11-30");
  t.mock.timers.setTime(Date.parse("2027-02-28T15:59:00Z"));
  assert.equal((await read()).overdue, 0);
  t.mock.timers.setTime(Date.parse("2027-02-28T16:00:00Z"));
  assert.equal((await read()).overdue, 1);
});

test("a funding withdrawn or revised, or no longer matched, leaves the next answer, and comes back once it counts again, also for a browser that kept the last one", async (t) => {
  const report = await reporter(t);
  t.after(() => { roster = LANDSCAPE; });
  const withdrawn = await report("澄音科技完成数千万元A轮融资", { day: "2026-12-08" });
  const revised = await report("岚汀机器人完成数千万元A轮融资", { day: "2026-12-09" });
  const byAlias = await report("澄音完成2亿元C轮融资", { day: "2026-12-10" });
  const kept = await report("青帆机器人完成数千万元A轮融资", { day: "2026-12-11" });
  await rebuildFundingRounds();
  let etag: string | undefined;
  /** Asks as a browser holding the last answer does, and that it is told of the change. */
  const shown = async () => {
    const answer = await get(etag ? { "if-none-match": etag } : {});
    assert.equal(answer.statusCode, 200);
    assert.equal(answer.headers["cache-control"], "private, no-cache");
    etag = answer.headers.etag as string;
    assert.equal((await get({ "if-none-match": etag })).statusCode, 304);
    const { companies, totals, segments } = answer.json<LandscapeDetail>();
    assert.equal(segments.reduce((sum, segment) => sum + segment.confirmed, 0), totals.confirmed);
    const urls = companies.flatMap(({ fundings }) => fundings.map(({ url }) => url));
    assert.equal(urls.length, totals.confirmed);
    return urls.sort();
  };
  const pages = (...ids: string[]) => ids.map((id) => itemUrl(id)).sort();
  assert.deepEqual(await shown(), pages(withdrawn, revised, byAlias, kept));
  // No rebuild until the last step, and no task at all.
  await setVisibility(withdrawn, { visibility: "withdrawn", reason: "撤回", version: 0 }, "test");
  assert.deepEqual(await shown(), pages(revised, byAlias, kept));
  await overrideFields(revised, { fields: { title: "岚汀机器人完成数千万元A轮融资，丰禾资本领投" }, version: 0, reason: "原文更正" }, "test");
  assert.deepEqual(await shown(), pages(byAlias, kept));
  roster = { ...LANDSCAPE, companies: LANDSCAPE.companies.map((one) => ({ ...one, aliases: [] })) };
  assert.deepEqual(await shown(), pages(kept));
  roster = LANDSCAPE;
  assert.deepEqual(await shown(), pages(byAlias, kept));
  await rebuildFundingRounds();
  assert.deepEqual(await shown(), pages(revised, byAlias, kept));
});
