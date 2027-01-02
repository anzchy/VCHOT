// The trial of the model step before it is ever called on its own (issue #100; docs/plans/100-landscape-model-segments.md,
// section 10): the same prompt, checks, receipts and budgets as the step, on a frozen sample that people label first.
//
//   sample: takes the funding exports (the month windows' CSV files) and keeps the counted fundings of the landscape.
//     Those the names already match are the control group; of the others 15 drawn at random are for tuning the prompt
//     and the rest are the exam, a company's fundings always in one group. Writes sample.json, and labels.csv and
//     labels-second.csv for the people who label: neither says what the names matched, nor the group.
//   run: asks about the groups named. Without --max-calls it sends nothing and prints what would be sent, to which
//     model. With it the run stops once that many requests have been sent from this database for the trial, by this run
//     and every earlier one, answered or not; an answer already paid for is read again without a request.
//
//   npm run trial -w @aihot/landscape -- sample --export /path/2026-11.csv --export /path/2026-12.csv --out /path/outside
//   npm run trial -w @aihot/landscape -- run --sample /path/sample.json --groups tune|exam,control [--max-calls N --out /path/new.json]
//
// Everything is written as new files outside the repository, readable by their owner only. `run` works only on a
// database on this machine, and writes nothing there but receipts.
import { readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { nameKey, namesOf, titleLegalName } from "@aihot/contracts/company-names";
import { modelCallsEnabled } from "@aihot/backend/config";
import { closeDb, sql } from "@aihot/backend/db";
import { modelFor } from "@aihot/backend/editorial/models";
import { sha256, stableJson } from "@aihot/backend/lib/ids";
import { installModules } from "@aihot/backend/modules";
import { MODELS } from "@aihot/backend/providers/llm";
import { completeReceipt, failureKind, stopsBatchRun } from "@aihot/backend/providers/receipts";
import { assertLocalDatabase, assertNewPrivatePath, writePrivate } from "../../../scripts/funding-structured-replay.ts";
import { landscapeMatcher } from "../backend/matching.ts";
import { askPlacement, PLACE_CALL, placeRequest, readPlacement } from "../backend/place.ts";
import { companyNames, loadRosters, type Landscape } from "../backend/roster.ts";
import landscapeModule from "../server.ts";

const PURPOSE = "eval_landscape_place";
const GROUPS = ["tune", "exam", "control"] as const;
type Group = typeof GROUPS[number];
/** How many fundings the prompt may be tuned on, and how many a second person labels. */
const TUNE = 15;
const SECOND = 10;

interface SampleItem {
  /** Its number on the sheets. */
  n: number;
  id: string;
  group: Group;
  disclosedOn: string;
  company: string;
  title: string;
  summary: string | null;
  url: string;
  /** The listed company its names match (control), else null. */
  matched: string | null;
}
interface Sample { landscape: string; rosterVersion: string; items: SampleItem[] }

const COLUMNS = ["披露日期", "公司", "赛道", "状态", "标题", "摘要", "链接"] as const;

/** An export's rows (modules/funding/backend/export.ts): every cell quoted, and one that looks like a formula led by a single quote. */
function exportRows(file: string): Array<Record<typeof COLUMNS[number], string>> {
  const rows: string[][] = [[]];
  for (const [, cell, end] of readFileSync(file, "utf8").matchAll(/"((?:[^"]|"")*)"(,|\r?\n|$)/g)) {
    rows.at(-1)!.push(cell!.replaceAll('""', '"').replace(/^'(?=\s*[=+\-@＝＋－＠])/, ""));
    if (end !== ",") rows.push([]);
  }
  const [header, ...body] = rows.filter((cells) => cells.length);
  const at = COLUMNS.map((name) => header?.indexOf(name) ?? -1);
  if (at.includes(-1)) throw new Error(`不是融资窗口的导出文件，缺少列 ${COLUMNS.filter((_, i) => at[i] === -1).join("、")}: ${file}`);
  return body.map((cells) => Object.fromEntries(COLUMNS.map((name, i) => [name, cells[at[i]!]!])) as Record<typeof COLUMNS[number], string>);
}

/** An order nobody chose, the same each time. */
const drawn = <T extends { id: string }>(items: T[]) => items.toSorted((a, b) => sha256(a.id) < sha256(b.id) ? -1 : 1);

function makeSample(landscape: Landscape, files: readonly string[]): Sample {
  const { includes, match } = landscapeMatcher(landscape);
  const found = new Map(files.flatMap(exportRows).filter((row) => row.状态 === "已计入" && includes({ sectors: row.赛道.split(" | ") })).map((row) => {
    const id = row.链接.split("/").at(-1)!;
    return [id, { id, disclosedOn: row.披露日期, company: row.公司, title: row.标题, summary: row.摘要 || null, url: row.链接 }] as const;
  }));
  const items = drawn([...found.values()]).map((item, i) => {
    const names = namesOf(item.company, item.summary ?? "");
    return { n: i + 1, ...item, names, matched: match({ names, legal: legalOf(item.company) }) };
  });
  const companies: Array<typeof items> = [];
  for (const item of items.filter(({ matched }) => !matched)) {
    const same = companies.find((group) => group.some(({ names }) => names.some((name) => item.names.includes(name))));
    if (same) same.push(item);
    else companies.push([item]);
  }
  const tune = new Set<number>();
  for (const group of companies) if (tune.size + group.length <= TUNE) for (const { n } of group) tune.add(n);
  return { landscape: landscape.slug, rosterVersion: landscape.version, items: items.map(({ names: _, ...item }) => ({ ...item, group: item.matched ? "control" : tune.has(item.n) ? "tune" : "exam" })) };
}

const legalOf = (company: string) => {
  const legal = titleLegalName(company);
  return legal && nameKey(legal);
};

const SHEET = ["题号", "披露日期", "公司", "标题", "摘要", "链接", "是不是名录里的公司", "主环节", "相关环节", "并列产品", "备注"];

/** A sheet to label, for a spreadsheet: a cell that would run as a formula is led by a single quote, as in the export. */
function sheet(items: readonly SampleItem[]): string {
  const rows = items.map(({ n, disclosedOn, company, title, summary, url }) => [String(n), disclosedOn, company, title, summary ?? "", url, "", "", "", "", ""]);
  return `\uFEFF${[SHEET, ...rows].map((cells) => cells.map((cell) => `"${(/^\s*[=+\-@＝＋－＠]/.test(cell) ? `'${cell}` : cell).replaceAll('"', '""')}"`).join(",")).join("\r\n")}\r\n`;
}

async function sample(files: readonly string[], out: string, slug: string) {
  const [json, labels, second] = ["sample.json", "labels.csv", "labels-second.csv"].map((file) => assertNewPrivatePath(path.join(out, file)));
  const made = makeSample(landscapeOf(slug), files);
  const companies = new Set<string>();
  const again = made.items.filter(({ group, company }) => group === "exam" && !companies.has(nameKey(company)) && companies.add(nameKey(company))).slice(0, SECOND);
  await writePrivate(json!, made);
  await writeFile(labels!, sheet(made.items), { mode: 0o600, flag: "wx" });
  await writeFile(second!, sheet(again), { mode: 0o600, flag: "wx" });
  console.log(JSON.stringify({ fundings: made.items.length, ...Object.fromEntries(GROUPS.map((group) => [group, made.items.filter((item) => item.group === group).length])), second: again.length, out }, null, 2));
}

function landscapeOf(slug: string): Landscape {
  const landscape = loadRosters().find((one) => one.slug === slug);
  if (!landscape) throw new Error(`没有这张图谱: ${slug}`);
  return landscape;
}

/** The roster as the item is asked about: a listed company matched by an alias is asked about without it, as the names already know it. */
function rosterFor(landscape: Landscape, { matched, company, summary }: SampleItem): Landscape {
  if (!matched) return landscape;
  const names = namesOf(company, summary ?? "");
  return { ...landscape, companies: landscape.companies.map((one) => one.id !== matched ? one : {
    ...one, aliases: one.aliases.filter((alias) => !namesOf(alias, "").some((name) => names.includes(name))),
  }) };
}

const plain = (text: string) => text.normalize("NFKC").toLowerCase().replace(/\s+/g, "");

/** The model and every setting that shapes its answers, to fix the step to later; extra settings by their hash only. */
async function modelSettings() {
  const preset = await modelFor("landscapePlace");
  const { service, model, reasoningTokens, jsonMode, extra } = MODELS[preset]!;
  return { preset, service, model, ...PLACE_CALL, reasoningTokens: reasoningTokens ?? 0, jsonMode: jsonMode ?? false, extraHash: sha256(stableJson(extra ?? null)) };
}

/** The requests sent from this database for the trial so far, answered or not. */
async function sentSoFar(): Promise<number> {
  const [row] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM receipt_attempts a JOIN receipts r ON r.id = a.receipt_id WHERE r.purpose = ${PURPOSE}`;
  return row!.n;
}

async function run(file: string, groups: readonly string[], limit: string | undefined, out: string | undefined) {
  assertLocalDatabase(process.env.DATABASE_URL ?? "");
  if (!groups.length || groups.some((group) => !GROUPS.includes(group as Group))) throw new Error(`--groups 只能是 ${GROUPS.join("、")}，可以用逗号写几个`);
  const sampled = JSON.parse(readFileSync(file, "utf8")) as Sample;
  const landscape = landscapeOf(sampled.landscape);
  const items = sampled.items.filter(({ group }) => groups.includes(group));
  const funding = (item: SampleItem) => ({ ...item, legal: legalOf(item.company) });
  const model = await modelSettings();
  const requests = items.map((item) => placeRequest(rosterFor(landscape, item), funding(item)));
  const about = { landscape: landscape.slug, rosterVersion: landscape.version, sampleHash: sha256(stableJson(sampled)), groups, promptVersion: requests[0]?.promptVersion, model };
  if (limit === undefined) {
    const characters = (part: "system" | "user") => requests.reduce((sum, request) => sum + request[part].length, 0);
    console.log(JSON.stringify({ ...about, calls: items.length, sentBefore: await sentSoFar(), characters: { system: characters("system"), user: characters("user") },
      modelCallsEnabled: modelCallsEnabled(), note: "只是检查，没有发出请求" }, null, 2));
    return;
  }
  if (!/^[1-9]\d*$/.test(limit)) throw new Error("--max-calls 须是正整数：这个数据库里试跑累计最多发几次请求");
  if (!out) throw new Error("需要 --out（仓库以外的新文件）");
  const target = assertNewPrivatePath(out);
  if (!modelCallsEnabled()) throw new Error("MODEL_CALLS_ENABLED 没有打开，不能试跑");

  let stopped: string | null = null;
  const answers = [];
  for (const item of items) {
    const { n, id, group, company, matched } = item;
    const about = { n, id, group, company, matched };
    // Read again before each call, so a request that failed, or another run's, is counted as well.
    if (!stopped && await sentSoFar() >= Number(limit)) stopped = "max-calls";
    if (stopped) { answers.push({ ...about, error: `skipped:${stopped}` }); continue; }
    const roster = rosterFor(landscape, item);
    try {
      const { content, receiptId, reused, usage } = await askPlacement({ landscape: roster, funding: funding(item), model: model.preset, purpose: PURPOSE, subject: `${landscape.slug}:${id}` });
      await completeReceipt(sql, receiptId);
      const placement = readPlacement(content, roster, funding(item));
      const recognised = roster.companies.find((one) => one.id === placement.company.id);
      // Whether the report itself gives one of the listed names, or the model knew the company some other way.
      const named = recognised ? companyNames(recognised).some((name) => plain(`${item.title}\n${item.summary ?? ""}`).includes(name)) : null;
      answers.push({ ...about, ...placement, named, content, usage, reused, receiptId });
    } catch (error) {
      const kind = failureKind(error);
      if (kind === "other") throw error;
      if (stopsBatchRun(error)) stopped = kind;
      answers.push({ ...about, error: kind, message: (error as Error).message });
    }
  }
  const sent = await sentSoFar();
  await writePrivate(target, { ...about, limit: Number(limit), sent, items: answers });
  console.log(JSON.stringify({ calls: items.length, answered: answers.filter((one) => "outcome" in one).length, stopped, sent, out: target }, null, 2));
}

async function main() {
  installModules([landscapeModule]);
  const [command, ...args] = process.argv.slice(2);
  const { values } = parseArgs({ args, options: {
    export: { type: "string", multiple: true }, out: { type: "string" }, landscape: { type: "string", default: "embodied-ai" },
    sample: { type: "string" }, groups: { type: "string" }, "max-calls": { type: "string" },
  } });
  if (command === "sample") {
    if (!values.export?.length || !values.out) throw new Error("sample 需要 --export（可以写几次）和 --out（仓库以外的目录）");
    await sample(values.export, values.out, values.landscape);
  } else if (command === "run") {
    if (!values.sample || !values.groups) throw new Error("run 需要 --sample 和 --groups");
    await run(values.sample, values.groups.split(","), values["max-calls"], values.out);
  } else throw new Error("命令只能是 sample 或 run");
}

try {
  await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 2;
} finally {
  await closeDb();
}
