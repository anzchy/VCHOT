// Field evidence experiment (#71): the production rules against a model reading on the same open samples, per
// field. The rules run here; a model reading only comes from an archive of real structured outputs (--model),
// re-checked by the evidence validator and bound, layer by layer, to the version of the text it was given. This
// script never calls a model. Without an archive the model column says 缺证 (missing evidence); so does the
// bilingual column when no sample has its original-language text. An archive marked "fixture" only shows the
// mechanism works: its numbers are not a measurement of any model, and the report says so.
//
//   node scripts/eval-funding-fields.ts --set labels|holdout-r2 [--pairs pairs.json] [--model archive.json]
//     [--price-in 元/百万token --price-out 元/百万token --monthly-reports N] [--json]
//
// Archive: { "kind": "archive" | "fixture", "model": "...", "items": [{ "id", "versions": { "zh": { "revision",
// "textHash" }, "original"?: {...} }, "output": {...see ModelFundingFields}, "usage": { "input": n, "output": n },
// "ms": n }] }. `versions` holds, for each layer the model was given, the report revision and the text hash
// (reportVersion) of that layer; a reading of a layer whose version is missing or differs is not used. An id given
// twice or another kind is refused; an archive with no reading bound to the sample's texts is reported as 缺证.
//
// Pairs: { "kind": "paired" | "fixture", "items": [{ "id", "zh"?: { "revision", "textHash", "provenance" }, "original"?: {
// "title", "summary", "revision" } }] }: for reports in the set, each id once, the bound version of the Chinese text
// and the source-language text with its own revision. A bound Chinese version must hash to the sample's own text and
// becomes the report's revision; "history" means the dev copy showed it live when the set was taken, "new_snapshot"
// that only current text was bound (no historical proof, not for blind evaluation). A "fixture" pairing only shows
// the path works and is reported as such.
//
// The model is scored three ways. modelOnly itself: every confirmed report, a report the archive did not read or
// read from a stale text counting as not read. modelOnly.byLayer: each layer only on the reports that have its text
// (the original layer on the paired ones; none paired is 缺证, not 0%). modelOnly.paired: the paired reports, the
// same reports layer by layer, with how many each layer's version made usable, missing or stale and how many
// readings each gave.
import { readFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { performance } from "node:perf_hooks";
import { modelEvidence, reportVersion, resolveField, ruleEvidence, type AmountValue, type EvidenceLayer, type FieldEvidence, type InvestorValue, type LayeredReport } from "../modules/funding/backend/evidence.ts";
import { amountText, normalizeName } from "./funding-prototype.ts";
import { parseFundingAmount } from "../modules/funding/backend/fields.ts";

const DIR = path.join(import.meta.dirname, "..", "tests", "fixtures", "funding");
// Independent sets for #27 are not read here, whatever is asked for.
const SETS = ["labels", "holdout-r2"] as const;
export type SetName = typeof SETS[number];
// The site's monthly model budget the receipts' circuit breaker enforces (元).
export const MONTHLY_BUDGET = 100;

interface Gold { kind: string; amount?: string | null; investors?: string[] }
interface Sample { report: LayeredReport; gold: Gold; provenance?: Provenance }
/** One report's model reading, or the failure that left it without one (`error`: a FailureKind, or skipped:<kind>). */
export interface ArchiveItem { id: string; versions?: Partial<Record<EvidenceLayer, { revision?: unknown; textHash?: unknown }>>; output?: unknown; error?: string;
  usage?: { input?: number; output?: number }; ms?: number }
const LAYERS: readonly EvidenceLayer[] = ["zh", "original"];
const NO_MODEL = "缺证：没有真实模型归档";
const FIXTURE = "fixture：只检验机制，不是任何模型的效果";
const NOTHING_USABLE = "缺证：归档里没有与样本版本相符的读数";
const NO_LAYER = "缺证：没有报道有这一层的原文";
const ARCHIVE_KINDS = ["archive", "fixture"];
export interface Archive { kind: "archive" | "fixture"; model?: string; items: ArchiveItem[] }
export type Provenance = "history" | "new_snapshot";
export interface Pairs { kind: "paired" | "fixture"; items: Array<{ id: string; zh?: { revision: number; textHash: string; provenance: Provenance };
  original?: { title: string; summary: string | null; revision: number } }> }

const read = (file: string) => JSON.parse(readFileSync(path.join(DIR, file), "utf8"));
const asReport = (x: Record<string, any>): LayeredReport => ({
  article_id: x.id, revision: x.revision ?? 1, title: x.title, summary: x.summary ?? null,
  published_at: new Date(x.publishedAt), discovered_at: new Date(x.discoveredAt ?? x.timelineAt ?? x.publishedAt),
  date_only: String(x.publishedAt).length === 10, tags: x.tags ?? [], composite: !!x.composite,
  ...(x.original ? { original: x.original } : {}),
});

function samples(set: SetName): Sample[] {
  if (set === "holdout-r2") return read("holdout-r2.json").items.map((x: any) => ({ report: asReport(x), gold: x.gold }));
  const text = new Map(read("snapshot-2026-12-06.json").items.map((x: any) => [x.id, x]));
  return read("labels.json").items.filter((l: any) => "amount" in l)
    .map((l: any) => ({ report: asReport(text.get(l.id) as object), gold: l }));
}

/**
 * When a set was taken (null when it does not say) and, for each sample, the revision it recorded for its Chinese text
 * (null when it recorded none; the report then reads as 1) and the source it was taken from.
 */
export function sampleRecords(set: SetName): { fetchedAt: Date | null; items: Map<string, { revision: number | null; sourceId: string | null }> } {
  const file = read(set === "holdout-r2" ? "holdout-r2.json" : "snapshot-2026-12-06.json");
  const items = file.items as Array<Record<string, any>>;
  return {
    fetchedAt: typeof file.fetchedAt === "string" ? new Date(file.fetchedAt) : null,
    items: new Map(items.map((x) => [String(x.id), {
      revision: Number.isSafeInteger(x.revision) && x.revision >= 1 ? x.revision as number : null,
      sourceId: typeof x.source?.id === "string" ? x.source.id as string : null,
    }])),
  };
}

/** The confirmed reports of a set as the comparison reads them, with any pairs attached: the replay gives the model these. */
export function confirmedReports(set: SetName, pairs?: Pairs): LayeredReport[] {
  const all = samples(set);
  if (pairs) attachPairs(all, pairs);
  return all.filter((s) => s.gold.kind === "confirmed").map((s) => s.report);
}

/** Every sample of a set, confirmed or not: the open dev ids the replay may read, with the Chinese text it must match. */
export const sampleReports = (set: SetName): LayeredReport[] => samples(set).map((s) => s.report);

/** An amount matches its label by currency and value where both have one (1亿美元 = $100 million), else as written. */
function sameAmount(got: AmountValue, gold: string): boolean {
  const labelled = parseFundingAmount(gold);
  if (labelled?.value && got.value) return labelled.currency === got.currency && labelled.value === got.value;
  return amountText(got.text.replace(/人民币\s*$/, "")) === amountText(gold.replace(/人民币\s*$/, ""));
}

/** The pairs file checked against the set: every pair names a report in it and gives a text and its own revision. */
function attachPairs(set: Sample[], pairs: Pairs) {
  if (!["paired", "fixture"].includes(pairs.kind) || !Array.isArray(pairs.items)) throw new Error("配对文件需要 kind 和 items");
  const byId = new Map(set.map((s) => [s.report.article_id, s]));
  const seen = new Set<string>();
  for (const { id, zh, original } of pairs.items) {
    if (seen.has(id)) throw new Error("配对里有重复的报道: " + id);
    seen.add(id);
    const sample = byId.get(id);
    if (!sample) throw new Error("配对的报道不在样本里: " + id);
    if (!zh && !original) throw new Error("配对缺原文或版本: " + id);
    if (zh) {
      if (!Number.isSafeInteger(zh.revision) || zh.revision < 1 || !["history", "new_snapshot"].includes(zh.provenance)) throw new Error("配对的中文版本不完整: " + id);
      if (zh.textHash !== reportVersion(sample.report, "zh")!.textHash) throw new Error("配对的中文版本与样本文字不符: " + id);
      sample.report.revision = zh.revision;
      sample.provenance = zh.provenance;
    }
    if (!original) continue;
    if (typeof original.title !== "string" || !original.title.trim() || (original.summary !== null && typeof original.summary !== "string")
      || !Number.isSafeInteger(original.revision) || original.revision < 1) throw new Error("配对缺原文或版本: " + id);
    sample.report.original = { title: original.title, summary: original.summary, revision: original.revision };
  }
}

interface Tally { reports: number; amountGold: number; amountRead: number; amountRight: number; amountUndisclosed: number; amountConflict: number;
  amountInsufficient: number; investorGold: number; investorRead: number; investorRight: number; investorReports: number; roles: Record<string, number> }
const tally = (): Tally => ({ reports: 0, amountGold: 0, amountRead: 0, amountRight: 0, amountUndisclosed: 0, amountConflict: 0,
  amountInsufficient: 0, investorGold: 0, investorRead: 0, investorRight: 0, investorReports: 0, roles: {} });

function count(t: Tally, gold: Gold, amount: ReturnType<typeof resolveField>, investors: InvestorValue[]) {
  t.reports++;
  if (gold.amount) t.amountGold++;
  if (amount.status === "read") {
    t.amountRead++;
    if (gold.amount && sameAmount(amount.value as AmountValue, gold.amount)) t.amountRight++;
  }
  if (amount.status === "undisclosed") t.amountUndisclosed++;
  if (amount.status === "conflict") t.amountConflict++;
  if (amount.status === "insufficient") t.amountInsufficient++;
  // One read name matches one labelled name: a name read twice is right once and wrong once.
  const unmatched = (gold.investors ?? []).map(normalizeName);
  const named = investors.filter((i) => i.name !== null);
  t.investorGold += unmatched.length;
  t.investorRead += named.length;
  for (const { name } of named) {
    const at = unmatched.indexOf(normalizeName(name!));
    if (at >= 0) { t.investorRight++; unmatched.splice(at, 1); }
  }
  if (named.length) t.investorReports++;
  for (const i of investors) t.roles[i.role] = (t.roles[i.role] ?? 0) + 1;
}

const rate = (n: number, d: number) => ({ n, d, rate: d ? Math.round(n / d * 1000) / 1000 : null });
type Availability = { usable: number; missing: number; stale: number };
const availability = () => Object.fromEntries(LAYERS.map((l) => [l, { usable: 0, missing: 0, stale: 0 }])) as Record<EvidenceLayer, Availability>;
function metrics(t: Tally) {
  return {
    reports: t.reports,
    amount: { precision: rate(t.amountRight, t.amountRead), recall: rate(t.amountRight, t.amountGold), fill: rate(t.amountRead, t.reports),
      wrong: t.amountRead - t.amountRight, missed: t.amountGold - t.amountRight, undisclosed: t.amountUndisclosed,
      conflict: t.amountConflict, insufficient: t.amountInsufficient },
    investors: { precision: rate(t.investorRight, t.investorRead), recall: rate(t.investorRight, t.investorGold), fill: rate(t.investorReports, t.reports),
      wrong: t.investorRead - t.investorRight, missed: t.investorGold - t.investorRight, roles: t.roles },
  };
}

const investorsOf = (list: FieldEvidence[]) => list.filter((e) => e.field === "investor" && e.status === "read").map((e) => e.value as InvestorValue);
/** The layers a model output claims to read from, whatever else is wrong with it. */
function claimedLayers(output: unknown): Set<EvidenceLayer> {
  const o = (output && typeof output === "object" ? output : {}) as Record<string, any>;
  const claims = [o.amount?.layer, o.round?.layer, ...(Array.isArray(o.investors) ? o.investors.map((i: any) => i?.layer) : [])];
  return new Set(claims.filter((l): l is EvidenceLayer => LAYERS.includes(l)));
}

/** The output with only the fields read from a layer whose version the archive bound to the current text. */
function boundOutput(output: unknown, bound: ReadonlySet<EvidenceLayer>): unknown {
  if (!output || typeof output !== "object" || Array.isArray(output)) return output;
  const o = output as Record<string, any>;
  const keep = (field: any) => field && LAYERS.includes(field.layer) && !bound.has(field.layer) ? null : field;
  return { ...o, amount: keep(o.amount), round: keep(o.round),
    ...(Array.isArray(o.investors) ? { investors: o.investors.filter((i: any) => keep(i) !== null) } : {}) };
}

const median = (xs: number[]) => xs.length ? [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]! : null;

/** The archive checked as input: a known kind, items, and each report at most once. */
function checkArchive(archive: Archive) {
  if (!ARCHIVE_KINDS.includes(archive.kind)) throw new Error("归档的 kind 只能是 archive 或 fixture");
  if (!Array.isArray(archive.items)) throw new Error("归档需要 items");
  const seen = new Set<string>();
  for (const { id } of archive.items) {
    if (seen.has(id)) throw new Error("归档里有重复的报道: " + id);
    seen.add(id);
  }
}

export function evaluate(set: SetName, archive?: Archive, price?: { input: number; output: number; monthlyReports: number }, pairs?: Pairs) {
  if (archive) checkArchive(archive);
  const all = samples(set);
  if (pairs) attachPairs(all, pairs);
  const confirmed = all.filter((s) => s.gold.kind === "confirmed");
  const perLayer = Object.fromEntries(LAYERS.map((l) => [l, tally()])) as Record<EvidenceLayer, Tally>;
  const pairedLayer = Object.fromEntries(LAYERS.map((l) => [l, tally()])) as Record<EvidenceLayer, Tally>;
  const pairedVersions = availability();
  const pairedOutputs = { zh: 0, original: 0 };
  let usableItems = 0;
  const failed = { count: 0, kinds: {} as Record<string, number> };
  const byId = new Map(archive?.items.map((i) => [i.id, i]));
  const rule = tally(), model = tally(), combined = tally();
  const layers = { zh: 0, original: 0 };
  const versions = Object.fromEntries(LAYERS.map((l) => [l, { matched: 0, stale: 0, missing: 0 }])) as Record<EvidenceLayer, { matched: number; stale: number; missing: number }>;
  const ruleMs: number[] = [], modelMs: number[] = [], tokens = { input: 0, output: 0, items: 0 };
  const rows = [];
  for (const { report, gold } of confirmed) {
    const started = performance.now();
    const fromRules = ruleEvidence(report);
    ruleMs.push(performance.now() - started);
    count(rule, gold, resolveField("amount", fromRules, report), investorsOf(fromRules));
    let fromModel: FieldEvidence[] = [];
    const item = byId.get(report.article_id);
    if (archive) {
      if (!item) versions.zh.missing++;
      else if (item.error !== undefined || item.output === undefined) {
        // A call that failed or was never made: no reading, and the rules' result stands.
        const kind = item.error ?? "no_output";
        failed.count++;
        failed.kinds[kind] = (failed.kinds[kind] ?? 0) + 1;
      } else {
        // Each layer the archive gave or the output reads from is bound on its own.
        const bound = new Set<EvidenceLayer>();
        for (const layer of LAYERS) {
          const given = item.versions?.[layer];
          if (!given && !claimedLayers(item.output).has(layer)) continue;
          const now = reportVersion(report, layer);
          if (!given || !now) versions[layer].missing++;
          else if (given.revision !== now.revision || given.textHash !== now.textHash) versions[layer].stale++;
          else { versions[layer].matched++; bound.add(layer); }
        }
        fromModel = modelEvidence(boundOutput(item.output, bound), report);
        if (bound.size) usableItems++;
        for (const e of fromModel) if (e.status === "read") layers[e.version.layer]++;
        if (bound.size && typeof item.ms === "number") modelMs.push(item.ms);
        if (bound.size && item.usage) { tokens.input += item.usage.input ?? 0; tokens.output += item.usage.output ?? 0; tokens.items++; }
      }
      count(model, gold, resolveField("amount", fromModel, report), investorsOf(fromModel));
      // A layer is scored only on the reports that have its text: an unpaired report is no missed original reading.
      for (const layer of LAYERS) {
        if (!reportVersion(report, layer)) continue;
        const own = fromModel.filter((e) => e.version.layer === layer);
        count(perLayer[layer], gold, resolveField("amount", own, report), investorsOf(own));
        if (!report.original) continue;
        // The paired reports, layer beside layer on the same reports.
        count(pairedLayer[layer], gold, resolveField("amount", own, report), investorsOf(own));
        // A failed call gave no reading of any layer, whatever versions it was sent.
        const given = item && item.error === undefined && item.output !== undefined ? item.versions?.[layer] : undefined;
        const now = reportVersion(report, layer)!;
        if (!given) pairedVersions[layer].missing++;
        else if (given.revision !== now.revision || given.textHash !== now.textHash) pairedVersions[layer].stale++;
        else pairedVersions[layer].usable++;
        pairedOutputs[layer] += own.filter((e) => e.status === "read").length;
      }
      // Rules first; the model only fills what the rules left empty, and a disagreement empties the field.
      const ruleNames = investorsOf(fromRules);
      const known = new Set(ruleNames.map((i) => i.name && normalizeName(i.name)));
      const added = investorsOf(fromModel).filter((i) => {
        const key = i.name && normalizeName(i.name);
        if (key === null || known.has(key)) return false;
        known.add(key);
        return true;
      });
      count(combined, gold, resolveField("amount", [...fromRules, ...fromModel], report), [...ruleNames, ...added]);
    }
    rows.push({ id: report.article_id, version: reportVersion(report, "zh")!.textHash, gold: { amount: gold.amount ?? null, investors: gold.investors ?? [] },
      rule: fromRules.map(({ field, status, value, reason, quote }) => ({ field, status, value, reason, quote: quote?.text ?? null })),
      model: fromModel.map(({ field, status, value, reason, version }) => ({ field, status, value, reason, layer: version.layer })) });
  }
  const perItem = tokens.items ? { input: tokens.input / tokens.items, output: tokens.output / tokens.items } : null;
  const monthly = perItem && price
    ? Math.round((perItem.input * price.input + perItem.output * price.output) / 1e6 * price.monthlyReports * 100) / 100 : null;
  const bilingual = confirmed.filter((s) => s.report.original).length;
  const bilingualEvidence = !bilingual ? "缺证：样本没有外文原文层"
    : pairs?.kind === "fixture" ? `fixture：${bilingual} 篇配对只检验通路，不是真实原文` : `${bilingual} 篇有外文原文层`;
  const history = confirmed.filter((s) => s.provenance === "history").length;
  const snapshots = confirmed.filter((s) => s.provenance === "new_snapshot").length;
  const versionEvidence = !history && !snapshots ? "缺证：样本没有可核对的中文版本"
    : `${pairs?.kind === "fixture" ? "fixture：" : ""}${history} 篇中文版本有历史依据；${snapshots} 篇是新开发快照，没有历史版本证明，不能用于盲评`;
  const layerMetrics = (layer: EvidenceLayer) => ({ ...metrics(perLayer[layer]), evidence: perLayer[layer].reports ? null : NO_LAYER });
  return {
    set, confirmed: confirmed.length,
    evidence: {
      model: !archive ? NO_MODEL : !usableItems ? NOTHING_USABLE : archive.kind === "fixture" ? FIXTURE : `真实模型归档：${usableItems} 篇可用`,
      bilingual: bilingualEvidence,
      versions: versionEvidence,
    },
    model: archive ? { kind: archive.kind, name: archive.model ?? null, ...(archive.kind === "fixture" ? { note: FIXTURE } : {}) } : null,
    rule: { ...metrics(rule), ms: { total: Math.round(ruleMs.reduce((a, b) => a + b, 0)), median: median(ruleMs) }, tokens: 0, monthlyCost: 0 },
    modelOnly: archive ? { ...metrics(model), usable: usableItems, failed,
      byLayer: { zh: layerMetrics("zh"), original: layerMetrics("original") },
      paired: { reports: bilingual, versions: pairedVersions, outputs: pairedOutputs, zh: metrics(pairedLayer.zh), original: metrics(pairedLayer.original),
        ...(bilingual ? {} : { evidence: "缺证：样本没有外文原文层" }) },
      versions, layers, ms: { median: median(modelMs) }, tokens: perItem,
      monthlyCost: monthly === null ? null : { yuan: monthly, estimate: true, budgetShare: Math.round(monthly / MONTHLY_BUDGET * 1000) / 1000,
        formula: "(每条输入token×输入单价 + 每条输出token×输出单价) / 1e6 × 每月融资报道数" } } : NO_MODEL,
    rulesThenModel: archive ? metrics(combined) : NO_MODEL,
    // The fields do not take part in grouping: wrong merges are the rules' own (scripts/eval-funding-engine.ts).
    wrongMerges: "字段不参与分组，与规则相同，见 eval-funding-engine",
    rows,
  };
}

async function main() {
  const { values } = parseArgs({ options: { set: { type: "string" }, model: { type: "string" }, "price-in": { type: "string" },
    "price-out": { type: "string" }, "monthly-reports": { type: "string" }, pairs: { type: "string" }, json: { type: "boolean" } } });
  if (!SETS.includes(values.set as SetName)) throw new Error(`--set 只能是 ${SETS.join(" | ")}（独立评估集不在这里跑）`);
  const archive = values.model ? JSON.parse(readFileSync(values.model, "utf8")) as Archive : undefined;
  const price = values["price-in"] && values["price-out"] && values["monthly-reports"]
    ? { input: Number(values["price-in"]), output: Number(values["price-out"]), monthlyReports: Number(values["monthly-reports"]) } : undefined;
  const pairs = values.pairs ? JSON.parse(readFileSync(values.pairs, "utf8")) as Pairs : undefined;
  const result = evaluate(values.set as SetName, archive, price, pairs);
  if (values.json) process.stdout.write(JSON.stringify(result, null, 2) + "\n");
  else {
    const { rows, ...summary } = result;
    process.stdout.write(JSON.stringify(summary, null, 2) + "\n");
  }
}

if (process.argv[1] === import.meta.filename) {
  await main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 2;
  });
}
