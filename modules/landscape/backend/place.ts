// The model step of a landscape (issue #100, ADR-0004): one call asks of one funding which listed company it is, and
// which segment it belongs to. Only a worker's task or the trial may call it (scripts/trial.ts), never a reader's request.
import { z } from "zod";
import { promptText, promptVersion } from "@aihot/backend/editorial/prompts";
import type { FundingRound } from "@aihot/backend/modules";
import { chatJson, extractJson } from "@aihot/backend/providers/llm";
import { ModelOutputError } from "@aihot/backend/providers/receipts";
import { companyLegal, type Landscape } from "./roster.ts";

/** What the step is told of a funding, and what its answer is checked against. */
export type PlacedFunding = Pick<FundingRound, "company" | "legal" | "title" | "summary">;

const PROMPT = "landscape-place";
/** Of the answer, as for the steps that write as little; a model that reasons first has its own room on top (providers/llm.ts). */
export const PLACE_CALL = { temperature: 0, maxTokens: 1500 };

/** What the model is sent: the rules with the roster and the segments, and apart from them the report, as data. */
export function placeRequest({ name, companies, segments }: Landscape, { company, title, summary }: PlacedFunding) {
  return {
    promptVersion: promptVersion(PROMPT),
    system: promptText(PROMPT, {
      landscape: name,
      companies: companies.map(({ id, shortName, fullName, aliases, website }) =>
        [id, shortName, [fullName, ...aliases].filter(Boolean).join("、"), website ? new URL(website).hostname.replace(/^www\./, "") : ""].join("｜")).join("\n"),
      segments: segments.map(({ id, name, includes, excludes }) => `${id}｜${name}｜纳入：${includes}｜排除：${excludes}`).join("\n"),
    }),
    user: JSON.stringify({ company, title, summary: summary ?? "" }),
  };
}

export interface PlaceCall {
  landscape: Landscape;
  funding: PlacedFunding;
  model: string;
  /** The receipt's purpose and subject. */
  purpose: string;
  subject: string;
}

/**
 * What the model wrote, if it answered. An empty answer or one cut off at the output limit is none: thrown here, the
 * receipt fails and a later call pays for a fresh one. One that only breaks a rule has been given, and is not bought again.
 */
function answered(content: string, finishReason?: string): string {
  if (finishReason === "length") throw new ModelOutputError("没有答案：回答因输出上限被截断");
  if (!content.trim()) throw new ModelOutputError("没有答案：回答是空的");
  return content;
}

/** Asks the model, and returns what it wrote, for readPlacement. Throws what chatJson does when there is no answer. */
export async function askPlacement({ landscape, funding, model, purpose, subject }: PlaceCall) {
  const { data: content, ...call } = await chatJson({ ...PLACE_CALL, ...placeRequest(landscape, funding), model, purpose, subject, schema: z.string(), parse: answered });
  return { content, ...call };
}

/** Which listed company it is. */
export type CompanyAnswer =
  | { answer: "same"; id: string; quote: string }
  | { answer: "none" | "unsure"; id: null; quote: null };

/** Where in the value chain it belongs. */
export type SegmentAnswer =
  | { answer: "placed"; primary: string; related: string[]; quote: string }
  | { answer: "outside"; primary: null; related: []; quote: string }
  | { answer: "insufficient"; primary: null; related: []; quote: null };

export interface Placement {
  /** invalid: neither a listed company nor an answer on the segment is left. */
  outcome: "judged" | "invalid";
  /** unsure also when what was answered broke a rule. */
  company: CompanyAnswer;
  /** null when what was answered broke a rule. */
  segment: SegmentAnswer | null;
  /** The rules the answer broke; also when its other part stands. */
  reason: string | null;
}

const GRAPHEMES = new Intl.Segmenter("zh", { granularity: "grapheme" });

/**
 * A text as excerpts are compared: full-width folded, every quotation mark one, no spaces. `at` gives, for each
 * character of it, the piece of the original it came from, as folding changes lengths (℃ becomes °C).
 */
function folded(text: string): { text: string; at: Array<{ start: number; end: number }> } {
  let out = "";
  const at: Array<{ start: number; end: number }> = [];
  // An accent written apart is folded with its letter, so both are taken together.
  for (const { segment, index } of GRAPHEMES.segment(text)) {
    const piece = segment.normalize("NFKC").replace(/[\s\u200B]/g, "").replace(/["'“”„‘’‚「」『』]/g, '"');
    out += piece;
    for (let i = 0; i < piece.length; i++) at.push({ start: index, end: index + segment.length });
  }
  return { text: out, at };
}

/** The report's own words that an answer quotes, from its title or its summary but never across them; null when neither has them. */
function excerptOf(quote: unknown, { title, summary }: PlacedFunding): string | null {
  if (typeof quote !== "string") return null;
  const wanted = folded(quote).text;
  if (!/[\p{L}\p{N}]/u.test(wanted)) return null;
  for (const text of [title, summary ?? ""]) {
    const own = folded(text);
    const found = own.text.indexOf(wanted);
    if (found >= 0) return text.slice(own.at[found]!.start, own.at[found + wanted.length - 1]!.end);
  }
  return null;
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const NOT_QUOTED = "依据不是标题或摘要里的原文";

function readCompany(given: unknown, landscape: Landscape, funding: PlacedFunding): CompanyAnswer | string {
  if (!isObject(given)) return "没有回答";
  const { answer, id } = given;
  if (answer === "none" || answer === "unsure") return { answer, id: null, quote: null };
  if (answer !== "same") return "答案不在规定的取值里";
  const company = landscape.companies.find((one) => one.id === id);
  if (!company) return "名录里没有这个 id";
  // Different legal names make two companies, whatever the model knows of them (ADR-0004).
  const listed = companyLegal(company);
  if (funding.legal && listed && funding.legal !== listed) return "法定全称与名录里的不同";
  const quote = excerptOf(given.quote, funding);
  return quote === null ? NOT_QUOTED : { answer, id: company.id, quote };
}

function readSegment(given: unknown, { segments }: Landscape, funding: PlacedFunding): SegmentAnswer | string {
  if (!isObject(given)) return "没有回答";
  const { answer, primary, related } = given;
  const known = (id: unknown): id is string => segments.some((segment) => segment.id === id);
  if (answer !== "placed" && answer !== "outside" && answer !== "insufficient") return "答案不在规定的取值里";
  if (answer !== "placed" && primary) return "没有归类却写了主环节";
  if (answer === "insufficient") return { answer, primary: null, related: [], quote: null };
  if (answer === "placed" && !known(primary)) return "图谱里没有这个主环节";
  const quote = excerptOf(given.quote, funding);
  if (quote === null) return NOT_QUOTED;
  if (answer === "outside") return { answer, primary: null, related: [], quote };
  const others = (Array.isArray(related) ? related : []).filter(known).filter((id) => id !== primary);
  return { answer, primary: primary as string, related: [...new Set(others)], quote };
}

/**
 * What holds of a model's answer. Its two parts are checked apart: one that breaks a rule is dropped with the rule
 * named in `reason`, and the other stands. Nothing of an answer is kept that is not in the roster or in the report.
 */
export function readPlacement(content: string, landscape: Landscape, funding: PlacedFunding): Placement {
  const unsure: CompanyAnswer = { answer: "unsure", id: null, quote: null };
  let answer: Record<string, unknown>;
  try {
    answer = extractJson(content) as Record<string, unknown>;
  } catch {
    return { outcome: "invalid", company: unsure, segment: null, reason: "回答不是一个 JSON 对象" };
  }
  const company = readCompany(answer.company, landscape, funding);
  const segment = readSegment(answer.segment, landscape, funding);
  const broken = [typeof company === "string" && `公司：${company}`, typeof segment === "string" && `环节：${segment}`].filter(Boolean);
  const kept = {
    company: typeof company === "string" ? unsure : company,
    segment: typeof segment === "string" ? null : segment,
  };
  return { outcome: kept.segment || kept.company.answer === "same" ? "judged" : "invalid", ...kept, reason: broken.join("；") || null };
}
