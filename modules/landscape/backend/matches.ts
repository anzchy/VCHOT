// The one way to read a landscape's fundings and the listed companies they are confirmed for (ADR-0004). The fundings
// are the funding module's, read through the engine: its guard alone decides which count.
import { fundingRounds, type FundingRound } from "@aihot/backend/modules";
import { landscapeMatcher, type AddedAlias } from "./matching.ts";
import type { Landscape } from "./roster.ts";

/** A funding of a landscape. `match` is null while no listed company is confirmed for it. */
export interface LandscapeFunding extends FundingRound {
  match: { tier: "confirmed"; companyId: string } | null;
}

/**
 * Every counted funding of the landscape, newest first, each with what it is confirmed for now: worked out with each
 * read (names only, no model) from the fundings, the roster and the aliases as they are, and stored nowhere, so a
 * rebuild, a correction or a changed roster counts from the next read.
 */
export async function readLandscapeFundings(landscape: Landscape, { aliases = [], now = new Date() }: { aliases?: readonly AddedAlias[]; now?: Date } = {}): Promise<LandscapeFunding[]> {
  const { includes, match } = landscapeMatcher(landscape, aliases);
  return (await fundingRounds(now)).filter(includes).map((round) => {
    const companyId = match(round);
    return { ...round, match: companyId ? { tier: "confirmed", companyId } : null };
  });
}
