// Structured funding-field experiment, offline (#71, second part). Two steps feed scripts/eval-funding-fields.ts:
//
//   export: binds the open dev samples of a set to a version of their Chinese text and pairs them with their original
//     text, read from a local dev copy. Only the set's own ids are read (WHERE article_id = ANY(ids), in a read-only
//     transaction; never a table scan). The dev fixtures record no revision, so a version comes from a version list
//     (--versions, kept outside the repository): for that set, each sample's revision bound to the hash of its
//     Chinese text, with the basis the versions rest on. Without one every sample is "no_version" (缺证). A listed
//     version is checked against the copy (see pairWith): historical when the copy's own history shows it live when
//     the set was taken, else a new dev snapshot of the current text, never proof of a historical version and not
//     for blind evaluation. Every id is listed with its reason; an unknown or Chinese language binds only the Chinese
//     version and never counts as bilingual. The result is a --pairs file and a check file, created as new files
//     outside the repository (an existing file is never overwritten) and readable by their owner only.
//   run: a stand-alone experiment step reads the same reports through the paid-request path (receipts, budgets,
//     the model circuit), on the model the structure step uses, with its own prompt and output shape; the
//     production prompts and steps are not touched. It sends requests only to a model service on this machine (a
//     local fake service): with any other address configured for the model or its backup it refuses to start, so
//     no real or paid model call can be made from here. Its archive is always a "fixture".
//     The cap in yuan is for this one run, from 0 up to the monthly model budget; it is not a monthly limit and
//     does not see other runs or receipts. Before each call the call's worst case (every byte of the prompt a token,
//     the full output allowance, the backup model too) must fit what is left, and that worst case is charged whether
//     the call answers or fails. An answer without usage, or with usage beyond its worst case, stops the run. A call
//     switched off, over budget or with the provider down stops the run; any other failure is archived for its
//     report, which then keeps the rules' result. Without a positive tariff for the model nothing runs.
//
//   node scripts/funding-structured-replay.ts export --set labels|holdout-r2 --out DIR [--versions FILE] [--ids a,b] [--fixture]
//   node scripts/funding-structured-replay.ts run --set labels|holdout-r2 --pairs FILE --out FILE --max-yuan N
//     [--price-in 元/百万token --price-out 元/百万token]
//   node scripts/eval-funding-fields.ts --set ... --pairs FILE --model FILE [--price-in ... --price-out ... --monthly-reports N]
//
// Both steps run only on a database on this machine (DATABASE_URL on a loopback host). Nothing here reads a .env file.
import { chmod, writeFile } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { performance } from "node:perf_hooks";
import { existsSync, readFileSync, statSync } from "node:fs";
import { z } from "zod";
import { credential } from "@aihot/backend/config";
import { closeDb, sql } from "@aihot/backend/db";
import { modelRoute } from "@aihot/backend/editorial/models";
import { chatJson, MODELS } from "@aihot/backend/providers/llm";
import { priceFor } from "@aihot/backend/providers/prices";
import { failureKind, stopsBatchRun } from "@aihot/backend/providers/receipts";
import { reportVersion, type EvidenceLayer, type LayeredReport } from "../modules/funding/backend/evidence.ts";
import {
  confirmedReports, MONTHLY_BUDGET, sampleRecords, sampleReports, type Archive, type ArchiveItem, type Pairs, type Provenance, type SetName,
} from "./eval-funding-fields.ts";

const ROOT = path.join(import.meta.dirname, "..");
const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);

function isLoopback(url: string | null | undefined): boolean {
  try {
    return !!url && LOOPBACK.has(new URL(url).hostname);
  } catch {
    return false;
  }
}

/** The replay reads and writes only a database on this machine, never a production one. */
export function assertLocalDatabase(url: string): void {
  if (!isLoopback(url)) throw new Error("结构化回放只在本机数据库上运行（DATABASE_URL 的主机须为 127.0.0.1 或 localhost）");
}

/** The experiment talks only to a model service on this machine: a real provider is never called from here. */
export function assertLocalModels(models: readonly string[]): void {
  for (const model of models) {
    const spec = MODELS[model];
    if (!spec || !isLoopback(credential("models", spec.baseUrlEnv))) {
      throw new Error(`实验只发往本机假服务：${model} 的 ${spec?.baseUrlEnv ?? "服务地址"} 不是本机地址，真实模型调用没有授权`);
    }
  }
}

/** A path outside the repository: originals, version lists and outputs are never kept in it. */
function outsideRepository(file: string): string {
  const full = path.resolve(file);
  const inside = path.relative(ROOT, full);
  if (!inside.startsWith("..") && !path.isAbsolute(inside)) throw new Error("原文、版本清单和模型输出不能放进仓库: " + full);
  return full;
}

/** A new file outside the repository, in a directory that exists: checked before anything is read or called. */
export function assertNewPrivatePath(file: string): string {
  const full = outsideRepository(file);
  if (existsSync(full)) throw new Error("文件已存在，不覆盖: " + full);
  const dir = path.dirname(full);
  if (!existsSync(dir) || !statSync(dir).isDirectory()) throw new Error("目录不存在: " + dir);
  return full;
}

/** Writes JSON as a new file outside the repository, readable by its owner only: originals and outputs are not committed. */
export async function writePrivate(file: string, data: unknown): Promise<void> {
  const full = assertNewPrivatePath(file);
  await writeFile(full, JSON.stringify(data, null, 2) + "\n", { mode: 0o600, flag: "wx" });
  await chmod(full, 0o600);
}

type Version = { revision: number; textHash: string };
const versionOf = (report: LayeredReport, layer: EvidenceLayer): Version | undefined => {
  const v = reportVersion(report, layer);
  return v ? { revision: v.revision, textHash: v.textHash } : undefined;
};

export type PairStatus = "paired" | "not_allowed" | "no_version" | "text_drift" | "not_found" | "withdrawn" | "not_public" | "source_mismatch"
  | "zh_mismatch" | "version_mismatch" | "projection_stale" | "language_unknown" | "same_language" | "no_original";
export interface PairCheck {
  id: string;
  status: PairStatus;
  /** The dev sample's Chinese layer, which the published or historical text matched (or not). */
  zh?: Version;
  /** What the binding rests on: the dev copy's history from before the set was taken, or only its current text. */
  provenance?: Provenance;
  /** The original text's own revision and hash, and the language the source declared. */
  original?: Version;
  published?: { revision: number; visibility: string };
  language?: string | null;
}
/**
 * A dev sample, the revision bound to its Chinese text (null: none, so it cannot be bound) and the source it was taken
 * from. `drift`: the version list was made for other Chinese words than the sample's.
 */
export interface DevSample { report: LayeredReport; revision: number | null; sourceId: string | null; drift?: boolean }

/**
 * A version list, kept outside the repository: for one open set, the revision of each listed sample's Chinese text,
 * bound to the hash of that text, and what the versions rest on (the trusted local dev copy they came from).
 */
export interface VersionManifest { set: SetName; basis: string; items: Array<{ id: string; revision: number; zhTextHash: string }> }

export function parseVersionManifest(raw: unknown, set: SetName): VersionManifest {
  const m = raw as Partial<VersionManifest> | null;
  if (!m || typeof m !== "object" || !Array.isArray(m.items)) throw new Error("版本清单需要 set、basis 和 items");
  if (m.set !== set) throw new Error(`版本清单属于 ${String(m.set)}，不是 ${set}`);
  if (typeof m.basis !== "string" || !m.basis.trim()) throw new Error("版本清单要写明版本依据（basis）：出自哪份可信的本机开发副本");
  const seen = new Set<string>();
  for (const item of m.items) {
    if (!item || typeof item.id !== "string") throw new Error("版本清单的每一项都要有 id");
    if (seen.has(item.id)) throw new Error("版本清单里有重复的 id: " + item.id);
    seen.add(item.id);
    if (!Number.isSafeInteger(item.revision) || item.revision < 1) throw new Error("版本号须是正整数: " + item.id);
    if (typeof item.zhTextHash !== "string") throw new Error("版本清单缺中文文本哈希: " + item.id);
  }
  return { set, basis: m.basis, items: m.items };
}

/** The open dev samples of a set, with the versions a version list binds; without one every sample is unbound. */
export function devSamples(set: SetName, manifest?: VersionManifest): DevSample[] {
  const records = sampleRecords(set).items;
  const listed = new Map((manifest?.items ?? []).map((i) => [i.id, i]));
  return sampleReports(set).map((report) => {
    const record = records.get(report.article_id);
    const entry = listed.get(report.article_id);
    const revision = entry?.revision ?? record?.revision ?? null;
    const drift = !!entry && entry.zhTextHash !== reportVersion(report, "zh")!.textHash;
    return { report: revision === null ? report : { ...report, revision }, revision, sourceId: record?.sourceId ?? null, ...(drift ? { drift } : {}) };
  });
}

const same = (a: string | null | undefined, b: string | null | undefined) => (a ?? "").normalize("NFKC").trim() === (b ?? "").normalize("NFKC").trim();
const UNDECLARED = new Set(["", "und", "unknown", "other", "zxx"]);
const declaredLanguage = (language: string | null) => (language ?? "").trim().toLowerCase().split(/[-_]/)[0]!;

/** Pairs the open dev samples of a set among `ids` with their original text, at the versions a version list binds. */
export const exportPairs = (set: SetName, ids: readonly string[], kind: Pairs["kind"] = "paired", manifest?: VersionManifest) =>
  pairWith(devSamples(set, manifest), ids, kind, sampleRecords(set).fetchedAt);

/**
 * Pairs `samples` among `ids` with their original text. When the dev copy's append-only analyses show which
 * revision was live at `takenAt` (when the set was taken), that revision must be the bound one and carry the
 * sample's Chinese words, and the original is the article as it was then (article_revisions): a historical
 * binding. Without such history only the current publication can be bound, at the bound revision and with the
 * sample's words, and the binding is a new dev snapshot with no historical proof. Unknown and Chinese-language
 * articles bind their Chinese version only.
 */
export async function pairWith(samples: readonly DevSample[], ids: readonly string[], kind: Pairs["kind"], takenAt: Date | null): Promise<{ pairs: Pairs; checks: PairCheck[] }> {
  assertLocalDatabase(process.env.DATABASE_URL ?? "");
  const allowed = new Map(samples.map((s) => [s.report.article_id, s]));
  const asked = ids.filter((id) => { const s = allowed.get(id); return s?.revision != null && !s.drift; });
  const { rows, history, revisions } = asked.length ? await sql.begin("read only", async (tx) => ({
    rows: await tx<{
      article_id: string; revision: number; visibility: string; title: string; summary: string | null; original_title: string; source_id: string;
      excerpt: string | null; body_text: string | null; article_revision: number; language: string | null; input_revision: number | null;
    }[]>`
      SELECT p.article_id, p.revision, p.visibility, p.title, p.summary, a.title AS original_title, a.source_id, a.excerpt, a.body_text,
             a.revision AS article_revision, a.language, an.input_revision
      FROM publications p JOIN articles a ON a.id = p.article_id LEFT JOIN analyses an ON an.id = p.analysis_id
      WHERE p.article_id = ANY(${asked})`,
    // The last analysis made before the set was taken: the Chinese text live then and the revision it came from.
    history: takenAt ? await tx<{ article_id: string; input_revision: number; title_zh: string | null; summary_zh: string | null }[]>`
      SELECT DISTINCT ON (article_id) article_id, input_revision, title_zh, summary_zh FROM analyses
      WHERE article_id = ANY(${asked}) AND created_at <= ${takenAt} ORDER BY article_id, id DESC` : [],
    revisions: await tx<{ article_id: string; revision: number; title: string; body_text: string | null }[]>`
      SELECT article_id, revision, title, body_text FROM article_revisions WHERE article_id = ANY(${asked})`,
  })) : { rows: [], history: [], revisions: [] };
  const found = new Map(rows.map((r) => [r.article_id, r]));
  const live = new Map(history.map((h) => [h.article_id, h]));
  const kept = new Map(revisions.map((r) => [`${r.article_id}:${r.revision}`, r]));
  const checks: PairCheck[] = [];
  const items: Pairs["items"] = [];
  for (const id of ids) {
    const sample = allowed.get(id);
    if (!sample) { checks.push({ id, status: "not_allowed" }); continue; }
    const zh = versionOf(sample.report, "zh")!;
    if (sample.revision == null) { checks.push({ id, status: "no_version", zh }); continue; }
    if (sample.drift) { checks.push({ id, status: "text_drift", zh }); continue; }
    const row = found.get(id);
    if (!row) { checks.push({ id, status: "not_found", zh }); continue; }
    const published = { revision: row.revision, visibility: row.visibility };
    const base = { id, zh, published, language: row.language };
    const language = declaredLanguage(row.language);
    const layered = (): PairStatus => UNDECLARED.has(language) ? "language_unknown" : language === "zh" ? "same_language" : "paired";
    const shut: PairStatus | null = row.visibility === "withdrawn" ? "withdrawn" : row.visibility !== "public" ? "not_public"
      : row.source_id !== sample.sourceId ? "source_mismatch" : null;
    if (shut) { checks.push({ ...base, status: shut }); continue; }
    const then = live.get(id);
    const provenance: Provenance = then ? "history" : "new_snapshot";
    let original: { title: string; summary: string | null; revision: number } | null;
    let status: PairStatus;
    if (then) {
      const at = kept.get(`${id}:${sample.revision}`);
      original = at?.title.trim() ? { title: at.title, summary: at.body_text, revision: sample.revision } : null;
      status = then.input_revision !== sample.revision ? "version_mismatch"
        : !same(then.title_zh, sample.report.title) || !same(then.summary_zh, sample.report.summary) ? "zh_mismatch"
        : layered() !== "paired" ? layered()
        : !original ? "no_original"
        : "paired";
    } else {
      original = row.original_title.trim() ? { title: row.original_title, summary: row.body_text ?? row.excerpt ?? null, revision: row.article_revision } : null;
      status = !same(row.title, sample.report.title) || !same(row.summary, sample.report.summary) ? "zh_mismatch"
        : row.revision !== sample.revision ? "version_mismatch"
        : row.input_revision !== row.article_revision || row.revision !== row.article_revision ? "projection_stale"
        : layered() !== "paired" ? layered()
        : !original ? "no_original"
        : "paired";
    }
    const bound = { revision: sample.revision, textHash: zh.textHash, provenance };
    if (status === "language_unknown" || status === "same_language") items.push({ id, zh: bound });
    if (status !== "paired") { checks.push({ ...base, status, provenance }); continue; }
    items.push({ id, zh: bound, original: original! });
    checks.push({ ...base, status, provenance, original: versionOf({ ...sample.report, original: original! }, "original") });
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
const MAX_TOKENS = 800;
// Room for the chat framing around the two messages.
const FRAMING_TOKENS = 64;

export interface Tariff { input: number; output: number }
const validTariff = (t: Tariff) => Number.isFinite(t.input) && Number.isFinite(t.output) && t.input > 0 && t.output > 0;

/** The tariff the cap is kept with: the one given, else the model's own in service_prices. */
async function tariffFor(model: string, given?: Tariff): Promise<Tariff | null> {
  if (given) return given;
  const spec = MODELS[model];
  if (!spec) return null;
  const prices = await sql<{ service: string; model: string; currency: string; input_per_mtok: string | null; cached_per_mtok: string | null; output_per_mtok: string | null }[]>`
    SELECT service, model, currency, input_per_mtok, cached_per_mtok, output_per_mtok FROM service_prices WHERE service = ${spec.service}`;
  const price = priceFor(prices, spec.service, spec.model);
  return price && price.currency === "CNY" ? { input: Number(price.input_per_mtok ?? 0), output: Number(price.output_per_mtok ?? 0) } : null;
}

/** What the experiment sends as the user message for a report. */
export const experimentInput = (report: LayeredReport) => JSON.stringify({ zh: { title: report.title, summary: report.summary },
  original: report.original ? { title: report.original.title, summary: report.original.summary } : null });

/** The most a report's call can cost: every byte of the prompt a token, the whole output allowance, on each attempt. */
export function worstCaseYuan(system: string, user: string, tariff: Tariff, attempts: number): number {
  const input = Buffer.byteLength(system) + Buffer.byteLength(user) + FRAMING_TOKENS;
  return attempts * (input * tariff.input + MAX_TOKENS * tariff.output) / 1e6;
}

/**
 * Reads each report once with the experiment step against a local fake service and archives what came back: the
 * output with the version of each layer it was given, or the failure. Every call is a request with its receipt.
 */
export async function runFieldExperiment(reports: readonly LayeredReport[], opts: { maxYuan: number; price?: Tariff }): Promise<Archive & { boundYuan: number }> {
  assertLocalDatabase(process.env.DATABASE_URL ?? "");
  if (!Number.isFinite(opts.maxYuan) || opts.maxYuan < 0 || opts.maxYuan > MONTHLY_BUDGET) {
    throw new Error(`费用上限须在 0 到 ¥${MONTHLY_BUDGET} 之间（这是单次本机实验的上限，不是每月预算）`);
  }
  const route = await modelRoute("structure");
  const models = [route.model, ...(route.fallbackModel ? [route.fallbackModel] : [])];
  assertLocalModels(models);
  const tariff = await tariffFor(route.model, opts.price);
  if (!tariff) throw new Error(`没有这个模型的价格（${route.model}），无法守住费用上限`);
  if (!validTariff(tariff)) throw new Error(`价格无效（${route.model}）：输入和输出都须是正数`);
  // A backup model is a second request for the same report.
  const attempts = models.length;
  let spent = 0;
  let stopped: string | null = null;
  const items: ArchiveItem[] = [];
  for (const report of reports) {
    const versions = { zh: versionOf(report, "zh"), ...(report.original ? { original: versionOf(report, "original") } : {}) };
    const id = report.article_id;
    const user = experimentInput(report);
    const bound = worstCaseYuan(EXPERIMENT_SYSTEM, user, tariff, attempts);
    if (!stopped && spent + bound > opts.maxYuan) stopped = "budget";
    if (stopped) { items.push({ id, versions, error: `skipped:${stopped}` }); continue; }
    // Charged before the call: a call that fails or reports no usage may still be billed.
    spent += bound;
    const started = performance.now();
    try {
      const res = await chatJson({ ...route, purpose: "funding_field_experiment", subject: `funding-experiment:${id}`, promptVersion: EXPERIMENT_PROMPT_VERSION,
        system: EXPERIMENT_SYSTEM, user, schema: ExperimentOutput, temperature: 0, maxTokens: MAX_TOKENS });
      const ms = Math.round(performance.now() - started);
      const input = res.usage?.prompt_tokens, output = res.usage?.completion_tokens;
      if (typeof input !== "number" || typeof output !== "number") {
        stopped = "usage_unknown";
        items.push({ id, versions, output: res.data, ms });
        continue;
      }
      if ((input * tariff.input + output * tariff.output) / 1e6 > bound / attempts) stopped = "billing_unclear";
      items.push({ id, versions, output: res.data, usage: { input, output }, ms });
    } catch (error) {
      if (stopsBatchRun(error)) stopped = failureKind(error);
      items.push({ id, versions, error: failureKind(error) });
    }
  }
  return { kind: "fixture", model: route.model, items, boundYuan: spent };
}

async function main() {
  const [command] = process.argv.slice(2);
  const { values } = parseArgs({ args: process.argv.slice(3), options: {
    set: { type: "string" }, out: { type: "string" }, ids: { type: "string" }, fixture: { type: "boolean" }, pairs: { type: "string" }, versions: { type: "string" },
    "max-yuan": { type: "string" }, "price-in": { type: "string" }, "price-out": { type: "string" },
  } });
  const set = values.set as SetName;
  if (!["labels", "holdout-r2"].includes(set)) throw new Error("--set 只能是 labels | holdout-r2（独立评估集不在这里跑）");
  if (!values.out) throw new Error("需要 --out（仓库以外的位置）");
  if (command === "export") {
    const files = [path.join(values.out, "pairs.json"), path.join(values.out, "checks.json")];
    for (const file of files) assertNewPrivatePath(file);
    const manifest = values.versions ? parseVersionManifest(JSON.parse(readFileSync(outsideRepository(values.versions), "utf8")), set) : undefined;
    const ids = values.ids ? values.ids.split(",").map((s) => s.trim()).filter(Boolean) : sampleReports(set).map((r) => r.article_id);
    const { pairs, checks } = await exportPairs(set, ids, values.fixture ? "fixture" : "paired", manifest);
    await writePrivate(files[0]!, pairs);
    await writePrivate(files[1]!, checks);
    const counts: Record<string, number> = {};
    for (const c of checks) counts[c.status] = (counts[c.status] ?? 0) + 1;
    console.log(JSON.stringify({ asked: ids.length, ...counts, pairs: files[0] }, null, 2));
  } else if (command === "run") {
    if (!values.pairs || values["max-yuan"] === undefined) throw new Error("需要 --pairs 和 --max-yuan");
    assertNewPrivatePath(values.out);
    const pairs = JSON.parse(readFileSync(values.pairs, "utf8")) as Pairs;
    const price = values["price-in"] && values["price-out"] ? { input: Number(values["price-in"]), output: Number(values["price-out"]) } : undefined;
    const archive = await runFieldExperiment(confirmedReports(set, pairs), { maxYuan: Number(values["max-yuan"]), price });
    await writePrivate(values.out, archive);
    const read = archive.items.filter((i) => i.output !== undefined).length;
    console.log(JSON.stringify({ kind: archive.kind, model: archive.model, items: archive.items.length, read, failed: archive.items.length - read,
      boundYuan: archive.boundYuan, archive: values.out }, null, 2));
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
