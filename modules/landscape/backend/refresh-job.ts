// The worker task that keeps a landscape's matches as its fundings and roster are now (ADR-0004).
import { enqueueOn, recordRun } from "@aihot/backend/jobs/queue";
import { defineQueue, type Scheduled } from "@aihot/backend/modules";
import { readLandscapeFundings, refreshMatches } from "./matches.ts";
import { loadRosters } from "./roster.ts";

const REFRESH = "landscape.refresh";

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
    return { ...written, landscapes };
  }),
});

/** Asks for a refresh: after a funding rebuild, and after an operator's action or its revocation. */
export const enqueueLandscapeRefresh = () => enqueueOn(landscapeRefresh, {}, { singletonKey: REFRESH });

export const landscapeSchedules: Scheduled[] = [
  // What the day's events missed: a rebuild whose handler failed is not announced again.
  { name: "landscape.refresh-daily", cron: "30 0 * * *", missed: "once", run: enqueueLandscapeRefresh },
];
