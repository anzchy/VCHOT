// The gray funding windows' data, for previewers only while the page is gray (ModulePage.gray): anyone else
// gets 401. Every request is checked at the origin (no shared cache, ETag of the guarded answer), so a
// withdrawal shows on the next request.
import type { FastifyInstance } from "fastify";
import { looseQuery, QueryError, sendJsonWithEtag, sendProblem } from "@aihot/api/http/respond";
import { previewHandler } from "@aihot/api/routes/admin-auth";
import { loadFundingWindow } from "../backend/rounds.ts";
import { FUNDING_WINDOWS } from "../windows.ts";
import { readFundingFilters } from "../filters.ts";
import type { FilteredFundingWindow } from "../contract.ts";

export function registerFundingApi(app: FastifyInstance) {
  for (const kind of FUNDING_WINDOWS) {
    app.get(`/api/funding/${kind}`, previewHandler(async (req, reply) => {
      let query: Record<string, string>;
      try {
        query = looseQuery(req);
      } catch (error) {
        if (!(error instanceof QueryError)) throw error;
        return sendProblem(req, reply, { status: 400, code: "invalid_request", detail: error.message });
      }
      const { round, sector, invalid } = readFundingFilters(query);
      if (invalid) {
        return sendProblem(req, reply, { status: 400, code: "invalid_request", detail: "Unknown funding round or sector filter." });
      }
      // The window key is singular; only the filter parameters use first-value parsing.
      const { key } = req.query as { key?: unknown };
      const answer = key === undefined || typeof key === "string" ? await loadFundingWindow(kind, key) : null;
      if (!answer) {
        return sendProblem(req, reply, { status: 404, code: "not_found", detail: "No such funding window." });
      }
      const sectors = new Set<string>(sector);
      const rows = answer.rows.filter((row) =>
        (!round.length || round.includes(row.filterBucket)) && (!sectors.size || row.sectors.some((tag) => sectors.has(tag))));
      const filtered: FilteredFundingWindow = { ...answer, rows, filteredCount: rows.length };
      return sendJsonWithEtag(req, reply, filtered, { etagPrefix: `funding-${kind}`, cacheControl: "private, no-cache" });
    }));
  }
}
