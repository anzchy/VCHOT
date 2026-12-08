// The funding preview API and the worker that keeps its derived table current (ADR-0003).
import { defineServerModule } from "@aihot/backend/modules";
import { registerFundingApi } from "./api/daily.ts";
import { fundingArticlePublished, fundingRebuild, fundingSourceRepublished } from "./backend/rebuild-job.ts";

export default defineServerModule({
  name: "funding",
  http: registerFundingApi,
  queues: [fundingRebuild],
  on: { articlePublished: fundingArticlePublished, sourceRepublished: fundingSourceRepublished },
});
