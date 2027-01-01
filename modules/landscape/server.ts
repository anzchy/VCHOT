// The landscape's preview API (ADR-0004).
import { defineServerModule } from "@aihot/backend/modules";
import { registerLandscapeApi } from "./api/landscape.ts";

export default defineServerModule({
  name: "landscape",
  http: (app) => registerLandscapeApi(app),
});
