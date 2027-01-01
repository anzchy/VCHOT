// Which listed company a funding is confirmed for (issue #99, ADR-0004): by name alone, and only when that leaves
// no doubt. Every company is invented.
import assert from "node:assert/strict";
import { test } from "node:test";
import { namesOf, nameKey, titleLegalName } from "@aihot/contracts/company-names";
import { landscapeMatcher } from "../backend/matching.ts";
import type { Landscape, RosterCompany } from "../backend/roster.ts";

const company = (id: string, shortName: string, more: Partial<RosterCompany> = {}): RosterCompany => ({
  id, shortName, fullName: null, aliases: [], primary: "body", related: [], website: null, sources: [`https://news.example/${id}`], reviewedOn: "2026-12-01", ...more,
});
const robots = (...companies: RosterCompany[]): Landscape => ({
  slug: "robots", name: "机器人", version: "2026-12-02", sectors: ["具身智能", "人形机器人"],
  segments: [{ id: "body", name: "本体", includes: "整机", excludes: "零部件" }], companies,
});
/** A funding as the funding module reads it from a title's company and a summary. */
const funding = (name: string, { summary = "", sectors = ["具身智能"] } = {}) => {
  const legal = titleLegalName(name);
  return { names: namesOf(name, summary), legal: legal && nameKey(legal), sectors };
};

test("a funding is confirmed for the listed company it shares any name with", () => {
  const { match } = landscapeMatcher(robots(company("chengyin", "澄音科技", { fullName: "上海澄音科技有限公司", aliases: ["Lumi AI"] }), company("qingfan", "青帆机器人")));
  assert.equal(match(funding("ＬＵＭＩ ai")), "chengyin");
  assert.equal(match(funding("上海澄音科技有限公司")), "chengyin");
  assert.equal(match(funding("青帆", { summary: "青帆（青帆机器人有限公司）是一家整机公司。" })), "qingfan");
  assert.equal(match(funding("澄音生物")), null);
});

test("two different legal names are two companies, whatever name they share", () => {
  const named = landscapeMatcher(robots(company("chengyin", "澄音", { fullName: "上海澄音科技有限公司" }), company("qingfan", "青帆")));
  assert.equal(named.match(funding("北京澄音智能有限公司（澄音）")), null);
  assert.equal(named.match(funding("上海澄音科技股份有限公司（澄音）")), "chengyin", "the legal form is no difference");
  assert.equal(named.match(funding("深圳青帆机器人有限公司（青帆）")), "qingfan", "the list gives no legal name to differ from");
});

test("a funding whose names are those of two listed companies is confirmed for neither", () => {
  const two = { names: ["澄音", "青帆机器人"], legal: null, sectors: ["具身智能"] };
  const chengyin = company("chengyin", "澄音");
  assert.equal(landscapeMatcher(robots(chengyin, company("qingfan", "青帆机器人"))).match(two), null);
  assert.equal(landscapeMatcher(robots(chengyin)).match(two), "chengyin", "one of its names is enough");
  const legal = { ...two, names: [...two.names, "上海澄音科技"], legal: "上海澄音科技" };
  const other = company("qingfan", "青帆机器人", { fullName: "深圳青帆机器人有限公司" });
  assert.equal(landscapeMatcher(robots(chengyin, other)).match(legal), "chengyin", "a company of another legal name is no candidate");
});

test("a landscape takes in the fundings with one of its sectors only", () => {
  const { includes } = landscapeMatcher(robots(company("chengyin", "澄音")));
  assert.equal(includes(funding("澄音", { sectors: ["人工智能", "人形机器人"] })), true);
  assert.equal(includes(funding("澄音", { sectors: ["人工智能"] })), false);
  assert.equal(includes(funding("澄音", { sectors: [] })), false);
});
