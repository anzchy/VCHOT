// Deterministic derivation of financing rounds from published reports (ADR-0003).
// The rule text and baseline live in docs/funding-rules.md and scripts/funding-prototype.ts.
import { addDays, beijingDate } from "@aihot/contracts/time";
import type { FundingBucket } from "../contract.ts";
import { addFundingFields, exactFinancingAmount, fundingInvestorNames, fundingSectors, type FundingFields, type InvestorObjectEvidence } from "./fields.ts";
import { COMPLETED_ACTION_TAIL, CURRENT_FINANCING_ADVERB, doneIn, PUBLICATION_ACTION_TAIL, REGIONS, REGION_NOTE, TRAILING_SAME_DATE_ADVERB } from "./report-text.ts";

export interface FundingReport {
  article_id: string;
  revision: number;
  title: string;
  summary: string | null;
  published_at: Date;
  discovered_at: Date;
  date_only: boolean;
  tags: string[];
  composite: boolean;
}

interface Round {
  companyKey: string;
  company: string;
  mergeKey: string;
  roundLabel: string;
  filterBucket: FundingBucket;
  day: string;
  main: FundingReport;
  members: FundingReport[];
  fields: FundingFields;
  objectInvestorFallbacks: Set<string>;
}

type HeadlineRoundClause = { text: string; key: string; investorObject?: InvestorObjectEvidence };
type DealSelection = { text: string; stageText?: string; lastHeadline?: HeadlineRoundClause };
type RoundLabel = { display: string; key: string; multi?: true; headlineAmountClause?: string; investorObject?: InvestorObjectEvidence };
const nfkc = (s: string) => s.normalize("NFKC");
const LEGAL_SUFFIX = /(?:股份有限公司|有限责任公司|有限公司)$/;
const LEGAL_NAME = String.raw`[一-鿿A-Za-z0-9()（）·&.\- ]{2,40}?(?:股份有限公司|有限责任公司|有限公司)`;

/**
 * The compared form of a full name (ADR-0003, revised 2026-12-07): full-width folded, latin lower-cased, no spaces,
 * no outer quotes, and the legal suffix (股份有限公司, 有限责任公司, 有限公司) dropped. Nothing else is cut: mixed
 * Chinese-latin names, place prefixes and industry words (科技, 生物, 机器人) stay, so 远山科技 ≠ 远山生物.
 */
function nameKey(s: string): string {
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

export function namesOf(company: string, summary: string): string[] {
  const out = new Set<string>();
  const add = (s: string | undefined) => {
    const n = s ? nameKey(s) : "";
    if (n.length >= 2) out.add(n);
  };
  const plain = nfkc(company);
  const legal = titleLegalName(plain);
  add(legal ?? plain.replace(/\([^)]*\)/g, ""));
  const notes = legal ? plain.slice(legal.length) : plain;
  for (const m of notes.matchAll(/\(([^)]+)\)/g)) {
    if (!REGION_NOTE.test(m[1]!.trim())) add(m[1]);
  }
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
  // An unqualified declaration can follow the title subject across a comma within the same sentence.
  const fullName = new RegExp(String.raw`^(.*?)\s*(?:工商)?全称(?:为|是)?[：:]?["“「"]?(${LEGAL_NAME})`);
  const parts = text.split(/([，,。；;])/);
  for (let index = 0; index < parts.length; index += 2) {
    const match = fullName.exec(parts[index]!.trim());
    if (!match) continue;
    const subject = match[1]!.trim().replace(/的$/, "");
    const adjacent = index >= 2 && /^[，,]$/.test(parts[index - 1]!) && own.has(nameKey(parts[index - 2]!));
    if (own.has(nameKey(subject)) || own.has(nameKey(subject.replace(/(?:的)?公司$/, "")))
        || ((index === 0 || adjacent) && /^(?:公司|其|该公司|的)?$/.test(subject))) add(match[2]);
  }
  return [...out].sort();
}

/** A legal name found in running text without the words before it: 「AI教育科技企业北京途识科技有限公司」 → 北京途识科技有限公司. */
function trimLead(s: string): string {
  return s.replace(/^.*(?:企业|品牌|厂商|平台|初创|宣布|公告|旗下|子公司)(?=[一-鿿A-Za-z]{2})/, "").trim();
}

const LATIN_LABEL = String.raw`(?:pre-?\s?)?[A-Ha-h](?:-?\d+|\+{1,2})?`;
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
function labelRuns(raw: string, closedOnly = false) {
  const text = nfkc(raw);
  const runs: { at: number; display: string; keys: string[]; latest?: boolean; jointTotal?: boolean }[] = [];
  for (const m of text.matchAll(LABEL_RUN)) {
    const run = m[1]!;
    const tail = m[2] ?? "";
    const before = text.slice(0, m.index);
    const after = text.slice(m.index + m[0].length);
    if (closedOnly && pendingStage(before, after)) continue;
    const parts = run.split(new RegExp(SEP, "i")).map((p) => p.trim()).filter(Boolean);
    const latin = parts.some((p) => /^(?:pre-?\s?)?[a-h]/i.test(p) && !/^pre-?ipo$/i.test(p));
    // A latin letter is a stage only when 轮/系列/融资 follows (AI, B端, G端 are not); 天使/种子 need 轮/融资/+ or a list.
    if (latin && !tail) continue;
    if (!latin && !tail && parts.length === 1 && !/\+/.test(run)) continue;
    if (/^(?:天使|种子)/.test(run) && !tail && /^(?:基石|投资|基金|湾)/.test(after)) continue;
    runs.push({ at: m.index!, display: `${run.replace(/\s+/g, "")}${tail === "系列" ? "轮系列" : "轮"}`, keys: parts.map(keyOf),
      latest: new Set(parts.map(keyOf)).size === 1 && /(?:最新一轮|最后一轮)(?:为|是)?\s*$/.test(before),
      jointTotal: parts.length > 1 && /^(?:融资\s*)?(?:合计|累计|共(?!同|享))/.test(after),
    });
  }
  // 战略融资 / 战略投资 / 战略轮 are the strategic label; 战略注资 and 战略合作 are not a stage.
  for (const m of text.matchAll(/战略(?:融资|投资|轮)/g)) runs.push({ at: m.index!, display: "战略融资", keys: ["战略"] });
  return runs.sort((a, b) => a.at - b.at).map(({ at: _at, ...run }) => run);
}

const hasStageList = (clause: string) => new Set(labelRuns(clause).flatMap((run) => run.keys)).size > 1;

/** This report announces several rounds together: 连续完成, 两轮融资, 三轮天使融资 (not 第三轮, not 连续三轮投资 by an investor). */
const SEVERAL_ROUNDS = /(?:连续|先后|接连)(?:完成|获得|斩获)|(?<![第续])[两二三四五]轮[^，,。；;]{0,8}融资|多轮融资/;
/** A sentence looking back at earlier rounds, not announcing this one. */
const LOOKING_BACK = /此前|上一轮|前一轮|曾获|曾完成|之前|上轮|前轮/;
function pendingStage(before: string, after: string): boolean {
  const hedge = /^\s*(?:或(?:于|将|在|下周|本周|月底|月内|最快|仍|未)|尚未|仍在|预计|有望|即将|将于|待定)/.exec(after);
  if (hedge && !(/^(?:有望|预计|或将)$/.test(hedge[0].trim()) && AMOUNT_AFTER.test(after.slice(hedge[0].length)))) return true;
  const plan = /(?:计划|拟|将于|将(?=完成)|筹备|寻求|洽谈)(?:(?:推进|开展|启动|完成|展开)\s*)?(?:(?:最新一轮|最后一轮)(?:为|是)?)?\s*$/.exec(before);
  return !!plan && doneIn(before.slice(0, plan.index)) !== null;
}

const LEAD_SOURCE = /^(?:(?:36氪|投资界|媒体)?(?:获悉|消息)|据了解|据悉)\s*$/;
const LEAD_DESCRIPTION = /^(?:(?:成立于)?\d{4}年(?:成立)?的|专注[^，,。；;]{2,16}?的)/;
const LEAD_TIMING = new RegExp(String.raw`(?:(?:已?于)?${CURRENT_FINANCING_ADVERB}|(?:近|过去|最近)(?:[一二两三四五六七八九十\d]+|半)(?:年|个月|月|周)|\d{1,2}月(?:\d{1,2}日)?)$`);
const LEAD_ALIAS_NOTE = /\((?:以下简称|下称|简称)[^()]+\)$/;

function leadSubjectName(raw: string) {
  // A stage before its predicate (B轮已于12月交割) is the transaction topic, not a company.
  const stage = LEAD_ROUND_TOPIC.exec(raw);
  const subject = cleanCompanyName(raw.slice(0, stage?.index ?? raw.length).trim().replace(LEAD_DESCRIPTION, ""));
  return subject.replace(ROUND_DATE, "").replace(LEAD_TIMING, "").replace(LEAD_ALIAS_NOTE, "").trim();
}

function leadPlanAt(clause: string): number | undefined {
  for (const stage of clause.matchAll(new RegExp(LEAD_ROUND_TOPIC.source, "gi"))) {
    const predicate = clause.slice(stage.index + stage[0].length).replace(/^\s*(?:融资|募资)?\s*/, "");
    if (isPendingRoundPredicate(predicate)) return stage.index;
  }
  for (const marker of pendingMatches(clause, doneIn(clause), clause)) {
    const predicate = clause.slice(marker.index + marker[0].length).trimStart().replace(ROUND_DATE, "");
    if (PLANNED_ROUND_ACTION.test(predicate)) return marker.index;
    const action = /^(?:启动|完成|推进|开展|展开)\s*/.exec(predicate);
    if (action && LEAD_ROUND_TOPIC.exec(predicate.slice(action[0].length))?.index === 0) return marker.index;
  }
  return undefined;
}

function leadBrand(name: string) {
  return nameKey(name.replace(LEGAL_REGION_PREFIX, ""))
    .replace(/\(([^()]+)\)/g, (note, content: string) => REGION_NOTE.test(content) ? "" : note)
    .replace(/^(?:[a-z]+)(?=[一-鿿])/, "")
    .replace(/(?:科技|控股)$/, "");
}

function summaryFinancing(clause: string, summary: string, day?: string, referenceIssuer?: string) {
  // Only the opening summary clause can refer back to the title without an intervening subject.
  const first = nfkc(summary).split(/[，,。；;]/, 1)[0]?.trim();
  return independentFinancing(clause, summary, day, clause === first ? referenceIssuer : undefined);
}

function summaryLead(summary: string, company?: string, day?: string, referenceIssuer?: string): string {
  const lead = nfkc(summary).split(/[。；;]/)[0] ?? "";
  if (!company) return lead;
  const names = new Set(namesOf(company, summary));
  const localBrands = new Set(namesOf(company, "").map(leadBrand));
  const shortTitle = !titleLegalName(company);
  let own = true;
  const clauses: string[] = [];
  for (const part of lead.split(/[，,]/)) {
    const clause = part.trim();
    if (LEAD_SOURCE.test(clause)) continue;
    const plan = leadPlanAt(clause);
    const disclosed = clause.slice(0, plan ?? clause.length).trimEnd();
    // A planned clause cannot lend its subject or labels to the next clause.
    if (plan !== undefined && !doneIn(disclosed)) {
      own = false;
      continue;
    }
    const financing = summaryFinancing(disclosed, summary, day, referenceIssuer);
    const participation = financing?.investorObject ? null : /(?:参与|领投|跟投|参投)/.exec(disclosed);
    const recipient = participation && investeeAfterVerb(disclosed.slice(participation.index + participation[0].length));
    if (recipient) {
      own = names.has(nameKey(cleanCompanyName(recipient)));
    } else {
      const done = doneIn(disclosed);
      if (done) {
        const subject = leadSubjectName(disclosed.slice(0, done.index));
        if (subject && !/^(?:其|该公司|公司|本公司)$/.test(subject)) {
          // Report-local forms can introduce a region prefix or spell out the title's brand.
          // They never become merge aliases or override explicit legal names.
          const subjectNames = namesOf(subject, "");
          own = names.has(nameKey(subject)) || (!titleLegalName(subject)
            && subjectNames.some((name) => names.has(name))) || (shortTitle
            && subjectNames.map(leadBrand).some((brand) => brand.length >= 2 && localBrands.has(brand))
            && !/投资方|子公司|关联公司/.test(clause.slice(0, done.index)));
        }
      }
    }
    if (own && !/^另有/.test(disclosed)) clauses.push(disclosed);
    if (plan !== undefined) own = false;
  }
  return clauses.join("，");
}

/**
 * The merge key (docs/funding-rules.md 「一篇多轮」). Several rounds disclosed together in this report (in the title's
 * deal clause or the summary's lead sentence, not a look back): the round the source calls the latest, else the last of
 * the listed labels, else 未标注 — this outranks the title's single label. Otherwise the title's own label wins; 新一轮
 * is 未标注; a title with no stage reads the summary's lead sentence. The display keeps the source's wording.
 */
export function readLabel(title: string, summary: string, company?: string, rumour = false, day?: string): RoundLabel {
  const { text, stageText = text, lastHeadline } = selectDeal(title, summary, day);
  const deal = stageText;
  const titleRuns = labelRuns(deal, !rumour);
  const referenceIssuer = !rumour && titleRuns.length ? company : undefined;
  const summaryClauses = summaryLead(summary, company, day, referenceIssuer).split(/[，,]/).map((clause) =>
    ({ clause, event: summaryFinancing(clause, summary, day, referenceIssuer) }));
  const lead = summaryClauses.map(({ clause, event }) => event?.stageText ?? clause).join("，");
  const leadAnnounces = !LOOKING_BACK.test(lead);
  const titleKeys = titleRuns.flatMap((r) => r.keys);
  const leadRuns = leadAnnounces ? labelRuns(lead, !rumour) : [];
  const leadKeys = leadRuns.flatMap((r) => r.keys);
  const joint = SEVERAL_ROUNDS.test(deal) || titleKeys.length > 1 || (leadAnnounces && SEVERAL_ROUNDS.test(lead));
  const jointTotal = titleRuns.length === 0 || /轮\s*系列/.test(deal) ? leadRuns.find((run) => run.jointTotal) : undefined;
  const latest = titleRuns.find((run) => run.latest) ?? leadRuns.find((run) => run.latest);
  const objectFields = (key: string) => {
    if (lastHeadline?.key === key && lastHeadline.investorObject) {
      return { headlineAmountClause: lastHeadline.text, investorObject: lastHeadline.investorObject };
    }
    const summaryEvent = company && summaryClauses.find(({ event }) =>
      event?.investorObject && nameKey(event.subject) === nameKey(company)
      && labelRuns(event.stageText).flatMap(({ keys }) => keys).join() === key);
    const object = summaryEvent ? summaryEvent.event?.investorObject : undefined;
    return { headlineAmountClause: lastHeadline?.key === key ? lastHeadline.text : undefined,
      investorObject: object ? { ...object, source: "summary" as const } : undefined };
  };
  if ((joint || jointTotal) && latest) {
    const key = latest.keys[0]!;
    return { display: latest.keys.length === 1 ? latest.display : key + "轮", key, multi: true, ...objectFields(key) };
  }
  if (jointTotal && titleKeys.length < 2) return { display: jointTotal.display, key: jointTotal.keys.at(-1)!, multi: true };
  if (joint) {
    if (titleKeys.length > 1) {
      const key = titleKeys.at(-1)!;
      return { display: titleRuns.map((r) => r.display).join("、"), key, multi: true, ...objectFields(key) };
    }
    if (leadKeys.length > 1) return { display: leadRuns.map((r) => r.display).join("、"), key: leadKeys[leadKeys.length - 1]!, multi: true };
    return { display: titleRuns[0]?.display ?? "多轮", key: "未标注", multi: true };
  }
  if (titleRuns.length) {
    const key = titleKeys[0]!;
    return { display: titleRuns[0]!.display, key, ...objectFields(key) };
  }
  // 新一轮 in the title says the source does not know the stage; the summary is not asked.
  if (/新一?轮/.test(deal)) return { display: "新一轮", key: "未标注" };
  if (!leadRuns.length) return { display: "未标注", key: "未标注" };
  const key = leadKeys[0]!;
  return { display: leadRuns[0]!.display, key, ...objectFields(key) };
}

const PENDING = /(?:正在|正|或(?=拟))?(?:洽谈|商谈|谈判|接洽|接触|寻求|筹划|筹备|酝酿|考虑|计划|拟(?:议)?|正在|正进行|即将|或将|有望|将完成|预计|准备|启动|开启|开始|传闻|据传|被曝|曝出|曝|传出|商讨|磋商|接近敲定|最快|逼近|(?:尚未|未能|未|没有)(?=\s*(?:正式|宣布|成功|顺利)?(?:完成|获)))/;
/** A source word opening the deal clause. A bare 传 only before a latin name within a few characters (传OpenAI, 传国防科技新贵Anduril; 传音 stays a name). */
const ATTRIBUTION = /^(?:据悉|消息称|消息人士称|知情人士(?:称|透露)?|据报道|报道称|据传|传闻|传(?=[^，,\s完获融轮]{0,8}[A-Za-z]{2}))[，,：:\s]*/;
const NEGATIVE = /(?:融资|投资|交易|增资|募资|上市|IPO)[^，,。；;]{0,8}(?:遇阻|受阻|搁浅|告吹|泡汤|撤销|取消|终止|叫停|破裂|生变|失败|流产|暂停|拦路虎|难以到位|砍掉|暴雷)|(?:遇阻|受阻|搁浅|告吹|叫停|破裂|生变|推迟)[^，,。；;]{0,4}(?:融资|投资|交易|增资|上市|IPO)|下调[^，,。；;]{0,6}融资(?:目标|规模|额)/;
const INCOMPLETE_DEAL = /(?:融资|募资|增资|交易)\s*(?:手续|工作|事宜)?\s*(?:尚未|未能|未|没有)\s*(?:正式|成功|顺利)?(?:完成|交割|落地)/;
const FAILED_COMPLETION = /未能\s*(?:正式|成功|顺利)?(?:完成|交割|获得?)/;
const FINANCING_STATUS = /^(?:(?:本|该)(?:轮|次))?(?:融资|募资|增资|交易)(?:谈判|洽谈|磋商|工作|手续)?/;
const ONGOING_DEAL = /(?:仍在|继续|正在|仍然在)\s*(?:洽谈|谈判|磋商|商谈)/;
const UNNAMED_SUBJECT = /^(?:(?:后来|随后|目前|近日|此前|其后|之后)\s*)*(?:$|(?:其|他|她|它|公司|该公司|本公司|项目|本轮|该轮)(?:$|[再又也就])|(?:[0-9.一二两三四五六七八九十百千万亿]+)(?:年|月|家|笔|轮|元|融资|$))/;

function negativeProgress(text: string) {
  return NEGATIVE.test(text) || (INCOMPLETE_DEAL.test(text) && !ONGOING_DEAL.test(text));
}
const ROUNDUP = /(?:一周|本周|上周|每周|周报|日报|早报|晚报|快报|速览|盘点|汇总|合集|一览|月报|周刊)[^，,]{0,6}(?:融资|投融|获投|被投)|(?:融资|投融|获投|被投)[^，,]{0,4}(?:周报|日报|早报|晚报|快报|速览|盘点|汇总|合集|一览|月报|榜单)|\d+\s*家(?:公司|企业|机构|初创)?[^，,]{0,6}(?:获投|融资|获得投资)|\d+\s*起(?:投融资|融资)|(?:这些|哪些)(?:企业|公司)|附(?:融资)?名单|战报/;
/** 「有望超40亿元」「估值预计…」: these hedges then modify the amount or valuation, not the deal. 洽谈、拟、将完成 before an amount stay hedges on the deal. */
const AMOUNT_HEDGE = /^(?:有望|预计|或将)$/;
const AMOUNT_AFTER = /^\s*(?:超过?|逾|达到?|突破|至|近|约|上|过|翻倍|数)?\s*(?:\d|[一二三四五六七八九十百千万亿]+(?:元|美元)|[一二三四五六七八九十百千]*[万亿](?=$|\s)|估值)/;
const DEAL_WORD = /融资|募资|投资|轮|增资|领投|入股|注资|筹集|融到|获投/;
const INVESTOR_VERB = /(?:联合领投|共同领投|领投|独家投资|战略投资|联合投资|投资|注资|入股|参投|加注)/;

function titleClauses(title: string) {
  return title.split(/[，,；;。!！|｜]|\s[-—–]\s/).map((clause) => clause.trim()).filter(Boolean);
}

const FINANCE_COLUMN = /^(?:融资|投融资|融资(?:快讯|动态|速递|观察|消息)|投融资(?:快讯|动态|观察))\s*[|｜丨]\s*/;
const FUNDING_COUNT_LEAD = /^(?:近|过去)?\s*[0-9一二两三四五六七八九十]+\s*(?:年|个月|月|周)(?:内|间)?\s*(?:连|已|完成|拿下|融|获)/;
const ANONYMOUS_DESCRIPTION = /(?:一家|的)([\p{Script=Han}]{2,12}?)(?:公司|企业|初创)/u;

const LOOK_BACK_OPENER = /^(?:此前|先前|早前)/;
const PAST_RELATIVE = /^(?:在|于)?(?:去年|前年|往年|上(?:一|个)?(?:月|周|季度))|(?:此前|先前|早前|去年|前年|往年|上(?:一|个)?(?:月|周|季度)|曾经|曾)(?:\s*(?:已(?:经)?|于|宣布|正式|成功|顺利))*\s*$/;
const FINANCING_DATE = String.raw`(?:[在于]\s*)?((?:19|20)\d{2})\s*年(?:\s*(\d{1,2})\s*月(?:\s*(\d{1,2})\s*[日号])?)?`;
const DATE_AT_LEAD_START = new RegExp("^" + FINANCING_DATE);
const DATE_AT_LEAD_END = new RegExp(FINANCING_DATE + String.raw`(?:\s*(?:已(?:经)?|宣布|正式|成功|顺利))*\s*$`);

const DAY_WITHOUT_YEAR_AT_END = /(?:[在于]\s*)?(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]\s*$/;
function historicalFinancingLead(lead: string, subject: string, summary: string, day?: string) {
  const timeLead = lead.replace(TRAILING_SAME_DATE_ADVERB, "");
  if (PAST_RELATIVE.test(timeLead)) return true;
  const date = DATE_AT_LEAD_END.exec(timeLead) ?? DATE_AT_LEAD_START.exec(timeLead);
  if (date && day) {
    const [, year, month, dateOfMonth] = date;
    const dateKey = [year, month?.padStart(2, "0"), dateOfMonth?.padStart(2, "0")].filter(Boolean).join("-");
    if (dateKey < day.slice(0, dateKey.length)) return true;
  }
  const monthDay = DAY_WITHOUT_YEAR_AT_END.exec(timeLead);
  if (!date && monthDay && day) {
    const calendar = monthDay.slice(1).map((part) => part.padStart(2, "0")).join("-");
    if (calendar !== day.slice(5)) return true;
  }
  if (!LOOK_BACK_OPENER.test(lead)) return false;
  // The article can independently repeat a legal name that begins with a time word.
  return !titleLegalName(subject) || !titleClauses(nfkc(summary)).some((part) =>
    part.startsWith(subject) && /^\s*(?:公布|披露|宣布|表示|获|完成|\(|:|$)/.test(part.slice(subject.length)));
}

// Remove timing at the completed-action boundary before an issuer's legal
// suffix can be mistaken for a descriptive prefix followed by that timing.
function issuerBeforeCompletion(lead: string) {
  return lead.replace(DATE_AT_LEAD_END, "").replace(LEAD_TIMING, "").trimEnd();
}

function independentFinancing(clause: string, summary = "", day?: string, referenceIssuer?: string) {
  if (negativeProgress(clause)) return null;
  const done = doneIn(clause);
  if (!done || done.index === 0 || pendingMatches(clause, done, "").some((match) => match.index < done.index)) return null;
  const objectAt = done.index + done[0].length;
  const tail = clause.slice(objectAt);
  const modifier = INVESTOR_OBJECT_MODIFIER.exec(tail);
  const object = tail.slice(modifier?.[0].length ?? 0);
  const financingObject = DIRECT_FINANCING_OBJECT.exec(object)?.[0];
  if (!financingObject) return null;
  const lead = clause.slice(0, done.index).replace(COMPLETED_ACTION_TAIL, "");
  const named = leadSubjectName(issuerBeforeCompletion(lead));
  const subject = modifier && named === "该公司" && referenceIssuer ? referenceIssuer : named;
  if (historicalFinancingLead(lead, subject, summary, day)) return null;
  if (subject.length < 2 || UNNAMED_SUBJECT.test(subject)) return null;
  const investorObject: InvestorObjectEvidence | undefined = modifier ? {
    source: "title",
    clause,
    objectStart: objectAt + modifier[0].length,
    investor: modifier.groups!.investor!.replace(INVESTOR_STAGE_DESCRIPTION, "").trim(),
  } : undefined;
  return { subject, done, financingObject, investorObject, stageText: modifier ? clause.slice(0, objectAt) + " " + object : clause };
}

const PRECEDING_ISSUER = /^该公司\s*(?:(?:随后|接着|又|再|也|同日)\s*)*/;

function resolveFinancingClauses(clauses: readonly string[], summary: string, day?: string) {
  let previous: ReturnType<typeof independentFinancing> = null;
  return clauses.map((clause) => {
    const reference = previous && PRECEDING_ISSUER.exec(clause);
    const resolved = reference ? previous!.subject + " " + clause.slice(reference[0].length) : clause;
    const financing = independentFinancing(resolved, summary, day);
    previous = financing;
    return { original: clause, clause: resolved, financing };
  });
}

function headlineRoundClause(original: string, event: NonNullable<ReturnType<typeof independentFinancing>>): HeadlineRoundClause | undefined {
  const stages = labelRuns(event.stageText).flatMap(({ keys }) => keys);
  if (stages.length !== 1) return undefined;
  const investorObject = event.investorObject && {
    ...event.investorObject,
    clause: original,
    objectStart: event.investorObject.objectStart + original.length - event.investorObject.clause.length,
  };
  return { text: original, key: stages[0]!, investorObject };
}

function singleDeal(text: string, summary: string, day?: string, original = text): DealSelection {
  const event = independentFinancing(text, summary, day);
  return event?.investorObject ? { text, stageText: event.stageText, lastHeadline: headlineRoundClause(original, event) } : { text };
}

function jointConfirmedFinancing(clauses: readonly string[], summary: string, day?: string): DealSelection | null {
  const events = resolveFinancingClauses(clauses, summary, day);
  if (!events[0]?.financing) return null;
  const completed = events.flatMap(({ original, clause, financing }) => financing ? [{ original, clause, financing }] : []);
  if (completed.length < 2 || new Set(completed.map(({ financing }) => nameKey(financing.subject))).size !== 1) return null;
  const stageText = completed.map(({ financing }) => financing.stageText).join("，");
  if (new Set(labelRuns(stageText).flatMap(({ keys }) => keys)).size < 2) return null;
  const last = completed.at(-1)!;
  return { text: completed.map(({ clause }) => clause).join("，"), stageText,
    lastHeadline: headlineRoundClause(last.original, last.financing) };
}

function namedSummaryDeal(title: string, summary: string, day?: string) {
  const description = ANONYMOUS_DESCRIPTION.exec(title)?.[1];
  const lead = titleClauses(nfkc(summary))[0]?.replace(ATTRIBUTION, "");
  if (!description || !lead || /^(?:另一|另有|投资方)/.test(lead)) return null;
  const confirmation = independentFinancing(lead, summary, day);
  if (!confirmation || !lead.slice(0, confirmation.done.index).includes(description)) return null;
  // This synopsis gives a Chinese display name and an English parenthetical alias.
  const name = confirmation.subject.replace(/(?<=\p{Script=Han})\([A-Za-z][A-Za-z0-9 .&-]*\)$/u, "");
  if (name.includes(description)) return null;
  return name + " " + lead.slice(confirmation.done.index);
}

const CALENDAR_DATELINE = /^\s*(?:([0-9０-９]{4})\s*年\s*)?([0-9０-９]{1,2})\s*月\s*([0-9０-９]{1,2})\s*[日号]\s*[:：]\s*/;

function stripCurrentDateline(title: string, day?: string) {
  const match = CALENDAR_DATELINE.exec(title);
  if (!match || !day) return title;
  const [, year, month, date] = match;
  const matchesDay = (!year || nfkc(year) === day.slice(0, 4))
    && nfkc(month!).padStart(2, "0") === day.slice(5, 7)
    && nfkc(date!).padStart(2, "0") === day.slice(8, 10);
  // Slice the source string so its amount and investor spellings remain available.
  return matchesDay ? title.slice(match[0].length) : title;
}

/** Select the transaction clause before reading the company, stage and amount. */
function selectDeal(title: string, summary = "", day?: string): DealSelection {
  const text = nfkc(stripCurrentDateline(title, day)).replace(FINANCE_COLUMN, "");
  const clauses = titleClauses(text);
  // A valuation-only clause is a deal clause only when no clause names a deal.
  const index = clauses.findIndex((clause) => DEAL_WORD.test(clause));
  if (index < 0) return { text: clauses.find((c) => /估值/.test(c)) ?? clauses[0] ?? "" };
  const first = clauses[index]!;
  if (doneIn(first) && !negativeProgress(first) && clauses.length > index + 1) {
    const joint = jointConfirmedFinancing(clauses.slice(index), summary, day);
    if (joint) return joint;
  }
  const previous = clauses[index - 1];
  if (previous && /[,，]$/.test(text.slice(0, text.indexOf(first)).trimEnd())
      && (doneIn(first)?.index === 0 || /^公布/.test(first))
      && !UNNAMED_SUBJECT.test(previous) && LEADING_NI_NAME_END.test(previous)) {
    return singleDeal(previous + " " + first, summary, day, first);
  }
  const next = clauses[index + 1];
  const unfinished = INCOMPLETE_DEAL.test(first) || FAILED_COMPLETION.test(first);
  const closed = unfinished && next && FINANCING_STATUS.test(next) && NEGATIVE.test(next);
  const ongoing = unfinished && next && ONGOING_DEAL.exec(next)?.index === 0;
  if (negativeProgress(first) || closed || ongoing || FUNDING_COUNT_LEAD.test(first)) {
    const named = clauses.slice(index + 1).find((clause) => independentFinancing(clause, summary, day));
    if (named) return singleDeal(named, summary, day);
    if (FUNDING_COUNT_LEAD.test(first)) {
      const disclosed = namedSummaryDeal(text, summary, day);
      if (!disclosed) return { text: first };
      // The selected predicate came from the summary. Keep its stage projection
      // here, and leave source-anchored field evidence to the summary path.
      return { text: disclosed, stageText: independentFinancing(disclosed, summary, day)?.stageText };
    }
    if (closed || (ongoing && !NEGATIVE.test(first))) return { text: first + " " + next };
  }
  return singleDeal(first, summary, day);
}

const COMPANY_NAME_END = "(?:数据|科技|智能|技术|系统|网络|软件|信息|生物|医药|医疗|光电|材料|半导体|公司|集团|股份)";
const SHORT_NI_COMPANY = /^拟\p{Script=Han}{1,4}$/u;
const NI_NAME_ACTION = /拟|于|的|通过|发行|增资|领投|出资|引入|设立|投资|参投|收购|入股|受让/;
const LEADING_NI_NAME_END = new RegExp(`(?:${COMPANY_NAME_END}|能源|机器人|芯片|传媒|电子|动力|航天|健康|制药|汽车)$`);
const COMPLETION_MODIFIERS = /^[」”"]?\s*(?:(?:近日|今日|日前|已于|已经|已|于|宣布|正式|成功|顺利)\s*)*$/;

function isShortNiCompany(name: string, summary: string, cornerQuoted = false): boolean {
  const stem = name.slice(1);
  return SHORT_NI_COMPANY.test(name) && !NI_NAME_ACTION.test(stem)
    && !stem.includes("股份")
    && (LEADING_NI_NAME_END.test(stem) || cornerQuoted || summaryNamesCompany(summary, name, true));
}

const RECOGNISABLE_NAME_END = new RegExp(`${COMPANY_NAME_END}$`);
const COMPANY_QUOTE = /「([^」]{2,30})」|[“"]([^”"]{2,30})[”"]/;
const SUMMARY_NAME_BOUNDARY = /^(?:$|[，,。；;（(」”"：:]|成立|总部|位于|是一(?:家|个)|专注|致力)/;
const REPORTING_VERB = /^(?:宣布|表示|称)/;
const LEADING_NAME_DEFINITION = /^(?:成立|总部|位于|是一家|专注|致力)/;

function summaryNamesCompany(summary: string, name: string, leading = false): boolean {
  if (NI_NAME_ACTION.test(name.replace(/拟投资$/, "拟").replace("拟", ""))) return false;
  let from = 0;
  while (true) {
    const at = summary.indexOf(name, from);
    if (at < 0) return false;
    const left = summary[at - 1];
    const right = summary.slice(at + name.length).trimStart();
    const legalSuffix = /^(?:股份有限公司|有限责任公司|有限公司)/.exec(right);
    const afterName = legalSuffix ? right.slice(legalSuffix[0].length).trimStart() : right;
    const independent = leading
      ? LEADING_NAME_DEFINITION.test(right) || (left === "「" && right.startsWith("」"))
      : SUMMARY_NAME_BOUNDARY.test(afterName) || (REPORTING_VERB.test(afterName) && (legalSuffix || RECOGNISABLE_NAME_END.test(name)));
    if ((!left || /[\s，,。；;：:（(「“"]/.test(left)) && independent) return true;
    from = at + name.length;
  }
}

function namedCompletion(text: string, done: RegExpExecArray | null) {
  if (!done) return null;
  const subject = text.slice(0, done.index);
  const quote = companyQuotation(text, done.index);
  const name = quote?.[1] ?? quote?.[2] ?? cleanCompanyName(subject);
  if (!name) return null;
  const start = subject.lastIndexOf(name);
  return start < 0 ? null : { name, start, completionAt: done.index, cornerQuoted: Boolean(quote?.[1]) };
}

function niIsNameOrDescriptor(text: string, at: number, named: ReturnType<typeof namedCompletion>, summary: string) {
  const first = /^[「“"]?/.exec(text)![0].length;
  if (at === first) {
    return named?.start === first && isShortNiCompany(named.name, summary, named.cornerQuoted)
      && COMPLETION_MODIFIERS.test(text.slice(first + named.name.length, named.completionAt));
  }
  if (!named) return false;
  // 虚拟投资顾问平台「投研云」: the compound describes a named company. 星河智模拟完成 keeps the hedge.
  if (at + 1 < named.start && /[虚模]/.test(text[at - 1] ?? "") && /\p{Script=Han}/u.test(text[at + 1] ?? "")) return true;
  return at >= named.start && at < named.start + named.name.length && summaryNamesCompany(summary, named.name);
}

function pendingMatches(text: string, done: RegExpExecArray | null, summary: string) {
  const matches = [...text.matchAll(new RegExp(PENDING.source, "g"))];
  if (!matches.some((match) => match[0].startsWith("拟"))) return matches;
  const named = namedCompletion(text, done);
  return matches.filter((match) => !match[0].startsWith("拟") || !niIsNameOrDescriptor(text, match.index, named, summary));
}

const INLINE_ATTRIBUTION = /据悉(?=[^，,；;]*(?:融资|募资|增资|投资))/;
const INVESTOR_HEDGE = /^(?:领投|投资|注资|入股|增持|收购|向|对)/;

const ROUND_NOUN = String.raw`(?:首|新一?|${ONE_LABEL}|\d+)\s*轮`;
const LEAD_ROUND_TOPIC = new RegExp("(?:(?:最新一轮|最后一轮)(?:为|是)?\\s*)?(?:" + ONE_LABEL
  + "(?=\\s*(?:轮|[、/]|及|和|与)))(?:" + SEP + ONE_LABEL + ")*\\s*轮", "i");
const DEAL_NOUN = new RegExp(`(?:${ROUND_NOUN}|融资)`, "i");
const INVESTEE = new RegExp(String.raw`^(.{2,20}?)(?:的)?(?:${ROUND_NOUN}|融资|战略)`, "i");

const GENERIC_INVESTEE = /^[「“"]?(?:(?:一家|某|未(?:具名|透露|披露|公开)|不具名)|(?:国家队|国资|大基金)[」”"]?$)/;

function investeeAfterVerb(text: string) {
  const after = text.trimStart().replace(/^(?:了|的)/, "");
  const participation = AMOUNT_BEFORE_PARTICIPATION.exec(after);
  const target = participation && hasAmount(participation[0]) ? after.slice(participation[0].length) : after;
  if (DEAL_NOUN.exec(target)?.index === 0) return null;
  const name = INVESTEE.exec(target)?.[1]?.trim();
  return name && !GENERIC_INVESTEE.test(name) ? name : null;
}

function afterAttribution(text: string, attribution: RegExpExecArray) {
  return text.slice(attribution.index + attribution[0].length).trimStart();
}

function leadingInvestorVerb(text: string) {
  const verb = INVESTOR_VERB.exec(text);
  return verb?.index === 0 ? verb[0] : null;
}

function isSeparateListing(rest: string, completionAt: number): boolean {
  const listing = /^[^，,]{0,8}?(?:IPO|上市)/.exec(rest);
  if (!listing) return false;
  const after = rest.slice(listing[0].length).trimStart();
  if (/^前[^，,]{0,16}(?:融资|募资)/.test(after) || /^(?:并|且|同时)(?!\s*已)/.test(after)) return false;
  if (!DEAL_WORD.test(listing[0])) return true;
  // 募资赴港上市但已完成B轮融资: the IPO fundraising and the completed round are separate.
  const ipoFundraise = /^\s*(?:募资|募集)/;
  return ipoFundraise.test(listing[0]) && !DEAL_WORD.test(listing[0].replace(ipoFundraise, ""))
    && completionAt >= listing[0].length && /^(?:但|不过|而|并|且|同时)/.test(after);
}

function isListingPlan(title: string, body: string): boolean {
  const listing = /IPO|上市/.exec(body);
  if (!listing) return false;
  const before = body.slice(0, listing.index);
  const after = body.slice(listing.index + listing[0].length);
  if (!/(?:拟|计划|洽谈)/.test(before) || /连融/.test(before)) return false;
  // 募资 or 募集 can belong to the IPO. Any other funding predicate is evaluated on its own.
  if (DEAL_WORD.test((before + after).replace(/募资|募集/g, ""))) return false;
  return !titleClauses(title).some((clause) => {
    const done = doneIn(clause);
    return done && DEAL_WORD.test(clause.slice(done.index + done[0].length));
  });
}

const DIGEST_HEADING = /(?:周报|月报|周刊|投融资报告)(?=\s*(?:vol\.?\s*\d+|第\d+[周期]|[\]】〕〗|｜丨:：]|$))/i;
const MARKET_TOTAL = /(?:发生|共计|合计|统计|披露)\s*(?:股权)?(?:投?融资(?:事件)?\s*\d+\s*(?:起|笔|宗|件|个)|\d+\s*(?:起|笔|宗|件)\s*(?:股权)?(?:投?融资|交易))|(?:多|数|\d+)\s*(?:起|笔|宗)[^，,；;。|｜丨/]{0,18}(?:投?融资事件|交易)/;
const MARKET_DIGEST_LEAD = /^(?:本周|上周|本月|上月|本季度|上季度)[，,\s]*(?:共|累计)?(?:披露|发生|统计)\s*(?:(?:股权)?投?融资(?:事件)?\s*(?:\d+|多|数)\s*(?:起|笔|宗|件|个)|(?:\d+|多|数)\s*(?:起|笔|宗|件)\s*(?:股权)?(?:投?融资|交易))/;
const DIGEST_FINANCING_MENTION = /(?:完成|获得|获|拿下)[^，,；;。|｜丨/]{0,28}(?:融资|募资)/;
const OTHER_DIGEST_EVENT = /(?:收购|并购)[^，,；;。|｜丨/]{2,}|(?:拟设|设立)[^，,；;。|｜丨/]*基金/;

function digestClauses(text: string) {
  return titleClauses(text.replace(/\s*[/丨]\s*/g, "｜"));
}

function distinctDigestEvents(text: string, summary: string, day: string) {
  const subjects = new Set<string>();
  for (const { clause, financing } of resolveFinancingClauses(digestClauses(text), summary, day)) {
    if (financing) {
      subjects.add(nameKey(financing.subject));
    } else {
      // A digest may include acquisitions and fund formation. General funding
      // words cannot bypass the completed-current-financing test above.
      const event = OTHER_DIGEST_EVENT.exec(clause);
      if (!event || event.index === 0) continue;
      const subject = leadSubjectName(clause.slice(0, event.index));
      if (subject && !UNNAMED_SUBJECT.test(subject)) subjects.add(nameKey(subject));
    }
  }
  return subjects.size;
}

function financingSubjects(text: string, summary: string, day: string) {
  return new Set(resolveFinancingClauses(digestClauses(text), summary, day).flatMap(({ financing }) =>
    financing ? [nameKey(financing.subject)] : []));
}

const MULTIPLE_FINANCINGS = /(?:两|二|多|数|[2-9]\d*|\d{2,})\s*(?:笔|起|宗)\s*(?:股权)?(?:融资|交易)/;

function isDigestReport(title: string, summary: string, composite: boolean, day: string) {
  const digestCount = () => distinctDigestEvents(summary, summary, day);
  if (MARKET_TOTAL.test(title) || (MARKET_DIGEST_LEAD.test(summary) && digestCount() >= 2)) return true;
  const heading = DIGEST_HEADING.test(title);
  if (distinctDigestEvents(title, summary, day) >= 2) {
    if (heading || composite || title.includes("/")) return true;
    const subjects = financingSubjects(title, summary, day);
    if (subjects.size >= 2) {
      if (MULTIPLE_FINANCINGS.test(summary)) return true;
      const corroborated = financingSubjects(summary, summary, day);
      if ([...subjects].filter((subject) => corroborated.has(subject)).length >= 2) return true;
    }
  }
  if (heading && !DIGEST_FINANCING_MENTION.test(title) && !OTHER_DIGEST_EVENT.test(title)) return true;
  return (composite || heading || DIGEST_HEADING.test(summary))
    && (MARKET_TOTAL.test(summary) || digestCount() >= 2);
}

function headlineSkipReason(title: string, body: string, attributed: boolean, evidence: DealEvidence): SkipReason | null {
  // Only the deal clause: 「完成A轮融资，上一轮融资失败后重启」 is a confirmed round.
  if (negativeProgress(body)) return "负面进展";
  for (const roundup of title.matchAll(new RegExp(ROUNDUP.source, "g"))) {
    const plannedPeriod = /^(?:一周|本周|上周|每周)/.test(roundup[0])
      && /拟(?:于|在)?\s*$/.test(title.slice(0, roundup.index));
    if (!plannedPeriod) return "汇总标题";
  }
  const { inline, done, pending } = evidence;
  if (!done && isListingPlan(title, body)) return "上市计划";
  if (!DEAL_WORD.test(body) && /拟$/.test(body)) return "读不出公司";
  // A hedge counts only before the completion verb and only when it is not about the amount or valuation.
  for (const m of pending) {
    if (done && m.index! > done.index) break;
    const rest = body.slice(m.index! + m[0].length);
    if (AMOUNT_HEDGE.test(m[0]) && AMOUNT_AFTER.test(rest)) continue;
    if (/^(?:用于|投入|建设|扩产|募投)/.test(rest)) continue;
    // 「拟最快上半年启动IPO」: a hedge on a listing, not on this funding.
    if (isSeparateListing(rest, (done?.index ?? -1) - m.index - m[0].length)) continue;
    return "传闻";
  }
  if ((attributed || inline) && !done) {
    const rest = inline ? afterAttribution(body, inline) : "";
    const verb = leadingInvestorVerb(rest);
    if (!verb || !investeeAfterVerb(rest.slice(verb.length))) return "传闻";
  }
  return null;
}

const LEADING_NOISE = /^(?:独家|重磅|首发|快讯|36氪首发|首家|最新|突发|今日|刚刚)[|｜:：丨\s]*/;
const TIME_LIKE_PREFIX = /^(?:今日|刚刚|最新|突发)(?=[^|｜:：丨\s])/;

const AFFILIATION_DENIAL = /互不关联|不存在关联|(?:并)?(?:无|没有|不存在|不具备)\s*(?:任何|直接|间接|股权|业务|投资|控制|隶属|或|、|\s)*(?:关联|关系)/;
const SEPARATE_FINANCINGS = new RegExp(String.raw`(?:两|二|2)\s*(?:笔|次)\s*(?:${ONE_LABEL}(?:${SEP}${ONE_LABEL})*\s*轮\s*)?(?:融资|交易)[^。；;]{0,12}(?:各自|分别|相互|互相|彼此|独立|并非同一|不是同一)`, "i");
const CURRENT_EVENT_DETAIL = /^(?:本轮|本次|该轮|该笔|此次|这轮|这笔)(?:融资|募集|资金|交易|金额|投资方|由|将|用于)/;
const AMOUNT_CONTINUATION = /^(?:(?:本轮|本次|该轮|该笔|此次|其)\s*)?(?:(?:融资|募资|增资|募集资金)\s*)?(?:总?金额|总额|规模|融资额|募资额)\s*(?:为|达|达到|约为|是|:)?/;

const DISCLOSURE_ATTRIBUTION = /^(?:据|根据|按(?:照)?)\s*(?:其|该公司|公司|官方)?\s*(?:公告|披露|报道|通报|消息)(?:所述|所示|显示|称)?\s*/;
const SINGLE_TRANSACTION_REFERENCE = new RegExp(String.raw`^(?:(?:上述)?这(?:一)?笔|该笔|上述同一笔|同一笔)\s*(?:${ONE_LABEL}\s*轮\s*)?(?:融资|交易)`, "i");

function sameEventSummaryEvidence(summary: string, lead: string, issuer: string, stages: readonly string[], day: string) {
  const parts = nfkc(summary).split(/([，,。；;!！|｜])/);
  const first = parts.findIndex((part, index) => index % 2 === 0 && part.trim().replace(ATTRIBUTION, "") === lead);
  const amounts: string[] = [];
  let referencesTransaction = false;
  for (let index = first + 2; first >= 0 && index < parts.length; index += 2) {
    const clause = parts[index]!.trim();
    if (!clause) continue;
    const event = independentFinancing(clause, summary, day);
    if (event && nameKey(event.subject) !== nameKey(issuer)) break;
    const named = labelRuns(event?.stageText ?? clause).flatMap(({ keys }) => keys);
    // A counted subject and its predicate can enclose an attribution aside.
    let predicateIndex = index + 2;
    let predicate = "";
    while (predicateIndex < parts.length && /^[，,]$/.test(parts[predicateIndex - 1]!)) {
      const continuation = parts[predicateIndex]!.trim();
      predicate = continuation.replace(DISCLOSURE_ATTRIBUTION, "");
      if (predicate || continuation === predicate) break;
      predicateIndex += 2;
    }
    const nextEvent = predicate && independentFinancing(predicate, summary, day);
    const sameSentence = predicate && !nextEvent ? clause + "," + predicate : clause;
    if (SEPARATE_FINANCINGS.test(sameSentence) && (!named.length || named.some((key) => stages.includes(key)))) return null;
    if (named.some((key) => !stages.includes(key))) break;
    if (DISTINCT_SUBJECT.test(clause) || AFFILIATION_DENIAL.test(clause)) return null;
    const detail = clause.replace(DISCLOSURE_ATTRIBUTION, "");
    if (!detail && predicate) continue;
    const singularReference = SINGLE_TRANSACTION_REFERENCE.test(detail);
    const currentDetail = singularReference || CURRENT_EVENT_DETAIL.test(detail);
    referencesTransaction ||= singularReference;
    if (AMOUNT_CONTINUATION.test(detail) && (currentDetail || /^[，,]$/.test(parts[index - 1]!))) {
      const amount = exactFinancingAmount(detail);
      if (amount) amounts.push(amount);
    } else if (!currentDetail) break;
  }
  return { amounts, referencesTransaction };
}

function trimHeadlinePrefix(text: string, summary: string, title: string, day: string) {
  const stripped = text.replace(LEADING_NOISE, "");
  if (!TIME_LIKE_PREFIX.test(text) || stripped === text) return stripped;

  const whole = readCompany(text, dealEvidence(text, summary, title)).name;
  const shorter = readCompany(stripped, dealEvidence(stripped, summary, title)).name;
  const passages = titleClauses(nfkc(summary)).map((part) => part.replace(ATTRIBUTION, ""));
  if (whole && passages.some((part) => part.startsWith(whole)
    && /^(?:\s*(?:公布|披露|宣布|表示|获|完成|本轮|本次|融资|专注|致力|成立|总部|是一家|[，,。；;：(]|$))/.test(part.slice(whole.length)))) return text;

  // An undelimited time-like word can belong to the issuer. A side mention
  // cannot authorize changing its key, even if the side mention has a stage.
  const lead = passages.find((part) => !LEAD_SOURCE.test(part));
  if (!shorter || !lead?.startsWith(shorter)) return text;
  const titleEvent = independentFinancing(text, summary, day);
  if (!titleEvent) return text;
  const titleStages = labelRuns(titleEvent.stageText).flatMap(({ keys }) => keys);
  const disclosure = lead.slice(shorter.length).trimStart();
  const event = independentFinancing(lead, summary, day);
  const summaryStages = labelRuns(event?.stageText ?? disclosure).flatMap(({ keys }) => keys);
  const titleAmount = exactFinancingAmount(titleEvent.financingObject);
  const summaryAmount = exactFinancingAmount(event?.financingObject ?? disclosure);
  const continuations = sameEventSummaryEvidence(summary, lead, shorter, titleStages, day);
  if (!continuations) return text;
  const summaryAmounts = new Set(summaryAmount ? [summaryAmount, ...continuations.amounts] : continuations.amounts);
  if (summaryAmounts.size > 1 || (titleAmount && summaryAmounts.size && !summaryAmounts.has(titleAmount))) return text;
  const sameStage = titleStages.length === 1 && summaryStages.length === 1 && titleStages[0] === summaryStages[0];
  if (/^(?:公布|披露|宣布|确认|完成)\s*(?:本轮|本次|该轮)\s*(?:融资|募资|增资)/.test(disclosure)) {
    return !summaryStages.length || sameStage ? stripped : text;
  }
  return continuations.referencesTransaction && event && nameKey(event.subject) === nameKey(shorter)
    && sameStage && titleAmount && summaryAmounts.has(titleAmount)
    ? stripped : text;
}

const DESCRIPTOR = /^.*(?:旗下|子公司|孙公司|控股的|分拆的|孵化的|(?<=[一-鿿A-Za-z])(?:企业|品牌|公司|供应商|厂商|开发商|独角兽|服务商|平台|初创|新锐|明星))(?=[一-鿿A-Za-z「“"])/;
const TRAILING_NOISE = /(?:公布|据悉|据报道|据传|消息称|被曝|已经|已|宣布|正式|(?:已?于)?(?:近日|今日|日前)|再次|又|再|也|即将|首次|成功|顺利|连续|先后|于\d{1,2}月\d{1,2}日|\d{1,2}月\d{1,2}日)+$/;

function companyQuotation(text: string, cut: number) {
  const quote = COMPANY_QUOTE.exec(text);
  if (!quote || quote.index >= cut) return null;
  if (quote[1]) return quote;
  // Ordinary quotation marks also introduce descriptions such as “中国版星舰”太空起源.
  return quote.index === 0 && Number.isFinite(cut) && !text.slice(quote[0].length, cut).trim()
    && doneIn(text.slice(cut))?.index === 0 && !GENERIC_INVESTEE.test(quote[2]!)
    && !NI_NAME_ACTION.test(quote[2]!.replace("拟", "")) ? quote : null;
}

interface CompanyCandidate {
  name: string | null;
  investee?: true;
  tentativeInvestment?: true;
  completedDirectedInvestment?: true;
}

function leadingInvestee(text: string): CompanyCandidate | undefined {
  const verb = leadingInvestorVerb(text);
  return verb ? { name: investeeAfterVerb(text.slice(verb.length)), investee: true } : undefined;
}

const DIRECTED_INVESTMENT = /^对\s*(.{2,40}?)(?:投资|融资|入股)$/i;
const NON_FUNDING_ACTION = String.raw`(?:收购|并购|控股(?:权)?|认缴|出资承诺)`;
const DIRECTED_MODIFIER = String.raw`(?:${ROUND_NOUN}|天使|种子|财务|追加|二次|战略|Pre-IPO|股权|拟议?|${NON_FUNDING_ACTION})`;
const DIRECTED_MODIFIER_END = new RegExp(String.raw`\s*(${DIRECTED_MODIFIER})$`, "i");
const RESIDUAL_DIRECTED_ACTION = /收购|并购|控股权|受让|转让\s*交割|认缴|出资承诺/;
const SHARE_ASSET = /股权|股份|老股/;
const TRANSFER_METHOD = /协议/;
const TRANSFER_ACTION = /转让|受让|出让|出售|划拨/;
const NEW_EQUITY_ISSUE = String.raw`(?:发行|认购)(?:新增股份|新增股权|新股)`;
const CAPITAL_INCREASE = String.raw`(?:${NEW_EQUITY_ISSUE}|现金增资|新增注册资本)`;
const DIRECTED_NEW_CAPITAL_END = new RegExp(String.raw`\s*(${CAPITAL_INCREASE}|增资)$`);
const NEGATED_CAPITAL_PREFIX = /(?:未能|未|没有|并非|无|不)\s*(?:(?:实际|完成|正式)\s*)*$/;
const CURRENT_CAPITAL_DEAL = /^(?:本轮|本次|此轮|此次)\s*/;
const EARLIER_CAPITAL_DEAL = /^(?:上(?:一)?轮|前(?:一)?轮|此前|先前|去年|曾(?:经)?)/;
const CAPITAL_SUBJECT = /^(?:受资公司|本公司|本司|该公司|公司)\s*/;
const COMPANY_BACKGROUND = /^(?:成立|总部|位于|是一家|专注|致力|注册于)/;
const NAMED_SUBJECT_INTRO = new RegExp(String.raw`^["“「]?[\p{Script=Han}A-Za-z0-9]{2,30}?${COMPANY_NAME_END}["”」]?\s*${COMPANY_BACKGROUND.source.slice(1)}`, "u");
const RELATED_SUBJECT_INTRO = /^(?:其|该公司|受资方)?(?:旗下|关联(?:公司|企业)|子公司|母公司)|^(?:另一家|另外一家)(?:公司|企业)/;
const DISTINCT_RELATION = "(?:无关|互不关联|没有关联|不存在关联|各自独立|相互独立|并非同一|不是同一|为不同)";
const DISTINCT_SUBJECT = new RegExp(String.raw`^(?:且|但|并(?=与|同|和))?(?:该公司|这家公司|它|其|二者|两者|两家公司|双方)?(?:(?:与|和|同)(?:其|它|之|[^，,。；;]{2,30}?)${DISTINCT_RELATION}|(?:各自|相互)独立|互不关联|(?:并非|不是|非)同一(?:家)?(?:公司|企业|主体)|(?:是|为|系)?(?:不同的?(?:公司|企业|主体)|独立(?:于|的?(?:公司|法人|企业|主体))|(?:[^，,。；;]{1,24}的)?(?:全资|控股|参股)?(?:子公司|母公司|关联公司)))`);
const CAPITAL_LEGAL_SUBJECT = new RegExp(String.raw`^["“「]?(${LEGAL_NAME})["”」]?`);
const FULL_NAME_DECLARATION = /^(?:的)?(?:工商)?全称(?:为|是)/;
const LEGAL_REGION_PREFIX = new RegExp(`^(?:${REGIONS})(?:省|市)?`);
const STATED_INDUSTRY = /^(?:专注|致力)于([\p{Script=Han}]{2,8}?)(?:研发|设计|制造|生产)(?:业务|工作)?$/u;
const CALENDAR_WEEK_UNIT = "(?:周|星期)";
const CALENDAR_WEEKDAY = "[一二三四五六日天1-7]";
const CAPITAL_ROUNDS = String.raw`${ROUND_NOUN}(?:${SEP}${ROUND_NOUN})*`;
const CAPITAL_ROUND_SUBJECT = new RegExp(String.raw`^${CAPITAL_ROUNDS}(?:融资|募资)?\s*`, "i");
const COMPLETED_FUNDRAISE = String.raw`(?:完成|获得|获)(?:[约近]?[\d.数一二三四五六七八九十百千万亿]+\s*(?:元|美元)\s*)?(?:${CAPITAL_ROUNDS}(?:融资|募资|$)|融资|募资)`;
const CAPITAL_COMPLETION = new RegExp(String.raw`^(?:先后|先|接连|随后|仅|只)?\s*(?:已(?:经)?(?:完成)?增资|(?:已(?:经)?|正式|成功)?\s*(?:(?:完成)?(?:${CAPITAL_INCREASE}|增资扩股)|完成增资|收(?:到)?[^，,。；;]{0,24}增资款|${COMPLETED_FUNDRAISE}))`, "i");
const ROUND_COMPLETED = /^(?:已(?:经)?|正式|成功)?\s*(?:完成(?:融资|募资|交割)?|交割|落地)$/;
const ROUND_TRANSACTION = String.raw`(?:融资|募资|融(?=$)|增资|交割)`;
const ROUND_ACTION = String.raw`(?:${ROUND_TRANSACTION}|(?:完成|启动)(?:${CAPITAL_ROUNDS}(?:融资|募资)?|(?:本次|本轮|此次|此轮)?${ROUND_TRANSACTION})|完成$)`;
const CALENDAR_COUNT = String.raw`(?:\d{1,2}|[一二两三四五六七八九十]{1,3})`;
const CALENDAR_YEAR = String.raw`(?:\d{4}|[〇零一二三四五六七八九]{4}|今|明|后|去|本|上|下)年`;
const CALENDAR_DAY = String.raw`(?:${CALENDAR_COUNT}\s*[日号]|[上中下]旬)`;
const CALENDAR_MONTH = String.raw`(?:${CALENDAR_COUNT}|[本上下])月(?:\s*${CALENDAR_DAY})?`;
const CALENDAR_WEEK = String.raw`(?:[本上下]${CALENDAR_WEEK_UNIT}(?:\s*${CALENDAR_WEEKDAY})?|${CALENDAR_WEEK_UNIT}\s*${CALENDAR_WEEKDAY})`;
const CALENDAR_BUSINESS_DAY_COUNT = String.raw`(?:\d+|[〇零一二两三四五六七八九十百千万亿]+)`;
const CALENDAR_BUSINESS_DAYS = String.raw`(?:(?:大约|约|将近|近)\s*)?${CALENDAR_BUSINESS_DAY_COUNT}(?:\s*(?:至|到|[-–—~～])\s*${CALENDAR_BUSINESS_DAY_COUNT})?\s*(?:个\s*)?(?:工作|交易)日`;
const CALENDAR_WINDOW = String.raw`(?:[上下]半年|第?${CALENDAR_COUNT}季度|${CALENDAR_MONTH}|${CALENDAR_WEEK}|${CALENDAR_DAY}|${CALENDAR_BUSINESS_DAYS}|(?:${CALENDAR_COUNT}|半)(?:年|个月|季度|${CALENDAR_WEEK_UNIT}|天)|[本上下]季度|春节|年初|年内|年底|月底)`;
const CALENDAR_OFFSET = "(?:前后|左右|过后|[之以]?[前后内])";
const ROUND_DATE_SPAN = String.raw`(?:[在于]\s*)?(?:(?:未来|今后|接下来)(?:\s*的)?\s*)?(?:${CALENDAR_YEAR}(?:\s*${CALENDAR_WINDOW})?|${CALENDAR_WINDOW}|近日|近期|今天|明天|明日|次日)(?:初|底|末)?(?:\s*${CALENDAR_OFFSET})?\s*`;
const ROUND_DATE = new RegExp(`^${ROUND_DATE_SPAN}`);
const NEXT_CAPITAL_COMPLETION = "(?:已|正式|成功)?(?:完成|获得|获)";
const CAPITAL_CLAUSE_TOKENS = new RegExp(String.raw`(?<date>${ROUND_DATE_SPAN})|[，,。；;！？!?]|(?=(?:而|但)(?:受资公司|本公司|本司|该公司|公司))|(?=(?:并且?|且|(?<![先随之以])[之以]?后)${NEXT_CAPITAL_COMPLETION})`, "g");
const CAPITAL_CLAUSE_CONNECTOR = new RegExp(String.raw`^(?:并且?|且|但|而|[之以]?后(?=${NEXT_CAPITAL_COMPLETION}))\s*`);
const ROUND_STATUS_PREFIX = /^(?:(?:仍|尚|还|目前|在|正|处于)\s*)*/;
const ROUND_PENDING = new RegExp(String.raw`^(?:洽谈|商谈|谈判|筹备(?:阶段|中)?(?=$|${ROUND_ACTION})|未(?:能)?\s*${ROUND_ACTION})`, "i");
const PLANNED_ROUND_ACTION = new RegExp(String.raw`^${ROUND_ACTION}`, "i");

function capitalClauses(summary: string): string[] {
  const clauses: string[] = [];
  let start = 0;
  for (const token of summary.matchAll(CAPITAL_CLAUSE_TOKENS)) {
    // Consume complete dates before looking for a connector between capital actions.
    if (token.groups?.date !== undefined) continue;
    clauses.push(summary.slice(start, token.index).trim());
    start = token.index + token[0].length;
  }
  clauses.push(summary.slice(start).trim());
  return clauses;
}

function isPendingRoundPredicate(predicate: string): boolean {
  const status = predicate.replace(ROUND_STATUS_PREFIX, "");
  const plan = /^(?:拟|计划|待)\s*/.exec(status);
  if (!plan) return ROUND_PENDING.test(status);
  // The date can qualify the action, but it cannot turn an intended use of proceeds into fundraising.
  return PLANNED_ROUND_ACTION.test(status.slice(plan[0].length).replace(ROUND_DATE, ""));
}

const CAPITAL_PROPOSAL = /^\s*(?:的)?(?:计划|方案|意向|协议|申请)/;
const CAPITAL_TOPIC = /融资|募资|增资|发(?:行)?新股|新增股份|新增股权|划拨|转让|投资|原股东|关联(?:方|公司|企业)/;
const NON_PARTICIPANT = /^(?:投资方|原股东)(?:未|没有|不)参与/;
const SECONDARY_CAPITAL = /^(?:完成的)?(?:(仅|只(?:是)?)(?:为)?)?(?:办理|完成)?(?:(?:存量(?:股份|股权)|老股)(?:划拨|转让|受让|出让|出售)|(?:划拨|转让|受让|出让|出售)(?:存量(?:股份|股权)|老股))/;

function directedCapitalEvidence(summary: string, recipient: string, roundKey: string, bounded: boolean) {
  const clauses = capitalClauses(summary);
  // Only paired aliases are collected in advance. A bare 全称 declaration may belong to another subject.
  const pairedNames = clauses.filter((part) => !RELATED_SUBJECT_INTRO.test(part) && !part.includes("全称")).join("，");
  const names = new Set(namesOf(recipient, pairedNames));
  let adjacentIndustryName: string | undefined;
  let named = false;
  let own = bounded;
  let current = true;
  let completionWithoutRound = false;
  let otherRoundCompleted = false;
  let finalRoundStatus: "completed" | "pending" | undefined;
  let secondary = false;
  let secondaryOnly = false;
  for (const [index, part] of clauses.entries()) {
    let clause = part.replace(CAPITAL_CLAUSE_CONNECTOR, "");
    const priorIndustryName = adjacentIndustryName;
    adjacentIndustryName = undefined;
    if (RELATED_SUBJECT_INTRO.test(clause) || DISTINCT_SUBJECT.test(clause)) {
      own = false;
      continue;
    }
    const quote = COMPANY_QUOTE.exec(clause);
    const legal = CAPITAL_LEGAL_SUBJECT.exec(clause);
    const legalName = legal?.[1];
    const explicitLegalName = legalName !== undefined && names.has(nameKey(legalName));
    const afterLegal = legal ? clause.slice(legal[0].length).trim() : "";
    // Relationship evidence can veto this introduction's inferred name, before it becomes the active subject.
    const sameIntroduction = !explicitLegalName && legalName?.endsWith("股份有限公司")
      && priorIndustryName && COMPANY_BACKGROUND.test(afterLegal)
      && (nameKey(legalName) === priorIndustryName || nameKey(legalName.replace(LEGAL_REGION_PREFIX, "")) === priorIndustryName);
    if (sameIntroduction && [afterLegal, clauses[index + 1] ?? ""]
      .some((description) => description.split(/(?:且|但|并)(?=与|同|和|为|系|是|并?非)/).some((part) => DISTINCT_SUBJECT.test(part)))) {
      own = false;
      continue;
    }
    // An inferred name applies to this introduction alone. Only explicit aliases are remembered.
    const statedName = legal && (sameIntroduction || explicitLegalName) ? legal[0]
      : quote?.index === 0 && names.has(nameKey((quote[1] ?? quote[2])!)) ? quote[0] : recipient;
    const afterName = clause.startsWith(statedName) ? clause.slice(statedName.length).trim() : undefined;
    if (afterName !== undefined && (!afterName || /^[（(:：]/.test(afterName) || COMPANY_BACKGROUND.test(afterName)
        || CURRENT_CAPITAL_DEAL.test(afterName) || CAPITAL_ROUND_SUBJECT.test(afterName)
        || CAPITAL_COMPLETION.test(afterName) || SECONDARY_CAPITAL.test(afterName) || FULL_NAME_DECLARATION.test(afterName))) {
      named = own = true;
      clause = afterName;
      if (FULL_NAME_DECLARATION.test(afterName)) {
        for (const name of namesOf(recipient, afterName)) names.add(name);
        continue;
      }
      const industry = STATED_INDUSTRY.exec(afterName)?.[1];
      if (industry && statedName === recipient && recipient.endsWith("股份")) {
        adjacentIndustryName = nameKey(recipient.slice(0, -2) + industry);
      }
    } else if (!CAPITAL_SUBJECT.test(clause) && NAMED_SUBJECT_INTRO.test(clause)) {
      // Even a background-only introduction changes the referent of a later 该公司.
      own = false;
      continue;
    }
    if (!clause || NON_PARTICIPANT.test(clause)) continue;
    // A generic 公司 inherits the active subject instead of switching back after another issuer.
    const currentBeforeSubject = CURRENT_CAPITAL_DEAL.test(clause);
    if (currentBeforeSubject) {
      current = true;
      clause = clause.replace(CURRENT_CAPITAL_DEAL, "");
    }
    clause = clause.replace(CAPITAL_SUBJECT, "");
    const currentAfterSubject = CURRENT_CAPITAL_DEAL.test(clause);
    if (currentAfterSubject) {
      current = true;
      clause = clause.replace(CURRENT_CAPITAL_DEAL, "");
    }
    if (EARLIER_CAPITAL_DEAL.test(clause)) {
      current = false;
      continue;
    }
    const disposal = SECONDARY_CAPITAL.exec(clause);
    const roundSubject = CAPITAL_ROUND_SUBJECT.exec(clause);
    const predicate = roundSubject ? clause.slice(roundSubject[0].length) : clause;
    const action = CAPITAL_COMPLETION.exec(predicate);
    const completion = (action && !CAPITAL_PROPOSAL.test(predicate.slice(action[0].length)))
      || (roundSubject && ROUND_COMPLETED.test(predicate));
    const pending = isPendingRoundPredicate(predicate);
    if (!disposal && !completion && !pending) {
      if (CAPITAL_TOPIC.test(clause)) own = false;
      continue;
    }
    if (!own || !current) continue;
    const reportedRounds = labelRuns(roundSubject?.[0] ?? action?.[0] ?? (pending ? clause : "")).flatMap(({ keys }) => keys);
    if (reportedRounds.length && roundKey !== "未标注") {
      if (reportedRounds.includes(roundKey)) finalRoundStatus = pending ? "pending" : "completed";
      else if (completion) otherRoundCompleted = true;
    } else if (pending && !reportedRounds.length
        && (currentBeforeSubject || currentAfterSubject || /(?:本次|本轮|此次|此轮)(?:融资|募资|交割)/.test(predicate))) {
      finalRoundStatus = "pending";
    } else if (completion) {
      completionWithoutRound = true;
    }
    if (disposal) {
      secondary = true;
      secondaryOnly ||= Boolean(disposal[1]);
    }
  }
  const wrongRound = finalRoundStatus === "pending" || (!finalRoundStatus && otherRoundCompleted);
  const completed = finalRoundStatus === "completed" || (!wrongRound && completionWithoutRound);
  return { named, completed, excluded: wrongRound || secondaryOnly || (secondary && !completed) };
}

function hasResidualDirectedAction(candidate: string, summary: string, roundKey: string): boolean {
  const quote = COMPANY_QUOTE.exec(candidate);
  // Words inside a quoted or registered name are not transaction evidence.
  const quotedName = quote?.[0] === candidate ? quote[1] ?? quote[2] : undefined;
  const legal = quote?.index !== 0 && LEGAL_SUFFIX.test(candidate);
  if (quotedName || legal) return directedCapitalEvidence(summary, quotedName ?? candidate, roundKey, true).excluded;
  const outsideName = quote?.index === 0 ? candidate.slice(quote[0].length) : candidate;
  // The object and method can occur on either side of the transfer verb.
  if (RESIDUAL_DIRECTED_ACTION.test(outsideName)
      || (TRANSFER_ACTION.test(outsideName) && (SHARE_ASSET.test(outsideName) || TRANSFER_METHOD.test(outsideName)))) return true;
  if (!SHARE_ASSET.test(outsideName)) return directedCapitalEvidence(summary, candidate, roundKey, true).excluded;
  // A short share company name needs an independent mention and a completed deal for that recipient.
  if (quote?.index === 0 || !RECOGNISABLE_NAME_END.test(candidate)) return true;
  const { named, completed, excluded } = directedCapitalEvidence(summary, candidate, roundKey, false);
  return !named || !completed || excluded;
}

function directedInvestmentParts(target: string, summary: string, title: string) {
  let name = target;
  let hasRelation = false;
  let sawConnector = false;
  const modifiers: string[] = [];
  while (name) {
    if (name.endsWith("的")) {
      hasRelation = true;
      name = name.slice(0, -1).trimEnd();
    }
    const connector = modifiers.length ? /(?:以及|及|与|和)$/.exec(name) : null;
    if (connector) sawConnector = true;
    const before = connector ? name.slice(0, connector.index).trimEnd() : name;
    const newCapital = sawConnector ? DIRECTED_NEW_CAPITAL_END.exec(before) : null;
    if (newCapital && NEGATED_CAPITAL_PREFIX.test(before.slice(0, newCapital.index))) {
      return { name: "", modifiers: modifiers.join("") };
    }
    const suffix = newCapital ?? DIRECTED_MODIFIER_END.exec(before);
    // A connector needs modifier evidence on both sides. Otherwise it stays
    // in the candidate name, just as an explicitly delimited terminal 控股 does.
    if (!suffix || (hasRelation && suffix[1] === "控股")) {
      // Check residual actions even after peeling a recognized modifier to the
      // left of a connector.
      if (sawConnector) {
        const { key } = readLabel(title, summary);
        // A strategic investment can still name a financing stage in its title.
        const roundKey = key === "战略" ? labelRuns(modifiers.join(" ")).at(-1)?.keys.at(-1) ?? "未标注" : key;
        if (hasResidualDirectedAction(before, summary, roundKey)) return { name: "", modifiers: modifiers.join("") };
      }
      return { name, modifiers: modifiers.join("") };
    }
    modifiers.unshift(suffix[1]!);
    name = before.slice(0, suffix.index).trimEnd();
  }
  return { name, modifiers: modifiers.join("") };
}

const TARGET_COUNT = String.raw`(?:\d+|[零一二两三四五六七八九十百千万几数多]+)\s*家`;
const COUNTED_TARGET = new RegExp(`^${TARGET_COUNT}|等\\s*(?:${TARGET_COUNT}|公司|企业|基金|机构|$)`);
const REFERENCED_TARGET = /^(?:(?:其|该)(?:公司|企业|基金|机构|项目)?|本轮|此次)$/;

function isCleanDirectedName(name: string, quoted: boolean): boolean {
  if (GENERIC_INVESTEE.test(name) || COUNTED_TARGET.test(name) || REFERENCED_TARGET.test(name)
      || /^未命名|等(?:[零一二两三四五六七八九十百千万几数多\d]+个项目|产业)$/.test(name)) return false;
  const legal = LEGAL_SUFFIX.test(name);
  // A trailing relation is not part of a plain name. An initial 的 (的卢深视) and
  // characters inside a bounded trade name are not grammatical markers.
  if (name.slice(1).includes("的") && !quoted && !legal && !RECOGNISABLE_NAME_END.test(name)) return false;
  return !/(?:公司|企业|基金|机构)(?:\s*\((?:有限|普通)合伙\))?$/.test(name) || legal;
}

function completedDirectedInvestment(text: string, done: RegExpExecArray | null, summary: string, title: string, hedges: RegExpExecArray[]): CompanyCandidate | undefined {
  if (!done || !/完成$/.test(done[0])) return undefined;
  const quote = COMPANY_QUOTE.exec(text);
  if (!(quote?.[2] && quote.index === 0) && hedges.some((hedge) => hedge.index < done.index)) return undefined;
  if (quote?.[2] && quote.index === 0
      && (done.index < quote[0].length || text.slice(quote[0].length, done.index).trim())) return undefined;
  const rest = text.slice(done.index + done[0].length).trim();
  if (!rest.startsWith("对") || !/投资|融资|入股/.test(rest)) return undefined;
  const target = DIRECTED_INVESTMENT.exec(rest)?.[1]?.trim();
  if (!target) return { name: null, investee: true };
  // An intended listing describes the recipient, rather than proposing this investment.
  const { name: recipient, modifiers } = directedInvestmentParts(target.replace(/^拟(?:赴[\p{Script=Han}]{1,4})?上市(?:公司|企业|的)(?=[\p{Script=Han}A-Za-z])/u, ""), summary, title);
  if (/拟/.test(modifiers)) return { name: null, tentativeInvestment: true };
  if (/收购|并购|控股|认缴|出资承诺/.test(modifiers)) return { name: null, investee: true };

  const quoteOfName = COMPANY_QUOTE.exec(recipient);
  const quotedName = quoteOfName?.[0] === recipient ? quoteOfName?.[1] ?? quoteOfName?.[2] : undefined;
  const name = quotedName ?? recipient;
  return name && isCleanDirectedName(name, quotedName !== undefined)
    ? { name, investee: true, completedDirectedInvestment: true }
    : { name: null, investee: true };
}

function dealEvidence(text: string, summary: string, title: string) {
  const done = doneIn(text);
  const normalizedSummary = nfkc(summary);
  return { done, inline: INLINE_ATTRIBUTION.exec(text), pending: pendingMatches(text, done, normalizedSummary), summary: normalizedSummary, title };
}

type DealEvidence = ReturnType<typeof dealEvidence>;

function companyCandidate(text: string, { done, inline, pending: hedges, summary, title }: DealEvidence): CompanyCandidate {
  const completedInvestment = completedDirectedInvestment(text, done, summary, title, hedges);
  if (completedInvestment) return completedInvestment;
  const pending = hedges[0];
  const cut = Math.min(...[done?.index, pending?.index, inline?.index]
    .filter((index): index is number => index !== undefined && index > 0));
  const attributedDeal = inline && inline.index === cut ? afterAttribution(text, inline) : "";
  const attributedInvestee = leadingInvestee(attributedDeal);
  if (attributedInvestee) return attributedInvestee;
  // Pending investor actions and an attributed 参与 with no completed action do not name the investor's own deal.
  if (attributedDeal.startsWith("参与")) return { name: null };
  if (pending && (pending.index === cut || attributedDeal.startsWith(pending[0]))
      && isPendingInvestor(text.slice(pending.index + pending[0].length).trimStart())) return { name: null };

  if (pending?.index === 0 && pending[0].startsWith("拟") && !DESCRIPTOR.test(text.slice(0, done?.index))) {
    const repeated = hedges[1];
    const name = repeated?.[0] === "拟" ? text.slice(0, repeated.index).trim() : "";
    return { name: isShortNiCompany(name, summary) ? name : null };
  }
  const quoted = companyQuotation(text, cut);
  if (quoted) {
    const afterQuote = text.slice(quoted.index + quoted[0].length).trimStart();
    return leadingInvestee(afterQuote) ?? { name: quoted[1] ?? quoted[2]! };
  }
  if (Number.isFinite(cut)) {
    const lead = text.slice(0, cut);
    const name = lead.split(DEAL_NOUN, 1)[0] ?? null;
    return { name: name === lead && done?.index === cut ? issuerBeforeCompletion(name.replace(COMPLETED_ACTION_TAIL, "")) : name };
  }

  const noun = DEAL_NOUN.exec(text);
  const investorVerb = INVESTOR_VERB.exec(text);
  if (investorVerb && (!noun || investorVerb.index < noun.index)) {
    return { name: investeeAfterVerb(text.slice(investorVerb.index + investorVerb[0].length)), investee: true };
  }
  return { name: noun && noun.index > 0 ? text.slice(0, noun.index) : null };
}

function isPendingInvestor(rest: string) {
  if (!INVESTOR_HEDGE.test(rest)) return false;
  if (!rest.startsWith("向")) return true;
  // 拟向现有股东融资 names the issuer, while 拟向一家未具名企业注资 names the investor.
  return !/^(?:向)[^，,。；;]*?(?:融资|募资)/.test(rest) || /注资|投资|入股|增持|收购/.test(rest);
}

// Consume the publication action and its separators before the company-suffix descriptor rule.
function cleanCompanyName(candidate: string) {
  return candidate.replace(PUBLICATION_ACTION_TAIL, "").replace(DATE_AT_LEAD_END, "").replace(/^[“"]([^”"]{1,12})[”"]/, "")
    .replace(DESCRIPTOR, "").replace(TRAILING_NOISE, "").trim().replace(/[·•‧]$/, "").trimEnd()
    .replace(/^[“"「『]|[”"」』]$/g, "").trim();
}

function readCompany(text: string, evidence: DealEvidence): { name: string | null; several?: boolean; unnamedInvestee?: boolean; tentativeInvestment?: boolean; completedDirectedInvestment?: boolean } {
  const { name: candidate, investee, tentativeInvestment, completedDirectedInvestment } = companyCandidate(text, evidence);
  if (!candidate) return { name: null, unnamedInvestee: investee, tentativeInvestment };
  const name = cleanCompanyName(candidate);
  // Two organisations joined by 、和与 in the subject: a roundup or a co-subject, never guessed.
  if (/[、]|(?<=[一-鿿]{2})[和与及](?=[一-鿿]{2})/.test(name)) return { name: null, several: true };
  if (name.length < 2 || name.length > 30 || UNNAMED_SUBJECT.test(name) || /^(?:完成|获得|公布|宣布|收获|拿下|交割|官宣)$/.test(name) || /融资|\d+亿|\d+万/.test(name)) return { name: null, unnamedInvestee: investee };
  return { name, completedDirectedInvestment };
}

const CURRENCY = "美元|美金|欧元|港元|港币|英镑|日元|新加坡元|元";
const AMOUNT = new RegExp(String.raw`(超过|将近|近|约|超|逾|过|上|达|突破)?\s*((?:\d+(?:\.\d+)?\s*)?[数十百千]{0,3}\s*(?:万|亿)(?:多|余)?(?:\s*级)?)\s*(${CURRENCY})?(\s*人民币)?(?:\s*级)?`, "g");
// A leading investor modifier describes the object of the same completion.
const INVESTOR_OBJECT_MODIFIER = /^\s*(?:了\s*)?由\s*(?<investor>[^，,。；;！？!?|]{2,70}?)(?:(?:联合|共同|独家)\s*)?(?:领投|跟投|参投|投资|出资)\s*的\s*/;
const INVESTOR_STAGE_DESCRIPTION = new RegExp("^.{2,30}?" + ONE_LABEL + "\\s*轮(?:的)?(?:投资方|投资人|出资方)\\s*", "i");
const DIRECT_FINANCING_OBJECT = new RegExp(String.raw`^\s*(?:了\s*)?(?:(?:总额|金额|规模)?\s*(?:人民币\s*)?(?:${AMOUNT.source})\s*(?:的\s*)?)?(?:(?:${ONE_LABEL}(?:${SEP}${ONE_LABEL})*|首|新一?|第一|数|多)\s*轮\s*)?(?:股权|战略)?(?:融资|募资|增资)`, "i");
const AMOUNT_BEFORE_PARTICIPATION = new RegExp(String.raw`^(?:${AMOUNT.source})\s*参与\s*`);

function hasAmount(text: string): boolean {
  for (const [whole, , num = "", currency, rmb] of nfkc(text).matchAll(AMOUNT)) {
    if (currency || rmb || /级/.test(whole) || /\d|数/.test(num)) return true;
  }
  return false;
}

type SkipReason = "负面进展" | "上市计划" | "汇总标题" | "标题列出多家公司" | "复合范围且标题没有单笔交易的证据" | "传闻" | "读不出公司";
type Skipped = Partial<Record<SkipReason, number>>;

const MERGE_DAYS = 30;

const MODEL_BUCKETS: readonly FundingBucket[] = ["种子/天使", "Pre-A", "A轮", "B轮", "C轮及以后", "战略融资", "Pre-IPO"];

function filterBucket(key: string, tags: readonly string[]): FundingBucket {
  if (key === "未标注") return MODEL_BUCKETS.find((bucket) => tags.includes(bucket)) ?? "未标注";
  if (/^(?:种子|天使)/.test(key)) return "种子/天使";
  if (/^Pre-A/.test(key)) return "Pre-A";
  if (/^A/.test(key)) return "A轮";
  if (/^(?:Pre-)?B/.test(key)) return "B轮";
  if (/^(?:Pre-)?[C-H]/.test(key)) return "C轮及以后";
  if (key === "战略") return "战略融资";
  return "Pre-IPO";
}

/** Order reports by their Beijing disclosure date and the publication tie-breakers. */
export function orderedFundingReports(input: readonly FundingReport[]) {
  return input.map((report) => ({ report, day: beijingDate(report.published_at) }))
    .sort(({ report: a, day: ad }, { report: b, day: bd }) =>
      (ad < bd ? -1 : ad > bd ? 1 : 0)
      || Number(a.date_only) - Number(b.date_only)
      || a.published_at.getTime() - b.published_at.getTime()
      || a.discovered_at.getTime() - b.discovered_at.getTime()
      || (a.article_id < b.article_id ? -1 : a.article_id > b.article_id ? 1 : 0));
}

export function fundingReportSubject(report: FundingReport) {
  const title = nfkc(report.title);
  const day = beijingDate(report.published_at);
  const { text: clause } = selectDeal(report.title, report.summary ?? "", day);
  const withoutAttribution = clause.replace(ATTRIBUTION, "");
  const withoutPrefix = trimHeadlinePrefix(withoutAttribution, report.summary ?? "", title, day);
  const deal = withoutPrefix.replace(ATTRIBUTION, "");
  const attributed = withoutAttribution !== clause || deal !== withoutPrefix;
  const evidence = dealEvidence(deal, report.summary ?? "", title);
  const { name: company, several, unnamedInvestee, tentativeInvestment, completedDirectedInvestment } = readCompany(deal, evidence);
  const headline = isDigestReport(title, evidence.summary, report.composite, day)
    ? "汇总标题"
    : headlineSkipReason(title, deal, attributed, evidence);
  const reason = headline === "负面进展" || headline === "汇总标题" ? headline
    : tentativeInvestment ? "传闻"
    : unnamedInvestee ? "读不出公司"
    : several ? "标题列出多家公司"
    : report.composite && !(company && (labelRuns(deal).length || hasAmount(deal))) ? "复合范围且标题没有单笔交易的证据"
    : completedDirectedInvestment ? null
    : headline ?? (company ? null : "读不出公司");
  return { company, reason };
}

export function companyAnchor(company: string | null, summary: string) {
  const legal = company && titleLegalName(company);
  return { names: new Set(company ? namesOf(company, summary) : []), legal: legal ? nameKey(legal) : null };
}

export function matchingCompanyKeys(anchors: ReadonlyMap<string, ReturnType<typeof companyAnchor>>, candidate: ReturnType<typeof companyAnchor>) {
  return [...anchors].filter(([, anchor]) => {
    if (candidate.legal && anchor.legal && candidate.legal !== anchor.legal) return false;
    return [...candidate.names].some((name) => anchor.names.has(name));
  }).map(([key]) => key);
}

export function mergeFundingReports(input: readonly FundingReport[]): { rounds: Round[]; skipped: Skipped } {
  const rounds: Round[] = [];
  const skipped: Skipped = {};
  const anchors = new Map<string, ReturnType<typeof companyAnchor>>();
  for (const { report, day } of orderedFundingReports(input)) {
    const { company, reason } = fundingReportSubject(report);
    if (reason) skipped[reason] = (skipped[reason] ?? 0) + 1;
    if (reason || !company) continue;
    const candidate = companyAnchor(company, report.summary ?? "");
    const matches = matchingCompanyKeys(anchors, candidate);
    // Only the first report's names can attract another report. An ambiguous report stands alone.
    const companyKey = matches.length === 1 ? matches[0]! : report.article_id;
    if (matches.length === 0) anchors.set(companyKey, candidate);
    const roundEvidence = readLabel(report.title, report.summary ?? "", company, false, day);
    const { key: mergeKey, display: roundLabel } = roundEvidence;
    const round = rounds.find((r) => r.companyKey === companyKey && r.mergeKey === mergeKey && day <= addDays(r.day, MERGE_DAYS));
    const fields: FundingFields = round?.fields ?? {
      amount: null, amountReports: [], amountConflict: false, investors: [], supplementedOn: null, sectors: [],
    };
    const objectInvestorFallbacks = round?.objectInvestorFallbacks ?? new Set<string>();
    const { text, stageText = text } = selectDeal(report.title, report.summary ?? "", day);
    addFundingFields(fields, { ...report, title: stripCurrentDateline(report.title, day) }, stageText, company, roundEvidence, day, round?.day ?? day, hasStageList, objectInvestorFallbacks);
    if (round) round.members.push(report);
    else rounds.push({
      companyKey, company, mergeKey, roundLabel, filterBucket: filterBucket(mergeKey, report.tags),
      day, main: report, members: [report], fields, objectInvestorFallbacks,
    });
  }
  for (const round of rounds) {
    round.fields.sectors = fundingSectors(round.members, MODEL_BUCKETS);
    round.fields.investors = fundingInvestorNames(round.fields.investors, round.objectInvestorFallbacks);
  }
  return { rounds, skipped };
}
