// The landscapes' data, for previewers only while the pages are gray (ModulePage.gray): anyone else gets 401.
// Shared caches never keep it, and every request is checked at the origin.
import type { FastifyInstance } from "fastify";
import { sendJsonWithEtag } from "@aihot/api/http/respond";
import { previewHandler } from "@aihot/api/routes/admin-auth";
import type { LandscapeIndex } from "../contract.ts";

export function registerLandscapeApi(app: FastifyInstance) {
  app.get("/api/landscape", previewHandler(async (req, reply) =>
    sendJsonWithEtag(req, reply, { landscapes: [] } satisfies LandscapeIndex, { etagPrefix: "landscape", cacheControl: "private, no-cache" })));
}
