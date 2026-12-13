// The funding freeze preflight (issue #27, scripts/funding-freeze-preflight.ts). It separates what one set shows (its
// structure and denominators) from whether the #27 acceptance can be frozen: every set the rollout requires is there
// once, the historical exclusion material (r5–r7 consumed sets and raw candidate pools) is listed, readable and holds
// records to compare, every sealed file has its digest, no sample was used before by link, headline or deal, deal-level
// matches a sampler must look at are signed off, and a second person registered a review of the digest in time. It
// never claims to verify a signature. It also checks that a 7-day observation record is of full Beijing days after the
// candidate's own deployment, each with its own caught-up rebuild and rows checked in the day's own windows, never more
// than were visible. Samples are fictional, except the public 122-report snapshot and its labels, which are the open
// regression.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { isoWeekLabel } from "@aihot/contracts/time";
import { checkObservations, freezePreflight } from "../scripts/funding-freeze-preflight.ts";

const root = path.join(import.meta.dirname, "..");
const HEAD = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
const NOW = new Date("2026-12-13T12:00:00+08:00");
const sha = (text: string | Buffer) => createHash("sha256").update(text).digest("hex");
const fixture = (name: string) => {
  const file = path.join(root, "tests/fixtures/funding", name);
  return { path: file, sha256: sha(readFileSync(file)) };
};

// ---------------------------------------------------------------- freeze manifests

/** A fictional confirmed report of deal `deal` of company `prefix`+deal, as a sampler records it. */
const confirmed = (id: string, prefix: string, deal: number, extra: Record<string, unknown> = {}) => ({
  id, title: `${prefix}${deal}号科技完成${deal}亿元A轮融资`, summary: null, source: { id: `s-${id}`, name: `合成来源${id}` },
  url: `https://example.com/synthetic/${id}`, layer: "published", publishedAt: "2026-12-11T09:00:00+08:00",
  gold: { kind: "confirmed", round: `${prefix}-${deal}`, company: `${prefix}${deal}号科技`, label: "A", amount: `${deal}亿元`, investors: [`合成资本${deal}`] },
  ...extra,
});
const kinded = (id: string, kind: string, title: string) => ({
  id, title, summary: null, source: { id: `s-${id}`, name: `合成来源${id}` }, url: `https://example.com/synthetic/${id}`,
  layer: "published", publishedAt: "2026-12-11T09:00:00+08:00", gold: { kind } as Record<string, unknown>,
});
const range = (n: number) => Array.from({ length: n }, (_, i) => i);
/** Every independent set with the minimums of docs/funding-rollout.md, none sharing a report or a deal. */
const sets = () => ({
  holdout: range(24).map((i): Record<string, unknown> => confirmed(`h${i}`, "合成甲", 100 + Math.floor(i / 2))),
  rumours: [...range(20).map((i) => kinded(`r${i}`, "rumour", `据悉合成乙${i}号科技洽谈B轮融资`)), ...range(20).map((i) => confirmed(`rc${i}`, "合成乙", 200 + i))] as Array<Record<string, unknown>>,
  negatives: [...range(20).map((i) => kinded(`n${i}`, "negative", `合成丙${i}号科技终止C轮融资`)), ...range(20).map((i) => confirmed(`nc${i}`, "合成丙", 300 + i))] as Array<Record<string, unknown>>,
  roundups: [...range(20).map((i) => kinded(`u${i}`, "roundup", `本周合成融资汇总第${i}期共十笔`)), ...range(20).map((i) => confirmed(`uc${i}`, "合成丁", 400 + i))] as Array<Record<string, unknown>>,
});
const HISTORY = ["r5", "r6", "r7"].flatMap((round) => (["consumed", "pool"] as const).map((kind) => ({ round, kind })));
const provenance = { sampler: "采样人甲", collectedAt: "2026-12-12", pool: "合成" };

function workspace(t: TestContext) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "funding-freeze-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const write = (name: string, data: unknown) => {
    const text = JSON.stringify(data);
    writeFileSync(path.join(dir, name), text);
    return { path: name, sha256: sha(text) };
  };
  /** The complete manifest: the open regression, every independent set and the historical exclusion material. */
  const complete = (data = sets(), history: Record<string, unknown[]> = {}) => ({
    version: 1, round: "synthetic", candidate: HEAD, operator: "采样人甲", createdAt: "2026-12-12T20:00:00+08:00",
    suites: [
      { suite: "dev", input: fixture("snapshot-2026-12-06.json"), labels: fixture("labels.json") } as Record<string, unknown>,
      { suite: "audit", input: fixture("snapshot-2026-12-06.json"), labels: fixture("labels.json") },
      ...Object.entries(data).map(([suite, items]) => ({ suite, input: write(`${suite}.json`, { items }), provenance })),
    ],
    exclusions: HISTORY.map(({ round, kind }) => ({
      name: `${round}-${kind}`, round, kind,
      ...write(`${round}-${kind}.json`, { items: history[`${round}-${kind}`] ?? [{ id: `${round}${kind}0`, title: `历史${round}${kind}样本完成融资一例`, url: `https://example.com/${round}/${kind}/0` }] }),
    })),
  });
  const run = (manifest: unknown) => {
    writeFileSync(path.join(dir, "manifest.json"), JSON.stringify(manifest));
    return freezePreflight(path.join(dir, "manifest.json"), HEAD, NOW);
  };
  /** The manifest with a second person's review of its digest, registered after it was sealed. */
  const reviewed = (manifest: Record<string, unknown>, review: Record<string, unknown> = {}) => {
    const { manifestDigest } = run(manifest);
    return { ...manifest, review: { reviewer: "复核人乙", manifestDigest, reviewedAt: "2026-12-13T09:00:00+08:00", ...review } };
  };
  return { dir, write, complete, run, reviewed };
}

test("a complete, distinct, reviewed manifest passes the machine checks and says what a person still has to confirm", (t) => {
  const w = workspace(t);
  const result = w.run(w.reviewed(w.complete()));
  assert.deepEqual([result.verdict, result.problems, result.gaps, result.pendingMatches], ["机器预检通过", [], [], []]);
  assert.deepEqual([result.review.status, result.review.signatureVerified], ["已登记复核", false]);
  assert.ok(result.humanChecks.length >= 3);
  assert.deepEqual(result.suites.map((s) => [s.suite, s.local]), [
    ["dev", "结构通过"], ["audit", "结构通过"], ["holdout", "结构通过"], ["rumours", "结构通过"], ["negatives", "结构通过"], ["roundups", "结构通过"],
  ]);
  assert.equal(result.suites.find((s) => s.suite === "audit")!.auditScope, "historical-122");
});

test("one set alone is a local check: its structure is reported, the acceptance lists every missing set and material", (t) => {
  const w = workspace(t);
  // The reviewer's reproduction: the open audit alone, with a review.
  const full = w.complete();
  const alone = w.run(w.reviewed({ ...full, suites: [full.suites[1]!], exclusions: [] }));
  assert.equal(alone.verdict, "不完整");
  assert.deepEqual(alone.suites.map((s) => [s.suite, s.local, s.auditScope]), [["audit", "结构通过", "historical-122"]]);
  for (const suite of ["dev", "holdout", "rumours", "negatives", "roundups"]) assert.ok(alone.gaps.some((g) => g.includes(suite)), suite);
  for (const { round, kind } of HISTORY) assert.ok(alone.gaps.some((g) => g.includes(round) && g.includes(kind)), `${round} ${kind}`);
  // Each required set, and each piece of historical material, is required on its own.
  for (const index of range(full.suites.length)) {
    const result = w.run(w.reviewed({ ...full, suites: full.suites.filter((_, i) => i !== index) }));
    assert.equal(result.verdict, "不完整", String(full.suites[index]!.suite));
  }
  for (const index of range(full.exclusions.length)) {
    const result = w.run(w.reviewed({ ...full, exclusions: full.exclusions.filter((_, i) => i !== index) }));
    assert.equal(result.verdict, "不完整", full.exclusions[index]!.name);
  }
  // The audit counts only as the pinned historical 122 reports.
  const custom = w.run(w.reviewed({ ...full, suites: full.suites.map((s) => (s.suite === "audit" ? { ...s, labels: undefined } : s)) }));
  assert.ok(custom.gaps.some((g) => g.includes("historical-122")));
});

test("listed material must be there: an unreadable catalogue, a changed file or a set given twice is refused, never assumed", (t) => {
  const w = workspace(t);
  const full = w.complete();
  const missing = w.run(w.reviewed({ ...full, exclusions: full.exclusions.map((e, i) => (i === 0 ? { ...e, path: "r5-archive-not-here.json" } : e)) }));
  assert.equal(missing.verdict, "拒绝");
  assert.ok(missing.problems.some((p) => p.includes("r5-archive-not-here.json") && p.includes("无法读取")));
  // r7: the exclusion catalogue changed after it was sealed.
  const sealed = w.reviewed(full);
  w.write("r7-pool.json", { items: [{ id: "x", title: "交接后追加的一条历史样本" }] });
  const changed = w.run(sealed);
  assert.equal(changed.verdict, "拒绝");
  assert.deepEqual(changed.files.filter((f) => !f.ok).map((f) => f.path), ["r7-pool.json"]);
  // A second holdout would compare only with itself: a set is given once.
  const again = w.complete();
  const twice = w.run(w.reviewed({ ...again, suites: [...again.suites, again.suites[2]!] }));
  assert.equal(twice.verdict, "拒绝");
  assert.ok(twice.problems.some((p) => p.includes("holdout") && p.includes("重复")));
  assert.ok(w.run(w.reviewed({ ...again, candidate: "0".repeat(40) })).problems.some((p) => p.includes("候选")));
});

test("listed material has to hold records to compare: each piece reports its count, and blank or repeated material is refused", (t) => {
  const w = workspace(t);
  const counted = w.run(w.reviewed(w.complete()));
  assert.equal(counted.verdict, "机器预检通过");
  assert.deepEqual(counted.exclusions.map((e) => [e.name, e.records, e.links, e.titles]),
    HISTORY.map(({ round, kind }) => [`${round}-${kind}`, 1, 1, 1]));
  // The reviewer's reproduction: every piece of history listed, sealed and empty.
  const empty = w.run(w.reviewed(w.complete(sets(), Object.fromEntries(HISTORY.map(({ round, kind }) => [`${round}-${kind}`, []])))));
  assert.equal(empty.verdict, "拒绝");
  for (const { round, kind } of HISTORY) assert.ok(empty.problems.some((p) => p.includes(`${round}-${kind}`) && p.includes("可比")), `${round} ${kind}`);
  // Records without a valid link, a headline long enough or a labelled deal give nothing to compare.
  for (const items of [[], [{ id: "only-an-id" }], [{ id: "x1", title: "短标题", url: "见归档" }], [{ note: "见内部归档" }]]) {
    const result = w.run(w.reviewed(w.complete(sets(), { "r6-pool": items })));
    assert.equal(result.verdict, "拒绝", JSON.stringify(items));
    assert.equal(result.exclusions.find((e) => e.name === "r6-pool")!.records, 0, JSON.stringify(items));
  }
  // A labelled deal alone is something to compare.
  const deals = w.run(w.reviewed(w.complete(sets(), { "r6-pool": [{ id: "p1", company: "历史某某科技", label: "B" }] })));
  assert.deepEqual([deals.verdict, deals.exclusions.find((e) => e.name === "r6-pool")!.records], ["机器预检通过", 1]);
  // One file listed as two pieces of material stands for only one of them.
  const one = w.complete();
  const first = one.exclusions[0]!;
  const shared = w.run(w.reviewed({ ...one, exclusions: one.exclusions.map((e) => (e.name === "r6-consumed" ? { ...e, path: first.path, sha256: first.sha256 } : e)) }));
  assert.equal(shared.verdict, "拒绝");
  assert.ok(shared.problems.some((p) => p.includes("r5-consumed") && p.includes("r6-consumed")));
});

test("a sample already used is refused by link, title or deal id; the same company and round elsewhere waits for a signed check", (t) => {
  const w = workspace(t);
  const snapshot = JSON.parse(readFileSync(path.join(root, "tests/fixtures/funding/snapshot-2026-12-06.json"), "utf8"));
  const data = sets();
  data.holdout[0] = { ...data.holdout[0]!, url: "https://WWW.example.com/r7/pool/0/?utm_source=x#top" };
  data.holdout[2] = { ...data.holdout[2]!, title: "历史 r5，consumed 样本完成融资一例！" };
  data.holdout[4] = { ...data.holdout[4]!, title: snapshot.items[0].title };
  data.rumours[25] = { ...data.rumours[25]!, gold: { ...(data.rumours[25]!.gold as object), round: "合成甲-104" } };
  const refused = w.run(w.reviewed(w.complete(data, { "r7-pool": [{ id: "p0", title: "历史r7pool样本完成融资一例", url: "https://example.com/r7/pool/0" }] })));
  assert.equal(refused.verdict, "拒绝");
  assert.deepEqual(refused.overlaps.map((o) => [o.by, o.id]).sort(), [["deal", "rc5"], ["title", "h2"], ["title", "h4"], ["url", "h0"]]);

  // Another report of the same company and round in the history: no shared link or headline, still the same deal.
  const sameDeal = sets();
  const history = { "r6-consumed": [{ id: "c1", title: "早先另一篇报道", url: "https://example.com/r6/c1", gold: { kind: "confirmed", company: "合成甲100号科技", label: "A" } }] };
  const pending = w.run(w.reviewed(w.complete(sameDeal, history)));
  assert.equal(pending.verdict, "不完整");
  assert.deepEqual(pending.pendingMatches.map((m) => [m.by, m.suite, m.id, m.with.set]), [["deal", "holdout", "h0", "r6-consumed"], ["deal", "holdout", "h1", "r6-consumed"]]);
  // The reviewer's sign-off needs its reason; with it, the match is recorded as checked.
  const ack = (reason: string) => pending.pendingMatches.map((m) => ({ by: m.by, suite: m.suite, id: m.id, with: m.with.set, reason }));
  assert.equal(w.run(w.reviewed(w.complete(sameDeal, history), { acknowledgements: ack("") })).verdict, "不完整");
  const signed = w.run(w.reviewed(w.complete(sameDeal, history), { acknowledgements: ack("r6 的是 2025 年的 A 轮，与本次不是同一笔") }));
  assert.deepEqual([signed.verdict, signed.acknowledged.length], ["机器预检通过", 2]);
  // An id shared with a listed catalogue is a match to look at too.
  const id = sets();
  id.holdout[6] = { ...id.holdout[6]!, id: "r5consumed0" };
  assert.deepEqual(w.run(w.reviewed(w.complete(id))).pendingMatches.map((m) => [m.by, m.id]), [["id", "r5consumed0"]]);
});

test("a review is a different person's, after the manifest and not in the future, of this digest; it is registered, not a verified signature", (t) => {
  const w = workspace(t);
  const full = w.complete();
  assert.equal(w.run(full).review.status, "未复核");
  const cases: Array<[Record<string, unknown>, string]> = [
    [{ reviewer: "采样人甲" }, "复核无效"],
    [{ reviewer: " " }, "复核无效"],
    [{ reviewedAt: "2026-12-13 09:00" }, "复核无效"],
    [{ reviewedAt: "2026-12-12T19:00:00+08:00" }, "复核无效"],
    [{ reviewedAt: "2026-12-14T09:00:00+08:00" }, "复核无效"],
    [{ manifestDigest: "0".repeat(64) }, "摘要不符"],
  ];
  for (const [review, status] of cases) {
    const result = w.run(w.reviewed(full, review));
    assert.deepEqual([result.review.status, result.verdict], [status, "未复核"], JSON.stringify(review));
  }
  // The operator and each sampler are checked apart: here the operator is not the sets' sampler.
  const led = { ...full, operator: "负责人丁" };
  for (const reviewer of ["负责人丁", "采样人甲"]) assert.equal(w.run(w.reviewed(led, { reviewer })).review.status, "复核无效", reviewer);
  assert.equal(w.run(w.reviewed(led)).verdict, "机器预检通过");
});

test("each independent sample names its link and scoring layer; the original-language layer is counted apart from what production reads", (t) => {
  const w = workspace(t);
  const missing = sets();
  delete missing.holdout[0]!.url;
  missing.holdout[1] = { ...missing.holdout[1]!, layer: "machine" };
  const refused = w.run(w.reviewed(w.complete(missing)));
  assert.equal(refused.verdict, "拒绝");
  assert.deepEqual(refused.suites.find((s) => s.suite === "holdout")!.provenanceMissing, ["h0", "h1"]);
  const mixed = sets();
  mixed.holdout = mixed.holdout.map((x, i) => (i >= 12 ? { ...x, layer: "original", title: `Synthetic ${String(x.id)} raises Series A` } : x));
  const split = w.run(w.reviewed(w.complete(mixed)));
  const holdout = split.suites.find((s) => s.suite === "holdout")!;
  assert.deepEqual([holdout.layers, holdout.local, split.verdict], [{ published: 12, original: 12 }, "样本不足", "样本不足"]);
  assert.deepEqual(holdout.published!.short.map((s) => s.key), ["company", "label", "amount", "investors", "merges"]);
});

// ---------------------------------------------------------------- observation records

const DEPLOYED = "2026-12-05T20:00:00+08:00";
const dayOf = (n: number) => `2026-12-${String(6 + n).padStart(2, "0")}`;
const next = (day: string) => `2026-12-${String(Number(day.slice(8)) + 1).padStart(2, "0")}`;
const row = (n: number, i: number, extra: Record<string, unknown> = {}) => ({
  roundKey: `k-${n}-${i}`, window: `daily:${dayOf(n)}`, evidence: `原报道与表中第 ${i} 行一致`, wrongMerge: false, wrongAmount: false, ...extra,
});
const observedDay = (n: number, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  day: dayOf(n), deploySha: HEAD, image: "app:candidate", requested: 40 + n, applied: 40 + n,
  lastSuccessAt: `${dayOf(n)}T00:05:00+08:00`, checkedAt: `${next(dayOf(n))}T08:10:00+08:00`, reviewer: "值班丙",
  rows: range(10).map((i) => row(n, i)), ...extra,
});
type Days = Array<Record<string, unknown>>;
const record = (change: (days: Days) => Days = (d) => d, deployment: Record<string, unknown> = {}) =>
  ({ candidate: HEAD, deployment: { image: "app:candidate", deployedAt: DEPLOYED, ...deployment }, days: change(range(7).map((n) => observedDay(n))) });
const at = (n: number, extra: Record<string, unknown>) => (days: Days) => days.map((d, i) => (i === n ? { ...d, ...extra } : d));
const observe = (r: unknown, now = NOW) => checkObservations(r, HEAD, now);

test("seven full Beijing days after the candidate's deployment, each with its own caught-up rebuild and ten checked rows, pass", () => {
  const passed = observe(record());
  assert.deepEqual([passed.verdict, passed.counted, passed.rows, passed.problems, passed.insufficient], ["通过", 7, 70, [], []]);
  assert.ok(passed.humanChecks.length >= 2);
  // A check on the evening of the day itself is as good as the next morning's.
  assert.equal(observe(record(at(6, { checkedAt: `${dayOf(6)}T22:00:00+08:00` }))).verdict, "通过");
  // A short day with its visible-row count and reason, every visible row checked.
  const short = observe(record(at(2, { rows: range(6).map((i) => row(2, i)), gap: { visibleRows: 6, reason: "当日只有 6 个确认行" } })));
  assert.deepEqual([short.verdict, short.rows, short.gaps], ["通过", 66, [{ day: dayOf(2), visibleRows: 6, reason: "当日只有 6 个确认行" }]]);
  // Rows may be read on the day's own daily, ISO-week or month window.
  const windows = record((days) => days.map((d, n) => ({ ...d, rows: range(10).map((i) => row(n, i, {
    window: i % 3 === 0 ? `weekly:${isoWeekLabel(dayOf(n))}` : i % 3 === 1 ? `monthly:${dayOf(n).slice(0, 7)}` : `daily:${dayOf(n)}`,
  })) })));
  assert.equal(observe(windows).verdict, "通过");
});

test("the reviewer's reproduction: days before the deployment, or days without rows, are never a complete record", () => {
  const before = record((days) => days.map((d, i) => ({ ...d, day: `2026-12-0${i + 1}`, checkedAt: "2026-12-10T02:00:00+08:00", lastSuccessAt: "2026-12-10T01:00:00+08:00" })),
    { deployedAt: "2026-12-10T00:00:00+08:00" });
  assert.equal(observe(before).verdict, "拒绝");
  const empty = record((days) => days.map((d) => ({ ...d, rows: [], gap: "none" })));
  assert.equal(observe(empty).verdict, "证据不足");
  const zero = observe(record((days) => days.map((d) => ({ ...d, rows: [], gap: { visibleRows: 0, reason: "无确认行" } }))));
  assert.deepEqual([zero.verdict, zero.counted], ["证据不足", 0]);
});

test("each rule on its own: what is refused, what is only short of evidence, and observed errors", () => {
  const cases: Array<[string, unknown, string, Date?]> = [
    ["the deployment day itself is partial", record(undefined, { deployedAt: `${dayOf(0)}T10:00:00+08:00` }), "拒绝"],
    ["a day not yet over", record(at(6, { checkedAt: `${dayOf(6)}T19:00:00+08:00` })), "拒绝", new Date(`${dayOf(6)}T20:00:00+08:00`)],
    ["a check in the future", record(at(6, { checkedAt: "2026-12-13T20:00:00+08:00" })), "拒绝"],
    ["a check two days later", record(at(3, { checkedAt: `${dayOf(5)}T09:00:00+08:00` })), "拒绝"],
    ["a check before the day", record(at(3, { checkedAt: `${dayOf(2)}T23:00:00+08:00` })), "拒绝"],
    ["a time without its zone", record(at(1, { lastSuccessAt: `${dayOf(1)}T00:05:00` })), "拒绝"],
    ["a deployment time without its zone", record(undefined, { deployedAt: "2026-12-05 20:00" }), "拒绝"],
    ["an empty image", record((d) => d.map((x) => ({ ...x, image: "" })), { image: "" }), "拒绝"],
    ["another image on a day", record(at(4, { image: "app:old" })), "拒绝"],
    ["another commit on a day", record(at(4, { deploySha: "1".repeat(40) })), "拒绝"],
    ["a negative generation", record(at(0, { requested: -1, applied: -1 })), "拒绝"],
    ["a fractional generation", record(at(0, { applied: 40.5 })), "拒绝"],
    ["applied beyond requested", record(at(2, { applied: 50 })), "拒绝"],
    ["the previous day's status copied", record(at(3, { applied: 42, requested: 42, lastSuccessAt: `${dayOf(2)}T00:05:00+08:00` })), "拒绝"],
    ["the same generation on a later day", record(at(3, { applied: 42, requested: 43 })), "拒绝"],
    ["a rebuild outside the day", record(at(3, { lastSuccessAt: `${dayOf(2)}T23:00:00+08:00` })), "拒绝"],
    ["a round checked twice", record(at(1, { rows: [...range(9).map((i) => row(1, i)), row(0, 0)] })), "拒绝"],
    ["a record of another candidate", { ...record(), candidate: "2".repeat(40) }, "拒绝"],
    ["not caught up", record(at(2, { requested: 45 })), "证据不足"],
    ["six days", record((d) => d.slice(0, 6)), "证据不足"],
    // Seven recorded days around a missing one: the seven have to be consecutive.
    ["a day missing in between", record((d) => [observedDay(-1), ...d.filter((_, i) => i !== 3)], { deployedAt: "2026-12-04T20:00:00+08:00" }), "证据不足"],
    ["nine rows without a gap", record(at(5, { rows: range(9).map((i) => row(5, i)) })), "证据不足"],
    ["a gap that claims fewer rows than were visible", record(at(5, { rows: range(6).map((i) => row(5, i)), gap: { visibleRows: 12, reason: "抽不完" } })), "证据不足"],
    ["a gap without its reason", record(at(5, { rows: range(6).map((i) => row(5, i)), gap: { visibleRows: 6, reason: " " } })), "证据不足"],
    ["a gap without its count", record(at(5, { rows: range(6).map((i) => row(5, i)), gap: "只有 6 行" })), "证据不足"],
    ["a row without its window", record(at(5, { rows: range(10).map((i) => row(5, i, i === 0 ? { window: "" } : {})) })), "证据不足"],
    ["a row without its evidence", record(at(5, { rows: range(10).map((i) => row(5, i, i === 0 ? { evidence: undefined } : {})) })), "证据不足"],
    ["a row without its verdict", record(at(5, { rows: range(10).map((i) => row(5, i, i === 0 ? { wrongMerge: "no" } : {})) })), "证据不足"],
    ["a day without its reviewer", record(at(5, { reviewer: "" })), "证据不足"],
    // Each row's window has to parse and hold the day it was checked on.
    ["another year's daily window", record(at(1, { rows: range(10).map((i) => row(1, i, { window: "daily:2016-01-01" })) })), "证据不足"],
    ["the next day's daily window", record(at(1, { rows: range(10).map((i) => row(1, i, i === 0 ? { window: `daily:${dayOf(2)}` } : {})) })), "证据不足"],
    ["a date that does not exist", record(at(1, { rows: range(10).map((i) => row(1, i, i === 0 ? { window: "daily:2026-12-40" } : {})) })), "证据不足"],
    ["a week the day is not in", record(at(1, { rows: range(10).map((i) => row(1, i, i === 0 ? { window: "weekly:2026-W10" } : {})) })), "证据不足"],
    ["a month the day is not in", record(at(1, { rows: range(10).map((i) => row(1, i, i === 0 ? { window: "monthly:2026-11" } : {})) })), "证据不足"],
    ["a window with more after its key", record(at(1, { rows: range(10).map((i) => row(1, i, i === 0 ? { window: `daily:${dayOf(1)}:旧版` } : {})) })), "证据不足"],
    ["a window of no known kind", record(at(1, { rows: range(10).map((i) => row(1, i, i === 0 ? { window: `yearly:${dayOf(1)}` } : {})) })), "证据不足"],
    // The visible count and the checked rows have to agree.
    ["no visible row but one checked", record(at(1, { rows: [row(1, 1)], gap: { visibleRows: 0, reason: "zero" } })), "拒绝"],
    ["three visible rows but four checked", record(at(1, { rows: range(4).map((i) => row(1, i)), gap: { visibleRows: 3, reason: "只有 3 行" } })), "拒绝"],
    ["four visible rows but three checked", record(at(1, { rows: range(3).map((i) => row(1, i)), gap: { visibleRows: 4, reason: "只有 4 行" } })), "证据不足"],
    ["a gap of ten visible rows", record(at(1, { rows: range(6).map((i) => row(1, i)), gap: { visibleRows: 10, reason: "只抽 6 行" } })), "证据不足"],
    ["a wrong merge found", record(at(4, { rows: range(10).map((i) => row(4, i, i === 0 ? { wrongMerge: true } : {})) })), "有错误"],
    ["a wrong amount found", record(at(4, { rows: range(10).map((i) => row(4, i, i === 0 ? { wrongAmount: true } : {})) })), "有错误"],
  ];
  for (const [name, r, verdict, now] of cases) assert.equal(observe(r, now).verdict, verdict, name);
  const wrong = observe(record(at(4, { rows: range(10).map((i) => row(4, i, i === 0 ? { wrongMerge: true } : {})) })));
  assert.deepEqual(wrong.wrongMerges, [{ day: dayOf(4), roundKey: "k-4-0" }]);
});
