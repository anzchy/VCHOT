import { beijingDate } from "@aihot/contracts/time";
import type { CollectionFunding } from "@aihot/contracts/admin";
import { sql } from "@aihot/backend/db";
import {
  compositeCondition,
  listedCondition,
} from "@aihot/backend/publication/scope";
import { publicSourceName } from "@aihot/backend/publication/rules";
import { fundingReportSubject, type FundingReport } from "./merge.ts";
import { roundIsCurrent } from "./rounds.ts";

export async function readFundingCollectionOutcomes(
  day: string,
  articleIds: string[],
  now: Date,
): Promise<CollectionFunding> {
  const rounds = await sql<
    {
      id: number;
      day: string;
      article_ids: string[];
      source_ids: string[];
      publishers: string[];
      primary_article_id: string;
      date_status: string;
    }[]
  >`
    SELECT r.id, r.primary_article_id, r.date_status, r.disclosed_on::text AS day,
      array_agg(DISTINCT p.article_id) AS article_ids,
      ARRAY(SELECT DISTINCT d.source_id FROM article_discoveries d JOIN funding_round_articles fm ON fm.article_id=d.article_id WHERE fm.round_id=r.id) AS source_ids,
      ARRAY(SELECT DISTINCT ds.name FROM article_discoveries d JOIN funding_round_articles fm ON fm.article_id=d.article_id JOIN sources ds ON ds.id=d.source_id WHERE fm.round_id=r.id) AS publishers
    FROM funding_rounds r JOIN funding_round_articles main ON main.round_id=r.id AND main.article_id=r.primary_article_id
    JOIN funding_round_articles members ON members.round_id=r.id
    JOIN publications p ON p.article_id=members.article_id JOIN sources s ON s.id=p.source_id
    WHERE (r.disclosed_on=${day}::date OR EXISTS (SELECT 1 FROM funding_round_articles focus WHERE focus.round_id=r.id AND focus.article_id=ANY(${articleIds}::text[])))
      AND r.disclosed_on <= ${beijingDate(now)}::date
      AND ${roundIsCurrent(now)}
    GROUP BY r.id`;
  const reports = articleIds.length
    ? await sql<
        (FundingReport & {
          category: string | null;
          visibility: string | null;
          listed: boolean;
          editorial: boolean;
          no_date: boolean;
          date_verdict: string | null;
        })[]
      >`
    SELECT a.id AS article_id,a.revision,coalesce(p.title,a.title) AS title,p.summary,
      coalesce(p.published_at,a.published_at,a.discovered_at) AS published_at,a.discovered_at,
      coalesce(p.tags,'{}') AS tags,false AS date_only,${compositeCondition()} AS composite,
      p.category,p.visibility,coalesce(${listedCondition(now)},false) AS listed,s.participation_mode='editorial' AS editorial,
      (p.published_at IS NULL) AS no_date, CASE WHEN fr.revision = p.revision THEN fr.verdict END AS date_verdict
    FROM articles a JOIN sources s ON s.id=a.source_id LEFT JOIN publications p ON p.article_id=a.id
    LEFT JOIN funding_date_reviews fr ON fr.article_id=a.id
    WHERE a.id=ANY(${articleIds})`
    : [];
  const articles: CollectionFunding["articles"] = {};
  const memberships = new Map<
    string,
    { roundIds: number[]; duplicate: boolean; datePending: boolean; excluded: boolean }
  >();
  for (const round of rounds) {
    for (const id of round.article_ids) {
      const membership = memberships.get(id) ?? {
        roundIds: [],
        duplicate: false,
        datePending: false,
        excluded: false,
      };
      membership.excluded ||= round.date_status === "excluded";
      membership.datePending ||= round.date_status === "pending";
      membership.roundIds.push(round.id);
      membership.duplicate ||= id !== round.primary_article_id;
      memberships.set(id, membership);
    }
  }
  for (const report of reports) {
    const membership = memberships.get(report.article_id);
    const roundIds = membership?.roundIds ?? [];
    const subject = fundingReportSubject(report);
    let reason: string | null = null;
    if (report.visibility === "withdrawn") reason = "withdrawn";
    else if (report.visibility === null) reason = "pending-publication";
    else if (report.no_date) reason = "no-date";
    else if (!report.listed || !report.editorial) reason = "not-listed";
    else if (subject.reason) reason = subject.reason;
    else if (report.category !== "funding" && subject.company)
      reason = "suspected-missed";
    else if (report.date_verdict === "historical") reason = "旧闻";
    else if (membership?.excluded) reason = "operator-excluded";
    else if (membership?.datePending) reason = "date-pending";
    else if (!roundIds.length) reason = "not-confirmed";
    else if (membership?.duplicate) reason = "duplicate-report";
    articles[report.article_id] = { roundIds, reason };
  }
  // Rounds held for review are not counted until it is settled (issue #69), nor those an operator excluded (#72).
  const selected = rounds.filter((r) => r.day === day && r.date_status === "current");
  const sourceCounts = new Map<
    string,
    { rounds: number; uniqueRounds: number }
  >();
  const publishers = new Map<
    string,
    { rounds: number; uniqueRounds: number }
  >();
  for (const r of selected) {
    const sources = [...new Set(r.source_ids)];
    const names = [...new Set(r.publishers.map(publicSourceName))];
    for (const id of sources) {
      const c = sourceCounts.get(id) ?? { rounds: 0, uniqueRounds: 0 };
      c.rounds++;
      if (sources.length === 1) c.uniqueRounds++;
      sourceCounts.set(id, c);
    }
    for (const name of names) {
      const c = publishers.get(name) ?? { rounds: 0, uniqueRounds: 0 };
      c.rounds++;
      if (names.length === 1) c.uniqueRounds++;
      publishers.set(name, c);
    }
  }
  return {
    articles,
    rounds: selected.map((r) => ({
      id: r.id,
      disclosedOn: r.day,
      articleIds: r.article_ids,
    })),
    sources: [...sourceCounts].map(([sourceId, c]) => ({ sourceId, ...c })),
    publishers: [...publishers].map(([publisher, c]) => ({ publisher, ...c })),
  };
}
