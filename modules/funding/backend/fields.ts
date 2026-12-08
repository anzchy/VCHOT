// Read only what the report attributes to the round (docs/funding-rules.md).
import { TOPIC_TAGS } from "@aihot/industry/taxonomy";
import type { FundingWindowRow } from "../contract.ts";
import { doneIn, REGION_NOTE } from "./report-text.ts";

type Tier = NonNullable<FundingWindowRow["amountTier"]>;
type Amount = { text: string; tier: Tier; currency: string; value: string | null };
export interface FundingFields {
  amount: Amount | null;
  amountReports: Array<{ articleId: string; amount: string }>;
  amountConflict: boolean;
  investors: string[];
  supplementedOn: string | null;
  sectors: string[];
}

const CURRENCY = "新加坡元|美元|美金|欧元|港元|港币|英镑|日元|元";
const DIGITS = "一二两三四五六七八九";
const NUMERAL = `0-9０-９.．点零〇${DIGITS}十百千万亿数半壹贰叁肆伍陆柒捌玖拾佰仟`;
const QUALIFIER = "超过|将近|近|约|超|逾|过|上|达|突破";
const AMOUNT = new RegExp(String.raw`(?<![${NUMERAL}])(${QUALIFIER})?\s*([${NUMERAL}]*\s*(?:[十百千]\s*)?[万亿](?:多|余)?(?:\s*级)?)\s*(${CURRENCY})?(\s*人民币)?(?:\s*级)?`, "g");
// A colloquial ending such as 一千二 can refer to 1200. Require an explicit unit or zero.
const CHINESE_QUANTITY = new RegExp(`^(?!.*[千百][${DIGITS}]$)(?:([${DIGITS}])千)?(?:[零〇]?([${DIGITS}])百)?(?:[零〇]?([${DIGITS}]?十))?(?:[零〇]?([${DIGITS}]))?$`);
const MULTIPLIER: Readonly<Record<string, number>> = { "": 1, 十: 10, 百: 100, 千: 1000 };
const NOT_THIS_ROUND = /(?:累计|合计|共计|总计|累积|估值|营收|收入|销售额|利润|投前|投后|此前|上一轮|前一轮|有望|预计|或超|或达|计划|拟)[^，,。；;]{0,6}$/;
const RANGE_LINK = "至|到|[-－–—−~～]";
const RANGE_LEFT = new RegExp(String.raw`[${NUMERAL}]\s*(?:(?:${CURRENCY})\s*)?(?:人民币\s*)?(?:${RANGE_LINK})\s*$`);
const RANGE_RIGHT = new RegExp(String.raw`^\s*(?:${RANGE_LINK})\s*(?:(?:${QUALIFIER})\s*)?[${NUMERAL}]`);
const TIER: Record<Tier, number> = { fuzzy: 0, approximate: 1, exact: 2 };

const normalized = (s: string) => s.normalize("NFKC").replace(/\s+/g, "");
const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Compare concrete values written in the same unit without changing the displayed amount. */
function concreteValue(quantity: string, unit: string): string | null {
  const arabic = /^(\d+(?:\.\d+)?)([十百千]?)$/.exec(quantity);
  if (arabic) return `${Number(arabic[1]) * MULTIPLIER[arabic[2]!]!}${unit}`;
  if (!quantity) return null;
  const chinese = CHINESE_QUANTITY.exec(quantity);
  if (!chinese) return null;
  const digit = (s = "") => s ? "一二三四五六七八九".indexOf(s === "两" ? "二" : s) + 1 : 0;
  const [, thousands, hundreds, tens, ones] = chinese;
  const value = digit(thousands) * 1000 + digit(hundreds) * 100 + (tens ? (digit(tens.slice(0, -1)) || 1) * 10 : 0) + digit(ones);
  return value ? `${value}${unit}` : null;
}

function* amountsIn(text: string): Generator<Amount & { index: number; end: number }> {
  for (const m of text.matchAll(AMOUNT)) {
    const [whole, prefix, num, currency, rmb] = m;
    const [, quantity, unit] = /^(.*)([万亿])(?:多|余)?(?:级)?$/.exec(normalized(num!))!;
    const value = concreteValue(quantity!, unit!);
    const vague = /^(?:数[十百千]?|[百千]?)$/.test(quantity!);
    if (!value && (!vague || (!currency && !rmb && !/[数级]/.test(whole)))) continue;
    const index = m.index + whole.length - whole.trimStart().length;
    yield {
      text: whole.trim(),
      value,
      tier: /数|级|多/.test(whole) ? "fuzzy" : prefix || /余/.test(whole) ? "approximate" : value === null ? "fuzzy" : "exact",
      currency: currency === "美金" ? "美元" : currency === "港币" ? "港元" : !currency || currency === "元" ? "人民币" : currency,
      index, end: m.index + whole.length,
    };
  }
}

const CLAUSE = /[，,；;。!！|｜]|\s[-—–]\s/;

function lastRoundPrefix(clause: string, lastRound: string): string | undefined {
  const text = clause.normalize("NFKC");
  const stage = lastRound === "战略" ? "战略(?:轮|融资|投资)" : escapeRegex(lastRound).replace(/^Pre-/, "Pre[- ]?") + "\\s*轮";
  const explicit = lastRound === "未标注" ? "" : `|${stage}`;
  const prefix = new RegExp(`^(?:其中[：:]?)?(?:最新一轮|最后一轮|本轮|本次${explicit})`, "i").exec(text)?.[0];
  if (prefix && !/^[\s:：]*(?:[两二三四五多0-9]轮|合计|共计|总计|累计)/.test(text.slice(prefix.length))) return prefix;
  return undefined;
}

function readAmount(title: string, deal: string, summary: string, lastRound: string | null): Amount | null {
  const compactSummary = normalized(summary);
  const pick = (clause: string, before: string, after = "") => {
    for (const { index, end, ...amount } of amountsIn(clause)) {
      const left = before + clause.slice(0, index);
      if (NOT_THIS_ROUND.test(left)) continue;
      if (RANGE_LEFT.test(left) || RANGE_RIGHT.test(clause.slice(end) + after)) continue;
      const value = escapeRegex(normalized(amount.text).replace(/(?:人民币|元)$/, ""));
      if (new RegExp(`(?:累计|合计|共计|总计|累积)[^，,。;]{0,8}(?<![${NUMERAL}])${value}(?![${NUMERAL}])`).test(compactSummary)) return null;
      return amount;
    }
    return undefined;
  };

  const titleClauses = title.split(CLAUSE);
  if (lastRound !== null) {
    const lead = summary.split(/[。；;]/).slice(0, 2).flatMap((sentence) => sentence.split(/[，,]/));
    for (const raw of [...titleClauses, ...lead]) {
      const clause = raw.trim();
      if (!lastRoundPrefix(clause, lastRound)) continue;
      const amount = pick(clause, "");
      if (amount !== undefined) return amount;
    }
    return null;
  }

  // Use the same deal clause as the round parser, keeping the original typography.
  const titleClause = titleClauses.find((c) => c.normalize("NFKC").trim() === deal);
  if (titleClause) {
    const at = title.indexOf(titleClause);
    const amount = pick(titleClause, title.slice(0, at), title.slice(at + titleClause.length));
    if (amount !== undefined) return amount;
  }

  let before = "";
  const first = summary.split(/[。；;]/)[0] ?? "";
  for (const clause of first.split(/[，,]/)) {
    if (/融资|募资|增资|投资/.test(clause)) {
      const amount = pick(clause, before);
      if (amount !== undefined) return amount;
    }
    before += `${clause}，`;
  }
  return null;
}

function addAmount(fields: FundingFields, articleId: string, title: string, deal: string, summary: string, lastRound: string | null): boolean {
  const amount = readAmount(title, deal, summary, lastRound);
  const current = fields.amount;
  if (!amount || (current && amount.currency !== current.currency)) return false;

  const report = { articleId, amount: amount.text };
  if (!current || TIER[amount.tier] > TIER[current.tier]) {
    fields.amount = amount;
    fields.amountReports = [report];
    fields.amountConflict = false;
    return true;
  }
  if (amount.tier === current.tier && amount.tier !== "fuzzy") {
    fields.amountReports.push(report);
    if (current.value !== null && amount.value !== null && amount.value !== current.value) fields.amountConflict = true;
  }
  return false;
}

const GENERIC_INVESTOR = /^(?:多家|知名|头部|国际|若干|一家|数家|多位|其他|部分|产业|专业|地方|全球|国内|海外|老股东$|新股东$|现有股东$|原有股东$|个人$|高净值个人$)|(?:机构|投资方|投资人们|股东|资本方|产业方|资方|合作伙伴|国资平台|现有方|新投资方|相关方|参与方)$/;
const GENERIC_CAPITAL = /^(?:多方|社会资本|基金|国资|省市区(?:[一二三四五六七八九0-9]级)?基金)$/;
const REGION_CAPITAL_SUFFIX = /(?:(?:[两二三四五多]地)(?:产业)?基金|(?:等地)?国资(?:平台)?)$/;
// Bare 投资 only closes at the end of the clause, since it can be part of a name.
const INVESTOR_CLOSE = /(?:联合领投|共同领投|领投|独家投资|联合投资|共同投资|共同出资|联合出资|共同参与|战略投资|联手加注|持续加注|继续追加投资|追加投资|继续追加|超额跟投|联合跟投|跟投|参投|追投|继投|跟进|加码|加注|入局|入股|注资|参与|出资)(?=$|[、])|投资$/g;
const INVESTOR_ROLE = "(?:产业|战略)?(?:投资方|投资者|投资机构|出资方)";
const INVESTOR_CONTEXT = "^(?:其中)?(?:本轮|此轮|本次|最新一轮|最新)?";
const LIST_OPEN = new RegExp(`${INVESTOR_CONTEXT}(?:新增|引入)?${INVESTOR_ROLE}(?:包括|为|含|有(?!待)|涵盖|系|:)|^股东阵容[^,]*?(?:包括|涵盖)`);
const INVESTOR_METADATA = new RegExp(`${INVESTOR_CONTEXT}${INVESTOR_ROLE}(?:来自|未披露|尚未|暂未|有待)`);
const NAMES_WITH_ROLE = new RegExp(`${INVESTOR_CONTEXT}(?:新增|引入)(.+?)(?:作为|担任)${INVESTOR_ROLE}$`);
const INTRODUCED_INSTITUTION = new RegExp(String.raw`${INVESTOR_CONTEXT}引入([^\s,、]*?)投资机构\s+(?=[A-Za-z])`);
const TENTATIVE_INVESTORS = /^(?:其中)?(?:本轮|本次|此轮)?\s*(?:拟|计划|预计|考虑|有望|将)/;
const AMOUNT_IN_NAME = /(?:\d+(?:\.\d+)?|[一二三四五六七八九十百千]+|数)\s*[十百千]?\s*(?:万|亿)?\s*(?:元|美元|美金|欧元)/;
const investorKey = (name: string) => normalized(name).toLowerCase().replace(/^["'“”‘’「」『』《》]+|["'“”‘’「」『』《》]+$/g, "");

function cleanInvestor(raw: string): string | null {
  const name = raw.replace(/[（(][^）)]*[）)]/g, "")
    .replace(/^.*(?:旗下|管理的|子公司|孙公司)/, "")
    .replace(/^(?:(?:其中|本轮|本次|此轮|由|获|并|及|以及|和|与|老股东|新股东|现有股东|股东|新投资方|投资方|知名|还有)\s*)+/, "")
    .replace(/^[一-鿿]{0,8}?(?:投资机构|机构)\s*(?=[A-Za-z])/, "")
    .replace(/^(?:新加坡|美国|日本|中东|欧洲|英国|德国|法国|韩国)(?=[A-Za-z])/, "")
    .replace(/等.*$|[两三四五多数](?:名|家|位).*$/, "")
    .replace(/(?:作为|分别|均为|持续|继续|联合|共同|超额|联手)$/, "")
    .replace(/\s+/g, " ").trim();
  if (name.length < 2 || name.length > 24 || GENERIC_INVESTOR.test(name) || GENERIC_CAPITAL.test(name)) return null;
  if (REGION_NOTE.test(name.replace(REGION_CAPITAL_SUFFIX, ""))) return null;
  if (AMOUNT_IN_NAME.test(name) || /融资|轮|[\d一二三四五六七八九十]+(?:万|亿)|公司$|有限公司|估值|资金|产品|用于|团队|创办|成立|孵化|发起/.test(name)) return null;
  return name;
}

const ORGANIZATION_KIND = "资本|基金|国投|产投|创投|投资|集团|股份|公司|中心|研究院|机器人|证券|银行|金融|合伙|控股";
const ORGANIZATION_NAME = new RegExp(`.+(?:${ORGANIZATION_KIND})$`);
const BARE_ORGANIZATION_KIND = new RegExp(`^(?:${ORGANIZATION_KIND})$`);

function* investorNames(list: string) {
  for (const part of list.replace(/^(?:由|获)/, "").split(/[、]|以及/)) {
    const halves = part.split(/和|及|与/);
    for (const candidate of halves.every((half) => half.trim().length >= 2) ? halves : [part]) {
      const names = candidate.split("联合").map((part) => part.trim());
      // 「金沙江联合资本」 contains the organization type, not a second standalone name.
      if (names.length > 1 && names[0] && !BARE_ORGANIZATION_KIND.test(names.at(-1)!)) {
        const joined = names.map(cleanInvestor);
        if (joined.every((name): name is string => name !== null && ORGANIZATION_NAME.test(name))) yield* joined;
        continue;
      }
      const name = cleanInvestor(candidate);
      if (name) yield name;
    }
  }
}

function* readInvestors(summary: string, lastRound: string | null) {
  for (const sentence of summary.normalize("NFKC").split(/[。;]/).slice(0, 2)) {
    let lookingBack = false;
    for (const raw of sentence.split(",")) {
      const clause = raw.trim();
      if (/^(?:本轮|本次)/.test(clause)) lookingBack = false;
      if (/此前|上一轮|前一轮|曾获|曾参与|之前|上轮|前轮/.test(clause)) lookingBack = true;
      if (lookingBack) continue;
      const prefix = lastRound === null ? "" : lastRoundPrefix(clause, lastRound);
      if (prefix === undefined) continue;
      const text = clause.slice(prefix.length).trim().replace(/^[:：]\s*/, "");
      if (TENTATIVE_INVESTORS.test(text)) continue;
      const body = text.replace(/^已(?=由)/, "");
      if (INVESTOR_METADATA.test(body)) continue;
      const named = NAMES_WITH_ROLE.exec(body);
      if (named) {
        yield* investorNames(named[1]!);
        continue;
      }
      const institution = INTRODUCED_INSTITUTION.exec(body);
      if (institution && (!institution[1] || REGION_NOTE.test(institution[1]))) {
        yield* investorNames(body.slice(institution[0].length));
        continue;
      }
      const open = LIST_OPEN.exec(body);
      if (open) {
        yield* investorNames(body.slice(open[0].length).replace(/(?:作为|担任).*$/, ""));
        continue;
      }
      // Completion clauses describe the financed company unless the text introduces an investor.
      if (doneIn(body) && !/^(?:其中)?(?:(?:本轮|本次|此轮)\s*)?(?:由|获)/.test(body)) continue;
      let from = 0;
      for (const m of body.matchAll(INVESTOR_CLOSE)) {
        yield* investorNames(body.slice(from, m.index));
        from = m.index + m[0].length + 1;
      }
    }
  }
}

export function fundingSectors(members: readonly { tags: string[] }[], roundTags: readonly string[]): string[] {
  const tags = new Set(members.flatMap((member) => member.tags));
  return TOPIC_TAGS.filter((tag) => tags.has(tag) && !roundTags.includes(tag));
}

export function addFundingFields(
  fields: FundingFields,
  report: { article_id: string; title: string; summary: string | null },
  deal: string, lastRound: string | null, day: string, firstDay: string,
) {
  const summary = report.summary ?? "";
  const improvedAmount = addAmount(fields, report.article_id, report.title, deal, summary, lastRound);
  const before = fields.investors.length;
  for (const investor of readInvestors(summary, lastRound)) {
    if (!fields.investors.some((current) => investorKey(current) === investorKey(investor))) fields.investors.push(investor);
  }
  if (day > firstDay && (improvedAmount || fields.investors.length > before)) fields.supplementedOn = day;
}
