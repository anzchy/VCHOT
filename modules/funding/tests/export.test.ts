// The funding windows as a CSV file (issue #85): the response matrix, what the file holds (counted rounds, then rounds
// held for date review; never excluded rounds or rumours), the page's wording of rounds, the file's bytes, and that the
// export follows the same guard as the JSON (a withdrawn report leaves the file, the ETag changes).
import { tag } from "../../../tests/setup.ts";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { setVisibility } from "@aihot/backend/admin/content";
import { upsertMaterial } from "@aihot/backend/content/materials";
import { closeDb, sql } from "@aihot/backend/db";
import { stopBoss } from "@aihot/backend/jobs/queue";
import { installModules } from "@aihot/backend/modules";
import { itemUrl } from "@aihot/backend/publication/links";
import { publishArticle } from "@aihot/backend/publication/publish";
import { loadDiscoveryEntries } from "@aihot/backend/publication/sitemap";
import { buildApp } from "../../../apps/api/src/app.ts";
import funding from "../server.ts";
import { rebuildFundingRounds } from "../backend/rounds.ts";
import { recordFundingDateReview } from "../backend/date-reviews.ts";
import { fundingCsv } from "../backend/export.ts";
import { fundingExportName } from "../windows.ts";
import type { FundingWindowRow } from "../contract.ts";

installModules([funding]);
const app = await buildApp();
const T = tag();
const DAY = "2024-08-14";
const WEEK = "2024-W33";
const MONTH = "2024-08";
const HEADER = ["披露日期", "公司", "轮次标签", "筛选档位", "金额", "金额精度", "金额口径", "投资方", "赛道", "状态", "补充日期", "报道媒体", "标题", "摘要", "链接"];
const ids: Record<string, string> = {};

after(async () => {
  await sql`UPDATE sources SET participation_mode = 'isolated' WHERE id LIKE ${`test-funding-export-${T}%`}`;
  await app.close();
  await stopBoss();
  await closeDb();
});

/** RFC 4180: quoted cells may hold commas, quotes and line breaks; never split on commas. */
function parseCsv(text: string): string[][] {
  assert.ok(text.startsWith("\uFEFF"), "UTF-8 BOM");
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  const body = text.slice(1);
  for (let i = 0; i < body.length; i++) {
    const c = body[i]!;
    if (quoted) {
      if (c !== '"') cell += c;
      else if (body[i + 1] === '"') { cell += '"'; i++; } else quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === ",") { row.push(cell); cell = ""; }
    else if (c === "\r" && body[i + 1] === "\n") { row.push(cell); rows.push(row); row = []; cell = ""; i++; }
    else assert.fail(`unquoted ${JSON.stringify(c)} at ${i}`);
  }
  assert.ok(cell === "" && row.length === 0 && !quoted, "the last record ends with CRLF");
  return rows;
}

async function exported(path: string, headers: Record<string, string> = {}) {
  const response = await app.inject({ method: "GET", url: `/api/funding/${path}`, headers });
  return { response, rows: response.statusCode === 200 ? parseCsv(response.body) : [] };
}
const body = (rows: string[][]) => rows.slice(1);
const link = (name: string) => itemUrl(ids[name]!);
const links = (rows: string[][]) => body(rows).map((row) => row[14]);

before(async () => {
  const sources = ["甲", "乙"].map((name, index) => ({ id: `test-funding-export-${T}-${index}`, name: `导出测试源${name}` }));
  for (const { id, name } of sources) {
    await sql`INSERT INTO sources (id, name, kind, tier, participation_mode, next_fetch_at) VALUES (${id}, ${name}, 'rss', 'T2', 'editorial', '2100-01-01')`;
  }
  let n = 0;
  async function publish(name: string, at: string, title: string, { source = 0, summary = "虚构摘要", tags = [] as string[] } = {}) {
    const { articleId } = await upsertMaterial({
      sourceId: sources[source]!.id, url: `https://example.com/funding-export-${T}-${n++}`, title,
      bodyText: "正文", bodyHtml: "<p>正文</p>", bodyStatus: "ok", via: "fetch", publishedAt: new Date(at), discoveredAt: new Date(at),
    });
    await sql`INSERT INTO analyses (article_id, input_revision, origin, relevance, category, title_zh, summary_zh, reason_zh, score, selected, tags)
              VALUES (${articleId}, 1, 'rule', 'pass', 'funding', ${title}, ${summary}, '理由', 60, false, ${tags})`;
    await publishArticle(articleId);
    ids[name] = articleId;
  }
  await publish("jichuan", `${DAY}T05:00:00Z`, "霁川完成2亿元B轮融资，岚峰资本参投", { tags: ["半导体"], summary: "含，逗号、\"引号\"和\n换行的摘要。由岚峰资本参投。" });
  await publish("jichuan-other", `${DAY}T05:30:00Z`, "霁川完成3亿元B轮融资", { source: 1 });
  await publish("yunlan", `${DAY}T04:00:00Z`, "云岚完成新一轮融资", { tags: ["A轮", "人工智能"] });
  await publish("held", `${DAY}T03:00:00Z`, "旧闻公司完成天使轮融资", { tags: ["人工智能"] });
  await publish("excluded", `${DAY}T02:00:00Z`, "排除公司完成A轮融资");
  await publish("rumour", `${DAY}T01:00:00Z`, "星岚科技洽谈A轮融资");
  // The earlier report is the dated evidence that holds the later one (ADR-0003: same labelled round over a year apart).
  await publish("evidence", "2023-05-03T02:00:00Z", "霜澜科技完成1亿美元C轮融资");
  await publish("reprint", "2024-09-18T02:00:00Z", "霜澜科技完成1亿美元C轮融资");
  await rebuildFundingRounds();
  await recordFundingDateReview({
    articleId: ids.held!, verdict: "pending", reason: "2016 年公告披露同一轮次", evidenceUrl: "https://example.com/older", evidenceOn: "2016-03-07",
  }, "test");
  await rebuildFundingRounds();
  await sql`UPDATE funding_rounds SET date_status = 'excluded' WHERE primary_article_id = ${ids.excluded!}`;
});

test("every window exports its counted rounds as a quoted CRLF file with the page's wording; held, excluded and rumours stay out", async () => {
  for (const [kind, key] of [["daily", DAY], ["weekly", WEEK], ["monthly", MONTH]]) {
    const { response, rows } = await exported(`${kind}/export.csv?key=${key}`);
    assert.equal(response.statusCode, 200, response.body);
    assert.equal(response.headers["content-type"], "text/csv; charset=utf-8");
    assert.equal(response.headers["cache-control"], "public, no-cache");
    assert.equal(response.headers["x-robots-tag"], "noindex");
    assert.equal(response.headers["content-disposition"], `attachment; filename="funding-${kind}-${key}.csv"`);
    assert.deepEqual(rows[0], HEADER);
    assert.deepEqual(links(rows), [link("jichuan"), link("yunlan")], `${kind}: counted rounds only, in the window's order`);
    // Quoted cells and CRLF lines at the byte level, not only through the parser.
    assert.match(response.body.slice(1), /^"披露日期","公司",/);
    assert.ok(response.body.endsWith('"\r\n'));
    assert.doesNotMatch(response.body.replaceAll("和\n换行的", ""), /(^|[^\r])\n/, "the only bare LF is inside a quoted cell");
  }
  const [jichuan, yunlan] = body((await exported(`daily/export.csv?key=${DAY}`)).rows);
  assert.deepEqual(jichuan, [DAY, "霁川", "B轮", "B轮", "2亿元", "确切", "多源口径不一", "岚峰资本", "半导体", "已计入", "", "导出测试源甲 | 导出测试源乙", "霁川完成2亿元B轮融资，岚峰资本参投", "含，逗号、\"引号\"和\n换行的摘要。由岚峰资本参投。", link("jichuan")]);
  assert.deepEqual(yunlan.slice(1, 5), ["云岚", "轮次未标注", "A轮（标签来自模型）", ""]);
  assert.equal(yunlan[9], "已计入");
});

test("pending=1 adds the rounds held for date review after the counted ones, and never the excluded ones", async () => {
  const plain = await exported(`daily/export.csv?key=${DAY}`);
  const withHeld = await exported(`daily/export.csv?key=${DAY}&pending=1`);
  assert.equal(withHeld.response.headers["content-disposition"], `attachment; filename="funding-daily-${DAY}-with-pending.csv"`);
  assert.deepEqual(links(withHeld.rows), [...links(plain.rows), link("held")]);
  assert.equal(body(withHeld.rows).at(-1)![9], "日期待核");
  assert.notEqual(withHeld.response.headers.etag, plain.response.headers.etag);
  assert.ok(![link("excluded"), link("rumour")].some((url) => withHeld.response.body.includes(url)));
});

test("the applied filters narrow the file as they narrow the page, held rounds included", async () => {
  const round = await exported(`daily/export.csv?key=${DAY}&round=${encodeURIComponent("A轮")}`);
  assert.deepEqual(links(round.rows), [link("yunlan")]);
  assert.equal(round.response.headers["content-disposition"], `attachment; filename="funding-daily-${DAY}-filtered.csv"`);
  const sector = await exported(`daily/export.csv?key=${DAY}&sector=${encodeURIComponent("人工智能")}&pending=1`);
  assert.deepEqual(links(sector.rows), [link("yunlan"), link("held")]);
  assert.equal(sector.response.headers["content-disposition"], `attachment; filename="funding-daily-${DAY}-filtered-with-pending.csv"`);
  const first = await exported(`daily/export.csv?key=${DAY}&round=${encodeURIComponent("A轮")}&round=bogus`);
  assert.deepEqual(links(first.rows), [link("yunlan")], "a repeated filter takes its first value, as the JSON does");
  // A filter that matches nothing still answers with the header.
  assert.deepEqual((await exported(`daily/export.csv?key=${DAY}&round=${encodeURIComponent("Pre-IPO")}`)).rows, [HEADER]);
});

test("the response matrix: anonymous 200, HEAD, 304, empty window, latest window, and problems without attachment headers", async () => {
  const ok = await exported(`daily/export.csv?key=${DAY}`);
  const etag = ok.response.headers.etag as string;
  assert.ok(etag);
  const head = await app.inject({ method: "HEAD", url: `/api/funding/daily/export.csv?key=${DAY}` });
  assert.equal(head.statusCode, 200);
  assert.equal(head.body, "");
  assert.equal(head.headers["content-disposition"], ok.response.headers["content-disposition"]);
  const revalidated = await app.inject({ method: "GET", url: `/api/funding/daily/export.csv?key=${DAY}`, headers: { "if-none-match": etag } });
  assert.equal(revalidated.statusCode, 304);

  // A window inside the table's range with nothing in it: a file of the header alone.
  const empty = await exported("daily/export.csv?key=2024-08-20");
  assert.equal(empty.response.statusCode, 200, empty.response.body);
  assert.deepEqual(empty.rows, [HEADER]);

  const latest = await exported("daily/export.csv");
  assert.equal(latest.response.statusCode, 200);
  const json = (await app.inject({ method: "GET", url: "/api/funding/daily" })).json();
  assert.match(String(latest.response.headers["content-disposition"]), new RegExp(`funding-daily-${json.window.key}\\.csv`));

  // A second `?` makes the first parameter's name `?pending`: no pending parameter, so nothing held is added.
  const doubled = await exported(`daily/export.csv??pending=1`);
  assert.equal(doubled.response.statusCode, 200);
  assert.doesNotMatch(String(doubled.response.headers["content-disposition"]), /with-pending/);
  const doubledPending = await exported(`daily/export.csv?key=${DAY}&?pending=1`);
  assert.equal(doubledPending.response.statusCode, 200);
  assert.equal(doubledPending.response.headers["content-disposition"], `attachment; filename="funding-daily-${DAY}.csv"`);

  const problems: Array<[string, number]> = [
    ["daily/export.csv?key=", 404], ["daily/export.csv?key=2024-02-30", 404], ["daily/export.csv?key=2999-01-01", 404],
    [`daily/export.csv?key=${DAY}&key=${DAY}`, 404],
    ["daily/export.csv?key=%00", 404], ["daily/export.csv?key=0000-01-01", 404], ["monthly/export.csv?key=0000-01&round=bogus", 404], ["weekly/export.csv?key=2024-W99", 404], ["monthly/export.csv?key=2024-13", 404],
    ["daily/export.csv?round=bogus", 400], ["daily/export.csv?sector=bogus", 400],
    [`daily/export.csv?key=${DAY}&pending=0`, 400], [`daily/export.csv?key=${DAY}&pending=`, 400],
    [`daily/export.csv?key=${DAY}&pending=1&pending=1`, 400], [`daily/export.csv?key=${DAY}&pending=1&pending=0`, 400], [`daily/export.csv?key=${DAY}&pending=true`, 400],
    [`daily/export.csv?key=${DAY}&round=%00`, 400],
  ];
  for (const [path, status] of problems) {
    const { response } = await exported(path);
    assert.equal(response.statusCode, status, path);
    assert.match(String(response.headers["content-type"]), /application\/problem\+json/, path);
    assert.equal(response.headers["content-disposition"], undefined, path);
  }
});

test("the file follows the read guard: a withdrawn supporting or primary report changes it and its ETag", async () => {
  const before = await exported(`daily/export.csv?key=${DAY}&pending=1`);
  const etag = before.response.headers.etag as string;
  assert.equal(body(before.rows)[0]![6], "多源口径不一");

  // A withdrawn supporting report hides its whole row at once; the next rebuild brings it back without the dispute.
  await setVisibility(ids["jichuan-other"]!, { visibility: "withdrawn", reason: "撤回", version: 0 }, "test");
  const supporting = await app.inject({ method: "GET", url: `/api/funding/daily/export.csv?key=${DAY}&pending=1`, headers: { "if-none-match": etag } });
  assert.equal(supporting.statusCode, 200, "the guarded read comes before the ETag comparison");
  assert.notEqual(supporting.headers.etag, etag);
  assert.deepEqual(links(parseCsv(supporting.body)), [link("yunlan"), link("held")]);
  await rebuildFundingRounds();
  await sql`UPDATE funding_rounds SET date_status = 'excluded' WHERE primary_article_id = ${ids.excluded!}`;
  const rebuilt = parseCsv((await app.inject({ method: "GET", url: `/api/funding/daily/export.csv?key=${DAY}&pending=1` })).body);
  assert.equal(body(rebuilt)[0]![6], "");
  assert.equal(body(rebuilt)[0]![11], "导出测试源甲");

  // Primary reports: the counted round and the held one disappear at once, before any rebuild.
  await setVisibility(ids.jichuan!, { visibility: "withdrawn", reason: "撤回", version: 0 }, "test");
  await setVisibility(ids.held!, { visibility: "withdrawn", reason: "撤回", version: 0 }, "test");
  const primary = await exported(`daily/export.csv?key=${DAY}&pending=1`);
  assert.deepEqual(links(primary.rows), [link("yunlan")]);
  assert.ok(!primary.response.body.includes("霁川") && !primary.response.body.includes("旧闻公司"));
});

test("cells that a spreadsheet would run as formulas get an apostrophe, in every column; commas, quotes and breaks survive byte for byte", () => {
  const row = (fields: Partial<FundingWindowRow>): FundingWindowRow => ({
    id: "fixture-id", title: "标题", summary: "摘要", disclosedOn: DAY, publishedAt: `${DAY}T05:00:00Z`, dateOnly: false,
    source: { name: "源" }, company: "公司", roundLabel: "A轮", roundKey: "A", filterBucket: "A轮", publishers: ["源"],
    amount: null, amountTier: null, investors: [], sectors: [], supplementedOn: null, amountDisclosures: [], dateStatus: "current",
    dates: { discoveredAt: "", sourcePublishedAt: "", sourcePrecision: "day", stated: null, firstCredible: { on: DAY, precision: "day", basis: "source", articleId: "fixture-id" }, conflicts: [] },
    ...fields,
  });
  const lead = ["=1+1", "+1", "-1", "@SUM(A1)", "\tx", "\rx", "\nx", "＝1", "＋1", "－1", "＠x", "  =1", "　＝1", " \t-1", " \tx", " \rx", "　\nx", "\u00a0\t=1"];
  const csv = fundingCsv(lead.map((value) => row({ company: value, title: value, summary: value, investors: [value], publishers: [value], amount: value })));
  const cells = parseCsv(csv).slice(1).map((r) => r[1]!);
  assert.deepEqual(cells, lead.map((value) => `'${value}`));
  for (const value of [" \tx", " \rx", "　\nx"]) assert.ok(csv.includes(`"'${value}"`), JSON.stringify(value));
  for (const record of parseCsv(csv).slice(1)) for (const index of [1, 4, 7, 11, 12, 13]) assert.ok(record[index]!.startsWith("'"), `column ${index}`);
  const plain = fundingCsv([row({ company: "a,b", summary: 'say "hi"\r\nnext', amount: null, investors: ["甲", "乙"], title: "x=y", sectors: [] })]);
  assert.equal(plain, `\uFEFF${HEADER.map((h) => `"${h}"`).join(",")}\r\n"${DAY}","a,b","A轮","A轮","","","","甲 | 乙","","已计入","","源","x=y","say ""hi""\r\nnext","${itemUrl("fixture-id")}"\r\n`);
  assert.equal(fundingCsv([]), `\uFEFF${HEADER.map((h) => `"${h}"`).join(",")}\r\n`);
  assert.equal(fundingExportName("weekly", WEEK, { filtered: true, pending: true }), `funding-weekly-${WEEK}-filtered-with-pending.csv`);
});

test("no export address reaches the sitemap, IndexNow or llms.txt", async () => {
  const sitemap = await app.inject({ method: "GET", url: "/sitemap.xml" });
  assert.equal(sitemap.statusCode, 200);
  const children = [...sitemap.body.matchAll(/<loc>[^<]*?(\/sitemaps\/[^<]+)<\/loc>/g)].map(([, path]) => path!);
  const parts = [sitemap.body];
  for (const path of children) {
    const child = await app.inject({ method: "GET", url: path });
    assert.equal(child.statusCode, 200, path);
    parts.push(child.body);
  }
  const all = parts.join("\n");
  for (const kind of ["daily", "weekly", "monthly"]) assert.ok(all.includes(`/${kind}/${{ daily: DAY, weekly: WEEK, monthly: MONTH }[kind as "daily"]}`), `the ${kind} window is listed`);
  assert.doesNotMatch(all, /export\.csv/);
  const entries = await loadDiscoveryEntries();
  assert.ok(entries.some((entry) => entry.loc === `/daily/${DAY}`), "IndexNow reads these entries, and the funding windows are among them");
  assert.deepEqual(entries.filter((entry) => entry.loc.includes("export.csv")), []);
  const llms = await app.inject({ method: "GET", url: "/llms.txt" });
  assert.equal(llms.statusCode, 200);
  assert.match(llms.body, /融资日报/);
  assert.doesNotMatch(llms.body, /export\.csv/);
});

test("withdrawing the report a held round's date evidence rests on changes the file before any rebuild", async () => {
  const path = "daily/export.csv?key=2024-09-18&pending=1";
  const held = await exported(path);
  assert.deepEqual(links(held.rows), [link("reprint")]);
  assert.equal(body(held.rows)[0]![9], "日期待核", "the same round, more than a year earlier, holds it");
  const etag = held.response.headers.etag as string;

  await setVisibility(ids.evidence!, { visibility: "withdrawn", reason: "撤回", version: 0 }, "test");
  const stale = await app.inject({ method: "GET", url: `/api/funding/${path}`, headers: { "if-none-match": etag } });
  assert.equal(stale.statusCode, 200, "the guarded read comes before the ETag comparison");
  assert.notEqual(stale.headers.etag, etag);
  assert.deepEqual(links(parseCsv(stale.body)), [], "the held row is not served with a withdrawn report as its evidence");

  await rebuildFundingRounds();
  const rebuilt = await exported("daily/export.csv?key=2024-09-18");
  assert.deepEqual(links(rebuilt.rows), [link("reprint")]);
  assert.equal(body(rebuilt.rows)[0]![9], "已计入", "with the evidence gone the round counts");
});
