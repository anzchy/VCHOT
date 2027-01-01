// The landscapes' rosters (issue #97, ADR-0004): what a roster file must hold, and the one this site ships.
// The rules are tested on invented companies.
import assert from "node:assert/strict";
import { test } from "node:test";
import { rosterProblems, type Landscape, type RosterCompany } from "../backend/roster.ts";

const company = (id: string, shortName: string, more: Partial<RosterCompany> = {}): RosterCompany => ({
  id, shortName, fullName: null, aliases: [], primary: "body", related: [], website: null, sources: [`https://news.example/${id}`], reviewedOn: "2026-12-01", ...more,
});
const landscape = (companies: RosterCompany[], more: Partial<Landscape> = {}): Landscape => ({
  slug: "robots", name: "机器人", version: "2026-12-02", sectors: ["具身智能"],
  segments: [
    { id: "body", name: "本体", includes: "整机", excludes: "零部件" },
    { id: "joint", name: "关节", includes: "关节模组", excludes: "整机自用的关节" },
  ],
  companies, ...more,
});
/** One problem, and it says each of these. */
const oneProblem = (landscapes: Landscape[], ...says: string[]) => {
  const problems = rosterProblems(landscapes);
  assert.equal(problems.length, 1, problems.join("\n"));
  for (const word of says) assert.ok(problems[0]!.includes(word), `${problems[0]} does not say ${word}`);
};

test("a company needs a primary segment of its landscape, and its related ones are other segments of it", () => {
  assert.deepEqual(rosterProblems([landscape([company("chengyin", "澄音科技", { related: ["joint"] }), company("qingfan", "青帆机器人", { primary: "joint" })])]), []);
  oneProblem([landscape([company("chengyin", "澄音科技", { primary: "wheel" })])], "chengyin", "wheel");
  oneProblem([landscape([company("chengyin", "澄音科技", { primary: undefined })])], "chengyin", "primary");
  oneProblem([landscape([company("chengyin", "澄音科技", { related: ["wheel"] })])], "chengyin", "wheel");
  oneProblem([landscape([company("chengyin", "澄音科技", { related: ["body"] })])], "chengyin", "body");
  const [body] = landscape([]).segments;
  oneProblem([landscape([], { segments: [body!, { ...body!, name: "整机" }] })], "segment", "body");
});

test("an id is one company within a landscape", () => {
  oneProblem([landscape([company("chengyin", "澄音科技"), company("chengyin", "青帆机器人")])], "chengyin", "twice");
});

test("two companies of a landscape share no name, in any of its spellings", () => {
  const one = company("chengyin", "澄音科技", { aliases: ["Lumi AI"] });
  assert.deepEqual(rosterProblems([landscape([one, company("chengyin-bio", "澄音生物")])]), []);
  oneProblem([landscape([one, company("qingfan", "青帆机器人", { aliases: ["ＬＵＭＩ ai"] })])], "chengyin", "qingfan", "lumiai");
  oneProblem([landscape([one, company("qingfan", "青帆机器人", { fullName: "澄音科技有限公司" })])], "chengyin", "qingfan", "澄音科技");
});

test("a company is either reviewed on a day, with its sources, or marked as never checked", () => {
  const unchecked = { reviewedOn: undefined, pending: true, sources: [] as string[] } as const;
  assert.deepEqual(rosterProblems([landscape([company("chengyin", "澄音科技", unchecked)])]), []);
  oneProblem([landscape([company("chengyin", "澄音科技", { reviewedOn: undefined })])], "chengyin", "pending");
  oneProblem([landscape([company("chengyin", "澄音科技", { pending: true })])], "chengyin", "pending");
  oneProblem([landscape([company("chengyin", "澄音科技", { reviewedOn: "2026-02-30" })])], "chengyin", "2026-02-30");
  oneProblem([landscape([company("chengyin", "澄音科技", { reviewedOn: "2026-12-03" })])], "chengyin", "2026-12-03");
  oneProblem([landscape([company("chengyin", "澄音科技", { sources: [] })])], "chengyin", "source");
  oneProblem([landscape([], { version: "2026年12月" })], "version");
});

test("a company listed in two landscapes is placed in each, and is the same company in both", () => {
  const facts = { fullName: "上海澄音科技有限公司", aliases: ["澄音", "Lumi AI"], website: "https://chengyin.example", sources: ["https://a.example/1", "https://b.example/2"] };
  const robots = landscape([company("chengyin", "澄音科技", facts)]);
  const chips = (one: RosterCompany) => landscape([one], { slug: "chips", name: "芯片" });
  assert.deepEqual(rosterProblems([robots, chips(company("chengyin", "澄音科技", {
    ...facts, primary: "joint", related: ["body"], reviewedOn: "2026-11-30", aliases: ["Lumi AI", "澄音"], sources: facts.sources.toReversed(),
  }))]), [], "its segments and review day are each landscape's own, and the order of a list says nothing");
  const differing = { fullName: null, aliases: ["澄音"], website: null, sources: ["https://a.example/1"] };
  for (const [field, value] of Object.entries(differing)) {
    oneProblem([robots, chips(company("chengyin", "澄音科技", { ...facts, [field]: value }))], "chengyin", "robots", "chips", field);
  }
  const spelled = { ...facts, aliases: ["澄音", "澄音科技"] };
  oneProblem([landscape([company("chengyin", "澄音科技", spelled)]), chips(company("chengyin", "澄音", spelled))], "chengyin", "shortName");
  // One company under two ids: the file would count as two what the operator must keep equal.
  oneProblem([robots, chips(company("chengyin-chips", "澄音科技", facts))], "chengyin-chips", "robots/chengyin");
  // Two companies that share a short name and have different legal names are two companies (ADR-0004).
  assert.deepEqual(rosterProblems([robots, chips(company("chengyin-bj", "澄音", { fullName: "北京澄音科技有限公司" }))]), []);
  oneProblem([robots, landscape([], { name: "又一张" })], "robots", "twice");
});

test("a field that is missing, blank or not an address is named, whatever else the file holds", () => {
  const broken = (more: Record<string, unknown>) => landscape([company("chengyin", "澄音科技", more as Partial<RosterCompany>)]);
  for (const field of ["shortName", "fullName", "aliases", "related", "website", "sources"]) oneProblem([broken({ [field]: undefined })], "chengyin", field);
  oneProblem([broken({ fullName: "" })], "chengyin", "fullName");
  oneProblem([broken({ aliases: ["澄音", "澄音"] })], "chengyin", "aliases");
  oneProblem([broken({ website: "chengyin.example" })], "chengyin", "website");
  oneProblem([broken({ sources: ["javascript:alert(1)"] })], "chengyin", "sources");
  oneProblem([broken({ id: "澄音" })], "澄音", "id");
  oneProblem([landscape([], { sectors: [] })], "robots", "sectors");
  oneProblem([landscape([], { segments: [{ id: "body", name: "本体", includes: "整机", excludes: "" }] })], "robots", "body", "excludes");
});
