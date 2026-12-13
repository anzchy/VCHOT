// The funding freeze preflight (issue #27, scripts/funding-freeze-preflight.ts) checks a frozen sample manifest
// before any candidate is run on it: every file still has the digest it was sealed with (the r7 exclusion file was
// rewritten after hand-off), no sample repeats one already used (consumed rounds, candidate pools, the repository's
// development and regression material) by link, title or deal, each sample names its source and scoring layer, the
// denominators the gold can give are reported per layer, and a second person's review binds the manifest digest. It
// also checks that a 7-day observation record belongs to the candidate's deployment. All samples here are fictional,
// except the public 122-report snapshot used as the historical regression.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { promisify } from "node:util";

const exec = promisify(execFile);
const root = path.join(import.meta.dirname, "..");
const script = path.join(root, "scripts", "funding-freeze-preflight.ts");
const HEAD = (await exec("git", ["rev-parse", "HEAD"], { cwd: root })).stdout.trim();
const sha = (text: string) => createHash("sha256").update(text).digest("hex");

/** A fictional confirmed report of deal `deal`, as a sampler records it. */
const item = (id: string, deal: number, extra: Record<string, unknown> = {}) => ({
  id, title: `合成甲${deal}号科技完成${deal}亿元A轮融资`, summary: null, source: { id: `s-${id}`, name: `合成来源${id}` },
  url: `https://example.com/synthetic/${id}`, layer: "published", publishedAt: "2026-12-14T09:00:00+08:00",
  gold: { kind: "confirmed", round: `d${deal}`, company: `合成甲${deal}号科技`, label: "A", amount: `${deal}亿元`, investors: [`合成资本${deal}`] },
  ...extra,
});
/** Twelve two-report deals: enough gold for every holdout minimum. */
const holdout = () => Array.from({ length: 24 }, (_, i) => item(`h${i}`, 100 + Math.floor(i / 2)));

interface Files { [name: string]: unknown }

async function workspace(t: TestContext) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "funding-freeze-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const write = async (name: string, data: unknown) => {
    const text = typeof data === "string" ? data : JSON.stringify(data);
    await writeFile(path.join(dir, name), text);
    return sha(text);
  };
  /** Writes the files and a manifest sealing their digests; returns the preflight's report. */
  const seal = async (files: Files, manifest: Record<string, unknown>) => {
    const digests: Record<string, string> = {};
    for (const [name, data] of Object.entries(files)) digests[name] = await write(name, data);
    const withDigests = JSON.parse(JSON.stringify(manifest), (_key, value) =>
      value && typeof value === "object" && typeof value.path === "string" && !value.sha256 ? { ...value, sha256: digests[value.path] } : value);
    await write("manifest.json", withDigests);
    return withDigests;
  };
  const run = async (...args: string[]) =>
    JSON.parse((await exec(process.execPath, [script, ...args], { cwd: dir })).stdout);
  return { dir, write, seal, run, preflight: () => run("--manifest", "manifest.json") };
}

const manifestOf = (suites: Array<Record<string, unknown>>, exclusions: Array<Record<string, unknown>> = [], extra: Record<string, unknown> = {}) => ({
  version: 1, round: "synthetic", candidate: HEAD, operator: "采样人甲", createdAt: "2026-12-13T08:00:00+08:00",
  suites, exclusions, ...extra,
});
const provenance = { sampler: "采样人甲", collectedAt: "2026-12-13", pool: "合成" };
const suite = (name: string, file: string) => ({ suite: name, input: { path: file }, provenance });

test("a complete, distinct manifest waits for a second person's review of its digest, and the review binds every file", async (t) => {
  const w = await workspace(t);
  await w.seal({ "holdout.json": { items: holdout() }, "pool.json": { items: [{ id: "p1", title: "合成乙号科技完成3亿元B轮融资", url: "https://example.com/pool/1" }] } },
    manifestOf([suite("holdout", "holdout.json")], [{ name: "r-pool", kind: "pool", path: "pool.json" }]));
  const first = await w.preflight();
  assert.deepEqual([first.verdict, first.review.status, first.problems], ["未复核", "未复核", []]);
  assert.match(first.manifestDigest, /^[a-f0-9]{64}$/);
  const holdoutSuite = first.suites.find((s: { suite: string }) => s.suite === "holdout");
  assert.deepEqual([holdoutSuite.layers, holdoutSuite.published.coverage.multiRounds, holdoutSuite.published.short], [{ published: 24 }, 12, []]);
  assert.ok(first.builtInExclusions.some((e: { path: string }) => e.path.endsWith("snapshot-2026-12-06.json")));

  // The operator cannot review their own manifest; another person's review of this digest is ready to freeze.
  const sealed = JSON.parse(await readFile(path.join(w.dir, "manifest.json"), "utf8"));
  await w.write("manifest.json", { ...sealed, review: { reviewer: "采样人甲", manifestDigest: first.manifestDigest, reviewedAt: "2026-12-13T09:00:00+08:00" } });
  assert.deepEqual([(await w.preflight()).review.status, (await w.preflight()).verdict], ["复核人即操作人", "未复核"]);
  await w.write("manifest.json", { ...sealed, review: { reviewer: "复核人乙", manifestDigest: first.manifestDigest, reviewedAt: "2026-12-13T09:00:00+08:00" } });
  assert.deepEqual([(await w.preflight()).review.status, (await w.preflight()).verdict], ["已复核", "可冻结"]);

  // Re-sealing a changed sample changes the digest: the earlier review no longer covers it.
  const changed = holdout();
  changed[0]!.summary = "补了一句摘要" as never;
  const digest = await w.write("holdout.json", { items: changed });
  await w.write("manifest.json", { ...sealed, suites: [{ ...sealed.suites[0], input: { path: "holdout.json", sha256: digest } }],
    review: { reviewer: "复核人乙", manifestDigest: first.manifestDigest, reviewedAt: "2026-12-13T09:00:00+08:00" } });
  const stale = await w.preflight();
  assert.deepEqual([stale.review.status, stale.verdict], ["摘要不符", "未复核"]);
});

test("r7: a sealed file changed after hand-off is refused, whatever it is", async (t) => {
  const w = await workspace(t);
  await w.seal({ "holdout.json": { items: holdout() }, "pool.json": { items: [{ id: "p1", title: "合成乙号科技完成3亿元B轮融资" }] } },
    manifestOf([suite("holdout", "holdout.json")], [{ name: "r-pool", kind: "pool", path: "pool.json" }]));
  // The exclusion file is extended after the manifest was sealed (the r7 incident).
  await w.write("pool.json", { items: [{ id: "p1", title: "合成乙号科技完成3亿元B轮融资" }, { id: "p2", title: "合成丙号科技完成4亿元B轮融资" }] });
  const result = await w.preflight();
  assert.equal(result.verdict, "拒绝");
  assert.deepEqual(result.files.filter((f: { ok: boolean }) => !f.ok).map((f: { path: string; role: string }) => [f.role, f.path]), [["exclusion", "pool.json"]]);
  assert.ok(result.problems.some((p: string) => p.includes("pool.json") && p.includes("SHA-256")));
  // Nor does a candidate other than the checked-out one pass.
  const sealed = JSON.parse(await readFile(path.join(w.dir, "manifest.json"), "utf8"));
  await w.write("pool.json", { items: [{ id: "p1", title: "合成乙号科技完成3亿元B轮融资" }] });
  await w.write("manifest.json", { ...sealed, candidate: "0".repeat(40) });
  assert.ok((await w.preflight()).problems.some((p: string) => p.includes("候选")));
});

test("a sample already used anywhere is refused by link, title or deal; a reprint in its own set and a bare id match are not", async (t) => {
  const w = await workspace(t);
  const snapshot = JSON.parse(await readFile(path.join(root, "tests/fixtures/funding/snapshot-2026-12-06.json"), "utf8"));
  const samples = holdout();
  // Same page as a pool entry, written with www, a tracking parameter and a trailing slash.
  samples[0] = { ...samples[0]!, url: "https://WWW.example.com/pool/7/?utm_source=x#top" };
  // Same headline as a consumed sample, with other spacing and full-width punctuation.
  samples[2] = { ...samples[2]!, title: "合成 丁号科技，完成5亿元 B轮融资！" };
  // A report of the public development snapshot (built in, never listed by the sampler).
  samples[4] = { ...samples[4]!, title: snapshot.items[0].title };
  // Only the id is shared with the consumed set: reported for a look, not refused.
  samples[6] = { ...samples[6]!, id: "c9" };
  // A reprint of samples[8] in the same set, as a deal's reports must be.
  samples[9] = { ...samples[9]!, title: samples[8]!.title };
  // The same deal sampled into two sets.
  const rumours = [...Array.from({ length: 20 }, (_, i) => ({ ...item(`r${i}`, 300 + i), title: `据悉合成戊${i}号科技洽谈A轮融资`, gold: { kind: "rumour" } })),
    ...Array.from({ length: 20 }, (_, i) => item(`rc${i}`, 400 + i)), { ...item("rx", 100), title: "合成甲100号科技A轮融资获追加" }];
  await w.seal({
    "holdout.json": { items: samples }, "rumours.json": { items: rumours },
    "pool.json": { items: [{ id: "p7", title: "合成乙号科技完成3亿元B轮融资", url: "https://example.com/pool/7" }] },
    "consumed.json": { items: [{ id: "c9", title: "合成丁号科技完成5亿元B轮融资", url: "https://example.com/r7/c9" }] },
  }, manifestOf([suite("holdout", "holdout.json"), suite("rumours", "rumours.json")],
    [{ name: "r7-pool", kind: "pool", path: "pool.json" }, { name: "r7", kind: "consumed", path: "consumed.json" }]));
  const result = await w.preflight();
  assert.equal(result.verdict, "拒绝");
  const found = result.overlaps.map((o: { by: string; id: string; with: { set: string } }) => [o.by, o.id, o.with.set.replace(/^.*\//, "")]);
  assert.deepEqual(found.sort(), [
    ["deal", "rx", "holdout"], ["title", "h2", "r7"], ["title", "h4", "snapshot-2026-12-06.json"], ["url", "h0", "r7-pool"],
  ].sort());
  assert.deepEqual(result.idMatches.map((m: { id: string; with: { set: string } }) => [m.id, m.with.set]), [["c9", "r7"]]);
});

test("each independent sample names its link and scoring layer; the original-language layer is counted apart from what production reads", async (t) => {
  const w = await workspace(t);
  const missing = holdout();
  delete (missing[0] as Record<string, unknown>).url;
  missing[1] = { ...missing[1]!, layer: "machine" };
  await w.seal({ "holdout.json": { items: missing } }, manifestOf([suite("holdout", "holdout.json")]));
  const refused = await w.preflight();
  assert.equal(refused.verdict, "拒绝");
  assert.deepEqual(refused.suites[0].provenanceMissing, ["h0", "h1"]);
  // Half the deals only in their original language: the published layer alone is short of the minimums.
  const mixed = holdout().map((x, i) => (i >= 12 ? { ...x, layer: "original", title: `Synthetic ${x.id} raises Series A` } : x));
  await w.seal({ "holdout.json": { items: mixed } }, manifestOf([suite("holdout", "holdout.json")]));
  const split = await w.preflight();
  assert.deepEqual(split.suites[0].layers, { published: 12, original: 12 });
  assert.deepEqual(split.suites[0].published.short.map((s: { key: string }) => s.key), ["company", "label", "amount", "investors", "merges"]);
  assert.equal(split.suites[0].original.coverage.reports, 12);
  assert.equal(split.verdict, "样本不足");
  // A sampler and collection date are recorded for every independent set.
  await w.seal({ "holdout.json": { items: holdout() } }, manifestOf([{ suite: "holdout", input: { path: "holdout.json" } }]));
  assert.ok((await w.preflight()).problems.some((p: string) => p.includes("provenance")));
});

test("the public 122-report audit is an open regression: pinned, not checked against the material it is", async (t) => {
  const w = await workspace(t);
  const manifest = manifestOf([{ suite: "audit", input: { path: path.join(root, "tests/fixtures/funding/snapshot-2026-12-06.json") },
    labels: { path: path.join(root, "tests/fixtures/funding/labels.json") } }]);
  for (const key of ["input", "labels"] as const) {
    const file = (manifest.suites[0] as Record<string, { path: string; sha256?: string }>)[key]!;
    file.sha256 = sha(await readFile(file.path, "utf8"));
  }
  await w.write("manifest.json", manifest);
  const result = await w.preflight();
  assert.deepEqual([result.suites[0].auditScope, result.suites[0].reports, result.overlaps, result.problems], ["historical-122", 122, [], []]);
});

const day = (n: number) => `2026-12-${String(13 + n).padStart(2, "0")}`;
const observed = (n: number, extra: Record<string, unknown> = {}) => ({
  day: day(n), deploySha: HEAD, image: "app:candidate", requested: 30 + n, applied: 30 + n,
  lastSuccessAt: `${day(n)}T16:30:00Z`, checkedAt: `${day(n + 1)}T00:10:00Z`, reviewer: "值班丙",
  rows: Array.from({ length: 10 }, (_, i) => ({ roundKey: `k-${n}-${i}`, window: `daily:${day(n)}`, wrongMerge: false, wrongAmount: false })),
  ...extra,
});
const observations = (days = Array.from({ length: 7 }, (_, n) => observed(n))) =>
  ({ candidate: HEAD, deployment: { image: "app:candidate", deployedAt: "2026-12-12T20:00:00Z" }, days });

test("seven Beijing days of observation count only on the candidate's own deployment and rebuilds, ten rows a day", async (t) => {
  const w = await workspace(t);
  await w.seal({ "holdout.json": { items: holdout() } }, manifestOf([suite("holdout", "holdout.json")]));
  const check = async (record: unknown) => {
    await w.write("observations.json", record);
    return w.run("--manifest", "manifest.json", "--observations", "observations.json");
  };
  const complete = await check(observations());
  assert.deepEqual([complete.observation.verdict, complete.observation.days, complete.observation.rows, complete.observation.problems],
    ["记录完整", 7, 70, []]);

  // A day checked on the earlier release, or a rebuild applied before the candidate was deployed, is not its evidence.
  const old = await check(observations(Array.from({ length: 7 }, (_, n) => observed(n, n === 3 ? { deploySha: "1".repeat(40) } : {}))));
  assert.equal(old.observation.verdict, "拒绝");
  assert.ok(old.observation.problems.some((p: string) => p.includes(day(3)) && p.includes("旧版")));
  const before = await check(observations(Array.from({ length: 7 }, (_, n) => observed(n, n === 0 ? { lastSuccessAt: "2026-12-12T19:00:00Z" } : {}))));
  assert.equal(before.observation.verdict, "拒绝");
  const backwards = await check(observations(Array.from({ length: 7 }, (_, n) => observed(n, n === 5 ? { applied: 20, requested: 36 } : {}))));
  assert.ok(backwards.observation.problems.some((p: string) => p.includes(day(5)) && p.includes("applied")));

  // Six days, or a short day without its reason, is incomplete; a short day with its reason is recorded as such.
  assert.equal((await check(observations(Array.from({ length: 6 }, (_, n) => observed(n))))).observation.verdict, "不完整");
  const short = (gap?: string) => observations(Array.from({ length: 7 }, (_, n) =>
    observed(n, n === 2 ? { rows: observed(n).rows.slice(0, 7), ...(gap ? { gap } : {}) } : {})));
  assert.equal((await check(short())).observation.verdict, "不完整");
  const gapped = await check(short("当日可见确认行只有 7 行"));
  assert.deepEqual([gapped.observation.verdict, gapped.observation.rows, gapped.observation.gaps], ["记录完整", 67, [{ day: day(2), rows: 7, gap: "当日可见确认行只有 7 行" }]]);

  // The same round checked twice is one row, and an observed wrong merge is reported, not averaged away.
  const repeated = await check(observations(Array.from({ length: 7 }, (_, n) =>
    observed(n, n === 1 ? { rows: [...observed(n).rows.slice(1), { ...observed(0).rows[0] }] } : {}))));
  assert.ok(repeated.observation.problems.some((p: string) => p.includes("k-0-0")));
  const wrong = await check(observations(Array.from({ length: 7 }, (_, n) =>
    observed(n, n === 4 ? { rows: observed(n).rows.map((r, i) => (i === 0 ? { ...r, wrongMerge: true } : r)) } : {}))));
  assert.deepEqual([wrong.observation.verdict, wrong.observation.wrongMerges], ["有错误", [{ day: day(4), roundKey: "k-4-0" }]]);
});
