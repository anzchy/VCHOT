import type { FastifyInstance } from "fastify";
import { beijingDate, beijingMidnight } from "@aihot/contracts/time";
import { readCollectionOutcomes } from "@aihot/backend/admin/collection-outcomes";
import { adminHandler } from "../routes/admin-auth.ts";

/** Operational accounting stays behind the same session guard as the rest of the back office. */
export function registerCollectionOutcomes(app: FastifyInstance) {
  app.get(
    "/api/admin/runs/outcomes",
    adminHandler(async (req) => {
      const days = new URL(req.url, "http://local.invalid").searchParams.getAll("day");
      const day = days[0] ?? "";
      const at = beijingMidnight(day);
      if (
        days.length !== 1 ||
        !/^\d{4}-\d{2}-\d{2}$/.test(day) ||
        !Number.isFinite(at.getTime()) ||
        beijingDate(at) !== day ||
        day > beijingDate(new Date())
      ) {
        throw Object.assign(new Error("day 必须是唯一、有效且不晚于今天的北京日期（YYYY-MM-DD）"), {
          statusCode: 400,
        });
      }
      return readCollectionOutcomes(day);
    }),
  );
}
