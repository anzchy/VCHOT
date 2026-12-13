// Field evidence (#71): every reading is bound to the report version it came from, empty fields keep their
// reason, and a model reading survives only with words copied from the report. Model outputs below are
// hand-written fixtures that exercise the validator; they are not results of any model.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { isCurrent, modelEvidence, reportVersion, resolveField, ruleEvidence, type FieldEvidence, type LayeredReport } from "../backend/evidence.ts";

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
  // A name that first appears as something else is quoted where it invests.
  const later = ruleEvidence(report("松湾旗下澄岭完成A1轮融资", "北岭电子公告参与松湾集团旗下澄岭的A1轮融资，本轮由南汀资本领投，松湾集团继投。"));
  assert.deepEqual(of(later, "investor").filter((e) => e.value?.name === "松湾集团").map((e) => [e.value?.role, e.quote?.text]), [["follow", "松湾集团继投"]]);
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
  assert.deepEqual(rejected({ amount: { text: "50亿元", currency: "人民币", tier: "exact", value: "5000000000", quote: "投后估值50亿元", layer: "zh" } }),
    [["amount", "insufficient", null, "引文说的是估值、收入、累计、此前或拟定金额"]]);
  assert.deepEqual(rejected({ amount: { text: "8亿元", currency: "人民币", tier: "exact", value: "800000000", quote: "完成8亿元B轮融资", layer: "zh" } }),
    [["amount", "insufficient", null, "引文不在原文里"]]);
  assert.deepEqual(rejected({ amount: { text: "5亿元", currency: "人民币", tier: "exact", value: "500000000", quote: "澄岭科技完成B轮融资", layer: "zh" } }),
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
    ["investor", "insufficient", null, "引文是拟议、待定或否认的参与"],
    ["investor", "insufficient", null, "未具名投资方不能带名字"],
    ["investor", "insufficient", null, "缺角色"],
  ]);
  // Output that is not an object, or fields of the wrong shape, never throw.
  for (const bad of [null, "5亿元", [], { amount: { text: 5 } }, { investors: [null, 3] }]) {
    assert.ok(modelEvidence(bad, r).every((e) => e.status !== "read"), JSON.stringify(bad));
  }
});

test("a short quote is read in its full context: valuation, negation, history and another's role are refused", () => {
  // The reproduction from review: each of the four readings quotes words that are in the report, but the
  // words around them say it is a valuation, a refusal, an earlier round and another investor's lead.
  const r = report("山云科技完成B轮融资，投后估值10亿元", "此前完成A轮融资。蓝谷资本未跟投。由明山创投领投，青河基金跟投。");
  const reasons = (output: unknown) => modelEvidence(output, r).filter((e) => e.status !== "unread").map((e) => [e.field, e.status, e.reason]);
  assert.deepEqual(reasons({
    amount: { text: "10亿元", currency: "USD", tier: "exact", value: "99", quote: "10亿元", layer: "zh" },
    investors: [{ name: "蓝谷资本", role: "follow", quote: "蓝谷资本", layer: "zh" }, { name: "青河基金", role: "lead", quote: "由明山创投领投，青河基金跟投", layer: "zh" }],
    round: { text: "A轮", quote: "此前完成A轮融资", layer: "zh" },
  }), [
    ["round", "insufficient", "引文说的是此前的轮次"],
    ["amount", "insufficient", "币种、档位或数值与原文不符"],
    ["investor", "insufficient", "引文是拟议、待定或否认的参与"],
    // The nearest deal before these investors is the earlier A round: whose investors they are is not shown.
    ["investor", "insufficient", "不是本篇的轮次"],
  ]);
  // One fault at a time, each beside a reading of the same report that holds.
  const amount = (text: string, quote: string, extra: object = {}) => reasons({ amount: { text, currency: "人民币", tier: "exact", quote, layer: "zh", ...extra } });
  assert.deepEqual(amount("10亿元", "10亿元", { value: "1000000000" }), [["amount", "insufficient", "引文说的是估值、收入、累计、此前或拟定金额"]]);
  assert.deepEqual(amount("0亿元", "10亿元", { value: "0" }), [["amount", "insufficient", "值不是原文里完整的金额"]]);
  const funded = report("山云科技完成2亿元B轮融资，投后估值10亿元", "由明山创投领投。");
  const amountOf = (extra: object) => modelEvidence({ amount: { text: "2亿元", quote: "2亿元", layer: "zh", ...extra } }, funded)
    .filter((e) => e.field === "amount").map((e) => [e.status, e.reason]);
  assert.deepEqual(amountOf({ currency: "人民币", tier: "exact", value: "200000000" }), [["read", null]]);
  for (const wrong of [{ currency: "美元", tier: "exact", value: "200000000" }, { currency: "人民币", tier: "approximate", value: "200000000" },
    { currency: "人民币", tier: "exact", value: "99" }, { currency: "人民币", tier: "exact" }]) {
    assert.deepEqual(amountOf(wrong), [["insufficient", "币种、档位或数值与原文不符"]], JSON.stringify(wrong));
  }
  const own = report("山云科技完成B轮融资，投后估值10亿元", "山云科技完成B轮融资，由明山创投领投，青河基金跟投，蓝谷资本未跟投。此前完成A轮融资。");
  const investor = (name: string, role: string, quote: string) => modelEvidence({ investors: [{ name, role, quote, layer: "zh" }] }, own)
    .filter((e) => e.status !== "unread").map((e) => [e.field, e.status, e.reason]);
  assert.deepEqual(investor("明山创投", "lead", "明山创投"), [["investor", "read", null]]);
  assert.deepEqual(investor("青河基金", "follow", "青河基金"), [["investor", "read", null]]);
  assert.deepEqual(investor("青河基金", "lead", "青河基金"), [["investor", "insufficient", "角色与原文不符"]]);
  assert.deepEqual(investor("蓝谷资本", "participant", "蓝谷资本"), [["investor", "insufficient", "引文是拟议、待定或否认的参与"]]);
  assert.deepEqual(investor("明山", "lead", "明山创投"), [["investor", "insufficient", "名字不是原文里完整的名称"]]);
  const listed = report("山云科技完成B轮融资", "投资方包括明山创投、青河基金。山云科技与蓝谷资本签署合作协议。");
  const listedRole = (name: string, role: string) => modelEvidence({ investors: [{ name, role, quote: name, layer: "zh" }] }, listed)
    .filter((e) => e.field === "investor").map((e) => [e.status, e.reason]);
  assert.deepEqual(listedRole("青河基金", "participant"), [["read", null]]);
  assert.deepEqual(listedRole("青河基金", "lead"), [["insufficient", "角色与原文不符"]]);
  assert.deepEqual(listedRole("蓝谷资本", "participant"), [["insufficient", "引文没有说它投资"]]);
  const history = report("山云科技完成B轮融资", "此前，明山创投领投了公司的A轮融资。本轮由青河基金领投。");
  assert.deepEqual(modelEvidence({ investors: [{ name: "明山创投", role: "lead", quote: "明山创投领投", layer: "zh" }] }, history)
    .filter((e) => e.field === "investor").map((e) => [e.status, e.reason]), [["insufficient", "引文说的是此前的轮次"]]);
  assert.deepEqual(modelEvidence({ investors: [{ name: "青河基金", role: "lead", quote: "青河基金", layer: "zh" }] }, history)
    .filter((e) => e.field === "investor").map((e) => [e.status, e.reason]), [["read", null]]);
  assert.deepEqual(reasons({ round: { text: "B轮", quote: "B轮", layer: "zh" } }), [["round", "read", null]]);
  // An earlier round named inside a later clause, not at the start of the sentence.
  const midway = report("山云科技完成B轮融资", "山云科技完成B轮融资，公司曾获2亿元A轮融资，曾获明山创投领投。");
  assert.deepEqual(modelEvidence({ amount: { text: "2亿元", currency: "人民币", tier: "exact", value: "200000000", quote: "2亿元", layer: "zh" },
    investors: [{ name: "明山创投", role: "lead", quote: "明山创投领投", layer: "zh" }] }, midway)
    .filter((e) => e.status !== "unread").map((e) => [e.field, e.reason]), [["amount", "引文说的是此前的轮次"], ["investor", "引文说的是此前的轮次"]]);
  assert.deepEqual(modelEvidence({ round: { text: "A轮", quote: "A轮", layer: "zh" } }, history).filter((e) => e.field === "round").map((e) => e.reason),
    ["引文说的是此前的轮次"]);
});

test("a reading must be a whole candidate of the report's own completed deal", () => {
  // The review's acceptance titles: the amount and round as a model might give them, short quotes and all.
  const ten = { text: "10亿元", currency: "人民币", tier: "exact", value: "1000000000", quote: "10亿元", layer: "zh" };
  const read = (title: string, summary = "", output: object = { amount: ten, round: { text: "A轮", quote: "A轮", layer: "zh" } }) =>
    modelEvidence(output, report(title, summary)).filter((e) => e.status !== "unread").map((e) => [e.field, e.status, e.reason]);
  assert.deepEqual(read("山云科技完成10亿元A轮融资"), [["round", "read", null], ["amount", "read", null]]);
  // A whole candidate: Pre-A轮 is not A轮, 超10亿元 is not 10亿元; the whole spelling is read.
  assert.deepEqual(read("山云科技完成超10亿元Pre-A轮融资"), [["round", "insufficient", "不是完整的轮次"], ["amount", "insufficient", "值不是原文里完整的金额"]]);
  assert.deepEqual(read("山云科技完成超10亿元Pre-A轮融资", "", { amount: { ...ten, text: "超10亿元", tier: "approximate", quote: "超10亿元" },
    round: { text: "Pre-A轮", quote: "Pre-A轮", layer: "zh" } }), [["round", "read", null], ["amount", "read", null]]);
  assert.deepEqual(read("山云科技完成A+轮融资", "", { round: { text: "A轮", quote: "A", layer: "zh" } }), [["round", "insufficient", "值不在引文里"]]);
  assert.deepEqual(read("山云科技完成A+轮融资", "", { round: { text: "A+轮", quote: "A+轮", layer: "zh" } }), [["round", "read", null]]);
  // A round that is only planned is not this round; a completion the company denies is no deal of the rules at all,
  // and a denied one in a deal the rules do confirm is refused where it stands.
  assert.deepEqual(read("山云科技完成B轮融资，去年营收10亿元，拟启动A轮融资"),
    [["round", "insufficient", "交易是拟议、待定或被否认的"], ["amount", "insufficient", "引文说的是估值、收入、累计、此前或拟定金额"]]);
  assert.deepEqual(read("山云科技否认完成10亿元A轮融资"),
    [["round", "insufficient", "规则没有确认本篇的交易"], ["amount", "insufficient", "规则没有确认本篇的交易"]]);
  assert.deepEqual(read("山云科技完成B轮融资", "山云科技否认完成10亿元A轮融资。"),
    [["round", "insufficient", "交易是拟议、待定或被否认的"], ["amount", "insufficient", "交易是拟议、待定或被否认的"]]);
  // A figure the words after it call a valuation is not the amount raised.
  assert.deepEqual(read("山云科技完成B轮融资，10亿元为投后估值。", "", { amount: ten }), [["amount", "insufficient", "引文说的是估值、收入、累计、此前或拟定金额"]]);
  // Another company's round, amount and investors are not the report's deal.
  const rival = "竞争对手雪山科技完成10亿元A轮融资，由明山创投领投。";
  assert.deepEqual(read("山云科技完成B轮融资", rival, { amount: ten, round: { text: "A轮", quote: "A轮", layer: "zh" },
    investors: [{ name: "明山创投", role: "lead", quote: "明山创投", layer: "zh" }] }),
    [["round", "insufficient", "归属其他主体"], ["amount", "insufficient", "归属其他主体"], ["investor", "insufficient", "归属其他主体"]]);
  // The report's own round read beside the other company's, the earlier round, the denied and the planned ones.
  const mixed = "山云科技完成10亿元B轮融资，由明山创投领投，蓝谷资本未参与。此前公司完成A轮融资。竞争对手雪山科技完成5亿元C轮融资，由青河基金领投。公司拟启动C+轮融资。";
  const ask = (output: object) => modelEvidence(output, report("山云科技完成B轮融资", mixed)).filter((e) => e.status !== "unread").map((e) => [e.field, e.status, e.reason]);
  assert.deepEqual(ask({ amount: ten, round: { text: "B轮", quote: "B轮", layer: "zh" },
    investors: [{ name: "明山创投", role: "lead", quote: "明山创投", layer: "zh" }] }),
    [["round", "read", null], ["amount", "read", null], ["investor", "read", null]]);
  assert.deepEqual(ask({ amount: { ...ten, text: "5亿元", value: "500000000", quote: "5亿元" }, round: { text: "C轮", quote: "C轮", layer: "zh" },
    investors: [{ name: "青河基金", role: "lead", quote: "青河基金", layer: "zh" }, { name: "蓝谷资本", role: "participant", quote: "蓝谷资本", layer: "zh" }] }),
    [["round", "insufficient", "归属其他主体"], ["amount", "insufficient", "归属其他主体"], ["investor", "insufficient", "归属其他主体"],
      ["investor", "insufficient", "引文是拟议、待定或否认的参与"]]);
  assert.deepEqual(ask({ round: { text: "A轮", quote: "A轮", layer: "zh" } }), [["round", "insufficient", "引文说的是此前的轮次"]]);
  assert.deepEqual(ask({ round: { text: "C+轮", quote: "C+轮", layer: "zh" } }), [["round", "insufficient", "交易是拟议、待定或被否认的"]]);
  // A report the rules do not take as a completed deal of its own gives no model reading either.
  assert.deepEqual(read("山云科技拟完成10亿元A轮融资"), [["round", "insufficient", "规则没有确认本篇的交易"], ["amount", "insufficient", "规则没有确认本篇的交易"]]);
  // An investor's deal with the company as its object is the company's; with another company as its object it is not.
  assert.deepEqual(read("明山创投完成对山云科技的A轮投资", "明山创投完成对山云科技的A轮投资，投资金额10亿元。"), [["round", "read", null], ["amount", "read", null]]);
  assert.deepEqual(read("山云科技完成B轮融资", "青河基金完成对雪山科技的A轮投资。", { round: { text: "A轮", quote: "A轮", layer: "zh" } }),
    [["round", "insufficient", "归属其他主体"]]);
  // Stages disclosed together with one shared 轮 are one whole candidate.
  assert.deepEqual(read("山云科技完成超亿元种子和种子+轮融资", "", { round: { text: "种子和种子+轮", quote: "种子和种子+轮", layer: "zh" } }), [["round", "read", null]]);
  // A report handed over without its dates is still read, as of now.
  const undated = { article_id: "undated", revision: 1, title: "山云科技完成10亿元A轮融资", summary: "" } as unknown as LayeredReport;
  assert.deepEqual(modelEvidence({ amount: ten }, undated).filter((e) => e.field === "amount").map((e) => e.status), ["read"]);
});

test("the original layer is held to the same deal: whole amounts, its own subject, no other company's round", () => {
  const original = (summary: string) => report("山云科技完成1亿美元B轮融资", "山云科技完成1亿美元B轮融资，由明山创投领投。",
    { original: { title: "Shanyun raises $100 million Series B", summary } });
  const amount = { text: "$100 million", currency: "美元", tier: "exact", value: "100000000", layer: "original" };
  const ask = (summary: string, output: object) => modelEvidence(output, original(summary)).filter((e) => e.status !== "unread").map((e) => [e.field, e.status, e.reason]);
  assert.deepEqual(ask("Shanyun raised $100 million in a Series B round led by Mingshan Ventures.",
    { amount: { ...amount, quote: "$100 million" }, round: { text: "Series B", quote: "Series B", layer: "original" },
      investors: [{ name: "Mingshan Ventures", role: "lead", quote: "Mingshan Ventures", layer: "original" }] }),
  [["round", "read", null], ["amount", "read", null], ["investor", "read", null]]);
  assert.deepEqual(ask("Shanyun raised more than $100 million.", { amount: { ...amount, quote: "$100 million" } }),
    [["amount", "insufficient", "值不是原文里完整的金额"]]);
  assert.deepEqual(ask("Rival Xueshan raised $100 million in a Series A round.", { amount: { ...amount, quote: "$100 million" },
    round: { text: "Series A", quote: "Series A", layer: "original" } }),
  [["round", "insufficient", "归属其他主体"], ["amount", "insufficient", "归属其他主体"]]);
  assert.deepEqual(ask("Shanyun denied that it raised $100 million.", { amount: { ...amount, quote: "$100 million" } }),
    [["amount", "insufficient", "交易是拟议、待定或被否认的"]]);
  assert.deepEqual(ask("Shanyun raised its Series B; $100 million is its post-money valuation.", { amount: { ...amount, quote: "$100 million" } }),
    [["amount", "insufficient", "引文说的是估值、收入、累计、此前或拟定金额"]]);
});

test("a deal is the report's own only under a name the rules tie to its company, and only in its own round", () => {
  const ten = { text: "10亿元", currency: "人民币", tier: "exact", value: "1000000000", quote: "10亿元", layer: "zh" };
  const a = { text: "A轮", quote: "A轮", layer: "zh" };
  const ask = (title: string, summary: string, output: object = { amount: ten, round: a }) =>
    modelEvidence(output, report(title, summary)).filter((e) => e.status !== "unread").map((e) => [e.field, e.status, e.reason]);
  // The review's cases: a company sharing a prefix or holding the name is not shown to be the same one.
  for (const summary of ["竞争对手山云生物完成10亿元A轮融资", "山云生物完成10亿元A轮融资"]) {
    assert.deepEqual(ask("山云科技完成B轮融资", summary), [["round", "insufficient", "归属其他主体"], ["amount", "insufficient", "归属其他主体"]], summary);
  }
  assert.deepEqual(ask("山云科技完成B轮融资", "山云科技集团完成10亿元A轮融资"),
    [["round", "insufficient", "主体同一性未核验"], ["amount", "insufficient", "主体同一性未核验"]]);
  // The same round under another company, across title and summary: the quote also stands in the other's deal,
  // and the other's investors do not cross over.
  assert.deepEqual(ask("山云科技完成10亿元B轮融资", "同日，山云生物也完成10亿元B轮融资，由青河基金领投。",
    { amount: ten, round: { text: "B轮", quote: "B轮", layer: "zh" }, investors: [{ name: "青河基金", role: "lead", quote: "青河基金", layer: "zh" }] }),
  [["round", "insufficient", "归属其他主体"], ["amount", "insufficient", "归属其他主体"], ["investor", "insufficient", "归属其他主体"]]);
  // Names the rules tie to the company: a bracketed alias, a declared legal name, the summary's own subject.
  const lead = { name: "明山创投", role: "lead", quote: "明山创投", layer: "zh" };
  const b = { text: "B轮", quote: "B轮", layer: "zh" };
  assert.deepEqual(ask("星河动力（Galaxyon）完成B轮融资", "Galaxyon完成10亿元B轮融资，由明山创投领投。", { amount: ten, round: b, investors: [lead] }),
    [["round", "read", null], ["amount", "read", null], ["investor", "read", null]]);
  assert.deepEqual(ask("山云科技完成B轮融资", "上海山云科技有限公司（以下简称“山云科技”）是一家机器人公司。上海山云科技有限公司宣布完成10亿元B轮融资。", { amount: ten }),
    [["amount", "read", null]]);
  assert.deepEqual(ask("山云科技完成B轮融资", "深圳山云科技完成10亿元B轮融资，由明山创投领投。", { amount: ten, investors: [lead] }),
    [["amount", "read", null], ["investor", "read", null]]);
  // A descriptor before the name is read off as the rules read a title; a legal name nobody ties to the company is
  // not taken for it.
  assert.deepEqual(ask("山云科技完成B轮融资", "国内首家脑机接口企业山云科技完成10亿元B轮融资。", { amount: ten }), [["amount", "read", null]]);
  assert.deepEqual(ask("山云科技完成B轮融资", "上海山云智能科技有限公司完成10亿元B轮融资。", { amount: ten }), [["amount", "insufficient", "主体同一性未核验"]]);
  // The same company's other round is not this one: an earlier round with no 此前, its amount and its investors.
  assert.deepEqual(ask("山云科技完成B轮融资", "山云科技2023年完成10亿元A轮融资，由青河基金领投。",
    { amount: ten, round: a, investors: [{ name: "青河基金", role: "lead", quote: "青河基金", layer: "zh" }] }),
  [["round", "insufficient", "不是本篇的轮次"], ["amount", "insufficient", "不是本篇的轮次"], ["investor", "insufficient", "不是本篇的轮次"]]);
  assert.deepEqual(ask("山云科技完成B轮融资", "山云科技B轮融资金额为10亿元。", { amount: ten, round: b }), [["round", "read", null], ["amount", "read", null]]);
  // Where the rules give no stage, a model's stage is the deal's only where the text says it is this round's.
  assert.deepEqual(ask("山云科技完成新一轮融资", "山云科技2023年完成A轮融资。", { round: a }), [["round", "insufficient", "无法确认是本篇的轮次"]]);
  assert.deepEqual(ask("山云科技完成新一轮融资", "本轮为A轮融资。", { round: a }), [["round", "read", null]]);
});

test("in the original layer a shared prefix is not the same company either", () => {
  const amount = { text: "$100 million", currency: "美元", tier: "exact", value: "100000000", quote: "$100 million", layer: "original" };
  const ask = (summary: string) => modelEvidence({ amount }, report("山云科技完成1亿美元B轮融资", "山云科技完成1亿美元B轮融资。",
    { original: { title: "Shanyun Tech raises $100 million Series B", summary } })).filter((e) => e.field === "amount").map((e) => [e.status, e.reason]);
  assert.deepEqual(ask("Shanyun Tech raised $100 million."), [["read", null]]);
  assert.deepEqual(ask("Shanyun Bio raised $100 million."), [["insufficient", "归属其他主体"]]);
  assert.deepEqual(ask("Shanyun Tech Group raised $100 million."), [["insufficient", "主体同一性未核验"]]);
});

test("a reading without a valid layer or with empty fields is refused", () => {
  const r = report("山云科技完成2亿元B轮融资", "由明山创投领投。", { original: { title: "Shanyun raises RMB200 million", summary: null } });
  const statuses = (output: unknown) => modelEvidence(output, r).filter((e) => e.status !== "unread").map((e) => [e.field, e.status, e.reason]);
  const amount = { text: "2亿元", currency: "人民币", tier: "exact", value: "200000000", quote: "2亿元" };
  assert.deepEqual(statuses({ amount }), [["amount", "insufficient", "缺语言层"]]);
  assert.deepEqual(statuses({ amount: { ...amount, layer: "en" } }), [["amount", "insufficient", "缺语言层"]]);
  // A quote from the Chinese text named as the original is not in the original.
  assert.deepEqual(statuses({ amount: { ...amount, layer: "original" } }), [["amount", "insufficient", "引文不在原文里"]]);
  assert.deepEqual(statuses({ amount: { ...amount, text: "", layer: "zh" } }), [["amount", "insufficient", "缺值"]]);
  assert.deepEqual(statuses({ round: { text: " ", quote: "B轮", layer: "zh" } }), [["round", "insufficient", "缺值"]]);
  assert.deepEqual(statuses({ investors: [{ name: "", role: "lead", quote: "明山创投", layer: "zh" }] }), [["investor", "insufficient", "缺值"]]);
  assert.deepEqual(statuses({ investors: [{ name: "明山创投", role: "lead", quote: "由明山创投领投" }] }), [["investor", "insufficient", "缺语言层"]]);
  // Without an original text, a reading of the original layer has nothing to stand on.
  const chineseOnly = report("山云科技完成2亿元B轮融资");
  assert.deepEqual(modelEvidence({ amount: { ...amount, layer: "original" } }, chineseOnly).filter((e) => e.field === "amount").map((e) => e.reason), ["缺语言层"]);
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

test("the comparison runs the rules on open samples and marks the model and bilingual columns as missing evidence", async () => {
  const { stdout } = await run("--set", "labels");
  const result = JSON.parse(stdout);
  assert.equal(result.confirmed, 60);
  assert.deepEqual([result.rule.amount.precision.n, result.rule.amount.precision.d], [49, 49]);
  assert.equal(result.modelOnly, "缺证：没有真实模型归档");
  assert.equal(result.rulesThenModel, "缺证：没有真实模型归档");
  assert.equal(result.evidence.model, "缺证：没有真实模型归档");
  assert.equal(result.evidence.bilingual, "缺证：样本没有外文原文层");
  for (const arm of [result.rule]) assert.ok(arm.investors.recall.n <= arm.investors.recall.d);
  await assert.rejects(run("--set", "holdout-r3"), /--set 只能是/);
});

test("a fixture archive from a fake service exercises per-layer binding, one-to-one matching and the cost estimate", async () => {
  // The fake service answers from each report's own text only, never from labels: it repeats the rules'
  // readings the validator keeps as model output, names every investor twice, invents an amount for one report,
  // answers an older text of another, and claims an original-language reading for a report that has none.
  const { evaluate } = await import("../../../scripts/eval-funding-fields.ts");
  const snapshot = new Map((JSON.parse(await readFile(new URL("../../../tests/fixtures/funding/snapshot-2026-12-06.json", import.meta.url), "utf8")).items as
    Array<{ id: string; title: string; summary: string | null; publishedAt: string }>).map((x) => [x.id, x]));
  const kept = (id: string, e: { field: string; value: unknown; quote: string | null }) => {
    const x = snapshot.get(id)!;
    const output = e.field === "amount" ? { amount: { ...(e.value as object), quote: e.quote, layer: "zh" } } : { investors: [{ ...(e.value as object), quote: e.quote, layer: "zh" }] };
    return modelEvidence(output, report(x.title, x.summary, { published_at: new Date(x.publishedAt), discovered_at: new Date(x.publishedAt) }))
      .some((m) => m.field === e.field && m.status === "read");
  };
  const rows = evaluate("labels").rows;
  const items = rows.map((row, i) => {
    const amount = row.rule.find((e) => e.field === "amount" && e.status === "read" && kept(row.id, e));
    const investors = row.rule.filter((e) => e.field === "investor" && e.status === "read" && (e.value as { name: string | null }).name && kept(row.id, e));
    const named = investors.map((e) => ({ ...(e.value as object), quote: e.quote, layer: "zh" }));
    const output = {
      amount: i === 0 ? { text: "999亿元", currency: "人民币", tier: "exact", value: "99900000000", quote: "完成999亿元融资", layer: "zh" }
        : i === 2 ? { text: "1亿美元", currency: "美元", tier: "exact", value: "100000000", quote: "raised $100 million", layer: "original" }
        : amount && { ...(amount.value as object), quote: amount.quote, layer: "zh" },
      investors: [...named, ...named],
    };
    return { id: row.id, versions: { zh: { revision: 1, textHash: i === 1 ? "0000000000000000" : row.version } }, output, usage: { input: 1000, output: 100 }, ms: 1 };
  });
  const dir = await mkdtemp(path.join(os.tmpdir(), "funding-fields-"));
  try {
    const file = path.join(dir, "fixture.json");
    await writeFile(file, JSON.stringify({ kind: "fixture", model: "fake-service", items }));
    const result = JSON.parse((await run("--set", "labels", "--model", file, "--price-in", "1", "--price-out", "4", "--monthly-reports", "300")).stdout);
    assert.equal(result.model.kind, "fixture");
    assert.match(result.model.note, /不是任何模型的效果/);
    assert.equal(result.evidence.model, "fixture：只检验机制，不是任何模型的效果");
    // Each layer is bound on its own: one Chinese reading is of an older text, and the original layer the
    // archive claims was never given to it and does not exist in the sample.
    assert.deepEqual(result.modelOnly.versions, { zh: { matched: 59, stale: 1, missing: 0 }, original: { matched: 0, stale: 0, missing: 1 } });
    assert.equal(result.modelOnly.amount.insufficient, 1, "the invented amount has no quote in the report");
    assert.equal(result.modelOnly.amount.wrong, 0);
    assert.deepEqual(result.modelOnly.layers.original, 0);
    // A name read twice matches its label once: recall stays within 100% and the repeat counts as wrong.
    assert.ok(result.modelOnly.investors.recall.n <= result.modelOnly.investors.recall.d);
    assert.ok(result.modelOnly.investors.recall.n <= result.rule.investors.recall.n - (rows[1]!.rule.filter((e) => e.field === "investor" && e.status === "read" && (e.value as { name: string | null }).name).length));
    assert.ok(result.modelOnly.investors.recall.n > 0);
    assert.ok(result.modelOnly.investors.wrong > 0);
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

test("paired original texts come in with their own version and are scored layer by layer", async () => {
  // A fixture pairing: the "original" of three reports is a copy of their published Chinese text with its own
  // revision. It proves the path from a pairs file to per-layer scores, not any translation or model.
  const { evaluate } = await import("../../../scripts/eval-funding-fields.ts");
  const snapshot = new Map((JSON.parse(await readFile(new URL("../../../tests/fixtures/funding/snapshot-2026-12-06.json", import.meta.url), "utf8")).items as
    Array<{ id: string; title: string; summary: string | null }>).map((x) => [x.id, x]));
  const rows = evaluate("labels").rows.filter((row) => row.rule.some((e) => e.field === "amount" && e.status === "read")).slice(0, 3);
  const pairs: Array<{ id: string; original: { title: string; summary: string | null; revision: number } }> = rows.map((row) => ({ id: row.id, original: { title: snapshot.get(row.id)!.title, summary: snapshot.get(row.id)!.summary, revision: 2 } }));
  const items = rows.map((row, i) => {
    const amount = row.rule.find((e) => e.field === "amount" && e.status === "read")!;
    const original = reportVersion(report(pairs[i]!.original.title, pairs[i]!.original.summary, {
      original: pairs[i]!.original }), "original")!;
    return { id: row.id, versions: { original: { revision: i === 2 ? 1 : 2, textHash: original.textHash } },
      output: { amount: { ...(amount.value as object), quote: amount.quote, layer: "original" } } };
  });
  const dir = await mkdtemp(path.join(os.tmpdir(), "funding-pairs-"));
  try {
    // A fourth, English pair written from the rules' own reading: its amount is scored against the Chinese label by
    // currency and value (¥20 million = 2千万元).
    const english = evaluate("labels").rows.find((row) => !rows.some((r) => r.id === row.id) && row.rule.some((e) => e.field === "amount" && e.status === "read"
      && (e.value as { currency: string; value: string | null }).currency === "人民币" && (e.value as { value: string | null }).value !== null && Number((e.value as { value: string | null }).value) % 1_000_000 === 0))!;
    const englishAmount = english.rule.find((e) => e.field === "amount")!.value as { value: string };
    const company = snapshot.get(english.id)!.title.split("完成")[0]!;
    const words = `${company} raised ¥${Number(englishAmount.value) / 1_000_000} million`;
    pairs.push({ id: english.id, original: { title: words, summary: null, revision: 1 } });
    items.push({ id: english.id, versions: { original: { revision: 1, textHash: reportVersion(report("x", null, { original: { title: words, summary: null, revision: 1 } }), "original")!.textHash } },
      output: { amount: { text: `¥${Number(englishAmount.value) / 1_000_000} million`, currency: "人民币", tier: "exact", value: englishAmount.value,
        quote: words, layer: "original" } as never } });
    await writeFile(path.join(dir, "pairs.json"), JSON.stringify({ kind: "fixture", items: pairs }));
    await writeFile(path.join(dir, "archive.json"), JSON.stringify({ kind: "fixture", items }));
    const result = JSON.parse((await run("--set", "labels", "--pairs", path.join(dir, "pairs.json"), "--model", path.join(dir, "archive.json"))).stdout);
    assert.equal(result.evidence.bilingual, "fixture：4 篇配对只检验通路，不是真实原文");
    // The third reading was made from an earlier revision of the original and is not used.
    assert.deepEqual(result.modelOnly.versions.original, { matched: 3, stale: 1, missing: 0 });
    assert.deepEqual([result.modelOnly.byLayer.original.amount.precision.n, result.modelOnly.byLayer.original.amount.precision.d], [3, 3]);
    // The original layer is scored on the four paired reports only, each with a labelled amount.
    assert.deepEqual([result.modelOnly.byLayer.original.reports, result.modelOnly.byLayer.original.amount.recall.d], [4, 4]);
    assert.deepEqual(result.modelOnly.paired.versions.original, { usable: 3, missing: 0, stale: 1 });
    assert.equal(result.modelOnly.byLayer.zh.amount.precision.d, 0);
    // A pairs file cannot name a report outside the set, nor leave out the text.
    await writeFile(path.join(dir, "bad.json"), JSON.stringify({ kind: "paired", items: [{ id: "nope", original: { title: "x", summary: null, revision: 1 } }] }));
    await assert.rejects(run("--set", "labels", "--pairs", path.join(dir, "bad.json")), /配对的报道不在样本里/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a layer is scored only on the reports that have it, beside the whole sample and a paired comparison", async () => {
  // The review's reproduction: no pair, then one pair, with an archive that reads nothing.
  const { evaluate } = await import("../../../scripts/eval-funding-fields.ts");
  type Result = ReturnType<typeof evaluate>;
  const only = (r: Result) => r.modelOnly as Exclude<Result["modelOnly"], string>;
  const [first] = evaluate("labels").rows;
  const id = first!.id;
  const one = [{ id, original: { title: "Tushi raises ¥20 million", summary: null, revision: 1 } }];
  const empty = { kind: "fixture" as const, items: [] };
  const none = evaluate("labels", empty, undefined, { kind: "fixture", items: [] });
  assert.equal(none.evidence.bilingual, "缺证：样本没有外文原文层");
  assert.equal(only(none).byLayer.original.reports, 0);
  assert.deepEqual(only(none).byLayer.original.amount.recall, { n: 0, d: 0, rate: null });
  assert.equal(only(none).byLayer.original.evidence, "缺证：没有报道有这一层的原文");
  assert.equal(only(none).byLayer.zh.reports, 60);
  // An archive with nothing usable is no measurement, fixture or not; the whole sample still counts every report.
  assert.equal(none.evidence.model, "缺证：归档里没有与样本版本相符的读数");
  assert.equal(only(none).reports, 60);
  const paired = evaluate("labels", empty, undefined, { kind: "fixture", items: one });
  assert.equal(paired.evidence.bilingual, "fixture：1 篇配对只检验通路，不是真实原文");
  assert.equal(only(paired).byLayer.original.reports, 1);
  assert.deepEqual(only(paired).byLayer.original.amount.recall, { n: 0, d: 1, rate: 0 });
  assert.equal(only(paired).byLayer.original.evidence, null);
  // The paired reports compared layer by layer on the same reports: what the archive gave, missed or gave stale.
  assert.deepEqual(only(paired).paired.versions, { zh: { usable: 0, missing: 1, stale: 0 }, original: { usable: 0, missing: 1, stale: 0 } });
  assert.deepEqual(only(paired).paired.outputs, { zh: 0, original: 0 });
  assert.equal(only(paired).paired.reports, 1);
  assert.deepEqual([only(paired).paired.zh.amount.recall.d, only(paired).paired.original.amount.recall.d], [1, 1]);

  // One usable reading of each layer of the paired report.
  const rule = first!.rule.find((e) => e.field === "amount" && e.status === "read")!;
  const zhHash = first!.version;
  const originalHash = reportVersion(report("x", null, { original: one[0]!.original }), "original")!.textHash;
  const both = evaluate("labels", { kind: "fixture", items: [{ id, versions: { zh: { revision: 1, textHash: zhHash }, original: { revision: 1, textHash: originalHash } },
    output: { amount: { ...(rule.value as object), quote: rule.quote, layer: "zh" } } }] }, undefined, { kind: "fixture", items: one });
  assert.equal(both.evidence.model, "fixture：只检验机制，不是任何模型的效果");
  assert.deepEqual(only(both).paired.versions, { zh: { usable: 1, missing: 0, stale: 0 }, original: { usable: 1, missing: 0, stale: 0 } });
  assert.deepEqual(only(both).paired.outputs, { zh: 1, original: 0 });
  assert.deepEqual([only(both).paired.zh.amount.recall.n, only(both).paired.original.amount.recall.n], [1, 0]);
  // The whole sample counts the 59 reports the archive never read as not read: no gain from what is missing.
  assert.deepEqual(only(both).amount.recall, { n: 1, d: 50, rate: 0.02 });

  // What cannot stand as input is refused: a pair or an archive item given twice, an archive of an unknown kind.
  assert.throws(() => evaluate("labels", undefined, undefined, { kind: "fixture", items: [...one, ...one] }), /配对里有重复的报道: /);
  assert.throws(() => evaluate("labels", { kind: "fixture", items: [{ id, output: {} }, { id, output: {} }] }), /归档里有重复的报道: /);
  assert.throws(() => evaluate("labels", { kind: "measured", items: [] } as never), /归档的 kind 只能是 archive 或 fixture/);
  // A real archive with no reading bound to the sample's texts is not a measurement either.
  assert.equal(evaluate("labels", { kind: "archive", items: [{ id, versions: { zh: { revision: 1, textHash: "0000000000000000" } }, output: {} }] }).evidence.model,
    "缺证：归档里没有与样本版本相符的读数");
});
