// List possible same deals under two issuers (issue #70) with the evidence they rest on, for operators to settle.
// Read-only: a hint changes no row or count.
import { closeDb } from "@aihot/backend/db";
import { readFundingIdentityCandidates } from "../backend/identity.ts";

try {
  console.log(JSON.stringify({ candidates: await readFundingIdentityCandidates() }, null, 2));
} finally {
  await closeDb();
}
