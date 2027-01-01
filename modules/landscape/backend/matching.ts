// Which company of a landscape a funding is confirmed for (ADR-0004): by the names both are compared on
// (contracts/company-names.ts), without a model. A parent's fundings are not its subsidiary's, nor the reverse:
// neither has the other's name.
import { namesOf } from "@aihot/contracts/company-names";
import type { FundingRound } from "@aihot/backend/modules";
import { companyLegal, companyNames, type Landscape, type RosterCompany } from "./roster.ts";

/** One more name an operator gave a listed company, in one landscape. */
export interface AddedAlias {
  landscape: string;
  companyId: string;
  alias: string;
}

/** Matches fundings to the landscape's companies, each by its id; null when none, or more than one, can be meant. */
export function landscapeMatcher({ slug, companies, sectors }: Landscape, aliases: readonly AddedAlias[] = []) {
  const named = new Map<string, RosterCompany>();
  for (const company of companies) for (const name of companyNames(company)) named.set(name, company);
  for (const { companyId, alias } of aliases.filter(({ landscape }) => landscape === slug)) {
    const company = companies.find(({ id }) => id === companyId);
    if (company) for (const name of namesOf(alias, "")) named.set(name, company);
  }
  return {
    refused: [] as Array<{ companyId: string; alias: string; reason: string }>,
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
