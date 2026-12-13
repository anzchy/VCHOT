// Issue #71, second part: the offline structured replay. Open dev samples are paired with their original text from a
// local database, a stand-alone experiment step reads them through the paid-request path against a local fake
// service, and the archive it writes is scored by scripts/eval-funding-fields.ts. Nothing here is a model's result.
import { pointModels, stub, Reply } from "../../../tests/setup.ts";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { closeDb, sql } from "@aihot/backend/db";
import { modelRoute } from "@aihot/backend/editorial/models";
import { PROMPT_VERSIONS, STRUCTURE_SYSTEM } from "@aihot/backend/editorial/analyze";
import { reportVersion } from "../backend/evidence.ts";
import { confirmedReports, evaluate } from "../../../scripts/eval-funding-fields.ts";
import {
  EXPERIMENT_PROMPT_VERSION, EXPERIMENT_SYSTEM, assertLocalDatabase, exportPairs, runFieldExperiment, writePrivate,
} from "../../../scripts/funding-structured-replay.ts";

after(closeDb);
// Yuan per million tokens for the fake service's usage; no real tariff.
const PRICE = { input: 1, output: 4 };

const SOURCE = "funding-replay-source";
await sql`INSERT INTO sources (id, name, kind, tier, participation_mode, next_fetch_at)
          VALUES (${SOURCE}, '虚构外文信源', 'rss', 'T2', 'editorial', '2100-01-01')`;

// Five confirmed dev samples with a labelled amount the rules read, seeded under their own ids.
const dev = confirmedReports("labels").filter((r) => evaluate("labels").rows.find((row) => row.id === r.article_id)
  ?.rule.some((e) => e.field === "amount" && e.status === "read")).slice(0, 5);
const [paired, withdrawn, changed, stale, absent] = dev;
const english = (r: typeof dev[number]) => ({ title: `Fictional original of ${r.article_id}`, body: `Fictional body text for ${r.article_id}.` });

async function seed(r: typeof dev[number], opts: { visibility?: string; summary?: string | null; articleRevision?: number; analysedRevision?: number } = {}) {
  const at = r.published_at;
  const { title, body } = english(r);
  await sql`INSERT INTO articles (id, source_id, identity_key, url, title, language, published_at, discovered_at, timeline_at, revision, excerpt, body_text, body_status)
            VALUES (${r.article_id}, ${SOURCE}, ${"replay:" + r.article_id}, ${"https://example.com/replay/" + r.article_id}, ${title}, 'en',
                    ${at}, ${at}, ${at}, ${opts.articleRevision ?? 1}, null, ${body}, 'ok')`;
  const [analysis] = await sql<{ id: string }[]>`
    INSERT INTO analyses (article_id, input_revision, origin, category, title_zh, summary_zh)
    VALUES (${r.article_id}, ${opts.analysedRevision ?? opts.articleRevision ?? 1}, 'rule', 'funding', ${r.title}, ${r.summary}) RETURNING id`;
  await sql`INSERT INTO publications (article_id, analysis_id, revision, visibility, title, original_title, summary, category, source_id, channel, url,
                                      published_at, discovered_at, timeline_at, sort_at)
            VALUES (${r.article_id}, ${analysis!.id}, ${opts.articleRevision ?? 1}, ${opts.visibility ?? "public"}, ${r.title}, ${title},
                    ${opts.summary === undefined ? r.summary : opts.summary}, 'funding', ${SOURCE}, 'news', ${"https://example.com/replay/" + r.article_id},
                    ${at}, ${at}, ${at}, ${at})`;
}
await seed(paired!);
await seed(withdrawn!, { visibility: "withdrawn" });
await seed(changed!, { summary: "与开发样本不同的摘要。" });
await seed(stale!, { articleRevision: 2, analysedRevision: 1 });
// A published article that is not an open dev sample: asked for, never read.
const outsider = { ...paired!, article_id: "replay-outsider", title: "虚构公司完成1亿元A轮融资", summary: null };
await seed(outsider);

test("the export pairs only allowlisted, published, matching dev samples, each layer checked on its own", async () => {
  const { pairs, checks } = await exportPairs("labels", [paired!.article_id, withdrawn!.article_id, changed!.article_id, stale!.article_id,
    absent!.article_id, outsider.article_id], "fixture");
  assert.deepEqual(checks.map((c) => [c.id, c.status]), [
    [paired!.article_id, "paired"], [withdrawn!.article_id, "withdrawn"], [changed!.article_id, "zh_mismatch"],
    [stale!.article_id, "projection_stale"], [absent!.article_id, "not_found"], [outsider.article_id, "not_allowed"],
  ]);
  // The Chinese layer is the dev sample's own version; the original has its own revision and hash.
  const ok = checks[0]!;
  assert.deepEqual(ok.zh, { revision: reportVersion(paired!, "zh")!.revision, textHash: reportVersion(paired!, "zh")!.textHash });
  const { title, body } = english(paired!);
  assert.deepEqual(pairs, { kind: "fixture", items: [{ id: paired!.article_id, original: { title, summary: body, revision: 1 } }] });
  assert.equal(ok.original?.revision, 1);
  assert.equal(ok.language, "en");
  // The pairs go straight into the comparison's --pairs input.
  assert.equal(evaluate("labels", undefined, undefined, pairs).evidence.bilingual, "fixture：1 篇配对只检验通路，不是真实原文");
});

test("the export runs only on a local database and writes outside the repository, readable by its owner only", async () => {
  for (const url of ["postgres://u@db.example.com:5432/vchot", "postgres://u@10.0.0.4/vchot_test", "not a url"]) {
    assert.throws(() => assertLocalDatabase(url), /只在本机数据库上运行/, url);
  }
  assert.doesNotThrow(() => assertLocalDatabase("postgres://u@127.0.0.1:56284/v002_71b_test"));
  await assert.rejects(writePrivate(path.join(import.meta.dirname, "pairs.json"), {}), /不能写进仓库/);
  const dir = await mkdtemp(path.join(os.tmpdir(), "funding-replay-"));
  try {
    const file = path.join(dir, "pairs.json");
    await writePrivate(file, { kind: "fixture", items: [] });
    assert.equal((await stat(file)).mode & 0o777, 0o600);
    assert.deepEqual(JSON.parse(await readFile(file, "utf8")), { kind: "fixture", items: [] });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("the experiment step goes through receipts, archives readings, failures and usage, and scores against the rules", async () => {
  // Its own prompt and output shape: the production structure step is not changed.
  assert.notEqual(EXPERIMENT_PROMPT_VERSION, PROMPT_VERSIONS.structure);
  assert.notEqual(EXPERIMENT_SYSTEM, STRUCTURE_SYSTEM);
  const { pairs } = await exportPairs("labels", [paired!.article_id], "fixture");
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
    const archive = await runFieldExperiment(reports, { kind: "fixture", maxYuan: 1, price: PRICE });
    assert.equal(archive.kind, "fixture");
    const byId = new Map(archive.items.map((i) => [i.id, i]));
    const good = byId.get(paired!.article_id)!;
    assert.deepEqual(good.versions, { zh: { revision: 1, textHash: reportVersion(reports.find((r) => r.article_id === paired!.article_id)!, "zh")!.textHash },
      original: { revision: 1, textHash: reportVersion(reports.find((r) => r.article_id === paired!.article_id)!, "original")!.textHash } });
    assert.deepEqual(good.usage, { input: 900, output: 80 });
    assert.equal(byId.get(withdrawn!.article_id)!.error, "unusable");
    assert.equal(byId.get(withdrawn!.article_id)!.output, undefined);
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

test("calls switched off or a spent budget stop the run, and nothing is called past the cap", async () => {
  const reports = confirmedReports("labels").slice(0, 3);
  const service = await stub(() => new Reply(500, { error: "should not be called" }));
  const route = await modelRoute("structure");
  pointModels(service.url, [route.model, ...(route.fallbackModel ? [route.fallbackModel] : [])]);
  const before = process.env.MODEL_CALLS_ENABLED;
  try {
    process.env.MODEL_CALLS_ENABLED = "false";
    const off = await runFieldExperiment(reports, { kind: "fixture", maxYuan: 1, price: PRICE });
    assert.deepEqual(off.items.map((i) => i.error), ["off", "skipped:off", "skipped:off"]);
    process.env.MODEL_CALLS_ENABLED = before;
    // No room left under the cap: no request is sent at all.
    const capped = await runFieldExperiment(reports, { kind: "fixture", maxYuan: 0, price: PRICE });
    assert.deepEqual(capped.items.map((i) => i.error), ["skipped:budget", "skipped:budget", "skipped:budget"]);
    assert.equal(service.hits(), 0);
    // An archive of failures only is no measurement.
    assert.equal(evaluate("labels", off).evidence.model, "缺证：归档里没有与样本版本相符的读数");
    // The cap cannot exceed the site's monthly model budget.
    await assert.rejects(runFieldExperiment(reports, { kind: "fixture", maxYuan: 101, price: PRICE }), /不能超过每月模型预算/);
    // Without a tariff for the model the cap cannot be kept, so nothing runs.
    await assert.rejects(runFieldExperiment(reports, { kind: "fixture", maxYuan: 1 }), /没有这个模型的价格/);
    assert.equal(service.hits(), 0);
  } finally {
    process.env.MODEL_CALLS_ENABLED = before;
    await service.close();
  }
});
