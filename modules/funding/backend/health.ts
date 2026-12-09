import type { AdminFundingHealth, BeforeJson } from "@aihot/contracts/admin";
import { sql } from "@aihot/backend/db";

type FundingHealth = BeforeJson<AdminFundingHealth>;

export async function readFundingHealth(): Promise<FundingHealth> {
  const [state] = await sql<{ last_success: FundingHealth["lastSuccess"]; oldest_pending: Date | null }[]>`
    SELECT last_success, (
      SELECT min(changed_at) FROM funding_pending_changes WHERE generation > state.applied
    ) AS oldest_pending
    FROM funding_rebuild_state state`;
  const lastSuccess = state?.last_success;
  return {
    lastSuccess: lastSuccess ? { ...lastSuccess, at: new Date(lastSuccess.at).toISOString() } : null,
    oldestPendingChangeAt: state?.oldest_pending ?? null,
  };
}
