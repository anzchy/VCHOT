// Read only what the report attributes to the round (docs/funding-rules.md).
import type { FundingWindowRow } from "../contract.ts";

type Tier = NonNullable<FundingWindowRow["amountTier"]>;
type Amount = { text: string; tier: Tier; currency: string; value: string };
export interface FundingFields {
  amount: Amount | null;
  amountReports: Array<{ articleId: string; amount: string }>;
  amountConflict: boolean;
}

const CURRENCY = "新加坡元|美元|美金|欧元|港元|港币|英镑|日元|元";
const AMOUNT = new RegExp(String.raw`(超过|将近|近|约|超|逾|过|上|达|突破)?\s*((?:[0-9０-９]+(?:[.．][0-9０-９]+)?\s*)?[数十百千]{0,3}\s*(?:万|亿)(?:多|余)?(?:\s*级)?)\s*(${CURRENCY})?(\s*人民币)?(?:\s*级)?`, "g");
const NOT_THIS_ROUND = /(?:累计|合计|共计|总计|累积|估值|营收|收入|销售额|利润|投前|投后|此前|上一轮|前一轮|有望|预计|或超|或达|计划|拟)[^，,。；;]{0,6}$/;
const TIER: Record<Tier, number> = { fuzzy: 0, approximate: 1, exact: 2 };

const normalized = (s: string) => s.normalize("NFKC").replace(/\s+/g, "");
const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function* amountsIn(text: string): Generator<Amount & { index: number }> {
  for (const m of text.matchAll(AMOUNT)) {
    const [whole, prefix, num, currency, rmb] = m;
    if (!currency && !rmb && !/级/.test(whole) && !/[0-9０-９数]/.test(num!)) continue;
    yield {
      text: whole.trim(),
      value: normalized(num!).replace(/余$/, ""),
      tier: /数|级|多/.test(whole) ? "fuzzy" : prefix || /余/.test(whole) ? "approximate" : "exact",
      currency: currency === "美金" ? "美元" : currency === "港币" ? "港元" : !currency || currency === "元" ? "人民币" : currency,
      index: m.index + whole.length - whole.trimStart().length,
    };
  }
}

const CLAUSE = /[，,；;。!！|｜]|\s[-—–]\s/;

function lastRoundPrefix(clause: string, lastRound: string): string | undefined {
  const text = clause.normalize("NFKC");
  const stage = lastRound === "战略" ? "战略(?:轮|融资|投资)" : escapeRegex(lastRound).replace(/^Pre-/, "Pre[- ]?") + "\\s*轮";
  const explicit = lastRound === "未标注" ? "" : `|${stage}`;
  return new RegExp(`^(?:其中[：:]?)?(?:最新一轮|最后一轮|本轮|本次${explicit})`, "i").exec(text)?.[0];
}

function readAmount(title: string, deal: string, summary: string, lastRound: string | null): Amount | null {
  const compactSummary = normalized(summary);
  const pick = (clause: string, before: string) => {
    for (const { index, ...amount } of amountsIn(clause)) {
      if (NOT_THIS_ROUND.test(before + clause.slice(0, index))) continue;
      const value = escapeRegex(normalized(amount.text).replace(/(?:人民币|元)$/, ""));
      if (new RegExp(`(?:累计|合计|共计|总计|累积)[^，,。;]{0,8}${value}`).test(compactSummary)) return null;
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
    const amount = pick(titleClause, title.slice(0, title.indexOf(titleClause)));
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

export function addFundingFields(fields: FundingFields, articleId: string, title: string, deal: string, summary: string, lastRound: string | null) {
  const amount = readAmount(title, deal, summary, lastRound);
  const current = fields.amount;
  if (!amount || (current && amount.currency !== current.currency)) return;

  const report = { articleId, amount: amount.text };
  if (!current || TIER[amount.tier] > TIER[current.tier]) {
    fields.amount = amount;
    fields.amountReports = [report];
    fields.amountConflict = false;
  } else if (amount.tier === current.tier && amount.tier !== "fuzzy") {
    fields.amountReports.push(report);
    if (amount.value !== current.value) fields.amountConflict = true;
  }
}
