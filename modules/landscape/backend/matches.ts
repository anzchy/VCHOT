// The worker's table of a landscape's fundings and the listed companies they are confirmed for (ADR-0004), and the
// one way to read it. The fundings are the funding module's, read through the engine: its guard alone decides which
// count, and a row here holds only while they still have the report it is bound to.
import { sql, type Db } from "@aihot/backend/db";
import { fundingRounds, type FundingRound } from "@aihot/backend/modules";
import { landscapeMatcher, type AddedAlias, type RefusedAlias } from "./matching.ts";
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

/** The confirmed rows of one landscape, or of all, those no roster is left for included. */
const readConfirmed = (db: Db, slug?: string) => db<Confirmed[]>`
  SELECT landscape, article_id AS "articleId", revision, text_hash AS "textHash", company_id AS "companyId", company_name AS "companyName"
  FROM landscape_matches WHERE tier = 'confirmed' ${slug === undefined ? db`` : db`AND landscape = ${slug}`}`;

/**
 * Confirms every counted funding anew (names only, no model) and writes the rows that come out otherwise: a new or
 * revised report, another company after a correction, a roster change or an alias, and the rows nothing confirms any
 * more. An empty table is filled the same way.
 */
export async function refreshMatches(rosters: Landscape[], { aliases = [], now = new Date() }: { aliases?: readonly AddedAlias[]; now?: Date } = {}) {
  const rounds = await fundingRounds(now);
  const refusedAliases: RefusedAlias[] = [];
  const wanted = rosters.flatMap((landscape): Confirmed[] => {
    const { includes, match, refused } = landscapeMatcher(landscape, aliases);
    refusedAliases.push(...refused);
    return rounds.filter(includes).flatMap((round) => {
      const companyId = match(round);
      return companyId ? [{ ...bindingOf(landscape, round), companyId, companyName: round.company }] : [];
    });
  });
  return sql.begin(async (tx) => {
    const stored = new Map((await readConfirmed(tx)).map((row) => [keyOf(row), row]));
    const done = { added: 0, changed: 0, removed: 0, refusedAliases };
    for (const row of wanted) {
      const old = stored.get(keyOf(row));
      stored.delete(keyOf(row));
      if (old?.companyId === row.companyId && old.companyName === row.companyName) continue;
      await tx`INSERT INTO landscape_matches (landscape, article_id, revision, text_hash, tier, company_id, company_name)
        VALUES (${row.landscape}, ${row.articleId}, ${row.revision}, ${row.textHash}, 'confirmed', ${row.companyId}, ${row.companyName})
        ON CONFLICT (landscape, article_id, revision, text_hash) WHERE tier = 'confirmed'
        DO UPDATE SET company_id = excluded.company_id, company_name = excluded.company_name`;
      done[old ? "changed" : "added"]++;
    }
    for (const row of stored.values()) {
      await tx`DELETE FROM landscape_matches WHERE tier = 'confirmed' AND landscape = ${row.landscape}
        AND article_id = ${row.articleId} AND revision = ${row.revision} AND text_hash = ${row.textHash}`;
      done.removed++;
    }
    return done;
  });
}

/**
 * Every counted funding of the landscape, newest first, each with what it is confirmed for now. A match does not
 * outlive what it was made from while the refresh is still to come: the report's version and text, and the names and
 * legal names of the funding and the listed company, compared again here as the refresh compares them. Give it the
 * aliases the refresh is given. A match that only now holds waits for the refresh to write it.
 */
export async function readLandscapeFundings(landscape: Landscape, { aliases = [], now = new Date() }: { aliases?: readonly AddedAlias[]; now?: Date } = {}): Promise<LandscapeFunding[]> {
  const [rounds, rows] = await Promise.all([fundingRounds(now), readConfirmed(sql, landscape.slug)]);
  const confirmed = new Map(rows.map((row) => [keyOf(row), row]));
  const { includes, match } = landscapeMatcher(landscape, aliases);
  return rounds.filter(includes).map((round) => {
    const row = confirmed.get(keyOf(bindingOf(landscape, round)));
    return { ...round, match: row && match(round) === row.companyId ? { tier: "confirmed", companyId: row.companyId } : null };
  });
}
