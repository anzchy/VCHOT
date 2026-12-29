import { tag } from "../../../tests/setup.ts";
import assert from "node:assert/strict";
import http from "node:http";
import { config } from "@aihot/backend/config";
import { collectSource } from "@aihot/backend/sources/collect";
import { after, test, type TestContext } from "node:test";
import { addDays } from "@aihot/contracts/time";
import { closeDb, sql } from "@aihot/backend/db";
import { setVisibility } from "@aihot/backend/admin/content";
import { upsertMaterial } from "@aihot/backend/content/materials";
import { stopBoss } from "@aihot/backend/jobs/queue";
import { defineServerModule, installModules } from "@aihot/backend/modules";
import { loadDiscoveryEntries } from "@aihot/backend/publication/sitemap";
import { publishArticle } from "@aihot/backend/publication/publish";
import { buildApp } from "../../../apps/api/src/app.ts";
import funding from "../server.ts";
import { rebuildFundingRounds } from "../backend/rounds.ts";

const PREVIEWER = "funding-previewer=yes";
installModules([funding, defineServerModule({
  name: "previewers",
  preview: async (cookie) => cookie === PREVIEWER ? { name: "Previewer", actor: "test:previewer" } : null,
})]);
const app = await buildApp();
after(async () => {
  await app.close();
  await stopBoss();
  await closeDb();
});

function get(path: string, headers: Record<string, string> = { cookie: PREVIEWER }) {
  return app.inject({ method: "GET", url: `/api/funding/${path}`, headers });
}

test("a keyed funding API checks preview access before validating a calendar key", async () => {
  for (const path of [
    "daily?key=2025-02-29", "weekly?key=2025-W53", "monthly?key=2024-13", "daily?key=",
    // A NUL or a year-0 key names no window either (issue #87): never 400 nor a failed date cast.
    "daily?key=%00", "weekly?key=%00", "monthly?key=2024-01%00", "daily?key=0000-01-01", "weekly?key=0000-W01", "monthly?key=0000-01",
  ]) {
    assert.equal((await get(path, {})).statusCode, 404, path);
    const response = await get(path);
    assert.equal(response.statusCode, 404, path);
    assert.match(String(response.headers["cache-control"]), /no-store/);
  }
});

test("current window boundaries roll at Beijing midnight", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2024-12-29T15:59:59Z") });
  for (const path of ["daily?key=2024-12-30", "weekly?key=2025-W01", "monthly?key=2025-01"]) {
    assert.equal((await get(path)).statusCode, 404, path);
  }
});

test("an empty funding table accepts only the current day, week and month", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2025-01-06T00:00:00Z") });
  for (const [kind, current, past] of [
    ["daily", "2025-01-06", "2025-01-05"],
    ["weekly", "2025-W02", "2025-W01"],
    ["monthly", "2025-01", "2024-12"],
  ]) {
    const empty = await get(`${kind}?key=${current}`);
    assert.equal(empty.statusCode, 200, empty.body);
    assert.deepEqual(empty.json().rows, []);
    assert.equal(empty.json().previousDisclosureDay, null);
    assert.equal((await get(`${kind}?key=${past}`)).statusCode, 404, `${kind}/${past}`);
  }
});

async function fundingArticles(t: TestContext) {
  const T = tag();
  const source = `test-funding-windows-${T}`;
  await sql`INSERT INTO sources (id, name, kind, tier, participation_mode, next_fetch_at)
            VALUES (${source}, '窗口测试源', 'rss', 'T2', 'editorial', '2100-01-01')`;
  t.after(async () => { await sql`UPDATE sources SET participation_mode = 'isolated' WHERE id = ${source}`; });
  async function article(name: string, at: string, title = `${name}完成天使轮融资`, tags: string[] = []) {
    const { articleId } = await upsertMaterial({
      sourceId: source, url: `https://example.com/funding-windows-${T}-${name}`, title,
      bodyText: "正文", bodyHtml: "<p>正文</p>", bodyStatus: "ok", via: "fetch",
      publishedAt: new Date(at), discoveredAt: new Date(at),
    });
    await sql`INSERT INTO analyses (article_id, input_revision, origin, relevance, category, title_zh, summary_zh, reason_zh, score, selected, tags)
              VALUES (${articleId}, 1, 'rule', 'pass', 'funding', ${title}, '摘要', '理由', 60, false, ${tags})`;
    await publishArticle(articleId);
    return articleId;
  }
  return article;
}

test("funding filters match any selected value within each group and keep the full window totals", async (t) => {
  const article = await fundingArticles(t);
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2025-01-06T00:00:00Z") });
  const first = await article("澄湾科技", "2025-01-02T04:00:00Z", "澄湾科技完成A轮融资", ["半导体"]);
  const second = await article("春屿科技", "2025-01-02T03:00:00Z", "春屿科技完成B轮融资", ["人工智能"]);
  await article("青浦科技", "2025-01-02T02:00:00Z", "青浦科技完成B轮融资", ["新材料"]);
  await article("柏湖科技", "2025-01-02T01:00:00Z", "柏湖科技完成C轮融资", ["半导体"]);
  await article("松山科技", "2024-12-28T01:00:00Z");
  await rebuildFundingRounds();

  for (const path of ["daily", "weekly", "monthly"]) {
    const query = new URLSearchParams({ round: "A轮,B轮", sector: "半导体,人工智能" });
    query.append("round", "bad");
    const plain = (await get(path)).json();
    const response = await get(`${path}?${query}`);
    assert.equal(response.statusCode, 200, response.body);
    const { rows, filteredCount, ...window } = response.json();
    const { rows: full, filteredCount: _count, ...fullWindow } = plain;
    assert.equal(full.length, 4, path);
    assert.deepEqual(window, fullWindow, "filters do not change the window, its total or navigation");
    assert.deepEqual(rows.map((row: { id: string }) => row.id), [first, second], path);
    assert.equal(filteredCount, 2);
  }
  for (const query of ["round=bogus", "sector=bogus", "round=A%E8%BD%AE,bogus", "sector=A%E8%BD%AE", "round=%00"]) {
    assert.equal((await get(`daily?${query}`, {})).statusCode, 400, query);
    assert.equal((await get(`daily?${query}`)).statusCode, 400, query);
  }
});

test("windows, navigation and their ETag follow the guarded disclosure days", async (t) => {
  const article = await fundingArticles(t);
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2025-01-06T00:00:00Z") });
  for (const [kind, key] of [["daily", "2025-01-06"], ["weekly", "2025-W02"], ["monthly", "2025-01"]]) {
    const empty = await get(`${kind}?key=${key}`);
    assert.equal(empty.statusCode, 200, empty.body);
    assert.deepEqual(empty.json().rows, []);
    assert.deepEqual(empty.json().availableKeys, []);
    assert.equal((await get(kind!)).json().window.key, key);
  }

  const leap = await article("闰日公司", "2024-02-28T16:30:00Z");
  const sunday = await article("周日公司", "2024-12-29T15:59:59Z");
  const monday = await article("周一公司", "2024-12-29T16:00:00Z");
  const newYear = await article("元旦公司", "2024-12-31T16:00:00Z");
  const latest = await article("次日公司", "2025-01-01T16:00:00Z");
  await rebuildFundingRounds();

  async function window(path: string, ids: string[]) {
    const response = await get(path);
    assert.equal(response.statusCode, 200, response.body);
    const body = response.json();
    assert.deepEqual(body.rows.map((row: { id: string }) => row.id), ids, path);
    assert.equal(body.count, ids.length, path);
    return body;
  }

  const daily = await window("daily", [latest]);
  assert.equal(daily.requestedDay, "2025-01-06");
  assert.equal(daily.day, "2025-01-02");
  assert.deepEqual(daily.availableKeys, ["2025-01-02", "2025-01-01", "2024-12-30", "2024-12-29", "2024-02-29"]);
  const week = await window("weekly", [latest, newYear, monday]);
  assert.equal(week.day, "2025-01-02");
  assert.deepEqual(week.rows.map((row: { disclosedOn: string }) => row.disclosedOn),
    ["2025-01-02", "2025-01-01", "2024-12-30"], "each round carries its own Beijing disclosure date");
  assert.deepEqual((await window("weekly?key=2025-W01", [latest, newYear, monday])).window,
    { kind: "weekly", key: "2025-W01", start: "2024-12-30", end: "2025-01-05" });
  assert.deepEqual((await window("monthly", [latest, newYear])).availableKeys, ["2025-01", "2024-12", "2024-02"]);
  await window("monthly?key=2024-12", [monday, sunday]);
  await window("monthly?key=2024-02", [leap]);
  await window("daily?key=2024-02-29", [leap]);
  await window("daily?key=2025-01-06", []);
  await window("weekly?key=2025-W02", []);
  await window("monthly?key=2024-03", []);
  for (const path of ["daily?key=2024-02-28", "weekly?key=2024-W08", "monthly?key=2024-01"]) {
    assert.equal((await get(path)).statusCode, 404, path);
  }

  const first = await get("weekly?key=2025-W01");
  const conditional = { cookie: PREVIEWER, "if-none-match": String(first.headers.etag) };
  assert.equal(first.headers["cache-control"], "public, no-cache");
  assert.equal((await get("weekly?key=2025-W01", conditional)).statusCode, 304);
  await setVisibility(newYear, { visibility: "withdrawn", reason: "撤回", version: 0 }, "test");
  const changed = await get("weekly?key=2025-W01", conditional);
  assert.equal(changed.statusCode, 200);
  assert.ok(!changed.body.includes("元旦公司"));
  const cleared = await window("daily?key=2025-01-01", []);
  assert.equal(cleared.day, null);
  assert.ok(!cleared.availableKeys.includes("2025-01-01"));

  t.mock.timers.setTime(new Date("2025-02-01T00:00:00Z").getTime());
  assert.equal((await window("monthly?key=2025-02", [])).previousDisclosureDay, "2025-01-02");
  await setVisibility(latest, { visibility: "withdrawn", reason: "撤回", version: 0 }, "test");
  assert.equal((await window("monthly?key=2025-02", [])).previousDisclosureDay, "2024-12-30");
});

test("long histories offer nearby populated dates while older windows remain addressable", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2025-02-11T00:00:00Z") });
  const article = await fundingArticles(t);
  for (let index = 0; index < 40; index++) {
    await article(`窗口公司${index}`, `${addDays("2025-01-01", index)}T01:00:00Z`);
  }
  await rebuildFundingRounds();

  const middle = await get("daily?key=2025-01-20");
  assert.equal(middle.statusCode, 200, middle.body);
  const keys = middle.json().availableKeys;
  assert.equal(keys.length, 31);
  assert.equal(keys[0], "2025-02-04");
  assert.deepEqual(keys.slice(14, 17), ["2025-01-21", "2025-01-20", "2025-01-19"]);
  assert.equal(keys.at(-1), "2025-01-05");
  const earliest = await get("daily?key=2025-01-01");
  assert.equal(earliest.statusCode, 200, earliest.body);
  assert.equal(earliest.json().count, 1);
  assert.equal(earliest.json().availableKeys.at(-1), "2025-01-01");
});

test("ISO week 53 ends on Sunday before the next ISO year starts at Beijing midnight", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2027-01-06T00:00:00Z") });
  const article = await fundingArticles(t);
  const start = await article("五十三周周一", "2026-12-27T16:00:00Z");
  const newYear = await article("新年披露", "2026-12-31T16:00:00Z");
  const sunday = await article("五十三周周日", "2027-01-03T15:59:59Z");
  const monday = await article("首周周一", "2027-01-03T16:00:00Z");
  await rebuildFundingRounds();

  t.mock.timers.setTime(Date.parse("2027-01-03T15:59:59Z"));
  assert.equal((await get("weekly?key=2027-W01")).statusCode, 404);
  const week53 = await get("weekly?key=2026-W53");
  assert.equal(week53.statusCode, 200, week53.body);
  assert.deepEqual(week53.json().window, { kind: "weekly", key: "2026-W53", start: "2026-12-28", end: "2027-01-03" });
  assert.deepEqual(week53.json().rows.map((row: { id: string }) => row.id), [sunday, newYear, start]);

  t.mock.timers.setTime(Date.parse("2027-01-03T16:00:00Z"));
  const week1 = await get("weekly?key=2027-W01");
  assert.equal(week1.statusCode, 200, week1.body);
  assert.deepEqual(week1.json().window, { kind: "weekly", key: "2027-W01", start: "2027-01-04", end: "2027-01-10" });
  assert.deepEqual(week1.json().rows.map((row: { id: string }) => row.id), [monday]);
  assert.deepEqual(week1.json().availableKeys, ["2027-W01", "2026-W53"]);
});

test("a multi-member round appears once and is hidden if its other member is withdrawn", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2027-02-09T08:00:00Z") });
  const article = await fundingArticles(t);
  const lead = await article("主报道", "2027-02-09T01:00:00Z", "澄潭装备完成天使轮融资");
  const other = await article("补充报道", "2027-02-09T03:00:00Z", "澄潭装备获天使轮融资");
  await rebuildFundingRounds();

  const path = "daily?key=2027-02-09";
  const before = await get(path);
  assert.equal(before.statusCode, 200, before.body);
  assert.equal(before.json().count, 1);
  assert.deepEqual(before.json().rows.map((row: { id: string }) => row.id), [lead]);
  await setVisibility(other, { visibility: "withdrawn", reason: "撤回", version: 0 }, "test");
  const after = await get(path);
  assert.equal(after.statusCode, 200, after.body);
  assert.deepEqual(after.json().rows, [], "the lead cannot stand in for a stale second member");
  assert.deepEqual(after.json().availableKeys, []);
  assert.notEqual(after.headers.etag, before.headers.etag);
});

test("the first disclosure day moves the lower bound when its only row is withdrawn", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2027-03-15T08:00:00Z") });
  const article = await fundingArticles(t);
  const first = await article("较早披露", "2027-02-23T01:00:00Z");
  await article("较晚披露", "2027-03-04T01:00:00Z");
  await rebuildFundingRounds();

  const old = ["daily?key=2027-02-23", "weekly?key=2027-W08", "monthly?key=2027-02"];
  for (const path of old) assert.equal((await get(path)).statusCode, 200, path);
  await setVisibility(first, { visibility: "withdrawn", reason: "撤回", version: 0 }, "test");
  for (const path of old) assert.equal((await get(path)).statusCode, 404, path);
  for (const path of ["daily?key=2027-03-04", "weekly?key=2027-W09", "monthly?key=2027-03"]) {
    const boundary = await get(path);
    assert.equal(boundary.statusCode, 200, boundary.body);
    assert.equal(boundary.json().count, 1);
  }
});

test("two key parameters are rejected even if one or both name the current window", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2027-04-06T08:00:00Z") });
  for (const path of ["daily?key=2027-04-06", "weekly?key=2027-W14", "monthly?key=2027-04"]) {
    const key = path.split("=").at(-1)!;
    assert.equal((await get(path)).statusCode, 200, path);
    assert.equal((await get(`${path}&key=${key}`)).statusCode, 404, path);
    assert.equal((await get(`${path}&key=bad`)).statusCode, 404, path);
  }
});


test("a recovered listing more than 48h late updates the original day, cross-year week and month idempotently without reviving withdrawals", async (t) => {
  t.mock.timers.enable({apis:["Date"],now:new Date("2026-01-05T01:00:00Z")});
  const server=http.createServer((req,res)=>{
    if (req.url==='/story') { res.writeHead(200,{'content-type':'text/html'}); res.end('<html><body><h1>Local fixture</h1></body></html>'); return; }
    res.writeHead(200,{'content-type':'application/rss+xml'});
    res.end(`<rss version="2.0"><channel><title>Recovery fixture</title><item><title>澄湾科技完成A轮融资</title><link>http://127.0.0.1:${(server.address() as {port:number}).port}/story</link><pubDate>Wed, 31 Dec 2025 01:00:00 GMT</pubDate><description>本轮用于研发。</description></item></channel></rss>`);
  });
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  const previous=config.allowPrivateNetworkFetch;
  config.allowPrivateNetworkFetch=true;
  const source=`late-recovery-${tag()}`;
  try {
    await sql`INSERT INTO sources(id,name,kind,config,cursor,site_fulltext,next_fetch_at)
      VALUES (${source},'Local late recovery','rss',${sql.json({feedUrl:`http://127.0.0.1:${(server.address() as {port:number}).port}/feed`})},
        ${sql.json({initializedAt:'2025-12-01T00:00:00Z'})},false,'2025-12-31T00:00:00Z')`;
    assert.equal((await collectSource(source)).created,1);
    const [article]=await sql`SELECT id,revision,published_at,discovered_at,backfill FROM articles WHERE source_id=${source}`;
    assert.ok(article!.discovered_at.getTime()-article!.published_at.getTime()>48*3600_000);
    assert.equal(article!.published_at.toISOString(),'2025-12-31T01:00:00.000Z');
    await sql`INSERT INTO analyses(article_id,input_revision,origin,relevance,category,title_zh,summary_zh,score,selected)
      VALUES (${article!.id},${article!.revision},'rule','pass','funding','澄湾科技完成A轮融资','固定本地样例',60,false)`;
    await publishArticle(article!.id);
    assert.equal((await collectSource(source)).created,0);
    await rebuildFundingRounds();
    await rebuildFundingRounds();
    for (const path of ['daily?key=2025-12-31','weekly?key=2026-W01','monthly?key=2025-12']) {
      const result=await get(path, {});
      assert.equal(result.statusCode,200,result.body);
      assert.deepEqual(result.json().rows.map((r:{id:string})=>r.id),[article!.id],path);
    }
    assert.equal((await sql`SELECT count(*)::int AS n FROM funding_round_articles WHERE article_id=${article!.id}`)[0]!.n,1);
    await setVisibility(article!.id,{visibility:'withdrawn',reason:'recovery fixture withdrawal',version:0},'test');
    await rebuildFundingRounds();
    await collectSource(source);
    await rebuildFundingRounds();
    for (const path of ['daily?key=2025-12-31','weekly?key=2026-W01','monthly?key=2025-12']) {
      const result=await get(path, {});
      assert.ok(result.statusCode===404 || !result.json().rows.some((r:{id:string})=>r.id===article!.id),path);
    }
    assert.equal((await sql`SELECT visibility FROM publications WHERE article_id=${article!.id}`)[0]!.visibility,'withdrawn');
  } finally {
    config.allowPrivateNetworkFetch=previous;
    await sql`UPDATE sources SET participation_mode='isolated' WHERE id=${source}`;
    server.closeAllConnections(); await new Promise<void>(resolve=>server.close(()=>resolve()));
  }
});

 test("formal funding discovery hashes only guarded content and never invents lastmod", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2027-05-06T08:00:00Z") });
  const article = await fundingArticles(t);
  const first = await article("潮湾装备", "2027-05-05T01:00:00Z", "潮湾装备完成A轮融资");
  const second = await article("湖岭装备", "2027-05-05T02:00:00Z", "湖岭装备完成B轮融资");
  await rebuildFundingRounds();
  const keys = ["/daily/2027-05-05", "/weekly/2027-W18", "/monthly/2027-05"];
  const read = async () => (await loadDiscoveryEntries()).filter((entry) => keys.includes(entry.loc));
  const before = await read();
  assert.equal(before.length, 3);
  for (const entry of before) { assert.match(entry.revision!, /^[a-f0-9]{64}$/); assert.equal(entry.lastmod, undefined); }
  await rebuildFundingRounds();
  assert.deepEqual(await read(), before, "derived IDs do not change public identities");
  const cached = await get("daily?key=2027-05-05", {});
  assert.equal(cached.statusCode, 200);
  assert.equal(cached.headers["cache-control"], "public, no-cache");
  await setVisibility(second, { visibility: "withdrawn", reason: "撤回", version: 0 }, "test");
  const changed = await get("daily?key=2027-05-05", { "if-none-match": String(cached.headers.etag) });
  assert.equal(changed.statusCode, 200);
  assert.deepEqual(changed.json().rows.map((row: { id: string }) => row.id), [first]);
  const after = await read();
  for (const entry of after) assert.notEqual(entry.revision, before.find((old) => old.loc === entry.loc)!.revision);
  assert.equal((await loadDiscoveryEntries()).some((entry) => entry.loc === "/daily/archive"), false);

});
