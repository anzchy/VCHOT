// Which company of a landscape a funding is confirmed for (ADR-0004): by the names both are compared on
// (contracts/company-names.ts), without a model.
import type { FundingRound } from "@aihot/backend/modules";
import { companyLegal, companyNames, type Landscape, type RosterCompany } from "./roster.ts";

/** Matches fundings to the landscape's companies, each by its id; null when none is confirmed. */
export function landscapeMatcher({ companies }: Landscape) {
  const named = new Map<string, RosterCompany>();
  for (const company of companies) for (const name of companyNames(company)) named.set(name, company);
  return {
    match({ names, legal }: Pick<FundingRound, "names" | "legal" | "sectors">): string | null {
      for (const name of names) {
        const company = named.get(name);
        // Different legal names make two companies, whatever short name they share.
        const listed = company && companyLegal(company);
        if (company && !(legal && listed && legal !== listed)) return company.id;
      }
      return null;
    },
  };
}
