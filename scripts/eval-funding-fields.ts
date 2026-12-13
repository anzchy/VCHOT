// Field evidence experiment (#71): the production rules against a model reading on the same open samples, per
// field. The rules run here; a model reading only comes from an archive of real structured outputs (--model),
// re-checked by the evidence validator and bound to each report's version. This script never calls a model.
// Without an archive the model column says 无数据. An archive marked "fixture" only shows the mechanism works:
// its numbers are not a measurement of any model, and the report says so.
//
//   node scripts/eval-funding-fields.ts --set labels|holdout-r2 [--model archive.json]
//     [--price-in 元/百万token --price-out 元/百万token --monthly-reports N] [--json]
//
// Archive: { "kind": "archive" | "fixture", "model": "...", "items": [{ "id", "revision", "textHash",
// "output": {...see ModelFundingFields}, "usage": { "input": n, "output": n }, "ms": n }] }.
import { readFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { performance } from "node:perf_hooks";
import { modelEvidence, reportVersion, resolveField, ruleEvidence, type AmountValue, type FieldEvidence, type InvestorValue, type LayeredReport } from "../modules/funding/backend/evidence.ts";
import { amountText, normalizeName } from "./funding-prototype.ts";

const DIR = path.join(import.meta.dirname, "..", "tests", "fixtures", "funding");
// Independent sets for #27 are not read here, whatever is asked for.
const SETS = ["labels", "holdout-r2"] as const;
type SetName = typeof SETS[number];
// The site's monthly model budget the receipts' circuit breaker enforces (元).
const MONTHLY_BUDGET = 100;

interface Gold { kind: string; amount?: string | null; investors?: string[] }
interface Sample { report: LayeredReport; gold: Gold }
interface ArchiveItem { id: string; revision: number; textHash: string; output: unknown; usage?: { input?: number; output?: number }; ms?: number }
interface Archive { kind: "archive" | "fixture"; model?: string; items: ArchiveItem[] }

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

const sameAmount = (got: AmountValue, gold: string) => amountText(got.text.replace(/人民币\s*$/, "")) === amountText(gold.replace(/人民币\s*$/, ""));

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
  const goldNames = (gold.investors ?? []).map(normalizeName);
  const named = investors.filter((i) => i.name !== null);
  t.investorGold += goldNames.length;
  t.investorRead += named.length;
  t.investorRight += named.filter((i) => goldNames.includes(normalizeName(i.name!))).length;
  if (named.length) t.investorReports++;
  for (const i of investors) t.roles[i.role] = (t.roles[i.role] ?? 0) + 1;
}

const rate = (n: number, d: number) => ({ n, d, rate: d ? Math.round(n / d * 1000) / 1000 : null });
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
const median = (xs: number[]) => xs.length ? [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]! : null;

export function evaluate(set: SetName, archive?: Archive, price?: { input: number; output: number; monthlyReports: number }) {
  const confirmed = samples(set).filter((s) => s.gold.kind === "confirmed");
  const byId = new Map(archive?.items.map((i) => [i.id, i]));
  const rule = tally(), model = tally(), combined = tally();
  const layers = { zh: 0, original: 0 };
  const versions = { matched: 0, stale: 0, missing: 0 };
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
      const zh = reportVersion(report, "zh")!;
      if (!item) versions.missing++;
      else if (item.revision !== report.revision || item.textHash !== zh.textHash) versions.stale++;
      else {
        versions.matched++;
        fromModel = modelEvidence(item.output, report);
        for (const e of fromModel) if (e.status === "read") layers[e.version.layer]++;
        if (typeof item.ms === "number") modelMs.push(item.ms);
        if (item.usage) { tokens.input += item.usage.input ?? 0; tokens.output += item.usage.output ?? 0; tokens.items++; }
      }
      count(model, gold, resolveField("amount", fromModel, report), investorsOf(fromModel));
      // Rules first; the model only fills what the rules left empty, and a disagreement empties the field.
      const ruleNames = investorsOf(fromRules);
      const known = new Set(ruleNames.map((i) => i.name && normalizeName(i.name)));
      count(combined, gold, resolveField("amount", [...fromRules, ...fromModel], report),
        [...ruleNames, ...investorsOf(fromModel).filter((i) => !known.has(i.name && normalizeName(i.name)))]);
    }
    rows.push({ id: report.article_id, version: reportVersion(report, "zh")!.textHash, gold: { amount: gold.amount ?? null, investors: gold.investors ?? [] },
      rule: fromRules.map(({ field, status, value, reason, quote }) => ({ field, status, value, reason, quote: quote?.text ?? null })),
      model: fromModel.map(({ field, status, value, reason, version }) => ({ field, status, value, reason, layer: version.layer })) });
  }
  const perItem = tokens.items ? { input: tokens.input / tokens.items, output: tokens.output / tokens.items } : null;
  const monthly = perItem && price
    ? Math.round((perItem.input * price.input + perItem.output * price.output) / 1e6 * price.monthlyReports * 100) / 100 : null;
  return {
    set, confirmed: confirmed.length,
    model: archive ? { kind: archive.kind, name: archive.model ?? null, ...(archive.kind === "fixture" ? { note: "fixture：只检验机制，不是任何模型的效果" } : {}) } : null,
    rule: { ...metrics(rule), ms: { total: Math.round(ruleMs.reduce((a, b) => a + b, 0)), median: median(ruleMs) }, tokens: 0, monthlyCost: 0 },
    modelOnly: archive ? { ...metrics(model), versions, layers, ms: { median: median(modelMs) }, tokens: perItem,
      monthlyCost: monthly === null ? null : { yuan: monthly, estimate: true, budgetShare: Math.round(monthly / MONTHLY_BUDGET * 1000) / 1000,
        formula: "(每条输入token×输入单价 + 每条输出token×输出单价) / 1e6 × 每月融资报道数" } } : "无数据",
    rulesThenModel: archive ? metrics(combined) : "无数据",
    // The fields do not take part in grouping: wrong merges are the rules' own (scripts/eval-funding-engine.ts).
    wrongMerges: "字段不参与分组，与规则相同，见 eval-funding-engine",
    rows,
  };
}

async function main() {
  const { values } = parseArgs({ options: { set: { type: "string" }, model: { type: "string" }, "price-in": { type: "string" },
    "price-out": { type: "string" }, "monthly-reports": { type: "string" }, json: { type: "boolean" } } });
  if (!SETS.includes(values.set as SetName)) throw new Error(`--set 只能是 ${SETS.join(" | ")}（独立评估集不在这里跑）`);
  const archive = values.model ? JSON.parse(readFileSync(values.model, "utf8")) as Archive : undefined;
  if (archive && (!["archive", "fixture"].includes(archive.kind) || !Array.isArray(archive.items))) throw new Error("归档需要 kind 和 items");
  const price = values["price-in"] && values["price-out"] && values["monthly-reports"]
    ? { input: Number(values["price-in"]), output: Number(values["price-out"]), monthlyReports: Number(values["monthly-reports"]) } : undefined;
  const result = evaluate(values.set as SetName, archive, price);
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
