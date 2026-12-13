// Where each funding field of a report comes from (#71): the report version it was read from, the words that say
// it, and how it was read. A field that cannot be shown stays empty with the reason: the text says it is not
// disclosed (未披露), nothing was read (没读出), readings disagree (冲突) or a reading has no evidence (证据不足).
// The rule readings are the production rules run on one report. A model reading is accepted only through
// `modelEvidence`, which keeps nothing the report's own words do not show. Nothing here calls a model or writes
// to the database; the table does not show evidence yet (that needs the round rebuild, #70).
import { createHash } from "node:crypto";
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
  const verb = /^[^,，。;；]*?(联合领投|共同领投|领投|独家投资|跟投|参投|参与|加码)/.exec(after)?.[1];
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
    const found = locate(report, name, locate(report, name, "summary") ? "summary" : "any");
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

// Words before an amount that make it another figure: valuation, revenue, earlier or planned money.
const OTHER_FIGURE = /(?:估值|营收|收入|投前|投后|此前|上一轮|前一轮|累计|合计|共计|总计|迄今|有望|预计|计划|拟|valuation|valued at|valuing|revenue|previously|prior round|to date|in total|plans? to|seeking|expected|in talks)[^,，。;；]{0,12}$/i;
// A quoted name (“百人计划”) is the company's, not words about the amount.
const QUOTED = /[“「"『][^”」"』]{1,30}[”」"』]/g;
// Participation that is proposed, expected or denied is not participation.
const NOT_PARTICIPATING = /拟|计划|有意|洽谈|或将|有望|将会|据悉将|未参与|没有参与|并未参与|不参与|否认|退出|\bnot (?:participat|invest)|\bdeclined\b|\bin talks\b|\bplans? to\b|\bis expected to\b|\bmay (?:join|invest)\b|\bconsidering\b|\bdenied\b/i;
const ROLES: readonly InvestorRole[] = ["lead", "follow", "participant", "unnamed"];

/** The quote at NFKC offsets of the layer's title or summary; null unless copied verbatim. */
function verbatim(report: LayeredReport, layer: EvidenceLayer, quote: unknown) {
  const text = layerText(report, layer);
  if (!text || typeof quote !== "string" || !nfkc(quote).trim()) return null;
  const target = nfkc(quote).trim();
  for (const source of ["title", "summary"] as const) {
    const whole = nfkc((source === "title" ? text.title : text.summary) ?? "");
    const start = whole.indexOf(target);
    if (start >= 0) return { source, text: target, start, end: start + target.length };
  }
  return null;
}

const isLayer = (value: unknown): value is EvidenceLayer => value === "zh" || value === "original";

/**
 * Model output checked against the report: a value is kept only when its quote is copied from the layer it names
 * and contains the value, and the quote does not make it another figure or a proposed or denied participation.
 * What fails keeps an empty field with the reason. The model's output is data: nothing in it is followed.
 */
export function modelEvidence(output: unknown, report: LayeredReport): FieldEvidence[] {
  const zh = reportVersion(report, "zh")!;
  const versionOf = (layer: unknown) => (isLayer(layer) && reportVersion(report, layer)) || zh;
  if (!output || typeof output !== "object" || Array.isArray(output)) {
    return (["round", "amount", "investor"] as const).map((field) => evidence(field, zh, "model", "insufficient", null, null, "输出不是对象"));
  }
  const o = output as Record<string, unknown>;
  const out: FieldEvidence[] = [];

  const round = o.round as Record<string, unknown> | null | undefined;
  if (round && typeof round === "object") {
    const quote = verbatim(report, round.layer as EvidenceLayer, round.quote);
    const ok = quote && typeof round.text === "string" && nfkc(quote.text).includes(nfkc(round.text));
    out.push(evidence("round", versionOf(round.layer), "model", ok ? "read" : "insufficient",
      ok ? { text: round.text as string, key: null, raw: round.text as string } : null, quote, quote ? "值不在引文里" : "引文不在原文里"));
  } else out.push(evidence("round", zh, "model", "unread", null, null));

  const amount = o.amount as Record<string, unknown> | null | undefined;
  if (amount && typeof amount === "object") {
    const quote = verbatim(report, amount.layer as EvidenceLayer, amount.quote);
    const version = versionOf(amount.layer);
    if (amount.undisclosed === true) {
      const ok = quote && UNDISCLOSED.test(quote.text);
      out.push(evidence("amount", version, "model", ok ? "undisclosed" : "insufficient", null, quote, ok ? undefined : "引文没有说未披露"));
    } else {
      const text = typeof amount.text === "string" ? nfkc(amount.text) : "";
      const at = quote && text ? quote.text.indexOf(text) : -1;
      const reason = !quote ? "引文不在原文里" : at < 0 ? "值不在引文里"
        : typeof amount.currency !== "string" || typeof amount.tier !== "string" ? "缺币种或量级"
        : OTHER_FIGURE.test(quote.text.slice(0, at).replace(QUOTED, "")) ? "引文说的是估值、收入、累计、此前或拟定金额" : null;
      out.push(evidence("amount", version, "model", reason ? "insufficient" : "read", reason ? null : {
        text: amount.text as string, currency: amount.currency as string, tier: amount.tier as string,
        value: typeof amount.value === "string" ? amount.value : null,
      }, quote, reason ?? undefined));
    }
  } else out.push(evidence("amount", zh, "model", "unread", null, null));

  const investors = Array.isArray(o.investors) ? o.investors : [];
  for (const raw of investors) {
    const i = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
    const quote = verbatim(report, i.layer as EvidenceLayer, i.quote);
    const name = typeof i.name === "string" && i.name.trim() ? nfkc(i.name).trim() : null;
    const role = ROLES.includes(i.role as InvestorRole) ? i.role as InvestorRole : null;
    const reason = !quote ? "引文不在原文里" : !role ? "缺角色"
      : (role === "unnamed") !== (name === null) ? "未具名投资方不能带名字"
      : name !== null && !quote.text.includes(name) ? "值不在引文里"
      : role === "lead" && !/领投|独家|\blead|\bled\b/i.test(quote.text) ? "引文没有说领投"
      : NOT_PARTICIPATING.test(quote.text) ? "引文是拟议、待定或否认的参与" : null;
    out.push(evidence("investor", versionOf(i.layer), "model", reason ? "insufficient" : "read",
      reason ? null : { name, role: role! }, quote, reason ?? undefined));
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
