// Funding windows share the same public routes and origin-validated reading layer; corrections live in the back office.
import { defineModule } from "@aihot/contracts/modules";
import { FUNDING_WINDOWS } from "./windows.ts";

export default defineModule({
  name: "funding",
  en: true,
  pages: [
    ...FUNDING_WINDOWS.flatMap((kind) => [
      { path: kind, file: "web/daily.tsx", id: `funding-${kind}` },
      { path: `${kind}/:key`, file: "web/daily.tsx", id: `funding-${kind}-key` },
    ]),
    // Operators' corrections of funding rows (issue #72), in the back office.
    { path: "funding/corrections", file: "web/corrections.tsx", id: "funding-corrections", admin: true, nav: "融资纠错" },
  ],
});
