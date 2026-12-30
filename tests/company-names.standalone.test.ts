// The names a company is compared on, shared by the modules that match companies (issue #107). Invented companies.
import assert from "node:assert/strict";
import { test } from "node:test";
import { nameKey, namesOf, titleLegalName } from "@aihot/contracts/company-names";

const share = (a: string[], b: string[]) => a.some((name) => b.includes(name));

test("a name is compared without its legal suffix, case, width or outer quotes, and keeps its place and industry words", () => {
  assert.equal(nameKey("「澄音 Robotics 有限责任公司」"), "澄音robotics");
  assert.equal(nameKey("澄音ＡＩ股份有限公司"), "澄音ai");
  assert.notEqual(nameKey("远山科技"), nameKey("远山生物"));
  assert.notEqual(nameKey("深圳远山科技"), nameKey("远山科技"));
  assert.equal(nameKey("云有限公司"), "云有限公司", "a single character is not a name on its own");
});

test("an alias in brackets is another name of the company, a place in brackets is not", () => {
  assert.deepEqual(namesOf("澄音科技（Lumi AI）", ""), ["lumiai", "澄音科技"]);
  assert.deepEqual(namesOf("澄音科技（上海）", ""), ["澄音科技"]);
  assert.deepEqual(namesOf("澄音科技（上海）有限公司（澄音）", ""), ["澄音", "澄音科技(上海)"], "the place inside a legal name stays");
});

test("a legal name counts only when the summary ties it to the company", () => {
  const both = ["上海澄音智能科技", "澄音科技"];
  assert.deepEqual(namesOf("澄音科技", "上海澄音智能科技有限公司（以下简称“澄音科技”）完成融资。"), both);
  assert.deepEqual(namesOf("澄音科技", "澄音科技（上海澄音智能科技有限公司）完成融资。"), both);
  assert.deepEqual(namesOf("澄音科技", "澄音科技，全称为上海澄音智能科技有限公司。"), both);
  assert.deepEqual(namesOf("澄音科技", "AI企业上海澄音智能科技有限公司（简称澄音科技）完成融资。"), both, "without the words before the name");
  assert.deepEqual(namesOf("澄音科技", "本轮由上海青帆智能科技有限公司领投。"), ["澄音科技"], "a mention ties nothing");
});

test("two legal names that share an alias are told apart by their legal names", () => {
  const [shanghai, beijing] = ["上海澄音科技有限公司（澄音）", "北京澄音科技有限公司（澄音）"];
  assert.ok(share(namesOf(shanghai, ""), namesOf(beijing, "")), "the alias alone would join them");
  assert.deepEqual([titleLegalName(shanghai), titleLegalName(beijing)], ["上海澄音科技有限公司", "北京澄音科技有限公司"]);
  assert.notEqual(nameKey(titleLegalName(shanghai)!), nameKey(titleLegalName(beijing)!));
  assert.equal(titleLegalName("澄音科技（澄音）"), null, "a short name claims no legal name");
});

test("a parent, its subsidiary and a company that only contains the name share no name", () => {
  const names = ["澄音科技", "澄音科技集团", "澄音科技控股有限公司", "深圳澄音科技有限公司"].map((name) => namesOf(name, ""));
  for (const [i, one] of names.entries()) for (const other of names.slice(i + 1)) assert.ok(!share(one, other), `${one} / ${other}`);
  assert.deepEqual(namesOf("澄音科技", "澄音科技是澄音科技集团有限公司的子公司。"), ["澄音科技"]);
});
