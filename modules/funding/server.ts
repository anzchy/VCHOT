// The funding site API and the worker that keeps its derived table current (ADR-0003).
import { defineServerModule } from "@aihot/backend/modules";
import { fundingDiscovery, fundingLlms } from "./backend/discovery.ts";
import { registerFundingApi } from "./api/daily.ts";
import { readFundingCollectionOutcomes } from "./backend/collection-outcomes.ts";
import { readFundingHealth } from "./backend/health.ts";
import {
  enqueueFundingRebuild, fundingArticlePublished, fundingRebuild, fundingRebuildAlerts, fundingSourceParticipationChanged, fundingSourceRepublished,
} from "./backend/rebuild-job.ts";

export default defineServerModule({
  name: "funding",
  http: registerFundingApi,
  sitemap: { entries: fundingDiscovery },
  llms: async () => fundingLlms(),
  collectionOutcomes: readFundingCollectionOutcomes,
  fundingHealth: readFundingHealth,
  queues: [fundingRebuild],
  schedules: [{ name: "funding.rebuild-daily", cron: "0 0 * * *", missed: "once", run: enqueueFundingRebuild }],
  alerts: fundingRebuildAlerts,
  on: { articlePublished: fundingArticlePublished, sourceParticipationChanged: fundingSourceParticipationChanged, sourceRepublished: fundingSourceRepublished },
});
