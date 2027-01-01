// The trial of the model step on a frozen sample (issue #100), run as its owner runs it, against a local stub: where it
// refuses to start, that it stops at its limit, and what it leaves. Companies and reports are invented, except that the
// control rows name listed companies, as the site's roster is the one on trial.
import { stub, Reply } from "../../../tests/setup.ts";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { closeDb, sql } from "@aihot/backend/db";
import { loadRosters } from "../backend/roster.ts";

const SCRIPT = path.join(import.meta.dirname, "../scripts/trial.ts");
const SECRET = "extra-setting-of-the-deployment";
let answer: (hit: number, user: { company: string; title: string }, system: string) => unknown;
const provider = await stub((hit, { body }) => {
  const [system, user] = (JSON.parse(body) as { messages: Array<{ content: string }> }).messages;
  return answer(hit, JSON.parse(user!.content), system!.content);
});
after(async () => { await provider.close(); await closeDb(); });

async function trial(args: string[], env: NodeJS.ProcessEnv = {}) {
  // A run that should have been refused may wait for a database that is not there.
  const child = spawn(process.execPath, [SCRIPT, ...args], {
    timeout: 20_000,
    env: { ...process.env, NODE_TEST_CONTEXT: undefined, MODEL_CALLS_ENABLED: "true", LLM_BASE_URL: `${provider.url}/v1`, LLM_API_KEY: "test-key", LLM_MODEL: "fictional-model",
      LLM_REASONING_TOKENS: "300", LLM_EXTRA_JSON: JSON.stringify({ note: SECRET }), ...env },
  });
  let out = "", err = "";
  child.stdout.on("data", (chunk) => { out += chunk; });
  child.stderr.on("data", (chunk) => { err += chunk; });
  const code = await new Promise((resolve) => child.on("close", resolve));
  return { code, out, err };
}

/** An export as the site gives it (modules/funding/backend/export.ts). */
const csv = (rows: Array<[day: string, company: string, sectors: string, title: string, summary: string, id: string, status?: string]>) => "\uFEFF" + [
  ["披露日期", "公司", "轮次标签", "筛选档位", "金额", "金额精度", "金额口径", "投资方", "赛道", "状态", "补充日期", "报道媒体", "标题", "摘要", "链接"],
  ...rows.map(([day, company, sectors, title, summary, id, status = "已计入"]) => [day, company, "A轮", "A轮", "", "", "", "", sectors, status, "", "虚构媒体", title, summary, `https://site.example/items/${id}`]),
].map((cells) => cells.map((cell) => `"${cell.replaceAll('"', '""')}"`).join(",") + "\r\n").join("");

const roster = loadRosters().find(({ slug }) => slug === "embodied-ai")!;
const listed = roster.companies.find(({ aliases }) => aliases.length)!;
const plain = roster.companies.find(({ id, aliases }) => id !== listed.id && !aliases.length)!;

let dir = "";
let sampleFile = "";
interface Item { n: number; id: string; group: string; company: string; title: string; summary: string | null; matched: string | null }
let items: Item[] = [];
before(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "landscape-trial-"));
  const november = path.join(dir, "november.csv"), december = path.join(dir, "december.csv");
  const unlisted = Array.from({ length: 30 }, (_, i) => `虚构甲${i}号机器人`);
  await writeFile(november, csv([
    ["2026-11-26", listed.aliases[0]!, "具身智能 | 人工智能", `${listed.aliases[0]}完成A轮融资`, "虚构摘要", "control-alias"],
    ["2026-11-27", plain.shortName, "人形机器人", `${plain.shortName}完成A轮融资`, "虚构摘要", "control-plain"],
    ["2026-11-28", "虚构芯片", "半导体", "虚构芯片完成A轮融资", "虚构摘要", "other-sector"],
    ["2026-11-28", "虚构待核", "具身智能", "虚构待核完成A轮融资", "虚构摘要", "held", "日期待核"],
  ]));
  await writeFile(december, csv([
    ...unlisted.map((name, i) => ["2026-12-05", name, "具身智能", `${name}完成A轮融资`, i ? `${name}研发"灵巧手"，\n也做关节。` : "", `unlisted-${i}`] as [string, string, string, string, string, string]),
    ...unlisted.slice(1, 9).map((name, i) => ["2026-12-20", name, "具身智能", `${name}完成B轮融资`, "虚构摘要", `unlisted-${i + 1}-again`] as [string, string, string, string, string, string]),
    // The same row in two exports is one funding.
    ["2026-11-27", plain.shortName, "人形机器人", `${plain.shortName}完成A轮融资`, "虚构摘要", "control-plain"],
  ]));
  const made = await trial(["sample", "--export", november, "--export", december, "--out", dir]);
  assert.equal(made.code, 0, made.err);
  sampleFile = path.join(dir, "sample.json");
  items = JSON.parse(await readFile(sampleFile, "utf8")).items;
});

test("the sample is the exports' counted fundings of the landscape, in groups that keep a company together, with blind sheets to label", async () => {
  const ids = (group: string) => items.filter((item) => item.group === group).map(({ id }) => id).sort();
  assert.deepEqual(ids("control"), ["control-alias", "control-plain"]);
  assert.deepEqual([ids("tune").length, ids("exam").length], [15, 23]);
  const groupOf = (id: string) => items.find((item) => item.id === id)!.group;
  for (let i = 1; i < 9; i++) assert.equal(groupOf(`unlisted-${i}`), groupOf(`unlisted-${i}-again`), `${i}`);
  assert.deepEqual(items.map(({ n }) => n), items.map((_, i) => i + 1));
  assert.equal(items.find(({ id }) => id === "unlisted-0")!.summary, null);
  assert.match(items.find(({ id }) => id === "unlisted-1")!.summary!, /研发"灵巧手"，\n也做关节。/);

  const sheet = await readFile(path.join(dir, "labels.csv"), "utf8");
  assert.ok(sheet.startsWith('\uFEFF"题号","披露日期","公司","标题","摘要","链接","是不是名录里的公司","主环节","相关环节","并列产品","备注"\r\n'));
  for (const { id } of items) assert.ok(sheet.includes(`/items/${id}"`), id);
  // Whoever labels is not told which rows the names already matched.
  assert.ok(!/"(?:control|exam|tune)"/.test(sheet) && !sheet.includes(listed.id));
  const second = (await readFile(path.join(dir, "labels-second.csv"), "utf8")).split("\r\n").slice(1, -1);
  const of = second.map((line) => items.find(({ n }) => n === Number(/^"(\d+)"/.exec(line)![1]))!);
  assert.equal(new Set(of.map(({ company }) => company)).size, 10);
  assert.ok(of.every(({ group }) => group === "exam"));
  for (const file of ["sample.json", "labels.csv", "labels-second.csv"]) assert.equal((await stat(path.join(dir, file))).mode & 0o777, 0o600);
  const again = await trial(["sample", "--export", path.join(dir, "december.csv"), "--out", dir]);
  assert.equal(again.code, 2);
  assert.match(again.err, /已存在/);
});

/** Every table but the receipts', with its rows. */
async function business() {
  const tables = await sql<{ name: string }[]>`SELECT format('%I.%I', schemaname, tablename) AS name FROM pg_tables
    WHERE schemaname NOT IN ('pg_catalog', 'information_schema') AND tablename NOT IN ('receipts', 'receipt_attempts') ORDER BY 1`;
  const rows: Record<string, string> = {};
  for (const { name } of tables) rows[name] = (await sql.unsafe(`SELECT md5(coalesce(string_agg(t::text, '|' ORDER BY t::text), '')) AS hash FROM ${name} t`))[0]!.hash;
  assert.ok("public.funding_rounds" in rows);
  return rows;
}
const out = (name: string) => path.join(dir, name);

test("without a limit it sends nothing and says what a run would be", async () => {
  const hits = provider.hits();
  const checked = await trial(["run", "--sample", sampleFile, "--groups", "exam,control"], { MODEL_CALLS_ENABLED: "false" });
  assert.equal(checked.code, 0, checked.err);
  const plan = JSON.parse(checked.out);
  assert.deepEqual([plan.calls, plan.sentBefore, plan.modelCallsEnabled, plan.model.model], [25, 0, false, "fictional-model"]);
  assert.ok(plan.characters.system > 4000 && plan.characters.user > 0);
  assert.equal(provider.hits(), hits);
  assert.equal((await sql`SELECT 1 FROM receipts WHERE purpose = 'eval_landscape_place'`).length, 0);
});

test("it refuses to start on a database elsewhere, with its output in the repository or over a file, or with no honest limit", async () => {
  const hits = provider.hits();
  const run = (more: string[], env: NodeJS.ProcessEnv = {}) => trial(["run", "--sample", sampleFile, "--groups", "tune", ...more], env);
  const inside = path.join(import.meta.dirname, "trial-result.json");
  const refused: Array<[RegExp, ReturnType<typeof run>]> = [
    [/只在本机数据库上运行/, run(["--max-calls", "1", "--out", out("no.json")], { DATABASE_URL: "postgres://u@db.example.com:5432/vchot" })],
    [/只在本机数据库上运行/, run(["--max-calls", "1", "--out", out("no.json")], { DATABASE_URL: "" })],
    [/不能放进仓库/, run(["--max-calls", "1", "--out", inside])],
    [/已存在/, run(["--max-calls", "1", "--out", sampleFile])],
    [/--out/, run(["--max-calls", "1"])],
    ...["0", "-1", "1.5", "many", ""].map((limit): [RegExp, ReturnType<typeof run>] => [/--max-calls/, run([`--max-calls=${limit}`, "--out", out("no.json")])]),
    [/MODEL_CALLS_ENABLED/, run(["--max-calls", "1", "--out", out("no.json")], { MODEL_CALLS_ENABLED: "false" })],
    [/--groups/, trial(["run", "--sample", sampleFile, "--groups", "everything"])],
  ];
  for (const [says, started] of refused) {
    const { code, err } = await started;
    assert.equal(code, 2, err);
    assert.match(err, says);
  }
  assert.equal(provider.hits(), hits);
  assert.ok(!existsSync(inside) && !existsSync(out("no.json")));
});

test("it stops at the limit, over every run on this database, and writes the answers outside the site's tables only", async () => {
  const before = await business();
  const hits = provider.hits();
  const tune = items.filter(({ group }) => group === "tune");
  answer = (hit, { title }) => hit - hits === 1 ? new Reply(400, { error: { message: "refused" } }) : hit - hits === 2 ? { choices: [{ message: { content: "" } }] } : {
    choices: [{ message: { content: JSON.stringify({ company: { answer: "none" }, segment: { answer: "placed", primary: "dexterous-hand", related: [], quote: title } }) }, finish_reason: "stop" }],
    usage: { prompt_tokens: 100, completion_tokens: 20 },
  };
  const first = await trial(["run", "--sample", sampleFile, "--groups", "tune", "--max-calls", "4", "--out", out("first.json")]);
  assert.equal(first.code, 0, first.err);
  assert.equal(provider.hits() - hits, 4, "a request without an answer counts too");
  const result = JSON.parse(await readFile(out("first.json"), "utf8"));
  assert.equal((await stat(out("first.json"))).mode & 0o777, 0o600);
  assert.deepEqual(result.items.map(({ error }: { error?: string }) => error ?? null), ["refused", "unusable", null, null, ...Array(11).fill("skipped:max-calls")]);
  assert.deepEqual(result.items.map(({ n }: { n: number }) => n), tune.map(({ n }) => n));
  const placed = result.items[2];
  assert.deepEqual([placed.outcome, placed.segment.primary, placed.segment.quote, placed.company.answer, placed.reason], ["judged", "dexterous-hand", tune[2]!.title, "none", null]);
  assert.deepEqual(placed.usage, { prompt_tokens: 100, completion_tokens: 20 });

  // What the step's fixed model is to be set as, without the deployment's own words.
  const { extraHash, ...model } = result.model;
  assert.deepEqual(model, { preset: "default", service: "llm", model: "fictional-model", temperature: 0, maxTokens: 1500, reasoningTokens: 300, jsonMode: true });
  assert.match(extraHash, /^[0-9a-f]{64}$/);
  assert.ok(!JSON.stringify(result).includes(SECRET) && !JSON.stringify(result).includes("test-key"));
  assert.match(result.promptVersion, /^landscape-place@/);
  assert.equal(result.rosterVersion, roster.version);

  const spent = await trial(["run", "--sample", sampleFile, "--groups", "exam", "--max-calls", "4", "--out", out("spent.json")]);
  assert.equal(spent.code, 0, spent.err);
  assert.equal(provider.hits() - hits, 4, "the runs before count against the same limit");

  const more = await trial(["run", "--sample", sampleFile, "--groups", "tune", "--max-calls", "7", "--out", out("more.json")]);
  assert.equal(more.code, 0, more.err);
  assert.equal(provider.hits() - hits, 7);
  const again = JSON.parse(await readFile(out("more.json"), "utf8")).items;
  assert.deepEqual(again.slice(0, 6).map(({ reused, error }: { reused?: boolean; error?: string }) => error ?? reused), [false, false, true, true, false, "skipped:max-calls"], "answers already paid for are read again");
  assert.deepEqual(await business(), before);
  const receipts = await sql<{ purpose: string; n: number }[]>`SELECT purpose, sum(attempts)::int AS n FROM receipts GROUP BY purpose`;
  assert.deepEqual(receipts.map((row) => ({ ...row })), [{ purpose: "eval_landscape_place", n: 7 }]);
});

test("a listed company is asked about without the alias that matched it, and a recognised one says whether the report names it", async () => {
  const systems = new Map<string, string>();
  answer = (_hit, { company, title }, system) => {
    systems.set(company, system);
    return { choices: [{ message: { content: JSON.stringify({ company: { answer: "same", id: company === plain.shortName ? plain.id : listed.id, quote: title }, segment: { answer: "insufficient" } }) } }] };
  };
  const { code, err } = await trial(["run", "--sample", sampleFile, "--groups", "control", "--max-calls", "100", "--out", out("control.json")]);
  assert.equal(code, 0, err);
  const line = (system: string) => system.split("\n").find((one) => one.startsWith(`${listed.id}｜`))!.split("｜");
  assert.ok(!line(systems.get(listed.aliases[0]!)!)[2]!.split("、").includes(listed.aliases[0]!));
  assert.ok(line(systems.get(plain.shortName)!)[2]!.split("、").includes(listed.aliases[0]!), "the others keep the roster as it is");
  const control: Array<{ id: string; matched: string; company: { id: string }; named: boolean }> = JSON.parse(await readFile(out("control.json"), "utf8")).items;
  assert.deepEqual(control.map(({ id, matched, company, named }) => [id, matched, company.id, named]).sort(), [
    ["control-alias", listed.id, listed.id, false], ["control-plain", plain.id, plain.id, true],
  ]);
});

test("a provider that is down ends the run", async () => {
  const hits = provider.hits();
  answer = () => new Reply(503, { error: { message: "down" } });
  const { code, err } = await trial(["run", "--sample", sampleFile, "--groups", "exam", "--max-calls", "100", "--out", out("down.json")]);
  assert.equal(code, 0, err);
  assert.equal(provider.hits() - hits, 1);
  const errors = JSON.parse(await readFile(out("down.json"), "utf8")).items.map(({ error }: { error: string }) => error);
  assert.deepEqual([errors[0], ...new Set(errors.slice(1))], ["outage", "skipped:outage"]);
});
