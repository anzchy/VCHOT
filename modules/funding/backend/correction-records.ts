// Operators' corrections of funding rows (issue #72): preview, submit, revoke and list. Every change names its reason
// and evidence, binds to the report's current version, is audited with who made it and the row before and after, and
// queues a rebuild; the reports themselves stay as published. A preview derives the whole table with and without the
// correction, exactly as the rebuild will, and its token makes a submission fail unless it is the same proposal (value,
// reason and evidence) and every row and count the preview showed is still what it would change.
import { audit } from "@aihot/backend/audit";
import { sql, type Tx } from "@aihot/backend/db";
import { sha256, stableJson } from "@aihot/backend/lib/ids";
import { publicSourceName } from "@aihot/backend/publication/rules";
import type { FundingCorrectionPreview, FundingCorrectionProposal, FundingCorrectionRow, FundingCorrectionsPage } from "../contract.ts";
import { reportVersion, ruleEvidence } from "./evidence.ts";
import { correctedLabel, subjectOf, type FundingCorrection, type FundingCorrectionValue } from "./corrections.ts";
import { invalid, writeFundingDateReview } from "./date-reviews.ts";
import { FUNDING_WINDOWS, fundingKey } from "../windows.ts";
import { requestFundingRebuild } from "./rebuild-job.ts";
import { candidateIsCurrent } from "./identity.ts";
import { deriveFundingTable, readFundingCorrections, readFundingInput, roundIsCurrent, windowAdjustments, type FundingInputArticle } from "./rounds.ts";

const conflict = (message: string) => Object.assign(new Error(message), { code: "conflict" });
const FIELD_KINDS = new Set(["company", "round", "amount", "investors"]);
const TIERS = new Set(["fuzzy", "approximate", "exact"]);
// As the operator wrote it, spaces collapsed; quotes are compared with the report in NFKC, as the parser reads it.
const text = (value: unknown) => (typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "");
const comparable = (value: string) => value.normalize("NFKC").replace(/\s+/g, " ");

type Derived = ReturnType<typeof deriveFundingTable>;
type DerivedRow = Derived["rounds"][number];

function rowView({ round, status }: DerivedRow): FundingCorrectionRow {
  return {
    primaryArticleId: round.main.article_id, disclosedOn: round.day, company: round.company, roundLabel: round.roundLabel,
    amount: round.fields.amount?.text ?? null, investors: round.fields.investors, status,
    members: round.members.map((member) => member.article_id).sort(),
  };
}

const rowOf = (derived: Derived, articleId: string) => derived.rounds.find(({ round }) => round.members.some((member) => member.article_id === articleId));

function views(derived: Derived) {
  return new Map(derived.rounds.flatMap((row) => {
    const view = rowView(row);
    return row.round.members.map((member) => [member.article_id, view] as const);
  }));
}

/** The quote must be the bound report's own words (or the other report's, for a merge), as published now. */
function checkedEvidence(evidence: FundingCorrectionProposal["evidence"] | undefined, reports: readonly FundingInputArticle[]) {
  const url = text(evidence?.url) || undefined;
  const quote = text(evidence?.quote) || undefined;
  if (url && !/^https?:\/\/\S+$/.test(url)) throw invalid("证据来源须是 http(s) 网址");
  if (quote && !reports.some((report) => comparable(`${report.title}\n${report.summary ?? ""}`).includes(comparable(quote)))) {
    throw invalid("引文须是这篇报道标题或摘要里的原话");
  }
  if (!url && !quote) throw invalid("需要证据：公开来源网址，或报道标题、摘要里的原话");
  return { ...(url ? { url } : {}), ...(quote ? { quote } : {}) };
}

function checkedValue(p: FundingCorrectionProposal): FundingCorrectionValue {
  switch (p.kind) {
    case "company": {
      const company = text(p.company);
      if (!company || company.length > 80) throw invalid("公司名称不能为空，最长 80 字");
      return { company };
    }
    case "round": {
      const label = correctedLabel(text(p.round));
      if (!label) throw invalid("读不出轮次：请写成「A轮」「天使+轮」「Pre-IPO轮」「战略融资」或「新一轮」");
      return { round: text(p.round) };
    }
    case "amount": {
      const amount = text(p.amount) || null;
      if (amount && (amount.length > 40 || !TIERS.has(p.tier ?? ""))) throw invalid("金额最长 40 字，并选择精度：精确、约数或模糊");
      return { amount, tier: amount ? p.tier : null };
    }
    case "investors": {
      if (!Array.isArray(p.investors)) throw invalid("投资方须是名单");
      const investors = [...new Set(p.investors.map(text).filter(Boolean))];
      if (investors.length > 30 || investors.some((name) => name.length > 60)) throw invalid("投资方最多 30 家，每家最长 60 字");
      return { investors };
    }
    default:
      return {};
  }
}

async function plan(tx: Tx, p: FundingCorrectionProposal, at: Date) {
  const reason = text(p?.reason);
  if (!p?.articleId || !reason) throw invalid("需要报道和理由");
  const kinds = ["company", "round", "amount", "investors", "merge", "split", "exclude", "date"];
  if (!kinds.includes(p.kind)) throw invalid("未知的更正类型");
  const { articles } = await readFundingInput(tx, at);
  const corrections = await readFundingCorrections(tx);
  const before = deriveFundingTable(articles, corrections);
  const own = rowOf(before, p.articleId);
  if (!own) throw invalid("这篇报道不在融资表的任何一行里，只能更正表中的报道");
  const report = articles.find((article) => article.article_id === p.articleId)!;
  const effective = before.input.find((input) => input.article_id === p.articleId)!;
  let target: { report: FundingInputArticle; effective: Derived["input"][number]; row: DerivedRow } | null = null;
  if (p.kind === "merge") {
    const row = p.targetArticleId ? rowOf(before, p.targetArticleId) : undefined;
    if (!row) throw invalid("要合并的另一篇报道不在融资表的任何一行里");
    if (row === own) throw invalid("两篇报道已在同一行");
    // Both whole rows as the table shows them now: every member and cited report unchanged since the rebuild.
    const shown = await tx<{ id: string }[]>`SELECT m.article_id AS id FROM funding_rounds r JOIN funding_round_articles m ON m.round_id = r.id
      WHERE m.article_id IN (${p.articleId}, ${p.targetArticleId}) AND ${roundIsCurrent(at)}`;
    if (shown.length !== 2) throw invalid("两行都须在当前融资表中，且成员和引用证据未在重建后撤回或修改；请等重建完成后再预览");
    target = { report: articles.find((article) => article.article_id === p.targetArticleId)!, effective: before.input.find((input) => input.article_id === p.targetArticleId)!, row };
  }
  const evidence = checkedEvidence(p.evidence, target ? [report, target.report] : [report]);
  const value = checkedValue(p);
  const verdict = p.kind === "date" ? { verdict: p.verdict, evidenceOn: p.evidenceOn ?? null } : {};
  let afterArticles = articles;
  let afterCorrections = corrections;
  let proposed: Omit<FundingCorrection, "id"> | null = null;
  if (p.kind === "date") {
    if (p.evidenceOn !== undefined && !evidence.url) throw invalid("证据日期需要附上证据来源网址");
    afterArticles = articles.map((article) => article.article_id === p.articleId
      ? { ...article, verdict: p.verdict, evidence_url: evidence.url ?? null, evidence_on: p.evidenceOn ?? null, stale: false } : article);
  } else {
    proposed = {
      kind: p.kind, articleId: p.articleId, revision: report.revision, textHash: reportVersion(effective, "zh")!.textHash,
      subject: subjectOf(effective), targetArticleId: target?.report.article_id ?? null, targetRevision: target?.report.revision ?? null,
      targetTextHash: target ? reportVersion(target.effective, "zh")!.textHash : null, targetSubject: target ? subjectOf(target.effective) : null, value,
    };
    afterCorrections = [...corrections, { id: Number.MAX_SAFE_INTEGER, ...proposed }];
  }
  const after = deriveFundingTable(afterArticles, afterCorrections);
  const [was, is] = [views(before), views(after)];
  const titles = new Map(articles.map((article) => [article.article_id, article.title]));
  const affected = [...new Set([...was.keys(), ...is.keys()])].sort()
    .filter((id) => stableJson(was.get(id) ?? null) !== stableJson(is.get(id) ?? null))
    .map((id) => ({ articleId: id, title: titles.get(id) ?? "", before: was.get(id) ?? null, after: is.get(id) ?? null }));
  const counts = new Map<string, number>();
  for (const row of before.rounds) if (row.status === "current") counts.set(row.round.day, (counts.get(row.round.day) ?? 0) + 1);
  const windows = windowAdjustments([...counts].map(([day, n]) => ({ day, n })),
    after.rounds.filter((row) => row.status === "current").map((row) => row.round.day));
  // The counted rounds of every day, week and month an affected row is in, before and after: a preview that showed a
  // count unchanged is also out of date once another row is counted there.
  const days = new Set(affected.flatMap(({ before: was, after: is }) => [was?.disclosedOn, is?.disclosedOn]).filter((day) => day !== undefined));
  const tally = (derived: Derived) => FUNDING_WINDOWS.flatMap((kind) => [...new Set([...days].map((day) => fundingKey(kind, day)))].sort()
    .map((key) => [kind, key, derived.rounds.filter((row) => row.status === "current" && fundingKey(kind, row.round.day) === key).length]));
  // What the preview showed and rests on: the proposal as it will be recorded, the unrevoked corrections, the date
  // verdicts, each affected report's version with its row before and after, and the counts it changes.
  const revisions = new Map(articles.map((article) => [article.article_id, article.revision]));
  const token = sha256(stableJson({
    proposal: { kind: p.kind, articleId: p.articleId, targetArticleId: target?.report.article_id ?? null, value, ...verdict, reason, evidence },
    corrections: corrections.map((c) => c.id),
    reviews: articles.filter((article) => article.verdict).map((article) => [article.article_id, article.revision, article.verdict, article.evidence_on, article.evidence_url]),
    affected: affected.map(({ articleId, before: row, after: next }) => [articleId, revisions.get(articleId), row, next]),
    windows, counts: [tally(before), tally(after)],
  })).slice(0, 32);
  const preview: FundingCorrectionPreview = { token, affected, windows };
  return { preview, reason, evidence, proposed, row: rowView(own), corrections, ownRow: own };
}

export async function previewFundingCorrection(p: FundingCorrectionProposal, at = new Date()): Promise<FundingCorrectionPreview> {
  const { preview } = await sql.begin("READ ONLY", (tx) => plan(tx, p, at));
  if (!preview.affected.length) throw invalid("这次更正不会改变融资表");
  return preview;
}

/**
 * Records the correction the operator previewed. A field correction replaces an earlier unrevoked one of the same kind
 * on the same row, which is revoked with a note of what replaced it.
 */
export async function submitFundingCorrection(p: FundingCorrectionProposal, token: string, actor: string, at = new Date()) {
  return sql.begin(async (tx) => {
    // One submission or revocation at a time, so a token checked here cannot be overtaken before this commits.
    await tx`SELECT pg_advisory_xact_lock(hashtext('funding.corrections'))`;
    const stale = () => conflict("提交的更正与预览不一致，或预览之后相关的行、报道、更正或计数已有变化（可能有人刚提交或撤销了更正，或原文已修改）；请重新预览后再提交");
    // Whatever no longer checks out since the preview (a report withdrawn, a row rebuilt) is a changed preview.
    const planned = await plan(tx, p, at).catch((error: unknown) => {
      throw (error as { statusCode?: number }).statusCode === 400 ? stale() : error;
    });
    const { preview, reason, evidence, proposed, row, corrections, ownRow } = planned;
    if (preview.token !== token || !preview.affected.length) throw stale();
    if (p.kind === "date") {
      const request = await writeFundingDateReview(tx, {
        articleId: p.articleId, verdict: p.verdict, reason, evidenceUrl: evidence.url, evidenceOn: p.evidenceOn,
      }, actor);
      return { id: null, preview, rebuild: request };
    }
    const c = proposed!;
    const [{ id }] = await tx<{ id: number }[]>`
      INSERT INTO funding_corrections (kind, article_id, revision, text_hash, subject, target_article_id, target_revision, target_text_hash, target_subject, value, before, reason, evidence, actor)
      VALUES (${c.kind}, ${c.articleId}, ${c.revision}, ${c.textHash}, ${c.subject}, ${c.targetArticleId}, ${c.targetRevision}, ${c.targetTextHash}, ${c.targetSubject},
        ${tx.json(c.value as never)}, ${tx.json(row as never)}, ${reason}, ${tx.json(evidence)}, ${actor}) RETURNING id::int`;
    await audit(actor, "funding.correction", `content:${c.articleId}`, reason, row, { id, ...c, evidence }, { db: tx });
    if (FIELD_KINDS.has(c.kind)) {
      const members = new Set(ownRow.round.members.map((member) => member.article_id));
      for (const old of corrections.filter((o) => o.kind === c.kind && members.has(o.articleId))) {
        await revokeTx(tx, old.id, `被更正 #${id} 取代`, actor);
      }
    }
    return { id, preview, rebuild: await requestFundingRebuild(tx, true) };
  });
}

const RECORD = sql`id::int, kind, article_id AS "articleId", revision, text_hash AS "textHash", subject,
  target_article_id AS "targetArticleId", target_revision AS "targetRevision", target_text_hash AS "targetTextHash",
  target_subject AS "targetSubject", value, before, reason, evidence, actor, created_at AS "createdAt",
  revoked_at AS "revokedAt", revoked_by AS "revokedBy", revoke_reason AS "revokeReason"`;

/** Revokes one correction; the audit keeps the whole correction as it stood and who revoked it, when and why. */
async function revokeTx(tx: Tx, id: number, why: string, actor: string) {
  const [record] = await tx<Array<Record<string, unknown> & { articleId: string; revokedAt: Date | null; revokedBy: string | null }>>`
    SELECT ${RECORD} FROM funding_corrections WHERE id = ${id} FOR UPDATE`;
  if (!record) return null;
  if (record.revokedAt) throw conflict(`这条更正已由 ${record.revokedBy} 撤销，请刷新`);
  const [after] = await tx<Array<{ revokedAt: Date; revokedBy: string; revokeReason: string }>>`
    UPDATE funding_corrections SET revoked_at = clock_timestamp(), revoked_by = ${actor}, revoke_reason = ${why} WHERE id = ${id}
    RETURNING revoked_at AS "revokedAt", revoked_by AS "revokedBy", revoke_reason AS "revokeReason"`;
  await audit(actor, "funding.correction-revoke", `content:${record.articleId}`, why, record, after!, { db: tx });
  return after;
}

export async function revokeFundingCorrection(id: number, reason: string, actor: string) {
  const why = text(reason);
  if (!why) throw invalid("撤销需要理由");
  return sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtext('funding.corrections'))`;
    const revoked = await revokeTx(tx, id, why, actor);
    if (!revoked) return null;
    return { id, rebuild: await requestFundingRebuild(tx, true) };
  });
}

/**
 * The corrections page: the rows matching `q` (a company, a title's words or a report id), or else every row held for
 * review, excluded, hinted as a possible same deal or corrected; with the corrections and date verdicts on record.
 */
export async function listFundingCorrections(q: string, csrf: string, now = new Date()): Promise<FundingCorrectionsPage> {
  const query = text(q).slice(0, 80);
  const like = `%${query.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  const match = query
    ? sql`(r.company_name ILIKE ${like} OR EXISTS (SELECT 1 FROM funding_round_articles m JOIN publications p ON p.article_id = m.article_id
        WHERE m.round_id = r.id AND (m.article_id = ${query} OR p.title ILIKE ${like})))`
    : sql`(r.date_status <> 'current' OR r.corrections <> '[]'::jsonb OR EXISTS (
        SELECT 1 FROM jsonb_array_elements(coalesce(r.identity->'candidates', '[]'::jsonb)) c WHERE ${candidateIsCurrent(now)}))`;
  const rows = await sql<Array<Omit<FundingCorrectionsPage["rows"][number], "members"> & { members: Array<FundingCorrectionsPage["rows"][number]["members"][number] & { source: string }> }>>`
    SELECT r.primary_article_id AS "primaryArticleId", r.disclosed_on::text AS "disclosedOn", r.company_name AS company,
           r.round_label AS "roundLabel", r.amount, r.amount_tier AS "amountTier", r.investors, r.date_status AS status,
           ${roundIsCurrent(now)} AS current, coalesce(r.dates->'conflicts', '[]'::jsonb) AS conflicts,
           -- Hints as the identity command reads them; the others only counted, naming nothing of a changed row.
           (SELECT coalesce(jsonb_agg(c ORDER BY n), '[]'::jsonb) FROM jsonb_array_elements(coalesce(r.identity->'candidates', '[]'::jsonb)) WITH ORDINALITY h(c, n)
             WHERE ${candidateIsCurrent(now)}) AS candidates,
           (SELECT count(*)::int FROM jsonb_array_elements(coalesce(r.identity->'candidates', '[]'::jsonb)) c
             WHERE NOT ${candidateIsCurrent(now)}) AS "staleCandidates", r.corrections, (
             SELECT coalesce(jsonb_agg(jsonb_build_object('articleId', p.article_id, 'revision', p.revision, 'title', p.title,
               'summary', p.summary, 'source', s.name, 'publishedAt', p.published_at) ORDER BY p.published_at, p.article_id), '[]'::jsonb)
             FROM funding_round_articles m JOIN publications p ON p.article_id = m.article_id JOIN sources s ON s.id = p.source_id
             WHERE m.round_id = r.id) AS members
    FROM funding_rounds r WHERE ${match}
    ORDER BY r.disclosed_on DESC, r.primary_article_id LIMIT 50`;
  const [state] = await sql<{ at: string | null }[]>`SELECT last_success->>'at' AS at FROM funding_rebuild_state`;
  type Listed = Omit<FundingCorrectionsPage["corrections"][number], "state" | "version" | "versionCurrent"> & {
    recorded: "applied" | "stale" | null; textHash: string;
    currentId: string | null; currentRevision: number | null; currentTitle: string | null; currentSummary: string | null;
  };
  const corrections = await sql<Listed[]>`
    SELECT c.id::int, c.kind, c.article_id AS "articleId", p.title, c.revision, c.text_hash AS "textHash",
           p.article_id AS "currentId", p.revision AS "currentRevision", p.title AS "currentTitle", p.summary AS "currentSummary", c.target_article_id AS "targetArticleId", c.value, c.before,
           c.reason, c.evidence, c.actor, c.created_at AS "createdAt", c.revoked_at AS "revokedAt", c.revoked_by AS "revokedBy",
           c.revoke_reason AS "revokeReason", (
             SELECT min(e->>'state') FROM funding_rounds r, jsonb_array_elements(r.corrections) e WHERE (e->>'id')::bigint = c.id
           ) AS recorded
    FROM funding_corrections c LEFT JOIN publications p ON p.article_id = c.article_id
    ORDER BY c.revoked_at IS NOT NULL, c.id DESC LIMIT 100`;
  const dateReviews = await sql<FundingCorrectionsPage["dateReviews"]>`
    SELECT d.article_id AS "articleId", p.title, d.revision, d.verdict, d.reason, d.evidence_url AS "evidenceUrl",
           d.evidence_on AS "evidenceOn", d.actor, d.updated_at AS "updatedAt"
    FROM funding_date_reviews d LEFT JOIN publications p ON p.article_id = d.article_id
    ORDER BY d.updated_at DESC LIMIT 50`;
  const rebuiltAt = state?.at ? new Date(state.at).getTime() : 0;
  // Each member's field evidence (#71), read from the report as the table takes it now: never a reading of an earlier
  // version, even before the next rebuild. A member that no longer qualifies shows none.
  const { articles } = await sql.begin("READ ONLY", (tx) => readFundingInput(tx, now, { articleIds: rows.flatMap((row) => row.members.map((m) => m.articleId)) }));
  const fieldEvidence = new Map(articles.map((article) => [article.article_id, ruleEvidence(article)]));
  return {
    csrf, q: query,
    rows: rows.map(({ members, ...row }) => ({
      ...row, members: members.map(({ source, ...member }) => ({
        ...member, publisher: publicSourceName(source), evidence: fieldEvidence.get(member.articleId) ?? [],
      })),
    })),
    corrections: corrections.map(({ recorded, textHash, currentId, currentRevision, currentTitle, currentSummary, ...c }) => {
      const version = { articleId: c.articleId, revision: c.revision, layer: "zh" as const, textHash };
      const now = currentId ? reportVersion({ article_id: currentId, revision: currentRevision!, title: currentTitle!, summary: currentSummary } as never, "zh") : null;
      const versionCurrent = !!now && now.revision === version.revision && now.textHash === version.textHash;
      // A quote is words of the version the correction was given on: once the report changed it is no longer shown.
      const { quote: _quote, ...rest } = c.evidence;
      return {
      ...c, evidence: versionCurrent ? c.evidence : rest, version, versionCurrent,
      // A merge held for review is recorded stale on both its rows; one applied is recorded on the row it made.
      state: c.revokedAt ? "revoked" as const : recorded ?? (new Date(c.createdAt).getTime() > rebuiltAt ? "waiting" : "inactive"),
      };
    }),
    dateReviews,
  };
}
