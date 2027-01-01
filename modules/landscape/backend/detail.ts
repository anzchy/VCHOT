// A landscape as its readers get it (ADR-0004): the roster's segments and companies, with the fundings confirmed for
// each now. The fundings and which of them count are the funding module's, whose read has the publication layer's scope.
import type { LandscapeCompany, LandscapeDetail } from "../contract.ts";
import { readLandscapeFundings } from "./matches.ts";
import type { Landscape } from "./roster.ts";

export async function readLandscapeDetail(landscape: Landscape, now = new Date()): Promise<LandscapeDetail> {
  const fundings = await readLandscapeFundings(landscape, { now });
  const companies = landscape.companies.map(({ id, shortName, fullName, aliases, primary, related, pending, vertical, reviewedOn }): LandscapeCompany => ({
    id, shortName, fullName, aliases, primary, related, pending: pending ?? false, vertical: vertical ?? false, reviewedOn: reviewedOn ?? null,
    fundings: fundings.flatMap(({ match, roundLabel, disclosedOn, url }) => match?.companyId === id ? [{ tier: match.tier, roundLabel, disclosedOn, url }] : []),
  }));
  const count = (counted: LandscapeCompany[]) => ({ companies: counted.length, confirmed: counted.reduce((sum, company) => sum + company.fundings.length, 0) });
  return {
    slug: landscape.slug, name: landscape.name, asOf: landscape.version,
    totals: count(companies),
    segments: landscape.segments.map((segment) => ({ ...segment, ...count(companies.filter(({ primary }) => primary === segment.id)) })),
    companies,
  };
}
