// The landscapes' data, for previewers only while the pages are gray (ModulePage.gray): anyone else gets 401.
// Shared caches never keep it, and every request is checked at the origin.
import type { FastifyInstance } from "fastify";
import { sendJsonWithEtag, sendProblem } from "@aihot/api/http/respond";
import { previewHandler } from "@aihot/api/routes/admin-auth";
import type { LandscapeIndex } from "../contract.ts";
import { readLandscapeDetail } from "../backend/detail.ts";
import { loadRosters, type Landscape } from "../backend/roster.ts";

const CACHING = { etagPrefix: "landscape", cacheControl: "private, no-cache" };

/** `rosters` are the site's own files unless told otherwise, read with each request as the worker reads them with each run. */
export function registerLandscapeApi(app: FastifyInstance, rosters: () => Landscape[] = loadRosters) {
  app.get("/api/landscape", previewHandler(async (req, reply) => sendJsonWithEtag(req, reply, {
    landscapes: rosters().map(({ slug, name, version, companies }) => ({ slug, name, asOf: version, companies: companies.length })),
  } satisfies LandscapeIndex, CACHING)));

  app.get("/api/landscape/:slug", previewHandler(async (req, reply) => {
    const { slug } = req.params as { slug: string };
    const landscape = rosters().find((one) => one.slug === slug);
    if (!landscape) return sendProblem(req, reply, { status: 404, code: "not_found", detail: "No such landscape." });
    return sendJsonWithEtag(req, reply, await readLandscapeDetail(landscape), CACHING);
  }));
}
