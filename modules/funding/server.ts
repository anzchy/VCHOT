// The funding table's backend (ADR-0003): its preview API. The table is rebuilt by hand for now
// (scripts/rebuild.ts); triggers, the queue and the nightly rebuild come with issue #20.
import { defineServerModule } from "@aihot/backend/modules";
import { registerFundingApi } from "./api/daily.ts";

export default defineServerModule({ name: "funding", http: registerFundingApi });
