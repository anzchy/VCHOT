// The funding site API, its corrections admin API and the worker that keeps its derived table current (ADR-0003).
import { ADMIN } from "@aihot/site";
import { defineServerModule } from "@aihot/backend/modules";
import { fundingDiscovery, fundingLlms } from "./backend/discovery.ts";
import { registerFundingApi } from "./api/daily.ts";
import { registerFundingCorrections } from "./api/corrections.ts";
import { readFundingCollectionOutcomes } from "./backend/collection-outcomes.ts";
import { readFundingHealth } from "./backend/health.ts";
import {
  enqueueFundingRebuild, fundingArticlePublished, fundingRebuild, fundingRebuildAlerts, fundingSourceParticipationChanged, fundingSourceRepublished,
} from "./backend/rebuild-job.ts";
import { readFundingRounds } from "./backend/rounds.ts";

export default defineServerModule({
  name: "funding",
  http: (app) => {
    registerFundingApi(app);
    // Like the engine's admin API, only on a site with an admin to make corrections.
    if (ADMIN) registerFundingCorrections(app);
  },
  sitemap: { entries: fundingDiscovery },
  llms: async () => fundingLlms(),
  collectionOutcomes: readFundingCollectionOutcomes,
  fundingHealth: readFundingHealth,
  fundingRounds: readFundingRounds,
  queues: [fundingRebuild],
  schedules: [{ name: "funding.rebuild-daily", cron: "0 0 * * *", missed: "once", run: enqueueFundingRebuild }],
  alerts: fundingRebuildAlerts,
  on: { articlePublished: fundingArticlePublished, sourceParticipationChanged: fundingSourceParticipationChanged, sourceRepublished: fundingSourceRepublished },
});
