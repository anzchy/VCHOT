// Public site funding API: every answer revalidates guarded content at the origin.
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { looseQuery, QueryError, sendJsonWithEtag, sendProblem, sendTextWithEtag } from "@aihot/api/http/respond";
import { loadFundingWindow } from "../backend/rounds.ts";
import { fundingCsv } from "../backend/export.ts";
import { fundingExportName, fundingRange, FUNDING_WINDOWS, type FundingWindowKind } from "../windows.ts";
import { filterFundingWindow, readFundingFilters } from "../filters.ts";
import type { FilteredFundingWindow } from "../contract.ts";

/** Validates the filters, resolves the window and applies the filters: the one view the JSON and CSV routes share. */
async function readFilteredWindow(req: FastifyRequest, reply: FastifyReply, kind: FundingWindowKind): Promise<{ view: FilteredFundingWindow; filtered: boolean } | { sent: FastifyReply }> {
  // The window key is singular and checked first: one that names no window is a 404 even when it holds a NUL the
  // lenient parameter reading below would refuse (issue #87). Only the filter parameters use first-value parsing.
  const { key } = req.query as { key?: unknown };
  if (key !== undefined && (typeof key !== "string" || !fundingRange(kind, key))) {
    return { sent: sendProblem(req, reply, { status: 404, code: "not_found", detail: "No such funding window." }) };
  }
  let query: Record<string, string>;
  try {
    query = looseQuery(req);
  } catch (error) {
    if (!(error instanceof QueryError)) throw error;
    return { sent: sendProblem(req, reply, { status: 400, code: "invalid_request", detail: error.message }) };
  }
  const { round, sector, invalid } = readFundingFilters(query);
  if (invalid) {
    return { sent: sendProblem(req, reply, { status: 400, code: "invalid_request", detail: "Unknown funding round or sector filter." }) };
  }
  const answer = await loadFundingWindow(kind, key);
  if (!answer) {
    return { sent: sendProblem(req, reply, { status: 404, code: "not_found", detail: "No such funding window." }) };
  }
  return { view: filterFundingWindow(answer, { round, sector }), filtered: round.length > 0 || sector.length > 0 };
}

export function registerFundingApi(app: FastifyInstance) {
  for (const kind of FUNDING_WINDOWS) {
    app.get(`/api/funding/${kind}`, async (req, reply) => {
      const read = await readFilteredWindow(req, reply, kind);
      if ("sent" in read) return read.sent;
      return sendJsonWithEtag(req, reply, read.view, { etagPrefix: `funding-${kind}`, cacheControl: "public, no-cache" });
    });

    // The current view as a file (issue #85). Public like the JSON; never listed in the sitemap, IndexNow or llms.txt.
    app.get(`/api/funding/${kind}/export.csv`, async (req, reply) => {
      // `pending` is strict where the filters are lenient: anything but a single `1` is a mistake in a link we generate.
      const { pending } = req.query as { pending?: unknown };
      if (pending !== undefined && pending !== "1") {
        return sendProblem(req, reply, { status: 400, code: "invalid_request", detail: "pending must be 1 when given, and given once." });
      }
      const withPending = pending === "1";
      const read = await readFilteredWindow(req, reply, kind);
      if ("sent" in read) return read.sent;
      const { view, filtered } = read;
      // Counted rounds first, then the ones whose date is held for review; excluded rounds and rumours never leave the site.
      const rows = [...view.rows, ...(withPending ? view.pending.filter((row) => row.dateStatus === "pending") : [])];
      reply.header("X-Robots-Tag", "noindex")
        .header("Content-Disposition", `attachment; filename="${fundingExportName(kind, view.window.key, { filtered, pending: withPending })}"`);
      return sendTextWithEtag(req, reply, fundingCsv(rows), { etagPrefix: `funding-${kind}-csv`, cacheControl: "public, no-cache", contentType: "text/csv; charset=utf-8" });
    });
  }
}
