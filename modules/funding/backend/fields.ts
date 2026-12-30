// Read only what the report attributes to the round (docs/funding-rules.md).
import { REGION_NOTE } from "@aihot/contracts/company-names";
import { ENTITY_TAGS, TOPIC_TAGS } from "@aihot/industry/taxonomy";
import type { FundingWindowRow } from "../contract.ts";
import { COMPLETED_ACTION_TAIL, CURRENT_FINANCING_ADVERB, fundingHeadline, TRAILING_SAME_DATE_ADVERB } from "./report-text.ts";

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

export interface InvestorObjectEvidence {
  source: "title" | "summary";
  clause: string;
  objectStart: number;
  investor: string;
}

const CURRENCY = "澳大利亚元|加拿大元|新加坡元|新西兰元|瑞士法郎|印度卢比|人民币|美元|美金|欧元|港元|港币|英镑|日元|澳元|加元|韩元|韩币|纽元|瑞郎|卢比|泰铢|元";
const CURRENCY_ALIAS: Readonly<Record<string, string>> = {
  美金: "美元", 港币: "港元", 元: "人民币", 澳大利亚元: "澳元", 加拿大元: "加元",
  韩币: "韩元", 纽元: "新西兰元", 瑞郎: "瑞士法郎", 印度卢比: "卢比",
};
const DIGITS = "一二两三四五六七八九";
const NUMERAL = `0-9.点零〇${DIGITS}十百千万亿数几半壹贰叁肆伍陆柒捌玖拾佰仟个多余`;
const QUALIFIER = "接近|近乎|超过|将近|约为|约合|近|约|超|逾|过|上|达|突破";
const AMOUNT_LEVEL = "级(?:别)?";
const CANDIDATE = new RegExp(String.raw`(?:${QUALIFIER})?\s*[${NUMERAL}]+(?:\s+[\d.点零〇${DIGITS}十百千万亿数几半个多余]+)*\s*(?:${AMOUNT_LEVEL}\s*)?(?:(?:${CURRENCY})(?:\s*人民币)?\s*)?(?:${AMOUNT_LEVEL})?`, "g");
const MONEY_PHRASE = new RegExp(`^(?<qualifier>${QUALIFIER})?(?<number>[${NUMERAL}]+?)(?<margin>余)?(?<prelevel>${AMOUNT_LEVEL})?(?<currency>${CURRENCY})?(?<rmb>人民币)?(?<level>${AMOUNT_LEVEL})?$`);
const CHINESE_INTEGER = new RegExp(`^(?!.*[千百][${DIGITS}]$)(?:([${DIGITS}])千)?(?:[零〇]?([${DIGITS}])百)?(?:[零〇]?([${DIGITS}]?十))?(?:[零〇]?([${DIGITS}]))?$`);
const MULTIPLIER: Readonly<Record<string, bigint>> = { "": 1n, 十: 10n, 百: 100n, 千: 1000n };
const HAN_DIGIT: Readonly<Record<string, number>> = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
const FORMAL_DIGIT: Readonly<Record<string, string>> = { 壹: "一", 贰: "二", 叁: "三", 肆: "四", 伍: "五", 陆: "六", 柒: "七", 捌: "八", 玖: "九", 拾: "十", 佰: "百", 仟: "千" };
const CUMULATIVE = /(?:累计|合计|共计|总计|累积|共(?!同|享))[^,。;]{0,8}$/;
const OTHER_AMOUNT = /(?:估值|营收|收入|销售额|利润|投前|投后|此前|上一轮|前一轮|有望|预计|或超|或达|计划|拟|注册资本|授信)[^,。;]{0,8}$/;
const HISTORICAL_AMOUNT = /此前|曾(?:经)?(?:先后|累计)?(?:完成|获得?|融资)|成立[^,。;]{0,10}(?:以来|年来)/;
const LAST_YEAR_FUNDING = /去年[^,。;]{0,10}(?:完成|获得?|融资)/;
const HISTORICAL_PERIOD = /至此|今年以来(?!\s*(?:首笔|本轮|此次))/;
const POST_DEAL_CONTEXT = /(?:交易|融资)\s*(?:(?:落地|完成|交割|到账|发生)\s*)?(?:之)?后/;
const POST_DEAL_FRAME = new RegExp(`${POST_DEAL_CONTEXT.source}\\s*$`);
const AGGREGATE_AMOUNT = /累计|共计|总计|总额|规模/;
const COMPLETED_FINANCING = /完成|获得?|拿下/;
const NAMED_STAGE = /(?:(?:pre-?\s*)?[A-H](?:\d+|\+{1,4})?|(?:天使|种子)\+*)\s*轮/i;
const HISTORICAL_FUNDING = new RegExp(String.raw`(?:历史|以往|往年|上轮|上一轮|前一轮)\s*(?:${NAMED_STAGE.source}\s*)?融资`, "i");
const DATED_FUNDING = new RegExp(String.raw`^(?:(?:公司|该公司|其)\s*)?((?:19|20)\d{2})\s*年(?:度|内|\s*(?:0?[1-9]|1[0-2])\s*月)?\s*(?:的\s*|(?:公司|该公司|其)\s*)?(?:${NAMED_STAGE.source}\s*)?(?=融资|募资|增资)`, "i");
const NAMED_ROUND_CUE = new RegExp(`${NAMED_STAGE.source}(?:融资|投资)`, "i");
const STAGE_AT_START = new RegExp(`^${NAMED_STAGE.source}`, "i");
const ROUND_AFTER_AMOUNT = new RegExp(`^\\s*${NAMED_ROUND_CUE.source}`, "i");
const ROUND_ACTIVITY = /^(?:的\s*)?(?:意向|路演|洽谈|授信|申请|计划|可行性论证|首期(?:交割|到账))/;
const DENIED_AMOUNT_LEAD = new RegExp(String.raw`(?:否认|未(?:曾|能)?)(?:${NAMED_ROUND_CUE.source}|已经|已|曾经|曾|正式|宣布|完成|获(?:得)?|拿下|本轮|本次|此次|融资|总(?:额|规模|金额)|规模|金额|为|\s)*$`, "i");
const ROUND_CONJUNCTION = "(?:并(?:且)?|且|但(?:是)?|同时|随后)";
const ROUND_COORDINATION = new RegExp(String.raw`^${ROUND_CONJUNCTION}\s*(?=\S)`);
const ROUND_ADJUNCT = /^(?:由(?!于)|(?:(?:本轮|融资|募集)?资金)?(?:将)?用于)\s*(?=\S)/;
const ROUND_CLOSURE = /^(?:已)?(?:完成|交割|到账|落地)/;
const ROUND_REFERENCE = "(?:该轮|本轮|此次|本次|这(?:笔|轮)|上述|该笔)";
const ISSUER_REFERENCE = /^(?:(?:该|这家|本)?(?:公司|企业|集团)|其)\s*/;
const NOT_COMPLETED = String.raw`(?:(?:并|尚|仍|实际)\s*)?未(?:曾|能)?\s*(?:(?:实际|全额|正式)\s*)?`;
const CLOSING_ACTION = "(?:交割|到账|落地)";
const ROUND_SCOPE = String.raw`(?:${NAMED_STAGE.source}|${ROUND_REFERENCE})?\s*`;
const FINANCING_NOUN = "(?:融资|投资|交易|增资)";
const SETTLEMENT_NOUN = String.raw`(?:${FINANCING_NOUN}?资金|股权)`;
const TRANSACTION_OBJECT = String.raw`${ROUND_SCOPE}(?:${FINANCING_NOUN}(?:\s*${CLOSING_ACTION})?|${SETTLEMENT_NOUN}?\s*${CLOSING_ACTION})`;
const REPORTED_COMPLETION = String.raw`(?:(?:已经|已|曾|此前)\s*)?(?:完成|获(?:得)?|拿下)\s*`;
const DENIAL_OBJECT_BOUNDARY = String.raw`(?:\s*的\s*(?:消息|报道|传闻|说法))?(?=\s*(?:$|${ROUND_CONJUNCTION}))`;
const FINANCING_DENIALS = [
  // The object can follow the action or be the subject of a negated statement.
  new RegExp(String.raw`^否认\s*(?:${REPORTED_COMPLETION})?(${TRANSACTION_OBJECT})(?:\s*${REPORTED_COMPLETION})?${DENIAL_OBJECT_BOUNDARY}`, "i"),
  new RegExp(String.raw`^${NOT_COMPLETED}(?:(?:完成\s*)?(${TRANSACTION_OBJECT})|完成|签署\s*(${ROUND_SCOPE}${FINANCING_NOUN}协议))${DENIAL_OBJECT_BOUNDARY}`, "i"),
  new RegExp(String.raw`^(${TRANSACTION_OBJECT}|${ROUND_SCOPE}${SETTLEMENT_NOUN})\s*${NOT_COMPLETED}(?:完成|${CLOSING_ACTION})${DENIAL_OBJECT_BOUNDARY}`, "i"),
];
const ROUND_REPORT_DENIED = /^(?:的\s*)?(?:消息|报道)(?:并)?不实/;
const DIRECT_COMPLETION = /^(?:今年以来\s*)?(?<subject>.*?)(?:\s|已|又|也|宣布|正式|刚刚|成功)*(?:完成|获得?|拿下)\s*(?:(?<measure>(?:融资)?(?:总额|总金额|总规模|规模|金额))\s*为?\s*)?$/;
const COMPANY_NAME_KIND = "(?:公司|集团|科技|股份|资本|银行|企业)";
const COMPANY_NAME_END = new RegExp(`${COMPANY_NAME_KIND}$`);
const SAME_CLAUSE_TIME = new RegExp(String.raw`^(?:|(?:已?于|在)?(?:${CURRENT_FINANCING_ADVERB}|\d{4}年(?:\d{1,2}月(?:\d{1,2}[日号])?)?|\d{1,2}月\d{1,2}[日号]))$`);
const FINANCING_OWNER = new RegExp(`^(.*?${COMPANY_NAME_KIND})(?:的|本轮|本次|此次)?\\s*(?:融资|募资|增资)`);
const DATED_OWNER = new RegExp(String.raw`^(.*?${COMPANY_NAME_KIND})\s*(?=(?:19|20)\d{2}\s*年|去年)`);
const RELATED_SUBJECT = /旗下|子公司|母公司|关联公司|(?:其他|另一家)公司/;
const LONGER_AMOUNT_PERIOD = /历年|早期融资/;
const YEARLY_TOTAL_PERIOD = /年内|年初以来|本年度/;
const RANGE_LINK = "(?:至|到|[-–—−~、]|或者?)";
const RANGE_LEFT = new RegExp(String.raw`[${NUMERAL}]\s*(?:(?:${CURRENCY})\s*)?(?:人民币\s*)?[,]?\s*${RANGE_LINK}\s*$`);
const RANGE_RIGHT = new RegExp(String.raw`^\s*[,]?\s*${RANGE_LINK}\s*(?:(?:${CURRENCY})\s*)?(?:(?:${QUALIFIER})\s*)?[\d零〇${DIGITS}十百千万亿数几半]`);
const BOUND_LEFT = /(?:不少于|不高于|不低于|不超过|不超|至多|至少|高于|低于|少于|最多|最少|不足|大于|小于|下限|上限)\s*$/;
const CURRENCY_BEFORE = new RegExp(`(?:${CURRENCY})$`);
const MONEY_PREFIX = /(?:[不未<>=≤≥≲≳≈±+−~$¥€£-]|\b(?:USD|CNY|RMB|EUR|GBP|JPY|HKD|SGD))$/i;
const BOUND_RIGHT = /^(?:\s*)(?:(?:及)?(?:以上|以下)|左右|上下|以内|以外|起步|起|不等|之间|[+多几余])/;
const AMOUNT_TAIL = /^(?:$|及等值|[,;:。!?|()（）[\]“”"、]|[-—–]\s|(?:pre-?\s*)?[A-H](?:\d+|\+{1,4})?\s*(?:轮|系列|融资)|(?:Pre-?IPO|天使|种子)(?:\+{1,2})?\s*(?:轮|系列|融资|投资)|(?:首轮|新一?轮|股权|战略|融资|募资|增资|用于|资金|到账|到位|的融资|将用于))/i;
const CONVERSION_PREFIX = /(?:约合|折合|等值)(?:为)?\s*$/;
const TRANCHE_BEFORE = /(?:首期|一期|分期)(?:的)?(?:投资款|到账资金|到位资金|金额|款项|资金|(?:已)?到账)(?:为|达|约|超|[:：])?\s*$/;
const TRANCHE_AFTER = /^(?:为|系|是|属(?:于)?|作为)(?:已披露的)?(?:首期|一期|分期)/;
const TIER: Record<Tier, number> = { fuzzy: 0, approximate: 1, exact: 2 };
const normalized = (s: string) => s.normalize("NFKC").replace(/\s+/g, "");
const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function decimalAtScale(decimal: string, scale: bigint): bigint | null {
  const [integer, fraction = ""] = decimal.split(".");
  const denominator = 10n ** BigInt(fraction.length);
  const numerator = BigInt(integer! + fraction) * scale;
  return numerator % denominator === 0n ? numerator / denominator : null;
}

function readQuantity(raw: string, scale: bigint): bigint | null {
  const text = raw.replace(/[壹贰叁肆伍陆柒捌玖拾佰仟]/g, (digit) => FORMAL_DIGIT[digit]!);
  const arabic = /^(\d{1,16}(?:\.\d{1,8})?)([十百千]?)$/.exec(text);
  if (arabic) return decimalAtScale(arabic[1]!, scale * MULTIPLIER[arabic[2]!]!);

  const [integer, fraction, extra] = text.split("点");
  if (!integer || extra !== undefined) return null;
  const chinese = CHINESE_INTEGER.exec(integer);
  if (!chinese) return null;
  const [, thousands, hundreds, tens, ones] = chinese;
  const digit = (s?: string) => s ? HAN_DIGIT[s]! : 0;
  const value = digit(thousands) * 1000 + digit(hundreds) * 100 + (tens ? (digit(tens.slice(0, -1)) || 1) * 10 : 0) + digit(ones);
  if (!value) return null;
  if (fraction === undefined) return BigInt(value) * scale;
  if (!/^[零〇一二三四五六七八九]{1,8}$/.test(fraction)) return null;
  return decimalAtScale(`${value}.${[...fraction].map(digit).join("")}`, scale);
}

function readValue(number: string, currencyWritten: boolean): string | null {
  const scaled = /^(?:([^亿万个]+)个?亿(?:([^亿万个]+)万)?|([^亿万个]+)万)$/.exec(number);
  if (scaled) {
    const [, high, remainder, low] = scaled;
    if (!high) return readQuantity(low!, 10_000n)?.toString() ?? null;
    const main = readQuantity(high, 100_000_000n);
    const rest = remainder ? readQuantity(remainder, 10_000n) : 0n;
    if (main === null || rest === null || rest >= 100_000_000n || (remainder && /[.点]/.test(high))) return null;
    return (main + rest).toString();
  }
  return currencyWritten ? readQuantity(number, 1n)?.toString() ?? null : null;
}

function parseMoney(text: string): Omit<Amount, "text"> | null {
  // Spaces between digits do not turn two separate numbers into one.
  if (/[\d零〇一二两三四五六七八九]\s+[\d零〇一二两三四五六七八九]/.test(text)) return null;
  const match = MONEY_PHRASE.exec(normalized(text));
  if (!match?.groups) return null;
  const { qualifier, margin, number = "", currency, rmb, prelevel, level } = match.groups;
  if (prelevel && level) return null;
  if (rmb && currency && currency !== "元") return null;
  const value = readValue(number, !!(currency || rmb));
  const fuzzy = /^数[十百千]?[万亿]$/.test(number);
  const bareUnit = /^(?:亿|[十百千]?万)$/.test(number);
  if (value === null && !fuzzy && !(bareUnit && (qualifier || prelevel || level || currency || rmb))) return null;
  const tier = fuzzy || prelevel || level ? "fuzzy" : qualifier || margin ? "approximate" : value === null ? "fuzzy" : "exact";
  const money = currency ? (CURRENCY_ALIAS[currency] ?? currency) : "人民币";
  return { tier, currency: money, value };
}

/** An amount as written (2亿元, 超亿元, 数千万美元) read the way the rules read it: currency, tier and value. */
export function parseFundingAmount(text: string): Omit<Amount, "text"> | null {
  return parseMoney(text);
}

type LocatedAmount = Amount & { index: number; end: number };

/** Every amount a text writes, whole (超10亿元, 10亿元人民币), at offsets of its NFKC form. */
export function fundingAmountSpans(text: string): Array<{ index: number; end: number }> {
  return amountsIn(text).amounts.map(({ index, end }) => ({ index, end }));
}

/** Match on NFKC text, keeping an original slice for display even when an unrelated character expands. */
function amountsIn(raw: string): { text: string; amounts: LocatedAmount[] } {
  const text = raw.normalize("NFKC");
  let offsets: number[] | undefined;
  if (text.length !== raw.length) {
    offsets = [];
    let offset = 0;
    for (const char of raw) {
      for (let i = 0; i < char.normalize("NFKC").length; i++) offsets.push(offset);
      offset += char.length;
    }
    offsets.push(raw.length);
  }
  const amounts: LocatedAmount[] = [];
  for (const match of text.matchAll(CANDIDATE)) {
    const whole = match[0].trim();
    const index = match.index + match[0].length - match[0].trimStart().length;
    const end = index + whole.length;
    const amount = parseMoney(whole);
    if (!amount) continue;
    const original = raw.slice(offsets?.[index] ?? index, offsets?.[end] ?? end);
    if (original.normalize("NFKC") === whole) amounts.push({ ...amount, text: original, index, end });
  }
  return { text, amounts };
}

function hasAmountBoundary(text: string, { index, end }: LocatedAmount): boolean {
  const left = text.slice(0, index).trimEnd();
  const right = text.slice(end).trimStart();
  if (CONVERSION_PREFIX.test(left) || /^约合/.test(text.slice(index, end))) return false;
  if (RANGE_LEFT.test(left) || RANGE_RIGHT.test(right) || BOUND_LEFT.test(left) || BOUND_RIGHT.test(right)) return false;
  // A second currency-marked component makes the expression ambiguous.
  if (CURRENCY_BEFORE.test(left) || /^[\d零〇一二两三四五六七八九]/.test(right)) return false;
  return !MONEY_PREFIX.test(left) && AMOUNT_TAIL.test(right);
}

const CLAUSE = /[,;。!|]|\s[-—–]\s/g;
const AMOUNT_CONTEXT = /融资|募资|增资|募集资金|^(?:其中)?(?:金额|本轮金额)/;
const CURRENT_DISCLOSURE = /^(?:本轮|本次|此次)\s*(?:(?:融资|募资|增资)(?:金额|额|规模)?|金额|规模)/;
const UNDISCLOSED_AMOUNT = /^(?:本轮|本次|此次)\s*(?:(?:融资|募资|增资)\s*)?(?:金额|额|规模)\s*(?:尚|暂)?未(?:予)?披露(?:$|[。;])/;
const HISTORICAL_AMOUNT_NOTE = /^(?:历史(?:融资)?(?:数据|披露)?|(?:上一次|此前)交割)$/;
const REFERENCE_TO_PRIOR_AMOUNT = /^(?:以上|上述|前述)(?:为|属于)\s*/;
const HISTORY_FRAME = /^(?:此前|之前|以前|上一轮|上轮|前一轮)/;
const FINANCING_MONTH = String.raw`(?:0?[1-9]|1[0-2])\s*月(?:\s*(?:0?[1-9]|[12]\d|3[01])\s*日)?`;
const FINANCING_DATE = String.raw`(?<!\d)((?:19|20)\d{2})\s*年(?:\s*(?:底|${FINANCING_MONTH}))?(?!\s*(?:底|\d+\s*[月日]))`;
const RELATIVE_FINANCING_TIME = /^(同年|当年|次年|当时)(?:\s*\d{1,2}\s*月)?\s*/;
const INDEPENDENT_FUNDING_ACTION = /宣布|又|(?:确认|披露)$/;
const FUNDING_TOPIC = new RegExp(String.raw`^(?:(?<action>(?:已|又|也|宣布|正式|刚刚|成功)*(?:完成|获(?:得)?|拿下|确认|披露))\s*(?:本轮\s*)?(?:${CANDIDATE.source}\s*)?)?(?<stage>${NAMED_STAGE.source}|新一轮)?\s*(?:融资|投资|募资|增资)`, "i");
const FUNDING_TOPIC_SUBJECT = new RegExp(String.raw`^(?!\d)[^,。;]{0,32}?${COMPANY_NAME_KIND}\s*(?=${FUNDING_TOPIC.source.slice(1)}|${CURRENT_DISCLOSURE.source.slice(1)}|${HISTORY_FRAME.source.slice(1)}|${RELATIVE_FINANCING_TIME.source.slice(1)})`, "i");
const FINANCING_EVENTS = new RegExp(FUNDING_TOPIC.source.slice(1), "gi");
// Only a subject can intervene between a fronted date and the financing
// predicate. Coordinated or completed background activity breaks the link.
const BACKGROUND_ACTIVITY = "(?:成立|设立|创立|研发|启动|开展)";
const FINANCING_DATE_SUBJECT = String.raw`(?:其|(?!${BACKGROUND_ACTIVITY})[^\d,。;并且又后于由]{0,32}?${COMPANY_NAME_KIND})`;
const YEAR_BEFORE_FINANCING = new RegExp(String.raw`${FINANCING_DATE}\s*(?:的\s*)?(?:${FINANCING_DATE_SUBJECT}\s*)?$`);
const YEAR_AFTER_FINANCING = new RegExp(String.raw`^\s*(?:(?:发生|完成|交割)\s*于|时间(?:为|是))\s*${FINANCING_DATE}`);
const BACKGROUND_DATE_PREDICATE = new RegExp(String.raw`${BACKGROUND_ACTIVITY}\s*(?:于|在)?\s*$`);

function historicalFinancingYear(text: string): number | null | undefined {
  let year: number | null | undefined;
  for (const event of text.matchAll(FINANCING_EVENTS)) {
    if (!event.groups?.action && !event.groups?.stage) continue;
    const before = text.slice(0, event.index);
    const after = text.slice(event.index + event[0].length);
    let statedYear = after.match(YEAR_AFTER_FINANCING)?.[1];
    if (!statedYear) {
      const frontedDate = before.match(YEAR_BEFORE_FINANCING);
      if (frontedDate && !BACKGROUND_DATE_PREDICATE.test(before.slice(0, frontedDate.index))) {
        statedYear = frontedDate[1];
      }
    }
    // An undated financing supersedes the previous event without supplying a
    // new year. Background milestones do not supply an event or a year.
    year = statedYear ? Number(statedYear) : null;
  }
  return year;
}

function financingTimeReference(text: string, issuerPrefix = text.match(FUNDING_TOPIC_SUBJECT)?.[0] ?? "") {
  const initialTime = text.match(RELATIVE_FINANCING_TIME);
  if (initialTime) return { reference: initialTime[1], text: text.slice(initialTime[0].length) };
  const afterIssuer = text.slice(issuerPrefix.length);
  const relativeTime = afterIssuer.match(RELATIVE_FINANCING_TIME);
  return relativeTime ? { reference: relativeTime[1], text: issuerPrefix + afterIssuer.slice(relativeTime[0].length) }
    : { reference: undefined, text };
}

function fundingTopic(clause: string, company: string) {
  const text = clause.replace(/^(?:今年以来|至此)\s*/, "");
  const subject = text.match(FUNDING_TOPIC_SUBJECT)?.[0].trim() ?? (text.startsWith(company) ? company : undefined);
  const rest = subject ? text.slice(subject.length).trimStart() : text.replace(ISSUER_REFERENCE, "");
  const event = FUNDING_TOPIC.exec(rest)?.groups;
  const namedSubject = subject && subject.match(ISSUER_REFERENCE)?.[0] !== subject ? subject : undefined;
  if (event?.stage || event?.action || (namedSubject && CURRENT_DISCLOSURE.test(rest))) {
    return { subject: namedSubject, stage: event?.stage, action: event?.action };
  }
  const unqualifiedStage = FUNDING_TOPIC.exec(text)?.groups?.stage;
  return unqualifiedStage ? { stage: unqualifiedStage } : undefined;
}

function clauses(text: string, separator: RegExp) {
  const found: { text: string; start: number; end: number }[] = [];
  let start = 0;
  for (const match of text.matchAll(separator)) {
    found.push({ text: text.slice(start, match.index).trim(), start, end: match.index });
    start = match.index + match[0].length;
  }
  found.push({ text: text.slice(start).trim(), start, end: text.length });
  return found;
}

const DISCLOSURE_OPENER = /^(?:其中[：:]?)?\s*/;
const RELATIVE_ROUND_OPENER = /^(?:最新一轮|最后一轮)(?:是|为)?\s*/;
const CURRENT_ROUND_OPENER = /^(?:本轮|本次)\s*/;

function roundDisclosure(clause: string) {
  const text = clause.normalize("NFKC");
  const opening = DISCLOSURE_OPENER.exec(text)![0].length;
  const latest = RELATIVE_ROUND_OPENER.exec(text.slice(opening));
  const scope = latest ?? CURRENT_ROUND_OPENER.exec(text.slice(opening));
  const stageAt = opening + (scope?.[0].length ?? 0);
  const stage = STAGE_AT_START.exec(text.slice(stageAt))?.[0];
  return { text, latest: !!latest, stageAt, stage };
}

function lastRoundPrefix(clause: string, lastRound: string): string | undefined {
  const { text, latest, stageAt, stage: named } = roundDisclosure(clause);
  const stage = lastRound === "战略" ? "战略(?:轮|融资|投资)" : escapeRegex(lastRound).replace(/^Pre-/, "Pre[- ]?") + "\\s*轮";
  const explicit = lastRound !== "未标注" && new RegExp("^" + stage, "i").exec(text.slice(stageAt))?.[0];
  if ((named || !latest) && !explicit) return undefined;
  const prefix = text.slice(0, stageAt + (explicit ? explicit.length : 0));
  const rest = text.slice(prefix.length);
  if (/^[\s:：]*(?:[两二三四五多0-9]轮|合计|共计|总计|累计|共(?!同|享)|拟|计划|预计|将完成|将于|尚未|仍在)/.test(rest)) return undefined;
  return prefix;
}

function sameFundingSubject(subject: string, company: string): boolean {
  const name = normalized(subject);
  const issuer = normalized(company);
  return !name || /^(?:(?:该|这家|本)(?:公司|企业|集团)|公司)$/.test(name) || name === issuer
    || name.replace(/(?:股份有限公司|有限责任公司|有限公司|公司)$/, "") === issuer;
}

function sameNamedRound(expected: string | undefined, found: string | undefined): boolean {
  return !!expected && !!found && normalized(expected).toLowerCase() === normalized(found).toLowerCase();
}

function roundObjectStatus(tail: string, amountRound: string | undefined, company: string): "completed" | "excluded" | "other-round" | "unknown" {
  const rest = tail.replace(ROUND_CLOSURE, "").trimStart();
  let supplement = rest.replace(ROUND_COORDINATION, "");
  if (ROUND_ACTIVITY.test(rest) || ROUND_REPORT_DENIED.test(supplement)) return "excluded";
  // A conjunction delimits the already matched object. The preceding action
  // and stage still have to establish completion.
  let status: "completed" | "other-round" | "unknown" =
    !rest || supplement !== rest || ROUND_ADJUNCT.test(rest) ? "completed" : "unknown";
  const amountStage = amountRound?.match(STAGE_AT_START)?.[0];
  let lastNamedStage = amountStage;
  while (supplement) {
    const predicate = supplement.startsWith(company) ? supplement.slice(company.length).trimStart()
      : supplement.replace(ISSUER_REFERENCE, "");
    const match = FINANCING_DENIALS.map((denial) => denial.exec(predicate)).find(Boolean);
    if (!match) break;
    const object = (match[1] ?? match[2])?.trimStart();
    const namedStage = object?.match(STAGE_AT_START)?.[0];
    // 该轮 refers to the last named round in this chain. 本轮 still
    // refers to the candidate round, as does a denial with no qualifier.
    const deniedStage = namedStage ?? (object?.startsWith("该轮") ? lastNamedStage : amountStage);
    if (!deniedStage || !amountStage || sameNamedRound(amountStage, deniedStage)) return "excluded";
    lastNamedStage = namedStage ?? lastNamedStage;

    // A denial of another round does not settle the status of this round.
    // Continue at the boundary of the matched predicate with the next subject.
    status = "other-round";
    const next = predicate.slice(match[0].length).trimStart();
    const conjunction = ROUND_COORDINATION.exec(next);
    if (!conjunction) break;
    supplement = next.slice(conjunction[0].length);
  }
  return status;
}

/** The text with the company's name in quotes (“百人计划”) emptied, so words of the name are not read as the clause's. */
function withoutQuotedName(text: string, company: string): string {
  return Object.entries(QUOTE_END).reduce((rest, [open, close]) => open ? rest.replaceAll(open + company + close, open + close) : rest, text);
}

function readAmount(title: string, deal: string, summary: string, company: string, lastRound: string | null, headlineAmountClause: string | undefined, investorObject: InvestorObjectEvidence | undefined, reportYear: number, hasStageList: (text: string) => boolean): Amount | null {
  const headline = amountsIn(fundingHeadline(title));
  const body = amountsIn(summary);
  const totals = body.amounts.filter((amount) => CUMULATIVE.test(body.text.slice(0, amount.index)) && hasAmountBoundary(body.text, amount));
  const namedRound = deal.match(NAMED_ROUND_CUE)?.[0];
  const confirmedStage = lastRound === null ? namedRound?.match(STAGE_AT_START)?.[0] : undefined;
  let claimedConfirmedRound = false;
  let sawDatedDisclosure = false;
  let datedFallback: Amount | undefined;
  let amountUndisclosed = false;
  const pick = (source: typeof body, part: { text: string; start: number; end: number }, contrastedRound: boolean, postDeal: boolean, laterClause: boolean, historicalNote: boolean, currentDisclosure: boolean, objectOnly: boolean) => {
    const { start, end } = part;
    const historicalPeriod = HISTORICAL_PERIOD.test(part.text);
    const multipleStages = hasStageList(part.text);
    for (const amount of source.amounts) {
      if (amount.index < start || amount.end > end || !hasAmountBoundary(source.text, amount)) continue;
      const left = source.text.slice(objectOnly ? start : 0, amount.index);
      const amountLead = source.text.slice(start, amount.index);
      const amountTail = source.text.slice(amount.end, end);
      const amountRound = amountTail.match(ROUND_AFTER_AMOUNT)?.[0];
      const roundEnd = amountRound ? amountTail.slice(amountRound.length).trimStart() : "";
      const amountStage = (amountLead.match(NAMED_ROUND_CUE)?.[0] ?? amountRound)?.match(STAGE_AT_START)?.[0];
      const matchesConfirmedStage = sameNamedRound(confirmedStage, amountStage);
      if (confirmedStage && amountStage && !matchesConfirmedStage) continue;
      const issuerLead = amountLead.trimStart();
      // 「计划」「拟」 inside the company's own quoted name belong to the name (docs/funding-rules.md).
      const amountContext = company.includes("拟") && issuerLead.startsWith(company) ? issuerLead.slice(company.length) : withoutQuotedName(left, company);
      if (OTHER_AMOUNT.test(amountContext) || CUMULATIVE.test(left) || HISTORICAL_AMOUNT.test(amountLead)
        || HISTORICAL_FUNDING.test(amountLead) || LONGER_AMOUNT_PERIOD.test(amountLead)) continue;
      const datedOwner = DATED_OWNER.exec(amountLead.trimStart());
      const dateLead = amountLead.trimStart().slice(datedOwner?.[0].length ?? 0);
      const statedYear = DATED_FUNDING.exec(dateLead)?.[1];
      const priorYear = LAST_YEAR_FUNDING.test(amountLead) || (!!statedYear && Number(statedYear) < reportYear);
      const datedCandidate = matchesConfirmedStage && (priorYear || !!statedYear);
      const annotation = datedCandidate ? amountTail.slice(amountRound?.length ?? 0).trimStart().match(/^\(([^()]*)\)/)?.[1] : undefined;
      const explicitlyHistorical = datedCandidate && (historicalNote || HISTORICAL_AMOUNT_NOTE.test(annotation?.trim() ?? ""));
      // A year boundary does not change an explicitly named round. An older
      // same-label figure cannot replace a preceding claim for the current
      // transaction that failed the completion checks below.
      if (priorYear && (!matchesConfirmedStage || claimedConfirmedRound)) continue;
      if (datedCandidate && datedOwner && !sameFundingSubject(datedOwner[1]!, company)) continue;
      if (matchesConfirmedStage && !explicitlyHistorical) claimedConfirmedRound = true;
      const objectStatus = roundObjectStatus(roundEnd, amountRound, company);
      if (DENIED_AMOUNT_LEAD.test(amountLead) || objectStatus === "excluded") continue;
      // A separately negated later round does not turn the completed round
      // into multi-round funding. Keep the existing guard on the main clause.
      if (multipleStages && (objectStatus !== "other-round" || hasStageList(amountLead + (amountRound ?? "")))) continue;
      const aggregate = AGGREGATE_AMOUNT.test(amountLead);
      if (aggregate && (POST_DEAL_CONTEXT.test(amountLead) || YEARLY_TOTAL_PERIOD.test(amountLead))) continue;
      const relatedSubject = RELATED_SUBJECT.exec(amountLead);
      if (relatedSubject && !normalized(amountLead.slice(relatedSubject.index + relatedSubject[0].length)).includes(normalized(company))) continue;
      const transactionLead = financingTimeReference(amountLead.trimStart()).text;
      const completion = DIRECT_COMPLETION.exec(transactionLead)?.groups;
      const completionSubject = completion?.subject;
      const referenceLead = completionSubject?.replace(COMPLETED_ACTION_TAIL, "");
      const dateAfterIssuer = referenceLead?.startsWith(company) ? referenceLead.slice(company.length).trim() : undefined;
      const sameClauseReference = source === headline && part.text === deal
        && referenceLead !== completionSubject && dateAfterIssuer !== undefined
        && (SAME_CLAUSE_TIME.test(dateAfterIssuer)
          || SAME_CLAUSE_TIME.test(dateAfterIssuer.replace(TRAILING_SAME_DATE_ADVERB, "").trimEnd()));
      const owner = sameClauseReference ? company : completionSubject ?? FINANCING_OWNER.exec(transactionLead)?.[1];
      const sameSubject = completion && !!owner && sameFundingSubject(owner, company);
      if (laterClause && owner && COMPANY_NAME_END.test(owner.trim()) && !sameFundingSubject(owner, company)) continue;
      const completedObject = objectStatus === "completed" || objectStatus === "other-round";
      const directRound = sameSubject && sameNamedRound(namedRound, amountRound) && completedObject;
      if (postDeal && !directRound) continue;
      if (historicalPeriod) {
        const currentAmount = (directRound && !!completion?.measure)
          || (contrastedRound && COMPLETED_FINANCING.test(amountLead) && !aggregate && completedObject);
        if (!part.text.startsWith("今年以来") || part.text.includes("至此") || !currentAmount) continue;
      }
      if (TRANCHE_BEFORE.test(left) || TRANCHE_AFTER.test(amountTail.trimStart())) continue;
      const matchesTotal = totals.some((total) => total.currency === amount.currency && (amount.value === null
        ? normalized(total.text) === normalized(amount.text) : total.value === amount.value));
      const statedForRound = objectOnly || source === body && (currentDisclosure || directRound
        || (lastRound !== null && lastRoundPrefix(part.text, lastRound)));
      if (matchesTotal && !statedForRound) continue;
      if (datedCandidate) {
        sawDatedDisclosure = true;
        if (!explicitlyHistorical) datedFallback ??= amount;
        continue;
      }
      if (datedFallback && !currentDisclosure && !matchesConfirmedStage) continue;
      return amount;
    }
    return undefined;
  };

  const titleClauses = clauses(headline.text, CLAUSE);
  const summaryStops = [...body.text.matchAll(/[。;]/g)];
  const summaryEnd = summaryStops[lastRound === null ? 0 : 1]?.index ?? body.text.length;
  const summaryContextEnd = summaryStops[1]?.index ?? body.text.length;
  const summaryClauses = clauses(body.text.slice(0, summaryContextEnd), /[,。;]/g);
  for (const [source, parts] of [[headline, titleClauses], [body, summaryClauses]] as const) {
    claimedConfirmedRound = false;
    let lookBack: "history" | "year-to-date" | "post-deal" | null = null;
    let historicalYear: number | undefined;
    let sameIssuer = true;
    let activeStage = confirmedStage;
    for (const [index, originalPart] of parts.entries()) {
      const selectedObject = originalPart.text === investorObject?.clause
        && source === (investorObject.source === "title" ? headline : body) ? investorObject : undefined;
      const part = selectedObject ? {
        ...originalPart,
        text: originalPart.text.slice(selectedObject.objectStart),
        start: source.text.indexOf(originalPart.text, originalPart.start) + selectedObject.objectStart,
      } : originalPart;
      const disclosure = part.text.startsWith(company) ? part.text.slice(company.length).trimStart()
        : part.text.replace(ISSUER_REFERENCE, "");
      const issuerPrefix = part.text.match(FUNDING_TOPIC_SUBJECT)?.[0] ?? "";
      const afterIssuer = part.text.slice(issuerPrefix.length);
      const timing = financingTimeReference(part.text, issuerPrefix);
      const referencedYear: number | undefined = timing.reference && historicalYear !== undefined
        ? historicalYear + Number(timing.reference === "次年") : undefined;
      const earlierReference = referencedYear !== undefined && referencedYear < reportYear;
      const previous = parts[index - 1];
      const startsSentence = previous && /[。;]/.test(source.text.slice(previous.end, part.start));
      const followsHistoryIntro = previous && previous.text.match(HISTORY_FRAME)?.[0] === previous.text;
      if ((lookBack === "history" || lookBack === "year-to-date") && startsSentence
        && !followsHistoryIntro && previous.text !== "今年以来") lookBack = null;
      // Resolve time before the completion verb can establish a new topic,
      // including a relative reference at the start of the next sentence.
      if (earlierReference || HISTORY_FRAME.test(disclosure) || HISTORY_FRAME.test(afterIssuer)) {
        const statedYear = historicalFinancingYear(part.text);
        historicalYear = statedYear === undefined ? referencedYear ?? historicalYear : statedYear ?? referencedYear;
        lookBack = "history";
        continue;
      } else if (part.text === "今年以来") {
        historicalYear = undefined;
        lookBack = "year-to-date";
        continue;
      } else if (POST_DEAL_FRAME.test(part.text)) {
        if (!lookBack || lookBack === "post-deal" || previous?.text === "今年以来") lookBack = "post-deal";
      } else if (/^(?:本轮|本次|此次)/.test(disclosure)
        || (previous?.text === "今年以来" && part.text.startsWith("首笔"))) lookBack = null;
      if (lookBack === "year-to-date") continue;

      // A topic can set the referent of 本轮 without disclosing an amount.
      // Observe it before filtering the supplemental sentence or candidates.
      const topic = source === body && confirmedStage ? fundingTopic(timing.text, company) : undefined;
      if (lookBack === "history") {
        // The clause governed by a standalone look-back remains historical.
        // A later independent announcement can start a new topic mid-sentence.
        if (followsHistoryIntro || !topic?.stage || !INDEPENDENT_FUNDING_ACTION.test(topic.action ?? "")) {
          const statedYear = historicalFinancingYear(part.text);
          if (statedYear !== undefined) historicalYear = statedYear ?? referencedYear;
          continue;
        }
        lookBack = null;
      }
      historicalYear = undefined;
      if (source === body && confirmedStage) {
        if (topic) {
          const nextIssuerMatches: boolean = topic.subject ? sameFundingSubject(topic.subject, company) : sameIssuer;
          activeStage = topic.stage ?? (nextIssuerMatches === sameIssuer ? activeStage : undefined);
          sameIssuer = nextIssuerMatches;
        }
        // In a later clause a stage label alone cannot restore the issuer.
        if (!sameIssuer && index > 0) continue;
        // The initial named-stage disclosure still goes through pick's
        // existing checks when the summary spells out a short title name.
        if (!topic?.stage && (!sameIssuer || !sameNamedRound(confirmedStage, activeStage))) continue;
      }
      const currentDisclosure = CURRENT_DISCLOSURE.test(disclosure);
      // The next sentence can clarify a dated amount. Keep ordinary
      // candidate extraction inside its original summary window.
      if (source === body && part.start > summaryEnd && !(sawDatedDisclosure && currentDisclosure)) continue;
      if (UNDISCLOSED_AMOUNT.test(disclosure)) {
        amountUndisclosed = true;
        continue;
      }
      const relevant = selectedObject || (lastRound !== null
        ? !!lastRoundPrefix(part.text, lastRound) || (source === headline && part.text === headlineAmountClause)
        : source === headline ? part.text === deal || /^(?:本轮)?金额/.test(part.text)
        : AMOUNT_CONTEXT.test(part.text));
      if (!relevant) continue;
      const next = parts[index + 1];
      const mentionedRound = next && source.text.slice(part.end, next.start) === "," && HISTORICAL_FUNDING.test(next.text)
        ? part.text.match(NAMED_ROUND_CUE)?.[0] : undefined;
      const historicalNote = !!next && HISTORICAL_AMOUNT_NOTE.test(next.text.replace(REFERENCE_TO_PRIOR_AMOUNT, ""));
      const amount = pick(source, part, sameNamedRound(namedRound, mentionedRound), lookBack === "post-deal", index > 0, historicalNote, currentDisclosure, !!selectedObject);
      if (amount !== undefined) return amount;
    }
  }
  return amountUndisclosed ? null : datedFallback ?? null;
}

function addAmount(fields: FundingFields, articleId: string, amount: Amount | null): boolean {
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

const GENERIC_NAMES = new Set([
  "机构", "投资机构", "投资方", "出资方", "投资人", "投资者", "战略投资人", "产业投资人", "天使投资人",
  "合作伙伴", "参与方", "相关方", "资本", "投资", "资本方", "产业方", "资方", "多方", "个人", "高净值个人",
  "基金", "引导基金", "政府引导基金", "政府投资基金", "政府产业基金", "产业基金", "产业资本",
  "美元基金", "人民币基金", "双币基金", "主权基金", "国资背景基金", "国有产业基金", "社会资本", "国有资本", "国家队",
  "国资", "国企", "国资平台", "国资机构", "国有企业", "券商", "上市公司", "政府",
  "当地国资平台", "市级引导基金", "省级母基金", "行业龙头企业", "核心团队", "其关联方",
  "高管", "团队", "公司", "员工", "境内", "境外",
  "老股东", "原股东", "新股东", "现有股东", "原有股东", "股东", "管理层", "公司管理层", "创始团队", "员工持股平台",
]);
const GENERIC_PREFIX = /^(?:(?:某|多家|数家|一家|几家|若干|多位|几位|其他|部分|一线|知名|头部|国际|境内|境外|国内|海外|地方|市属|区属|省属|中东)\s*)+/;
const ROLE_DESCRIPTION = /(?:机构|投资方|投资人|投资者|股东|相关方|持股平台|项目(?:直接)?股权投资)$/;
const UNSPECIFIED_PARTY = /^(?:以及|及)?(?:[一多数几][家名位]|若干|(?:逾|约|超)?\d+[家名位]|头部|知名|顶级|全球顶级)/;
const ATTRIBUTED_ROLE = /(?:作为|担任)(?:(?:老|新|现有|既有|原有)?股东|(?:产业|战略){0,2}(?:投资人|投资者|投资方|出资方))/;
const REGIONAL_SUFFIX = /(?:[两二三四五多]地|等地|市属|区属|省属)$/;
const FULL_FUND_NAME = /(?:市政府引导基金|市产业投资引导基金|省政府投资基金)$/;
const UNKNOWN_INVESTOR = /某|未(?:披露|透露|公开)|暂不|尚待|有待确认|未具名|候选|意向/;
const INVESTOR_CONTEXT = /^(?:其中[:：]?\s*)?(?:(?:本轮|此轮|该轮|本次|此次|最后一轮|最新一轮)(?:融资)?\s*)?/;
const INVESTOR_ROLE = "(?:产业|战略)?(?:投资方|投资人|投资者|投资机构|出资方)";
const LIST_OPEN = new RegExp(`^(?:(?:新增|引入)?${INVESTOR_ROLE}|(?:新增|新|现有|老)股东)(?:包括|为|含|有(?!待)|涵盖|系|[:：])`);
const ADDED_INVESTORS = new RegExp(`^(?:新增|引入)(.+?)(?:作为|担任)${INVESTOR_ROLE}$`);
const INTRODUCED_ROLE = new RegExp(String.raw`^引入(?:(?:产业|战略)(?:投资者|投资人|投资方)\s*|([^\s,、]*?)投资机构\s+(?=[A-Za-z]))`);
const ROLE_MODIFIERS = "独家|战略|联合|共同|完成|领衔|联手|持续|继续|超额|再度|再次|连续|同步|积极|均有|全额";
const ROLE_VERBS = "参与(?:联合|共同)?(?:领投|跟投|投资|出资)|参与认购|领投|跟投|参投|追投|继投|入股|注资|认购|出资|参与|追加投资|继续追加|加注|牵头(?:投资)?|跟进|加码|入局|加持|投资";
const ROLE_END = new RegExp(`(?:(?:${ROLE_MODIFIERS}))?(?:${ROLE_VERBS})$`);
const NONAFFIRMATIVE_ROLE_WORD = "(?:(?:并|尚|暂)?未(?:能|曾|再)?|没有|不(?:再|曾)?|并不|拟|计划|预计|考虑|有望|将(?:于[^，,。；;]*|继续)?)";
const NONAFFIRMATIVE_ROLE = new RegExp(NONAFFIRMATIVE_ROLE_WORD + "\\s*$");
const NONAFFIRMATIVE_INVESTMENT = new RegExp(NONAFFIRMATIVE_ROLE_WORD + `\\s*(?:(?:${ROLE_MODIFIERS})\\s*)?(?:${ROLE_VERBS})`);
// A comma continuation can extend names, not introduce a proposed/denied
// participation or switch the transaction being described.
const CONTINUATION_CONTEXT = /(?:上|下|前|后|另)(?:一)?轮|第[一二三四五六七八九十0-9]+轮|投资方|投资人|投资者/;
const ORGANIZATION_KIND = "资本|基金|国投|产投|创投|投资|集团|股份|公司|中心|研究院|实验室|机器人|证券|银行|金融|金控|合伙|控股|产权交易所";
const BARE_ORGANIZATION_KIND = new RegExp(`^(?:${ORGANIZATION_KIND})$`);
const SHORT_ORGANIZATIONS = new Set<string>(ENTITY_TAGS);
const JOINT_INVESTOR_ALIASES = new Set(["北京联想之星", "联想之星", "华泰紫金", "国投创合"]);
const investorKey = (name: string) => normalized(name).toLowerCase().replace(/^["'“”‘’「」『』《》]+|["'“”‘’「」『』《》]+$/g, "");

function genericInvestor(name: string): boolean {
  const bare = name.replace(GENERIC_PREFIX, "");
  if (GENERIC_NAMES.has(name) || GENERIC_NAMES.has(bare) || ROLE_DESCRIPTION.test(name.replace(/(?:也|均|亦)$/, ""))
    || /^(?:[一二两三四五六七八九十百千数多几]+|\d+)\s*[家名位]/.test(bare)
    || /^(?:风险(?:投资)?|人民币|美元|政府资金)$/.test(bare)
    || UNSPECIFIED_PARTY.test(name) || /^省市区(?:[一二三四五六七八九0-9]级)?基金$/.test(bare)) return true;
  const regionalGroup = /^(.+?)等(?:地|地方)?国(?:资|企)(?:平台|基金)?$/.exec(name);
  if (regionalGroup && REGION_NOTE.test(regionalGroup[1]!)) return true;
  if (REGION_NOTE.test(name) || REGION_NOTE.test(name.replace(REGIONAL_SUFFIX, ""))) return true;
  if (FULL_FUND_NAME.test(name)) return false;
  for (const role of GENERIC_NAMES) {
    if (name.endsWith(role) && REGION_NOTE.test(name.slice(0, -role.length).replace(REGIONAL_SUFFIX, ""))) return true;
  }
  return false;
}

const DESCRIPTORS = [
  "光伏产业投资方", "生命科学领域美元基金", "国家级基金", "产业方", "上市公司",
  "老股东", "新股东", "现有股东", "既有股东", "原股东",
];
const FOUNDER_PERSON = /^创始人\s*(\p{Script=Han}{2,4}(?:·\p{Script=Han}{1,8})?)$/u;
const ORGANIZATION_END = new RegExp(`(?:${ORGANIZATION_KIND})$`);
const NAME_CHAR = String.raw`[\p{L}\p{N} .·&'-]`;
const NAME_NOTE = String.raw`(?:（${NAME_CHAR}{1,32}）|\(${NAME_CHAR}{1,32}\))`;
const NAME_TOKEN = String.raw`[\p{L}\p{N}](?:${NAME_CHAR}|${NAME_NOTE})*?`;
// An enumerator is consumed only when its whole grammatical ending is known.
const LIST_QUALIFIER = "(?:(?:国内|中国|境内|境外|海外|国际|全球|多地|知名|著名|一线)\\s*)";
const LIST_COUNT = "(?:多|数|几|[0-9]{1,3}|[一二两三四五六七八九十百]{1,4})(?:余|多)?";
const LIST_TAIL = String.raw`等(?:(?:${LIST_COUNT}家)?(?:${LIST_QUALIFIER}{0,3}(?:机构|投资机构|投资人|投资者)|${LIST_QUALIFIER}{1,3}基金|投资方|现有方|战略方|战略资本|产投方|产业方|产业资本|国资|多方|(?:新老|既有|现有|老|新|原)?股东))?`;
const INVESTOR_NAME = new RegExp(String.raw`^(?:(?:${DESCRIPTORS.join("|")})\s*)?(?<quote>["“「]?)(?<name>${NAME_TOKEN})(?<close>["”」]?)\s*(?:${LIST_TAIL})?(?:${ATTRIBUTED_ROLE.source})?$`, "u");
const QUOTE_END: Readonly<Record<string, string>> = { "": "", '"': '"', "“": "”", "「": "」" };
const NARRATION = /融资|[ABCD]轮|\d+(?:万|亿)|估值|资金|用于|领投|跟投|参投|加注|出资|入股|注资|表示|称其|创办|成立|孵化|发起|完成|官宣|宣布|对外|专精特新|作为|担任|财务顾问|等(?:[0-9]+|[多几数一二两三四五六七八九十])家|管理[）)]|旗下|管理的|子公司|孙公司|将继续|拟|计划|有望|考虑|准备|预计|正在|将要|携手|牵头|未披露/;
const INVALID_NAME_START = /^(?:得|获|将|完成|对|引入|来自|宣布|官宣|(?:战略|产业|天使|个人)投资人)/;
const INVALID_NAME_END = /(?:获|获批|独家|战略|领衔|共同|携手|将|继续)$/;
const JOINT_NAMES = /以及|携手|联合|和|及|与/g;
const NAME_INTERNAL_JOINS = new Set(["和谐", "和而", "和达", "和玉", "和利", "和君", "和睦", "和信", "和合"]);
const ORGANIZATION_SUFFIXES = new RegExp(`(?:(?:有限责任|有限)公司|建投|高投|${ORGANIZATION_KIND})+$`);
const TRAILING_NAME_NOTE = new RegExp(`\\s*${NAME_NOTE}$`, "u");
const REGIONAL_VENTURE_SHORT_NAME = /^[京津沪渝冀豫云辽黑湘皖鲁新苏浙赣鄂桂甘晋蒙陕闽贵粤青藏川宁琼]创投$/;

const NOTE_MARKS: Readonly<Record<string, string>> = { "(": ")", "（": "）", '"': '"', "“": "”", "「": "」" };
const NOTE_ENDS = new Set(Object.values(NOTE_MARKS));

function outsideNameNotes(text: string, separator: RegExp) {
  const matches = [];
  const close: string[] = [];
  for (const match of text.matchAll(new RegExp(String.raw`[()（）"“”「」]|(?:${separator.source})`, "g"))) {
    const word = match[0];
    if (word === close.at(-1)) close.pop();
    else if (NOTE_MARKS[word]) close.push(NOTE_MARKS[word]!);
    else if (NOTE_ENDS.has(word)) return null;
    else if (!close.length) matches.push(match);
  }
  return close.length ? null : matches;
}

function investorChunks(text: string, separator: RegExp) {
  const matches = outsideNameNotes(text, separator);
  if (!matches) return [];
  let start = 0;
  const chunks = [];
  for (const match of matches) {
    chunks.push(text.slice(start, match.index));
    start = match.index + match[0].length;
  }
  chunks.push(text.slice(start));
  return chunks;
}

function investorName(raw: string, grammar = INVESTOR_NAME): string | null {
  if (raw.length > 96 || UNKNOWN_INVESTOR.test(raw)) return null;
  // A disclosed execution vehicle is not part of the investor's name. Pending
  // notes stay intact so their tentative action cannot become an affirmation.
  const vehicle = new RegExp(`[（(]通过(?:其)?母公司[^()（）]{1,40}(?:${ROLE_VERBS})[）)]$`).exec(raw);
  if (vehicle && NONAFFIRMATIVE_INVESTMENT.test(vehicle[0])) return null;
  raw = (vehicle ? raw.slice(0, vehicle.index) : raw)
    .replace(/^(?:深耕|专注|聚焦)(?:于)?[^，,。；;]{2,24}的\s*/, "");
  // A role before a name is outside that name. Quoted spellings and complete
  // legal identities do not lose the same words when they are part of it.
  if (!/^["“「]/.test(raw) && !/(?:股份有限公司|有限责任公司|有限公司)$/.test(raw)) {
    raw = raw.replace(/^(?:战略|产业|财务)(?:投资方|投资者|投资机构)\s*/, "");
  }
  for (const amount of raw.matchAll(CANDIDATE)) {
    if (amount.index + amount[0].length === raw.length && parseMoney(amount[0])
      && ORGANIZATION_END.test(raw.slice(0, amount.index).trimEnd())) raw = raw.slice(0, amount.index).trimEnd();
  }
  const parts = grammar.exec(raw.trim())?.groups;
  if (!parts || QUOTE_END[parts.quote!] !== parts.close) return null;
  const fullName = parts.name!;
  const person = FOUNDER_PERSON.exec(fullName)?.[1];
  const name = person && !ORGANIZATION_END.test(person) && !SHORT_ORGANIZATIONS.has(person) ? person : fullName;
  if (name.length < 2 || name.length > 64 || /\s$/.test(name) || /(?<!\p{L}):|:(?!\p{L})/u.test(name)) return null;
  if (NARRATION.test(name.replace(/资本$/, "")) || INVALID_NAME_START.test(name) || INVALID_NAME_END.test(name) || genericInvestor(name)) return null;
  if (new RegExp(`^(?:${ROLE_VERBS})$`).test(name)) return null;
  return name;
}

function strongName(name: string) {
  return name.length >= 3 || SHORT_ORGANIZATIONS.has(name);
}

function excludedParty(party: string) {
  return UNKNOWN_INVESTOR.test(party) || NARRATION.test(party) || genericInvestor(party.replace(/^旗下/, ""));
}

const GENERIC_CAPITAL_STEM = /^(?:国家|地方|政府|国有|国资|社会|民营|财务|产业)(?:资本|合作|引导|投资)*$/;
const LATIN_ORGANIZATION_SUFFIX = /\s+(?:Capital|Ventures|Partners|Holdings)$/i;
const LATIN_CAPITAL_CLASS = /^(?:venture|private equity|institutional|financial|strategic)$/i;

function explicitlyNamed(name: string, source: string): boolean {
  const core = name.replace(TRAILING_NAME_NOTE, "").trim();
  const stem = core.replace(ORGANIZATION_SUFFIXES, "").replace(LATIN_ORGANIZATION_SUFFIX, "");
  return SHORT_ORGANIZATIONS.has(core) || JOINT_INVESTOR_ALIASES.has(core) || /\p{L}:\p{L}/u.test(core)
    || (stem !== core && stem.length >= 2 && !GENERIC_CAPITAL_STEM.test(stem) && !LATIN_CAPITAL_CLASS.test(stem))
    || Object.entries(QUOTE_END).some(([open, close]) => !!open && source.includes(open + name + close));
}

function internalNameJoin(left: string | null, join: string, right: string, grammar: RegExp): boolean {
  const head = (right.split(/[和及]/, 1)[0] || right).replace(TRAILING_NAME_NOTE, "").trim();
  const stem = head.replace(ORGANIZATION_SUFFIXES, "");
  if (SHORT_ORGANIZATIONS.has(head) || (left && REGIONAL_VENTURE_SHORT_NAME.test(head))) return false;
  // A regional fund can coordinate two policy areas under a single final
  // organization head. A complete institution on the left still starts a list.
  const regional = left && [...left].some((_, index) => REGION_NOTE.test(left.slice(0, index + 1)));
  if (regional && !ORGANIZATION_END.test(left) && /(?:产业|投资|发展)基金$/.test(right)) return true;
  if (stem.length === 1) return true;
  if (!NAME_INTERNAL_JOINS.has(join + right[0])) return false;
  const separateNames = left && !BARE_ORGANIZATION_KIND.test(left) && investorName(head, grammar)
    && (stem !== head || strongName(left));
  return !separateNames;
}

function* organizations(candidate: string, grammar = INVESTOR_NAME): Generator<string> {
  const text = candidate.trim();
  if (text.length > 192) return;
  const joins = outsideNameNotes(text, JOINT_NAMES);
  if (!joins) return;
  for (const join of joins) {
    const left = text.slice(0, join.index).trim();
    const right = text.slice(join.index + join[0].length).trim();
    const weakJoin = join[0] === "和" || join[0] === "及";
    if (!left || !right || (!weakJoin && BARE_ORGANIZATION_KIND.test(right))) continue;
    const first = investorName(left, grammar);
    if ((weakJoin || join[0] === "与") && internalNameJoin(first, join[0], right, grammar)) continue;
    if (!(first ? weakJoin || strongName(first) : excludedParty(left))) continue;
    const rest = [...organizations(right, grammar)];
    if (!(rest.length ? weakJoin || rest.every(strongName) : excludedParty(right))) continue;
    if (join[0] === "联合") {
      if (first && explicitlyNamed(first, left) && excludedParty(right)) {
        yield first;
        return;
      }
      if (!first || !explicitlyNamed(first, left)
        || !rest.length || !rest.every((name) => explicitlyNamed(name, right))) continue;
    }
    if (weakJoin && (!first || !rest.length)) {
      if (first && explicitlyNamed(first, left)) yield first;
      yield* rest.filter((name) => explicitlyNamed(name, right));
      return;
    }
    if (first) yield first;
    yield* rest;
    return;
  }
  // 联合 may be internal to one named organization. Unresolved list joins carry no name.
  if (joins.some((join) => join.index > 0 && /^(?:以及|携手)$/.test(join[0])
    && !BARE_ORGANIZATION_KIND.test(text.slice(join.index + join[0].length).trim()))) return;
  const name = investorName(text, grammar);
  if (name && (!joins.some((join) => join.index > 0 && join[0] === "联合") || explicitlyNamed(name, text))) yield name;
}

function* investorList(list: string, grammar = INVESTOR_NAME) {
  for (const token of investorChunks(list, /、/)) yield* organizations(token, grammar);
}

function withoutListPredicate(list: string) {
  const role = ROLE_END.exec(list);
  if (!role) return list;
  const names = list.slice(0, role.index).trimEnd();
  // 投资 is also an institutional suffix. Only the unambiguous participation
  // predicate can remove that suffix after an explicit name-list opener.
  return !role[0].endsWith("投资") || role[0] === "参与投资"
    ? names : list;
}

function* clauseInvestors(text: string, company: string) {
  const clause = text.slice(INVESTOR_CONTEXT.exec(text)![0].length).trim();
  if (/^(?:拟|计划|预计|考虑|有望|将)/.test(clause)) return;
  const opener = LIST_OPEN.exec(clause);
  if (opener) {
    yield* investorList(withoutListPredicate(clause.slice(opener[0].length)));
    return;
  }
  const added = ADDED_INVESTORS.exec(clause);
  if (added) {
    yield* investorList(added[1]!);
    return;
  }
  const introduced = INTRODUCED_ROLE.exec(clause);
  if (introduced && (!introduced[1] || REGION_NOTE.test(introduced[1]))) {
    yield* investorList(clause.slice(introduced[0].length));
    return;
  }
  const companies = [company, "公司", "该公司"];
  const subject = companies.find((name) => clause.startsWith(name) && /^获(?:得)?/.test(clause.slice(name.length)));
  const body = subject ? clause.slice(subject.length) : clause;
  const intro = /^(?:(?:同时|并且|并)\s*)?(?:已\s*)?(?:由|获得|获)\s*/.exec(body);
  const namesAndRoles = intro ? body.slice(intro[0].length) : body;
  const pending: string[] = [];
  const chunks = investorChunks(namesAndRoles, /、/);
  for (const [index, chunk] of chunks.entries()) {
    const role = ROLE_END.exec(chunk.trimEnd());
    // In a name list, the last item supplies the role; 海汇投资 is a complete name.
    const nameEnding = role && /^(?:联合|战略)?投资$/.test(role[0]) && index < chunks.length - 1;
    if (role && !nameEnding) {
      const subject = chunk.slice(0, role.index);
      pending.push(subject);
      if (!NONAFFIRMATIVE_ROLE.test(subject) && (role[0] !== "投资" || intro)) yield* investorList(pending.join("、"));
      pending.length = 0;
    } else {
      pending.push(chunk);
    }
  }
}

const DATED_ROUND_TOPIC = new RegExp(String.raw`^(?:(?:19|20)\d{2}\s*年\s*)?${FINANCING_MONTH}\s*(${NAMED_STAGE.source})\s*`, "i");

const DATED_FUNDING_AMOUNT = new RegExp("^\\s*(?:" + CANDIDATE.source + ")?\\s*$");

// Require an already-completed marker or a completion verb. 正式 can modify either form.
const DATED_SETTLEMENT = /^(?=已|(?:正式\s*)?完成)(?:已(?:经)?\s*)?(?:正式\s*)?(?:完成\s*)?交割$/;

function datedInvestorRound(clause: string): string | undefined {
  const topic = DATED_ROUND_TOPIC.exec(clause);
  if (!topic) return undefined;
  const predicate = clause.slice(topic[0].length);
  if (DATED_SETTLEMENT.test(predicate)) return topic[1];
  const event = FUNDING_TOPIC.exec(predicate);
  if (event && COMPLETED_FINANCING.test(event.groups?.action ?? "")
    && DATED_FUNDING_AMOUNT.test(predicate.slice(event[0].length))) return topic[1];
  return undefined;
}

function* readInvestors(summary: string, company: string, roundKey: string, multi: boolean) {
  let earlierRound = false;
  for (const sentence of investorChunks(summary, /[。；;]/).slice(0, 2)) {
    let lookingBack = false;
    let continuingList = false;
    for (const raw of investorChunks(sentence, /[，,]/)) {
      const clause = raw.trim();
      if (/^(?:本轮|本次)/.test(clause)) lookingBack = false;
      if (/此前|上一轮|前一轮|曾获|曾参与|之前|上轮|前轮/.test(clause)) lookingBack = true;
      if (lookingBack) { continuingList = false; continue; }
      const continuation = continuingList && /^(?:以及|和|及)\s*/.exec(clause);
      if (continuation) {
        const names = clause.slice(continuation[0].length);
        if (CONTINUATION_CONTEXT.test(names) || NAMED_STAGE.test(names) || NONAFFIRMATIVE_INVESTMENT.test(names)) continuingList = false;
        else yield* investorList(withoutListPredicate(names));
        continue;
      }
      continuingList = false;
      const { stage, latest } = roundDisclosure(clause);
      const namedStage = stage ?? (multi ? datedInvestorRound(clause) ?? fundingTopic(clause, company)?.stage : undefined);
      const prefixForRound = lastRoundPrefix(clause, roundKey);
      if (namedStage && STAGE_AT_START.test(namedStage)) earlierRound = prefixForRound === undefined
        && !sameNamedRound(namedStage, roundKey + "轮");
      else if (latest) earlierRound = false;
      const latestInvestor = !earlierRound
        ? /^(?:其中[：:]?)?最新(?=(?:产业)?投资方(?:为|包括)|由|获|引入)/.exec(clause)?.[0] : undefined;
      const prefix = multi || stage ? latestInvestor ?? prefixForRound : "";
      if (prefix !== undefined) {
        const owned = clause.slice(prefix.length).trim().replace(/^[:：]\s*/, "");
        continuingList = LIST_OPEN.test(owned.slice(INVESTOR_CONTEXT.exec(owned)![0].length));
        yield* clauseInvestors(owned, company);
      }
    }
  }
}

export function fundingSectors(members: readonly { tags: string[] }[], roundTags: readonly string[]): string[] {
  const tags = new Set(members.flatMap((member) => member.tags));
  return TOPIC_TAGS.filter((tag) => tags.has(tag) && !roundTags.includes(tag));
}

// Only a named investor inside a verified financing object can use this punctuation form.
const OBJECT_INVESTOR_NAME = new RegExp(INVESTOR_NAME.source.replaceAll(NAME_CHAR, NAME_CHAR.replace("'-]", "':-]")), "u");

function* objectInvestors(name: string) {
  yield* investorList(name, OBJECT_INVESTOR_NAME);
}

// Corroborating reports can spell the same short Chinese name with a full English alias.
const BILINGUAL_INVESTOR = /^(\p{Script=Han}{2,32})[（(][A-Z][A-Z.'-]*(?: [A-Z][A-Z.'-]*)+[）)]$/u;
/** Resolve an alias only once all of the round's investor spellings are known. */
export function fundingInvestorNames(observed: string[], objectFallbacks: ReadonlySet<string>) {
  if (!objectFallbacks.size) return observed;
  const keys = observed.map(investorKey);
  const fullByBare = new Map<string, string[]>();
  for (const name of observed) {
    const bare = BILINGUAL_INVESTOR.exec(name)?.[1];
    if (!bare) continue;
    const key = investorKey(bare);
    const known = fullByBare.get(key) ?? [];
    known.push(investorKey(name));
    fullByBare.set(key, known);
  }
  const redundant = new Set<string>();
  for (const [bare, fullNames] of fullByBare) {
    if (fullNames.length !== 1 || !keys.includes(bare)) continue;
    const full = fullNames[0]!;
    const bareFallback = objectFallbacks.has(bare);
    const fullFallback = objectFallbacks.has(full);
    if (bareFallback && fullFallback) {
      // Two object-only spellings retain the first observed name as before.
      redundant.add(keys.indexOf(bare) < keys.indexOf(full) ? full : bare);
    } else if (bareFallback) redundant.add(bare);
    else if (fullFallback) redundant.add(full);
  }
  return observed.filter((_, index) => !redundant.has(keys[index]!));
}

export function addFundingFields(
  fields: FundingFields,
  report: { article_id: string; title: string; summary: string | null },
  deal: string, company: string, round: { key: string; multi?: true; headlineAmountClause?: string; investorObject?: InvestorObjectEvidence }, day: string, firstDay: string,
  hasStageList: (text: string) => boolean, objectInvestorFallbacks: Set<string>,
) {
  const summary = report.summary ?? "";
  const amount = readAmount(report.title, deal, summary, company, round.multi ? round.key : null, round.headlineAmountClause, round.investorObject, Number(day.slice(0, 4)), hasStageList);
  const improvedAmount = addAmount(fields, report.article_id, amount);
  const before = fundingInvestorNames(fields.investors, objectInvestorFallbacks).length;
  const stated = [...readInvestors(summary, company, round.key, !!round.multi)];
  const investors = stated.length || !round.investorObject ? stated : objectInvestors(round.investorObject.investor);
  for (const investor of investors) {
    const key = investorKey(investor);
    if (stated.length) objectInvestorFallbacks.delete(key);
    if (fields.investors.some((name) => investorKey(name) === key)) continue;
    if (!stated.length) objectInvestorFallbacks.add(key);
    fields.investors.push(investor);
  }
  if (day > firstDay && (improvedAmount || fundingInvestorNames(fields.investors, objectInvestorFallbacks).length > before)) {
    fields.supplementedOn = day;
  }
}
