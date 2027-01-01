// The worker's table of a landscape's fundings and the listed companies they are confirmed for (ADR-0004), and the
// one way to read it. The fundings are the funding module's, read through the engine: its guard alone decides which
// count, and a row here holds only while they still have the report it is bound to.
import { sql } from "@aihot/backend/db";
import { fundingRounds, type FundingRound } from "@aihot/backend/modules";
import { landscapeMatcher } from "./matching.ts";
import type { Landscape } from "./roster.ts";

/** A funding of a landscape. `match` is null while no listed company is confirmed for it. */
export interface LandscapeFunding extends FundingRound {
  match: { tier: "confirmed"; companyId: string } | null;
}

interface Confirmed {
  landscape: string;
  articleId: string;
  revision: number;
  textHash: string;
  companyId: string;
  companyName: string;
}

type Binding = Pick<Confirmed, "landscape" | "articleId" | "revision" | "textHash">;
const keyOf = ({ landscape, articleId, revision, textHash }: Binding) => JSON.stringify([landscape, articleId, revision, textHash]);
const bindingOf = ({ slug }: Landscape, { primaryArticleId, revision, textHash }: FundingRound): Binding =>
  ({ landscape: slug, articleId: primaryArticleId, revision, textHash });

const readConfirmed = () => sql<Confirmed[]>`
  SELECT landscape, article_id AS "articleId", revision, text_hash AS "textHash", company_id AS "companyId", company_name AS "companyName"
  FROM landscape_matches WHERE tier = 'confirmed'`;

export async function refreshMatches(rosters: Landscape[], { now = new Date() }: { now?: Date } = {}) {
  const rounds = await fundingRounds(now);
  const wanted = rosters.flatMap((landscape): Confirmed[] => {
    const { includes, match } = landscapeMatcher(landscape);
    return rounds.filter(includes).flatMap((round) => {
      const companyId = match(round);
      return companyId ? [{ ...bindingOf(landscape, round), companyId, companyName: round.company }] : [];
    });
  });
  for (const row of wanted) {
    await sql`INSERT INTO landscape_matches (landscape, article_id, revision, text_hash, tier, company_id, company_name)
      VALUES (${row.landscape}, ${row.articleId}, ${row.revision}, ${row.textHash}, 'confirmed', ${row.companyId}, ${row.companyName})`;
  }
  return { added: wanted.length, changed: 0, removed: 0 };
}

/** Every counted funding of the landscape, newest first, each with what it is confirmed for now. */
export async function readLandscapeFundings(landscape: Landscape, now = new Date()): Promise<LandscapeFunding[]> {
  const [rounds, rows] = await Promise.all([fundingRounds(now), readConfirmed()]);
  const confirmed = new Map(rows.map((row) => [keyOf(row), row]));
  return rounds.filter(landscapeMatcher(landscape).includes).map((round) => {
    const row = confirmed.get(keyOf(bindingOf(landscape, round)));
    return { ...round, match: row ? { tier: "confirmed", companyId: row.companyId } : null };
  });
}
