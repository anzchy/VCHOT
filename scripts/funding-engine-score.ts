import { beijingDate } from "@aihot/contracts/time";
import { fundingReportSubject, mergeFundingReports, type FundingReport } from "../modules/funding/backend/merge.ts";
import { mergeFundingRumours } from "../modules/funding/backend/rumours.ts";
import { amountText, days, nameKey, normalizeName } from "./funding-prototype.ts";
import type { Sample, Suite } from "./eval-funding-engine.ts";

type Round = ReturnType<typeof mergeFundingReports>["rounds"][number];
type Rumour = ReturnType<typeof mergeFundingRumours>[number];
type Measure = ReturnType<typeof measure>;
type Verdict = "通过" | "失败" | "样本不足" | "报数";

function measure(n: number, d: number, gate = "报数", min: number | null = null, verdict: Verdict = "报数") {
  return { n, d, rate: d ? Math.round(n / d * 1000) / 1000 : null, gate, min, verdict };
}
function ratio(n: number, d: number, line: number, min: number, direction: "≥" | "≤" = "≥", missingGold = 0) {
  const passes = direction === "≥" ? n / d >= line : n / d <= line;
  return measure(n, d, direction + " " + line * 100 + "%", min,
    d < min ? "样本不足" : !passes ? "失败" : missingGold ? "样本不足" : "通过");
}
function zero(n: number, d: number, min: number, complete = true) {
  return measure(n, d, "= 0", min, n ? "失败" : d < min || !complete ? "样本不足" : "通过");
}

// Remove a trailing RMB marker before the legacy comparison strips a redundant unit 元.
const comparableAmount = (text: string) => amountText(text.replace(/人民币\s*$/, ""));
const aliases = (gold: string) => new Set(gold.split("/").map(nameKey));
const companyMatches = (called: string, gold: string) => aliases(gold).has(nameKey(called));
const byMember = <T extends { members: FundingReport[] }>(rows: readonly T[]) =>
  new Map(rows.flatMap((row) => row.members.map((member) => [member.article_id, row] as const)));

function singleton(report: FundingReport) {
  const { rounds: [row] } = mergeFundingReports([report]);
  const { company, reason } = fundingReportSubject(report);
  const [rumour] = mergeFundingRumours([report], row ? [row] : []);
  const kind = row ? "confirmed" : rumour ? "rumour" : reason === "负面进展" ? "negative"
    : reason === "汇总标题" || reason === "标题列出多家公司" || reason === "复合范围且标题没有单笔交易的证据" ? "roundup" : "skipped";
  return { kind, reason, company, label: row?.mergeKey ?? rumour?.mergeKey ?? null,
    amount: row?.fields.amount?.text ?? null, investors: row?.fields.investors ?? [] };
}

type Detail = Sample & { called: ReturnType<typeof singleton>; confirmedRowId: string | null; rumourRowId: string | null };

function fieldScores(detail: readonly Detail[], minimum: Minimum) {
  const counts = { company: [0, 0, 0, 0, 0], label: [0, 0, 0, 0, 0],
    amount: [0, 0, 0, 0, 0], investors: [0, 0, 0, 0, 0] };
  let investorGold = 0, investorFound = 0;
  for (const { gold, called } of detail) {
    const real = gold?.kind === "confirmed";
    const names = gold?.investors?.map(normalizeName);
    const readNames = called.investors.map(normalizeName);
    if (real && names) {
      investorGold += names.length;
      investorFound += names.filter((name) => readNames.includes(name)).length;
    }
    const fields = {
      company: [!!called.company, gold?.company, !!(called.company && gold?.company && companyMatches(called.company, gold.company))],
      label: [!!called.label && called.label !== "未标注", gold?.label === "未标注" ? null : gold?.label, called.label === gold?.label],
      amount: [!!called.amount, gold?.amount, !!(called.amount && gold?.amount && comparableAmount(called.amount) === comparableAmount(gold.amount))],
      investors: [!!readNames.length, names && (names.length || null), readNames.every((name) => names?.includes(name))],
    } as const;
    for (const key of Object.keys(counts) as (keyof typeof counts)[]) {
      const [read, expected, same] = fields[key];
      const c = counts[key];
      if (real && expected) c[2]++;
      if (real && expected === undefined) c[4]++;
      if (!read || called.kind !== "confirmed") continue;
      if (!gold || (real && expected === undefined)) { c[3]++; continue; }
      c[1]++;
      if (real && expected && same) c[0]++;
    }
  }
  return {
    precision: Object.fromEntries(Object.entries(counts).map(([raw, [n, d, , unevaluable]]) => {
      const field = raw as keyof typeof counts;
      return [field, { ...ratio(n, d, field === "company" || field === "label" ? 0.95 : 0.9, minimum[field], "≥", unevaluable),
        unevaluable, predicted: d + unevaluable }];
    })) as Record<keyof typeof counts, Measure & { unevaluable: number; predicted: number }>,
    fill: Object.fromEntries(Object.entries(counts).map(([field, [n, , d, , missingGold]]) =>
      [field, { ...measure(n, d), missingGold }])),
    investorRecall: measure(investorFound, investorGold),
  };
}

type Minimum = typeof import("./eval-funding-engine.ts").minimum;

function groupScores(detail: readonly Detail[], rounds: readonly Round[], minimum: Minimum) {
  const labels = new Map(detail.map((item) => [item.report.article_id, item.gold]));
  const mergedRows = rounds.filter((row) => row.members.length > 1).map((row) => {
    const members = row.members.map(({ article_id: id }) => ({ id, gold: labels.get(id) ?? null }));
    const missing = members.filter(({ gold }) => !gold || (gold.kind === "confirmed" && !gold.round)).map(({ id }) => id);
    const distinct = new Set(members.flatMap(({ gold }) => gold?.kind === "confirmed" && gold.round ? [gold.round] : []));
    const wrong = distinct.size > 1 || members.some(({ gold }) => gold && gold.kind !== "confirmed");
    return { id: row.main.article_id, company: row.company, label: row.mergeKey, members, missing,
      verdict: wrong ? "失败" : missing.length ? "样本不足" : "通过" };
  });
  const wrongMergeRows = mergedRows.filter((row) => row.verdict === "失败");
  const unauditedMergeRows = mergedRows.filter((row) => row.missing.length > 0);
  const clusters = new Map<string, Detail[]>();
  for (const item of detail) {
    const gold = item.gold;
    if (gold?.kind !== "confirmed" || !gold.round) continue;
    const cluster = clusters.get(gold.round);
    if (cluster) cluster.push(item);
    else clusters.set(gold.round, [item]);
  }
  const splitRows = [...clusters].map(([round, members]) => {
    const built = members.filter((item) => item.confirmedRowId !== null);
    const rowIds = [...new Set(built.flatMap((item) => item.confirmedRowId ?? []))];
    const missing = members.filter((item) => item.confirmedRowId === null).map((item) => item.report.article_id);
    const dates = built.map((item) => beijingDate(item.report.published_at)).sort();
    const names = built.flatMap((item) => item.gold?.company ? [aliases(item.gold.company)] : []);
    const labels = built.flatMap((item) => item.gold?.label ?? []);
    let split = "未拆";
    if (rowIds.length > 1) {
      const within = days(dates[0]!, dates.at(-1)!) <= 30;
      const namesMeet = names.every((a) => names.every((b) => [...a].some((alias) => b.has(alias))));
      if (!within || !namesMeet || new Set(labels).size > 1) split = "规则内拆分";
      else if (names.length !== built.length || labels.length !== built.length) split = "缺少拆分标注";
      else split = "误拆";
    }
    return { round, members: members.map((item) => item.report.article_id), built: built.length, rowIds, missing, split };
  });
  const multi = splitRows.filter((row) => row.built >= 2);
  const missingRound = detail.filter(({ gold }) => !gold || (gold.kind === "confirmed" && !gold.round)).length;
  const unknownSplits = multi.filter((row) => row.split === "缺少拆分标注").length;
  return {
    wrongMerges: zero(wrongMergeRows.length, mergedRows.length, minimum.merges, !unauditedMergeRows.length),
    mergedRows, wrongMergeRows, unauditedMergeRows,
    recall: ratio(splitRows.filter((row) => row.rowIds.length > 0).length, splitRows.length, 0.9, minimum.rounds, "≥", missingRound),
    misSplit: { ...ratio(multi.filter((row) => row.split === "误拆").length, multi.length, 0.1, minimum.multiRounds, "≤",
      missingRound + unknownSplits), unknownSplits },
    ruleInternalSplit: measure(multi.filter((row) => row.split === "规则内拆分").length, multi.length),
    clusters: splitRows,
  };
}

function classification(detail: readonly Detail[], built: ReadonlyMap<string, Round>, rumours: ReadonlyMap<string, Rumour>, minimum: Minimum) {
  const trueRumours = detail.filter(({ gold }) => gold?.kind === "rumour");
  const confusers = detail.filter(({ gold }) => gold?.kind === "confirmed" || gold?.kind === "negative");
  const negatives = detail.filter(({ gold }) => gold?.kind === "negative");
  const roundups = detail.filter(({ gold }) => gold?.kind === "roundup");
  const controls = detail.filter(({ gold }) => gold?.kind === "confirmed");
  const unlabelled = detail.filter(({ gold }) => !gold).length;
  const kept = controls.filter((entry) => entry.confirmedRowId !== null);
  const pairs = { inside: [0, 0], outside: [0, 0] };
  const pairDetail = [];
  const byId = new Map(detail.map((entry) => [entry.report.article_id, entry]));
  const controlByPair = new Map<string, Detail[]>();
  for (const entry of controls) {
    const pair = entry.gold?.pair;
    if (pair) controlByPair.set(pair, [...(controlByPair.get(pair) ?? []), entry]);
  }
  for (const entry of trueRumours) {
    const pair = entry.gold?.pair;
    const own = pair && controlByPair.get(pair);
    if (!own) continue;
    const id = entry.report.article_id;
    const first = own.map(({ report }) => beijingDate(report.published_at)).sort()[0]!;
    const gap = days(beijingDate(entry.report.published_at), first);
    const link = rumours.get(id)?.confirmationArticleId ?? null;
    const target = link ? built.get(link) : undefined;
    const correct = gap >= 0 && gap <= 60
      ? !!target?.members.every((m) => {
        const gold = byId.get(m.article_id)?.gold;
        return gold?.kind === "confirmed" && gold.pair === pair;
      }) : !link;
    const bucket = gap >= 0 && gap <= 60 ? pairs.inside : pairs.outside;
    bucket[1]++;
    if (correct) bucket[0]++;
    pairDetail.push({ id, pair, gap, link, correct });
  }
  const correctRumours = trueRumours.filter((entry) => entry.rumourRowId !== null).length;
  const byTrap = new Map<string, { n: number; misread: number }>();
  for (const { gold, called } of confusers) {
    const trap = gold?.trap ?? (gold?.kind === "negative" ? "negative" : "none");
    const score = byTrap.get(trap) ?? { n: 0, misread: 0 };
    score.n++;
    if (called.kind !== gold?.kind) score.misread++;
    byTrap.set(trap, score);
  }
  return {
    falseRumours: zero(confusers.filter((entry) => entry.rumourRowId !== null).length, confusers.length, minimum.confusers,
      !unlabelled && trueRumours.length >= minimum.rumours),
    rumourRecall: measure(correctRumours, trueRumours.length, "报数", minimum.rumours),
    rumourPrecision: measure(correctRumours, detail.filter((entry) => entry.gold && entry.rumourRowId !== null).length),
    truthsInConfirmedRows: measure(trueRumours.filter((entry) => entry.confirmedRowId !== null).length, trueRumours.length),
    negativesInConfirmedRows: zero(negatives.filter((entry) => entry.confirmedRowId !== null).length, negatives.length,
      minimum.negatives, !unlabelled && controls.length >= minimum.controls),
    roundupsInConfirmedRows: zero(roundups.filter((entry) => entry.confirmedRowId !== null).length, roundups.length,
      minimum.roundups, !unlabelled && controls.length >= minimum.controls),
    controlsKept: measure(kept.length, controls.length, "报数", minimum.controls),
    singleKeptWithItsCompany: measure(kept.filter((entry) => {
      const company = built.get(entry.report.article_id)!.company;
      return entry.gold?.company && companyMatches(company, entry.gold.company);
    }).length, controls.filter((entry) => entry.gold?.company).length, "报数", minimum.controls),
    byTrap: Object.fromEntries(byTrap),
    pairsAbsorbedInsideWindow: measure(pairs.inside[0]!, pairs.inside[1]!),
    pairsLeftAloneOutsideWindow: measure(pairs.outside[0]!, pairs.outside[1]!),
    pairDetail,
  };
}

export function evaluate(samples: readonly Sample[], suite: Suite, minimum: Minimum, preflightInsufficient: boolean) {
  const input = samples.map(({ report }) => report);
  const { rounds, skipped } = mergeFundingReports(input);
  const rumours = mergeFundingRumours(input, rounds);
  const confirmedByMember = byMember(rounds);
  const rumourByMember = byMember(rumours);
  const sources = new Map(samples.map(({ report, source }) => [report.article_id, source]));
  const membersOf = (members: FundingReport[]) => members.map((report) => ({
    id: report.article_id, revision: report.revision, source: sources.get(report.article_id)!,
  }));
  const detail = samples.map((sample): Detail => {
    const { report } = sample;
    return { ...sample, called: singleton(report), confirmedRowId: confirmedByMember.get(report.article_id)?.main.article_id ?? null,
      rumourRowId: rumourByMember.get(report.article_id)?.main.article_id ?? null };
  });
  const grouping = groupScores(detail, rounds, minimum);
  const fields = fieldScores(detail, minimum);
  const classes = classification(detail, confirmedByMember, rumourByMember, minimum);
  const structural = { wrongMerges: grouping.wrongMerges };
  const hardGates = {
    audit: structural,
    dev: { ...structural, ...fields.precision },
    holdout: { ...structural, ...fields.precision },
    rumours: { falseRumours: classes.falseRumours },
    negatives: { negativesInConfirmedRows: classes.negativesInConfirmedRows },
    roundups: { roundupsInConfirmedRows: classes.roundupsInConfirmedRows },
  }[suite];
  const warningRemoval = suite === "holdout" ? { ...hardGates, recall: grouping.recall, misSplit: grouping.misSplit } : null;
  const zeroTolerance = {
    wrongMerges: grouping.wrongMerges,
    falseRumours: classes.falseRumours,
    negativesInConfirmedRows: classes.negativesInConfirmedRows,
    roundupsInConfirmedRows: classes.roundupsInConfirmedRows,
  };
  const zeroToleranceFailures = Object.entries(zeroTolerance).filter(([, gate]) => gate.n > 0).map(([key]) => key);
  const gates = Object.values(hardGates);
  const verdict = zeroToleranceFailures.length > 0 || gates.some((gate) => gate.verdict === "失败") ? "失败"
    : !preflightInsufficient && gates.every((gate) => gate.verdict === "通过") ? "通过" : "样本不足";
  return { verdict, hardGates, zeroToleranceFailures, warningRemoval, skipped,
    reports: detail.length, ...fields, grouping, classification: classes,
    kindErrors: measure(detail.filter(({ gold, called }) => gold && gold.kind !== called.kind).length,
      detail.filter(({ gold }) => gold).length),
    confirmedRows: rounds.map(({ main, members, companyKey, company, mergeKey, roundLabel, filterBucket, day, fields }) => {
      const amountReports = fields.amountReports.map((entry) => ({ ...entry, publisher: sources.get(entry.articleId)!.name }));
      return { id: main.article_id, day, companyKey, company, mergeKey, roundLabel, filterBucket, members: membersOf(members),
        ...fields, amountReports, amountDisclosures: fields.amountConflict ? amountReports : [] };
    }),
    rumourRows: rumours.map(({ main, day, members, companyKey, mergeKey, confirmationArticleId }) => ({
      id: main.article_id, day, companyKey, mergeKey, members: membersOf(members), confirmationArticleId,
    })),
    detail: detail.map(({ report, source, gold, ...calls }) => ({
      id: report.article_id, title: report.title, publishedAt: report.published_at, source, gold: gold ?? null, ...calls,
    })),
  };
}
