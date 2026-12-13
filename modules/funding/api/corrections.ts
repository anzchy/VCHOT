// The funding corrections admin API (issue #72): engine admins only, writes with the session's CSRF token, as every
// /api/admin route (apps/api/src/routes/admin-auth.ts). Each change is audited in correction-records.ts.
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { actorOf } from "@aihot/backend/admin/auth";
import { sendProblem } from "@aihot/api/http/respond";
import { adminHandler } from "@aihot/api/routes/admin-auth";
import { listFundingCorrections, previewFundingCorrection, revokeFundingCorrection, submitFundingCorrection } from "../backend/correction-records.ts";
import { revokeFundingDateReview } from "../backend/date-reviews.ts";
import type { FundingCorrectionProposal } from "../contract.ts";

const body = <T>(req: FastifyRequest) => (req.body ?? {}) as T;
const param = (req: FastifyRequest, name: string) => (req.params as Record<string, string>)[name]!;
const notFound = (req: FastifyRequest, reply: FastifyReply) => sendProblem(req, reply, { status: 404, code: "not_found", detail: "Not found." });

export function registerFundingCorrections(app: FastifyInstance) {
  app.get("/api/admin/funding/corrections", adminHandler(async (req, _reply, admin) =>
    listFundingCorrections(String((req.query as Record<string, unknown>).q ?? ""), admin.csrf)));
  app.post("/api/admin/funding/corrections/preview", adminHandler(async (req) => previewFundingCorrection(body<FundingCorrectionProposal>(req))));
  app.post("/api/admin/funding/corrections", adminHandler(async (req, _reply, admin) => {
    const b = body<{ proposal: FundingCorrectionProposal; token: string }>(req);
    return submitFundingCorrection(b.proposal, String(b.token ?? ""), actorOf(admin));
  }));
  app.post("/api/admin/funding/corrections/:id/revoke", adminHandler(async (req, reply, admin) => {
    const id = Number(param(req, "id"));
    const done = Number.isSafeInteger(id) ? await revokeFundingCorrection(id, String(body<{ reason?: string }>(req).reason ?? ""), actorOf(admin)) : null;
    return done ?? notFound(req, reply);
  }));
  app.post("/api/admin/funding/date-reviews/:articleId/revoke", adminHandler(async (req, _reply, admin) =>
    revokeFundingDateReview(param(req, "articleId"), String(body<{ reason?: string }>(req).reason ?? ""), actorOf(admin))));
}
