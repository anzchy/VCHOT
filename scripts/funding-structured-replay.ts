// Structured funding-field experiment, offline (#71, second part). Two steps feed scripts/eval-funding-fields.ts:
//
//   export: pairs the open dev samples of a set with their original text, read from a local database. Only the
//     set's own ids are read (WHERE article_id = ANY(ids), in a read-only transaction; never a table scan); an id
//     outside the set, an article that is withdrawn or missing, a published Chinese text that differs from the dev
//     sample, and a Chinese projection made from an older original are refused, each with its reason. The result
//     is a --pairs file and a check file, written outside the repository and readable by their owner only.
//   run: a stand-alone experiment step reads the same reports through the paid-request path (receipts, budgets,
//     the model circuit), on the model the structure step uses, with its own prompt and output shape; the
//     production prompts and steps are not touched. A call switched off, over budget or with the provider down
//     stops the run; any other failure is archived for its report, which then keeps the rules' result. A cap in
//     yuan, at most the monthly model budget, stops the run before a request it could exceed; without a tariff for
//     the model nothing runs. The archive is a --model file; it is "fixture" unless --real is given.
//
//   node scripts/funding-structured-replay.ts export --set labels|holdout-r2 --out DIR [--ids a,b] [--fixture]
//   node scripts/funding-structured-replay.ts run --set labels|holdout-r2 --pairs FILE --out FILE --max-yuan N
//     [--price-in 元/百万token --price-out 元/百万token] [--real]
//   node scripts/eval-funding-fields.ts --set ... --pairs FILE --model FILE [--price-in ... --price-out ... --monthly-reports N]
//
// Both steps run only on a database on this machine (DATABASE_URL on a loopback host). Nothing here reads a .env
// file: a real run needs MODEL_CALLS_ENABLED=true and the model's credentials in the environment of that run.
import { chmod, writeFile } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { performance } from "node:perf_hooks";
import { readFileSync } from "node:fs";
import { z } from "zod";
import { closeDb, sql } from "@aihot/backend/db";
import { modelRoute } from "@aihot/backend/editorial/models";
import { chatJson, MODELS } from "@aihot/backend/providers/llm";
import { priceFor } from "@aihot/backend/providers/prices";
import { failureKind, stopsBatchRun } from "@aihot/backend/providers/receipts";
import { reportVersion, type EvidenceLayer, type LayeredReport } from "../modules/funding/backend/evidence.ts";
import { confirmedReports, MONTHLY_BUDGET, sampleReports, type Archive, type ArchiveItem, type Pairs, type SetName } from "./eval-funding-fields.ts";

const ROOT = path.join(import.meta.dirname, "..");
const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);

/** The replay reads and writes only a database on this machine, never a production one. */
export function assertLocalDatabase(url: string): void {
  let host: string | null = null;
  try {
    host = new URL(url).hostname;
  } catch {
    host = null;
  }
  if (!host || !LOOPBACK.has(host)) throw new Error("结构化回放只在本机数据库上运行（DATABASE_URL 的主机须为 127.0.0.1 或 localhost）");
}

/** Writes JSON outside the repository, readable by its owner only: originals and outputs are not committed. */
export async function writePrivate(file: string, data: unknown): Promise<void> {
  const full = path.resolve(file);
  const inside = path.relative(ROOT, full);
  if (!inside.startsWith("..") && !path.isAbsolute(inside)) throw new Error("原文和模型输出不能写进仓库: " + full);
  await writeFile(full, JSON.stringify(data, null, 2) + "\n", { mode: 0o600 });
  await chmod(full, 0o600);
}

type Version = { revision: number; textHash: string };
const versionOf = (report: LayeredReport, layer: EvidenceLayer): Version | undefined => {
  const v = reportVersion(report, layer);
  return v ? { revision: v.revision, textHash: v.textHash } : undefined;
};

export type PairStatus = "paired" | "not_allowed" | "not_found" | "withdrawn" | "zh_mismatch" | "projection_stale" | "no_original";
export interface PairCheck {
  id: string;
  status: PairStatus;
  /** The dev sample's Chinese layer, which the published text matched (or not). */
  zh?: Version;
  /** The original text's own revision and hash, and the language the source gave. */
  original?: Version;
  published?: { revision: number; visibility: string };
  language?: string | null;
}

const same = (a: string | null | undefined, b: string | null | undefined) => (a ?? "").normalize("NFKC").trim() === (b ?? "").normalize("NFKC").trim();

/**
 * Pairs the set's dev samples among `ids` with their original text. The Chinese layer is checked against the dev
 * sample's text, the original against the revision its Chinese projection was made from.
 */
export async function exportPairs(set: SetName, ids: readonly string[], kind: Pairs["kind"] = "paired"): Promise<{ pairs: Pairs; checks: PairCheck[] }> {
  assertLocalDatabase(process.env.DATABASE_URL ?? "");
  const allowed = new Map(sampleReports(set).map((r) => [r.article_id, r]));
  const asked = ids.filter((id) => allowed.has(id));
  const rows = asked.length ? await sql.begin("read only", (tx) => tx<{
    article_id: string; revision: number; visibility: string; title: string; summary: string | null; original_title: string;
    excerpt: string | null; body_text: string | null; article_revision: number; language: string | null; input_revision: number | null;
  }[]>`
    SELECT p.article_id, p.revision, p.visibility, p.title, p.summary, a.title AS original_title, a.excerpt, a.body_text,
           a.revision AS article_revision, a.language, an.input_revision
    FROM publications p JOIN articles a ON a.id = p.article_id LEFT JOIN analyses an ON an.id = p.analysis_id
    WHERE p.article_id = ANY(${asked})`) : [];
  const found = new Map(rows.map((r) => [r.article_id, r]));
  const checks: PairCheck[] = [];
  const items: Pairs["items"] = [];
  for (const id of ids) {
    const sample = allowed.get(id);
    if (!sample) { checks.push({ id, status: "not_allowed" }); continue; }
    const zh = versionOf(sample, "zh");
    const row = found.get(id);
    if (!row) { checks.push({ id, status: "not_found", zh }); continue; }
    const published = { revision: row.revision, visibility: row.visibility };
    const base = { id, zh, published, language: row.language };
    const original = { title: row.original_title, summary: row.body_text ?? row.excerpt ?? null, revision: row.article_revision };
    const status: PairStatus = row.visibility === "withdrawn" ? "withdrawn"
      : !same(row.title, sample.title) || !same(row.summary, sample.summary) ? "zh_mismatch"
      : row.input_revision !== row.article_revision ? "projection_stale"
      : !original.title.trim() ? "no_original"
      : "paired";
    if (status !== "paired") { checks.push({ ...base, status }); continue; }
    items.push({ id, original });
    checks.push({ ...base, status, original: versionOf({ ...sample, original }, "original") });
  }
  return { pairs: { kind, items }, checks };
}

export const EXPERIMENT_PROMPT_VERSION = "funding-fields-experiment-1";
/** The experiment's own instructions; the production structure prompt is not changed or reused. */
export const EXPERIMENT_SYSTEM = [
  "这是一个离线实验。只从给出的报道文字里，抽取这篇报道自己那一笔已经完成的融资的字段，不要推测，不要用文字以外的知识。",
  "输入是 JSON：zh 是中文发布稿（title、summary），original 是信源原文（可能没有）。",
  "只输出一个 JSON 对象：",
  '{"round": {"text": 原文写的轮次, "quote": 引文, "layer": "zh"|"original"} 或 null,',
  ' "amount": {"text": 原文写的金额, "currency": "人民币"|"美元"|..., "tier": "exact"|"approximate"|"fuzzy", "value": 以元或美元计的整数字符串或 null, "quote": 引文, "layer": "zh"|"original"} 或 null,',
  ' "investors": [{"name": 名称或 null, "role": "lead"|"follow"|"participant"|"unnamed", "quote": 引文, "layer": "zh"|"original"}]}',
  "quote 必须从 layer 所指那一层逐字复制。估值、收入、累计、此前轮次、拟议或被否认的交易、其他公司的交易都不是本轮字段。",
  "金额写明未披露时，amount 写 {\"undisclosed\": true, \"quote\": 引文, \"layer\": ...}。读不出就写 null 或空数组。",
].join("\n");
const ExperimentOutput = z.record(z.string(), z.unknown());

export interface Tariff { input: number; output: number }

/** The tariff the cap is kept with: the one given, else the model's own in service_prices. */
async function tariffFor(model: string, given?: Tariff): Promise<Tariff | null> {
  if (given) return given;
  const spec = MODELS[model];
  if (!spec) return null;
  const prices = await sql<{ service: string; model: string; currency: string; input_per_mtok: string | null; cached_per_mtok: string | null; output_per_mtok: string | null }[]>`
    SELECT service, model, currency, input_per_mtok, cached_per_mtok, output_per_mtok FROM service_prices WHERE service = ${spec.service}`;
  const price = priceFor(prices, spec.service, spec.model);
  return price && price.currency === "CNY" && (price.input_per_mtok || price.output_per_mtok)
    ? { input: Number(price.input_per_mtok ?? 0), output: Number(price.output_per_mtok ?? 0) } : null;
}

const tokens = (usage: Record<string, unknown> | null, key: string) => (typeof usage?.[key] === "number" ? usage[key] as number : 0);

/**
 * Reads each report once with the experiment step and archives what came back: the output with the version of each
 * layer it was given, or the failure. Every call is a paid request with its receipt.
 */
export async function runFieldExperiment(reports: readonly LayeredReport[], opts: { kind: Archive["kind"]; maxYuan: number; price?: Tariff }): Promise<Archive> {
  assertLocalDatabase(process.env.DATABASE_URL ?? "");
  if (!(opts.maxYuan >= 0) || opts.maxYuan > MONTHLY_BUDGET) throw new Error(`费用上限不能超过每月模型预算 ¥${MONTHLY_BUDGET}`);
  const route = await modelRoute("structure");
  const tariff = await tariffFor(route.model, opts.price);
  if (!tariff) throw new Error(`没有这个模型的价格（${route.model}），无法守住费用上限`);
  let spent = 0;
  let stopped: string | null = null;
  const items: ArchiveItem[] = [];
  for (const report of reports) {
    const versions = { zh: versionOf(report, "zh"), ...(report.original ? { original: versionOf(report, "original") } : {}) };
    const id = report.article_id;
    if (!stopped && spent >= opts.maxYuan) stopped = "budget";
    if (stopped) { items.push({ id, versions, error: `skipped:${stopped}` }); continue; }
    const user = JSON.stringify({ zh: { title: report.title, summary: report.summary },
      original: report.original ? { title: report.original.title, summary: report.original.summary } : null });
    const started = performance.now();
    try {
      const res = await chatJson({ ...route, purpose: "funding_field_experiment", subject: `funding-experiment:${id}`, promptVersion: EXPERIMENT_PROMPT_VERSION,
        system: EXPERIMENT_SYSTEM, user, schema: ExperimentOutput, temperature: 0, maxTokens: 800 });
      const usage = { input: tokens(res.usage, "prompt_tokens"), output: tokens(res.usage, "completion_tokens") };
      spent += (usage.input * tariff.input + usage.output * tariff.output) / 1e6;
      items.push({ id, versions, output: res.data, usage, ms: Math.round(performance.now() - started) });
    } catch (error) {
      if (stopsBatchRun(error)) stopped = failureKind(error);
      items.push({ id, versions, error: failureKind(error) });
    }
  }
  return { kind: opts.kind, model: route.model, items };
}

async function main() {
  const [command] = process.argv.slice(2);
  const { values } = parseArgs({ args: process.argv.slice(3), options: {
    set: { type: "string" }, out: { type: "string" }, ids: { type: "string" }, fixture: { type: "boolean" }, pairs: { type: "string" },
    "max-yuan": { type: "string" }, "price-in": { type: "string" }, "price-out": { type: "string" }, real: { type: "boolean" },
  } });
  const set = values.set as SetName;
  if (!["labels", "holdout-r2"].includes(set)) throw new Error("--set 只能是 labels | holdout-r2（独立评估集不在这里跑）");
  if (!values.out) throw new Error("需要 --out（仓库以外的位置）");
  if (command === "export") {
    const ids = values.ids ? values.ids.split(",").map((s) => s.trim()).filter(Boolean) : sampleReports(set).map((r) => r.article_id);
    const { pairs, checks } = await exportPairs(set, ids, values.fixture ? "fixture" : "paired");
    await writePrivate(path.join(values.out, "pairs.json"), pairs);
    await writePrivate(path.join(values.out, "checks.json"), checks);
    const counts: Record<string, number> = {};
    for (const c of checks) counts[c.status] = (counts[c.status] ?? 0) + 1;
    console.log(JSON.stringify({ asked: ids.length, ...counts, pairs: path.join(values.out, "pairs.json") }, null, 2));
  } else if (command === "run") {
    if (!values.pairs || values["max-yuan"] === undefined) throw new Error("需要 --pairs 和 --max-yuan");
    const pairs = JSON.parse(readFileSync(values.pairs, "utf8")) as Pairs;
    const price = values["price-in"] && values["price-out"] ? { input: Number(values["price-in"]), output: Number(values["price-out"]) } : undefined;
    const archive = await runFieldExperiment(confirmedReports(set, pairs), { kind: values.real ? "archive" : "fixture", maxYuan: Number(values["max-yuan"]), price });
    await writePrivate(values.out, archive);
    const read = archive.items.filter((i) => i.output !== undefined).length;
    console.log(JSON.stringify({ kind: archive.kind, model: archive.model, items: archive.items.length, read, failed: archive.items.length - read, archive: values.out }, null, 2));
  } else throw new Error("命令只能是 export 或 run");
}

if (process.argv[1] === import.meta.filename) {
  try {
    await main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 2;
  } finally {
    await closeDb();
  }
}
