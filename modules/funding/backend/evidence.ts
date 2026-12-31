// Where each funding field of a report comes from (#71): the report version it was read from, the words that say
// it, and how it was read. A field that cannot be shown stays empty with the reason: the text says it is not
// disclosed (未披露), nothing was read (没读出), readings disagree (冲突) or a reading has no evidence (证据不足).
// The rule readings are the production rules run on one report. A model reading is accepted only through
// `modelEvidence`, which keeps nothing the report's own words do not show. Nothing here calls a model or writes
// to the database; the table does not show evidence yet (that needs the round rebuild, #70).
import { createHash } from "node:crypto";
import { namesOf } from "@aihot/contracts/company-names";
import { beijingDate } from "@aihot/contracts/time";
import { fundingAmountSpans, parseFundingAmount } from "./fields.ts";
import { fundingReportSubject, mergeFundingReports, readLabel, type FundingReport } from "./merge.ts";

export type EvidenceStatus = "read" | "undisclosed" | "unread" | "conflict" | "insufficient";
/** `zh` is the Chinese title and summary the site publishes, `original` the source's own wording. */
export type EvidenceLayer = "zh" | "original";
export type InvestorRole = "lead" | "follow" | "participant" | "unnamed";

export interface ReportText { title: string; summary: string | null }
/** A report with its original-language text where the source was not written in Chinese. */
/** `revision` of the original is its own: the source text can change apart from the published Chinese text. */
export type LayeredReport = FundingReport & { original?: ReportText & { revision?: number } };

/** The report version a reading belongs to: the text hash is of the layer it was read from. */
export interface ReportVersion { articleId: string; revision: number; layer: EvidenceLayer; textHash: string }

export interface AmountValue { text: string; currency: string; tier: string; value: string | null }
/** `text` is the shown label, `raw` the words as the report wrote them (null when a model gave only a label). */
export interface RoundValue { text: string; key: string | null; raw: string | null }
/** `name` is null for investors the report mentions without naming (多家机构跟投). */
export interface InvestorValue { name: string | null; role: InvestorRole }

interface Evidence<F extends string, V> {
  field: F;
  status: EvidenceStatus;
  value: V | null;
  version: ReportVersion;
  method: "rule" | "model";
  /** The words that show the value (or that it is not disclosed), at NFKC offsets of the title or summary. */
  quote: { source: "title" | "summary"; text: string; start: number; end: number } | null;
  reason: string | null;
}
export type FieldEvidence = Evidence<"amount", AmountValue> | Evidence<"round", RoundValue> | Evidence<"investor", InvestorValue>;

export const REASON = {
  undisclosed: "未披露",
  unread: "没读出",
  conflict: "冲突",
  insufficient: "证据不足",
} as const;

const nfkc = (s: string) => s.normalize("NFKC");
const layerText = (report: LayeredReport, layer: EvidenceLayer): ReportText | undefined =>
  layer === "zh" ? report : report.original;

/** The version of a report's text: a reading or a correction made on it holds only for the same hash. */
export function reportTextHash(text: ReportText): string {
  return createHash("sha256").update(`${nfkc(text.title)}\n${nfkc(text.summary ?? "")}`).digest("hex").slice(0, 16);
}

export function reportVersion(report: LayeredReport, layer: EvidenceLayer): ReportVersion | null {
  const text = layerText(report, layer);
  if (!text) return null;
  const revision = layer === "original" ? report.original?.revision ?? report.revision : report.revision;
  return { articleId: report.article_id, revision, layer, textHash: reportTextHash(text) };
}

/** Whether a reading still belongs to the report as it is now; a reading of another version is not used. */
export function isCurrent(evidence: Pick<FieldEvidence, "version">, report: LayeredReport): boolean {
  const now = reportVersion(report, evidence.version.layer);
  return !!now && now.articleId === evidence.version.articleId && now.revision === evidence.version.revision
    && now.textHash === evidence.version.textHash;
}

const CLAUSE_STOP = /[,，。;；!！?？|\n]/;

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The first clause of the title, then of the summary, with `needle` in it, and the words as written there
 * (`match`): a string matches across the spaces a source puts in (B 轮, 2 亿元).
 */
function locate(text: ReportText, needle: string | RegExp | undefined, from: "any" | "summary" = "any") {
  if (!needle) return null;
  const pattern = typeof needle === "string" ? new RegExp([...nfkc(needle).replace(/\s+/g, "")].map(escape).join("\\s*")) : needle;
  for (const source of from === "any" ? ["title", "summary"] as const : ["summary"] as const) {
    const whole = nfkc((source === "title" ? text.title : text.summary) ?? "");
    const found = pattern.exec(whole);
    if (!found) continue;
    let start = found.index, end = found.index + found[0].length;
    while (start > 0 && !CLAUSE_STOP.test(whole[start - 1]!)) start--;
    while (end < whole.length && !CLAUSE_STOP.test(whole[end]!)) end++;
    return { source, text: whole.slice(start, end), start, end, match: found[0] };
  }
  return null;
}
const quoteOf = (found: ReturnType<typeof locate>) => found && { source: found.source, text: found.text, start: found.start, end: found.end };

// Also a list row whose cell after the round says 未披露 (B轮 | 未披露), and labelled fields (金额 未披露).
const UNDISCLOSED = /(?:金额|融资额|数额)\s*(?:暂)?(?:未披露|未透露|未公开|不详|未公布)|未(?:披露|透露|公开|公布)(?:具体)?(?:融资)?(?:金额|数额)|(?:轮|融资|投资)\s*\|\s*未披露|undisclosed (?:amount|sum)|did not disclose (?:the )?(?:amount|size|terms)/i;
const INVESTORS_UNDISCLOSED = /投资方\s*(?:暂)?(?:未披露|未透露|未公开|不详)|未(?:披露|透露|公开)投资方/;
// Investors present without names: kept as such, never turned into a name.
const UNNAMED_INVESTORS = /(?:多家|数家|若干|其他|其它|一批|多位)(?:知名|头部|产业|财务|老股东|新老股东)?(?:机构|投资方|投资机构|股东|基金|资本)?(?:共同)?(?:跟投|参投|参与|投资|加码)|老股东(?:持续|继续)?(?:跟投|加码|超额跟投|参与)/;

/** The role the clause gives an investor named in it. */
export function investorRole(clause: string, name: string): InvestorRole {
  const after = clause.slice(clause.indexOf(name) + name.length);
  const before = clause.slice(0, clause.indexOf(name));
  // The verb that closes a list (红杉中国、高瓴跟投) belongs to every name before it.
  const verb = /^[^,，。;；]*?(联合领投|共同领投|领投|独家投资|跟投|参投|继投|续投|参与|加码)/.exec(after)?.[1];
  if (verb) return /领投|独家/.test(verb) ? "lead" : "follow";
  if (/(?:^|[,，])由$/.test(before) && /^[^,，]*领投/.test(after)) return "lead";
  if (/\bled by\b|\blead investor/i.test(before)) return "lead";
  if (/\bparticipation from\b|\bjoined by\b|\bwith participation\b/i.test(before)) return "follow";
  return "participant";
}

function evidence<F extends FieldEvidence["field"]>(field: F, version: ReportVersion, method: "rule" | "model",
  status: EvidenceStatus, value: Extract<FieldEvidence, { field: F }>["value"], quote: FieldEvidence["quote"], reason?: string) {
  return { field, status, value, version, method, quote, reason: status === "read" ? null : reason ?? REASON[status as keyof typeof REASON] } as Extract<FieldEvidence, { field: F }>;
}

/** Whether a clause says the name in it invests: a lead or follow verb, a list cue before it, or a closing verb. */
function invests(whole: string, clause: { start: number; end: number; text: string }, at: number, end: number, name: string) {
  const sentence = around(whole, at, end, true);
  return investorRole(clause.text, name) !== "participant" || INVESTOR_CUE.test(whole.slice(sentence.start, end))
    || INVESTING_TAIL.test(whole.slice(end, clause.end));
}

/**
 * The clause that names an investor as investing, the summary before the title: a name can first appear as
 * something else (蚂蚁集团旗下OceanBase) and invest later in the text (蚂蚁集团继投). Else its first mention.
 */
function locateInvestor(report: ReportText, name: string) {
  const pattern = new RegExp([...nfkc(name).replace(/\s+/g, "")].map(escape).join("\\s*"), "g");
  let first: ReturnType<typeof locate> = null;
  for (const source of ["summary", "title"] as const) {
    const whole = nfkc((source === "title" ? report.title : report.summary) ?? "");
    for (const found of whole.matchAll(pattern)) {
      const end = found.index + found[0].length;
      const clause = around(whole, found.index, end, false);
      const hit = { source, text: clause.text, start: clause.start, end: clause.end, match: found[0] };
      if (invests(whole, clause, found.index, end, found[0])) return hit;
      first ??= hit;
    }
  }
  return first;
}

/**
 * The production rules' readings of one report, each with its evidence. A report the rules do not build a
 * confirmed round from (a rumour, a roundup, a negative report) has no field readings.
 */
export function ruleEvidence(report: FundingReport): FieldEvidence[] {
  const version = reportVersion(report, "zh")!;
  const [round] = mergeFundingReports([report]).rounds;
  if (!round) return [];
  const out: FieldEvidence[] = [];
  // The display label is normalised (战略投资 shows as 战略融资); the words as written are kept as `raw`.
  const key = round.mergeKey === "未标注" ? null : round.mergeKey;
  const roundFound = key ? locate(report, round.roundLabel) ?? locate(report, new RegExp(`${escape(key)}\\s*(?:轮|系列|融资|投资)`, "i")) : null;
  out.push(evidence("round", version, "rule", roundFound ? "read" : "unread",
    roundFound ? { text: round.roundLabel, key, raw: roundFound.match } : null, quoteOf(roundFound), key ? undefined : "没读出：原文没写阶段"));
  const amount = round.fields.amount;
  const amountFound = amount ? locate(report, amount.text) : null;
  const undisclosed = locate(report, UNDISCLOSED);
  if (amount && amountFound) {
    out.push(evidence("amount", version, "rule", "read",
      { text: amount.text, currency: amount.currency, tier: amount.tier, value: amount.value }, quoteOf(amountFound)));
  } else {
    out.push(evidence("amount", version, "rule", undisclosed ? "undisclosed" : "unread", null, quoteOf(undisclosed)));
  }
  for (const name of round.fields.investors) {
    const found = locateInvestor(report, name);
    out.push(evidence("investor", version, "rule", found ? "read" : "unread",
      found ? { name, role: investorRole(found.text, found.match) } : null, quoteOf(found)));
  }
  const unnamed = locate(report, UNNAMED_INVESTORS, "summary");
  if (unnamed) out.push(evidence("investor", version, "rule", "read", { name: null, role: "unnamed" }, quoteOf(unnamed)));
  if (!round.fields.investors.length && !unnamed) {
    const none = locate(report, INVESTORS_UNDISCLOSED);
    out.push(evidence("investor", version, "rule", none ? "undisclosed" : "unread", null, quoteOf(none)));
  }
  return out;
}

// ---------------------------------------------------------------- model readings

/**
 * What the structured step would add for funding reports (not wired into any step: #71 keeps it offline). Every
 * value comes with `quote`, words copied from the layer's title or summary; `layer` says which text.
 */
export interface ModelFundingFields {
  amount?: { text: string; currency: string; tier: string; value?: string | null; quote: string; layer: EvidenceLayer }
    | { undisclosed: true; quote: string; layer: EvidenceLayer } | null;
  round?: { text: string; quote: string; layer: EvidenceLayer } | null;
  investors?: Array<{ name: string | null; role: InvestorRole; quote: string; layer: EvidenceLayer }>;
}

// Words before an amount, in its clause, that make it another figure: valuation, revenue, totals, earlier or planned money.
const OTHER_FIGURE = /(?:估值|营收|收入|投前|投后|此前|上一轮|前一轮|累计|合计|共计|总计|迄今|有望|预计|(?:拟|计划)(?:于|在)?(?:完成|获得|获|融资|募资|增资|启动|进行|引入|发行|投资|投入|建设|筹)|valuation|valued at|valuing|revenue|previously|prior round|to date|in total|plans? to|seeking|expected|in talks)[^,，。;；]{0,12}$/i;
// A quoted name (“百人计划”) is the company's, not words about the amount.
const QUOTED = /[“「"『][^”」"』]{1,30}[”」"』]/g;
// Participation that is proposed, expected or denied is not participation.
const NOT_PARTICIPATING = /(?:未|没有|并未|并没有|不再|不会|不)(?:参与|跟投|参投|领投|投资|出资|加码|入股)|(?:拟|计划)(?:由)?[^,，。;；]{0,20}?(?:跟投|参投|领投|投资|出资|参与|加入|追加|入股|注资|认购|加码)|有意|洽谈|或将|有望|将会|据悉将|否认|退出|\bnot (?:participat|invest|join)|\bdeclined\b|\bin talks\b|\bplans? to\b|\bis expected to\b|\bmay (?:join|invest)\b|\bconsidering\b|\bdenied\b/i;
// An earlier round: in the clause itself, or as the frame a sentence opens with.
const HISTORY = /此前|之前|以前|早前|上一轮|上轮|前一轮|曾获|曾完成|曾于|曾经|曾领投|曾参与|previously|prior round|earlier round|last round|had raised/i;
const HISTORY_FRAME = /^\s*(?:此前|之前|以前|早前|previously|earlier|before that)/i;
const CURRENT_FRAME = /本轮|本次|此次|最新一轮|最后一轮|this round|the new round|the latest round/i;
// Words that say the names after them invest, where the clause gives no lead or follow verb.
const INVESTOR_CUE = /投资方(?:包括|为|有|是|含)|投资人(?:包括|为|有)|投资者(?:包括|为)|股东(?:包括|为)|引入|获得?[^,，。;；]{0,20}(?:投资|注资)|参与(?:本轮|投资)|investors? (?:include|including|are)|backed by/i;
// Or a verb that closes the name's clause (共同投资, 追加投资, 持续加注, 新股东入局), not one inside it (签署投资协议).
const INVESTING_TAIL = /^[^,，。;；]*?(?:投资|出资|注资|入股|加注|加码|入局|参与|追加|继投|续投|追投)(?:本轮|融资)?$/;
const UNNAMED_EN = /\b(?:other|several|existing|multiple|a number of) investors\b/i;
// Characters that continue a Chinese institution name: a quoted name stopping before one is only part of it.
const NAME_GOES_ON = /^[创投资本基金科技集团控股管理合伙公司企业银行证券产业发展中心国际实业有限责]/;
const NAME_STARTS_AFTER = /(?:^|[、,，;；:：。.!！?？\s“「"(（由和与及括为入获含是方者东自轮次])$/;
// A deal that is planned, sought, rumoured or denied, in the words before the value in its clause.
const NOT_DONE = /否认|辟谣|未能|未完成|没有完成|并未|尚未|传闻|据传|(?:拟|计划)(?:于|在)?(?:完成|获得|获|融资|募资|增资|启动|进行|引入|开展|开启|发行|筹|[\d一二两三四五六七八九十数百千万亿]|(?:pre-?\s*)?[A-H]\d*\+*轮|天使|种子)|筹划|筹备|有望|将(?:要|会)?(?:完成|获得|获|启动|开启|进行|迎来)|启动|寻求|洽谈|商谈|正在|预计|或将|准备|\bden(?:ied|ies)\b|\bha(?:s|ve) not\b|\bdid not\b|\bplans? to\b|\bin talks\b|\bseeking\b|\bexpected to\b|\bis set to\b|\bmay\b|\bconsidering\b/i;
// Words after a figure, in its clause, that call it something else (10亿元为投后估值).
const OTHER_FIGURE_AFTER = /^[^,，。;；]*?(?:估值|营收|收入|利润|市值|注册资本|授信|valuation|revenue)/i;
// A clause about a deal: a word for a round, a raise or an investment.
const DEAL_WORD = /融资|募资|增资|投资|轮|领投|跟投|参投|注资|入股|funding|round|rais(?:e|ed|es|ing)|investment|series|financing|led by|participation/i;
// The verb a deal clause turns on; the words before it say whose deal it is.
const DEAL_VERB = /完成|获得|获|斩获|拿下|宣布|官宣|落地|交割|筹集|\brais(?:ed|es)\b|\bsecur(?:ed|es)\b|\bclos(?:ed|es)\b|\bland(?:s|ed)\b|\bcomplet(?:ed|es)\b/i;
// 融资 and its like are mostly the object (完成A轮融资, 累计融资, 单轮融资规模): in a clause with no other verb
// they name the deal's company only where the words before them plainly name an organisation.
const DEAL_NOUN_VERB = /融资|募资|增资/;
const ORGANISATION = /科技|公司|集团|资本|基金|创投|控股|股份|有限|实业|医药|生物|智能|机器人|电子|半导体|银行|证券|能源|汽车|网络|技术|竞争对手|对手|同行|友商|另一家|[A-Z][A-Za-z]{2,}/;
// Words before the verb that only say when, or refer back to the company.
const LEAD_FILLER = /^(?:近日|日前|今日|今天|昨日|昨天|目前|据悉|消息称|此前|之前|本轮|本次|此次|该轮|该公司|公司|其|它|\d{1,4}年|\d{1,2}月\d{1,2}日|\d{1,2}月|the company|the startup|the firm|it\b|\s|[,:：])+/i;
const LEGAL_NAME = /(?:有限公司|有限责任公司|股份有限公司)/;
const TAIL_FILLER = /(?:近日|日前|已经|已|正式|宣布|再次|成功|连续|顺利|于|\d{1,2}月\d{1,2}日|\bhas\b|\bhave\b|\s)+$/i;
// Words that do not tell one company from another.
// Stage words as a text writes them, whole: Pre-A轮 is one, not A轮 after Pre-.
const STAGE_TOKEN = /(?<![A-Za-z])(?:(?:pre-?\s*)?[A-H](?:\d+|\+{1,4})?|天使\+{0,4}|种子\+{0,4}|战略|Pre-?IPO)\s*(?:轮|系列|融资|投资|(?=\s*(?:、|和|及|与)\s*(?:pre-?\s*)?(?:[A-H]|天使|种子)))|\bSeries\s+[A-H]\d*\+{0,4}/gi;
const EN_AMOUNT_TOKEN = /(?:(?:about|approximately|around|nearly|almost|roughly|over|more than|some)\s+)?(?:US\$|HK\$|S\$|\$|€|£|¥|RMB|CNY|USD|EUR|GBP)\s*\d+(?:\.\d+)?(?:\s*(?:million|billion|thousand|mn|bn|m|b|k)\b)?|\d+(?:\.\d+)?\s*(?:million|billion|thousand)\s+(?:US dollars|dollars|euros|yuan|pounds)/gi;
// One stage (B轮, 天使+++轮, Series B), or the stages a report discloses together (天使轮、天使+轮及天使++轮).
const ONE_STAGE = String.raw`(?:(?:pre-?\s*)?[A-H](?:\d+|\+{1,4})?|天使\+{0,4}|种子\+{0,4}|战略|Pre-?IPO)\s*(?:轮|系列|融资|投资)?`;
const STAGE = new RegExp(String.raw`^${ONE_STAGE}(?:\s*(?:、|和|及|与|,)\s*${ONE_STAGE})*$|^Series\s+[A-H]\d*\+{0,4}$`, "i");
const ROLES: readonly InvestorRole[] = ["lead", "follow", "participant", "unnamed"];

const EN_CURRENCY: Readonly<Record<string, string>> = {
  "$": "美元", "us$": "美元", usd: "美元", dollars: "美元", "us dollars": "美元", "€": "欧元", eur: "欧元", euros: "欧元",
  "£": "英镑", gbp: "英镑", pounds: "英镑", "hk$": "港元", "s$": "新加坡元", "¥": "人民币", rmb: "人民币", cny: "人民币", yuan: "人民币",
};
const EN_SCALE: Readonly<Record<string, bigint>> = { "": 1n, thousand: 1000n, k: 1000n, million: 1_000_000n, mn: 1_000_000n, m: 1_000_000n, billion: 1_000_000_000n, bn: 1_000_000_000n, b: 1_000_000_000n };
const EN_AMOUNT = /^(?<q>(?:about|approximately|around|nearly|almost|roughly|over|more than|some)\s+)?(?:(?<cur>US\$|HK\$|S\$|\$|€|£|¥|RMB|CNY|USD|EUR|GBP)\s*(?<n>\d+(?:\.\d+)?)\s*(?<u>million|billion|thousand|mn|bn|m|b|k)?|(?<n2>\d+(?:\.\d+)?)\s*(?<u2>million|billion|thousand)\s+(?<cur2>US dollars|dollars|euros|yuan|pounds))$/i;

/** An amount written in English ($100 million, about €20 million) as currency, tier and value. */
function parseEnglishAmount(text: string): Omit<AmountValue, "text"> | null {
  const g = EN_AMOUNT.exec(text.trim())?.groups;
  if (!g) return null;
  const currency = EN_CURRENCY[(g.cur ?? g.cur2 ?? "").toLowerCase()];
  const [integer, fraction = ""] = (g.n ?? g.n2)!.split(".");
  const numerator = BigInt(integer! + fraction) * EN_SCALE[(g.u ?? g.u2 ?? "").toLowerCase()]!;
  const denominator = 10n ** BigInt(fraction.length);
  if (!currency || numerator % denominator !== 0n) return null;
  return { currency, tier: g.q ? "approximate" : "exact", value: (numerator / denominator).toString() };
}

const isLayer = (value: unknown): value is EvidenceLayer => value === "zh" || value === "original";
const text = (value: unknown) => typeof value === "string" && nfkc(value).trim() ? nfkc(value).trim() : null;
const isLatin = (c: string | undefined) => !!c && /[A-Za-z0-9]/.test(c);

/** The span around `at` up to the nearest stop: a clause, or a sentence when only sentence ends count. */
function around(whole: string, at: number, end: number, sentence: boolean) {
  const stop = (i: number) => {
    const c = whole[i]!;
    if (sentence ? /[。!！?？;；\n]/.test(c) : CLAUSE_STOP.test(c)) return true;
    // An English full stop ends a sentence; a decimal point does not.
    return c === "." && (i + 1 >= whole.length || /\s/.test(whole[i + 1]!)) && !/\d/.test(whole[i - 1] ?? "");
  };
  let start = at, stopAt = end;
  while (start > 0 && !stop(start - 1)) start--;
  while (stopAt < whole.length && !stop(stopAt)) stopAt++;
  return { start, end: stopAt, text: whole.slice(start, stopAt) };
}

/**
 * Every place a quote stands in the layer's title or summary, with the text around it; none unless copied
 * verbatim. A model that quotes words found in several places has not said which one it read.
 */
function verbatim(report: LayeredReport, layer: EvidenceLayer, quote: unknown) {
  const body = layerText(report, layer)!;
  const target = text(quote);
  const found: Array<{ source: "title" | "summary"; text: string; start: number; end: number; whole: string }> = [];
  if (!target) return found;
  for (const source of ["title", "summary"] as const) {
    const whole = nfkc((source === "title" ? body.title : body.summary) ?? "");
    for (let start = whole.indexOf(target); start >= 0; start = whole.indexOf(target, start + 1)) {
      found.push({ source, text: target, start, end: start + target.length, whole });
    }
  }
  return found;
}
type Located = ReturnType<typeof verbatim>[number];
const quoteOfLocated = (q: Located | null) => q && { source: q.source, text: q.text, start: q.start, end: q.end };

/** Whether the value at [at, end) of the text belongs to an earlier round. */
function historical(whole: string, at: number, end: number): boolean {
  const clause = around(whole, at, end, false);
  if (HISTORY.test(clause.text)) return true;
  const sentence = around(whole, at, end, true);
  const lead = whole.slice(sentence.start, at);
  return HISTORY_FRAME.test(sentence.text) && !CURRENT_FRAME.test(lead);
}

/** Whether [at, end) is exactly one whole candidate, or runs from the start of one to the end of another. */
function whole(spans: ReadonlyArray<{ index: number; end: number }>, at: number, end: number): boolean {
  return spans.some((s) => s.index === at) && spans.some((s) => s.end === end);
}
const spansOf = (pattern: RegExp, text: string) => [...text.matchAll(pattern)].map((m) => ({ index: m.index, end: m.index + m[0].length }));

/**
 * The deal the clause at `at` is part of: its owner, the words before the deal verb of that clause or of the nearest
 * clause before it that has one, and the stages that clause names. Times, back-references and the deal's own figures
 * (10亿元A轮) are not a company. An owner "" means the text's own deal (本轮, 本次), null that no clause before says.
 */
function dealAt(text: string, at: number): { owner: string | null; clause: string; stages: string[]; current: boolean } {
  const stagesOf = (clause: string) => [...clause.matchAll(STAGE_TOKEN)].map((m) => m[0]);
  for (let clause = around(text, at, at, false); ; clause = around(text, clause.start - 2, clause.start - 2, false)) {
    const masked = clause.text.replace(QUOTED, (q) => "\u0000".repeat(q.length));
    const strong = DEAL_VERB.exec(masked);
    const verb = strong ?? DEAL_NOUN_VERB.exec(masked);
    // 本轮, 本次 and this round point back to the report's own deal.
    if (CURRENT_FRAME.test(masked.slice(0, verb?.index ?? masked.length))) return { owner: "", clause: clause.text, stages: stagesOf(clause.text), current: true };
    if (verb) {
      // An investor's deal with the company as its object (X完成对Y的C轮投资) is Y's deal.
      const object = strong && /^(?:了)?\s*(?:对|向)/.exec(clause.text.slice(verb.index + verb[0].length));
      let subject = object ? clause.text.slice(verb.index + verb[0].length + object[0].length) : clause.text.slice(0, verb.index);
      for (const span of [...spansOf(STAGE_TOKEN, subject), ...fundingAmountSpans(subject)].sort((x, y) => y.index - x.index)) {
        subject = subject.slice(0, span.index) + subject.slice(span.end);
      }
      if (object) subject = subject.replace(/(?:的)?\s*(?:融资|投资|注资|增资).*$/, "");
      subject = subject.replace(DEAL_WORD, "").replace(LEAD_FILLER, "").replace(TAIL_FILLER, "");
      if (strong || ORGANISATION.test(subject)) return { owner: subject, clause: clause.text, stages: stagesOf(clause.text), current: false };
    }
    if (clause.start < 2) {
      const own = around(text, at, at, false).text;
      return { owner: null, clause: own, stages: stagesOf(own), current: false };
    }
  }
}

/**
 * The names a layer's own deal goes by: those the rules tie to its company (issue #70: the title's name, its bracketed
 * alias, a legal name the summary declares, the summary's own subject), and for the original text also its title's
 * subject. Names compare only whole, in the rules' compared form; null when the original title names no one.
 */
function dealNames(report: LayeredReport, layer: EvidenceLayer, names: readonly string[]): Set<string> | null {
  if (layer === "zh") return new Set(names);
  const title = nfkc(report.original!.title);
  const owner = dealAt(title, title.length).owner;
  return owner ? new Set([...names, ...namesOf(owner, "")]) : null;
}

/** A stage's key in the rules' terms (A, A+, Pre-A, 种子+), English Series A included. */
function stageKey(stage: string, day: string): string {
  const s = nfkc(stage).trim();
  const series = /^Series\s+([A-H]\d*\+*)/i.exec(s);
  const label = series ? `${series[1]!.toUpperCase()}轮` : /(?:轮|融资|投资|系列)$/.test(s) ? s : `${s}轮`;
  return readLabel(label, "", undefined, false, day).key;
}

/**
 * Model output checked against the report and its deal. The rules must take the report as a completed deal of
 * its own; a reading is kept only when its quote is copied from the layer it names and holds a whole candidate
 * (the whole amount, stage or name the text writes, not part of 超10亿元 or Pre-A轮). The words around the quote are
 * read too, so a short quote cannot leave out what the text says of the value: a valuation before or after it, an
 * earlier round, a planned, sought or denied deal, a refused participation, another investor's role, or another
 * company's deal (found from the verb of the value's clause, or of the nearest clause before it). An amount's
 * currency, tier and value must be what its words say. What cannot be placed in the report's own deal is refused,
 * and the field stays empty with the reason. The model's output is data: nothing in it is followed.
 */
export function modelEvidence(output: unknown, report: LayeredReport): FieldEvidence[] {
  const zh = reportVersion(report, "zh")!;
  if (!output || typeof output !== "object" || Array.isArray(output)) {
    return (["round", "amount", "investor"] as const).map((field) => evidence(field, zh, "model", "insufficient", null, null, "输出不是对象"));
  }
  const o = output as Record<string, unknown>;
  const out: FieldEvidence[] = [];
  // The rules' own deal for the report; a report handed over without its dates is read as of now.
  const valid = (d: unknown): d is Date => d instanceof Date && !Number.isNaN(d.getTime());
  const when = valid(report.published_at) ? report.published_at : valid(report.discovered_at) ? report.discovered_at : new Date();
  const dated = { ...report, published_at: when, discovered_at: valid(report.discovered_at) ? report.discovered_at : when,
    tags: report.tags ?? [], composite: !!report.composite, date_only: !!report.date_only };
  const [deal] = mergeFundingReports([dated]).rounds;
  const day = beijingDate(when);
  // The deal's own stages, each of a joint disclosure (种子和种子+轮) included.
  const ownStages = new Set(deal && deal.mergeKey !== "未标注" ? [...deal.roundLabel.matchAll(STAGE_TOKEN)].map((m) => stageKey(m[0], day)) : []);
  // The layer a reading names, if the report has that text.
  const layerOf = (raw: Record<string, unknown>) => isLayer(raw.layer) && layerText(report, raw.layer) ? raw.layer : null;
  const refuse = <F extends FieldEvidence["field"]>(field: F, reason: string, layer: EvidenceLayer | null = null, quote: Located | null = null) =>
    out.push(evidence(field, layer ? reportVersion(report, layer)! : zh, "model", "insufficient", null, quoteOfLocated(quote), reason));
  /** Why the value at [at, end) of the quote's text is not part of the report's own completed deal, if it is not. */
  const outsideDeal = (layer: EvidenceLayer, quote: Located, at: number, end: number, value?: string): string | null => {
    const clause = around(quote.whole, at, end, false);
    const lead = quote.whole.slice(clause.start, at).replace(QUOTED, "");
    if (historical(quote.whole, at, end)) return "引文说的是此前的轮次";
    if (NOT_DONE.test(lead)) return "交易是拟议、待定或被否认的";
    const found = dealAt(quote.whole, at);
    if (found.owner) {
      const own = dealNames(report, layer, deal!.identity.names);
      if (own === null) return "无法确定归属";
      // The clause's company as the rules read a title (国内首家…企业格式塔科技 → 格式塔科技), beside its words as written.
      const parsed = layer === "zh" ? fundingReportSubject({ ...dated, title: found.clause, summary: "" }).company : null;
      const theirs = [...new Set([...namesOf(found.owner, ""), ...(parsed ? namesOf(parsed, "") : [])])];
      if (!theirs.some((name) => own.has(name))) {
        // A name holding the other (山云科技集团, 深圳山云科技) or a legal name (上海山云智能科技有限公司) may be a parent, a
        // branch or the same company: only the rules' identity evidence says which, and without it the reading is not
        // placed in either.
        const related = LEGAL_NAME.test(found.owner) || theirs.some((a) => [...own].some((b) => a.includes(b) || b.includes(a)));
        return related ? "主体同一性未核验" : "归属其他主体";
      }
    }
    // The company's other round is not this one: every stage the deal's clause names must be the deal's. Where the
    // rules read no stage, a stage is the deal's only in a clause that says it is this round's (本轮为A轮).
    const stages = value === undefined ? found.stages : [...found.stages, value];
    if (!stages.length) return null;
    if (!ownStages.size) return found.current ? null : "无法确认是本篇的轮次";
    return stages.every((stage) => ownStages.has(stageKey(stage, day))) ? null : "不是本篇的轮次";
  };

  /**
   * The reading at every place its quote stands: the first reason one of them fails for, or the place to cite.
   * `check` gets the value's offsets in that place's text.
   */
  const judge = (quotes: Located[], value: string | null, check: (q: Located, at: number, end: number) => string | null) => {
    if (!quotes.length) return { reason: "引文不在原文里", quote: null };
    for (const q of quotes) {
      const at = value === null ? 0 : q.text.indexOf(value);
      if (at < 0) return { reason: "值不在引文里", quote: q };
      const reason = check(q, q.start + at, value === null ? q.end : q.start + at + value.length);
      if (reason) return { reason, quote: q };
    }
    return { reason: null, quote: quotes[0]! };
  };

  const round = o.round as Record<string, unknown> | null | undefined;
  if (round && typeof round === "object") {
    const layer = layerOf(round);
    const value = text(round.text);
    if (!layer) refuse("round", "缺语言层");
    else if (!deal) refuse("round", "规则没有确认本篇的交易", layer);
    else if (!value) refuse("round", "缺值", layer);
    else {
      const { reason, quote } = judge(verbatim(report, layer, round.quote), value, (q, at, end) =>
        !STAGE.test(value) || !whole(spansOf(STAGE_TOKEN, q.whole), at, end) ? "不是完整的轮次" : outsideDeal(layer, q, at, end, value));
      if (reason) refuse("round", reason, layer, quote);
      else out.push(evidence("round", reportVersion(report, layer)!, "model", "read", { text: value, key: null, raw: value }, quoteOfLocated(quote)));
    }
  } else out.push(evidence("round", zh, "model", "unread", null, null));

  const amount = o.amount as Record<string, unknown> | null | undefined;
  if (amount && typeof amount === "object") {
    const layer = layerOf(amount);
    const value = text(amount.text);
    if (!layer) refuse("amount", "缺语言层");
    else if (!deal) refuse("amount", "规则没有确认本篇的交易", layer);
    else if (amount.undisclosed === true) {
      const { reason, quote } = judge(verbatim(report, layer, amount.quote), null, (q) =>
        UNDISCLOSED.test(around(q.whole, q.start, q.end, false).text) ? null : "引文没有说未披露");
      if (reason) refuse("amount", reason, layer, quote);
      else out.push(evidence("amount", reportVersion(report, layer)!, "model", "undisclosed", null, quoteOfLocated(quote)));
    } else if (!value) refuse("amount", "缺值", layer);
    else {
      const chinese = /[一-鿿]/.test(value);
      const parsed = chinese ? parseFundingAmount(value) : parseEnglishAmount(value);
      const claimed = { currency: amount.currency, tier: amount.tier, value: amount.value ?? null };
      const { reason, quote } = judge(verbatim(report, layer, amount.quote), value, (q, at, end) => {
        const spans = chinese ? fundingAmountSpans(q.whole) : spansOf(EN_AMOUNT_TOKEN, q.whole);
        if (!spans.some((s) => s.index === at && s.end === end)) return "值不是原文里完整的金额";
        if (!parsed || parsed.currency !== claimed.currency || parsed.tier !== claimed.tier || parsed.value !== claimed.value) return "币种、档位或数值与原文不符";
        const clause = around(q.whole, at, end, false);
        const lead = q.whole.slice(clause.start, at).replace(QUOTED, "");
        if (historical(q.whole, at, end)) return "引文说的是此前的轮次";
        if (NOT_DONE.test(lead)) return "交易是拟议、待定或被否认的";
        if (OTHER_FIGURE.test(lead) || OTHER_FIGURE_AFTER.test(q.whole.slice(end, clause.end))) return "引文说的是估值、收入、累计、此前或拟定金额";
        if (!DEAL_WORD.test(clause.text) && !DEAL_WORD.test(around(q.whole, at, end, true).text)) return "分句不是本轮交易";
        return outsideDeal(layer, q, at, end);
      });
      if (reason) refuse("amount", reason, layer, quote);
      else out.push(evidence("amount", reportVersion(report, layer)!, "model", "read", { text: value, ...parsed! }, quoteOfLocated(quote)));
    }
  } else out.push(evidence("amount", zh, "model", "unread", null, null));

  const investors = Array.isArray(o.investors) ? o.investors : [];
  for (const raw of investors) {
    const i = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
    const layer = layerOf(i);
    const role = ROLES.includes(i.role as InvestorRole) ? i.role as InvestorRole : null;
    const name = text(i.name);
    if (!layer) { refuse("investor", "缺语言层"); continue; }
    if (!deal) { refuse("investor", "规则没有确认本篇的交易", layer); continue; }
    if (!role) { refuse("investor", "缺角色", layer); continue; }
    if (role === "unnamed" && name) { refuse("investor", "未具名投资方不能带名字", layer); continue; }
    if (role !== "unnamed" && !name) { refuse("investor", "缺值", layer); continue; }
    const { reason, quote } = judge(verbatim(report, layer, i.quote), name, (q, where, end) => {
      const clause = around(q.whole, where, end, false);
      if (name && (/[A-Za-z]/.test(name)
        ? isLatin(q.whole[where - 1]) || isLatin(q.whole[end])
        : !NAME_STARTS_AFTER.test(q.whole.slice(0, where)) || NAME_GOES_ON.test(q.whole.slice(end)))) return "名字不是原文里完整的名称";
      if (NOT_PARTICIPATING.test(clause.text)) return "引文是拟议、待定或否认的参与";
      const why = outsideDeal(layer, q, where, end);
      if (why) return why;
      if (!name) return UNNAMED_INVESTORS.test(clause.text) || UNNAMED_EN.test(clause.text) ? null : "引文没有说未具名投资方";
      if (!invests(q.whole, clause, where, end, name)) return "引文没有说它投资";
      return investorRole(clause.text, name) === role ? null : "角色与原文不符";
    });
    if (reason) { refuse("investor", reason, layer, quote); continue; }
    out.push(evidence("investor", reportVersion(report, layer)!, "model", "read", { name, role }, quoteOfLocated(quote)));
  }
  if (!investors.length) out.push(evidence("investor", zh, "model", "unread", null, null));
  return out;
}

// ---------------------------------------------------------------- combining readings

const amountKey = (v: AmountValue) => v.value !== null ? `${v.currency}:${v.value}` : `${v.currency}:${nfkc(v.text).replace(/\s+/g, "")}`;

/**
 * The amount or round to show from the readings of one report (rule, model, either layer). Readings of another
 * version are dropped. Readings that disagree leave the field empty as a conflict; with no reading, a quoted
 * "not disclosed" wins over "insufficient" and "not read". Investors are a list: each name is its own reading.
 */
export function resolveField(field: "amount" | "round", readings: readonly FieldEvidence[], report: LayeredReport): Pick<FieldEvidence, "status" | "value" | "reason"> & { from: FieldEvidence[] } {
  const current = readings.filter((r) => r.field === field && isCurrent(r, report));
  const read = current.filter((r) => r.status === "read");
  const keys = new Set(read.map((r) => r.field === "amount" ? amountKey(r.value as AmountValue)
    : nfkc((r.value as RoundValue).text).replace(/\s+/g, "")));
  if (keys.size > 1) return { status: "conflict", value: null, reason: REASON.conflict, from: read };
  if (read.length) return { status: "read", value: read[0]!.value, reason: null, from: read };
  const best = (["undisclosed", "insufficient", "unread"] as const).find((s) => current.some((r) => r.status === s)) ?? "unread";
  return { status: best, value: null, reason: current.find((r) => r.status === best)?.reason ?? REASON.unread, from: current };
}
