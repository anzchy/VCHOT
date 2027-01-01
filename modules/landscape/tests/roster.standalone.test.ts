// The landscapes' rosters (issue #97, ADR-0004): what a roster file must hold, and the one this site ships.
// The rules are tested on invented companies.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { namesOf } from "@aihot/contracts/company-names";
import { companyNames, loadRosters, rosterProblems, type Landscape, type RosterCompany } from "../backend/roster.ts";

const company = (id: string, shortName: string, more: Partial<RosterCompany> = {}): RosterCompany => ({
  id, shortName, fullName: null, aliases: [], primary: "body", related: [], website: null, sources: [`https://news.example/${id}`], reviewedOn: "2026-12-01", ...more,
});
const chengyin = company("chengyin", "澄音科技");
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
  const [body] = landscape([chengyin]).segments;
  oneProblem([landscape([chengyin], { segments: [body!, { ...body!, name: "整机" }] })], "segment", "body");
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

test("every short name and alias is one a funding can be found by", () => {
  oneProblem([landscape([company("jia", "甲", { aliases: ["甲科技"] })])], "jia", "甲");
  for (const alias of ["澄", "（上海）"]) oneProblem([landscape([company("chengyin", "澄音科技", { aliases: [alias] })])], "chengyin", alias);
  assert.deepEqual(rosterProblems([landscape([company("chengyin", "澄音", { aliases: ["澄音（上海）", "Lumi AI"] })])]), []);
});

test("a company is either reviewed on a day, with its sources, or marked as never checked", () => {
  const unchecked = { reviewedOn: undefined, pending: true, sources: [] as string[] } as const;
  assert.deepEqual(rosterProblems([landscape([company("chengyin", "澄音科技", unchecked)])]), []);
  oneProblem([landscape([company("chengyin", "澄音科技", { reviewedOn: undefined })])], "chengyin", "pending");
  oneProblem([landscape([company("chengyin", "澄音科技", { pending: true })])], "chengyin", "pending");
  oneProblem([landscape([company("chengyin", "澄音科技", { reviewedOn: "2026-02-30" })])], "chengyin", "2026-02-30");
  oneProblem([landscape([company("chengyin", "澄音科技", { reviewedOn: "2026-12-03" })])], "chengyin", "2026-12-03");
  oneProblem([landscape([company("chengyin", "澄音科技", { sources: [] })])], "chengyin", "source");
  oneProblem([landscape([chengyin], { version: "2026年12月" })], "version");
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
  oneProblem([robots, landscape([chengyin], { name: "又一张" })], "robots", "twice");
});

test("a field that is missing, blank or not an address is named, whatever else the file holds", () => {
  const broken = (more: Record<string, unknown>) => landscape([company("chengyin", "澄音科技", more as Partial<RosterCompany>)]);
  for (const field of ["shortName", "fullName", "aliases", "related", "website", "sources"]) oneProblem([broken({ [field]: undefined })], "chengyin", field);
  oneProblem([broken({ fullName: "" })], "chengyin", "fullName");
  oneProblem([broken({ aliases: ["澄音", "澄音"] })], "chengyin", "aliases");
  oneProblem([broken({ website: "chengyin.example" })], "chengyin", "website");
  oneProblem([broken({ sources: ["javascript://news.example/%0aalert(1)"] })], "chengyin", "sources");
  oneProblem([broken({ id: "澄音" })], "澄音", "id");
  for (const field of ["pending", "vertical"]) for (const value of [false, "false", "no", 1, null]) oneProblem([broken({ [field]: value })], "chengyin", field);
  for (const value of ["", 20261201, null]) oneProblem([broken({ reviewedOn: value, pending: true })], "chengyin", "reviewedOn");
  oneProblem([landscape([chengyin], { sectors: [] })], "robots", "sectors");
  oneProblem([landscape([chengyin], { segments: [{ id: "body", name: "本体", includes: "整机", excludes: "" }] })], "robots", "body", "excludes");
});

test("a field no roster has is named: a misspelt mark would be lost", () => {
  const extra = <T extends object>(item: T, field: string) => ({ ...item, [field]: true });
  const [body] = landscape([chengyin]).segments;
  oneProblem([landscape([extra(chengyin, "verticl")])], "chengyin", "verticl");
  oneProblem([landscape([extra(chengyin, "constructor")])], "chengyin", "constructor");
  oneProblem([landscape([chengyin], { segments: [extra(body!, "exclude")] })], "body", "exclude");
  oneProblem([extra(landscape([chengyin]), "sector")], "robots", "sector");
});

test("a landscape has segments of different names, companies, and sectors the fundings are tagged with", () => {
  const { segments } = landscape([chengyin]);
  oneProblem([landscape([])], "robots", "companies");
  oneProblem([landscape([chengyin], { segments: [] })], "robots", "segments");
  oneProblem([landscape([chengyin], { segments: [...segments, { ...segments[1]!, id: "actuator" }] })], "robots", "segment", "关节");
  oneProblem([landscape([chengyin], { sectors: ["具身智能", "人形机器"] })], "robots", "sector", "人形机器");
});

test("a full name is a legal one: what two landscapes' companies are told apart by", () => {
  const named = (fullName: string) => [landscape([company("chengyin", "澄音科技", { fullName })])];
  for (const legal of ["上海澄音科技有限公司", "澄音科技（无锡）有限公司", "澄音科技(无锡)股份有限公司", "澄音科技有限责任公司"]) assert.deepEqual(rosterProblems(named(legal)), [], legal);
  for (const other of ["澄音科技集团", "有限公司", "澄音科技有限公司（澄音）", "澄音科技有限公司上海分公司"]) oneProblem(named(other), "chengyin", "fullName", other);
});

test("a file, segment or company that is not an object is named by its place", () => {
  const robots = landscape([company("chengyin", "澄音科技")]);
  for (const value of [null, [], "澄音科技", 1]) {
    oneProblem([robots, value as unknown as Landscape], "2", "not an object");
    oneProblem([landscape([robots.companies[0]!, value as unknown as RosterCompany])], "robots", "company 2", "not an object");
    oneProblem([{ ...robots, segments: [...robots.segments, value as unknown as Landscape["segments"][number]] }], "robots", "segment 3", "not an object");
  }
});

/** A new folder holding these files. */
const folder = (t: TestContext, files: Record<string, unknown>) => {
  const dir = mkdtempSync(path.join(tmpdir(), "rosters-"));
  t.after(() => rmSync(dir, { recursive: true }));
  for (const [name, content] of Object.entries(files)) writeFileSync(path.join(dir, name), typeof content === "string" ? content : JSON.stringify(content));
  return dir;
};

test("the rosters are read from the folder named, with or without a closing slash, whatever its name holds", (t) => {
  const parent = folder(t, { "robots.json": landscape([company("qingfan", "青帆机器人")]) });
  const dir = path.join(parent, "50% #1?");
  mkdirSync(dir);
  writeFileSync(path.join(dir, "robots.json"), JSON.stringify(landscape([company("chengyin", "澄音科技")])));
  for (const url of [pathToFileURL(dir), pathToFileURL(dir + "/")]) {
    assert.deepEqual(loadRosters(url).flatMap((one) => one.companies.map(({ id }) => id)), ["chengyin"], url.href);
  }
});

test("a file that cannot be read as a roster is named", (t) => {
  const broken = { "chips.json": "{\"slug\": ", "sensors.json": null, "robots.json": landscape([company("chengyin", "澄音科技")]) };
  assert.throws(() => loadRosters(pathToFileURL(folder(t, broken))), ({ message }: Error) => {
    assert.match(message, /^chips\.json: .*JSON/m);
    assert.match(message, /^sensors\.json: .*not an object/m);
    assert.doesNotMatch(message, /robots/);
    return true;
  });
});

test("a folder holds rosters, each in the file its slug names", (t) => {
  assert.throws(() => loadRosters(pathToFileURL(folder(t, { "notes.txt": "" }))), /no roster files/);
  assert.throws(() => loadRosters(pathToFileURL(folder(t, { "robot.json": landscape([chengyin]) }))), /^robot\.json: .*robots/m);
});

// The roster this site ships. Its companies, segments and marks are those of docs/landscape-roster-review.md.
const embodied = () => loadRosters().find((one) => one.slug === "embodied-ai")!;
const listed = (shortName: string) => embodied().companies.find((one) => one.shortName === shortName);
/** The companies a funding's company is, by equal names. */
const namedAs = (company: string, companies = embodied().companies) => {
  const names = namesOf(company, "");
  return companies.filter((one) => companyNames(one).some((name) => names.includes(name))).map((one) => one.shortName);
};

test("the embodied AI roster lists the reviewed companies by segment", () => {
  const { segments, companies, sectors } = embodied();
  assert.deepEqual(sectors, ["具身智能", "人形机器人", "机器人核心部件"]);
  assert.deepEqual(segments.map(({ id, name }) => [name, companies.filter((one) => one.primary === id).length]), [
    ["本体", 29], ["大脑", 17], ["小脑", 9], ["关节", 12], ["灵巧手", 9], ["传感器", 12], ["芯片", 10], ["新材料", 9], ["数据服务", 12],
  ]);
  assert.deepEqual(companies.filter((one) => one.vertical).map((one) => one.shortName), ["星物种机器人", "有鹿机器人", "昇视唯盛"]);
  assert.deepEqual([listed("大疆"), listed("鉴智机器人")], [undefined, undefined], "left out by the review");
  assert.equal(listed("维他动力")!.primary, "body", "the review's segment, not the starting list's");
});

test("the companies nobody has checked are marked, 星辰机器人 among them", () => {
  const pending = embodied().companies.filter((one) => one.pending);
  assert.equal(pending.length, 74);
  assert.deepEqual(pending.filter((one) => one.primary === "brain").map((one) => one.shortName), ["星辰机器人"]);
  assert.equal(pending.filter((one) => one.primary === "body").length, 0);
});

test("a funding finds its company by the roster's aliases, and a name that only looks alike finds none", () => {
  assert.deepEqual(namedAs("智元"), ["智元机器人"]);
  assert.deepEqual(namedAs("零次方机器人"), ["零次方"]);
  const withoutAliases = embodied().companies.map((one) => ({ ...one, aliases: [] }));
  assert.deepEqual([...namedAs("智元", withoutAliases), ...namedAs("零次方机器人", withoutAliases)], [], "only the aliases tie them");
  assert.deepEqual(namedAs("灵动科技"), ["灵动科技"]);
  assert.deepEqual(namedAs("星辰机器人"), ["星辰机器人"]);
  for (const other of ["灵动佳芯", "阶跃星辰", "星辰", "具身"]) assert.deepEqual(namedAs(other), [], other);
});

const check = (...args: string[]) => spawnSync(process.execPath, [fileURLToPath(new URL("../scripts/check-rosters.ts", import.meta.url)), ...args], { encoding: "utf8" });

test("the check lists the companies that still lack a source, a website, a legal name or a review", (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "rosters-"));
  t.after(() => rmSync(dir, { recursive: true }));
  const write = (companies: RosterCompany[]) => writeFileSync(path.join(dir, "robots.json"), JSON.stringify(landscape(companies)));
  const full = { fullName: "上海澄音科技有限公司", website: "https://chengyin.example" };
  const unchecked = company("qingfan", "青帆机器人", { primary: "joint", website: "https://qingfan.example", sources: [], reviewedOn: undefined, pending: true });
  write([company("chengyin", "澄音科技", full), unchecked, company("yuanshan", "远山科技")]);
  const passed = check(dir);
  assert.equal(passed.status, 0, passed.stderr);
  const lines = passed.stdout.split("\n").map((line) => line.trim());
  assert.ok(lines.includes("3 companies: 本体 2, 关节 1"), passed.stdout);
  for (const line of ["no source (1): 青帆机器人", "no website (1): 远山科技", "no legal name (2): 青帆机器人、远山科技", "never checked (1): 青帆机器人"]) {
    assert.ok(lines.includes(line), `${line}\n${passed.stdout}`);
  }
  write([company("chengyin", "澄音科技", full), company("qingfan", "青帆机器人", { aliases: ["澄音科技"] })]);
  const refused = check(dir);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /robots\/qingfan: shares the name "澄音科技" with chengyin/);
});

test("the check reads a relative folder from where it was typed, through npm or not", (t) => {
  const root = fileURLToPath(new URL("../../../", import.meta.url));
  const dir = path.relative(root, realpathSync(folder(t, { "robots.json": landscape([company("chengyin", "澄音科技")]) })));
  const script = "modules/landscape/scripts/check-rosters.ts";
  const npm = ["run", "check-rosters", "-w", "@aihot/landscape", "--offline", "--no-update-notifier", "--", dir];
  // A shell that npm started keeps npm's variables, of another folder.
  const inherited = { ...process.env, INIT_CWD: tmpdir(), npm_lifecycle_event: "test" };
  for (const [command, args] of [["npm", npm], [process.execPath, [script, dir]]] as const) {
    const { status, stdout, stderr } = spawnSync(command, args, { cwd: root, env: inherited, encoding: "utf8" });
    assert.equal(status, 0, `${command}: ${stderr}`);
    assert.match(stdout, /robots 机器人/);
  }
});

test("the site's own rosters pass the check, which names the 74 companies without a source", () => {
  const { status, stdout, stderr } = check();
  assert.equal(status, 0, stderr);
  assert.match(stdout, /119 companies/);
  assert.match(stdout, /no source \(74\): 星辰机器人、仙工智能、/);
});
