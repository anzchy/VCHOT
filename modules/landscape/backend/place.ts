// The model step of a landscape (issue #100, ADR-0004).
import type { FundingRound } from "@aihot/backend/modules";
import { extractJson } from "@aihot/backend/providers/llm";
import type { Landscape } from "./roster.ts";

/** What the step is told of a funding, and what its answer is checked against. */
export type PlacedFunding = Pick<FundingRound, "company" | "legal" | "title" | "summary">;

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
  outcome: "judged" | "invalid";
  company: CompanyAnswer;
  segment: SegmentAnswer | null;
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

export function readPlacement(content: string, _landscape: Landscape, funding: PlacedFunding): Placement {
  const { company, segment } = extractJson(content) as Pick<Placement, "company" | "segment">;
  const quote = excerptOf(segment?.quote, funding);
  return { outcome: "judged", company, segment: quote === null ? null : { ...segment, quote } as SegmentAnswer, reason: null };
}
