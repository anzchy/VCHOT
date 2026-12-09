// The funding-round rule prototype (issue #18) is measured by scripts/eval-funding.ts against the labelled samples in
// tests/fixtures/funding/. These checks hold what step 0 promises for later rule changes: on the development split
// the hard gates of docs/funding-rules.md still pass with their minimum denominators, the table does not depend on
// the order the reports come in (A / AB / ABC / BC) and compares company names only by equality, the single-report
// rules keep and drop what the parse cases say, and the frozen sets are not run by accident.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";

const exec = promisify(execFile);
const script = path.join(import.meta.dirname, "..", "scripts", "eval-funding.ts");
const run = async (...args: string[]) => JSON.parse((await exec(process.execPath, [script, ...args, "--json"])).stdout);

// Exercise the CLI with fictional input, without replacing or consuming a real evaluation set.
async function runFixture(file: string, data: object, ...args: string[]): Promise<string> {
  const temp = await mkdtemp(path.join(os.tmpdir(), "funding-eval-"));
  try {
    const scripts = path.join(temp, "scripts");
    const fixtures = path.join(temp, "tests", "fixtures", "funding");
    await mkdir(scripts);
    await mkdir(fixtures, { recursive: true });
    await symlink(path.join(import.meta.dirname, "..", "node_modules"), path.join(temp, "node_modules"), "junction");
    for (const name of ["eval-funding.ts", "funding-prototype.ts"]) {
      await copyFile(path.join(path.dirname(script), name), path.join(scripts, name));
    }
    await writeFile(path.join(fixtures, file), JSON.stringify(data));
    return (await exec(process.execPath, [path.join(scripts, "eval-funding.ts"), ...args])).stdout;
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

const report = (id: string, title: string, round: string, company = "澄岭", label = "未标注", amount: string | null = null) => ({
  id, title, summary: "", source: { id, name: id }, publishedAt: "2026-12-01T09:00:00+08:00",
  gold: { round, company, label, kind: "confirmed", amount },
});

test("the development split passes the hard gates with their minimum denominators", async () => {
  const dev = await run("--set", "dev");
  assert.equal(dev.reports, 40);
  assert.equal(dev.kindErrors.n, 0);
  assert.equal(dev.grouping.wrongMerges.verdict, "通过", dev.grouping.wrongMergeRows.join("; "));
  assert.ok(dev.grouping.wrongMerges.d >= 10, "the split still contains ten merges to judge");
  for (const field of ["company", "label", "amount", "investors"]) assert.equal(dev.precision[field].verdict, "通过", field);
});

test("too few samples is never a pass", async () => {
  const old = await run("--set", "holdout-r1");
  assert.equal(old.grouping.wrongMerges.n, 0);
  assert.ok(old.grouping.wrongMerges.d < 10);
  assert.equal(old.grouping.wrongMerges.verdict, "样本不足");
  const roundups = await run("--set", "roundups-r1");
  assert.equal(roundups.roundupsInConfirmedRows.n, 0);
  assert.equal(roundups.roundupsInConfirmedRows.verdict, "样本不足", "17 roundups are under the minimum of 20");
});

test("rows do not depend on input order, two anchors make a report abstain, and names match only when equal", async () => {
  const order = await run("--set", "order");
  for (const c of order.cases) {
    assert.ok(c.stable, `${c.name}: rows change with input order`);
    assert.deepEqual(c.rows, c.expect, c.name);
  }
  assert.ok(order.snapshotStable, "the snapshot table changes when its reports are shuffled");
});

test("single-report rules keep and drop what the parse cases say", async () => {
  const cases = await run("--set", "cases");
  assert.ok(cases.cases >= 30);
  assert.deepEqual(cases.failed, []);
});

test("a rumour is paired only with its own deal's confirmation", async () => {
  const history = await run("--set", "history");
  for (const c of history.checks) assert.equal(c.absorbedWrong, 0, `rumourDays ${c.rumourDays}`);
  assert.ok(!history.rumourToConfirmDays.some((x: string) => x.endsWith(" Harvey")), "Harvey's unconfirmed rumour has no pair");
});

test("the frozen sets refuse to run without --final", async () => {
  for (const set of ["holdout-r3", "rumours-r3", "negatives-r3", "roundups-r3"]) {
    await assert.rejects(exec(process.execPath, [script, "--set", set]), (error: { code?: number; stderr?: string }) => error.code === 2 && /frozen evaluation/.test(error.stderr ?? ""));
  }
});

test("A gold cluster needs two members with built rows to judge splits", async () => {
  const items = Array.from({ length: 10 }, (_, i) => [
    report(`c${i}`, `澄岭${i}完成A轮融资`, `round${i}`, `澄岭${i}`, "A"),
    report(`m${i}`, `澄岭${i}`, `round${i}`, `澄岭${i}`, "A"),
  ]).flat();
  const out = JSON.parse(await runFixture("holdout-r2.json", { items }, "--set", "holdout-r2", "--final", "--json"));
  assert.equal(out.grouping.misSplit.verdict, "样本不足");
  assert.equal(out.grouping.misSplit.d, 0);
  assert.equal(out.grouping.splits.length, 10);
});

test("A confirmation before a rumour is outside the calibration window", async () => {
  const event = (date: string, kind: string, deal: string) =>
    ({ date, kind, deal, round: "A", title: kind === "rumour" ? "澄岭洽谈A轮融资" : "澄岭完成A轮融资", source: "示例快讯" });
  const data = { companies: [{ company: "澄岭", events: [
    event("2026-01-01", "confirmed", "first"),
    event("2026-01-02", "rumour", "first"),
    event("2026-01-05", "rumour", "next"),
    event("2026-01-05", "confirmed", "next"),
  ] }] };
  const out = JSON.parse(await runFixture("history.json", data, "--set", "history", "--json"));
  assert.equal(out.windows[2].rumourConfirmedWithin.n, 1);
  assert.equal(out.windows[2].rumourConfirmedWithin.d, 2);
});

test("A mixed confirmation row cannot score as the rumour's own deal", async () => {
  const data = { companies: [{ company: "澄岭", events: [
    { date: "2026-01-01", kind: "rumour", deal: "first", title: "澄岭洽谈A轮融资", source: "示例快讯" },
    { date: "2026-01-02", kind: "confirmed", deal: "first", title: "澄岭完成A轮融资", source: "示例快讯" },
    { date: "2026-01-05", kind: "confirmed", deal: "next", title: "澄岭完成A轮融资", source: "示例日报" },
  ] }] };
  const out = JSON.parse(await runFixture("history.json", data, "--set", "history", "--json"));
  assert.equal(out.checks[1].absorbedRight, 0);
  assert.equal(out.checks[1].absorbedWrong, 1);
});

test("Evaluate 美金 and 美元 as the same disclosed amount", async () => {
  const items = [report("usd", "澄岭完成5亿美金A轮融资", "usd", "澄岭", "A", "5亿美金"),
    report("eur", "澄岭完成5亿美元B轮融资", "eur", "澄岭", "B", "5亿欧元")];
  const out = JSON.parse(await runFixture("holdout-r2.json", { items }, "--set", "holdout-r2", "--final", "--json"));
  assert.equal(out.precision.amount.n, 1);
  assert.equal(out.precision.amount.d, 2);
});

test("An observed wrong merge fails even below the minimum", async () => {
  const items = [
    report("a", "澄岭完成新一轮融资", "first"),
    report("b", "澄岭完成新一轮融资", "second"),
  ];
  const out = JSON.parse(await runFixture("holdout-r2.json", { items }, "--set", "holdout-r2", "--final", "--json"));
  assert.equal(out.grouping.wrongMerges.d, 1);
  assert.equal(out.grouping.wrongMerges.n, 1);
  assert.equal(out.grouping.wrongMerges.verdict, "失败");
});

test("Final output includes correct and incorrect reports in both formats", async () => {
  const items = [
    report("right", "澄岭完成A轮融资", "a", "澄岭", "A"),
    report("wrong", "云峰完成B轮融资", "b", "云峰", "C"),
  ];
  for (const format of [[], ["--json"]]) {
    const out = JSON.parse(await runFixture("holdout-r2.json", { items }, "--set", "holdout-r2", "--final", ...format));
    assert.deepEqual(out.detail.map((entry: { id: string }) => entry.id), ["right", "wrong"]);
    assert.equal(out.detail[0].called.label, "A");
    assert.equal(out.detail[1].called.label, "B");
    assert.equal(out.detail[1].gold.label, "C");
  }
  for (const [set, gold] of [["rumours-r2", "confirmed"], ["negatives-r2", "control"], ["roundups-r2", "single"]]) {
    const item = { ...items[0], source: "示例快讯", gold, company: "澄岭" };
    const out = JSON.parse(await runFixture(`${set}.json`, { items: [item] }, "--set", set, "--final", "--json"));
    assert.equal(out.detail[0].id, "right");
  }
});

test("A planned B round does not link to an unrelated A confirmation", async () => {
  const data = { companies: [{ company: "澄岭", events: [
    { date: "2026-01-01", kind: "rumour", deal: "b", title: "澄岭拟完成B轮融资", source: "示例快讯" },
    { date: "2026-01-02", kind: "confirmed", deal: "a", title: "澄岭完成A轮融资", source: "示例日报" },
  ] }] };
  const out = JSON.parse(await runFixture("history.json", data, "--set", "history", "--json"));
  assert.deepEqual(out.checks[1], { rumourDays: 60, absorbedRight: 0, absorbedWrong: 0, notAbsorbed: 1 });
});

test("Final output identifies the members of correctly merged rounds", async () => {
  const items = [
    report("a", "澄岭完成A轮融资", "first", "澄岭", "A"),
    report("b", "澄岭完成A轮融资", "first", "澄岭", "A"),
    report("c", "澄岭完成B轮融资", "second", "澄岭", "B"),
  ];
  const out = JSON.parse(await runFixture("holdout-r2.json", { items }, "--set", "holdout-r2", "--final", "--json"));
  assert.equal(out.grouping.wrongMerges.n, 0);
  assert.deepEqual(out.grouping.mergedRows, [{ company: "澄岭", label: "A", members: ["a", "b"] }]);
});

test("the archived rumours include the proposed DeepSeek raise", async () => {
  const out = await run("--set", "rumours-r1");
  assert.equal(out.rumourRecall.n, 33);
  assert.equal(out.rumourRecall.d, 33);
});

const engine = path.join(path.dirname(script), "eval-funding-engine.ts");

async function runEngineFile(input: string, ...args: string[]) {
  const { stdout: head } = await exec("git", ["rev-parse", "HEAD"], { cwd: path.dirname(script) });
  return JSON.parse((await exec(process.execPath, [engine, "--candidate", head.trim(), "--input", input, ...args])).stdout);
}

async function runEngine(items: object[], ...args: string[]) {
  const temp = await mkdtemp(path.join(os.tmpdir(), "funding-engine-"));
  try {
    const input = path.join(temp, "input.json");
    await writeFile(input, JSON.stringify({ items }));
    return await runEngineFile(input, ...args);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

test("production evaluation preflight checks gold denominators and refuses invalid evidence", async () => {
  const item = report("a", "澄岭完成1亿元A轮融资", "a", "澄岭", "A", "1亿元");
  const result = await runEngine([item], "--suite", "holdout", "--validate-only");
  assert.match(result.evidence.input.sha256, /^[a-f0-9]{64}$/);
  assert.equal(result.coverage.amount, 1);
  assert.equal(result.coverage.investors, 0);
  assert.equal(result.coverage.missingInvestors, 1);
  assert.equal(result.verdict, "样本不足");
  assert.equal(result.detail, undefined);
  await assert.rejects(runEngine([item, item], "--suite", "holdout", "--validate-only"), /重复 ID/);
  await assert.rejects(runEngine([{ ...item, source: { id: "x" } }], "--suite", "holdout", "--validate-only"), /source.name/);
  await assert.rejects(runEngine([{ ...item, gold: { ...item.gold, investors: "北沐资本" } }], "--suite", "holdout", "--validate-only"), /gold.investors/);
  await assert.rejects(runEngine([{ ...item, gold: { kind: "roundup" } }], "--suite", "rumours", "--validate-only"), /样本类型/);
});

test("production evaluation separates singleton precision from the merged row and audits wrong merges", async () => {
  const first = { ...report("p1", "澄岭科技完成A轮融资", "round-1", "澄岭科技", "A", null),
    gold: { kind: "confirmed", round: "round-1", company: "澄岭科技", label: "A", amount: null, investors: [] } };
  const later = { ...report("p2", "澄岭科技完成1亿元A轮融资", "round-2", "澄岭科技", "A", "1亿元"),
    publishedAt: "2026-12-02T09:00:00+08:00", summary: "本轮由北沐资本领投。",
    gold: { kind: "confirmed", round: "round-2", company: "澄岭科技", label: "A", amount: "1亿元",
      investors: ["北沐资本", "南屿资本"] } };
  const result = await runEngine([first, later], "--suite", "holdout");
  assert.equal(result.mode, "evaluation");
  assert.equal(result.precision.amount.n, 1);
  assert.equal(result.precision.amount.d, 1);
  assert.equal(result.precision.amount.verdict, "样本不足");
  assert.deepEqual([result.investorRecall.n, result.investorRecall.d], [1, 2]);
  assert.equal(result.detail[0].called.amount, null);
  assert.equal(result.detail[0].confirmedRowId, "p1");
  assert.equal(result.confirmedRows[0].amount.text, "1亿元");
  assert.equal(result.confirmedRows[0].mergeKey, "A");
  assert.deepEqual(result.confirmedRows[0].members.map((m: { id: string }) => m.id), ["p1", "p2"]);
  assert.deepEqual(result.confirmedRows[0].amountReports, [{ articleId: "p2", amount: "1亿元", publisher: "p2" }]);
  assert.deepEqual(result.grouping.wrongMergeRows.map((r: { id: string }) => r.id), ["p1"]);
  assert.equal(result.grouping.wrongMerges.verdict, "失败");

  const audit = await runEngine([first, { ...later, gold: undefined }], "--suite", "audit");
  assert.equal(audit.grouping.wrongMerges.d, 1);
  assert.equal(audit.grouping.wrongMerges.verdict, "样本不足");
  assert.deepEqual(audit.grouping.unauditedMergeRows[0].missing, ["p2"]);
});

test("production evaluation follows actual rumour links and scores exclusion controls", async () => {
  const first = { ...report("r1", "青屿智造拟完成B轮融资", "B", "青屿智造", "B"),
    gold: { kind: "rumour", pair: "own" } };
  const confuser = { ...report("r2", "石湾智造拟完成B轮融资", "other", "石湾智造", "B"),
    gold: { kind: "negative", trap: "fictional false positive" } };
  const control = { ...report("r3", "青屿智造完成B轮融资", "B", "青屿智造", "B"),
    publishedAt: "2026-12-03T09:00:00+08:00", gold: { kind: "confirmed", pair: "own" } };
  const result = await runEngine([first, confuser, control], "--suite", "rumours");
  assert.equal(result.rumourRows.find((row: { id: string }) => row.id === "r1").confirmationArticleId, "r3");
  assert.deepEqual([result.classification.falseRumours.n, result.classification.falseRumours.d], [1, 2]);
  assert.equal(result.classification.falseRumours.verdict, "失败");
  assert.equal(result.classification.pairsAbsorbedInsideWindow.n, 1);
  assert.equal(result.detail.find((row: { id: string }) => row.id === "r2").called.kind, "rumour");

  for (const [suite, kind, key] of [
    ["negatives", "negative", "negativesInConfirmedRows"], ["roundups", "roundup", "roundupsInConfirmedRows"],
  ] as const) {
    const wrong = { ...control, gold: { kind } };
    const score = await runEngine([wrong], "--suite", suite);
    assert.equal(score.classification[key].verdict, "失败");
    assert.equal(score.detail[0].confirmedRowId, "r3");
  }
});

test("production evaluation protects the pinned input and reserved output path", async () => {
  const item = report("a", "澄岭完成1亿元A轮融资", "a", "澄岭", "A", "1亿元");
  const temp = await mkdtemp(path.join(os.tmpdir(), "funding-output-"));
  try {
    const output = path.join(temp, "report.json");
    await assert.rejects(runEngine([item], "--suite", "holdout", "--validate-only", "--input-sha256", "0".repeat(64)), /SHA-256 不匹配/);
    const preflight = await runEngine([item], "--suite", "holdout", "--validate-only");
    // A final command pointing at existing evidence must stop before attempting to read or score another input.
    await writeFile(output, "reserved evidence");
    await assert.rejects(runEngine([item], "--suite", "holdout", "--final", "--output", output,
      "--input-sha256", preflight.evidence.input.sha256), /报告已存在/);
    assert.equal(await readFile(output, "utf8"), "reserved evidence");
    await assert.rejects(runEngine([item], "--suite", "holdout", "--candidate", "0".repeat(40)), /当前工作树的完整 HEAD SHA/);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test("production evaluation compares equivalent amount spelling and keeps the last disclosed round", async () => {
  const item = { ...report("multi", "澄岭科技连续完成A轮及B轮融资", "b", "澄岭科技", "B", "1亿元"),
    summary: "两轮合计3亿元。B轮融资金额为1亿元人民币，由北沐资本领投。" };
  const foreign = report("foreign", "石湾科技完成1亿美元B轮融资", "usd", "石湾科技", "B", "1亿欧元");
  const result = await runEngine([item, foreign], "--suite", "holdout");
  assert.deepEqual([result.precision.amount.n, result.precision.amount.d], [1, 2]);
  const row = result.confirmedRows.find((entry: { id: string }) => entry.id === "multi");
  assert.equal(row.mergeKey, "B");
  assert.equal(row.amount.currency, "人民币");
  assert.equal(result.detail[0].called.label, "B");
  assert.equal(result.detail[0].called.amount, "1亿元人民币");
});

function evaluationControls() {
  return Array.from({ length: 20 }, (_, i) => {
    const company = `澄岭科技${String(Math.floor(i / 2)).padStart(2, "0")}`;
    const item = report(`ctl-${i}`, `${company}完成1亿元A轮融资`, `deal-${company}`, company, "A", "1亿元");
    return { ...item, summary: "由北沐资本领投。", gold: { ...item.gold, investors: ["北沐资本"] } };
  });
}

test("production evaluation preserves insufficient preflight evidence in its report", async () => {
  const controls = evaluationControls();
  const roundups = Array.from({ length: 20 }, (_, i) => ({
    ...report(`list-${i}`, "本周融资汇总：龙石光电等多家公司获投", ""),
    gold: { kind: "roundup" },
  }));
  const incomplete = [...roundups, ...controls.map((item) => ({ ...item, gold: { ...item.gold, company: undefined } }))];
  const preflight = await runEngine(incomplete, "--suite", "roundups", "--validate-only");
  assert.equal(preflight.verdict, "样本不足");
  assert.deepEqual(preflight.short, [{ key: "company", n: 0, min: 20 }]);
  const score = await runEngine(incomplete, "--suite", "roundups");
  assert.equal(score.classification.roundupsInConfirmedRows.n, 0);
  assert.equal(score.verdict, "样本不足");
  const complete = await runEngine([...roundups, ...controls], "--suite", "roundups");
  assert.equal(complete.classification.singleKeptWithItsCompany.n, 20);
  assert.equal(complete.verdict, "通过");
});

test("production evaluation refuses incomplete required gold even for a skipped report", async () => {
  const controls = evaluationControls();
  const skipped = report("skipped", "白汀光电", "skipped", "白汀光电", "未标注");
  for (const key of ["round", "company"] as const) {
    const missing = { ...skipped, gold: { ...skipped.gold, [key]: undefined } };
    const score = await runEngine([...controls, missing], "--suite", "holdout");
    assert.equal(score.detail.at(-1).confirmedRowId, null);
    assert.equal(score.precision.company.n, 20);
    assert.equal(score.verdict, "样本不足", key);
  }
  const complete = await runEngine(controls, "--suite", "holdout");
  assert.equal(complete.verdict, "通过");
});

test("production evaluation fails on observed zero-tolerance errors outside their dedicated suites", async () => {
  const controls = evaluationControls();
  const negative = { ...controls[0], id: "bad", title: "石汀光电完成1亿元A轮融资", gold: { kind: "negative" } };
  const cases = [
    { suite: "holdout", items: [...controls, negative], key: "negativesInConfirmedRows", preflight: "结构验证通过" },
    { suite: "holdout", items: [negative], key: "negativesInConfirmedRows", preflight: "样本不足" },
    { suite: "holdout", items: [{ ...negative, title: "石汀光电拟完成A轮融资" }],
      key: "falseRumours", preflight: "样本不足" },
    { suite: "holdout", items: [{ ...negative, gold: { kind: "roundup" } }],
      key: "roundupsInConfirmedRows", preflight: "样本不足" },
  ];
  for (const { suite, items, key, preflight } of cases) {
    const unlabelled = { ...report("unknown", "白汀光电", ""), gold: undefined };
    const input = preflight === "样本不足" ? [...items, unlabelled] : items;
    const result = await runEngine(input, "--suite", suite);
    assert.equal(result.preflightVerdict, preflight);
    assert.equal(result.classification[key].n, 1, key);
    assert.equal(result.verdict, "失败", key);
  }

  const wrong = [{ ...controls[0] }, { ...controls[1], gold: { ...controls[1].gold, round: "another-deal" } }];
  const result = await runEngine(wrong, "--suite", "rumours");
  assert.equal(result.preflightVerdict, "样本不足");
  assert.equal(result.grouping.wrongMerges.n, 1);
  assert.equal(result.verdict, "失败");
});

test("production evaluation applies the ten-merge minimum to holdout but not development", async () => {
  const independent = evaluationControls().map((item, i) => i % 2 ? {
    ...item,
    publishedAt: "2027-01-10T09:00:00+08:00",
    gold: { ...item.gold, round: `other-${i}` },
  } : item);
  const dev = await runEngine(independent, "--suite", "dev");
  assert.equal(dev.grouping.wrongMerges.d, 0);
  assert.equal(dev.precision.company.n, 20);
  assert.equal(dev.preflightVerdict, "结构验证通过");
  assert.equal(dev.verdict, "通过");
  const holdout = await runEngine(independent, "--suite", "holdout");
  assert.equal(holdout.grouping.wrongMerges.d, 0);
  assert.equal(holdout.verdict, "样本不足");
});

test("production evaluation identifies only the pinned historical audit evidence", async () => {
  const custom = await runEngine(evaluationControls(), "--suite", "audit");
  assert.equal(custom.grouping.wrongMerges.d, 10);
  assert.equal(custom.verdict, "通过");
  assert.equal(custom.auditScope, "custom");

  const fixtures = path.join(import.meta.dirname, "fixtures", "funding");
  const input = path.join(fixtures, "snapshot-2026-12-06.json");
  const labels = path.join(fixtures, "labels.json");
  const historical = await runEngineFile(input, "--suite", "audit", "--labels", labels);
  assert.equal(historical.reports, 122);
  assert.equal(historical.grouping.wrongMerges.d, 26);
  assert.equal(historical.auditScope, "historical-122");

  const temp = await mkdtemp(path.join(os.tmpdir(), "funding-audit-"));
  try {
    const altered = path.join(temp, "labels.json");
    await writeFile(altered, (await readFile(labels, "utf8")) + "\n");
    const preflight = await runEngineFile(input, "--suite", "audit", "--labels", altered, "--validate-only");
    assert.equal(preflight.coverage.reports, 122);
    assert.equal(preflight.auditScope, "custom");
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test("production evaluation gates on actual merged rows and keeps warning removal separate", async () => {
  const controls = evaluationControls();
  const items = controls.map((item, index) => index < 18 ? item : {
    ...item,
    title: controls[0].title,
    publishedAt: "2027-01-10T09:00:00+08:00",
    gold: controls[0].gold,
  });
  const singleton = report("single", "白汀光电完成1亿元A轮融资", "single", "白汀光电", "A", "1亿元");
  const enough = [...items, { ...singleton, summary: controls[0].summary,
    gold: { ...singleton.gold, investors: ["北沐资本"] } }];
  const tooFew = enough.map((item, index) => index < 18 ? item : { ...item, publishedAt: controls[0].publishedAt });

  for (const suite of ["holdout", "audit"]) {
    const result = await runEngine(enough, "--suite", suite);
    assert.equal(result.coverage.multiRounds, 9);
    assert.equal(result.grouping.ruleInternalSplit.n, 1);
    assert.deepEqual([result.grouping.wrongMerges.n, result.grouping.wrongMerges.d], [0, 10]);
    assert.equal(result.verdict, "通过", suite);
    if (suite === "holdout") {
      assert.equal(result.warningRemoval.recall.verdict, "通过");
      assert.equal(result.warningRemoval.misSplit.d, 9);
      assert.equal(result.warningRemoval.misSplit.verdict, "样本不足");
    } else {
      assert.equal(result.auditScope, "custom");
      assert.equal(result.warningRemoval, null);
    }
    const short = await runEngine(tooFew, "--suite", suite);
    assert.equal(short.preflightVerdict, "结构验证通过");
    assert.deepEqual([short.grouping.wrongMerges.n, short.grouping.wrongMerges.d], [0, 9]);
    assert.equal(short.verdict, "样本不足", suite);
  }
});

test("production evaluation counts reads against explicit empty gold in field precision", async () => {
  const controls = evaluationControls();
  const absent = controls.map((item, index) => index < 14 ? item : {
    ...item,
    title: item.title.replace("1亿元", ""),
    summary: "",
    gold: { ...item.gold, amount: null, investors: [] },
  });
  const withWrongRead = absent.map((item, index) => index === 14 ? {
    ...item, title: controls[index].title, summary: controls[index].summary,
  } : item);
  for (const suite of ["dev", "holdout"]) {
    const result = await runEngine(withWrongRead, "--suite", suite);
    for (const field of ["amount", "investors"]) {
      const score = result.precision[field];
      assert.deepEqual([score.n, score.d, score.unevaluable], [14, 15, 0]);
      assert.equal(score.verdict, "通过");
    }
    assert.equal(result.verdict, "通过", suite);
    const short = await runEngine(absent, "--suite", suite);
    for (const field of ["amount", "investors"]) {
      assert.equal(short.precision[field].d, 14);
      assert.equal(short.precision[field].verdict, "样本不足");
    }
    assert.equal(short.preflightVerdict, "结构验证通过");
    assert.equal(short.verdict, "样本不足");
  }

  const missing = withWrongRead.map((item, index) => index === 14 ? {
    ...item, gold: { ...item.gold, amount: undefined, investors: undefined },
  } : item);
  const unknown = await runEngine(missing, "--suite", "holdout");
  assert.equal(unknown.precision.amount.unevaluable, 1);
  assert.equal(unknown.precision.investors.unevaluable, 1);
  assert.equal(unknown.verdict, "样本不足");
});

test("production evaluation checks for required field labels independent of candidate reads", async () => {
  const controls = evaluationControls();
  const extra = { ...report("no-read", "白汀光电", "no-read", "白汀光电", "未标注"),
    gold: { kind: "confirmed", round: "no-read", company: "白汀光电", label: "未标注", amount: null, investors: [] } };
  assert.equal((await runEngine([...controls, extra], "--suite", "holdout")).verdict, "通过");
  for (const key of ["amount", "investors", "label"] as const) {
    const missing = { ...extra, gold: { ...extra.gold, [key]: undefined } };
    const pre = await runEngine([...controls, missing], "--suite", "holdout", "--validate-only");
    assert.equal(pre.verdict, "样本不足", key);
    const result = await runEngine([...controls, missing], "--suite", "holdout");
    assert.equal(result.precision.amount.d, 20);
    assert.equal(result.precision.investors.d, 20);
    assert.equal(result.verdict, "样本不足", key);
  }
  const bad = controls.map((item, index) => index < 3 ? { ...item, gold: { ...item.gold, amount: "3亿元" } } : item);
  const failed = await runEngine([...bad, { ...extra, gold: { ...extra.gold, label: undefined } }], "--suite", "holdout");
  assert.equal(failed.preflightVerdict, "样本不足");
  assert.deepEqual([failed.precision.amount.n, failed.precision.amount.d], [17, 20]);
  assert.equal(failed.verdict, "失败");
});
