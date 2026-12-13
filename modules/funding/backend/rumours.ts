import { addDays } from "@aihot/contracts/time";
import { companyAnchor, fundingReportSubject, matchingCompanyKeys, mergeFundingReports, orderedFundingReports, readLabel, type FundingReport } from "./merge.ts";

interface Rumour {
  day: string;
  main: FundingReport;
  members: FundingReport[];
  companyKey: string;
  mergeKey: string;
  confirmationArticleId: string | null;
}

type ConfirmedRound = ReturnType<typeof mergeFundingReports>["rounds"][number];

// Provisional and uncalibrated. Cross-month history is needed to calibrate this limit.
const CONFIRMATION_DAYS = 60;

function confirmedAnchors(rounds: readonly ConfirmedRound[]) {
  const anchors = new Map<string, ReturnType<typeof companyAnchor>>();
  for (const round of rounds) {
    // A row an operator regrouped (#72) is keyed by its group; it is still a row of its own issuer.
    if (round.companyKey !== round.main.article_id && !round.companyKey.startsWith("operator:")) continue;
    // Every name the round's members give its issuer (issue #70), not only the main report's.
    const candidate = { names: new Set(round.identity.names), legal: round.identity.legal };
    // An ambiguous round also has its own key, but already matches existing anchors.
    if (matchingCompanyKeys(anchors, candidate).length === 0) anchors.set(round.companyKey, candidate);
  }
  return anchors;
}

function isLater(round: ConfirmedRound, day: string, report: FundingReport) {
  if (round.day !== day) return round.day > day;
  // Date-only sources do not establish ordering within a Beijing day.
  return !round.main.date_only && !report.date_only && round.main.published_at > report.published_at;
}

function conflicts(left: string, right: string) {
  return left !== "未标注" && right !== "未标注" && left !== right;
}

/** Keep first disclosure and every supporting article. The window folds their current publisher names. */
export function mergeFundingRumours(input: readonly FundingReport[], rounds: readonly ConfirmedRound[]): Rumour[] {
  const rumours: Rumour[] = [];
  const confirmed = confirmedAnchors(rounds);
  let currentDay = "";
  const anchors = new Map<string, ReturnType<typeof companyAnchor>>();
  for (const { report, day } of orderedFundingReports(input)) {
    const { company, reason } = fundingReportSubject(report);
    if (reason !== "传闻") continue;
    if (day !== currentDay) {
      currentDay = day;
      anchors.clear();
    }
    const candidate = companyAnchor(company, report.summary ?? "");
    const matches = matchingCompanyKeys(anchors, candidate);
    const companyKey = matches.length === 1 ? matches[0]! : report.article_id;
    if (matches.length === 0 && candidate.names.size) anchors.set(companyKey, candidate);
    const { key: mergeKey } = readLabel(report.title, report.summary ?? "", company ?? undefined, true, day);
    const existing = rumours.find((rumour) =>
      rumour.day === day && rumour.companyKey === companyKey && rumour.mergeKey === mergeKey);
    if (existing) existing.members.push(report);
    else {
      const keys = matchingCompanyKeys(confirmed, candidate);
      const cutoff = addDays(day, CONFIRMATION_DAYS);
      const first = keys.length === 1 ? rounds.find((round) =>
        round.companyKey === keys[0] && isLater(round, day, report) && round.day <= cutoff) : undefined;
      rumours.push({
        day, main: report, members: [report], companyKey, mergeKey,
        confirmationArticleId: first && !conflicts(mergeKey, first.mergeKey) ? first.main.article_id : null,
      });
    }
  }
  return rumours;
}
