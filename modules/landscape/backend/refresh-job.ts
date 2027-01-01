// The worker task that keeps a landscape's matches as its fundings and roster are now (ADR-0004).
import { sql } from "@aihot/backend/db";
import { enqueueOn, recordRun } from "@aihot/backend/jobs/queue";
import { defineQueue, type Scheduled } from "@aihot/backend/modules";
import { sha256, stableJson } from "@aihot/backend/lib/ids";
import { readLandscapeFundings, refreshMatches } from "./matches.ts";
import { loadRosters, type Landscape } from "./roster.ts";

const REFRESH = "landscape.refresh";

const rostersHash = (rosters: Landscape[]) => sha256(stableJson(rosters));

export const landscapeRefresh = defineQueue<Record<string, never>>({
  name: REFRESH,
  // One waits while one runs: what changed after the running one read the fundings is the next one's.
  options: { policy: "short", retryLimit: 2, retryDelay: 60 },
  worker: { localConcurrency: 1, pollingIntervalSeconds: 2 },
  run: () => recordRun(REFRESH, async () => {
    const rosters = loadRosters();
    const written = await refreshMatches(rosters);
    const landscapes: Record<string, { fundings: number; confirmed: number }> = {};
    for (const landscape of rosters) {
      const fundings = await readLandscapeFundings(landscape);
      landscapes[landscape.slug] = { fundings: fundings.length, confirmed: fundings.filter(({ match }) => match).length };
    }
    return { rosters: rostersHash(rosters), landscapes, ...written };
  }),
});

/** Asks for a refresh: after a funding rebuild, and after an operator's action or its revocation. */
export const enqueueLandscapeRefresh = () => enqueueOn(landscapeRefresh, {}, { singletonKey: REFRESH });

/** Asks for one when the last that succeeded was made from other rosters, or there was none. */
async function refreshNewRosters() {
  const [last] = await sql<{ rosters: string | null }[]>`
    SELECT detail->>'rosters' AS rosters FROM job_runs WHERE job = ${REFRESH} AND status = 'ok' ORDER BY started_at DESC, id DESC LIMIT 1`;
  const changed = last?.rosters !== rostersHash(loadRosters());
  if (changed) await enqueueLandscapeRefresh();
  return { changed };
}

export const landscapeSchedules: Scheduled[] = [
  // A release changes the rosters, which the worker reads from its files: by content, not by their version's day.
  { name: "landscape.roster-check", cron: "*/5 * * * *", run: refreshNewRosters },
  // What the day's events missed: a rebuild whose handler failed is not announced again.
  { name: "landscape.refresh-daily", cron: "30 0 * * *", missed: "once", run: enqueueLandscapeRefresh },
];
