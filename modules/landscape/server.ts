// The landscape's preview API and the place of its matching task, which is off (ADR-0004).
import { defineServerModule } from "@aihot/backend/modules";
import { registerLandscapeApi } from "./api/landscape.ts";
import { landscapeQueues, landscapeSchedules } from "./backend/match-job.ts";

export default defineServerModule({
  name: "landscape",
  http: registerLandscapeApi,
  queues: landscapeQueues,
  schedules: landscapeSchedules,
});
