// Which company of a landscape a funding is confirmed for (ADR-0004): by the names both are compared on
// (contracts/company-names.ts), without a model. A parent's fundings are not its subsidiary's, nor the reverse:
// neither has the other's name.
import type { FundingRound } from "@aihot/backend/modules";
import { companyLegal, companyNames, type Landscape, type RosterCompany } from "./roster.ts";

/** Matches fundings to the landscape's companies, each by its id; null when none, or more than one, can be meant. */
export function landscapeMatcher({ companies, sectors }: Landscape) {
  const named = new Map<string, RosterCompany>();
  for (const company of companies) for (const name of companyNames(company)) named.set(name, company);
  return {
    /** Whether the funding belongs to the landscape, by its sectors. */
    includes: (funding: Pick<FundingRound, "sectors">) => funding.sectors.some((sector) => sectors.includes(sector)),
    match({ names, legal }: Pick<FundingRound, "names" | "legal">): string | null {
      const candidates = new Set<string>();
      for (const name of names) {
        const company = named.get(name);
        if (!company) continue;
        // Different legal names make two companies, whatever short name they share.
        const listed = companyLegal(company);
        if (!legal || !listed || legal === listed) candidates.add(company.id);
      }
      return candidates.size === 1 ? [...candidates][0]! : null;
    },
  };
}
