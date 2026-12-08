// The gray funding daily's data, for previewers only while the page is gray (ModulePage.gray): anyone else
// gets 401. Every request is checked at the origin (no shared cache, ETag of the guarded answer), so a
// withdrawal shows on the next request.
import type { FastifyInstance } from "fastify";
import { sendJsonWithEtag } from "@aihot/api/http/respond";
import { previewHandler } from "@aihot/api/routes/admin-auth";
import { loadFundingDaily } from "../backend/rounds.ts";

export function registerFundingApi(app: FastifyInstance) {
  app.get("/api/funding/daily", previewHandler(async (req, reply) =>
    sendJsonWithEtag(req, reply, await loadFundingDaily(), { etagPrefix: "funding-daily", cacheControl: "private, no-cache" })));
}
