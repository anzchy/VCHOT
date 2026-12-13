// Financing disclosure dates (issue #69): which date a round is counted on, what each date rests on, and the
// conflicts that keep a round out of the count until an operator settles them. Pure: the rebuild supplies the
// reports and the operators' verdicts (date-reviews.ts).
import { addDays, beijingDate, beijingMidnight } from "@aihot/contracts/time";
import type { FundingDateConflict, FundingDatePrecision, FundingDates } from "../contract.ts";
import { readLabel, type FundingReport } from "./merge.ts";

export type FundingDateVerdict = "pending" | "historical" | "corrected" | "current";

export interface FundingDateReview {
  verdict: FundingDateVerdict;
  evidence_url: string | null;
  /** YYYY, YYYY-MM or YYYY-MM-DD: its length is its precision. */
  evidence_on: string | null;
}

export type ReviewedReport = FundingReport & { review: FundingDateReview | null };

/**
 * A date this much older than the source date describes an earlier disclosure, not a late one: a completion first
 * disclosed months later, or a tail report beyond the 30-day merge window, stays current (ADR-0003).
 */
const HISTORICAL_DAYS = 365;

export const precisionOf = (on: string): FundingDatePrecision => on.length === 10 ? "day" : on.length === 7 ? "month" : "year";

/** The last calendar day a date of this precision can mean. */
function lastDay(on: string) {
  if (on.length === 10) return on;
  if (on.length === 4) return `${on}-12-31`;
  const [year, month] = on.split("-").map(Number);
  return new Date(Date.UTC(year!, month!, 0)).toISOString().slice(0, 10);
}

/** Whether a date is wholly more than a year before the source's Beijing day. */
const historicalAgainst = (on: string, sourceDay: string) => lastDay(on) < addDays(sourceDay, -HISTORICAL_DAYS);

const SENTENCE = /[。；;！!？?\n]+/;
const DATE = /((?:19|20)\d{2})\s*(?:年\s*(?:(\d{1,2})\s*月\s*(?:(\d{1,2})\s*[日号])?)?|-(\d{2})-(\d{2}))/;
// The completed financing the sentence reports, in this order.
const COMPLETED = /(?:完成|获得|获|宣布|官宣|斩获|拿下)[^，,。]*?(?:融资|轮)/;
// Founding, earlier rounds and look-backs date something else.
const OTHER_TIME = /成立|创立|创办|此前|先前|早前|之前|上一轮|前一轮|曾|累计|迄今|至今|截至|以来|营收|收入/;

/**
 * The financing date a report's own words give for this round (原文可证): the first title or summary sentence that
 * dates a completed financing with this round's label, or with no label when the round has none. Founding years,
 * earlier rounds, look-backs and other rounds' dates are not read.
 */
export function statedFinancingDate(title: string, summary: string, roundKey: string): { on: string; precision: FundingDatePrecision } | null {
  for (const sentence of `${title}。${summary}`.normalize("NFKC").split(SENTENCE)) {
    const date = DATE.exec(sentence);
    if (!date || !COMPLETED.test(sentence) || OTHER_TIME.test(sentence)) continue;
    if (readLabel(sentence, "").key !== roundKey) continue;
    const [, year, month = date[4], day = date[5]] = date;
    const on = [year, month?.padStart(2, "0"), month && day ? day.padStart(2, "0") : undefined].filter(Boolean).join("-");
    return { on, precision: precisionOf(on) };
  }
  return null;
}

/**
 * The report the merge orders and dates: an operator's day-precise correction replaces its source date, shown as a
 * day only. Null when the operator found it repeats an earlier disclosure; it then stays in the feed, out of the table.
 */
export function effectiveReport(report: ReviewedReport): FundingReport | null {
  const { review } = report;
  if (review?.verdict === "historical") return null;
  if (review?.verdict === "corrected" && review.evidence_on?.length === 10) {
    return { ...report, published_at: beijingMidnight(review.evidence_on), date_only: true };
  }
  return report;
}

/** What makes one report's date doubtful, unless an operator has already settled it. */
export function reportConflicts(report: ReviewedReport, roundKey: string): FundingDateConflict[] {
  const { review } = report;
  if (review && review.verdict !== "pending") return [];
  const sourceDay = beijingDate(report.published_at);
  const conflicts: FundingDateConflict[] = [];
  if (review) {
    const on = review.evidence_on;
    conflicts.push(on && review.evidence_url && lastDay(on) < sourceDay
      ? { reason: "evidence_earlier", articleId: report.article_id, on, precision: precisionOf(on), url: review.evidence_url }
      : { reason: "operator", articleId: report.article_id });
  }
  const stated = statedFinancingDate(report.title, report.summary ?? "", roundKey);
  if (stated && historicalAgainst(stated.on, sourceDay)) conflicts.push({ reason: "stated_earlier", articleId: report.article_id, ...stated });
  return conflicts;
}

interface DatedRound {
  companyKey: string;
  mergeKey: string;
  day: string;
  main: FundingReport;
  members: FundingReport[];
}

/**
 * Every date of a round and its status. A round is held for review (`pending`) while any member's date conflicts,
 * or while it repeats a labelled round the same company disclosed more than a year earlier; it is then not counted,
 * and shown apart so that nothing is silently lost. A tail report within the year stays a new row (ADR-0003).
 */
export function roundDates(round: DatedRound, rounds: readonly DatedRound[], reviewed: ReadonlyMap<string, ReviewedReport>): { status: "current" | "pending"; dates: FundingDates } {
  const source = reviewed.get(round.main.article_id)!;
  const conflicts = round.members.flatMap((member) => reportConflicts(reviewed.get(member.article_id)!, round.mergeKey));
  const earlier = round.mergeKey === "未标注" ? undefined
    : rounds.find((other) => other !== round && other.companyKey === round.companyKey && other.mergeKey === round.mergeKey
      && historicalAgainst(other.day, round.day));
  const mainReview = source.review?.verdict;
  if (earlier && (!mainReview || mainReview === "pending")) {
    conflicts.push({ reason: "same_round_earlier", articleId: round.main.article_id, earlierArticleId: earlier.main.article_id, earlierOn: earlier.day });
  }
  const stated = round.members
    .map((member) => ({ member, date: statedFinancingDate(member.title, member.summary ?? "", round.mergeKey) }))
    .filter(({ date }) => date)
    .sort((a, b) => (a.date!.on < b.date!.on ? -1 : a.date!.on > b.date!.on ? 1 : 0))[0];
  const corrected = mainReview === "corrected" && round.main.date_only && round.main.published_at.getTime() !== source.published_at.getTime();
  return {
    status: conflicts.length ? "pending" : "current",
    dates: {
      discoveredAt: source.discovered_at.toISOString(),
      sourcePublishedAt: source.published_at.toISOString(),
      sourcePrecision: source.date_only ? "day" : "minute",
      stated: stated ? { ...stated.date!, articleId: stated.member.article_id } : null,
      firstCredible: { on: round.day, precision: round.main.date_only ? "day" : "minute", basis: corrected ? "evidence" : "source", articleId: round.main.article_id },
      conflicts,
    },
  };
}
