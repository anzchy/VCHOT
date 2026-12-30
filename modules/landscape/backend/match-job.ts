// The place of the worker task that will match funding companies to the landscape rosters
// (docs/landscape-plan.md, 匹配规则). Off: until the matching exists the worker neither schedules the nightly
// task nor opens the queue, so nothing is left waiting in pg-boss.
import { enqueueOn } from "@aihot/backend/jobs/queue";
import { defineQueue, type Scheduled } from "@aihot/backend/modules";

const ENABLED: boolean = false;
const MATCH = "landscape.match";

const landscapeMatch = defineQueue<Record<string, never>>({
  name: MATCH,
  options: { policy: "short", retryLimit: 2, retryDelay: 60 },
  worker: { localConcurrency: 1, pollingIntervalSeconds: 2 },
  run: async () => { throw new Error("Landscape matching is not implemented"); },
});

export const landscapeQueues = ENABLED ? [landscapeMatch] : [];

/** Catches up nightly on what the events of the day missed. */
export const landscapeSchedules: Scheduled[] = [
  { name: "landscape.match-daily", cron: "30 0 * * *", missed: "once", when: () => ENABLED, run: () => enqueueOn(landscapeMatch, {}, { singletonKey: MATCH }) },
];
