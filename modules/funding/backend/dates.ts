// Financing disclosure dates (issue #69): which date a round is counted on, what each date rests on, and the
// conflicts that keep a round out of the count until an operator settles them. Pure: the rebuild supplies the
// reports and the operators' verdicts (date-reviews.ts).
import { addDays, beijingDate, beijingMidnight } from "@aihot/contracts/time";
import type { FundingDateConflict, FundingDatePrecision, FundingDates } from "../contract.ts";
import { companyAnchor, readLabel, type FundingReport } from "./merge.ts";

export type FundingDateVerdict = "pending" | "historical" | "corrected" | "current";

export interface FundingDateReview {
  verdict: FundingDateVerdict;
  evidence_url: string | null;
  /** YYYY, YYYY-MM or YYYY-MM-DD: its length is its precision. */
  evidence_on: string | null;
  /** Given on an earlier publication revision: it no longer describes the report, which is held until reviewed again. */
  stale: boolean;
}

export type ReviewedReport = FundingReport & { review: FundingDateReview | null };

/** A verdict on the report as it is now. */
const standing = (review: FundingDateReview | null) => review && !review.stale ? review : null;

/**
 * Across reports, with no dated evidence, a company's same labelled round counts as a reprint only once it is this
 * much older: a tail report beyond the 30-day merge window but within the year stays a new row (ADR-0003). It is
 * a heuristic for that cross-report suspicion only; a report's own dated announcement or an operator's dated
 * evidence conflicts however recent it is.
 */
const REPRINT_DAYS = 365;
/** A stated announcement this many days before its source's Beijing day is still the same news (time zones, overnight). */
const SAME_NEWS_DAYS = 1;

export const precisionOf = (on: string): FundingDatePrecision => on.length === 10 ? "day" : on.length === 7 ? "month" : "year";

/** The last calendar day a date of this precision can mean. */
function lastDay(on: string) {
  if (on.length === 10) return on;
  if (on.length === 4) return `${on}-12-31`;
  const [year, month] = on.split("-").map(Number);
  return new Date(Date.UTC(year!, month!, 0)).toISOString().slice(0, 10);
}

const SENTENCE = /[。；;！!？?\n]+/;
const CLAUSE = /[，,]+/;
const DATE = /((?:19|20)\d{2})\s*(?:年\s*(?:(\d{1,2})\s*月\s*(?:(\d{1,2})\s*[日号])?)?|-(\d{1,2})-(\d{1,2})(?!\d))/g;
// This round's financing, completed or announced: the verb opens the match, the financing object closes it.
const FINANCING = /(?:完成|获得|获|宣布|官宣|披露|公布|斩获|拿下)[^，,。]*?(?:融资|轮)/;
const ANNOUNCED = /^(?:宣布|官宣|披露|公布)/;
// Only adverbs may stand between the date and the verb: anything else (启动的项目, 推出首款产品) is what the date dates.
const DATE_TO_VERB = /^\s*(?:[日号])?\s*(?:已经|已|正式|成功|顺利|对外|再次)*\s*$/;
// A clause that is nothing but the time of the next one: 「2016年3月，某公司完成C轮融资」.
const TIME_ONLY = new RegExp(String.raw`^\s*(?:[在于]\s*)?${DATE.source}\s*[日号]?\s*$`);
// Founding, earlier rounds and look-backs date something else.
const OTHER_TIME = /成立|创立|创办|此前|先前|早前|之前|上一轮|前一轮|曾|累计|迄今|至今|截至|以来|营收|收入|早在|回顾/;

/** A calendar date as precise as the text, or null when the text names no real day or month. */
function calendarDate(match: RegExpExecArray): string | null {
  const [, year, month = match[4], day = match[5]] = match;
  const m = month === undefined ? undefined : Number(month);
  if (m !== undefined && (m < 1 || m > 12)) return null;
  const on = [year, month?.padStart(2, "0"), month && day ? day.padStart(2, "0") : undefined].filter(Boolean).join("-");
  if (on.length === 10) {
    const date = new Date(`${on}T00:00:00Z`);
    if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== on) return null;
  }
  return on;
}

type Stated = { on: string; precision: FundingDatePrecision; kind: "disclosed" | "completed" };

// What may stand between a clause's subject and its date: 「海山科技已于」「于」.
const SUBJECT_TAIL = /(?:已经|已|曾经|于|在|正式|成功|顺利|对外|再次|近日|日前|\s)+$/;
// A subject that names no one: it refers back to whoever the sentence is about.
const BACK_REFERENCE = /^(?:该公司|公司|其|该企业)?$/;
// The same deal referred back to and dated as disclosed: 「该轮于2023年5月1日首次披露」.
const DEAL_REFERENCE = /^\s*(?:该|本|此|这)(?:轮|笔|次)(?:融资|交易)?\s*(?:已经|已|于|在)*\s*$/;
const DATE_TO_DISCLOSURE = /^\s*(?:[日号])?\s*(?:首次|首度|正式|对外|才)*\s*(?:披露|公布|宣布|官宣)/;
// A clause that only goes on about the deal just reported: its terms (本轮由…领投), its money (资金将用于…) or what
// the company says. 「该轮」 after it still means that deal.
const DEAL_DETAIL = /^\s*(?:(?:该|本|此|这)(?:轮|笔|次)|(?:所募|募集)?资金|该公司)/;

/**
 * The financing date a report's own words give for this round of this company (原文可证), or null. Only a date that
 * dates this company's financing counts:
 * - in the clause that completes or announces a financing with this round's label (or none when the round has none),
 *   right before the verb with nothing but adverbs between, or alone as the clause before it;
 * - whose subject is this company by the merge's own name comparison, or names no one while the sentence is plainly
 *   about this company (its nearest preceding clause starts with the company's name);
 * - or in a later clause of the same sentence that refers back to such a deal and dates its disclosure
 *   (「该轮于2023年5月1日首次披露」), when that deal is the nearest one: only clauses that go on about it (its
 *   terms, its money, the company's words) may stand between; another company, another round, a look-back, a
 *   date of something else or a clause that cannot be tied to the deal ends the reference.
 * Another company's round, a project, a product, the industry, the founding or an earlier round gives no date, nor
 * does a subject that cannot be tied to the company. A date that is not on the calendar makes the statement
 * unreadable rather than coarser. `disclosed` dates an announcement (宣布, 官宣, 披露, 公布) and outranks
 * `completed`, which dates the deal and may well precede its first disclosure.
 */
export function statedFinancingDate(title: string, summary: string, roundKey: string, company: string, aliases: Iterable<string> = []): Stated | null {
  const names = new Set([...companyAnchor(company, summary).names, ...aliases]);
  const keyOf = (text: string) => text.toLowerCase().replace(/\s+/g, "");
  const isCompany = (subject: string) => [...companyAnchor(subject, "").names].some((name) => names.has(name));
  const opensWithCompany = (clause: string) => [...names].some((name) => keyOf(clause).startsWith(name));
  const found: Stated[] = [];
  for (const sentence of `${title}。${summary}`.normalize("NFKC").split(SENTENCE)) {
    const clauses = sentence.split(CLAUSE);
    // Whether the nearest deal this sentence speaks of is this company's round, which 「该轮」 may then refer to.
    let ownDeal = false;
    const owned = (subject: string, i: number) => {
      const bare = subject.replace(SUBJECT_TAIL, "").trim();
      if (!BACK_REFERENCE.test(bare)) return isCompany(bare);
      const previous = clauses.slice(0, i).reverse().find((clause) => !TIME_ONLY.test(clause));
      return previous !== undefined && opensWithCompany(previous);
    };
    for (const [i, clause] of clauses.entries()) {
      const verb = FINANCING.exec(clause);
      if (!verb) {
        const date = [...clause.matchAll(DATE)][0];
        if (date && DEAL_REFERENCE.test(clause.slice(0, date.index)) && DATE_TO_DISCLOSURE.test(clause.slice(date.index + date[0].length))) {
          if (!ownDeal) continue;
          const on = calendarDate(date);
          if (!on) return null;
          found.push({ on, precision: precisionOf(on), kind: "disclosed" });
        } else {
          ownDeal &&= !date && !OTHER_TIME.test(clause) && (DEAL_DETAIL.test(clause) || opensWithCompany(clause));
        }
        continue;
      }
      // Any other deal is now the nearest one, until this clause proves to be this company's round.
      ownDeal = false;
      if (OTHER_TIME.test(clause) || readLabel(clause, "").key !== roundKey) continue;
      const kind = ANNOUNCED.test(verb[0]) ? "disclosed" : "completed";
      const before = clause.slice(0, verb.index);
      const inClause = [...before.matchAll(DATE)].at(-1);
      let match: RegExpExecArray | undefined;
      let subject = before;
      if (inClause && DATE_TO_VERB.test(before.slice(inClause.index + inClause[0].length))) {
        match = inClause;
        subject = before.slice(0, inClause.index);
      } else if (!inClause && i > 0) {
        const lead = clauses[i - 1]!;
        const time = [...lead.matchAll(DATE)];
        if (time.length === 1 && TIME_ONLY.test(lead) && !OTHER_TIME.test(lead)) match = time[0];
        else if (/^\s*(?:此前|先前|早前|之前|曾经|早在|回顾)/.test(lead)) continue;
      }
      if (!owned(subject, i)) continue;
      ownDeal = true;
      if (!match) continue;
      const on = calendarDate(match);
      if (!on) return null;
      found.push({ on, precision: precisionOf(on), kind });
    }
  }
  const earliest = (kind: Stated["kind"]) => found.filter((date) => date.kind === kind).sort((a, b) => (a.on < b.on ? -1 : a.on > b.on ? 1 : 0))[0];
  return earliest("disclosed") ?? found.find((date) => date.kind === "completed") ?? null;
}

/**
 * The report the merge orders and dates: an operator's day-precise correction replaces its source date, shown as a
 * day only. Null when the operator found it repeats an earlier disclosure; it then stays in the feed, out of the
 * table. A verdict given on an earlier revision does neither.
 */
export function effectiveReport(report: ReviewedReport): FundingReport | null {
  const review = standing(report.review);
  if (review?.verdict === "historical") return null;
  if (review?.verdict === "corrected" && review.evidence_on?.length === 10) {
    return { ...report, published_at: beijingMidnight(review.evidence_on), date_only: true };
  }
  return report;
}

/**
 * What makes one report's date doubtful, unless an operator has settled it on this revision: an explicit earlier
 * announcement in its own words (a completion date alone is not one), an operator's hold or earlier evidence, or a
 * verdict the report has since been revised away from.
 */
export function reportConflicts(report: ReviewedReport, roundKey: string, company: string, aliases: Iterable<string> = []): FundingDateConflict[] {
  const { review } = report;
  if (review && !review.stale && review.verdict !== "pending") return [];
  const sourceDay = beijingDate(report.published_at);
  const conflicts: FundingDateConflict[] = [];
  if (review?.stale) conflicts.push({ reason: "review_stale", articleId: report.article_id, verdict: review.verdict });
  else if (review) {
    const on = review.evidence_on;
    conflicts.push(on && review.evidence_url && lastDay(on) < sourceDay
      ? { reason: "evidence_earlier", articleId: report.article_id, on, precision: precisionOf(on), url: review.evidence_url }
      : { reason: "operator", articleId: report.article_id });
  }
  const stated = statedFinancingDate(report.title, report.summary ?? "", roundKey, company, aliases);
  if (stated?.kind === "disclosed" && lastDay(stated.on) < addDays(sourceDay, -SAME_NEWS_DAYS)) {
    conflicts.push({ reason: "stated_earlier", articleId: report.article_id, on: stated.on, precision: stated.precision });
  }
  return conflicts;
}

interface DatedRound {
  companyKey: string;
  company: string;
  /** Every name the members give the issuer (issue #70): a member's own date counts under any of them. */
  identity: { names: readonly string[] };
  mergeKey: string;
  day: string;
  main: FundingReport;
  members: FundingReport[];
}

/**
 * Every date of a round, its status, and the reports outside it that it cites. A round is held for review (`pending`)
 * while any member's date conflicts, or while it repeats a labelled round the same company disclosed more than
 * REPRINT_DAYS earlier; it is then not counted, and shown apart so that nothing is silently lost.
 */
export function roundDates(round: DatedRound, rounds: readonly DatedRound[], reviewed: ReadonlyMap<string, ReviewedReport>): { status: "current" | "pending"; dates: FundingDates; evidence: FundingReport[] } {
  const source = reviewed.get(round.main.article_id)!;
  const conflicts = round.members.flatMap((member) => reportConflicts(reviewed.get(member.article_id)!, round.mergeKey, round.company, round.identity.names));
  const earlier = round.mergeKey === "未标注" ? undefined
    : rounds.find((other) => other !== round && other.companyKey === round.companyKey && other.mergeKey === round.mergeKey
      && lastDay(other.day) < addDays(round.day, -REPRINT_DAYS));
  const mainReview = standing(source.review)?.verdict;
  const evidence: FundingReport[] = [];
  if (earlier && (!mainReview || mainReview === "pending")) {
    conflicts.push({ reason: "same_round_earlier", articleId: round.main.article_id, earlierArticleId: earlier.main.article_id, earlierOn: earlier.day });
    evidence.push(earlier.main);
  }
  const stated = round.members
    .map((member) => ({ member, date: statedFinancingDate(member.title, member.summary ?? "", round.mergeKey, round.company, round.identity.names) }))
    .filter(({ date }) => date)
    .sort((a, b) => (a.date!.on < b.date!.on ? -1 : a.date!.on > b.date!.on ? 1 : 0))[0];
  const corrected = mainReview === "corrected" && round.main.date_only && round.main.published_at.getTime() !== source.published_at.getTime();
  return {
    status: conflicts.length ? "pending" : "current",
    evidence,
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
