// The gray funding windows' data, for previewers only while the page is gray (ModulePage.gray): anyone else
// gets 401. Every request is checked at the origin (no shared cache, ETag of the guarded answer), so a
// withdrawal shows on the next request.
import type { FastifyInstance } from "fastify";
import { sendJsonWithEtag, sendProblem } from "@aihot/api/http/respond";
import { previewHandler } from "@aihot/api/routes/admin-auth";
import { loadFundingWindow } from "../backend/rounds.ts";
import { FUNDING_WINDOWS } from "../windows.ts";

export function registerFundingApi(app: FastifyInstance) {
  for (const kind of FUNDING_WINDOWS) {
    app.get(`/api/funding/${kind}`, previewHandler(async (req, reply) => {
      const { key } = req.query as { key?: unknown };
      const answer = key === undefined || typeof key === "string" ? await loadFundingWindow(kind, key) : null;
      if (!answer) {
        return sendProblem(req, reply, { status: 404, code: "not_found", detail: "No such funding window." });
      }
      return sendJsonWithEtag(req, reply, answer, { etagPrefix: `funding-${kind}`, cacheControl: "private, no-cache" });
    }));
  }
}
