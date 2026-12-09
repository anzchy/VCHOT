import type { AdminFundingHealth, BeforeJson } from "@aihot/contracts/admin";
import { sql } from "@aihot/backend/db";

type FundingHealth = BeforeJson<AdminFundingHealth>;

export async function readFundingHealth(): Promise<FundingHealth> {
  const [state] = await sql<{ last_success: FundingHealth["lastSuccess"]; oldest_pending: Date | null }[]>`
    SELECT last_success, least(
      (SELECT min(changed_at) FROM funding_pending_changes WHERE generation > coalesce(state.applied, 0)),
      (SELECT min(changed_at) FROM funding_pending_source_changes)
    ) AS oldest_pending
    FROM (VALUES (true)) singleton(id) LEFT JOIN funding_rebuild_state state USING (id)`;
  const lastSuccess = state?.last_success;
  return {
    lastSuccess: lastSuccess ? { ...lastSuccess, at: new Date(lastSuccess.at).toISOString() } : null,
    oldestPendingChangeAt: state?.oldest_pending ?? null,
  };
}
