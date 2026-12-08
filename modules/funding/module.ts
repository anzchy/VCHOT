// Gray funding windows are mounted under /preview. The engine already sends /api/funding/* to the API.
import { defineModule } from "@aihot/contracts/modules";
import { FUNDING_WINDOWS } from "./windows.ts";

export default defineModule({
  name: "funding",
  pages: FUNDING_WINDOWS.flatMap((kind) => [
    { path: kind, file: "web/daily.tsx", id: `funding-${kind}`, gray: true },
    { path: `${kind}/:key`, file: "web/daily.tsx", id: `funding-${kind}-key`, gray: true },
  ]),
  redirects: [
    { match: "regex", path: "^/daily/archive/*$", location: "/daily", status: 301, keepQuery: true },
    { match: "regex", path: "^/(daily|weekly|monthly)/+$", location: "/$1", status: 301, keepQuery: true },
  ],
});
