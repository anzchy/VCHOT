import { fundingReportSubject, matchingCompanyKeys, namesOf, orderedFundingReports, readLabel, type FundingReport } from "./merge.ts";

interface Rumour {
  day: string;
  main: FundingReport;
  members: FundingReport[];
  companyKey: string;
  mergeKey: string;
}

/** Keep first disclosure and every supporting article. The window folds their current publisher names. */
export function mergeFundingRumours(input: readonly FundingReport[]): Rumour[] {
  const rumours: Rumour[] = [];
  let currentDay = "";
  const anchors = new Map<string, Set<string>>();
  for (const { report, day } of orderedFundingReports(input)) {
    const { company, reason } = fundingReportSubject(report);
    if (reason !== "传闻") continue;
    if (day !== currentDay) {
      currentDay = day;
      anchors.clear();
    }
    const names = company ? namesOf(company, report.summary ?? "") : [];
    const matches = matchingCompanyKeys(anchors, names);
    const companyKey = matches.length === 1 ? matches[0]! : report.article_id;
    if (matches.length === 0 && names.length) anchors.set(companyKey, new Set(names));
    const { key: mergeKey } = readLabel(report.title, report.summary ?? "");
    const existing = rumours.find((rumour) =>
      rumour.day === day && rumour.companyKey === companyKey && rumour.mergeKey === mergeKey);
    if (existing) existing.members.push(report);
    else rumours.push({ day, main: report, members: [report], companyKey, mergeKey });
  }
  return rumours;
}
