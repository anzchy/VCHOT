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
import { confirmedReports, evaluate } from "../../../scripts/eval-funding-fields.ts";
import {
  EXPERIMENT_PROMPT_VERSION, EXPERIMENT_SYSTEM, assertLocalDatabase, devSamples, experimentInput, exportPairs, pairWith,
  runFieldExperiment, worstCaseYuan, writePrivate,
} from "../../../scripts/funding-structured-replay.ts";

after(closeDb);
// Yuan per million tokens for the fake service's usage; no real tariff.
const PRICE = { input: 1, output: 4 };

const SOURCE = "funding-replay-source";
await sql`INSERT INTO sources (id, name, kind, tier, participation_mode, next_fetch_at)
          VALUES (${SOURCE}, '虚构外文信源', 'rss', 'T2', 'editorial', '2100-01-01')`;

// The dev fixtures record no revision for their Chinese text, so none of them can be bound to a published version.
// These tests stand in samples that do record one (revision 1), under the dev samples' own ids.
const trusted = devSamples("labels").map((s) => ({ ...s, revision: 1 }));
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
  await sql`INSERT INTO publications (article_id, analysis_id, revision, visibility, title, original_title, summary, category, source_id, channel, url,
                                      published_at, discovered_at, timeline_at, sort_at)
            VALUES (${r.article_id}, ${analysis!.id}, ${opts.publishedRevision ?? articleRevision}, ${opts.visibility ?? "public"}, ${r.title}, ${title},
                    ${opts.summary === undefined ? r.summary : opts.summary}, 'funding', ${SOURCE}, 'news', ${"https://example.com/replay/" + r.article_id},
                    ${at}, ${at}, ${at}, ${at})`;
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
  assert.deepEqual(pairs, { kind: "fixture", items: [{ id: paired!.article_id, original: { title, summary: body, revision: 1 } }] });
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
  assert.deepEqual(pairs, { kind: "paired", items: [] });
  assert.equal(evaluate("labels", undefined, undefined, pairs).evidence.bilingual, "缺证：样本没有外文原文层");
});

test("the export runs only on a local database and writes new files outside the repository, readable by its owner only", async () => {
  for (const url of ["postgres://u@db.example.com:5432/vchot", "postgres://u@10.0.0.4/vchot_test", "not a url"]) {
    assert.throws(() => assertLocalDatabase(url), /只在本机数据库上运行/, url);
  }
  assert.doesNotThrow(() => assertLocalDatabase("postgres://u@127.0.0.1:56284/v002_71b_test"));
  await assert.rejects(writePrivate(path.join(import.meta.dirname, "pairs.json"), {}), /不能写进仓库/);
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
