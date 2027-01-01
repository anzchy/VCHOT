// The landscape's preview API and its model step (ADR-0004).
import { defineServerModule } from "@aihot/backend/modules";
import { registerLandscapeApi } from "./api/landscape.ts";

export default defineServerModule({
  name: "landscape",
  models: {
    landscapePlace: { label: "图谱判环节（融资对不上名录时，认公司、判环节）", env: "LANDSCAPE_PLACE_MODEL", purposes: ["landscape_place"] },
  },
  http: (app) => registerLandscapeApi(app),
});
