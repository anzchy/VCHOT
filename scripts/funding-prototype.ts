// Step 0 of the funding-round table (issue #18, spec #16, ADR-0003): the rule prototype that reads a funding report's
// public title and summary, and the deterministic grouping that turns reports into funding rounds. It touches no
// database, no network and no model; scripts/eval-funding.ts measures it against the labelled samples in
// tests/fixtures/funding/, and docs/funding-rules.md records the rules, the numbers and the gates. The later engine
// ticket ports these rules into modules/funding and verifies them through the database-to-API seam; this file is the
// reference it is measured against, not code to import from the engine.
import { beijingDate, beijingTime } from "@aihot/contracts/time";

export interface Report {
  id: string;
  title: string;
  summary: string;
  source: { id: string; name: string };
  /** ISO instant. A date-only source is stored at its midnight (Beijing midnight for these sources). */
  publishedAt: string;
  /** When the site took it in; the late tie-break. */
  timelineAt?: string;
  tags?: string[];
}

export type Kind = "confirmed" | "rumour" | "negative" | "roundup";
export type Tier = "fuzzy" | "approximate" | "exact";

export interface Amount { text: string; tier: Tier; currency: string }

export interface Parsed {
  kind: Kind;
  /** Why the report is not a confirmed round (the admin metric's reason), or why a field was left empty. */
  reason: string | null;
  company: string | null;
  /** Names the company key is compared on, by equality (nameKey): the title's name, its bracketed alias, a full name the summary ties to it. */
  names: string[];
  label: { display: string; key: string; multi: boolean };
  amount: Amount | null;
  investors: string[] | null;
}

// ---------------------------------------------------------------- text helpers

const nfkc = (s: string) => s.normalize("NFKC");
/** Comparison form: full-width folded, lower-case latin, no spaces or quotes. */
export function normalizeName(s: string): string {
  return nfkc(s).toLowerCase().replace(/[\s"'“”‘’「」『』《》·・]/g, "");
}

const REGIONS = "北京|上海|天津|重庆|深圳|广州|杭州|苏州|南京|无锡|常州|宁波|合肥|武汉|成都|西安|长沙|郑州|济南|青岛|厦门|福州|珠海|东莞|佛山|昆山|嘉兴|绍兴|扬州|连云港|大连|沈阳|哈尔滨|长春|石家庄|太原|南昌|贵阳|昆明|南宁|海口|兰州|西宁|银川|乌鲁木齐|呼和浩特|拉萨|香港|澳门|台湾|江苏|浙江|广东|山东|河南|河北|湖北|湖南|四川|福建|安徽|江西|陕西|山西|辽宁|吉林|黑龙江|云南|贵州|广西|海南|甘肃|青海|宁夏|新疆|内蒙古|西藏|中国|美国|英国|日本|韩国|德国|法国|新加坡|开曼";
/** A parenthesis that only names a place (（上海）, （中国）) is a note, not an alias. */
const REGION_NOTE = new RegExp(`^(?:${REGIONS})(?:市|省)?$`);
const LEGAL_SUFFIX = /(?:股份有限公司|有限责任公司|有限公司)$/;
const LEGAL_NAME = String.raw`[一-鿿A-Za-z0-9()（）·&.\- ]{2,40}?(?:股份有限公司|有限责任公司|有限公司)`;

/**
 * The compared form of a full name (ADR-0003, revised 2026-12-07): full-width folded, latin lower-cased, no spaces,
 * no outer quotes, and the legal suffix (股份有限公司, 有限责任公司, 有限公司) dropped. Nothing else is cut: mixed
 * Chinese-latin names, place prefixes and industry words (科技, 生物, 机器人) stay, so 远山科技 ≠ 远山生物.
 */
export function nameKey(s: string): string {
  const n = nfkc(s).toLowerCase().replace(/\s+/g, "").replace(/^["'“”‘’「」『』《》]+|["'“”‘’「」『』《》]+$/g, "");
  const bare = n.replace(LEGAL_SUFFIX, "");
  return bare.length >= 2 ? bare : n;
}

/**
 * Every name a report's company is compared on, by exact equality only: the title's name, an alias the title puts in
 * brackets (not a place note), and a full name the summary explicitly ties to it (「全称为…」「…（以下简称“X”）」
 * 「…（X）」). A legal name that is merely mentioned in the summary is not added.
 */
function titleLegalName(company: string): string | null {
  const plain = nfkc(company);
  if (LEGAL_SUFFIX.test(plain)) return plain;
  const alias = /\(([^)]+)\)$/.exec(plain);
  const base = alias && plain.slice(0, alias.index).trim();
  return base && LEGAL_SUFFIX.test(base) ? base : null;
}

function namesOf(company: string, summary: string): string[] {
  const out = new Set<string>();
  const add = (s: string | undefined) => {
    const n = s ? nameKey(s) : "";
    if (n.length >= 2) out.add(n);
  };
  const plain = nfkc(company);
  const legal = titleLegalName(company);
  add(legal ?? plain.replace(/\([^)]*\)/g, ""));
  const notes = legal ? plain.slice(legal.length) : plain;
  for (const m of notes.matchAll(/\(([^)]+)\)/g)) if (!REGION_NOTE.test(m[1]!.trim())) add(m[1]);
  const own = new Set(out);
  const text = nfkc(summary);
  // 「上海某某科技有限公司（以下简称“某某”）」「上海某某科技有限公司（某某）」 and the reverse 「某某（上海某某科技有限公司）」.
  const alias = String.raw`["“「]?([^）)"”」，,。；;]{2,20}?)["”」]?`;
  for (const m of text.matchAll(new RegExp(String.raw`(${LEGAL_NAME})(?:[（(](?:以下简称|下称|简称)?[：:]?${alias}[）)]|[，,]?(?:以下简称|下称|简称)[：:]?${alias}(?=[，,。；;）)]|$))`, "g"))) {
    const legal = trimLead(m[1]!);
    if (own.has(nameKey(m[2] ?? m[3]!))) add(legal);
  }
  for (const m of text.matchAll(new RegExp(String.raw`([^，,。；;（(]{2,20})[（(](${LEGAL_NAME})[）)]`, "g"))) {
    if (own.has(nameKey(trimLead(m[1]!)))) add(m[2]);
  }
  // 「某某…公司全称为上海某某科技有限公司」: the full name of the report's subject.
  const fullName = new RegExp(String.raw`^(.{2,40}?)(?:的)?(?:公司|工商)?全称(?:为|是)?[：:]?["“「"]?(${LEGAL_NAME})`);
  for (const clause of text.split(/[，,。；;]/)) {
    const m = fullName.exec(clause.trim());
    if (m && own.has(nameKey(m[1]!))) add(m[2]);
  }
  return [...out].sort();
}

/** A legal name found in running text without the words before it: 「AI教育科技企业北京途识科技有限公司」 → 北京途识科技有限公司. */
function trimLead(s: string): string {
  return s.replace(/^.*(?:企业|品牌|厂商|平台|初创|宣布|公告|旗下|子公司)(?=[一-鿿A-Za-z]{2})/, "").trim();
}

// ---------------------------------------------------------------- round labels

const LATIN_LABEL = String.raw`(?:pre-?\s?)?[A-Ha-h](?:\d+|\+{1,2})?`;
const CJK_LABEL = String.raw`(?:天使|种子)\+*`;
const ONE_LABEL = `(?:${LATIN_LABEL}|${CJK_LABEL}|pre-?ipo|Pre-?IPO)`;
const SEP = String.raw`\s*(?:轮)?\s*(?:[、/,，]|和|及|与|以及)\s*`;
const LABEL_RUN = new RegExp(String.raw`(?<![A-Za-z0-9])(${ONE_LABEL}(?:${SEP}${ONE_LABEL})*)\s*(轮|系列|融资|投资|[两二三四五]轮)?`, "gi");

function keyOf(label: string): string {
  const t = nfkc(label).replace(/\s+/g, "");
  if (/^pre-?ipo$/i.test(t)) return "Pre-IPO";
  const pre = /^pre-?(.*)$/i.exec(t);
  if (pre) return `Pre-${pre[1]!.toUpperCase()}`;
  if (/^[a-h]/i.test(t)) return t[0]!.toUpperCase() + t.slice(1);
  return t;
}

/** Label runs in reading order, each a list of keys (several = one report announcing several rounds). */
function labelRuns(raw: string): { end: number; display: string; keys: string[]; latest?: boolean; jointTotal?: boolean }[] {
  const text = nfkc(raw);
  const runs: { at: number; end: number; display: string; keys: string[]; latest?: boolean; jointTotal?: boolean }[] = [];
  for (const m of text.matchAll(LABEL_RUN)) {
    const run = m[1]!;
    const tail = m[2] ?? "";
    const before = text.slice(0, m.index);
    const after = text.slice(m.index! + m[0].length);
    if (/(?:计划|拟|将于|将(?=完成)|筹备|启动|寻求|洽谈)(?:推进|开展|启动|完成|展开)?\s*$/.test(before) && doneIn(before)) continue;
    if (/^\s*(?:或(?:于|将|在|下周|本周|月底|月内|最快|仍|未)|尚未|仍在|预计|有望|即将|将于|待定)/.test(after)) {
      // An amount hedge describes the disclosed round without making its stage pending.
      const hedge = /^\s*(有望|预计|或将)/.exec(after);
      if (!hedge || !AMOUNT_AFTER.test(after.slice(hedge[0].length))) continue;
    }
    const parts = run.split(new RegExp(SEP, "i")).map((p) => p.trim()).filter(Boolean);
    const latin = parts.some((p) => /^(?:pre-?\s?)?[a-h]/i.test(p) && !/^pre-?ipo$/i.test(p));
    // A latin letter is a stage only when 轮/系列/融资 follows (AI, B端, G端 are not); 天使/种子 need 轮/融资/+ or a list.
    if (latin && !tail) continue;
    if (!latin && !tail && parts.length === 1 && !/\+/.test(run)) continue;
    if (/^(?:天使|种子)/.test(run) && !tail && /^(?:基石|投资|基金|湾)/.test(after)) continue;
    runs.push({ at: m.index!, end: m.index! + m[0].length, display: `${run.replace(/\s+/g, "")}${tail === "系列" ? "轮系列" : "轮"}`, keys: parts.map(keyOf),
      latest: new Set(parts.map(keyOf)).size === 1 && /(?:最新一轮|最后一轮)(?:为|是)?\s*$/.test(before),
      jointTotal: parts.length > 1 && !!tail && /^\s*(?:融资\s*)?(?:合计|累计|共(?!同|享|有|用|创))/.test(after),
    });
  }
  // 战略融资 / 战略投资 / 战略轮 are the strategic label; 战略注资 and 战略合作 are not a stage.
  for (const m of text.matchAll(/战略(?:融资|投资|轮)/g)) runs.push({ at: m.index!, end: m.index! + m[0].length, display: "战略融资", keys: ["战略"] });
  return runs.sort((a, b) => a.at - b.at).map(({ at: _at, ...run }) => run);
}

/** This report announces several rounds together: 连续完成, 两轮融资, 三轮天使融资 (not 第三轮, not 连续三轮投资 by an investor). */
const SEVERAL_ROUNDS = /(?:连续|先后|接连)(?:完成|获得|斩获)|(?<![第续])[两二三四五]轮[^，,。；;]{0,8}融资|多轮融资/;
/** A sentence looking back at earlier rounds, not announcing this one. */
const LOOKING_BACK = /此前|上一轮|前一轮|曾获|曾完成|之前|上轮|前轮/;
const summaryLead = (summary: string) => nfkc(summary).split(/[。；;]/)[0] ?? "";

/**
 * The merge key (docs/funding-rules.md 「一篇多轮」). Several rounds disclosed together in this report (in the title's
 * deal clause or the summary's lead sentence, not a look back): the round the source calls the latest, else the last of
 * the listed labels, else 未标注 — this outranks the title's single label. Otherwise the title's own label wins; 新一轮
 * is 未标注; a title with no stage reads the summary's lead sentence. The display keeps the source's wording.
 */
function readLabel(title: string, summary: string): Parsed["label"] {
  const deal = dealClause(nfkc(title));
  const lead = summaryLead(summary);
  const leadAnnounces = !LOOKING_BACK.test(lead);
  const titleRuns = labelRuns(deal);
  const titleKeys = titleRuns.flatMap((r) => r.keys);
  const leadRuns = leadAnnounces ? labelRuns(lead) : [];
  const leadKeys = leadRuns.flatMap((r) => r.keys);
  const joint = SEVERAL_ROUNDS.test(deal) || titleKeys.length > 1 || (leadAnnounces && SEVERAL_ROUNDS.test(lead));
  // A headline series label is not a specific round.
  const jointTotal = titleRuns.length === 0 || /轮\s*系列/.test(deal)
    ? leadRuns.find((run) => run.jointTotal) : undefined;
  const latest = titleRuns.find((run) => run.latest) ?? leadRuns.find((run) => run.latest);
  if ((joint || jointTotal) && latest) return { display: latest.display, key: latest.keys[0]!, multi: true };
  if (joint) {
    if (titleKeys.length > 1) return { display: titleRuns.map((r) => r.display).join("、"), key: titleKeys[titleKeys.length - 1]!, multi: true };
    if (!jointTotal) {
      if (leadKeys.length > 1) return { display: leadRuns.map((r) => r.display).join("、"), key: leadKeys[leadKeys.length - 1]!, multi: true };
      return { display: titleRuns[0]?.display ?? "多轮", key: "未标注", multi: true };
    }
  }
  // A contiguous list with a joint total is itself a disclosure, even without 连续完成 or 两轮.
  if (jointTotal) return { display: jointTotal.display, key: jointTotal.keys.at(-1)!, multi: true };
  if (titleRuns.length) return { display: titleRuns[0]!.display, key: titleKeys[0]!, multi: false };
  // 新一轮 in the title says the source does not know the stage; the summary is not asked.
  if (/新一?轮/.test(deal)) return { display: "新一轮", key: "未标注", multi: false };
  if (!leadRuns.length) return { display: "未标注", key: "未标注", multi: false };
  return { display: leadRuns[0]!.display, key: leadRuns[0]!.keys[0]!, multi: false };
}

// ---------------------------------------------------------------- deal clause, kind, company

const DONE = /(?:已经|已|正式|成功|顺利|宣布)?(?:(?<!将)完成|获得|获|斩获|拿下|收获|再获|又获|喜获|落地|交割|官宣)/;
/** 「获…扶持」「再获加码」: 获 with a non-funding object is not a completed round. */
const NOT_A_ROUND = /^[^，,\s]{0,10}?(?:扶持|补贴|奖励|大奖|认证|批复|资质)|^加码(?:\s|$)/;
const PENDING = /(?:正在|正)?(?:洽谈|商谈|谈判|接洽|接触|寻求|筹划|筹备|酝酿|考虑|计划|拟|正在|正进行|即将|或将|有望|将完成|预计|准备|启动|开启|开始|拟议|传闻|据传|被曝|曝出|曝|传出|商讨|磋商|接近敲定|最快|逼近)/;
/** A source word opening the deal clause. A bare 传 only before a latin name within a few characters (传OpenAI, 传国防科技新贵Anduril; 传音 stays a name). */
const ATTRIBUTION = /^(?:据悉|消息称|消息人士称|知情人士(?:称|透露)?|据报道|报道称|据传|传闻|传(?=[^，,\s完获融轮]{0,8}[A-Za-z]{2}))[，,：:\s]*/;
const NEGATIVE = /(?:融资|投资|交易|增资|募资|上市|IPO)[^，,。；;]{0,8}(?:遇阻|受阻|搁浅|告吹|终止|叫停|破裂|生变|失败|流产|暂停|拦路虎|难以到位|砍掉|暴雷)|(?:遇阻|受阻|搁浅|告吹|叫停|破裂|生变|推迟)[^，,。；;]{0,4}(?:融资|投资|交易|增资|上市|IPO)|下调[^，,。；;]{0,6}融资(?:目标|规模|额)/;
const ROUNDUP = /(?:一周|本周|上周|每周|周报|日报|早报|晚报|快报|速览|盘点|汇总|合集|一览|月报|周刊)[^，,]{0,6}(?:融资|投融|获投|被投)|(?:融资|投融|获投|被投)[^，,]{0,4}(?:周报|日报|早报|晚报|快报|速览|盘点|汇总|合集|一览|月报|榜单)|\d+\s*家(?:公司|企业|机构|初创)?[^，,]{0,6}(?:获投|融资|获得投资)|\d+\s*起(?:投融资|融资)|(?:这些|哪些)(?:企业|公司)|附名单|战报/;
/** 「有望超40亿元」「估值预计…」: these hedges then modify the amount or valuation, not the deal. 洽谈、拟、将完成 before an amount stay hedges on the deal. */
// A bare 拟 inside a name is not a transaction hedge.
const PLANNED_ACTION = /^\s*(?:完成|融资|募资|筹资|筹集|募集|增资|领投|跟投|投资|注资|入股|获|收购|向|对|进行|启动|参与|引入|关闭|交割|新一?轮|[\d一二三四五六七八九十百千万亿]|(?:Pre-)?[A-H][+\d]*\s*轮)/i;
function plansTransaction(rest: string): boolean {
  // 「华拟投资完成B轮融资」: 投资 belongs to the name when a complete financing predicate follows.
  return PLANNED_ACTION.test(rest) && !/^投资\s*(?:宣布|正式|已)?完成[^，,。；;]*(?:融资|募资)(?!\s*的)/.test(rest);
}
const AMOUNT_HEDGE = /^(?:有望|预计|或将)$/;
const AMOUNT_AFTER = /^\s*(?:超过?|逾|达到?|突破|至|近|约|上|过|翻倍|数)?\s*(?:\d|[一二三四五六七八九十百千万亿]+(?:元|美元)|估值)/;
const DEAL_WORD = /融资|募资|投资|轮|增资|领投|入股|注资|筹集|融到|获投/;
const INVESTOR_VERB = /(?:联合领投|共同领投|领投|独家投资|战略投资|联合投资|投资|注资|入股|参投|加注)/;

/** The clause of a title that carries the deal (the rest are add-ons: 专注…, 估值…, 用于…). */
function dealClause(title: string): string {
  const clauses = nfkc(title).split(/[，,；;。!！|｜]|\s[-—–]\s/).map((c) => c.trim()).filter(Boolean);
  // A valuation-only clause (估值或超7800亿元！…被曝寻求千亿融资) is a deal clause only when no clause names the deal.
  return clauses.find((c) => DEAL_WORD.test(c)) ?? clauses.find((c) => /估值/.test(c)) ?? clauses[0] ?? "";
}

/** The completion verb of a clause, skipping 获 with a non-funding object (获政府资金扶持, 再获加码). */
function doneIn(text: string): RegExpExecArray | null {
  for (const m of text.matchAll(new RegExp(DONE.source, "g"))) {
    if (m[0].endsWith("完成") && /(?:拟|计划|将)\s*$/.test(text.slice(0, m.index))) continue;
    if (!NOT_A_ROUND.test(text.slice(m.index + m[0].length))) return m as RegExpExecArray;
  }
  return null;
}

function kindOf(title: string): { kind: Kind; reason: string | null } {
  const t = nfkc(title);
  const clause = dealClause(t);
  // Only the deal clause: 「完成A轮融资，上一轮融资失败后重启」 is a confirmed round.
  if (NEGATIVE.test(clause)) return { kind: "negative", reason: "负面进展" };
  if (ROUNDUP.test(t)) return { kind: "roundup", reason: "汇总标题" };
  const body = clause.replace(ATTRIBUTION, "");
  const attributed = body !== clause;
  const done = doneIn(body);
  // A hedge counts only before the completion verb and only when it is not about the amount or valuation.
  for (const m of body.matchAll(new RegExp(PENDING.source, "g"))) {
    if (done && m.index! > done.index) break;
    const rest = body.slice(m.index! + m[0].length);
    if (m[0] === "拟" && !plansTransaction(rest)) continue;
    if (AMOUNT_HEDGE.test(m[0]) && AMOUNT_AFTER.test(rest)) continue;
    if (/^(?:用于|投入|建设|扩产|募投)/.test(rest)) continue;
    // 「拟最快上半年启动IPO」: a hedge on a listing, not on this funding.
    if (/^[^，,]{0,8}(?:IPO|上市)/.test(rest)) continue;
    return { kind: "rumour", reason: `传闻措辞「${m[0]}」` };
  }
  if (attributed && !done) return { kind: "rumour", reason: "仅有消息来源、没有完成动词" };
  return { kind: "confirmed", reason: null };
}

const LEADING_NOISE = /^(?:独家|重磅|首发|快讯|36氪首发|首家|最新|突发|今日|刚刚)[|｜:：丨\s]*/;
const DESCRIPTOR = /^.*(?:旗下|子公司|孙公司|控股的|分拆的|孵化的|(?<=[一-鿿A-Za-z])(?:企业|品牌|公司|供应商|厂商|开发商|独角兽|服务商|平台|初创|新锐|明星))(?=[一-鿿A-Za-z「“"])/;
const TRAILING_NOISE = /(?:据悉|据报道|据传|消息称|被曝|已经|已|宣布|正式|近日|今日|日前|再次|又|再|也|即将|首次|成功|顺利|连续|先后|于\d{1,2}月\d{1,2}日|\d{1,2}月\d{1,2}日)+$/;

function readCompany(title: string): { name: string | null; several?: boolean } {
  const t = nfkc(dealClause(title)).replace(ATTRIBUTION, "").replace(LEADING_NOISE, "").replace(ATTRIBUTION, "");
  const quoted = /「([^」]{2,30})」/.exec(t);
  const done = doneIn(t);
  const pending = [...t.matchAll(new RegExp(PENDING.source, "g"))].find((m) =>
    m[0] !== "拟" || plansTransaction(t.slice(m.index + m[0].length)));
  const cut = [done?.index, pending?.index].filter((n): n is number => n !== undefined && n > 0);
  let subject: string | null = null;
  const investment = done && new RegExp(String.raw`^\s*对\s*(.{2,30}?)(?:的)?\s*((?:${ONE_LABEL})\s*轮|战略)\s*投资`, "i").exec(t.slice(done.index + done[0].length));
  if (investment) subject = investment[1]!;
  else if (quoted && (cut.length === 0 || quoted.index < Math.min(...cut))) subject = quoted[1]!;
  // An investor as the subject of a hedge, 「甲拟领投」「乙拟向」, says nothing certain about the company: left empty.
  else if (cut.length && pending && pending.index === Math.min(...cut) && /^(?:领投|投资|注资|入股|增持|收购|向|对)/.test(t.slice(pending.index + pending[0].length))) subject = null;
  // Before the verb, and before a deal noun the verb follows: 蚂蚁旗下OceanBase首轮融资有望超40亿元.
  else if (cut.length) subject = t.slice(0, Math.min(...cut)).replace(/(?:(?:首|新一?|[A-Za-z]\+*|\d)轮|融资).*$/, "");
  else {
    // No verb. An investor as the subject, "红杉中国领投某公司A轮", names the company after the investor's verb;
    // otherwise the name stands before the deal noun: 天机智能宣布融资10亿, 某公司融资数亿元.
    const inv = INVESTOR_VERB.exec(t);
    const noun = /(?:(?:首|新一?|[A-Za-z]\+*|\d)轮|融资)/.exec(t);
    if (inv && (!noun || inv.index < noun.index)) {
      const after = t.slice(inv.index + inv[0].length).replace(/^(?:了|的)/, "");
      const m = /^(.{2,20}?)(?:的)?(?:新一?轮|[A-Za-z0-9+\-]*轮|融资|战略)/.exec(after);
      subject = m ? m[1]! : null;
    } else if (noun && noun.index > 0) subject = t.slice(0, noun.index);
  }
  if (!subject) return { name: null };
  subject = subject.replace(/^[“"]([^”"]{1,12})[”"]/, "").replace(DESCRIPTOR, "").replace(TRAILING_NOISE, "").trim();
  subject = subject.replace(/^[“"「『]|[”"」』]$/g, "").trim();
  // Two organisations joined by 、和与 in the subject: a roundup or a co-subject, never guessed.
  if (/[、]|(?<=[一-鿿]{2})[和与及](?=[一-鿿]{2})/.test(subject)) return { name: null, several: true };
  if (subject.length < 2 || subject.length > 30 || /融资|\d+亿|\d+万/.test(subject)) return { name: null };
  return { name: subject };
}

// ---------------------------------------------------------------- amount and investors

const CURRENCY = "美元|美金|欧元|港元|港币|英镑|日元|新加坡元|元";
const AMOUNT = new RegExp(String.raw`(超过|将近|近|约|超|逾|过|上|达|突破)?\s*((?:\d+(?:\.\d+)?\s*)?[数十百千]{0,3}\s*(?:万|亿)(?:多|余)?(?:\s*级)?)\s*(${CURRENCY})?(\s*人民币)?(?:\s*级)?`, "g");
const NOT_THIS_ROUND = /(?:共计|总计|估值|营收|收入|销售额|利润|投前|投后|此前|上一轮|前一轮|有望|预计|或超|或达|计划)[^，,。；;]{0,6}$/;

function amountsIn(text: string): (Amount & { index: number; end: number })[] {
  const out: (Amount & { index: number; end: number })[] = [];
  for (const m of nfkc(text).matchAll(AMOUNT)) {
    const [whole, prefix = "", num = "", currency = "", rmb = ""] = m;
    const n = num.replace(/\s+/g, "");
    // 万 and 亿 alone are not an amount (万象, 亿航): a digit, 数, a currency or 级 must come with them.
    if (!currency && !rmb && !/级/.test(whole) && !/\d|数/.test(n)) continue;
    const foreign = currency === "美金" ? "美元" : currency && currency !== "元" ? currency : null;
    out.push({
      text: `${prefix}${n}${foreign ?? (currency || rmb ? "元" : "")}`,
      tier: /数|级|多/.test(whole) ? "fuzzy" : prefix || /余|多/.test(whole) ? "approximate" : "exact",
      currency: foreign ?? "人民币",
      index: m.index!,
      end: m.index! + whole.length,
    });
  }
  return out;
}

function historicalTotal(text: string, amountAt: number): boolean {
  const before = text.slice(0, amountAt);
  const local = before.split(/[，,。；;]/).at(-1) ?? "";
  if (!/累计|累积|共计|总计|合计|总额|总金额/.test(local)) return false;
  if (/(?:成立以来|迄今|至今|截至|至此|近[一两二三四五六七八九十半\d]+(?:个)?[年月]|(?:本轮|本次|此轮)(?:融资|投资|交易)后)/.test(before)) return true;
  if (/共计|总计/.test(local)) return true;
  const after = text.slice(amountAt).split(/[，,。；;]/)[0] ?? "";
  const unscoped = !/(?:本轮|本次|此轮|单轮)/.test(local) && !labelRuns(local + after).length;
  return unscoped && (/累计|累积/.test(local) || /目前/.test(before));
}

function notThisRound(clause: string, amountAt: number): boolean {
  const before = clause.slice(0, amountAt);
  return historicalTotal(clause, amountAt) || NOT_THIS_ROUND.test(before) ||
    [...before.matchAll(/拟(?=[^，,。；;]{0,6}$)/g)].some((m) => plansTransaction(clause.slice(m.index + m[0].length)));
}

/** A total must directly qualify a list of stages or an explicitly stated multi-round series. */
function aggregateBefore(before: string): boolean {
  const clause = before.split(/[，,。；;]/).at(-1) ?? "";
  const marker = /(?:合计|共计|总计|累计|累积|总金额|总额|共)(?:\s*(?:融资|募资|增资|募集|筹集|金额|现金|人民币|为|达))*\s*$/.exec(clause);
  if (!marker) return false;
  const scope = clause.slice(0, marker.index).replace(/(?:融资|募资|增资)\s*$/, "").trimEnd();
  return /(?:轮系列|[两二三四五多]\s*轮)$/.test(scope) ||
    labelRuns(scope).some((run) => run.keys.length > 1 && run.end === scope.length);
}

/** A clause that explicitly identifies the chosen last round: 「天使+轮由…」「最新一轮…」. */
function ofLastRound(clause: string, key: string): boolean {
  if (/^(?:其中)?(?:最新一轮|最后一轮|最新(?=引入|由|获))/.test(clause)) return true;
  const m = new RegExp(String.raw`^(?:其中)?(${ONE_LABEL})\s*轮`, "i").exec(clause);
  return !!m && key !== "未标注" && keyOf(m[1]!) === key;
}

function readAmount(title: string, summary: string, label: Parsed["label"]): Amount | null {
  // Several rounds: an amount only when a clause ties it to the last round (a total of the rounds is not this round's).
  if (label.multi) {
    const clauses = nfkc(summary).split(/[。；;]/).slice(0, 2).flatMap((sentence) => sentence.split(/[，,]/));
    for (const raw of clauses) {
      const clause = raw.trim();
      if (!ofLastRound(clause, label.key)) continue;
      const a = amountsIn(clause).find((x) => {
        const before = clause.slice(0, x.index);
        const stages = labelRuns(before).flatMap((run) => run.keys);
        return stages.every((key) => key === label.key) && !/^\s*的/.test(clause.slice(x.end)) &&
          !notThisRound(clause, x.index) && !aggregateBefore(before);
      });
      if (a) return strip(a);
    }
    return null;
  }
  const t = nfkc(title);
  const deal = dealClause(t);
  const dealAt = t.indexOf(deal);
  const totalValue = (text: string) => amountText(text).replace(/^达/, "");
  const totals = new Set<string>();
  const sentences = nfkc(summary).split(/[。；;]/);
  for (const sentence of sentences) {
    for (const amount of amountsIn(sentence)) {
      if (historicalTotal(sentence, amount.index) || aggregateBefore(sentence.slice(0, amount.index))) {
        totals.add(totalValue(amount.text));
      }
    }
  }
  const pick = (text: string, base: number, whole: string) => amountsIn(text).find((a) => {
    const before = whole.slice(0, base + a.index);
    return !notThisRound(whole, base + a.index) && !aggregateBefore(before);
  });
  const fromTitle = pick(deal, dealAt, t);
  // A headline can omit the aggregate qualifier. A separately stated current amount in the summary still counts.
  if (fromTitle && (!totals.has(totalValue(fromTitle.text)) || /(?:本轮|本次|此轮|单轮)/.test(deal))) return strip(fromTitle);
  const first = sentences[0] ?? "";
  for (const clause of first.split(/[，,]/)) {
    if (!/融资|募资|增资|投资/.test(clause)) continue;
    if (/^\s*(?:投资方|投资人|领投方|跟投方)/.test(clause) && doneIn(clause)) continue;
    const at = first.indexOf(clause);
    const found = pick(clause, at, first);
    if (found && (!totals.has(totalValue(found.text)) || /(?:本轮|本次|此轮|单轮)/.test(clause) || doneIn(clause))) return strip(found);
  }
  return null;
}

const strip = (a: Amount & { index?: number }): Amount => ({ text: a.text, tier: a.tier, currency: a.currency });

const GENERIC_INVESTOR = /^(?:多家|知名|头部|国际|若干|一家|数家|多位|其他|部分|产业|专业|地方|全球|国内|海外|老股东$|新股东$|现有股东$|原有股东$|个人$|高净值个人$)|(?:^[省市区县、和及与]+[两二三四]级基金$|机构|投资方|投资人们|股东|资本方|产业方|资方|合作伙伴|国资平台|现有方|新投资方|相关方|参与方)$/;
/**
 * A verb that closes a list of this round's investors: 「由甲领投、乙跟投」「丙等联合投资」「老股东丁加码」. A bare 投资
 * closes only at the end of the clause: before 「、」 it ends a name (建投投资、梁创投等机构跟投).
 */
const INVESTOR_CLOSE = /(?:联合领投|共同领投|领投|独家投资|联合投资|共同投资|共同出资|联合出资|共同参与|战略投资|联手加注|持续加注|继续追加投资|追加投资|继续追加|超额跟投|跟投|参投|追投|继投|跟进|加码|加注|入局|入股|注资|参与|出资)(?=$|[、])|投资$/g;
const LIST_OPEN = /^(?:其中)?(?:本轮|此轮|本次|最新一轮|最新)?(?:新增|引入)?(?:产业)?(?:投资方|投资者|投资机构|出资方)(?:包括|为|含|有|涵盖|系)?|^股东阵容[^，]*?(?:包括|涵盖)|^(?:其中)?(?:本轮|本次|最新一轮)?(?:新增|引入)/;
/** An amount inside a would-be name (「以2亿元领投」): the clause is about money, not an investor. 国元创新、元禾原点 stay. */
const AMOUNT_IN_NAME = /(?:\d+(?:\.\d+)?|[一二三四五六七八九十百千]+|数)\s*[十百千]?\s*(?:万|亿)?\s*(?:元|美元|美金|欧元)/;

function cleanInvestor(raw: string): string | null {
  const name = raw
    .replace(/[（(][^）)]*[）)]/g, "")
    .replace(/^.*(?:旗下|管理的|子公司|孙公司)/, "")
    .replace(/^(?:本轮|本次|此轮|由|获|并|及|以及|和|与|老股东|新股东|现有股东|股东|新投资方|投资方|知名|还有)+/, "")
    .replace(/^[一-鿿]{0,8}?(?:投资机构|机构)\s*(?=[A-Za-z])/, "")
    .replace(/^(?:新加坡|美国|日本|中东|欧洲|英国|德国|法国|韩国)(?=[A-Za-z])/, "")
    .replace(/等.*$/, "")
    .replace(/[两三四五多数](?:名|家|位).*$/, "")
    .replace(/(?:作为|分别|均为|持续|继续|联合|共同|超额|联手)$/, "")
    .replace(/\s+/g, " ")
    .trim();
  if (name.length < 2 || name.length > 24 || GENERIC_INVESTOR.test(name)) return null;
  if (AMOUNT_IN_NAME.test(name) || /融资|轮|[\d一二三四五六七八九十]+(?:万|亿)|公司$|有限公司|估值|资金|产品|用于|团队|创办|成立|孵化|发起/.test(name)) return null;
  return name;
}

/**
 * This round's investors from the summary's first two sentences: lists that a closing verb ends or that 投资方为 /
 * 引入 opens (an adviser's clause, 「甲担任财务顾问」, has neither). From a clause about earlier rounds (此前…) to the end
 * of its sentence nothing is read, unless a clause starts again with 本轮. Several rounds in one report: only clauses
 * the text ties to the last round.
 */
function readInvestors(summary: string, label: Parsed["label"]): string[] | null {
  const found: string[] = [];
  const add = (list: string) => {
    // 和/及/与 join two investors only when both sides are names themselves: 云和资本 and 中和资本 stay whole.
    const parts = list.replace(/^(?:由|获)/, "").split(/[、]|以及/).flatMap((p) => {
      const halves = p.split(/和|及|与/);
      const names = halves.every((h) => h.trim().length >= 2) ? halves : [p];
      return names.flatMap((name) => {
        const joint = name.split("联合");
        const institution = /^(?!投资基金$|创投基金$|产业基金$|私募基金$|股权基金$)\S{2,}(?:资本|基金|创投|投资|产投|金控)$/;
        return joint.length === 2 && joint.every((part) => institution.test(part.trim()) && cleanInvestor(part)) ? joint : [name];
      });
    });
    for (const part of parts) {
      const name = cleanInvestor(part);
      if (name && !found.some((f) => normalizeName(f) === normalizeName(name))) found.push(name);
    }
  };
  for (const sentence of nfkc(summary).split(/[。；;]/).slice(0, 2)) {
    let back = false;
    for (const raw of sentence.split(/[，,]/)) {
      const clause = raw.trim();
      if (/^(?:本轮|本次)/.test(clause)) back = false;
      if (/(?:此前|上一轮|前一轮|曾获|曾参与|之前|上轮|前轮)/.test(clause)) back = true;
      if (back) continue;
      const latestInvestor = /^(?:其中)?最新(?:产业)?投资方(?:为|包括)/.test(clause);
      if (label.multi && !latestInvestor && !ofLastRound(clause, label.key)) continue;
      if (doneIn(clause) && !/^(?:由|获)/.test(clause)) continue;
      const body = label.multi ? clause.replace(new RegExp(String.raw`^(?:其中)?(?:${ONE_LABEL})\s*轮`, "i"), "") : clause;
      const open = LIST_OPEN.exec(body);
      if (open) { add(body.slice(open[0].length).replace(/(?:作为|担任|为).*$/, "")); continue; }
      let from = 0;
      for (const m of body.matchAll(INVESTOR_CLOSE)) {
        add(body.slice(from, m.index));
        from = m.index! + m[0].length + 1;
      }
    }
  }
  return found.length ? found : null;
}

// ---------------------------------------------------------------- one report

/**
 * One report. `composite` is the engine's own judgement (analyses scope = composite) when the caller has it. The
 * roundup table (docs/funding-rules.md): a roundup title, or a title listing several companies, is a roundup; a
 * composite scope is a roundup only when the title shows no single deal (one company with a stage or an amount).
 */
export function parseReport(r: Pick<Report, "title" | "summary"> & { composite?: boolean }): Parsed {
  let { kind, reason } = kindOf(r.title);
  const read = kind === "roundup" ? { name: null } : readCompany(r.title);
  if (read.several) { kind = "roundup"; reason = "标题列出多家公司"; }
  const company = kind === "roundup" ? null : read.name;
  const names = company ? namesOf(company, r.summary) : [];
  const label = readLabel(r.title, r.summary);
  if (r.composite && (kind === "confirmed" || kind === "rumour") && !(company && (labelRuns(dealClause(r.title)).length || amountsIn(dealClause(r.title)).length))) {
    kind = "roundup"; reason = "复合范围且标题没有单笔交易的证据";
  }
  const confirmed = kind === "confirmed";
  return {
    kind,
    reason: reason ?? (company ? null : "读不出公司"),
    company,
    names,
    label,
    amount: confirmed ? readAmount(r.title, r.summary, label) : null,
    investors: confirmed ? readInvestors(r.summary, label) : null,
  };
}

// ---------------------------------------------------------------- grouping

export const MERGE_DAYS = 30;
export const RUMOUR_DAYS = 60;

export interface Round {
  companyKey: string;
  company: string;
  label: string;
  key: string;
  firstDate: string;
  members: string[];
  publishers: string[];
  amount: Amount | null;
  amountConflict: boolean;
  investors: string[];
  supplementedOn: string | null;
}

export interface Rumour { id: string; date: string; company: string | null; companyKey: string | null; key: string; members: string[]; confirmedBy: number | null }

export interface Table { rounds: Round[]; rumours: Rumour[]; skipped: { id: string; reason: string }[] }

/** "Date-only" is how such sources store a day: exactly 00:00 at the source's zone (Beijing for these sources). */
const dateOnly = (r: Report) => beijingTime(r.publishedAt) === "00:00" && new Date(r.publishedAt).getUTCSeconds() === 0 && new Date(r.publishedAt).getUTCMilliseconds() === 0;
export const days = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
const TIER: Record<Tier, number> = { fuzzy: 0, approximate: 1, exact: 2 };
/** 「2亿元」 and 「2亿」 are one amount. */
export const amountText = (s: string) => normalizeName(s).replace(/美金/g, "美元").replace(/人民币|(?<=[万亿多余级])元$/g, "");
/** The publisher key of 「N 家报道」: publicSourceName's fold (editor notes in full-width brackets dropped). */
export const publisherOf = (name: string) => name.replace(/（[^（）]*）/g, " ").replace(/\s+/g, " ").trim();

/** The fixed processing order: Beijing date, timed before date-only, time, intake time, id. */
export function compareReports(a: Report, b: Report): number {
  const da = beijingDate(a.publishedAt), db = beijingDate(b.publishedAt);
  if (da !== db) return da < db ? -1 : 1;
  const oa = dateOnly(a) ? 1 : 0, ob = dateOnly(b) ? 1 : 0;
  if (oa !== ob) return oa - ob;
  const ta = Date.parse(a.publishedAt), tb = Date.parse(b.publishedAt);
  if (ta !== tb) return ta - tb;
  const ia = Date.parse(a.timelineAt ?? a.publishedAt), ib = Date.parse(b.timelineAt ?? b.publishedAt);
  if (ia !== ib) return ia - ib;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * The whole table from the reports, deterministic in its input set: reports are taken in compareReports order, each
 * compared only with the anchors (the first names of each company key); a report matching two or more anchors gets its
 * own key (merging abstains), so A, AB, ABC fed in any order give the same table.
 */
export function buildTable(input: Report[], opts: { mergeDays?: number; rumourDays?: number } = {}): Table {
  const mergeDays = opts.mergeDays ?? MERGE_DAYS;
  const rumourDays = opts.rumourDays ?? RUMOUR_DAYS;
  const reports = [...input].sort(compareReports);
  const parsed = new Map(reports.map((r) => [r.id, parseReport(r)]));
  const skipped: Table["skipped"] = [];
  const anchors: { key: string; names: Set<string>; legal: string | null }[] = [];
  const keyFor = (p: Parsed, create: boolean, id: string): string | null => {
    const fullName = p.company && titleLegalName(p.company);
    const legal = fullName ? nameKey(fullName) : null;
    const hits = anchors.filter((a) => {
      if (legal && a.legal && legal !== a.legal) return false;
      return p.names.some((n) => a.names.has(n));
    });
    if (hits.length === 1) return hits[0]!.key;
    if (hits.length > 1) return create ? `abstain:${id}` : null;
    if (!create) return null;
    const key = `k${anchors.length + 1}`;
    anchors.push({ key, names: new Set(p.names), legal });
    return key;
  };

  const rounds: Round[] = [];
  for (const r of reports) {
    const p = parsed.get(r.id)!;
    if (p.kind !== "confirmed") { if (p.kind !== "rumour") skipped.push({ id: r.id, reason: p.reason ?? p.kind }); continue; }
    if (!p.company) { skipped.push({ id: r.id, reason: p.reason ?? "读不出公司" }); continue; }
    const companyKey = keyFor(p, true, r.id)!;
    const date = beijingDate(r.publishedAt);
    const round = rounds.find((x) => x.companyKey === companyKey && x.key === p.label.key && days(x.firstDate, date) <= mergeDays);
    if (!round) {
      rounds.push({
        companyKey, company: p.company, label: p.label.display, key: p.label.key, firstDate: date,
        members: [r.id], publishers: [publisherOf(r.source.name)], amount: p.amount, amountConflict: false,
        investors: [...(p.investors ?? [])], supplementedOn: null,
      });
      continue;
    }
    round.members.push(r.id);
    const publisher = publisherOf(r.source.name);
    if (!round.publishers.includes(publisher)) round.publishers.push(publisher);
    let supplemented = false;
    if (p.amount) {
      const a = round.amount;
      if (!a) { round.amount = p.amount; supplemented = true; }
      else if (a.currency === p.amount.currency) {
        if (TIER[p.amount.tier] > TIER[a.tier]) { round.amount = p.amount; round.amountConflict = false; supplemented = true; }
        else if (TIER[p.amount.tier] === TIER[a.tier] && amountText(p.amount.text) !== amountText(a.text)) round.amountConflict = true;
      }
    }
    for (const i of p.investors ?? []) if (!round.investors.some((x) => normalizeName(x) === normalizeName(i))) { round.investors.push(i); supplemented = true; }
    if (supplemented && date > round.firstDate) round.supplementedOn = date;
  }

  // Rumours: one entry per company and day; the earliest confirmed round of the same company within the window
  // (dated on or after the rumour) absorbs it, unless both merge keys are known and differ.
  const rumours: Rumour[] = [];
  for (const r of reports) {
    const p = parsed.get(r.id)!;
    if (p.kind !== "rumour") continue;
    const date = beijingDate(r.publishedAt);
    const companyKey = p.company ? keyFor(p, false, r.id) : null;
    const same = rumours.find((x) => x.date === date && ((companyKey && x.companyKey === companyKey) || (p.company && x.company && normalizeName(x.company) === normalizeName(p.company))));
    if (same) { same.members.push(r.id); continue; }
    let confirmedBy: number | null = null;
    if (companyKey) {
      const candidates = rounds.map((x, i) => ({ x, i })).filter(({ x }) => x.companyKey === companyKey && x.firstDate >= date && days(date, x.firstDate) <= rumourDays)
        .sort((a, b) => (a.x.firstDate < b.x.firstDate ? -1 : a.x.firstDate > b.x.firstDate ? 1 : a.i - b.i));
      const first = candidates[0];
      if (first && !(p.label.key !== "未标注" && first.x.key !== "未标注" && first.x.key !== p.label.key)) confirmedBy = first.i;
    }
    rumours.push({ id: r.id, date, company: p.company, companyKey, key: p.label.key, members: [r.id], confirmedBy });
  }

  return {
    rounds,
    rumours,
    skipped,
  };
}
