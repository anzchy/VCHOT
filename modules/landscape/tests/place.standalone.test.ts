// What is kept of a model's answer about a funding (issue #100, ADR-0004): its two parts are checked apart, and an
// excerpt must be the report's own words. Every company is invented.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readPlacement } from "../backend/place.ts";
import type { Landscape, RosterCompany } from "../backend/roster.ts";

const company = (id: string, shortName: string, more: Partial<RosterCompany> = {}): RosterCompany => ({
  id, shortName, fullName: null, aliases: [], primary: "body", related: [], website: null, sources: [`https://news.example/${id}`], reviewedOn: "2026-12-01", ...more,
});
const ROBOTS: Landscape = {
  slug: "robots", name: "机器人", version: "2026-12-02", sectors: ["具身智能"],
  segments: [
    { id: "body", name: "本体", includes: "整机", excludes: "零部件" },
    { id: "hand", name: "灵巧手", includes: "灵巧手", excludes: "通用夹爪" },
    { id: "joint", name: "关节", includes: "关节模组", excludes: "整机自用的关节" },
  ],
  companies: [company("chengyin", "澄音科技", { fullName: "上海澄音科技有限公司" }), company("qingfan", "青帆机器人")],
};
const FUNDING = { company: "Lumi", legal: null as string | null, title: "Lumi完成数千万元A轮融资", summary: "Lumi主要研发灵巧手，也提供关节模组。" as string | null };
const SAME = { answer: "same", id: "chengyin", quote: "Lumi完成数千万元A轮融资" };
const PLACED = { answer: "placed", primary: "hand", related: ["joint"], quote: "Lumi主要研发灵巧手，也提供关节模组" };
const read = (answer: unknown, funding = FUNDING) => readPlacement(typeof answer === "string" ? answer : JSON.stringify(answer), ROBOTS, funding);

test("an answer good in both parts is kept whole", () => {
  assert.deepEqual(read({ company: SAME, segment: PLACED }), { outcome: "judged", company: SAME, segment: PLACED, reason: null });
  // A model that fences its JSON or writes around it has still answered.
  assert.deepEqual(read("```json\n" + JSON.stringify({ company: SAME, segment: PLACED }) + "\n```").segment, PLACED);
});

/** What is kept of an excerpt given for a segment, or null when it is refused. */
const excerpt = (quote: unknown, title: string, summary: string | null = null) =>
  read({ company: { answer: "none" }, segment: { ...PLACED, quote } }, { ...FUNDING, title, summary }).segment?.quote ?? null;

test("an excerpt written with other quotes, widths or spaces is found, and the report's own characters are kept", () => {
  const cases: Array<[given: string, title: string, summary: string | null, kept: string]> = [
    ['自研"灵犀"关节', "自研“灵犀”关节模组", null, "自研“灵犀”关节"],
    ["自研「灵犀」关节", "自研‘灵犀’关节模组", null, "自研‘灵犀’关节"],
    ["发布Lumi 2代(灵巧手)", "发布Ｌｕｍｉ２代（灵巧手），完成融资", null, "发布Ｌｕｍｉ２代（灵巧手）"],
    ["专注 具身\n智能", "公司专注具身智能", null, "专注具身智能"],
    ["专注具身智能", "公司专注 具身\u3000智能 研发", null, "专注 具身\u3000智能"],
    // One character may be written as several, before the excerpt, in it or at its edge.
    ["耐85°C的关节模组", "㎏级负载，耐85℃的关节模组", null, "耐85℃的关节模组"],
    ["的关节模组", "㎏级负载，耐85℃的关节模组", null, "的关节模组"],
    ["耐85°C", "㎏级负载，耐85℃的关节模组", null, "耐85℃"],
    ["与Cafe\u0301合作", "𠮷宇与Café合作", null, "与Café合作"],
    // However short, and wherever it is.
    ["灵巧手", "Lumi完成融资", "主营灵巧手。", "灵巧手"],
    ["Lumi", "Lumi完成融资", "主营灵巧手。", "Lumi"],
  ];
  for (const [given, title, summary, kept] of cases) assert.equal(excerpt(given, title, summary), kept, given);
});

test("an excerpt that is empty, only punctuation, reworded, or joined from the title and the summary is no excerpt", () => {
  const title = "Lumi完成数千万元A轮融资", summary = "Lumi主要研发灵巧手，也提供关节模组。——";
  assert.equal(excerpt("主要研发灵巧手", title, summary), "主要研发灵巧手");
  for (const given of ["", "  \u3000\n", "，", "。——", "“”", null, undefined, 3, ["灵巧手"], "主要研发机械手", "主要研发…关节模组", "研发灵巧手，关节模组", "A轮融资Lumi主要研发", `${title}${summary}`]) {
    assert.equal(excerpt(given, title, summary), null, JSON.stringify(given));
  }
  assert.equal(excerpt("null", title, null), null);
});
