// Field evidence (#71): every reading is bound to the report version it came from, empty fields keep their
// reason, and a model reading survives only with words copied from the report. Model outputs below are
// hand-written fixtures that exercise the validator; they are not results of any model.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { isCurrent, modelEvidence, resolveField, ruleEvidence, type FieldEvidence, type LayeredReport } from "../backend/evidence.ts";

let next = 0;
const report = (title: string, summary: string | null = null, extra: Partial<LayeredReport> = {}): LayeredReport => ({
  article_id: `evidence-${next++}`, revision: 1, title, summary, published_at: new Date("2026-12-01T02:00:00Z"),
  discovered_at: new Date("2026-12-01T02:00:00Z"), date_only: false, tags: [], composite: false, ...extra,
});
const of = <F extends FieldEvidence["field"]>(list: FieldEvidence[], field: F) =>
  list.filter((e): e is Extract<FieldEvidence, { field: F }> => e.field === field);
const names = (list: FieldEvidence[]) => of(list, "investor").filter((e) => e.status === "read").map((e) => e.value);

test("百人计划: the amount after a quoted name with 计划 is read, with its quote and report version", () => {
  // The production report (Koocool) that showed an empty amount; its wording is a revealed regression sample.
  const r = report("地平线世界模型负责人尹炜创业公司“百人计划”完成超亿元天使轮融资",
    "地平线世界模型负责人尹炜创业的具身智能公司“百人计划”完成超亿元天使轮融资，投资方包括禾赛科技、红杉中国、线性资本、阳光电源产业基金仁发投资、华测导航、地平线和小米战投。公司位于南京，所属行业为人工智能。");
  const readings = ruleEvidence(r);
  const [amount] = of(readings, "amount");
  assert.equal(amount?.status, "read");
  assert.deepEqual(amount?.value, { text: "超亿元", currency: "人民币", tier: "approximate", value: null });
  assert.equal(amount?.quote?.source, "title");
  assert.ok(amount?.quote?.text.includes("超亿元"));
  assert.equal(amount?.method, "rule");
  assert.deepEqual([amount?.version.articleId, amount?.version.revision, amount?.version.layer], [r.article_id, 1, "zh"]);
  assert.match(amount!.version.textHash, /^[0-9a-f]{16}$/);
  // A compound institution name stays whole; a 投资方包括 list gives no lead or follow role.
  assert.deepEqual(names(readings), ["禾赛科技", "红杉中国", "线性资本", "阳光电源产业基金仁发投资", "华测导航", "地平线", "小米战投"]
    .map((name) => ({ name, role: "participant" })));
  assert.deepEqual(of(readings, "round").map((e) => e.value), [{ text: "天使轮", key: "天使", raw: "天使轮" }]);
});

test("a reading belongs to one report version; a changed text or revision drops it", () => {
  const r = report("澄岭科技完成1亿元A轮融资");
  const readings = ruleEvidence(r);
  assert.ok(readings.every((e) => isCurrent(e, r)));
  const edited = { ...r, title: "澄岭科技完成2亿元A轮融资" };
  const revised = { ...r, revision: 2 };
  assert.ok(readings.every((e) => !isCurrent(e, edited) && !isCurrent(e, revised)));
  const stale = resolveField("amount", readings, edited);
  assert.deepEqual([stale.status, stale.value, stale.reason], ["unread", null, "没读出"]);
});

test("an empty field says why: not disclosed, not read, or no investors named", () => {
  const undisclosed = ruleEvidence(report("澄岭科技完成A轮融资", "澄岭科技完成A轮融资，金额未披露，投资方未披露。"));
  const [amount] = of(undisclosed, "amount");
  assert.deepEqual([amount?.status, amount?.value, amount?.reason, amount?.quote?.text], ["undisclosed", null, "未披露", "金额未披露"]);
  assert.deepEqual(of(undisclosed, "investor").map((e) => [e.status, e.reason]), [["undisclosed", "未披露"]]);
  const silent = ruleEvidence(report("澄岭科技完成A轮融资"));
  assert.deepEqual(of(silent, "amount").map((e) => [e.status, e.reason, e.quote]), [["unread", "没读出", null]]);
  assert.deepEqual(of(silent, "investor").map((e) => [e.status, e.reason]), [["unread", "没读出"]]);
  // Labelled fields and a list row's cell after the round say the same.
  for (const summary of ["耀速科技 加速平台 轮次 战略融资 金额 未披露 投资方 松湾资本", "澄岭科技 中国 | 生物医药 | B轮 | 未披露 | 未披露 | 松湾资本"]) {
    assert.deepEqual(of(ruleEvidence(report("澄岭科技完成B轮融资", summary)), "amount").map((e) => e.status), ["undisclosed"], summary);
  }
  // The round as the report wrote it is kept beside the shown label; a report naming no stage has no round.
  assert.deepEqual(of(ruleEvidence(report("澄岭科技完成 2 亿元 B 轮融资")), "round").map((e) => e.value), [{ text: "B轮", key: "B", raw: "B 轮" }]);
  assert.deepEqual(of(ruleEvidence(report("澄岭芯获10亿元战略投资")), "round").map((e) => e.value), [{ text: "战略融资", key: "战略", raw: "战略投资" }]);
  assert.deepEqual(of(ruleEvidence(report("澄岭科技完成数千万元首轮融资")), "round").map((e) => [e.status, e.reason]), [["unread", "没读出：原文没写阶段"]]);
  // A rumour builds no round, so there are no field readings to show.
  assert.deepEqual(ruleEvidence(report("澄岭科技拟完成1亿元B轮融资")), []);
});

test("lead, follow and unnamed investors are told apart; proposed participation is not read", () => {
  const roles = ruleEvidence(report("澄岭科技完成1.5亿美元B+轮融资", "澄岭科技完成1.5亿美元B+轮融资，由松湾资本领投，北岭资本跟投，多家机构参投。"));
  assert.deepEqual(names(roles), [{ name: "松湾资本", role: "lead" }, { name: "北岭资本", role: "follow" }, { name: null, role: "unnamed" }]);
  assert.deepEqual(of(roles, "amount").map((e) => e.value), [{ text: "1.5亿美元", currency: "美元", tier: "exact", value: "150000000" }]);
  const proposed = ruleEvidence(report("栖峰完成B轮融资", "本轮拟由北岭资本追加投资，已由松湾资本领投。"));
  assert.deepEqual(names(proposed), [{ name: "松湾资本", role: "lead" }]);
});

test("multi-round totals, valuations and earlier amounts are not this round's amount", () => {
  for (const [title, summary] of [
    ["澄岭科技完成A轮及A+轮融资", "澄岭科技完成A轮及A+轮融资，合计2亿元。"],
    ["澄岭科技完成B轮融资", "澄岭科技完成B轮融资，本轮融资后估值达20亿元。"],
    ["澄岭科技完成B轮融资", "澄岭科技完成B轮融资，此前曾获2亿元A轮融资。"],
  ] as const) {
    assert.deepEqual(of(ruleEvidence(report(title, summary)), "amount").map((e) => e.status), ["unread"], summary);
  }
  const valued = ruleEvidence(report("澄岭科技完成5亿元B轮融资，投后估值50亿元"));
  assert.deepEqual(of(valued, "amount").map((e) => e.value?.text), ["5亿元"]);
});

test("a model reading needs a verbatim quote that holds the value", () => {
  const r = report("澄岭科技完成5亿元B轮融资", "澄岭科技完成5亿元B轮融资，投后估值50亿元，由松湾资本领投。本轮北岭资本拟跟投，南汀基金未参与。");
  const read = modelEvidence({
    amount: { text: "5亿元", currency: "人民币", tier: "exact", value: "500000000", quote: "澄岭科技完成5亿元B轮融资", layer: "zh" },
    round: { text: "B轮", quote: "完成5亿元B轮融资", layer: "zh" },
    investors: [{ name: "松湾资本", role: "lead", quote: "由松湾资本领投", layer: "zh" }],
  }, r);
  assert.deepEqual(read.map((e) => [e.field, e.status, e.method]), [["round", "read", "model"], ["amount", "read", "model"], ["investor", "read", "model"]]);
  assert.ok(read.every((e) => isCurrent(e, r)));
  const rejected = (output: unknown) => modelEvidence(output, r).filter((e) => e.status !== "unread").map((e) => [e.field, e.status, e.value, e.reason]);
  // The valuation, an invented amount, a paraphrased quote, proposed and denied participation, a lead the quote
  // does not state, and a name given to an unnamed investor all stay empty with a reason.
  assert.deepEqual(rejected({ amount: { text: "50亿元", currency: "人民币", tier: "exact", quote: "投后估值50亿元", layer: "zh" } }),
    [["amount", "insufficient", null, "引文说的是估值、收入、累计、此前或拟定金额"]]);
  assert.deepEqual(rejected({ amount: { text: "8亿元", currency: "人民币", tier: "exact", quote: "完成8亿元B轮融资", layer: "zh" } }),
    [["amount", "insufficient", null, "引文不在原文里"]]);
  assert.deepEqual(rejected({ amount: { text: "5亿元", currency: "人民币", tier: "exact", quote: "澄岭科技完成B轮融资", layer: "zh" } }),
    [["amount", "insufficient", null, "引文不在原文里"]]);
  assert.deepEqual(rejected({ investors: [
    { name: "北岭资本", role: "follow", quote: "本轮北岭资本拟跟投", layer: "zh" },
    { name: "南汀基金", role: "participant", quote: "南汀基金未参与", layer: "zh" },
    { name: "南汀基金", role: "lead", quote: "南汀基金未参与", layer: "zh" },
    { name: "某机构", role: "unnamed", quote: "由松湾资本领投", layer: "zh" },
    { name: "松湾资本", role: "boss", quote: "由松湾资本领投", layer: "zh" },
  ] }), [
    ["investor", "insufficient", null, "引文是拟议、待定或否认的参与"],
    ["investor", "insufficient", null, "引文是拟议、待定或否认的参与"],
    ["investor", "insufficient", null, "引文没有说领投"],
    ["investor", "insufficient", null, "未具名投资方不能带名字"],
    ["investor", "insufficient", null, "缺角色"],
  ]);
  // Output that is not an object, or fields of the wrong shape, never throw.
  for (const bad of [null, "5亿元", [], { amount: { text: 5 } }, { investors: [null, 3] }]) {
    assert.ok(modelEvidence(bad, r).every((e) => e.status !== "read"), JSON.stringify(bad));
  }
});

test("百人计划's quoted name does not make a model's amount a plan", () => {
  const r = report("地平线世界模型负责人尹炜创业公司“百人计划”完成超亿元天使轮融资");
  const [, amount] = modelEvidence({ amount: { text: "超亿元", currency: "人民币", tier: "approximate",
    quote: "“百人计划”完成超亿元天使轮融资", layer: "zh" } }, r);
  assert.equal(amount?.status, "read");
});

test("original text and its Chinese projection are separate layers with their own versions", () => {
  const r = report("澄岭完成1亿美元B轮融资", "澄岭完成1亿美元B轮融资，红杉资本领投，光速跟投。", {
    original: { title: "Chengling raises $100 million Series B", summary: "Chengling raised $100 million in a Series B round led by Sequoia Capital, with participation from Lightspeed. Accel is in talks to join." },
  });
  const original = modelEvidence({
    amount: { text: "$100 million", currency: "美元", tier: "exact", value: "100000000", quote: "Chengling raised $100 million in a Series B round", layer: "original" },
    investors: [
      { name: "Sequoia Capital", role: "lead", quote: "led by Sequoia Capital", layer: "original" },
      { name: "Lightspeed", role: "follow", quote: "with participation from Lightspeed", layer: "original" },
      { name: "Accel", role: "follow", quote: "Accel is in talks to join", layer: "original" },
      // Words of the Chinese layer are not evidence for the original, and the reverse.
      { name: "光速", role: "follow", quote: "光速跟投", layer: "original" },
    ],
  }, r);
  const amount = of(original, "amount")[0]!;
  assert.equal(amount.status, "read");
  assert.equal(amount.version.layer, "original");
  assert.notEqual(amount.version.textHash, ruleEvidence(r)[0]!.version.textHash);
  assert.deepEqual(of(original, "investor").map((e) => [e.status, e.value?.name ?? null]),
    [["read", "Sequoia Capital"], ["read", "Lightspeed"], ["insufficient", null], ["insufficient", null]]);
  // The two layers agree on the amount by currency and value, so the field is not a conflict.
  const shown = resolveField("amount", [...ruleEvidence(r), ...original], r);
  assert.deepEqual([shown.status, shown.from.length], ["read", 2]);
  // A changed original makes its readings stale without touching the Chinese ones.
  const retranslated = { ...r, original: { ...r.original!, summary: "Chengling raised $120 million." } };
  assert.ok(!isCurrent(amount, retranslated));
  assert.ok(ruleEvidence(r).every((e) => isCurrent(e, retranslated)));
});

test("readings that disagree leave the field empty as a conflict", () => {
  const r = report("澄岭科技完成1亿元A轮融资", "公告显示本轮融资金额为2亿元。");
  const model = modelEvidence({ amount: { text: "2亿元", currency: "人民币", tier: "exact", value: "200000000", quote: "本轮融资金额为2亿元", layer: "zh" } }, r);
  const shown = resolveField("amount", [...ruleEvidence(r), ...model], r);
  assert.deepEqual([shown.status, shown.value, shown.reason, shown.from.map((e) => e.method)], ["conflict", null, "冲突", ["rule", "model"]]);
  // With no reading, a quoted "not disclosed" is the reason shown, ahead of a rejected model reading.
  const quiet = report("澄岭科技完成A轮融资", "金额未披露。");
  const empty = resolveField("amount", [...ruleEvidence(quiet),
    ...modelEvidence({ amount: { text: "1亿元", currency: "人民币", tier: "exact", quote: "1亿元", layer: "zh" } }, quiet)], quiet);
  assert.deepEqual([empty.status, empty.reason], ["undisclosed", "未披露"]);
});

// ---------------------------------------------------------------- the offline comparison (scripts/eval-funding-fields.ts)

const script = new URL("../../../scripts/eval-funding-fields.ts", import.meta.url).pathname;
const run = (...args: string[]) => promisify(execFile)(process.execPath, [script, ...args]);

test("the comparison runs the rules on open samples and reports no model column without an archive", async () => {
  const { stdout } = await run("--set", "labels");
  const result = JSON.parse(stdout);
  assert.equal(result.confirmed, 60);
  assert.deepEqual([result.rule.amount.precision.n, result.rule.amount.precision.d], [49, 49]);
  assert.equal(result.modelOnly, "无数据");
  assert.equal(result.rulesThenModel, "无数据");
  await assert.rejects(run("--set", "holdout-r3"), /--set 只能是/);
});

test("a fixture archive from a fake service exercises version binding, the validator and the cost estimate", async () => {
  // The fake service answers from each report's own text only, never from labels: it repeats the rules'
  // readings as model output for every report, invents an amount for one, and answers an older text of another.
  const { evaluate } = await import("../../../scripts/eval-funding-fields.ts");
  const rows = evaluate("labels").rows;
  const items = rows.map((row, i) => {
    const amount = row.rule.find((e) => e.field === "amount" && e.status === "read");
    const investors = row.rule.filter((e) => e.field === "investor" && e.status === "read");
    const output = {
      amount: i === 0 ? { text: "999亿元", currency: "人民币", tier: "exact", quote: "完成999亿元融资", layer: "zh" }
        : amount && { ...(amount.value as object), quote: amount.quote, layer: "zh" },
      investors: investors.map((e) => ({ ...(e.value as object), quote: e.quote, layer: "zh" })),
    };
    return { id: row.id, revision: 1, textHash: i === 1 ? "0000000000000000" : row.version, output, usage: { input: 1000, output: 100 }, ms: 1 };
  });
  const dir = await mkdtemp(path.join(os.tmpdir(), "funding-fields-"));
  try {
    const file = path.join(dir, "fixture.json");
    await writeFile(file, JSON.stringify({ kind: "fixture", model: "fake-service", items }));
    const result = JSON.parse((await run("--set", "labels", "--model", file, "--price-in", "1", "--price-out", "4", "--monthly-reports", "300")).stdout);
    assert.equal(result.model.kind, "fixture");
    assert.match(result.model.note, /不是任何模型的效果/);
    assert.deepEqual(result.modelOnly.versions, { matched: 59, stale: 1, missing: 0 });
    assert.equal(result.modelOnly.amount.insufficient, 1, "the invented amount has no quote in the report");
    assert.equal(result.modelOnly.amount.wrong, 0);
    assert.deepEqual(result.modelOnly.layers.original, 0);
    // An estimate from the archive's usage and the given prices, never a measured charge.
    assert.deepEqual(result.modelOnly.monthlyCost, { yuan: 0.42, estimate: true, budgetShare: 0.004,
      formula: "(每条输入token×输入单价 + 每条输出token×输出单价) / 1e6 × 每月融资报道数" });
    // Echoing the rules adds nothing and takes nothing away.
    assert.deepEqual(result.rulesThenModel.amount, result.rule.amount);
    assert.deepEqual(result.rulesThenModel.investors, result.rule.investors);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
