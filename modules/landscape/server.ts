// The landscape's preview API and the worker task that confirms its fundings (ADR-0004).
import { defineServerModule } from "@aihot/backend/modules";
import { registerLandscapeApi } from "./api/landscape.ts";
import { enqueueLandscapeRefresh, landscapeRefresh, landscapeSchedules } from "./backend/refresh-job.ts";

export default defineServerModule({
  name: "landscape",
  http: (app) => registerLandscapeApi(app),
  queues: [landscapeRefresh],
  schedules: landscapeSchedules,
  on: { fundingRebuilt: async () => { await enqueueLandscapeRefresh(); } },
});
