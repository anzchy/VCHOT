// The funding table's addresses (ADR-0003). Gray while it is observed on live data: /preview/daily, for
// previewers only (issue #19). Its data is /api/funding/*, which the engine already sends to the api.
import { defineModule } from "@aihot/contracts/modules";

export default defineModule({
  name: "funding",
  pages: [{ path: "daily", file: "web/daily.tsx", gray: true }],
});
