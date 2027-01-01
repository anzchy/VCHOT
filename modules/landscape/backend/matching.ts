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

export interface RefusedAlias extends AddedAlias {
  reason: string;
}

/** Matches fundings to the landscape's companies, each by its id; null when none, or more than one, can be meant. */
export function landscapeMatcher({ slug, companies, sectors }: Landscape, aliases: readonly AddedAlias[] = []) {
  const named = new Map<string, RosterCompany>();
  for (const company of companies) for (const name of companyNames(company)) named.set(name, company);
  const added = aliases.filter(({ landscape }) => landscape === slug).map((given) => ({
    ...given, company: companies.find(({ id }) => id === given.companyId), names: namesOf(given.alias, ""),
  }));
  const accepted: typeof added = [];
  const refused: RefusedAlias[] = [];
  for (const one of added) {
    // Two companies given one alias lose it both: nothing says whose it is.
    const other = one.names.map((name) => named.get(name)?.id).find((id) => id && id !== one.companyId)
      ?? added.find(({ company, companyId, names }) => company && companyId !== one.companyId && names.some((name) => one.names.includes(name)))?.companyId;
    const reason = !one.company ? "no such company in the roster" : !one.names.length ? "no funding can be matched on it" : other && `also a name of ${other}`;
    if (reason) refused.push({ landscape: slug, companyId: one.companyId, alias: one.alias, reason });
    else accepted.push(one);
  }
  for (const { company, names } of accepted) for (const name of names) named.set(name, company!);
  return {
    /** The added aliases that are not used, for whoever added them. */
    refused,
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
