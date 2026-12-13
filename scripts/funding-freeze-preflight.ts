// Freeze preflight for the funding engine's independent evaluation (issue #27). Run in the candidate's worktree before
// any candidate is run on the samples, and again on the frozen manifest by its reviewer:
//
//   node scripts/funding-freeze-preflight.ts --manifest <manifest.json> [--observations <observations.json>] [--output <report.json>]
//
// It reads, never changes, the samples and checks what the r5–r7 rounds lacked:
// - every sealed file (sets, labels, exclusion catalogues) still has the SHA-256 the manifest gives it, and the
//   candidate is the checked-out HEAD;
// - no independent sample was used before: against the other sets of the round, the manifest's exclusion catalogues
//   (consumed rounds, raw candidate pools, excerpts, reprints) and the repository's own funding fixtures, by
//   normalised link and headline; a deal (`gold.round`, `gold.pair`) sampled into two sets is one too. An id shared
//   with a manifest catalogue alone is listed for a look; reprints of one deal inside one set are expected;
// - each independent sample gives its link and scoring layer (`published`: the Chinese title and summary production
//   reads; `original`: the source's own language), and each set its sampler, collection date and pool;
// - per set and layer, the sample reading and coverage of eval-funding-engine.ts, with the minimums the gold alone
//   already cannot reach (the effective denominators are the candidate's reads, in the evaluation report);
// - the manifest digest (the manifest without its review, with every file digest) and whether a second person
//   reviewed exactly that digest.
// With --observations, it also checks a 7-day observation record (docs/funding-rollout.md) against the candidate.
// A report is written whenever the inputs can be read; read `verdict`. Exit code 2 is a command or input error.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { stableJson } from "@aihot/contracts/sync";
import { addDays, beijingDate, beijingMidnight, isValidDate } from "@aihot/contracts/time";
import { coverageOf, historicalAudit, minimum, readSamples, suiteKinds, type Suite } from "./eval-funding-engine.ts";

const INDEPENDENT = new Set<Suite>(["holdout", "rumours", "negatives", "roundups"]);
const LAYERS = ["published", "original"] as const;
const OBSERVATION_DAYS = 7;
const DAILY_ROWS = 10;
const repo = path.join(import.meta.dirname, "..");
const BUILT_IN = path.join(repo, "tests", "fixtures", "funding");

type Json = Record<string, unknown>;
interface FileRef { path: string; sha256?: string }
interface Key { set: string; id: string | null }

const digest = (raw: Buffer | string) => createHash("sha256").update(raw).digest("hex");
const isObject = (value: unknown): value is Json => !!value && typeof value === "object" && !Array.isArray(value);

/** A headline as two copies of one report share it: NFKC, case, spacing and punctuation aside. Short ones say too little. */
export function headlineKey(title: unknown): string | null {
  if (typeof title !== "string") return null;
  const key = title.normalize("NFKC").toLowerCase().replace(/[\s\p{P}\p{S}]/gu, "");
  return key.length >= 8 ? key : null;
}

const TRACKING = /^(utm_|spm$|from$|share|ref$|source$|src$|wechat_|scene$)/i;
/** A link as two copies of one page share it: scheme, `www.`, fragment, trailing slash and tracking parameters aside. */
export function linkKey(url: unknown): string | null {
  if (typeof url !== "string") return null;
  let parsed: URL;
  try { parsed = new URL(url.trim()); } catch { return null; }
  if (!/^https?:$/.test(parsed.protocol)) return null;
  const params = [...parsed.searchParams].filter(([name]) => !TRACKING.test(name)).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const query = params.length ? `?${new URLSearchParams(params)}` : "";
  return `${parsed.hostname.toLowerCase().replace(/^www\./, "")}${parsed.pathname.replace(/\/+$/, "")}${query}`;
}

/** Every headline, link and id in a catalogue of any shape: sets, pools, excerpts, history and parse cases alike. */
function catalogue(data: unknown) {
  const titles = new Map<string, string | null>();
  const links = new Map<string, string | null>();
  const ids = new Set<string>();
  const walk = (value: unknown) => {
    if (Array.isArray(value)) return value.forEach(walk);
    if (!isObject(value)) return;
    const id = typeof value.id === "string" ? value.id : null;
    const title = headlineKey(value.title);
    if (title && !titles.has(title)) titles.set(title, id);
    for (const field of ["url", "siteUrl", "link", "originalUrl", "sourceUrl"]) {
      const link = linkKey(value[field]);
      if (link && !links.has(link)) links.set(link, id);
    }
    for (const link of Array.isArray(value.urls) ? value.urls : []) {
      const key = linkKey(link);
      if (key && !links.has(key)) links.set(key, id);
    }
    if (id && (value.title !== undefined || value.url !== undefined || value.gold !== undefined || value.round !== undefined)) ids.add(id);
    Object.values(value).forEach(walk);
  };
  walk(data);
  return { titles, links, ids };
}

function read(ref: FileRef, base: string, role: string, files: Array<Json>, problems: string[]) {
  const file = path.resolve(base, ref.path);
  if (!existsSync(file)) throw new Error(`${role} 文件不存在: ${ref.path}`);
  const raw = readFileSync(file);
  const actual = digest(raw);
  const ok = ref.sha256 === actual;
  files.push({ role, path: ref.path, expected: ref.sha256 ?? null, actual, ok });
  if (!ok) problems.push(`${role} ${ref.path} 的 SHA-256 与冻结清单不符（清单 ${ref.sha256 ?? "缺"}，实际 ${actual}）：封存后不得改动，补查用新文件`);
  return JSON.parse(raw.toString("utf8")) as unknown;
}

function fileRef(value: unknown, key: string): FileRef {
  if (!isObject(value) || typeof value.path !== "string") throw new Error(`${key} 需要 { path, sha256 }`);
  return { path: value.path, sha256: typeof value.sha256 === "string" ? value.sha256 : undefined };
}

export function freezePreflight(manifestPath: string, head: string) {
  const base = path.dirname(path.resolve(manifestPath));
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as Json;
  if (manifest.version !== 1 || !Array.isArray(manifest.suites) || !manifest.suites.length) throw new Error("清单需要 version: 1 和非空 suites");
  const problems: string[] = [];
  const files: Json[] = [];
  const candidate = String(manifest.candidate ?? "");
  if (!/^[a-f0-9]{40}$/.test(candidate)) problems.push("清单的候选必须是完整的 40 位提交 SHA");
  else if (candidate !== head) problems.push(`清单的候选 ${candidate} 不是当前工作树的 HEAD ${head}：预检须在候选工作树运行`);
  if (typeof manifest.operator !== "string" || !manifest.operator.trim()) problems.push("清单需要 operator（样本负责人）");

  // Exclusion catalogues: those the manifest seals, then every funding fixture of the repository.
  // A bare id means something only in a sampler's own catalogue: fixture ids (h1, case names) are not compared.
  const exclusions: Array<{ set: string; data: ReturnType<typeof catalogue>; ids: boolean }> = [];
  for (const [index, entry] of ((manifest.exclusions as unknown[]) ?? []).entries()) {
    if (!isObject(entry) || typeof entry.name !== "string") throw new Error(`exclusions[${index}] 需要 name`);
    exclusions.push({ set: entry.name, data: catalogue(read(fileRef(entry, `exclusions[${index}]`), base, "exclusion", files, problems)), ids: true });
  }
  const builtInExclusions = readdirSync(BUILT_IN).filter((name) => name.endsWith(".json")).sort().map((name) => {
    const raw = readFileSync(path.join(BUILT_IN, name));
    const set = path.relative(repo, path.join(BUILT_IN, name));
    exclusions.push({ set, data: catalogue(JSON.parse(raw.toString("utf8"))), ids: false });
    return { path: set, sha256: digest(raw) };
  });

  const overlaps: Array<{ by: "url" | "title" | "deal"; suite: string; id: string; with: Key }> = [];
  const idMatches: Array<{ suite: string; id: string; with: Key }> = [];
  const owners = { url: new Map<string, Key>(), title: new Map<string, Key>(), deal: new Map<string, Key>() };
  const suites = (manifest.suites as unknown[]).map((entry, index) => {
    if (!isObject(entry)) throw new Error(`suites[${index}] 必须为对象`);
    const suite = entry.suite as Suite;
    if (!Object.hasOwn(suiteKinds, suite)) throw new Error(`suites[${index}].suite 必须为 ${Object.keys(suiteKinds).join("|")}`);
    const input = read(fileRef(entry.input, `suites[${index}].input`), base, "input", files, problems);
    const labels = entry.labels === undefined ? undefined : read(fileRef(entry.labels, `suites[${index}].labels`), base, "labels", files, problems);
    const raw = (isObject(input) && Array.isArray(input.items) ? input.items : []) as Json[];
    let samples: ReturnType<typeof readSamples>;
    try { samples = readSamples(input, labels, suite); } catch (error) {
      problems.push(`${suite} 结构错误：${error instanceof Error ? error.message : String(error)}`);
      return { suite, reports: raw.length, structural: "错误" };
    }
    if (!INDEPENDENT.has(suite)) {
      const inputSha = files.at(labels === undefined ? -1 : -2)!.actual;
      const historical = suite === "audit" && samples.length === historicalAudit.reports && inputSha === historicalAudit.input
        && labels !== undefined && files.at(-1)!.actual === historicalAudit.labels;
      return { suite, reports: samples.length, structural: "通过", auditScope: suite === "audit" ? (historical ? "historical-122" : "custom") : undefined,
        coverage: coverageOf(samples, suite).coverage, note: "开放回归：不查排重，不作独立证据" };
    }
    const prov = entry.provenance;
    if (!isObject(prov) || !["sampler", "collectedAt", "pool"].every((key) => typeof prov[key] === "string" && (prov[key] as string).trim())) {
      problems.push(`${suite} 需要 provenance：sampler、collectedAt、pool`);
    }
    const provenanceMissing = raw.filter((item) => !linkKey(item.url) || !(LAYERS as readonly unknown[]).includes(item.layer)).map((item) => String(item.id));
    if (provenanceMissing.length) problems.push(`${suite} 有 ${provenanceMissing.length} 篇缺原文链接或计分层（published|original）：${provenanceMissing.join("、")}`);

    // Overlaps: other sets of this round (by the set that sampled it first), then every catalogue.
    const local = { url: new Map<string, Key>(), title: new Map<string, Key>(), deal: new Map<string, Key>() };
    for (const item of raw) {
      const id = String(item.id);
      const gold = isObject(item.gold) ? item.gold : {};
      const keys = {
        url: [linkKey(item.url)], title: [headlineKey(item.title)],
        deal: [gold.round, gold.pair].map((value) => (typeof value === "string" ? value : null)),
      };
      for (const by of ["url", "title", "deal"] as const) {
        for (const key of keys[by]) {
          if (!key) continue;
          const owner = owners[by].get(key);
          if (owner && owner.set !== suite) overlaps.push({ by, suite, id, with: owner });
          else if (!local[by].has(key)) local[by].set(key, { set: suite, id });
          if (by === "deal") continue;
          for (const { set, data } of exclusions) {
            const map = by === "url" ? data.links : data.titles;
            if (map.has(key)) overlaps.push({ by, suite, id, with: { set, id: map.get(key) ?? null } });
          }
        }
      }
      for (const { set, data, ids } of exclusions) if (ids && data.ids.has(id)) idMatches.push({ suite, id, with: { set, id } });
    }
    for (const by of ["url", "title", "deal"] as const) for (const [key, owner] of local[by]) if (!owners[by].has(key)) owners[by].set(key, owner);

    // Coverage per scoring layer: the hard gates are read on what production reads, the original layer apart.
    const layers: Record<string, number> = {};
    const perLayer: Record<string, unknown> = {};
    for (const layer of LAYERS) {
      const part = raw.filter((item) => item.layer === layer);
      if (!part.length) continue;
      layers[layer] = part.length;
      const ids = new Set(part.map((item) => item.id));
      const { coverage, short, verdict } = coverageOf(samples.filter((sample) => ids.has(sample.report.article_id)), suite);
      // The gold bounds what the candidate can read: below a minimum here, the set is short whatever it reads.
      const bounds = suite === "holdout"
        ? [["company", coverage.company, minimum.company], ["label", coverage.label, minimum.label], ["amount", coverage.amount, minimum.amount],
          ["investors", coverage.investors, minimum.investors], ["merges", coverage.multiRounds, minimum.merges]] as const
        : [];
      const bounded = bounds.filter(([, n, min]) => n < min).map(([key, n, min]) => ({ key, n, min }));
      perLayer[layer] = { coverage, short: [...short, ...bounded], verdict: bounded.length ? "样本不足" : verdict };
    }
    return { suite, reports: samples.length, structural: "通过", layers, ...perLayer, provenanceMissing };
  });
  if (overlaps.length) problems.push(`${overlaps.length} 篇与已用材料或本轮其他套重复：交给样本负责人在冻结前换样，不在评估后删样改分`);

  // The digest a reviewer signs: the manifest without its review, and every file as read.
  const { review, ...sealed } = manifest;
  const manifestDigest = digest(stableJson({ manifest: sealed, files: files.map((f) => [f.role, f.path, f.actual]), builtInExclusions }));
  const r = isObject(review) ? review : null;
  const reviewStatus = !r ? "未复核"
    : r.manifestDigest !== manifestDigest ? "摘要不符"
    : typeof r.reviewer !== "string" || !r.reviewer.trim() ? "未复核"
    : r.reviewer.trim() === String(manifest.operator ?? "").trim() ? "复核人即操作人" : "已复核";
  const insufficient = suites.some((s) => LAYERS.some((layer) => layer === "published" && (s as Json)[layer] && ((s as Json)[layer] as Json).verdict === "样本不足"))
    || suites.some((s) => INDEPENDENT.has(s.suite) && !(s as Json).published && s.structural === "通过");
  const verdict = problems.length ? "拒绝" : insufficient ? "样本不足" : reviewStatus === "已复核" ? "可冻结" : "未复核";
  return {
    version: 1, mode: "freeze-preflight", round: manifest.round ?? null, candidate, head, operator: manifest.operator ?? null,
    manifestDigest, review: { status: reviewStatus, reviewer: r?.reviewer ?? null, reviewedAt: r?.reviewedAt ?? null },
    files, builtInExclusions, suites, overlaps, idMatches, problems, verdict,
  };
}

/**
 * A 7-day observation record: each Beijing day checked on the candidate's own deployment (same commit and image),
 * with a rebuild applied after it was deployed and never going back, and ten rows checked (or the reason for fewer),
 * no round checked twice. An earlier release's days are not the candidate's evidence.
 */
export function checkObservations(record: unknown, candidate: string) {
  if (!isObject(record) || !Array.isArray(record.days) || !isObject(record.deployment)) throw new Error("观察记录需要 deployment 和 days");
  const problems: string[] = [];
  const incomplete: string[] = [];
  const deployedAt = Date.parse(String(record.deployment.deployedAt));
  const image = record.deployment.image;
  if (record.candidate !== candidate) problems.push(`观察记录的候选 ${String(record.candidate)} 不是冻结清单的候选 ${candidate}`);
  if (!Number.isFinite(deployedAt) || typeof image !== "string") problems.push("deployment 需要 image 和带时区的 deployedAt");
  const days = (record.days as Json[]).slice().sort((a, b) => String(a.day).localeCompare(String(b.day)));
  const seen = new Map<string, string>();
  const gaps: Json[] = [];
  const wrongMerges: Json[] = [];
  const wrongAmounts: Json[] = [];
  let rows = 0;
  let applied = -1;
  for (const [index, d] of days.entries()) {
    const day = String(d.day);
    if (!isValidDate(day)) { problems.push(`日期无效：${day}`); continue; }
    if (index > 0 && day !== addDays(String(days[index - 1]!.day), 1)) incomplete.push(`${day} 与前一天不连续`);
    if (d.deploySha !== candidate) problems.push(`${day} 记录在 ${String(d.deploySha)} 上：旧版或其他版本的观察不能代替候选版`);
    if (d.image !== image) problems.push(`${day} 的镜像 ${String(d.image)} 与部署记录 ${String(image)} 不同`);
    const lastSuccess = Date.parse(String(d.lastSuccessAt));
    const checked = Date.parse(String(d.checkedAt));
    if (!Number.isFinite(lastSuccess) || lastSuccess < deployedAt) problems.push(`${day} 的最近成功重建不在候选部署之后：不能证明候选版已应用代次`);
    if (!Number.isFinite(checked) || checked < beijingMidnight(day).getTime() || lastSuccess > checked) problems.push(`${day} 的核对时间须在当天北京 00:00 之后、最近成功重建之后`);
    if (typeof d.applied !== "number" || typeof d.requested !== "number" || d.applied > d.requested || d.applied < applied) {
      problems.push(`${day} 的 applied/requested 不成立（applied 须不超过 requested，且不比前一天小）`);
    } else applied = d.applied;
    if (typeof d.reviewer !== "string" || !d.reviewer.trim()) incomplete.push(`${day} 缺复核人`);
    const list = Array.isArray(d.rows) ? d.rows as Json[] : [];
    rows += list.length;
    if (list.length < DAILY_ROWS) {
      if (typeof d.gap === "string" && d.gap.trim()) gaps.push({ day, rows: list.length, gap: d.gap });
      else incomplete.push(`${day} 只抽查 ${list.length} 行且未写缺口原因`);
    }
    for (const row of list) {
      const key = String(row.roundKey ?? "");
      if (!key) { incomplete.push(`${day} 有一行缺轮次键`); continue; }
      if (seen.has(key)) problems.push(`轮次 ${key} 在 ${seen.get(key)} 和 ${day} 重复抽查：同一轮只算一行`);
      else seen.set(key, day);
      if (row.wrongMerge === true) wrongMerges.push({ day, roundKey: key });
      if (row.wrongAmount === true) wrongAmounts.push({ day, roundKey: key });
    }
  }
  if (days.length < OBSERVATION_DAYS) incomplete.push(`只有 ${days.length} 个北京日，需要连续 ${OBSERVATION_DAYS} 天`);
  const verdict = problems.length ? "拒绝" : incomplete.length ? "不完整" : wrongMerges.length || wrongAmounts.length ? "有错误" : "记录完整";
  return {
    verdict, days: days.length, from: days[0]?.day ?? null, to: days.at(-1)?.day ?? null, rows, gaps, wrongMerges, wrongAmounts,
    problems, incomplete, firstSuccessDay: Number.isFinite(deployedAt) ? beijingDate(deployedAt) : null,
  };
}

if (import.meta.main) {
  try {
    const { values } = parseArgs({ options: { manifest: { type: "string" }, observations: { type: "string" }, output: { type: "string" } } });
    if (!values.manifest) throw new Error("需要 --manifest");
    if (values.output && existsSync(values.output)) throw new Error("报告已存在: " + values.output);
    const head = execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8" }).trim();
    const report: Json = freezePreflight(values.manifest, head);
    if (values.observations) report.observation = checkObservations(JSON.parse(readFileSync(values.observations, "utf8")), String(report.candidate));
    const json = JSON.stringify(report, null, 2) + "\n";
    if (values.output) writeFileSync(values.output, json, { flag: "wx" });
    else process.stdout.write(json);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 2;
  }
}
