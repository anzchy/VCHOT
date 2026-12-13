// Issue #71, second part: the offline structured replay. Open dev samples are paired with their original text from a
// local database, a stand-alone experiment step reads them through the paid-request path against a local fake
// service only, and the archive it writes is scored by scripts/eval-funding-fields.ts. Nothing here is a model's result.
import { pointModels, stub, Reply } from "../../../tests/setup.ts";
import assert from "node:assert/strict";
import { mkdtemp, readFile, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { closeDb, sql } from "@aihot/backend/db";
import { modelRoute } from "@aihot/backend/editorial/models";
import { PROMPT_VERSIONS, STRUCTURE_SYSTEM } from "@aihot/backend/editorial/analyze";
import { MODELS } from "@aihot/backend/providers/llm";
import { reportVersion } from "../backend/evidence.ts";
import { confirmedReports, evaluate, sampleRecords } from "../../../scripts/eval-funding-fields.ts";
import {
  EXPERIMENT_PROMPT_VERSION, EXPERIMENT_SYSTEM, assertLocalDatabase, devSamples, experimentInput, exportPairs, pairWith,
  parseVersionManifest, runFieldExperiment, worstCaseYuan, writePrivate,
} from "../../../scripts/funding-structured-replay.ts";

after(closeDb);
// Yuan per million tokens for the fake service's usage; no real tariff.
const PRICE = { input: 1, output: 4 };

const SOURCE = "funding-replay-source";
await sql`INSERT INTO sources (id, name, kind, tier, participation_mode, next_fetch_at)
          VALUES (${SOURCE}, '虚构外文信源', 'rss', 'T2', 'editorial', '2100-01-01')`;

// The dev fixtures record no revision for their Chinese text, so none of them can be bound to a published version.
// These tests stand in samples that do record one (revision 1) from the fictional source, under the dev samples' own ids.
const trusted = devSamples("labels").map((s) => ({ ...s, revision: 1, sourceId: SOURCE }));
const recordRevision = (id: string, revision: number) => {
  const sample = trusted.find((s) => s.report.article_id === id)!;
  Object.assign(sample, { revision, report: { ...sample.report, revision } });
};
// Confirmed dev samples with a labelled amount the rules read, seeded under their own ids.
const dev = confirmedReports("labels").filter((r) => evaluate("labels").rows.find((row) => row.id === r.article_id)
  ?.rule.some((e) => e.field === "amount" && e.status === "read")).slice(0, 11);
const [paired, withdrawn, changed, stale, renewed, reanalysed, summaryOnly, unknownLanguage, chinese, absent] = dev;
const english = (r: typeof dev[number]) => ({ title: `Fictional original of ${r.article_id}`, body: `Fictional body text for ${r.article_id}.` });

async function seed(r: typeof dev[number], opts: {
  visibility?: string; summary?: string | null; articleRevision?: number; analysedRevision?: number; publishedRevision?: number; language?: string | null;
} = {}) {
  const at = r.published_at;
  const { title, body } = english(r);
  const articleRevision = opts.articleRevision ?? 1;
  await sql`INSERT INTO articles (id, source_id, identity_key, url, title, language, published_at, discovered_at, timeline_at, revision, excerpt, body_text, body_status)
            VALUES (${r.article_id}, ${SOURCE}, ${"replay:" + r.article_id}, ${"https://example.com/replay/" + r.article_id}, ${title},
                    ${opts.language === undefined ? "en" : opts.language}, ${at}, ${at}, ${at}, ${articleRevision}, null, ${body}, 'ok')`;
  const [analysis] = await sql<{ id: string }[]>`
    INSERT INTO analyses (article_id, input_revision, origin, category, title_zh, summary_zh)
    VALUES (${r.article_id}, ${opts.analysedRevision ?? articleRevision}, 'rule', 'funding', ${r.title}, ${r.summary}) RETURNING id`;
  // Shown in full, so the original's body may be exported; the limits have their own cases below.
  await sql`INSERT INTO publications (article_id, analysis_id, revision, visibility, title, original_title, summary, category, source_id, channel, url,
                                      published_at, discovered_at, timeline_at, sort_at, body_mode)
            VALUES (${r.article_id}, ${analysis!.id}, ${opts.publishedRevision ?? articleRevision}, ${opts.visibility ?? "public"}, ${r.title}, ${title},
                    ${opts.summary === undefined ? r.summary : opts.summary}, 'funding', ${SOURCE}, 'news', ${"https://example.com/replay/" + r.article_id},
                    ${at}, ${at}, ${at}, ${at}, 'full')`;
}
await seed(paired!);
await seed(withdrawn!, { visibility: "withdrawn" });
await seed(changed!, { summary: "与开发样本不同的摘要。" });
// The original moved on after the Chinese text was published and analysed.
await seed(stale!, { articleRevision: 2, analysedRevision: 1, publishedRevision: 1 });
// The published Chinese text is of a later revision than the one the sample recorded.
await seed(renewed!, { articleRevision: 2 });
// Published at the sample's revision, but its analysis was made from an earlier one.
recordRevision(reanalysed!.article_id, 2);
await seed(reanalysed!, { articleRevision: 2, analysedRevision: 1 });
await seed(summaryOnly!, { visibility: "summary-only" });
await seed(unknownLanguage!, { language: null });
await seed(chinese!, { language: "zh-CN" });
// A published article that is not an open dev sample: asked for, never read.
const outsider = { ...paired!, article_id: "replay-outsider", title: "虚构公司完成1亿元A轮融资", summary: null };
await seed(outsider);

test("the export pairs only allowlisted, public, version-bound foreign-language dev samples, each layer checked on its own", async () => {
  const ids = [paired, withdrawn, changed, stale, renewed, reanalysed, summaryOnly, unknownLanguage, chinese, absent].map((r) => r!.article_id);
  const { pairs, checks } = await pairWith(trusted, [...ids, outsider.article_id], "fixture");
  assert.deepEqual(checks.map((c) => c.status), [
    "paired", "withdrawn", "zh_mismatch", "projection_stale", "version_mismatch", "projection_stale", "not_public", "language_unknown", "same_language", "not_found", "not_allowed",
  ]);
  // The Chinese layer is the dev sample's own version; the original has its own revision and hash.
  const ok = checks[0]!;
  assert.deepEqual(ok.zh, { revision: reportVersion(paired!, "zh")!.revision, textHash: reportVersion(paired!, "zh")!.textHash });
  const { title, body } = english(paired!);
  // With no history before the snapshot was taken, a binding is a new dev snapshot. Unknown and same-language
  // articles bind their Chinese version only and are never a bilingual pair.
  const zhOf = (r: typeof dev[number]) => ({ revision: 1, textHash: reportVersion(r, "zh")!.textHash, provenance: "new_snapshot" });
  assert.deepEqual(pairs, { kind: "fixture", items: [
    { id: paired!.article_id, zh: zhOf(paired!), original: { title, summary: body, revision: 1 } },
    { id: unknownLanguage!.article_id, zh: zhOf(unknownLanguage!) }, { id: chinese!.article_id, zh: zhOf(chinese!) },
  ] });
  assert.equal(ok.original?.revision, 1);
  assert.equal(ok.language, "en");
  // Unknown and same-language articles are listed on their own and never become a bilingual pair.
  assert.equal(checks[7]!.language, null);
  assert.equal(checks[8]!.language, "zh-CN");
  // The pairs go straight into the comparison's --pairs input.
  assert.equal(evaluate("labels", undefined, undefined, pairs).evidence.bilingual, "fixture：1 篇配对只检验通路，不是真实原文");
});

test("the dev fixtures record no Chinese revision, so the export of the real set binds nothing and says so", async () => {
  const { pairs, checks } = await exportPairs("labels", [paired!.article_id, outsider.article_id]);
  assert.deepEqual(checks.map((c) => c.status), ["no_version", "not_allowed"]);
  // The check names the Chinese text a version list would have to bind.
  assert.deepEqual(checks[0]!.zh, { revision: 1, textHash: reportVersion(paired!, "zh")!.textHash });
  assert.deepEqual(pairs, { kind: "paired", items: [] });
  assert.equal(evaluate("labels", undefined, undefined, pairs).evidence.bilingual, "缺证：样本没有外文原文层");
  assert.equal(evaluate("labels", undefined, undefined, pairs).evidence.versions, "缺证：样本没有可核对的中文版本");
});

test("the export runs only on a local database and writes new files outside the repository, readable by its owner only", async () => {
  for (const url of ["postgres://u@db.example.com:5432/vchot", "postgres://u@10.0.0.4/vchot_test", "not a url"]) {
    assert.throws(() => assertLocalDatabase(url), /只在本机数据库上运行/, url);
  }
  assert.doesNotThrow(() => assertLocalDatabase("postgres://u@127.0.0.1:56284/v002_71b_test"));
  await assert.rejects(writePrivate(path.join(import.meta.dirname, "pairs.json"), {}), /不能放进仓库/);
  const dir = await mkdtemp(path.join(os.tmpdir(), "funding-replay-"));
  const file = path.join(dir, "pairs.json");
  await writePrivate(file, { kind: "fixture", items: [] });
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  // An earlier export or archive is never overwritten, and a missing directory is refused before anything runs.
  await assert.rejects(writePrivate(file, { kind: "paired", items: [] }), /已存在/);
  assert.deepEqual(JSON.parse(await readFile(file, "utf8")), { kind: "fixture", items: [] });
  await assert.rejects(writePrivate(path.join(dir, "missing", "pairs.json"), {}), /目录不存在/);
});

test("the experiment step goes through receipts, archives readings, failures and usage, and scores against the rules", async () => {
  // Its own prompt and output shape: the production structure step is not changed.
  assert.notEqual(EXPERIMENT_PROMPT_VERSION, PROMPT_VERSIONS.structure);
  assert.notEqual(EXPERIMENT_SYSTEM, STRUCTURE_SYSTEM);
  const { pairs } = await pairWith(trusted, [paired!.article_id], "fixture");
  const reports = confirmedReports("labels", pairs).filter((r) => [paired!.article_id, withdrawn!.article_id].includes(r.article_id));
  const rule = evaluate("labels").rows.find((row) => row.id === paired!.article_id)!.rule.find((e) => e.field === "amount")!;
  // The fake service answers the paired report from its Chinese text and returns no JSON for the other.
  const service = await stub((_hit, req) => {
    const user = JSON.parse(req.body).messages.at(-1).content as string;
    const content = user.includes(paired!.title)
      ? JSON.stringify({ amount: { ...(rule.value as object), quote: rule.quote, layer: "zh" }, investors: [] })
      : "not json";
    return { id: "fake", choices: [{ message: { content }, finish_reason: "stop" }], usage: { prompt_tokens: 900, completion_tokens: 80 } };
  });
  const route = await modelRoute("structure");
  pointModels(service.url, [route.model, ...(route.fallbackModel ? [route.fallbackModel] : [])]);
  try {
    const archive = await runFieldExperiment(reports, { maxYuan: 1, price: PRICE });
    // Always a fixture: the step only ever talks to a service on this machine.
    assert.equal(archive.kind, "fixture");
    const byId = new Map(archive.items.map((i) => [i.id, i]));
    const good = byId.get(paired!.article_id)!;
    assert.deepEqual(good.versions, { zh: { revision: 1, textHash: reportVersion(reports.find((r) => r.article_id === paired!.article_id)!, "zh")!.textHash },
      original: { revision: 1, textHash: reportVersion(reports.find((r) => r.article_id === paired!.article_id)!, "original")!.textHash } });
    assert.deepEqual(good.usage, { input: 900, output: 80 });
    assert.equal(byId.get(withdrawn!.article_id)!.error, "unusable");
    assert.equal(byId.get(withdrawn!.article_id)!.output, undefined);
    // Each call is charged its worst case, whether it answered or failed.
    const attempts = route.fallbackModel ? 2 : 1;
    const bound = reports.reduce((sum, r) => sum + worstCaseYuan(EXPERIMENT_SYSTEM, experimentInput(r), PRICE, attempts), 0);
    assert.ok(Math.abs(archive.boundYuan - bound) < 1e-12);
    // Each call left a receipt under the experiment's own purpose.
    const [receipts] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM receipts WHERE purpose = 'funding_field_experiment'`;
    assert.equal(receipts!.n, 2);

    const result = evaluate("labels", archive, { input: 1, output: 4, monthlyReports: 300 }, pairs);
    assert.equal(result.evidence.model, "fixture：只检验机制，不是任何模型的效果");
    const only = result.modelOnly as Exclude<typeof result.modelOnly, string>;
    assert.deepEqual(only.failed, { count: 1, kinds: { unusable: 1 } });
    assert.equal(only.usable, 1);
    assert.deepEqual(only.paired.versions.original, { usable: 1, missing: 0, stale: 0 });
    assert.equal(only.amount.precision.n, 1);
    assert.ok(only.monthlyCost && only.monthlyCost.estimate);
    // The rules come first: a failed or empty model reading leaves the rules' result as it was.
    const combined = result.rulesThenModel as Exclude<typeof result.rulesThenModel, string>;
    assert.deepEqual(combined.amount, result.rule.amount);
    // A failed call on a paired report counts as no reading of either layer, though it was sent both versions.
    const failedPair = { ...archive, items: archive.items.map((i) => i.id === paired!.article_id ? { id: i.id, versions: i.versions, error: "outage" } : i) };
    const versions = (evaluate("labels", failedPair, undefined, pairs).modelOnly as Exclude<typeof result.modelOnly, string>).paired.versions;
    assert.deepEqual(versions, { zh: { usable: 0, missing: 1, stale: 0 }, original: { usable: 0, missing: 1, stale: 0 } });
  } finally {
    await service.close();
  }
});

// Reports none of the other tests send, so no receipt from an earlier call is reused.
const fresh = confirmedReports("labels").filter((r) => !dev.some((d) => d.article_id === r.article_id));
const answer = (usage: unknown) => () => ({ id: "fake", choices: [{ message: { content: '{"amount": null, "investors": []}' }, finish_reason: "stop" }], ...(usage ? { usage } : {}) });

test("only a model service on this machine is called; a real provider address is refused before any request", async () => {
  const service = await stub(answer({ prompt_tokens: 10, completion_tokens: 10 }));
  const route = await modelRoute("structure");
  const models = [route.model, ...(route.fallbackModel ? [route.fallbackModel] : [])];
  pointModels(service.url, models);
  const env = MODELS[route.model]!.baseUrlEnv;
  const before = process.env[env];
  try {
    for (const url of ["https://api.example.com/v1", "http://models.invalid/v1", "http://10.0.0.4:8000/v1"]) {
      process.env[env] = url;
      await assert.rejects(runFieldExperiment(fresh.slice(0, 1), { maxYuan: 1, price: PRICE }), /只发往本机假服务/, url);
    }
    delete process.env[env];
    await assert.rejects(runFieldExperiment(fresh.slice(0, 1), { maxYuan: 1, price: PRICE }), /只发往本机假服务/);
    assert.equal(service.hits(), 0);
  } finally {
    process.env[env] = before;
    await service.close();
  }
});

test("the cap is checked before each call against its worst case, and unmetered or overbilled answers stop the run", async () => {
  const route = await modelRoute("structure");
  const models = [route.model, ...(route.fallbackModel ? [route.fallbackModel] : [])];
  const attempts = route.fallbackModel ? 2 : 1;
  const boundOf = (r: typeof fresh[number]) => worstCaseYuan(EXPERIMENT_SYSTEM, experimentInput(r), PRICE, attempts);
  const run = async (reports: typeof fresh, usage: unknown, maxYuan: number) => {
    const service = await stub(answer(usage));
    pointModels(service.url, models);
    try {
      const archive = await runFieldExperiment(reports, { maxYuan, price: PRICE });
      return { archive, hits: service.hits() };
    } finally {
      await service.close();
    }
  };
  // Room for one call's worst case but not two: one request, then the run stops.
  const one = fresh.slice(0, 3);
  const capped = await run(one, { prompt_tokens: 10, completion_tokens: 10 }, boundOf(one[0]!) + boundOf(one[1]!) * 0.5);
  assert.equal(capped.hits, 1);
  assert.deepEqual(capped.archive.items.map((i) => i.error), [undefined, "skipped:budget", "skipped:budget"]);
  // Not even one call's worst case: nothing is sent.
  const none = await run(fresh.slice(3, 5), { prompt_tokens: 10, completion_tokens: 10 }, boundOf(fresh[3]!) * 0.999);
  assert.equal(none.hits, 0);
  assert.deepEqual(none.archive.items.map((i) => i.error), ["skipped:budget", "skipped:budget"]);
  // An answer without usage cannot be costed: its reading is kept, and nothing more is sent.
  const unmetered = await run(fresh.slice(5, 8), null, 1);
  assert.equal(unmetered.hits, 1);
  assert.deepEqual(unmetered.archive.items.map((i) => i.error), [undefined, "skipped:usage_unknown", "skipped:usage_unknown"]);
  assert.equal(unmetered.archive.items[0]!.usage, undefined);
  // Usage beyond the worst case means the bound was wrong: stop.
  const overbilled = await run(fresh.slice(8, 11), { prompt_tokens: 50_000_000, completion_tokens: 10 }, 1);
  assert.equal(overbilled.hits, 1);
  assert.deepEqual(overbilled.archive.items.map((i) => i.error), [undefined, "skipped:billing_unclear", "skipped:billing_unclear"]);
  // With a backup model one report can be two requests, so its worst case counts both.
  const backup = Object.values(MODELS).find((m) => ["deepseek-flash", "glm-5.3-flash", "qwen3.7-flash"].includes(m.key) && m.service !== MODELS[route.model]!.service)!;
  const saved = backup.fallbackFor;
  backup.fallbackFor = { ...saved, structure: route.model };
  const service = await stub(answer({ prompt_tokens: 10, completion_tokens: 10 }));
  try {
    assert.equal((await modelRoute("structure")).fallbackModel, backup.key);
    pointModels(service.url, [route.model, backup.key]);
    const r = fresh[11]!;
    const twice = await runFieldExperiment([r], { maxYuan: 1, price: PRICE });
    assert.ok(Math.abs(twice.boundYuan - 2 * worstCaseYuan(EXPERIMENT_SYSTEM, experimentInput(r), PRICE, 1)) < 1e-12);
  } finally {
    backup.fallbackFor = saved;
    await service.close();
  }
});

test("calls switched off stop the run; the cap and the tariff must be valid; nothing is called", async () => {
  const reports = fresh.slice(12, 15);
  const service = await stub(() => new Reply(500, { error: "should not be called" }));
  const route = await modelRoute("structure");
  pointModels(service.url, [route.model, ...(route.fallbackModel ? [route.fallbackModel] : [])]);
  const before = process.env.MODEL_CALLS_ENABLED;
  try {
    process.env.MODEL_CALLS_ENABLED = "false";
    const off = await runFieldExperiment(reports, { maxYuan: 1, price: PRICE });
    assert.deepEqual(off.items.map((i) => i.error), ["off", "skipped:off", "skipped:off"]);
    process.env.MODEL_CALLS_ENABLED = before;
    // An archive of failures only is no measurement.
    assert.equal(evaluate("labels", off).evidence.model, "缺证：归档里没有与样本版本相符的读数");
    // The cap is one local run's, never above the site's monthly model budget, and a real number.
    for (const maxYuan of [101, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      await assert.rejects(runFieldExperiment(reports, { maxYuan, price: PRICE }), /费用上限/, String(maxYuan));
    }
    // Without a positive, finite tariff for the model the cap cannot be kept, so nothing runs.
    await assert.rejects(runFieldExperiment(reports, { maxYuan: 1 }), /没有这个模型的价格/);
    for (const price of [{ input: 0, output: 4 }, { input: 1, output: -4 }, { input: Number.NaN, output: 4 }, { input: 1, output: Number.POSITIVE_INFINITY }]) {
      await assert.rejects(runFieldExperiment(reports, { maxYuan: 1, price }), /价格无效/, JSON.stringify(price));
    }
    assert.equal(service.hits(), 0);
  } finally {
    process.env.MODEL_CALLS_ENABLED = before;
    await service.close();
  }
});

// Version lists (#71 follow-up): a dev sample's Chinese version, bound from a version list made from a trusted local
// dev copy. The Chinese layer's version is the publication's own revision (a sequence of its own, not the article's);
// the original's is the article's revision its linked analysis was made from. The site keeps no history of what was
// published when, so no binding can prove the version live when the set was taken: every one is a new dev snapshot.
const records = sampleRecords("labels");
const spare = confirmedReports("labels").filter((r) => !dev.some((d) => d.article_id === r.article_id)).slice(-12);
const [sequence, earlier, suppressed, summaryBody, analysisStale, hashDrift, wrongSource, unlisted, chineseSource, foreignAnalysis] = spare;
const originalAt = (r: typeof dev[number], revision: number) => ({ title: `Original of ${r.article_id} at revision ${revision}`, body: `Body of ${r.article_id} at revision ${revision}.` });

async function seedVersions(r: typeof dev[number], o: {
  revision: number; history: Array<[number, "before" | "after", "same" | "other"]>; published?: { revision: number; text: "same" | "other" };
  language?: string; source?: string; bodyMode?: "full" | "summary"; suppressOriginal?: boolean;
}) {
  const source = o.source ?? records.items.get(r.article_id)!.sourceId!;
  await sql`INSERT INTO sources (id, name, kind, tier, participation_mode, next_fetch_at)
            VALUES (${source}, ${source}, 'rss', 'T2', 'editorial', '2100-01-01') ON CONFLICT (id) DO NOTHING`;
  const at = r.published_at;
  const now = originalAt(r, o.revision);
  await sql`INSERT INTO articles (id, source_id, identity_key, url, title, language, published_at, discovered_at, timeline_at, revision, excerpt, body_text, body_status)
            VALUES (${r.article_id}, ${source}, ${"versions:" + r.article_id}, ${"https://example.com/versions/" + r.article_id}, ${now.title},
                    ${o.language ?? "en"}, ${at}, ${at}, ${at}, ${o.revision}, null, ${now.body}, 'ok')`;
  let analysis: string | null = null;
  for (const [revision, when, text] of o.history) {
    // "before": an analysis made well before the set was taken, which still proves nothing about what was published.
    const [row] = await sql<{ id: string }[]>`
      INSERT INTO analyses (article_id, input_revision, origin, category, title_zh, summary_zh, created_at)
      VALUES (${r.article_id}, ${revision}, 'rule', 'funding', ${text === "same" ? r.title : "另一版中文标题"}, ${text === "same" ? r.summary : "另一版中文摘要"},
              ${when === "before" ? new Date("2026-11-01T00:00:00Z") : new Date()}) RETURNING id`;
    analysis = row!.id;
  }
  const published = o.published ?? { revision: o.revision, text: "same" };
  await sql`INSERT INTO publications (article_id, analysis_id, revision, visibility, title, original_title, summary, category, source_id, channel, url,
                                      published_at, discovered_at, timeline_at, sort_at, body_mode, suppress_original)
            VALUES (${r.article_id}, ${analysis}, ${published.revision}, 'public', ${published.text === "same" ? r.title : "另一版中文标题"},
                    ${o.suppressOriginal ? null : now.title}, ${published.text === "same" ? r.summary : "另一版中文摘要"}, 'funding', ${source}, 'news',
                    ${"https://example.com/versions/" + r.article_id}, ${at}, ${at}, ${at}, ${at}, ${o.bodyMode ?? "full"}, ${o.suppressOriginal ?? false})`;
}
// The publication is at its seventh revision, made from the article's second.
await seedVersions(sequence!, { revision: 2, history: [[2, "after", "same"]], published: { revision: 7, text: "same" } });
// The same, with its analysis made before the set was taken: an analysis's input revision is no publication revision.
await seedVersions(earlier!, { revision: 2, history: [[2, "before", "same"]], published: { revision: 7, text: "same" } });
// The site withholds the original entirely, or shows the summary only and not the source's body.
await seedVersions(suppressed!, { revision: 2, history: [[2, "after", "same"]], bodyMode: "summary", suppressOriginal: true });
await seedVersions(summaryBody!, { revision: 2, history: [[2, "after", "same"]], bodyMode: "summary" });
// The article moved on to revision 3 after the published analysis of revision 2.
await seedVersions(analysisStale!, { revision: 3, history: [[2, "after", "same"]], published: { revision: 3, text: "same" } });
await seedVersions(wrongSource!, { revision: 1, source: SOURCE, history: [[1, "after", "same"]] });
await seedVersions(unlisted!, { revision: 2, history: [[2, "after", "same"]] });
await seedVersions(chineseSource!, { revision: 1, language: "zh", history: [[1, "after", "same"]] });
// Its publication points at another article's analysis.
await seedVersions(foreignAnalysis!, { revision: 2, history: [[2, "after", "same"]] });
await sql`UPDATE publications SET analysis_id = (SELECT max(id) FROM analyses WHERE article_id = ${sequence!.article_id}) WHERE article_id = ${foreignAnalysis!.article_id}`;
const hashOf = (r: typeof dev[number]) => reportVersion(r, "zh")!.textHash;
const elsewhere = devSamples("holdout-r2")[0]!.report.article_id;
const listed = (r: typeof dev[number], revision: number) => ({ id: r.article_id, revision, zhTextHash: hashOf(r) });
const manifest = {
  set: "labels", basis: "本机开发副本 v002_71c_test 的虚构行：当前 publications、articles 与关联 analyses",
  items: [
    listed(sequence!, 7), listed(earlier!, 2), listed(suppressed!, 2), listed(summaryBody!, 2), listed(analysisStale!, 3),
    { id: hashDrift!.article_id, revision: 1, zhTextHash: "0000000000000000" }, listed(wrongSource!, 1), listed(chineseSource!, 1),
    listed(foreignAnalysis!, 2), { id: elsewhere, revision: 1, zhTextHash: "0000000000000000" },
  ],
};

test("a version list must belong to the set, state its basis, and give each id once with a whole revision", () => {
  assert.equal(parseVersionManifest(manifest, "labels").items.length, 10);
  assert.throws(() => parseVersionManifest({ ...manifest, set: "holdout-r2" }, "labels"), /版本清单属于 holdout-r2/);
  assert.throws(() => parseVersionManifest({ ...manifest, basis: " " }, "labels"), /版本依据/);
  assert.throws(() => parseVersionManifest({ ...manifest, items: [...manifest.items, manifest.items[0]] }, "labels"), /重复/);
  for (const revision of [0, 1.5, "2", null]) {
    assert.throws(() => parseVersionManifest({ ...manifest, items: [{ ...manifest.items[0]!, revision }] }, "labels"), /版本号/, String(revision));
  }
  assert.throws(() => parseVersionManifest({ ...manifest, items: [{ ...manifest.items[0]!, zhTextHash: 7 }] }, "labels"), /文本哈希/);
});

test("the export binds listed publication revisions as new dev snapshots and exports only the original the site may show", async () => {
  const ids = [sequence, earlier, suppressed, summaryBody, analysisStale, hashDrift, wrongSource, unlisted, chineseSource, foreignAnalysis].map((r) => r!.article_id);
  const { pairs, checks } = await exportPairs("labels", [...ids, elsewhere], "paired", parseVersionManifest(manifest, "labels"));
  assert.deepEqual(checks.map((c) => c.status), [
    "paired", "version_mismatch", "original_suppressed", "title_only", "projection_stale", "text_drift", "source_mismatch", "no_version",
    "same_language", "projection_stale", "not_allowed",
  ]);
  // Nothing is historical: an analysis from before the set was taken proves no publication revision.
  assert.ok(checks.every((c) => c.provenance === undefined || c.provenance === "new_snapshot"));
  const snapshot = (r: typeof dev[number], revision: number) => ({ revision, textHash: hashOf(r), provenance: "new_snapshot" });
  const at2 = (r: typeof dev[number]) => originalAt(r, 2);
  assert.deepEqual(pairs, { kind: "paired", items: [
    // The Chinese layer at the publication's revision 7, the original at the article's revision 2.
    { id: sequence!.article_id, zh: snapshot(sequence!, 7), original: { title: at2(sequence!).title, summary: at2(sequence!).body, revision: 2 } },
    // A withheld original binds the Chinese version only; a summary-only body leaves the original's title only.
    { id: suppressed!.article_id, zh: snapshot(suppressed!, 2) },
    { id: summaryBody!.article_id, zh: snapshot(summaryBody!, 2), original: { title: at2(summaryBody!).title, summary: null, revision: 2 } },
    { id: chineseSource!.article_id, zh: snapshot(chineseSource!, 1) },
  ] });
  assert.deepEqual(checks[0]!.published, { revision: 7, visibility: "public" });
  assert.equal(checks[0]!.original?.revision, 2);
  assert.equal(checks[2]!.original, undefined);
});

test("bound versions carry through the experiment and the comparison, and real pairs do not make a fixture a measurement", async () => {
  const bound = [sequence, chineseSource, summaryBody].map((r) => r!.article_id);
  const { pairs } = await exportPairs("labels", bound, "paired", parseVersionManifest(manifest, "labels"));
  const reports = confirmedReports("labels", pairs).filter((r) => bound.includes(r.article_id));
  assert.deepEqual(new Map(reports.map((r) => [r.article_id, [r.revision, r.original?.revision ?? null]])), new Map([
    [sequence!.article_id, [7, 2]], [chineseSource!.article_id, [1, null]], [summaryBody!.article_id, [2, 2]],
  ]));
  const service = await stub(() => ({ id: "fake", choices: [{ message: { content: '{"amount": null, "investors": []}' }, finish_reason: "stop" }],
    usage: { prompt_tokens: 10, completion_tokens: 10 } }));
  const route = await modelRoute("structure");
  pointModels(service.url, [route.model, ...(route.fallbackModel ? [route.fallbackModel] : [])]);
  try {
    const archive = await runFieldExperiment(reports, { maxYuan: 1, price: PRICE });
    const given = new Map(archive.items.map((i) => [i.id, [i.versions?.zh?.revision, i.versions?.original?.revision ?? null]]));
    assert.deepEqual(given.get(sequence!.article_id), [7, 2]);
    const result = evaluate("labels", archive, undefined, pairs);
    assert.equal(result.evidence.model, "fixture：只检验机制，不是任何模型的效果");
    assert.equal(result.evidence.bilingual, "2 篇有外文原文层");
    assert.equal(result.evidence.versions, "3 篇是新开发快照，没有历史版本证明，不能用于盲评");
    const only = result.modelOnly as Exclude<typeof result.modelOnly, string>;
    assert.equal(only.versions.zh.matched, 3);
    assert.equal(only.versions.original.matched, 2);
    // Read without the pairs, the samples are back at revision 1: the readings of revisions 7 and 2 are stale.
    const unbound = evaluate("labels", archive).modelOnly as Exclude<typeof result.modelOnly, string>;
    assert.deepEqual([unbound.versions.zh.matched, unbound.versions.zh.stale], [1, 2]);
    // A pairs file whose Chinese version does not match the sample's text is refused, and so is a claimed history.
    const forged = { ...pairs, items: pairs.items.map((i) => i.id === sequence!.article_id ? { ...i, zh: { ...i.zh!, textHash: "0000000000000000" } } : i) };
    assert.throws(() => evaluate("labels", undefined, undefined, forged), /中文版本与样本文字不符/);
    const claimed = { ...pairs, items: pairs.items.map((i) => ({ ...i, zh: { ...i.zh!, provenance: "history" } })) } as unknown as typeof pairs;
    assert.throws(() => evaluate("labels", undefined, undefined, claimed), /中文版本不完整/);
  } finally {
    await service.close();
  }
});
