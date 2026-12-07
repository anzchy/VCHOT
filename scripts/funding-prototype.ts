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
  /** Normalized names the company key is compared on (title name, aliases, the core of the summary's legal name). */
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

const REGIONS = "北京|上海|天津|重庆|深圳|广州|杭州|苏州|南京|无锡|常州|宁波|合肥|武汉|成都|西安|长沙|郑州|济南|青岛|厦门|福州|珠海|东莞|佛山|昆山|嘉兴|绍兴|扬州|连云港|大连|沈阳|哈尔滨|长春|石家庄|太原|南昌|贵阳|昆明|南宁|海口|兰州|西宁|银川|乌鲁木齐|呼和浩特|拉萨|香港|澳门|台湾|江苏|浙江|广东|山东|河南|河北|湖北|湖南|四川|福建|安徽|江西|陕西|山西|辽宁|吉林|黑龙江|云南|贵州|广西|海南|甘肃|青海|宁夏|新疆|内蒙古|西藏";
const REGION_PREFIX = new RegExp(`^(?:${REGIONS})(?:市|省)?`);
const REGION_PAREN = new RegExp(`[（(](?:${REGIONS})(?:市|省)?[）)]`, "g");
const LEGAL_SUFFIX = /(?:股份有限公司|有限责任公司|有限公司|集团股份|集团|控股)$/;
const GENERIC_SUFFIX = /(?:机器人|科技|技术|智能科技|信息技术|生物科技|医药科技|新材料科技|新材料|生物医药|医药|生物|电子|光电|股份)$/;

/** The distinctive part of a company name: no region prefix or note, no legal or generic suffix. */
function core(name: string): string {
  let n = nfkc(name).replace(REGION_PAREN, "").replace(/\s+/g, "");
  n = n.replace(LEGAL_SUFFIX, "");
  const stripped = n.replace(REGION_PREFIX, "");
  if (stripped.length >= 2) n = stripped;
  const bare = n.replace(GENERIC_SUFFIX, "");
  if (bare.length >= 2) n = bare;
  return normalizeName(n);
}

/** Every name a report's company is compared on. Equality only: containment is never a match (宁可认少). */
function namesOf(company: string, summary: string): string[] {
  const out = new Set<string>();
  const add = (s: string | undefined) => {
    const n = s ? normalizeName(s) : "";
    if (n.length >= 2 && !/^[a-z]$/.test(n)) out.add(n);
    const c = s ? core(s) : "";
    if (c.length >= 2) out.add(c);
  };
  const plain = nfkc(company);
  add(plain.replace(/[（(][^）)]*[）)]/g, ""));
  for (const m of plain.matchAll(/[（(]([^）)]+)[）)]/g)) if (!new RegExp(`^(?:${REGIONS})`).test(m[1]!)) add(m[1]);
  // A mixed name such as 苔源MossCode or VLAI Robotics未来动力 is also known by either half.
  const halves = plain.replace(/[（(][^）)]*[）)]/g, "").match(/[A-Za-z][A-Za-z0-9 .&-]*[A-Za-z0-9]|[一-鿿]{2,}/g) ?? [];
  if (halves.length === 2) for (const h of halves) add(h);
  // The legal name in the summary, when it carries this company's own name: 上海玻纳刻科技有限公司 for 玻纳刻.
  const own = core(plain.replace(/[（(][^）)]*[）)]/g, ""));
  for (const m of nfkc(summary).matchAll(/([一-鿿A-Za-z（）()]{2,30}?(?:股份有限公司|有限责任公司|有限公司))/g)) {
    if (own.length >= 2 && core(m[1]!) === own) add(m[1]);
  }
  return [...out].sort();
}

// ---------------------------------------------------------------- round labels

const LATIN_LABEL = String.raw`(?:pre-?\s?)?[A-Ga-g](?:\d+|\+{1,2})?`;
const CJK_LABEL = String.raw`(?:天使|种子)\+{0,2}`;
const ONE_LABEL = `(?:${LATIN_LABEL}|${CJK_LABEL}|pre-?ipo|Pre-?IPO)`;
const SEP = String.raw`\s*(?:轮)?\s*(?:[、/,，]|和|及|与|以及)\s*`;
const LABEL_RUN = new RegExp(String.raw`(?<![A-Za-z])(${ONE_LABEL}(?:${SEP}${ONE_LABEL})*)\s*(轮|系列|融资|投资)?`, "gi");

function keyOf(label: string): string {
  const t = nfkc(label).replace(/\s+/g, "");
  if (/^pre-?ipo$/i.test(t)) return "Pre-IPO";
  const pre = /^pre-?(.*)$/i.exec(t);
  if (pre) return `Pre-${pre[1]!.toUpperCase()}`;
  if (/^[a-g]/i.test(t)) return t[0]!.toUpperCase() + t.slice(1);
  return t;
}

/** Label runs in reading order, each a list of keys (several = one report announcing several rounds). */
function labelRuns(raw: string): { display: string; keys: string[] }[] {
  const text = nfkc(raw);
  const runs: { at: number; display: string; keys: string[] }[] = [];
  for (const m of text.matchAll(LABEL_RUN)) {
    const run = m[1]!;
    const tail = m[2] ?? "";
    const after = text.slice(m.index! + m[0].length, m.index! + m[0].length + 2);
    const parts = run.split(new RegExp(SEP, "i")).map((p) => p.trim()).filter(Boolean);
    const latin = parts.some((p) => /^(?:pre-?\s?)?[a-g]/i.test(p) && !/^pre-?ipo$/i.test(p));
    // A latin letter is a stage only when 轮/系列/融资 follows (AI, B端, G端 are not); 天使/种子 need 轮/融资/+ or a list.
    if (latin && !tail) continue;
    if (!latin && !tail && parts.length === 1 && !/\+/.test(run)) continue;
    if (/^(?:天使|种子)/.test(run) && !tail && /^(?:基石|投资|基金|湾)/.test(after)) continue;
    runs.push({ at: m.index!, display: `${run.replace(/\s+/g, "")}${tail === "系列" ? "轮系列" : "轮"}`, keys: parts.map(keyOf) });
  }
  // 战略融资 / 战略投资 / 战略轮 are the strategic label; 战略注资 and 战略合作 are not a stage.
  for (const m of text.matchAll(/战略(?:融资|投资|轮)/g)) runs.push({ at: m.index!, display: "战略融资", keys: ["战略"] });
  return runs.sort((a, b) => a.at - b.at).map(({ display, keys }) => ({ display, keys }));
}

const SEVERAL_ROUNDS = /(?:连续|先后|接连)完成|[两二三四五]轮(?!融资后)|多轮/;

function readLabel(title: string, summary: string): Parsed["label"] {
  const t = nfkc(title);
  const deal = dealClause(t);
  const several = SEVERAL_ROUNDS.test(deal);
  const titleRuns = labelRuns(deal);
  if (titleRuns.length) {
    const keys = titleRuns.flatMap((r) => r.keys);
    const multi = several || keys.length > 1;
    const run = titleRuns.length === 1 || !several ? titleRuns[0]! : { display: titleRuns.map((r) => r.display).join("、"), keys };
    const ks = multi && titleRuns.length > 1 ? keys : run.keys;
    return { display: run.display, key: ks[ks.length - 1]!, multi };
  }
  // 新一轮 in the title says the source does not know the stage; the summary is not asked.
  if (/新一?轮/.test(deal)) return { display: "新一轮", key: "未标注", multi: several };
  // Otherwise the summary's first sentence, where the deal is announced (later sentences tell earlier rounds).
  const first = nfkc(summary).split(/[。；;]/)[0] ?? "";
  if (/(?:此前|上一轮|前一轮)/.test(first)) return { display: "未标注", key: "未标注", multi: several };
  const runs = labelRuns(first);
  if (!runs.length) return { display: "未标注", key: "未标注", multi: several };
  const keys = several ? runs.flatMap((r) => r.keys) : runs[0]!.keys;
  return { display: several ? runs.map((r) => r.display).join("、") : runs[0]!.display, key: keys[keys.length - 1]!, multi: several || keys.length > 1 };
}

// ---------------------------------------------------------------- deal clause, kind, company

const DONE = /(?:已经|已|正式|成功|顺利|宣布)?(?:完成|获得|获|斩获|拿下|收获|再获|又获|喜获|落地|交割|官宣)/;
const PENDING = /(?:正在|正)?(?:洽谈|商谈|谈判|接洽|接触|寻求|筹划|筹备|酝酿|考虑|计划|拟|正在|正进行|即将|或将|有望|将完成|预计|准备|启动|开启|开始|拟议|传闻|据传|被曝|曝出|曝|传出)/;
const ATTRIBUTION = /^(?:据悉|消息称|消息人士称|知情人士(?:称|透露)?|据报道|报道称|据传|传闻)[，,：:\s]*/;
const NEGATIVE = /(?:融资|投资|交易|增资|募资|上市|IPO)[^，,。；;]{0,8}(?:遇阻|受阻|搁浅|告吹|终止|叫停|破裂|生变|失败|流产|暂停)|(?:遇阻|受阻|搁浅|告吹|叫停|破裂|生变)[^，,。；;]{0,4}(?:融资|投资|交易|增资)/;
const ROUNDUP = /(?:一周|本周|上周|每周|周报|日报|早报|晚报|快报|速览|盘点|汇总|合集|一览|月报|周刊)[^，,]{0,6}(?:融资|投融|获投|被投)|(?:融资|投融|获投|被投)[^，,]{0,4}(?:周报|日报|早报|晚报|快报|速览|盘点|汇总|合集|一览|月报|榜单)|\d+\s*家(?:公司|企业|机构|初创)?[^，,]{0,6}(?:获投|融资|获得投资)|\d+\s*起(?:投融资|融资)|(?:这些|哪些)(?:企业|公司)|附名单|战报/;
const AMOUNT_AFTER = /^\s*(?:超过?|逾|达到?|突破|至|近|约|上|过|翻倍|数)?\s*(?:\d|[一二三四五六七八九十百千万亿]+(?:元|美元)|估值)/;
const DEAL_WORD = /融资|募资|投资|轮|增资|估值|领投|入股|注资|筹集|融到|获投/;
const INVESTOR_VERB = /(?:联合领投|共同领投|领投|独家投资|战略投资|联合投资|投资|注资|入股|参投|加注)/;

/** The clause of a title that carries the deal (the rest are add-ons: 专注…, 估值…, 用于…). */
function dealClause(title: string): string {
  const clauses = nfkc(title).split(/[，,；;。|｜]|\s[-—–]\s/).map((c) => c.trim()).filter(Boolean);
  return clauses.find((c) => DEAL_WORD.test(c)) ?? clauses[0] ?? "";
}

function kindOf(title: string): { kind: Kind; reason: string | null } {
  const t = nfkc(title);
  if (NEGATIVE.test(t)) return { kind: "negative", reason: "负面进展" };
  if (ROUNDUP.test(t)) return { kind: "roundup", reason: "汇总标题" };
  const clause = dealClause(t);
  const body = clause.replace(ATTRIBUTION, "");
  const attributed = body !== clause;
  const done = DONE.exec(body);
  // A hedge counts only before the completion verb and only when it is not about the amount or valuation.
  for (const m of body.matchAll(new RegExp(PENDING.source, "g"))) {
    if (done && m.index! > done.index) break;
    const rest = body.slice(m.index! + m[0].length);
    if (AMOUNT_AFTER.test(rest)) continue;
    if (/^(?:用于|投入|建设|扩产|募投)/.test(rest)) continue;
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
  const done = DONE.exec(t);
  const pending = new RegExp(PENDING.source).exec(t);
  const cut = [done?.index, pending?.index].filter((n): n is number => n !== undefined && n > 0);
  let subject: string | null = null;
  if (quoted && (cut.length === 0 || quoted.index < Math.min(...cut))) subject = quoted[1]!;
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

const CURRENCY = "美元|欧元|港元|港币|英镑|日元|新加坡元|元";
const AMOUNT = new RegExp(String.raw`(超过|将近|近|约|超|逾|过|上|达|突破)?\s*((?:\d+(?:\.\d+)?\s*)?[数十百千]{0,3}\s*(?:万|亿)(?:\s*级)?)\s*(${CURRENCY})?(\s*人民币)?(?:\s*级)?`, "g");
const NOT_THIS_ROUND = /(?:累计|合计|共计|总计|累积|估值|营收|收入|销售额|利润|投前|投后|此前|上一轮|前一轮|有望|预计|或超|或达|计划|拟)[^，,。；;]{0,6}$/;

function amountsIn(text: string): (Amount & { index: number })[] {
  const out: (Amount & { index: number })[] = [];
  for (const m of nfkc(text).matchAll(AMOUNT)) {
    const [whole, prefix = "", num = "", currency = "", rmb = ""] = m;
    const n = num.replace(/\s+/g, "");
    // 万 and 亿 alone are not an amount (万象, 亿航): a digit, 数, a currency or 级 must come with them.
    if (!currency && !rmb && !/级/.test(whole) && !/\d|数/.test(n)) continue;
    const foreign = currency && currency !== "元" ? currency : null;
    out.push({
      text: `${prefix}${n}${foreign ?? (currency || rmb ? "元" : "")}`,
      tier: /数|级|多/.test(whole) ? "fuzzy" : prefix || /余|多/.test(whole) ? "approximate" : "exact",
      currency: foreign ?? "人民币",
      index: m.index!,
    });
  }
  return out;
}

function readAmount(title: string, summary: string, multi: boolean): Amount | null {
  if (multi) return null;
  const t = nfkc(title);
  const deal = dealClause(t);
  const dealAt = t.indexOf(deal);
  const pick = (text: string, base: number, whole: string) => {
    for (const a of amountsIn(text)) {
      const before = whole.slice(0, base + a.index);
      if (NOT_THIS_ROUND.test(before)) continue;
      // An amount the summary calls cumulative (三轮累计近亿元) is not this round's, even when the title drops 累计.
      if (new RegExp(`(?:累计|共计|总计)[^，,。]{0,8}${escapeRegExp(a.text.replace(/元$/, ""))}`).test(nfkc(summary))) return null;
      return a;
    }
    return undefined;
  };
  const fromTitle = pick(deal, dealAt, t);
  if (fromTitle !== undefined) return fromTitle ? strip(fromTitle) : null;
  const first = nfkc(summary).split(/[。；;]/)[0] ?? "";
  for (const clause of first.split(/[，,]/)) {
    if (!/融资|募资|增资|投资/.test(clause)) continue;
    const at = first.indexOf(clause);
    const found = pick(clause, at, first);
    if (found === null) return null;
    if (found) return strip(found);
  }
  return null;
}

const strip = (a: Amount & { index?: number }): Amount => ({ text: a.text, tier: a.tier, currency: a.currency });
const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const GENERIC_INVESTOR = /^(?:多家|知名|头部|国际|若干|一家|数家|多位|其他|部分|产业|专业|地方|全球|国内|海外|老股东$|新股东$|现有股东$|原有股东$|个人$|高净值个人$)|(?:机构|投资方|投资人们|股东|资本方|产业方|资方|合作伙伴|国资平台|现有方|新投资方|相关方|参与方)$/;
/** A verb that closes a list of this round's investors: 「由甲领投、乙跟投」「丙等联合投资」「老股东丁加码」. */
const INVESTOR_CLOSE = /(?:联合领投|共同领投|领投|独家投资|联合投资|共同投资|共同出资|联合出资|共同参与|战略投资|联手加注|持续加注|继续追加投资|追加投资|继续追加|超额跟投|跟投|参投|追投|继投|跟进|加码|加注|入局|入股|注资|参与|出资|投资)(?=$|[、])/g;
const LIST_OPEN = /^(?:本轮|此轮|本次)?(?:投资方|投资者|投资机构|出资方)(?:包括|为|含|有|涵盖|系)?|^股东阵容[^，]*?(?:包括|涵盖)|^(?:新增|引入)/;

function cleanInvestor(raw: string): string | null {
  const name = raw
    .replace(/[（(][^）)]*[）)]/g, "")
    .replace(/^.*(?:旗下|管理的|子公司|孙公司)/, "")
    .replace(/^(?:由|获|并|及|以及|和|与|老股东|新股东|现有股东|股东|新投资方|投资方|知名|还有)+/, "")
    .replace(/^[一-鿿]{0,8}?(?:投资机构|机构)\s*(?=[A-Za-z])/, "")
    .replace(/^(?:新加坡|美国|日本|中东|欧洲|英国|德国|法国|韩国)(?=[A-Za-z])/, "")
    .replace(/等.*$/, "")
    .replace(/[两三四五多数](?:名|家|位).*$/, "")
    .replace(/(?:作为|分别|均为|持续|继续|联合|共同|超额|联手)$/, "")
    .replace(/\s+/g, " ")
    .trim();
  if (name.length < 2 || name.length > 24 || GENERIC_INVESTOR.test(name)) return null;
  if (/融资|轮|[\d一二三四五六七八九十]+(?:万|亿)|元|公司$|有限公司|估值|资金|产品|用于|团队|创办|成立|孵化|发起/.test(name)) return null;
  return name;
}

/**
 * This round's investors from the summary's first two sentences: lists that a closing verb ends or that 投资方为 /
 * 引入 opens (an adviser's clause, 「甲担任财务顾问」, has neither). Sentences about earlier rounds are dropped; several
 * rounds in one report read none.
 */
function readInvestors(summary: string, multi: boolean): string[] | null {
  if (multi) return null;
  const found: string[] = [];
  const add = (list: string) => {
    // 和/及/与 join two investors only when both sides are names themselves: 云和资本 and 中和资本 stay whole.
    const parts = list.replace(/^(?:由|获)/, "").split(/[、]|以及/).flatMap((p) => {
      const halves = p.split(/和|及|与/);
      return halves.length > 1 && halves.every((h) => h.trim().length >= 2) ? halves : [p];
    });
    for (const part of parts) {
      const name = cleanInvestor(part);
      if (name && !found.some((f) => normalizeName(f) === normalizeName(name))) found.push(name);
    }
  };
  const sentences = nfkc(summary).split(/[。；;]/).slice(0, 2).filter((s) => !/(?:此前|上一轮|前一轮|曾获|曾参与|之前|上轮|前轮)/.test(s));
  for (const sentence of sentences) {
    for (const raw of sentence.split(/[，,]/)) {
      const clause = raw.trim();
      if (DONE.test(clause) && !/^(?:由|获)/.test(clause)) continue;
      const open = LIST_OPEN.exec(clause);
      if (open) { add(clause.slice(open[0].length).replace(/(?:作为|担任|为).*$/, "")); continue; }
      let from = 0;
      for (const m of clause.matchAll(INVESTOR_CLOSE)) {
        add(clause.slice(from, m.index));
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
  const label = readLabel(r.title, r.summary);
  if (r.composite && kind === "confirmed" && !(company && (labelRuns(dealClause(r.title)).length || amountsIn(dealClause(r.title)).length))) {
    kind = "roundup"; reason = "复合范围且标题没有单笔交易的证据";
  }
  const names = company ? namesOf(company, r.summary) : [];
  const confirmed = kind === "confirmed";
  return {
    kind,
    reason: reason ?? (company ? null : "读不出公司"),
    company,
    names,
    label,
    amount: confirmed ? readAmount(r.title, r.summary, label.multi) : null,
    investors: confirmed ? readInvestors(r.summary, label.multi) : null,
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
const days = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
const TIER: Record<Tier, number> = { fuzzy: 0, approximate: 1, exact: 2 };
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
  const anchors: { key: string; names: Set<string> }[] = [];
  const keyFor = (names: string[], create: boolean, id: string): string | null => {
    const hits = anchors.filter((a) => names.some((n) => a.names.has(n)));
    if (hits.length === 1) return hits[0]!.key;
    if (hits.length > 1) return create ? `abstain:${id}` : null;
    if (!create) return null;
    const key = `k${anchors.length + 1}`;
    anchors.push({ key, names: new Set(names) });
    return key;
  };

  const rounds: (Round & { start: string; primaryDate: string })[] = [];
  for (const r of reports) {
    const p = parsed.get(r.id)!;
    if (p.kind !== "confirmed") { if (p.kind !== "rumour") skipped.push({ id: r.id, reason: p.reason ?? p.kind }); continue; }
    if (!p.company) { skipped.push({ id: r.id, reason: p.reason ?? "读不出公司" }); continue; }
    const companyKey = keyFor(p.names, true, r.id)!;
    const date = beijingDate(r.publishedAt);
    const round = rounds.find((x) => x.companyKey === companyKey && x.key === p.label.key && days(x.start, date) <= mergeDays);
    if (!round) {
      rounds.push({
        companyKey, company: p.company, label: p.label.display, key: p.label.key, firstDate: date, start: date, primaryDate: date,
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
        if (TIER[p.amount.tier] > TIER[a.tier]) { round.amount = p.amount; supplemented = true; }
        else if (TIER[p.amount.tier] === TIER[a.tier] && normalizeName(p.amount.text) !== normalizeName(a.text)) round.amountConflict = true;
      }
    }
    for (const i of p.investors ?? []) if (!round.investors.some((x) => normalizeName(x) === normalizeName(i))) { round.investors.push(i); supplemented = true; }
    if (supplemented && date > round.primaryDate) round.supplementedOn = date;
  }

  // Rumours: one entry per company and day; the earliest confirmed round of the same company within the window
  // (dated on or after the rumour) absorbs it, unless both merge keys are known and differ.
  const rumours: Rumour[] = [];
  for (const r of reports) {
    const p = parsed.get(r.id)!;
    if (p.kind !== "rumour") continue;
    const date = beijingDate(r.publishedAt);
    const companyKey = p.company ? keyFor(p.names, false, r.id) : null;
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
    rounds: rounds.map(({ start: _s, primaryDate: _p, ...x }) => x),
    rumours,
    skipped,
  };
}
