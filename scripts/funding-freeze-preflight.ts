// Freeze preflight for the funding engine's independent evaluation (issue #27). Run in the candidate's worktree before
// any candidate is run on the samples, and again on the frozen manifest by its reviewer:
//
//   node scripts/funding-freeze-preflight.ts --manifest <manifest.json> [--observations <observations.json>] [--output <report.json>]
//
// It reads, never changes, the samples. Each set gets a local verdict (its structure and the denominators its gold can
// give, `suites[].local`); the overall verdict is about the #27 acceptance, and only `机器预检通过` lets the candidate run
// once on the sets. That needs:
// - every set the rollout requires (REQUIRED_SUITES), each once, the audit as the pinned historical 122 reports;
// - the historical exclusion material listed, readable and each its own file with records to compare (REQUIRED_HISTORY:
//   the consumed sets and raw candidate pools of r5–r7), every sealed file with its SHA-256, the candidate as HEAD;
// - no independent sample used before: against the other sets, the listed material and the repository's funding
//   fixtures, by normalised link and headline, and a deal id (`gold.round`, `gold.pair`) in two sets. The same company
//   and round elsewhere, or an id shared with a listed catalogue, is a match the reviewer signs off with a reason;
// - each independent sample with its link and scoring layer (`published`: the Chinese title and summary production
//   reads; `original`: the source's own language), each set with its sampler, date and pool;
// - a review registered by another person than the operator and samplers, after the manifest and not in the future, of
//   exactly this digest. The tool records the review; it does not verify a signature (`humanChecks`).
// With --observations, it also checks a 7-day observation record (checkObservations). Exit code 2 is a command or
// input error; otherwise read `verdict`.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { stableJson } from "@aihot/contracts/sync";
import { addDays, beijingDate, beijingMidnight, isValidDate } from "@aihot/contracts/time";
import { FUNDING_WINDOWS, fundingKey } from "../modules/funding/windows.ts";
import { coverageOf, historicalAudit, minimum, readSamples, suiteKinds, type Suite } from "./eval-funding-engine.ts";

/** The sets the #27 acceptance is measured on (docs/funding-rollout.md, 正式切换检查). */
export const REQUIRED_SUITES: readonly Suite[] = ["dev", "audit", "holdout", "rumours", "negatives", "roundups"];
const INDEPENDENT = new Set<Suite>(["holdout", "rumours", "negatives", "roundups"]);
/** Historical material a new round is checked against beyond the repository's fixtures: each consumed set and raw pool. */
export const REQUIRED_HISTORY = ["r5", "r6", "r7"].flatMap((round) => (["consumed", "pool"] as const).map((kind) => ({ round, kind })));
const LAYERS = ["published", "original"] as const;
const OBSERVATION_DAYS = 7;
const DAILY_ROWS = 10;
const repo = path.join(import.meta.dirname, "..");
const BUILT_IN = path.join(repo, "tests", "fixtures", "funding");
const ZONED = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/;

type Json = Record<string, unknown>;
interface FileRef { path: string; sha256?: string }
interface Key { set: string; id: string | null }
type By = "url" | "title" | "deal";
interface LayerReport { coverage: ReturnType<typeof coverageOf>["coverage"]; short: Array<{ key: string; n: number; min: number }>; verdict: string }
/** One set on its own: its structure and the denominators its gold gives, apart from the acceptance as a whole. */
interface SuiteReport {
  suite: Suite; reports: number; local: "结构通过" | "样本不足" | "错误"; auditScope?: "historical-122" | "custom";
  coverage?: LayerReport["coverage"]; note?: string; layers?: Record<string, number>; published?: LayerReport; original?: LayerReport;
  provenanceMissing?: string[];
}

const digest = (raw: Buffer | string) => createHash("sha256").update(raw).digest("hex");
const isObject = (value: unknown): value is Json => !!value && typeof value === "object" && !Array.isArray(value);
const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");
/** An instant written with its zone, or null: a time without one is read differently by every machine. */
const zoned = (value: unknown) => (typeof value === "string" && ZONED.test(value) && Number.isFinite(Date.parse(value)) ? Date.parse(value) : null);
const count = (value: unknown) => (typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null);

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

/**
 * The deals a labelled report names by its company (each accepted name, `/`-separated) and labelled round: another
 * report of the same company and round is the same deal unless someone who looked says otherwise.
 */
export function dealKeys(company: unknown, label: unknown): string[] {
  const round = text(label).normalize("NFKC").replace(/\s+/g, "").toUpperCase();
  if (!round || round === "未标注") return [];
  return text(company).split("/").map((name) => name.normalize("NFKC").toLowerCase().replace(/[\s\p{P}\p{S}]/gu, ""))
    .filter((name) => name.length >= 2).map((name) => `${name}|${round}`);
}

/** Every headline, link, labelled deal and id in a catalogue of any shape: sets, pools, excerpts, history alike. */
function catalogue(data: unknown) {
  const titles = new Map<string, string | null>();
  const links = new Map<string, string | null>();
  const deals = new Map<string, string | null>();
  const ids = new Set<string>();
  /** The records with something to compare (a link, a headline, a labelled deal), by id or, without one, by object. */
  const records = new Set<unknown>();
  const walk = (value: unknown, parent: string | null) => {
    if (Array.isArray(value)) return value.forEach((entry) => walk(entry, parent));
    if (!isObject(value)) return;
    const id = typeof value.id === "string" ? value.id : parent;
    const keys: Array<[Map<string, string | null>, string]> = [];
    const title = headlineKey(value.title);
    if (title) keys.push([titles, title]);
    for (const field of ["url", "siteUrl", "link", "originalUrl", "sourceUrl"]) {
      const link = linkKey(value[field]);
      if (link) keys.push([links, link]);
    }
    for (const link of Array.isArray(value.urls) ? value.urls : []) {
      const key = linkKey(link);
      if (key) keys.push([links, key]);
    }
    for (const deal of dealKeys(value.company, value.label)) keys.push([deals, deal]);
    for (const [map, key] of keys) if (!map.has(key)) map.set(key, id);
    if (keys.length) records.add(id ?? value);
    if (typeof value.id === "string" && (value.title !== undefined || value.url !== undefined || value.gold !== undefined)) ids.add(value.id);
    Object.values(value).forEach((entry) => walk(entry, id));
  };
  walk(data, null);
  return { titles, links, deals, ids, records: records.size };
}

function fileRef(value: unknown, key: string): FileRef {
  if (!isObject(value) || typeof value.path !== "string") throw new Error(`${key} 需要 { path, sha256 }`);
  return { path: value.path, sha256: typeof value.sha256 === "string" ? value.sha256 : undefined };
}

export function freezePreflight(manifestPath: string, head: string, now = new Date()) {
  const base = path.dirname(path.resolve(manifestPath));
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as Json;
  if (manifest.version !== 1 || !Array.isArray(manifest.suites)) throw new Error("清单需要 version: 1 和 suites 数组");
  const problems: string[] = [];
  const gaps: string[] = [];
  const files: Json[] = [];
  /** A listed file as it is: one that cannot be read is refused, never assumed to be somewhere. */
  const read = (ref: FileRef, role: string): unknown => {
    const file = path.resolve(base, ref.path);
    let raw: Buffer;
    try { raw = readFileSync(file); } catch {
      files.push({ role, path: ref.path, expected: ref.sha256 ?? null, actual: null, ok: false });
      problems.push(`${role} ${ref.path} 无法读取：清单只能列出能核对的文件`);
      return undefined;
    }
    const actual = digest(raw);
    const ok = ref.sha256 === actual;
    files.push({ role, path: ref.path, expected: ref.sha256 ?? null, actual, ok });
    if (!ok) problems.push(`${role} ${ref.path} 的 SHA-256 与冻结清单不符（清单 ${ref.sha256 ?? "缺"}，实际 ${actual}）：封存后不得改动，补查用新文件`);
    try { return JSON.parse(raw.toString("utf8")) as unknown; } catch {
      problems.push(`${role} ${ref.path} 不是 JSON`);
      return undefined;
    }
  };
  const candidate = text(manifest.candidate);
  if (!/^[a-f0-9]{40}$/.test(candidate)) problems.push("清单的候选必须是完整的 40 位提交 SHA");
  else if (candidate !== head) problems.push(`清单的候选 ${candidate} 不是当前工作树的 HEAD ${head}：预检须在候选工作树运行`);
  const operator = text(manifest.operator);
  if (!operator) problems.push("清单需要 operator（样本负责人）");
  const createdAt = zoned(manifest.createdAt);
  if (createdAt === null) problems.push("清单需要带时区的 createdAt");

  // Exclusion material: what the manifest lists, then every funding fixture of the repository.
  const exclusions: Array<{ set: string; data: ReturnType<typeof catalogue>; listed: boolean }> = [];
  const listedHistory = new Set<string>();
  const material: Array<{ name: string; round: string | null; kind: string | null; path: string; records: number; links: number; titles: number; deals: number }> = [];
  const byDigest = new Map<string, string>();
  for (const [index, entry] of ((manifest.exclusions as unknown[]) ?? []).entries()) {
    if (!isObject(entry) || !text(entry.name)) throw new Error(`exclusions[${index}] 需要 name`);
    const name = text(entry.name);
    const data = read(fileRef(entry, `exclusions[${index}]`), "exclusion");
    if (data === undefined) continue;
    const listed = catalogue(data);
    material.push({ name, round: text(entry.round) || null, kind: text(entry.kind) || null, path: String(entry.path),
      records: listed.records, links: listed.links.size, titles: listed.titles.size, deals: listed.deals.size });
    exclusions.push({ set: name, data: listed, listed: true });
    // Material is what it holds to compare: a file that is empty, or of ids and notes only, excludes nothing.
    if (!listed.records) {
      problems.push(`排重材料 ${name} 没有可比记录（有效链接、8 字以上标题或已标注的公司与轮次）：空白或无意义的材料不能当作已提供`);
      continue;
    }
    // One file is one piece of material: listed twice, it stands for one round or kind only.
    const actual = files.at(-1)!.actual as string;
    const earlier = byDigest.get(actual);
    if (earlier) {
      problems.push(`排重材料 ${earlier} 和 ${name} 是同一份文件：每份必需材料各自提供`);
      continue;
    }
    byDigest.set(actual, name);
    listedHistory.add(`${text(entry.round)}:${text(entry.kind)}`);
  }
  for (const { round, kind } of REQUIRED_HISTORY) {
    if (!listedHistory.has(`${round}:${kind}`)) gaps.push(`缺排重材料 ${round} ${kind}（${kind === "pool" ? "原始候选池，含未入选候选、摘录和转载" : "已消耗集合"}）`);
  }
  const builtInExclusions = readdirSync(BUILT_IN).filter((name) => name.endsWith(".json")).sort().map((name) => {
    const raw = readFileSync(path.join(BUILT_IN, name));
    const set = path.relative(repo, path.join(BUILT_IN, name));
    exclusions.push({ set, data: catalogue(JSON.parse(raw.toString("utf8"))), listed: false });
    return { path: set, sha256: digest(raw) };
  });

  const overlaps: Array<{ by: By; suite: string; id: string; with: Key }> = [];
  const matches: Array<{ by: "deal" | "id"; suite: string; id: string; with: Key }> = [];
  const owners = { url: new Map<string, Key>(), title: new Map<string, Key>(), deal: new Map<string, Key>(), company: new Map<string, Key>() };
  const samplers = new Set<string>();
  const given = new Set<string>();
  const suites = (manifest.suites as unknown[]).map((entry, index): SuiteReport => {
    if (!isObject(entry)) throw new Error(`suites[${index}] 必须为对象`);
    const suite = entry.suite as Suite;
    if (!Object.hasOwn(suiteKinds, suite)) throw new Error(`suites[${index}].suite 必须为 ${Object.keys(suiteKinds).join("|")}`);
    if (given.has(suite)) problems.push(`${suite} 重复列出：每套只列一次，否则重复的套之间不比对排重`);
    given.add(suite);
    const input = read(fileRef(entry.input, `suites[${index}].input`), "input");
    const inputSha = files.at(-1)!.actual;
    const labels = entry.labels === undefined ? undefined : read(fileRef(entry.labels, `suites[${index}].labels`), "labels");
    const labelSha = entry.labels === undefined ? null : files.at(-1)!.actual;
    if (input === undefined || (entry.labels !== undefined && labels === undefined)) return { suite, reports: 0, local: "错误" };
    const raw = (isObject(input) && Array.isArray(input.items) ? input.items : []) as Json[];
    let samples: ReturnType<typeof readSamples>;
    try { samples = readSamples(input, labels, suite); } catch (error) {
      problems.push(`${suite} 结构错误：${error instanceof Error ? error.message : String(error)}`);
      return { suite, reports: raw.length, local: "错误" };
    }
    if (!INDEPENDENT.has(suite)) {
      const historical = suite === "audit" && samples.length === historicalAudit.reports && inputSha === historicalAudit.input
        && labelSha === historicalAudit.labels;
      if (suite === "audit" && !historical) gaps.push("audit 须为固定的原 122 篇快照和历史标注（historical-122）；自定义审计不能代替");
      const { coverage, verdict } = coverageOf(samples, suite);
      return { suite, reports: samples.length, local: verdict === "样本不足" ? "样本不足" : "结构通过",
        auditScope: suite === "audit" ? (historical ? "historical-122" : "custom") : undefined, coverage, note: "开放回归：不查排重，不作独立证据" };
    }
    const prov = entry.provenance;
    if (!isObject(prov) || !["sampler", "collectedAt", "pool"].every((key) => text(prov[key]))) {
      problems.push(`${suite} 需要 provenance：sampler、collectedAt、pool`);
    } else samplers.add(text(prov.sampler));
    const provenanceMissing = raw.filter((item) => !linkKey(item.url) || !(LAYERS as readonly unknown[]).includes(item.layer)).map((item) => String(item.id));
    if (provenanceMissing.length) problems.push(`${suite} 有 ${provenanceMissing.length} 篇缺原文链接或计分层（published|original）：${provenanceMissing.join("、")}`);

    // Overlaps with the other sets (named by the set that sampled it first) and with every catalogue.
    const local = { url: new Map<string, Key>(), title: new Map<string, Key>(), deal: new Map<string, Key>(), company: new Map<string, Key>() };
    for (const item of raw) {
      const id = String(item.id);
      const gold = isObject(item.gold) ? item.gold : {};
      const keys: Record<By | "company", string[]> = {
        url: [linkKey(item.url)].filter((k) => k !== null), title: [headlineKey(item.title)].filter((k) => k !== null),
        deal: [gold.round, gold.pair].filter((value): value is string => typeof value === "string"),
        company: dealKeys(gold.company, gold.label),
      };
      for (const by of ["url", "title", "deal", "company"] as const) {
        for (const key of new Set(keys[by])) {
          const owner = owners[by].get(key);
          if (owner && owner.set !== suite) {
            if (by === "company") matches.push({ by: "deal", suite, id, with: owner });
            else overlaps.push({ by, suite, id, with: owner });
          } else if (!local[by].has(key)) local[by].set(key, { set: suite, id });
          if (by === "deal") continue;
          for (const { set, data } of exclusions) {
            const map = by === "url" ? data.links : by === "title" ? data.titles : data.deals;
            if (!map.has(key)) continue;
            if (by === "company") matches.push({ by: "deal", suite, id, with: { set, id: map.get(key) ?? null } });
            else overlaps.push({ by, suite, id, with: { set, id: map.get(key) ?? null } });
          }
        }
      }
      // A bare id means something only in a sampler's own catalogue: fixture ids (h1, case names) are not compared.
      for (const { set, data, listed } of exclusions) if (listed && data.ids.has(id)) matches.push({ by: "id", suite, id, with: { set, id } });
    }
    for (const by of ["url", "title", "deal", "company"] as const) for (const [key, owner] of local[by]) if (!owners[by].has(key)) owners[by].set(key, owner);

    // Coverage per scoring layer: the hard gates are read on what production reads, the original layer apart.
    const layers: Record<string, number> = {};
    const perLayer: Partial<Record<(typeof LAYERS)[number], LayerReport>> = {};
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
    const local_ = perLayer.published?.verdict === "结构验证通过" ? "结构通过" : "样本不足";
    return { suite, reports: samples.length, local: local_, layers, ...perLayer, provenanceMissing };
  });
  for (const suite of REQUIRED_SUITES) if (!given.has(suite)) gaps.push(`缺 ${suite} 套`);
  if (overlaps.length) problems.push(`${overlaps.length} 篇与已用材料或本轮其他套重复：交给样本负责人在冻结前换样，不在评估后删样改分`);

  // The digest a reviewer registers: the manifest without its review, and every file as read.
  const { review, ...sealed } = manifest;
  const manifestDigest = digest(stableJson({ manifest: sealed, files: files.map((f) => [f.role, f.path, f.actual]), builtInExclusions }));
  const r = isObject(review) ? review : null;
  const reviewer = text(r?.reviewer);
  const reviewedAt = zoned(r?.reviewedAt);
  const reviewStatus = !r ? "未复核"
    : r.manifestDigest !== manifestDigest ? "摘要不符"
    : !reviewer || reviewer === operator || samplers.has(reviewer) || reviewedAt === null || createdAt === null
      || reviewedAt < createdAt || reviewedAt > now.getTime() ? "复核无效"
    : "已登记复核";
  const reviewNotes = !r || reviewStatus !== "复核无效" ? [] : [
    ...(!reviewer ? ["缺复核人"] : reviewer === operator || samplers.has(reviewer) ? ["复核人须不同于操作人和采样人"] : []),
    ...(reviewedAt === null ? ["复核时间须带时区"] : createdAt !== null && reviewedAt < createdAt ? ["复核时间早于清单"] : reviewedAt > now.getTime() ? ["复核时间在未来"] : []),
  ];

  // Matches a person looks at: signed off by the registered reviewer, each with a reason.
  const signed = reviewStatus === "已登记复核" && Array.isArray(r?.acknowledgements) ? r.acknowledgements as unknown[] : [];
  const isSigned = (m: typeof matches[number]) => signed.some((a) => isObject(a) && a.by === m.by && a.suite === m.suite && a.id === m.id
    && a.with === m.with.set && text(a.reason));
  const pendingMatches = matches.filter((m) => !isSigned(m));
  const acknowledged = matches.filter(isSigned);
  if (pendingMatches.length) gaps.push(`${pendingMatches.length} 处同公司同轮次或同 ID 与已用材料相符，待复核人逐条签核理由`);

  const insufficient = suites.some((s) => s.local === "样本不足");
  const verdict = problems.length ? "拒绝" : gaps.length ? "不完整" : insufficient ? "样本不足"
    : reviewStatus === "已登记复核" ? "机器预检通过" : "未复核";
  return {
    version: 2, mode: "freeze-preflight", round: manifest.round ?? null, candidate, head, operator,
    manifestDigest,
    review: { status: reviewStatus, reviewer: reviewer || null, reviewedAt: r?.reviewedAt ?? null, notes: reviewNotes, signatureVerified: false },
    files, exclusions: material, builtInExclusions, suites, overlaps, pendingMatches, acknowledged, problems, gaps, verdict,
    humanChecks: [
      "复核人的身份和签名由人核对，工具只登记复核记录",
      "排重目录是否列全（每轮全部已用样本、未入选候选、摘录、原始 URL、转载和同轮关系）由复核人核对",
      "金标、计分层和来源是否如实由复核人抽查",
      "已签核的同公司同轮次相符，理由是否成立由复核人负责",
    ],
  };
}

/**
 * Whether a row's window (`daily:<day>`, `weekly:<ISO week>`, `monthly:<month>`, as the funding pages key them) is the
 * day's own: a row read in another window was not checked on that day.
 */
function holdsDay(window: unknown, day: string) {
  const [kind, key, ...rest] = text(window).split(":");
  return rest.length === 0 && (FUNDING_WINDOWS as readonly string[]).includes(kind!)
    && fundingKey(kind as (typeof FUNDING_WINDOWS)[number], day) === key;
}

/**
 * A 7-day observation record. Counted days are full Beijing days after the candidate's deployment, consecutive, over
 * and checked on the day or the next, none in the future; each on the candidate's commit and image, with that day's own
 * successful rebuild, applied caught up with requested and higher than the day before, and ten checked rows (or every
 * visible row, with the count and reason, never more than it), each row in the day's own daily, ISO-week or month
 * window, with its evidence and explicit verdicts. A day that cannot belong to the candidate is refused; a day short of
 * evidence does not count.
 */
export function checkObservations(record: unknown, candidate: string, now = new Date()) {
  if (!isObject(record) || !Array.isArray(record.days) || !isObject(record.deployment)) throw new Error("观察记录需要 deployment 和 days");
  const problems: string[] = [];
  const insufficient: string[] = [];
  const deployedAt = zoned(record.deployment.deployedAt);
  const image = text(record.deployment.image);
  if (record.candidate !== candidate) problems.push(`观察记录的候选 ${String(record.candidate)} 不是冻结清单的候选 ${candidate}`);
  if (deployedAt === null) problems.push("deployment.deployedAt 须为带时区的时间");
  else if (deployedAt > now.getTime()) problems.push("部署时间在未来");
  const days = (record.days as Json[]).slice().sort((a, b) => String(a.day).localeCompare(String(b.day)));
  const seen = new Map<string, string>();
  const gaps: Json[] = [];
  const wrongMerges: Json[] = [];
  const wrongAmounts: Json[] = [];
  let rows = 0;
  let previous: { day: string; applied: number } | null = null;
  const counted: string[] = [];
  for (const d of days) {
    const day = String(d.day);
    if (!isValidDate(day)) { problems.push(`日期无效：${day}`); continue; }
    const start = beijingMidnight(day).getTime();
    const end = beijingMidnight(addDays(day, 1)).getTime();
    let ok = true;
    const refuse = (why: string) => { problems.push(`${day}：${why}`); ok = false; };
    const short = (why: string) => { insufficient.push(`${day}：${why}`); ok = false; };
    if (deployedAt !== null && start < deployedAt) refuse("不是部署之后的完整北京日（部署当天及之前的记录不算候选版观察）");
    if (end > now.getTime()) refuse("这一天还没结束，不能记录观察");
    if (d.deploySha !== candidate) refuse(`记录在 ${String(d.deploySha)} 上：旧版或其他版本的观察不能代替候选版`);
    if (!image || text(d.image) !== image) refuse(`镜像 ${String(d.image)} 为空或与部署记录不同`);
    const lastSuccess = zoned(d.lastSuccessAt);
    const checked = zoned(d.checkedAt);
    if (lastSuccess === null || checked === null) refuse("lastSuccessAt 和 checkedAt 须为带时区的时间");
    else {
      if (lastSuccess < start || lastSuccess >= end) refuse("最近成功重建须在当天：每天的记录要有当天自己的重建");
      if (checked < start || checked >= beijingMidnight(addDays(day, 2)).getTime()) refuse("核对时间须在当天或次日");
      if (checked > now.getTime()) refuse("核对时间在未来");
      if (lastSuccess > checked) refuse("核对时间早于最近成功重建");
    }
    const requested = count(d.requested);
    const applied = count(d.applied);
    if (requested === null || applied === null) refuse("requested 和 applied 须为非负整数");
    else if (applied > requested) refuse("applied 超过 requested");
    else {
      if (previous && applied <= previous.applied) refuse(`applied ${applied} 不高于前一天 ${previous.day} 的 ${previous.applied}：每天须有自己的已应用代次，不能复制状态`);
      if (applied < requested) short(`未追平（applied ${applied} < requested ${requested}），当天不能证明候选版已应用全部变更`);
    }
    if (previous && day !== addDays(previous.day, 1)) short(`与前一个记录日 ${previous.day} 不连续`);
    if (!text(d.reviewer)) short("缺复核人");
    const list = (Array.isArray(d.rows) ? d.rows : []) as Json[];
    const checkedRows = list.filter((row) => text(row.roundKey) && holdsDay(row.window, day) && text(row.evidence)
      && typeof row.wrongMerge === "boolean" && typeof row.wrongAmount === "boolean");
    if (checkedRows.length < list.length) {
      short(`${list.length - checkedRows.length} 行缺轮次键、证据或布尔核查结论，或窗口不是当天所在的日／周／月窗口，不算已检查`);
    }
    const gap = isObject(d.gap) ? d.gap : null;
    const visible = gap ? count(gap.visibleRows) : null;
    const stated = gap !== null && visible !== null && !!text(gap.reason);
    if (d.gap !== undefined && !stated) short("缺口须写明当日可见行数（visibleRows）和原因");
    if (stated && list.length > visible!) refuse(`写明当天可见 ${visible} 行，却列了 ${list.length} 行抽查：可见行数与检查行数矛盾`);
    const required = stated ? Math.min(DAILY_ROWS, visible!) : DAILY_ROWS;
    if (checkedRows.length === 0) short("当天没有已检查的行，不计入七天");
    else if (checkedRows.length < required) short(`只检查了 ${checkedRows.length} 行，需要 ${required} 行`);
    else if (required < DAILY_ROWS) gaps.push({ day, visibleRows: visible, reason: text(gap!.reason) });
    rows += checkedRows.length;
    for (const row of list) {
      const key = text(row.roundKey);
      if (!key) continue;
      if (seen.has(key)) refuse(`轮次 ${key} 已在 ${seen.get(key)} 抽查：同一轮只算一行`);
      else seen.set(key, day);
      if (row.wrongMerge === true) wrongMerges.push({ day, roundKey: key });
      if (row.wrongAmount === true) wrongAmounts.push({ day, roundKey: key });
    }
    if (ok) counted.push(day);
    if (applied !== null) previous = { day, applied };
    else if (previous) previous = { day, applied: previous.applied };
  }
  if (counted.length < OBSERVATION_DAYS) insufficient.push(`可计入的北京日 ${counted.length} 天，需要部署后连续 ${OBSERVATION_DAYS} 天`);
  const verdict = problems.length ? "拒绝" : insufficient.length ? "证据不足" : wrongMerges.length || wrongAmounts.length ? "有错误" : "通过";
  return {
    verdict, days: days.length, counted: counted.length, from: counted[0] ?? null, to: counted.at(-1) ?? null, rows, gaps,
    wrongMerges, wrongAmounts, problems, insufficient,
    firstFullDay: deployedAt === null ? null : addDays(beijingDate(deployedAt), 1),
    humanChecks: [
      "每行的核对内容（原报道、公司、轮次、金额、投资方、来源）是否如实，由复核人抽查证据",
      "部署提交、镜像、代次和重建时间须附只读查询或后台截图，工具只核对它们彼此一致",
      "“通过”只说明记录完整且未见错误；是否切换由切换责任人结合冻结报告和回填证据决定",
    ],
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
