// Submit the first rebuild to the worker with --enqueue, or rebuild the derived table immediately.
import { parseArgs } from "node:util";
import { closeDb } from "@aihot/backend/db";
import { stopBoss } from "@aihot/backend/jobs/queue";
import { installModules } from "@aihot/backend/modules";
import { SERVER_MODULES } from "@aihot/site/modules/server";
import { enqueueFundingRebuild } from "../backend/rebuild-job.ts";
import { rebuildFundingRounds } from "../backend/rounds.ts";

// The modules that act on a rebuild (EngineHooks.fundingRebuilt) hear of this one too.
installModules(SERVER_MODULES);
const { values } = parseArgs({ options: { enqueue: { type: "boolean" } } });
try {
  if (values.enqueue) {
    if (!await enqueueFundingRebuild()) throw new Error("Funding rebuild could not be queued. The request was saved.");
    console.log("funding rebuild requested");
  } else {
    const { rows, skipped } = await rebuildFundingRounds();
    console.log(`funding table rebuilt: ${rows} rows, skipped ${JSON.stringify(skipped)}`);
  }
} finally {
  await stopBoss();
  await closeDb();
}
