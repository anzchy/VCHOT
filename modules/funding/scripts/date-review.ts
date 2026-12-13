// Record an operator's verdict on a funding report's date, with its evidence, and queue the rebuild; or, with
// --list, show the rounds held for review and the latest before/after counts of the windows rebuilds changed.
import { parseArgs } from "node:util";
import { closeDb, sql } from "@aihot/backend/db";
import { stopBoss } from "@aihot/backend/jobs/queue";
import { recordFundingDateReview, type FundingDateReviewInput } from "../backend/date-reviews.ts";

const { values } = parseArgs({
  options: {
    list: { type: "boolean" },
    article: { type: "string" },
    verdict: { type: "string" },
    reason: { type: "string" },
    "evidence-url": { type: "string" },
    "evidence-on": { type: "string" },
    actor: { type: "string" },
  },
});
try {
  if (values.list) {
    const pending = await sql`SELECT disclosed_on::text AS day, primary_article_id, company_name, round_label, dates->'conflicts' AS conflicts
      FROM funding_rounds WHERE date_status <> 'current' ORDER BY disclosed_on DESC, primary_article_id`;
    console.log(JSON.stringify({ pending }, null, 2));
    const adjustments = await sql`SELECT generation, kind, window_key, before_count, after_count, created_at
      FROM funding_window_adjustments ORDER BY id DESC LIMIT 30`;
    console.log(JSON.stringify({ adjustments }, null, 2));
  } else {
    if (!values.actor) throw new Error("--actor 必填：谁做的核查");
    const request = await recordFundingDateReview({
      articleId: values.article!, verdict: values.verdict as FundingDateReviewInput["verdict"], reason: values.reason!,
      evidenceUrl: values["evidence-url"], evidenceOn: values["evidence-on"],
    }, `operator:${values.actor}`);
    console.log(`date review saved; funding rebuild generation ${request.generation} ${request.queued ? "queued" : "saved, not queued (the daily rebuild applies it)"}`);
  }
} finally {
  await stopBoss();
  await closeDb();
}
