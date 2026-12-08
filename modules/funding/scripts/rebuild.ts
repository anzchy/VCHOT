// Rebuilds the funding table by hand: npm run rebuild -w @aihot/funding. The first run fills it from every
// public funding article. Automatic triggers come with issue #20.
import { closeDb } from "@aihot/backend/db";
import { rebuildFundingRounds } from "../backend/rounds.ts";

try {
  const { rows, skipped } = await rebuildFundingRounds();
  console.log(`funding table rebuilt: ${rows} rows, skipped ${JSON.stringify(skipped)}`);
} finally {
  await closeDb();
}
