import { sql, type Tx } from "@aihot/backend/db";
import { enqueueOn } from "@aihot/backend/jobs/queue";
import { defineQueue, type EngineHooks } from "@aihot/backend/modules";
import { FUNDING, hasFundingInput, rebuildFundingRounds } from "./rounds.ts";

export const fundingRebuild = defineQueue<Record<string, never>>({
  name: "funding.rebuild",
  options: { policy: "short", retryLimit: 2, retryDelay: 60 },
  worker: { localConcurrency: 1, pollingIntervalSeconds: 2 },
  run: () => rebuildFundingRounds(undefined, { pendingOnly: true }),
});

export async function requestFundingRebuild(tx: Tx) {
  await tx`INSERT INTO funding_rebuild_state (requested) VALUES (1)
    ON CONFLICT (id) DO UPDATE SET requested = funding_rebuild_state.requested + 1`;
  try {
    await tx.savepoint((sp) => enqueueOn(fundingRebuild, {}, { singletonKey: fundingRebuild.name }, sp));
  } catch {
    // The dirty generation survives a queue outage with the publishing transaction.
    console.error("[funding.rebuild] could not enqueue");
  }
}

export const fundingArticlePublished: EngineHooks["articlePublished"] = async ({ before, after }, tx) => {
  if ([before, after].some((state) => state?.listed && state.category === FUNDING)) await requestFundingRebuild(tx);
};

export const fundingSourceRepublished: EngineHooks["sourceRepublished"] = ({ sourceId, previousCategories }) =>
  sql.begin(async (tx) => {
    if (previousCategories.includes(FUNDING) || await hasFundingInput(tx, sourceId)) await requestFundingRebuild(tx);
  });
