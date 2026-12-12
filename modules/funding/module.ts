// Funding windows share the same public routes and origin-validated reading layer.
import { defineModule } from "@aihot/contracts/modules";
import { FUNDING_WINDOWS } from "./windows.ts";

export default defineModule({
  name: "funding",
  en: true,
  pages: FUNDING_WINDOWS.flatMap((kind) => [
    { path: kind, file: "web/daily.tsx", id: `funding-${kind}` },
    { path: `${kind}/:key`, file: "web/daily.tsx", id: `funding-${kind}-key` },
  ]),
});
