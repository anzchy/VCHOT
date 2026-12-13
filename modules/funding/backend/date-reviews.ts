// An operator's verdict on a report's financing date (issue #69): held for review, a reprint of an earlier
// disclosure, a day-precise correction, or confirmed as a current disclosure. Each verdict names its reason, an
// audit entry records who gave it, and the funding table is rebuilt from it; the report itself stays public.
import { audit } from "@aihot/backend/audit";
import { sql, type Tx } from "@aihot/backend/db";
import { isValidDate } from "@aihot/contracts/time";
import type { FundingDateVerdict } from "./dates.ts";
import { FUNDING } from "./rounds.ts";
import { requestFundingRebuild } from "./rebuild-job.ts";

export interface FundingDateReviewInput {
  articleId: string;
  verdict: FundingDateVerdict;
  reason: string;
  /** The dated source the verdict rests on. */
  evidenceUrl?: string;
  /** YYYY, YYYY-MM or YYYY-MM-DD, as precise as the evidence. */
  evidenceOn?: string;
}

/** A request the operator can fix: the admin API answers it with 400 and the message. */
export const invalid = (message: string) => Object.assign(new Error(message), { statusCode: 400 });

const VERDICTS: readonly FundingDateVerdict[] = ["pending", "historical", "corrected", "current"];

function checked(input: FundingDateReviewInput) {
  const reason = input.reason?.trim();
  const { articleId, verdict, evidenceUrl, evidenceOn: on } = input;
  if (!articleId || !VERDICTS.includes(verdict) || !reason) throw invalid("需要文章、结论（pending、historical、corrected、current）和理由");
  if (evidenceUrl !== undefined && !/^https?:\/\/\S+$/.test(evidenceUrl)) throw invalid("证据来源须是 http(s) 网址");
  if (on !== undefined && !(/^\d{4}(-\d{2}(-\d{2})?)?$/.test(on) && isValidDate(on.length === 10 ? on : on.length === 7 ? `${on}-01` : `${on}-01-01`))) {
    throw invalid("证据日期须是 YYYY、YYYY-MM 或 YYYY-MM-DD");
  }
  if (on && !evidenceUrl) throw invalid("证据日期需要附上证据来源");
  // One upstream date never decides a fact by itself: excluding or moving a round needs its own dated source.
  if ((verdict === "historical" || verdict === "corrected") && !(evidenceUrl && on)) throw invalid("判为旧闻或更正日期需要证据来源和证据日期");
  if (verdict === "corrected" && on!.length !== 10) throw invalid("更正日期需要精确到日的证据");
  return { articleId, verdict, reason, evidence_url: evidenceUrl ?? null, evidence_on: on ?? null };
}

export async function recordFundingDateReview(input: FundingDateReviewInput, actor: string) {
  return sql.begin((tx) => writeFundingDateReview(tx, input, actor));
}

/** Records the verdict in the caller's transaction (correction-records.ts submits one after its own checks). */
export async function writeFundingDateReview(tx: Tx, input: FundingDateReviewInput, actor: string) {
  const review = checked(input);
  // The verdict describes the report as it is now; a later revision of it no longer carries the verdict.
  const [article] = await tx<{ revision: number }[]>`SELECT revision FROM publications
    WHERE article_id = ${review.articleId} AND category = ${FUNDING} FOR SHARE`;
  if (!article) throw invalid("只能为融资类文章记录日期核查");
  const [before] = await tx`SELECT revision, verdict, reason, evidence_url, evidence_on FROM funding_date_reviews WHERE article_id = ${review.articleId} FOR UPDATE`;
  const { articleId: _, ...verdict } = review;
  const after = { ...verdict, revision: article.revision };
  await tx`INSERT INTO funding_date_reviews (article_id, revision, verdict, reason, evidence_url, evidence_on, actor)
    VALUES (${review.articleId}, ${after.revision}, ${after.verdict}, ${after.reason}, ${after.evidence_url}, ${after.evidence_on}, ${actor})
    ON CONFLICT (article_id) DO UPDATE SET revision = excluded.revision, verdict = excluded.verdict, reason = excluded.reason,
      evidence_url = excluded.evidence_url, evidence_on = excluded.evidence_on, actor = excluded.actor, updated_at = clock_timestamp()`;
  await audit(actor, "funding.date-review", `content:${review.articleId}`, review.reason, before ?? null, after, { db: tx });
  return requestFundingRebuild(tx, true);
}

/** Withdraws an operator's verdict (issue #72): the report's date is judged again as if none had been given. */
export async function revokeFundingDateReview(articleId: string, reason: string, actor: string) {
  if (!reason?.trim()) throw invalid("撤销需要理由");
  return sql.begin(async (tx) => {
    const [before] = await tx`DELETE FROM funding_date_reviews WHERE article_id = ${articleId}
      RETURNING revision, verdict, reason, evidence_url, evidence_on, actor`;
    if (!before) throw Object.assign(new Error("这条日期结论已被撤销或改动，请刷新后再试"), { code: "conflict" });
    await audit(actor, "funding.date-review-revoke", `content:${articleId}`, reason.trim(), before, null, { db: tx });
    return requestFundingRebuild(tx, true);
  });
}
