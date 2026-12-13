// Where each funding field of a report comes from (#71): the report version it was read from, the words that say
// it, and how it was read. A field that cannot be shown stays empty with the reason: the text says it is not
// disclosed (未披露), nothing was read (没读出), readings disagree (冲突) or a reading has no evidence (证据不足).
// The rule readings are the production rules run on one report. A model reading is accepted only through
// `modelEvidence`, which keeps nothing the report's own words do not show. Nothing here calls a model or writes
// to the database; the table does not show evidence yet (that needs the round rebuild, #70).
import { createHash } from "node:crypto";
import { parseFundingAmount } from "./fields.ts";
import { mergeFundingReports, type FundingReport } from "./merge.ts";

export type EvidenceStatus = "read" | "undisclosed" | "unread" | "conflict" | "insufficient";
/** `zh` is the Chinese title and summary the site publishes, `original` the source's own wording. */
export type EvidenceLayer = "zh" | "original";
export type InvestorRole = "lead" | "follow" | "participant" | "unnamed";

export interface ReportText { title: string; summary: string | null }
/** A report with its original-language text where the source was not written in Chinese. */
export type LayeredReport = FundingReport & { original?: ReportText };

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

export function reportVersion(report: LayeredReport, layer: EvidenceLayer): ReportVersion | null {
  const text = layerText(report, layer);
  if (!text) return null;
  const textHash = createHash("sha256").update(`${nfkc(text.title)}\n${nfkc(text.summary ?? "")}`).digest("hex").slice(0, 16);
  return { articleId: report.article_id, revision: report.revision, layer, textHash };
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
const OTHER_FIGURE = /(?:估值|营收|收入|投前|投后|此前|上一轮|前一轮|累计|合计|共计|总计|迄今|有望|预计|计划|拟|valuation|valued at|valuing|revenue|previously|prior round|to date|in total|plans? to|seeking|expected|in talks)[^,，。;；]{0,12}$/i;
// A quoted name (“百人计划”) is the company's, not words about the amount.
const QUOTED = /[“「"『][^”」"』]{1,30}[”」"』]/g;
// Participation that is proposed, expected or denied is not participation.
const NOT_PARTICIPATING = /(?:未|没有|并未|并没有|不再|不会|不)(?:参与|跟投|参投|领投|投资|出资|加码|入股)|拟|计划|有意|洽谈|或将|有望|将会|据悉将|否认|退出|\bnot (?:participat|invest|join)|\bdeclined\b|\bin talks\b|\bplans? to\b|\bis expected to\b|\bmay (?:join|invest)\b|\bconsidering\b|\bdenied\b/i;
// An earlier round: in the clause itself, or as the frame a sentence opens with.
const HISTORY = /此前|之前|以前|早前|上一轮|上轮|前一轮|曾获|曾完成|曾于|曾经|曾领投|曾参与|previously|prior round|earlier round|last round|had raised/i;
const HISTORY_FRAME = /^\s*(?:此前|之前|以前|早前|previously|earlier|before that)/i;
const CURRENT_FRAME = /本轮|本次|此次|this round|the new round/i;
// Words that say the names after them invest, where the clause gives no lead or follow verb.
const INVESTOR_CUE = /投资方(?:包括|为|有|是|含)|投资人(?:包括|为|有)|投资者(?:包括|为)|股东(?:包括|为)|引入|获得?[^,，。;；]{0,20}(?:投资|注资)|参与(?:本轮|投资)|investors? (?:include|including|are)|backed by/i;
// Or a verb that closes the name's clause (共同投资, 追加投资, 持续加注, 新股东入局), not one inside it (签署投资协议).
const INVESTING_TAIL = /^[^,，。;；]*?(?:投资|出资|注资|入股|加注|加码|入局|参与|追加|继投|续投|追投)(?:本轮|融资)?$/;
const UNNAMED_EN = /\b(?:other|several|existing|multiple|a number of) investors\b/i;
// Characters that continue a Chinese institution name: a quoted name stopping before one is only part of it.
const NAME_GOES_ON = /^[创投资本基金科技集团控股管理合伙公司企业银行证券产业发展中心国际实业有限责]/;
const NAME_STARTS_AFTER = /(?:^|[、,，;；:：。.!！?？\s“「"(（由和与及括为入获含是方者东自轮次])$/;
const NUMERAL_BEFORE = /(?:[0-9.点零〇一二两三四五六七八九十百千万亿数几半壹贰叁肆伍陆柒捌玖拾佰仟$€£¥]|接近|近乎|超过|将近|约为|约合|近|约|超|逾|过|达|突破)$/;
const NUMERAL_AFTER = /^[0-9.点零〇一二两三四五六七八九十百千万亿余多级]/;
const EN_UNIT_AFTER = /^\s*(?:million|billion|thousand|mn|bn|m|b|k)\b/i;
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

/** Where a quote stands in the layer's title or summary, with the text around it; null unless copied verbatim. */
function verbatim(report: LayeredReport, layer: EvidenceLayer, quote: unknown) {
  const body = layerText(report, layer)!;
  const target = text(quote);
  if (!target) return null;
  for (const source of ["title", "summary"] as const) {
    const whole = nfkc((source === "title" ? body.title : body.summary) ?? "");
    const start = whole.indexOf(target);
    if (start >= 0) return { source, text: target, start, end: start + target.length, whole };
  }
  return null;
}
type Located = NonNullable<ReturnType<typeof verbatim>>;
const quoteOfLocated = (q: Located | null) => q && { source: q.source, text: q.text, start: q.start, end: q.end };

/** Whether the value at [at, end) of the text belongs to an earlier round. */
function historical(whole: string, at: number, end: number): boolean {
  const clause = around(whole, at, end, false);
  if (HISTORY.test(clause.text)) return true;
  const sentence = around(whole, at, end, true);
  const lead = whole.slice(sentence.start, at);
  return HISTORY_FRAME.test(sentence.text) && !CURRENT_FRAME.test(lead);
}

/**
 * Model output checked against the report. A value is kept only when its quote is copied from the layer it names
 * and holds the value as a whole (a whole amount, a whole name); the words around the quote, to the end of its
 * clause and the frame of its sentence, are read too, so a short quote cannot leave out a valuation, a refusal,
 * an earlier round or another investor's role. An amount's currency, tier and value must be what its words say;
 * an investor's role must be the one the text gives it. A missing or unknown layer, an empty value or a malformed
 * output is refused. What fails keeps an empty field with the reason. The model's output is data: nothing in it is
 * followed.
 */
export function modelEvidence(output: unknown, report: LayeredReport): FieldEvidence[] {
  const zh = reportVersion(report, "zh")!;
  if (!output || typeof output !== "object" || Array.isArray(output)) {
    return (["round", "amount", "investor"] as const).map((field) => evidence(field, zh, "model", "insufficient", null, null, "输出不是对象"));
  }
  const o = output as Record<string, unknown>;
  const out: FieldEvidence[] = [];
  // The layer a reading names, if the report has that text.
  const layerOf = (raw: Record<string, unknown>) => isLayer(raw.layer) && layerText(report, raw.layer) ? raw.layer : null;
  const refuse = <F extends FieldEvidence["field"]>(field: F, reason: string, layer: EvidenceLayer | null = null, quote: Located | null = null) =>
    out.push(evidence(field, layer ? reportVersion(report, layer)! : zh, "model", "insufficient", null, quoteOfLocated(quote), reason));

  const round = o.round as Record<string, unknown> | null | undefined;
  if (round && typeof round === "object") {
    const layer = layerOf(round);
    const value = text(round.text);
    const quote = layer && value ? verbatim(report, layer, round.quote) : null;
    const at = quote && value ? quote.text.indexOf(value) : -1;
    const where = quote ? quote.start + at : -1;
    if (!layer) refuse("round", "缺语言层");
    else if (!value) refuse("round", "缺值", layer);
    else if (!quote) refuse("round", "引文不在原文里", layer);
    else if (at < 0) refuse("round", "值不在引文里", layer, quote);
    else if (!STAGE.test(value) || isLatin(quote.whole[where - 1]) || /^[A-Za-z0-9+]/.test(quote.whole.slice(where + value.length))) refuse("round", "不是完整的轮次", layer, quote);
    else if (historical(quote.whole, where, where + value.length)) refuse("round", "引文说的是此前的轮次", layer, quote);
    else out.push(evidence("round", reportVersion(report, layer)!, "model", "read", { text: value, key: null, raw: value }, quoteOfLocated(quote)));
  } else out.push(evidence("round", zh, "model", "unread", null, null));

  const amount = o.amount as Record<string, unknown> | null | undefined;
  if (amount && typeof amount === "object") {
    const layer = layerOf(amount);
    if (!layer) refuse("amount", "缺语言层");
    else if (amount.undisclosed === true) {
      const quote = verbatim(report, layer, amount.quote);
      const ok = !!quote && UNDISCLOSED.test(around(quote.whole, quote.start, quote.end, false).text);
      if (ok) out.push(evidence("amount", reportVersion(report, layer)!, "model", "undisclosed", null, quoteOfLocated(quote)));
      else refuse("amount", "引文没有说未披露", layer, quote);
    } else {
      const value = text(amount.text);
      const quote = value ? verbatim(report, layer, amount.quote) : null;
      const at = quote && value ? quote.text.indexOf(value) : -1;
      const where = quote ? quote.start + at : -1;
      const parsed = value && (/[一-鿿]/.test(value) ? parseFundingAmount(value) : parseEnglishAmount(value));
      const claimed = { currency: amount.currency, tier: amount.tier, value: amount.value ?? null };
      const lead = quote ? quote.whole.slice(around(quote.whole, where, where, false).start, where).replace(QUOTED, "") : "";
      if (!value) refuse("amount", "缺值", layer);
      else if (!quote) refuse("amount", "引文不在原文里", layer);
      else if (at < 0) refuse("amount", "值不在引文里", layer, quote);
      else if (NUMERAL_BEFORE.test(quote.whole.slice(0, where)) || NUMERAL_AFTER.test(quote.whole.slice(where + value.length))
        || (!/[一-鿿]/.test(value) && EN_UNIT_AFTER.test(quote.whole.slice(where + value.length)))) refuse("amount", "值不是原文里完整的金额", layer, quote);
      else if (!parsed || parsed.currency !== claimed.currency || parsed.tier !== claimed.tier || parsed.value !== claimed.value) refuse("amount", "币种、档位或数值与原文不符", layer, quote);
      else if (historical(quote.whole, where, where + value.length)) refuse("amount", "引文说的是此前的轮次", layer, quote);
      else if (OTHER_FIGURE.test(lead)) refuse("amount", "引文说的是估值、收入、累计、此前或拟定金额", layer, quote);
      else out.push(evidence("amount", reportVersion(report, layer)!, "model", "read", { text: value, ...parsed }, quoteOfLocated(quote)));
    }
  } else out.push(evidence("amount", zh, "model", "unread", null, null));

  const investors = Array.isArray(o.investors) ? o.investors : [];
  for (const raw of investors) {
    const i = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
    const layer = layerOf(i);
    const role = ROLES.includes(i.role as InvestorRole) ? i.role as InvestorRole : null;
    const name = text(i.name);
    if (!layer) { refuse("investor", "缺语言层"); continue; }
    if (!role) { refuse("investor", "缺角色", layer); continue; }
    if (role === "unnamed" && name) { refuse("investor", "未具名投资方不能带名字", layer); continue; }
    if (role !== "unnamed" && !name) { refuse("investor", "缺值", layer); continue; }
    const quote = verbatim(report, layer, i.quote);
    if (!quote) { refuse("investor", "引文不在原文里", layer); continue; }
    const at = name ? quote.text.indexOf(name) : 0;
    if (at < 0) { refuse("investor", "值不在引文里", layer, quote); continue; }
    const where = quote.start + at, end = name ? where + name.length : quote.end;
    const clause = around(quote.whole, where, end, false);
    if (name && (/[A-Za-z]/.test(name)
      ? isLatin(quote.whole[where - 1]) || isLatin(quote.whole[end])
      : !NAME_STARTS_AFTER.test(quote.whole.slice(0, where)) || NAME_GOES_ON.test(quote.whole.slice(end)))) {
      refuse("investor", "名字不是原文里完整的名称", layer, quote); continue;
    }
    if (NOT_PARTICIPATING.test(clause.text)) { refuse("investor", "引文是拟议、待定或否认的参与", layer, quote); continue; }
    if (historical(quote.whole, where, end)) { refuse("investor", "引文说的是此前的轮次", layer, quote); continue; }
    if (!name) {
      if (!UNNAMED_INVESTORS.test(clause.text) && !UNNAMED_EN.test(clause.text)) { refuse("investor", "引文没有说未具名投资方", layer, quote); continue; }
    } else {
      const stated = investorRole(clause.text, name);
      if (!invests(quote.whole, clause, where, end, name)) { refuse("investor", "引文没有说它投资", layer, quote); continue; }
      if (stated !== role) { refuse("investor", "角色与原文不符", layer, quote); continue; }
    }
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
