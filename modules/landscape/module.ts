// The landscape's addresses (ADR-0004). Gray until the launch issue opens it: /preview/landscape, for previewers
// only. Its data is /api/landscape, which the engine already sends to the api.
import { defineModule } from "@aihot/contracts/modules";

export default defineModule({
  name: "landscape",
  pages: [{ path: "landscape", file: "web/landscape.tsx", gray: true }],
});
