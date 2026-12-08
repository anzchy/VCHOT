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

const CURRENCY = "新加坡元|人民币|美元|美金|欧元|港元|港币|英镑|日元|元";
const DIGITS = "一二两三四五六七八九";
const NUMERAL = `0-9.点零〇${DIGITS}十百千万亿数几半壹贰叁肆伍陆柒捌玖拾佰仟个多余`;
const QUALIFIER = "接近|近乎|超过|将近|约为|近|约|超|逾|过|上|达|突破";
const CANDIDATE = new RegExp(String.raw`(?:${QUALIFIER})?\s*[${NUMERAL}]+(?:\s+[\d.点零〇${DIGITS}十百千万亿数几半个多余]+)*\s*(?:级\s*)?(?:(?:${CURRENCY})(?:\s*人民币)?\s*)?级?`, "g");
const MONEY_PHRASE = new RegExp(`^(?<qualifier>${QUALIFIER})?(?<number>[${NUMERAL}]+?)(?<currency>${CURRENCY})?(?<rmb>人民币)?(?<level>级)?$`);
const CHINESE_INTEGER = new RegExp(`^(?!.*[千百][${DIGITS}]$)(?:([${DIGITS}])千)?(?:[零〇]?([${DIGITS}])百)?(?:[零〇]?([${DIGITS}]?十))?(?:[零〇]?([${DIGITS}]))?$`);
const MULTIPLIER: Readonly<Record<string, bigint>> = { "": 1n, 十: 10n, 百: 100n, 千: 1000n };
const HAN_DIGIT: Readonly<Record<string, number>> = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
const FORMAL_DIGIT: Readonly<Record<string, string>> = { 壹: "一", 贰: "二", 叁: "三", 肆: "四", 伍: "五", 陆: "六", 柒: "七", 捌: "八", 玖: "九", 拾: "十", 佰: "百", 仟: "千" };
const CUMULATIVE = /(?:累计|合计|共计|总计|累积)[^,。;]{0,8}$/;
const OTHER_AMOUNT = /(?:估值|营收|收入|销售额|利润|投前|投后|此前|上一轮|前一轮|有望|预计|或超|或达|计划|拟|注册资本|授信)[^,。;]{0,8}$/;
const RANGE_LINK = "(?:至|到|[-–—−~、]|或者?)";
const RANGE_LEFT = new RegExp(String.raw`[${NUMERAL}]\s*(?:(?:${CURRENCY})\s*)?(?:人民币\s*)?[,]?\s*${RANGE_LINK}\s*$`);
const RANGE_RIGHT = new RegExp(String.raw`^\s*[,]?\s*${RANGE_LINK}\s*(?:(?:${QUALIFIER})\s*)?[\d零〇${DIGITS}十百千万亿数几半]`);
const BOUND_LEFT = /(?:不少于|不高于|不低于|不超过|不超|至多|至少|高于|低于|少于|最多|最少|不足|大于|小于|下限|上限)\s*$/;
const BOUND_RIGHT = /^(?:\s*)(?:以上|以下|左右|上下|以内|以外|起步|起|不等|之间|[多几余])/;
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
  const { qualifier, number = "", currency, rmb, level } = match.groups;
  if (rmb && currency && currency !== "元") return null;
  const value = readValue(number, !!(currency || rmb));
  const fuzzy = /^数[十百千]?[万亿]$/.test(number);
  const bareUnit = /^(?:亿|[十百千]?万)$/.test(number);
  if (value === null && !fuzzy && !(bareUnit && (qualifier || level || currency || rmb))) return null;
  const tier = fuzzy || level ? "fuzzy" : qualifier ? "approximate" : value === null ? "fuzzy" : "exact";
  const money = currency === "美金" ? "美元" : currency === "港币" ? "港元" : !currency || currency === "元" ? "人民币" : currency;
  return { tier, currency: money, value };
}

type LocatedAmount = Amount & { index: number; end: number };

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
  const left = text.slice(0, index);
  const right = text.slice(end);
  if (RANGE_LEFT.test(left) || RANGE_RIGHT.test(right) || BOUND_LEFT.test(left) || BOUND_RIGHT.test(right)) return false;
  // A second currency-marked component makes the expression ambiguous.
  if (new RegExp(`(?:${CURRENCY})$`).test(left) || /^[\d零〇一二两三四五六七八九]/.test(right)) return false;
  if (/[不未]$/.test(left)) return false;
  return true;
}

const CLAUSE = /[,;。!|]|\s[-—–]\s/g;
const SUMMARY_CLAUSE = /,/g;
const AMOUNT_CONTEXT = /融资|募资|增资|募集资金|^(?:其中)?(?:金额|本轮金额)/;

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

function lastRoundPrefix(clause: string, lastRound: string): string | undefined {
  const text = clause.normalize("NFKC");
  const stage = lastRound === "战略" ? "战略(?:轮|融资|投资)" : escapeRegex(lastRound).replace(/^Pre-/, "Pre[- ]?") + "\\s*轮";
  const explicit = lastRound === "未标注" ? "" : `|${stage}`;
  const prefix = new RegExp(`^(?:其中[：:]?)?(?:最新一轮|最后一轮|本轮|本次${explicit})`, "i").exec(text)?.[0];
  if (prefix && !/^[\s:：]*(?:[两二三四五多0-9]轮|合计|共计|总计|累计)/.test(text.slice(prefix.length))) return prefix;
  return undefined;
}

function readAmount(title: string, deal: string, summary: string, lastRound: string | null): Amount | null {
  const headline = amountsIn(title);
  const body = amountsIn(summary);
  const totals = body.amounts.filter((amount) => CUMULATIVE.test(body.text.slice(0, amount.index)) && hasAmountBoundary(body.text, amount));
  const pick = (source: typeof body, start: number, end: number) => {
    for (const amount of source.amounts) {
      if (amount.index < start || amount.end > end || !hasAmountBoundary(source.text, amount)) continue;
      const left = source.text.slice(0, amount.index);
      if (OTHER_AMOUNT.test(left) || CUMULATIVE.test(left)) continue;
      if (totals.some((total) => total.currency === amount.currency && (amount.value === null
        ? normalized(total.text) === normalized(amount.text) : total.value === amount.value))) return null;
      return amount;
    }
    return undefined;
  };

  const titleClauses = clauses(headline.text, CLAUSE);
  const summaryEnd = [...body.text.matchAll(/[。;]/g)][lastRound === null ? 0 : 1]?.index ?? body.text.length;
  const summaryClauses = clauses(body.text.slice(0, summaryEnd), lastRound === null ? SUMMARY_CLAUSE : /[,。;]/g);
  for (const [source, parts] of [[headline, titleClauses], [body, summaryClauses]] as const) {
    for (const part of parts) {
      const relevant = lastRound !== null ? !!lastRoundPrefix(part.text, lastRound)
        : source === headline ? part.text === deal || /^(?:本轮)?金额/.test(part.text)
        : AMOUNT_CONTEXT.test(part.text);
      if (!relevant) continue;
      const amount = pick(source, part.start, part.end);
      if (amount !== undefined) return amount;
    }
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
