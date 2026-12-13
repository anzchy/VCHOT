import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { beijingMidnight } from "@aihot/contracts/time";
import type { FundingReport } from "../modules/funding/backend/merge.ts";

const kinds = ["confirmed", "rumour", "negative", "roundup"] as const;
type Kind = typeof kinds[number];
export const suiteKinds = {
  dev: kinds,
  audit: kinds,
  holdout: kinds,
  rumours: ["rumour", "confirmed", "negative"],
  negatives: ["negative", "confirmed"],
  roundups: ["roundup", "confirmed"],
} satisfies Record<string, readonly Kind[]>;
export type Suite = keyof typeof suiteKinds;

interface Gold {
  kind: Kind;
  round?: string;
  company?: string;
  label?: string;
  amount?: string | null;
  investors?: string[];
  pair?: string;
  trap?: string;
}
export interface Sample {
  report: FundingReport;
  source: { id: string; name: string };
  gold?: Gold;
}

// Keep the documented minimums in docs/funding-rules.md in sync with the legacy evaluator.
export const minimum = { merges: 10, company: 20, label: 20, amount: 15, investors: 15, rounds: 10,
  multiRounds: 10, rumours: 20, confusers: 20, negatives: 20, controls: 20, roundups: 20 };

// The original open snapshot and its reviewed transaction labels (docs/funding-rollout.md).
export const historicalAudit = {
  reports: 122,
  input: "91e017d221f0aad5f58e2327f83932af5c7ade851a5b23eb5c1966128a84a6af",
  labels: "13f9d8dc33c8effcf9c56a96d38134afecc48aa4c7b7bc9d7b418486228e164b",
};

function object(value: unknown, key: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(key + " 必须为对象");
  return value as Record<string, unknown>;
}

function items(value: unknown) {
  const list = object(value, "根对象").items;
  if (!Array.isArray(list) || !list.length) throw new Error("items 必须为非空数组");
  return list.map((entry, index) => object(entry, "items[" + index + "]"));
}

function string(value: unknown, key: string): string {
  if (typeof value !== "string" || !value.trim()) throw new Error(key + " 必须为非空字符串");
  return value;
}

function strings(value: unknown, key: string): string[] {
  if (!Array.isArray(value)) throw new Error(key + " 必须为字符串数组");
  return value.map((entry) => string(entry, key));
}

function flag(value: unknown, key: string): boolean {
  if (value === undefined) return false;
  if (typeof value !== "boolean") throw new Error(key + " 必须为布尔值");
  return value;
}

function date(value: unknown, key: string): Date {
  const raw = string(value, key);
  const day = raw.slice(0, 10);
  const iso = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2}))?$/;
  const dayTime = Date.parse(day);
  const parsed = raw === day ? beijingMidnight(day) : new Date(raw);
  if (!iso.test(raw) || !Number.isFinite(dayTime) || new Date(dayTime).toISOString().slice(0, 10) !== day ||
      !Number.isFinite(parsed.getTime())) throw new Error(key + " 必须为有效的日期或带时区的时间");
  return parsed;
}

function readGold(value: unknown, suite: Suite, id: string): Gold {
  const raw = object(value, id + ".gold");
  const kind = raw.kind as Kind;
  if (!(suiteKinds[suite] as readonly Kind[]).includes(kind)) throw new Error(id + " 的 gold.kind 样本类型与 --suite 不符");
  const gold: Gold = { kind };
  for (const key of ["round", "company", "label", "pair", "trap"] as const) {
    if (raw[key] !== undefined) gold[key] = string(raw[key], id + ".gold." + key);
  }
  if (raw.amount !== undefined) gold.amount = raw.amount === null ? null : string(raw.amount, id + ".gold.amount");
  if (raw.investors !== undefined) gold.investors = strings(raw.investors, id + ".gold.investors");
  return gold;
}

export function readSamples(input: unknown, labels: unknown, suite: Suite): Sample[] {
  const labelById = new Map<string, Record<string, unknown>>();
  if (labels !== undefined) {
    for (const entry of items(labels)) {
      const id = string(entry.id, "labels.id");
      if (labelById.has(id)) throw new Error("标注重复 ID: " + id);
      labelById.set(id, entry);
    }
  }
  const ids = new Set<string>();
  const copies = new Set<string>();
  const selected: Sample[] = [];
  for (const entry of items(input)) {
    const id = string(entry.id, "id");
    if (ids.has(id)) throw new Error("报道重复 ID: " + id);
    ids.add(id);
    const external = labelById.get(id);
    if (external && entry.gold !== undefined) throw new Error(id + " 同时有内嵌和外部标注");
    const source = object(entry.source, id + ".source");
    const publisher = { id: string(source.id, id + ".source.id"), name: string(source.name, id + ".source.name") };
    const title = string(entry.title, id + ".title");
    const summary = entry.summary;
    if (summary !== null && typeof summary !== "string") throw new Error(id + ".summary 必须为字符串或 null");
    const published = date(entry.publishedAt, id + ".publishedAt");
    const discovered = date(entry.discoveredAt ?? entry.timelineAt ?? entry.publishedAt, id + ".discoveredAt");
    const revision = entry.revision === undefined ? 1 : entry.revision;
    if (typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 1) throw new Error(id + ".revision 必须为正整数");
    const report: FundingReport = {
      article_id: id, revision, title, summary, published_at: published, discovered_at: discovered,
      tags: entry.tags === undefined ? [] : strings(entry.tags, id + ".tags"),
      composite: flag(entry.composite, id + ".composite"),
      date_only: flag(entry.dateOnly, id + ".dateOnly") || String(entry.publishedAt).length === 10,
    };
    const raw = entry.gold ?? external;
    if (entry.gold === null) throw new Error(id + ".gold 必须为对象");
    const gold = raw === undefined ? undefined : readGold(raw, suite, id);
    if (suite === "dev" && labels !== undefined && external?.split !== "dev") continue;
    const copy = JSON.stringify([publisher.id, published.toISOString(), title.normalize("NFKC").trim(), summary?.trim() ?? ""]);
    if (copies.has(copy)) throw new Error("重复报道（同源、同时间及同文）: " + id);
    copies.add(copy);
    selected.push({ report, source: publisher, gold });
  }
  for (const id of labelById.keys()) if (!ids.has(id)) throw new Error("标注 ID 无原文: " + id);
  if (!selected.length) throw new Error("所选样本为空");
  return selected;
}

export function coverageOf(samples: readonly Sample[], suite: Suite) {
  const labelled = samples.flatMap((sample) => sample.gold ? [sample.gold] : []);
  const real = labelled.filter((gold) => gold.kind === "confirmed");
  const rounds = new Map<string, number>();
  for (const gold of real) if (gold.round) rounds.set(gold.round, (rounds.get(gold.round) ?? 0) + 1);
  const coverage = {
    reports: samples.length, unlabelled: samples.length - labelled.length,
    missingRound: real.filter((gold) => !gold.round).length,
    missingCompany: real.filter((gold) => !gold.company).length,
    missingLabel: real.filter((gold) => gold.label === undefined).length,
    missingAmount: real.filter((gold) => gold.amount === undefined).length,
    missingInvestors: real.filter((gold) => gold.investors === undefined).length,
    company: real.filter((gold) => gold.company).length,
    label: real.filter((gold) => gold.label && gold.label !== "未标注").length,
    amount: real.filter((gold) => gold.amount).length,
    investors: real.filter((gold) => gold.investors?.length).length,
    rounds: rounds.size, multiRounds: [...rounds.values()].filter((count) => count >= 2).length,
    rumours: labelled.filter((gold) => gold.kind === "rumour").length,
    confusers: labelled.filter((gold) => gold.kind === "confirmed" || gold.kind === "negative").length,
    negatives: labelled.filter((gold) => gold.kind === "negative").length,
    controls: real.length,
    roundups: labelled.filter((gold) => gold.kind === "roundup").length,
  };
  // Only classification counts can be checked against the gates before running the engine.
  const inputMinimums = {
    dev: [],
    holdout: [],
    audit: [],
    rumours: ["rumours", "confusers"],
    negatives: ["negatives", "controls"],
    roundups: ["roundups", "controls", "company"],
  } as const;
  const short = inputMinimums[suite].filter((key) => coverage[key] < minimum[key])
    .map((key) => ({ key, n: coverage[key], min: minimum[key] }));
  const incomplete = coverage.unlabelled > 0
    || (["audit", "dev", "holdout"].includes(suite) && coverage.missingRound > 0)
    || (["dev", "holdout", "roundups"].includes(suite) && coverage.missingCompany > 0)
    || (["dev", "holdout"].includes(suite) && (coverage.missingLabel > 0 || coverage.missingAmount > 0 || coverage.missingInvestors > 0));
  return { coverage, short, verdict: short.length || incomplete ? "样本不足" : "结构验证通过" };
}

export function jsonFile(file: string, expected?: string) {
  const raw = readFileSync(file);
  const sha256 = createHash("sha256").update(raw).digest("hex");
  if (expected !== undefined && expected !== sha256) throw new Error("输入 SHA-256 不匹配");
  return { data: JSON.parse(raw.toString("utf8")) as unknown, sha256 };
}

async function main() {
  const { values } = parseArgs({ options: {
    candidate: { type: "string" }, input: { type: "string" }, labels: { type: "string" },
    suite: { type: "string" }, output: { type: "string" }, "input-sha256": { type: "string" },
    "validate-only": { type: "boolean" }, final: { type: "boolean" },
  } });
  const suite = values.suite as Suite;
  if (!Object.hasOwn(suiteKinds, suite) || !values.input) throw new Error("需要 --suite dev|audit|holdout|rumours|negatives|roundups 和 --input");
  const git = (args: string[]) => execFileSync("git", args, { cwd: import.meta.dirname, encoding: "utf8" }).trim();
  const candidate = git(["rev-parse", "HEAD"]);
  if (values.candidate !== candidate) throw new Error("--candidate 必须为当前工作树的完整 HEAD SHA");
  if (values.labels && !["dev", "audit"].includes(suite)) throw new Error("--labels 仅用于历史 dev/audit");
  if (values.output && existsSync(values.output)) throw new Error("报告已存在: " + values.output);
  if (values.final) {
    if (["dev", "audit"].includes(suite) || values["validate-only"] || !values.output ||
        !/^[a-f0-9]{64}$/.test(values["input-sha256"] ?? "")) {
      throw new Error("--final 需要独立样本套别、--input-sha256 和 --output");
    }
    if (git(["status", "--porcelain", "--untracked-files=no"])) throw new Error("--final 需要干净的候选工作树");
  }
  const input = jsonFile(values.input, values["input-sha256"]);
  const labels = values.labels ? jsonFile(values.labels) : undefined;
  const samples = readSamples(input.data, labels?.data, suite);
  const preflight = coverageOf(samples, suite);
  const evidence = { candidate, node: process.version, input: { sha256: input.sha256 }, labels: labels && { sha256: labels.sha256 } };
  const isHistoricalAudit = samples.length === historicalAudit.reports
    && input.sha256 === historicalAudit.input && labels?.sha256 === historicalAudit.labels;
  const auditScope = suite === "audit" ? (isHistoricalAudit ? "historical-122" : "custom") : undefined;
  const metadata = { version: 1, suite, auditScope, evidence, coverage: preflight.coverage,
    short: preflight.short, preflightVerdict: preflight.verdict };
  const result = values["validate-only"]
    ? { ...metadata, mode: "preflight", verdict: preflight.verdict }
    : { ...metadata, mode: "evaluation", final: !!values.final,
      ...(await import("./funding-engine-score.ts")).evaluate(samples, suite, minimum, preflight.verdict === "样本不足") };
  const json = JSON.stringify(result, null, 2) + "\n";
  if (values.output) writeFileSync(values.output, json, { flag: "wx" });
  else process.stdout.write(json);
}

// Imported by the freeze preflight (funding-freeze-preflight.ts) for the same sample reading and coverage.
if (import.meta.main) {
  await main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 2;
  });
}
