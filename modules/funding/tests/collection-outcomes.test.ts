import "../../../tests/setup.ts";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { closeDb, sql } from "@aihot/backend/db";
import { installModules } from "@aihot/backend/modules";
import { readCollectionOutcomes } from "@aihot/backend/admin/collection-outcomes";
import { upsertMaterial } from "@aihot/backend/content/materials";
import { publishArticle } from "@aihot/backend/publication/publish";
import { stopBoss } from "@aihot/backend/jobs/queue";
import { rebuildFundingRounds } from "../backend/rounds.ts";
import funding from "../server.ts";
installModules([funding]);
after(async () => {
  await stopBoss();
  await closeDb();
});
test("discovery day, disclosure day, guarded memberships and attempt spend stay separate", async () => {
  await sql`INSERT INTO sources (id,name,kind) VALUES ('account-a','甲源','rss'),('account-b','乙源','rss')`;
  const { articleId } = await upsertMaterial({
    sourceId: "account-a",
    url: "https://example.com/accounting",
    title: "星海科技完成A轮融资",
    bodyText: "正文",
    bodyStatus: "ok",
    via: "fetch",
    publishedAt: new Date("2025-02-01T10:00Z"),
    discoveredAt: new Date("2025-02-02T16:01Z"),
  });
  await sql`INSERT INTO article_discoveries(article_id,source_id,via,discovered_at) VALUES (${articleId},'account-a','ingest','2025-02-02T16:02Z'),(${articleId},'account-b','fetch','2025-02-02T16:03Z')`;
  await sql`INSERT INTO analyses(article_id,input_revision,origin,relevance,category,title_zh,summary_zh,score,selected) VALUES (${articleId},1,'rule','pass','funding','星海科技完成A轮融资','星海科技完成A轮融资',60,false)`;
  await publishArticle(articleId);
  await rebuildFundingRounds();
  let read = await readCollectionOutcomes("2025-02-03");
  assert.equal(read.articles.length, 1);
  assert.equal(read.articles[0]!.discoveries.length, 2);
  assert.equal(read.funding!.rounds.length, 0);
  assert.equal(read.articles[0]!.funding!.roundIds.length, 1);
  assert.equal(read.articles[0]!.funding!.reason, null);
  const disclosure = await readCollectionOutcomes("2025-02-01");
  assert.equal(disclosure.funding!.rounds.length, 1);
  assert.equal(
    disclosure.funding!.sources.find((s) => s.sourceId === "account-a")!
      .uniqueRounds,
    0,
  );
  assert.equal(disclosure.funding!.publishers.length, 2);
  assert.equal(disclosure.funding!.publishers[0]!.uniqueRounds, 0);
  await sql`UPDATE publications SET visibility='withdrawn' WHERE article_id=${articleId}`;
  read = await readCollectionOutcomes("2025-02-03");
  assert.equal(read.articles[0]!.funding!.reason, "withdrawn");
  assert.deepEqual(read.articles[0]!.funding!.roundIds, []);
  assert.equal(
    (await readCollectionOutcomes("2025-02-01")).funding!.rounds.length,
    0,
  );
  const [receipt] =
    await sql`INSERT INTO receipts(logical_key,service,model,purpose,subject,status,cost) VALUES ('account-cost','deepseek','account-model','analyze',${`article:${articleId}@1`},'completed',999) RETURNING id`;
  await sql`INSERT INTO service_prices(service,model,currency,input_per_mtok,output_per_mtok) VALUES ('deepseek','account-model','CNY',2,4)`;
  await sql`INSERT INTO receipt_attempts(receipt_id,attempt,service,model,status,started_at,cost,currency,cost_basis,usage) VALUES
    (${receipt!.id},1,'deepseek','account-model','failed','2025-02-02T16:01Z',1,'USD','actual',null),
    (${receipt!.id},2,'deepseek','account-model','received','2025-02-02T16:02Z',null,null,null,'{"prompt_tokens":1000000,"completion_tokens":0}'),
    (${receipt!.id},3,'deepseek','unpriced','unknown','2025-02-02T16:03Z',null,null,null,null)`;
  await sql`UPDATE articles SET processing_state='analyzed',processing_attempts=0 WHERE id=${articleId}`;
  read = await readCollectionOutcomes("2025-02-03");
  assert.equal(read.articles[0]!.retryOutcome, "recovered");
  assert.equal(read.costs.day.length, 3);
  assert.equal(
    read.costs.day.reduce((n, c) => n + c.attempts, 0),
    3,
  );
  assert.equal(read.costs.day.find((c) => c.basis === "actual")!.amount, 1);
  assert.equal(read.costs.day.find((c) => c.basis === "estimated")!.amount, 2);
  assert.equal(
    read.costs.day.find((c) => c.basis === "unpriced")!.amount,
    null,
  );
  assert.ok(!JSON.stringify(read).includes("999"));
  await assert.rejects(readCollectionOutcomes("2025-02-30"));
});
test("quality gaps and hidden reports never imply confirmed financing", async () => {
  const cases = [
    {
      title: "远航科技完成A轮融资",
      reason: "no-date",
      date: null,
      category: "funding",
    },
    {
      title: "传闻云舟科技拟完成A轮融资",
      reason: "传闻",
      date: new Date("2025-04-01T10:00Z"),
      category: "funding",
    },
    {
      title: "万山科技完成A轮融资",
      reason: "suspected-missed",
      date: new Date("2025-04-01T10:00Z"),
      category: "policy",
    },
    {
      title: "融资日报：多家公司融资消息汇总",
      reason: "汇总标题",
      date: new Date("2025-04-01T10:00Z"),
      category: "funding",
    },
    {
      title: "岩汀科技B轮融资告吹",
      reason: "负面进展",
      date: new Date("2025-04-01T10:00Z"),
      category: "funding",
    },
  ];
  const ids: string[] = [];
  for (const [i, c] of cases.entries()) {
    const { articleId } = await upsertMaterial({
      sourceId: "account-a",
      url: `https://example.com/gap-${i}`,
      title: c.title,
      bodyText: "正文",
      bodyStatus: "ok",
      via: "fetch",
      publishedAt: c.date,
      discoveredAt: new Date("2025-04-02T10:00Z"),
    });
    ids.push(articleId);
    await sql`INSERT INTO analyses(article_id,input_revision,origin,relevance,category,title_zh,summary_zh,score,selected) VALUES (${articleId},1,'rule','pass',${c.category},${c.title},${c.title},60,false)`;
    await publishArticle(articleId);
  }
  await rebuildFundingRounds();
  let read = await readCollectionOutcomes("2025-04-02");
  for (const [i, c] of cases.entries())
    assert.equal(
      read.articles.find((a) => a.id === ids[i])!.funding!.reason,
      c.reason,
    );
  await sql`UPDATE articles SET processing_state='failed',processing_error='extract: secret-token upstream response',processing_attempts=2 WHERE id=${ids[0]!}`;
  await sql`UPDATE publications SET visibility='summary-only' WHERE article_id=${ids[1]!}`;
  read = await readCollectionOutcomes("2025-04-02");
  assert.equal(
    read.articles.find((a) => a.id === ids[0])!.processingReason,
    "extract-failed",
  );
  assert.equal(
    read.articles.find((a) => a.id === ids[0])!.retryOutcome,
    "failed",
  );
  assert.equal(
    read.articles.find((a) => a.id === ids[1])!.funding!.reason,
    "not-listed",
  );
  assert.ok(!JSON.stringify(read).includes("secret-token"));
});

test("current projection revision guard hides the whole round and repeats do not multiply disclosure counts", async () => {
  const ids: string[] = [];
  for (let i = 0; i < 2; i++) {
    const { articleId } = await upsertMaterial({
      sourceId: "account-a",
      url: `https://example.com/repeat-${i}`,
      title: "银河科技完成B轮融资",
      bodyText: "正文",
      bodyStatus: "ok",
      via: "fetch",
      publishedAt: new Date("2025-05-01T10:00Z"),
      discoveredAt: new Date("2025-05-02T10:00Z"),
    });
    ids.push(articleId);
    await sql`INSERT INTO analyses(article_id,input_revision,origin,relevance,category,title_zh,summary_zh,score,selected) VALUES (${articleId},1,'rule','pass','funding','银河科技完成B轮融资','银河科技完成B轮融资',60,false)`;
    await publishArticle(articleId);
  }
  await rebuildFundingRounds();
  const read = await readCollectionOutcomes("2025-05-02");
  assert.equal(
    (await readCollectionOutcomes("2025-05-01")).funding!.rounds.length,
    1,
  );
  assert.equal(
    read.articles.filter((a) => a.funding!.reason === "duplicate-report")
      .length,
    1,
  );
  await sql`UPDATE publications SET revision=revision+1 WHERE article_id=${ids[0]!}`;
  assert.equal(
    (await readCollectionOutcomes("2025-05-01")).funding!.rounds.length,
    0,
  );
});
