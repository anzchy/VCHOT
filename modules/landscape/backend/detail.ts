// A landscape as its readers get it (ADR-0004): the roster's segments and companies, with the fundings confirmed for
// each now. The fundings and which of them count are the funding module's, whose read has the publication layer's scope.
import { addDays, addMonths, beijingDate } from "@aihot/contracts/time";
import type { LandscapeCompany, LandscapeDetail } from "../contract.ts";
import { readLandscapeFundings } from "./matches.ts";
import type { Landscape } from "./roster.ts";

/** The Beijing days whose fundings are shown, today among them. */
const WINDOW_DAYS = 30;
/** How long a company's review holds (docs/landscape-plan.md: each quarter). */
const REVIEW_MONTHS = 3;

export async function readLandscapeDetail(landscape: Landscape, now = new Date()): Promise<LandscapeDetail> {
  const today = beijingDate(now);
  const window = { start: addDays(today, 1 - WINDOW_DAYS), end: today };
  const fundings = (await readLandscapeFundings(landscape, { now })).filter(({ disclosedOn }) => disclosedOn >= window.start && disclosedOn <= window.end);
  const companies = landscape.companies.map(({ id, shortName, fullName, aliases, primary, related, pending, vertical, reviewedOn }): LandscapeCompany => ({
    id, shortName, fullName, aliases, primary, related, pending: pending ?? false, vertical: vertical ?? false, reviewedOn: reviewedOn ?? null,
    fundings: fundings.flatMap(({ match, roundLabel, disclosedOn, url }) => match?.companyId === id ? [{ tier: match.tier, roundLabel, disclosedOn, url }] : []),
  }));
  const count = (counted: LandscapeCompany[]) => ({ companies: counted.length, confirmed: counted.reduce((sum, company) => sum + company.fundings.length, 0) });
  return {
    slug: landscape.slug, name: landscape.name, asOf: landscape.version, window,
    overdue: companies.filter(({ reviewedOn }) => reviewedOn && addMonths(reviewedOn, REVIEW_MONTHS) < today).length,
    totals: count(companies),
    segments: landscape.segments.map((segment) => ({ ...segment, ...count(companies.filter(({ primary }) => primary === segment.id)) })),
    companies,
  };
}
