import { pollFor } from "./poll.ts";
import { createHmac } from "node:crypto";
import { config } from "@aihot/backend/config";
import { tag } from "./setup.ts";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { sql, closeDb } from "@aihot/backend/db";
import { createSource, updateSource } from "@aihot/backend/admin/sources";
import { overrideFields, rerun, setSeoIndexed, setVisibility } from "@aihot/backend/admin/content";
import { upsertMaterial } from "@aihot/backend/content/materials";
import { publishArticle } from "@aihot/backend/publication/publish";
import { getBoss, stopBoss } from "@aihot/backend/jobs/queue";
import { sha256 } from "@aihot/backend/lib/ids";
import { ADMIN } from "@aihot/site";
import { buildApp } from "../apps/api/src/app.ts";
import { registerAdmin } from "../apps/api/src/routes/admin.ts";

const T = tag();
const sourceId = `admin-${T}`;
await sql`INSERT INTO sources (id, name, kind, tier) VALUES (${sourceId}, 'Admin review', 'rss', 'T1')`;
const app = await buildApp();
// The engine's admin API, which a site without admin pages does not mount.
if (!ADMIN) registerAdmin(app);
after(async () => { await app.close(); await stopBoss(); await closeDb(); });

async function article() {
  return (await upsertMaterial({ sourceId, url: `https://example.com/${tag()}`, title: "审查材料", bodyText: "正文", bodyStatus: "ok", via: "fetch", publishedAt: new Date(Date.now() - 60_000) })).articleId;
}

test("concurrent source intake creates one source for the same feed", async () => {
  const blocker = await sql.reserve();
  await blocker`BEGIN`;
  await blocker`LOCK TABLE sources IN SHARE MODE`;
  const pending = Promise.all(Array.from({ length: 4 }, (_, i) => createSource({
    id: `intake-${T}-${i}`, name: "Same feed", kind: "rss", config: { feedUrl: `https://example.com/feed-${T}` },
  }, "test")));
  try {
    // Hold inserts until all four requests have reached a lock: reproduce simultaneous clicks,
    // independently of how quickly the database happens to execute their duplicate checks.
    await pollFor(async () => {
      const [waiting] = await sql`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`;
      return waiting!.n === 4;
    }, "concurrent requests to reach the database lock");
  } finally {
    await blocker`ROLLBACK`;
    blocker.release();
  }
  const results = await pending;
  assert.equal(results.filter((r) => r.created).length, 1);
  const created = results.find((r) => r.created)!;
  assert.ok(created.created);
  for (const result of results) if (!result.created) assert.equal(result.duplicate.id, created.source.id);
});

test("a source transaction rolled back at commit leaves no successful audit entry", async () => {
  await sql.unsafe(`CREATE FUNCTION refuse_admin_source_commit() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN IF NEW.name = 'refuse-admin-commit' THEN RAISE EXCEPTION 'refused at commit'; END IF; RETURN NEW; END $$`);
  await sql.unsafe(`CREATE CONSTRAINT TRIGGER refuse_admin_source_commit AFTER UPDATE ON sources
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION refuse_admin_source_commit()`);
  try {
    const [before] = await sql`SELECT updated_at FROM sources WHERE id = ${sourceId}`;
    await assert.rejects(updateSource(sourceId, { patch: { name: "refuse-admin-commit" }, version: (before!.updated_at as Date).toISOString() }, "test-rollback"), /refused at commit/);
    const rows = await sql`SELECT 1 FROM audit_log WHERE actor = 'test-rollback'`;
    assert.equal(rows.length, 0);
  } finally {
    await sql.unsafe("DROP TRIGGER refuse_admin_source_commit ON sources; DROP FUNCTION refuse_admin_source_commit()");
  }
});

test("content corrections, public projection and audit either commit together or remain retryable", async () => {
  const id = await article();
  await publishArticle(id);
  await sql.unsafe(`CREATE FUNCTION refuse_admin_audit() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN IF NEW.actor = 'test-refuse-audit' THEN RAISE EXCEPTION 'audit unavailable'; END IF; RETURN NEW; END $$`);
  await sql.unsafe("CREATE TRIGGER refuse_admin_audit BEFORE INSERT ON audit_log FOR EACH ROW EXECUTE FUNCTION refuse_admin_audit()");
  try {
    for (const write of [
      () => overrideFields(id, { fields: { title: "更正标题" }, version: 0, reason: "校正" }, "test-refuse-audit"),
      () => setVisibility(id, { visibility: "withdrawn", version: 0, reason: "校正" }, "test-refuse-audit"),
    ]) {
      await assert.rejects(write(), /audit unavailable/);
      assert.equal((await sql`SELECT 1 FROM editorial_overrides WHERE article_id = ${id}`).length, 0);
      const [p] = await sql`SELECT title, visibility FROM publications WHERE article_id = ${id}`;
      assert.equal(p!.title, "审查材料");
      assert.equal(p!.visibility, "public");
    }
  } finally {
    await sql.unsafe("DROP TRIGGER refuse_admin_audit ON audit_log; DROP FUNCTION refuse_admin_audit()");
  }
  await overrideFields(id, { fields: { title: "更正标题" }, version: 0, reason: "校正" }, "test");
  await assert.rejects(setVisibility(id, { visibility: "withdrawn", version: 0, reason: "过期页面" }, "test"), { code: "conflict" });
  const [p] = await sql`SELECT title, visibility FROM publications WHERE article_id = ${id}`;
  assert.equal(p!.title, "更正标题");
  assert.equal(p!.visibility, "public");
});

test("repeating a completed command returns its job without resetting newer processing or a manual detach", async () => {
  await getBoss();
  for (const step of ["analyze", "extract", "group"] as const) {
    const id = await article();
    const key = `request-${step}-${T}`;
    const first = await rerun(id, step, key, "test");
    assert.ok(first?.jobId);
    await sql`UPDATE pgboss.job SET state = 'completed', completed_on = now() WHERE id = ${first.jobId}`;
    await sql`UPDATE articles SET processing_state = 'analyzed', revision = revision + 1 WHERE id = ${id}`;
    await sql`INSERT INTO grouping_overrides (article_id, reason, actor) VALUES (${id}, 'later manual detach', 'test')`;
    const again = await rerun(id, step, key, "test");
    assert.deepEqual(again, first);
    const [state] = await sql`SELECT processing_state FROM articles WHERE id = ${id}`;
    assert.equal(state!.processing_state, "analyzed");
    assert.equal((await sql`SELECT 1 FROM grouping_overrides WHERE article_id = ${id}`).length, 1);
    assert.equal((await sql`SELECT 1 FROM audit_log WHERE request_id = ${key}`).length, 1);
  }
});

test("a rejected SEO correction leaves both the decision and public indexing unchanged", async () => {
  const id = await article();
  await sql`INSERT INTO analyses (article_id, input_revision, origin, relevance, summary_zh, selected)
            VALUES (${id}, 1, 'rule', 'pass', '可收录的正文摘要', false)`;
  await publishArticle(id);
  const [before] = await sql`SELECT seo_indexed_at, seo_excluded_at, indexable FROM publications WHERE article_id = ${id}`;
  await sql.unsafe(`CREATE FUNCTION refuse_admin_seo_audit() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN IF NEW.actor = 'test-refuse-seo' THEN RAISE EXCEPTION 'audit unavailable'; END IF; RETURN NEW; END $$`);
  await sql.unsafe("CREATE TRIGGER refuse_admin_seo_audit BEFORE INSERT ON audit_log FOR EACH ROW EXECUTE FUNCTION refuse_admin_seo_audit()");
  try {
    await assert.rejects(setSeoIndexed(id, { indexed: true, reason: "人工收录" }, "test-refuse-seo"), /audit unavailable/);
    const [after] = await sql`SELECT seo_indexed_at, seo_excluded_at, indexable FROM publications WHERE article_id = ${id}`;
    assert.deepEqual(after, before);
  } finally {
    await sql.unsafe("DROP TRIGGER refuse_admin_seo_audit ON audit_log; DROP FUNCTION refuse_admin_seo_audit()");
  }
  await setSeoIndexed(id, { indexed: true, reason: "人工收录" }, "test");
  const [indexed] = await sql`SELECT seo_indexed_at, seo_excluded_at, indexable FROM publications WHERE article_id = ${id}`;
  assert.ok(indexed!.seo_indexed_at);
  assert.equal(indexed!.seo_excluded_at, null);
  assert.equal(indexed!.indexable, true);
  await setSeoIndexed(id, { indexed: false, reason: "取消收录" }, "test");
  const [excluded] = await sql`SELECT seo_indexed_at, seo_excluded_at, indexable FROM publications WHERE article_id = ${id}`;
  assert.equal(excluded!.seo_indexed_at, null);
  assert.ok(excluded!.seo_excluded_at);
  assert.equal(excluded!.indexable, false);
});

test("bad admin input is a client error and never starts processing", async () => {
  const token = `admin-session-${T}`;
  const [user] = await sql`INSERT INTO admin_users (display_name) VALUES ('Review') RETURNING id`;
  config.adminPassword = "admin-corrections-test-password";
  const binding = createHmac("sha256", process.env.SESSION_SECRET!).update(JSON.stringify(["admin-session-v1", "password", config.adminPassword])).digest("hex");
  await sql`INSERT INTO admin_sessions (id_hash, user_id, csrf_token, expires_at, auth_method, auth_binding) VALUES (${sha256(token)}, ${user!.id}, 'review-csrf', now() + interval '1 hour', 'password', ${binding})`;
  const headers = { cookie: `aihot_admin=${token}`, "x-csrf-token": "review-csrf", "idempotency-key": `invalid-${T}` };
  const source = await app.inject({ method: "POST", url: "/api/admin/sources", headers, payload: { id: "bad" } });
  assert.equal(source.statusCode, 400);
  const id = await article();
  await sql`UPDATE articles SET processing_state = 'analyzed' WHERE id = ${id}`;
  const response = await app.inject({ method: "POST", url: `/api/admin/content/${id}/rerun`, headers, payload: { step: "typo" } });
  assert.equal(response.statusCode, 400);
  const [state] = await sql`SELECT processing_state FROM articles WHERE id = ${id}`;
  assert.equal(state!.processing_state, "analyzed");
});

test("contentChain sees provenance audits, tag override keeps entity:* and modelsOverview prices retired models by recorded service", async () => {
  const { contentChain } = await import("@aihot/backend/admin/content");
  const { modelsOverview } = await import("@aihot/backend/admin/models");
  const { audit } = await import("@aihot/backend/audit");
  const id = await article();
  await sql`INSERT INTO analyses (article_id, input_revision, origin, relevance, summary_zh, tags, subjects, selected)
            VALUES (${id}, 1, 'rule', 'pass', '摘要', ARRAY['融资'], ARRAY['openai'], false)`;
  await sql`INSERT INTO editorial_overrides (article_id, fields, reason, updated_by)
            VALUES (${id}, ${sql.json({ tags: ["开源/仓库"] })}, '人工改标签', 'test')`;
  await publishArticle(id);
  const [pub] = await sql<{ tags: string[] }[]>`SELECT tags FROM publications WHERE article_id = ${id}`;
  assert.ok(pub!.tags.includes("开源/仓库") && pub!.tags.includes("entity:openai"), "manual display tags keep entity:* topic membership");

  await audit("system", "article.attribution", `content:${id}`, "provenance", { sourceId: "old" }, { sourceId: "new" });
  const chain = await contentChain(id);
  assert.ok(chain!.history.some((h) => h.action === "article.attribution"), "provenance audit is visible on contentChain");

  await sql`INSERT INTO service_prices (service, model, currency, input_per_mtok, output_per_mtok)
            VALUES ('deepseek', ${`retired-${T}`}, 'CNY', 2, 4) ON CONFLICT DO NOTHING`;
  const [rcpt] = await sql<{ id: number }[]>`INSERT INTO receipts (logical_key, service, purpose, subject, status, request)
            VALUES (${`retired:${T}`}, 'deepseek', 'summarize_article', ${`article:${id}`}, 'received', ${sql.json({ promptVersion: "v1" })}) RETURNING id`;
  await sql`INSERT INTO receipt_attempts (receipt_id, attempt, service, status, origin, model, latency_ms, usage)
            VALUES (${rcpt!.id}, 1, 'deepseek', 'received', 'live', ${`retired-${T}`}, 100, ${sql.json({ prompt_tokens: 1_000_000, completion_tokens: 500_000 })})`;
  const overview = await modelsOverview(7);
  const row = overview.capabilities.find((c) => c.key === "summarize")?.usage.find((u) => u.model === `retired-${T}`);
  assert.equal(row?.service, "deepseek");
  assert.deepEqual(row?.estimate, { amount: 4, currency: "CNY" });
});

test("the retired push silencing is no longer a correction (#34)", async () => {
  const id = await article();
  await publishArticle(id);
  await assert.rejects(overrideFields(id, { fields: { silent: true }, version: 0, reason: "精选推送已停用" }, "test"), /silent|Unrecognized/);
  assert.equal((await sql`SELECT 1 FROM editorial_overrides WHERE article_id = ${id}`).length, 0);
});


test("38-F2 bounded retirement removes only selected state and preserves valid overrides", async () => {
  const { retireSelectedState } = await import("../scripts/retire-selected-state.ts");
  const ids = [await article(), await article(), await article()];
  await sql`INSERT INTO settings (key, value) VALUES ('selected_ledger_epoch', '"obsolete"'), ('retirement-valid', '{"enabled":true}')`;
  for (const id of ids) await sql`INSERT INTO editorial_overrides (article_id, fields, visibility, reason, version, updated_by)
    VALUES (${id}, ${sql.json({ silent: true, titleZh: "保留标题", selected: false })}, 'summary-only', '保留原因', 7, 'human')`;
  const before = await sql`SELECT * FROM editorial_overrides WHERE article_id IN ${sql(ids)} ORDER BY article_id`;
  assert.deepEqual(await retireSelectedState(sql, false, 2), { epoch: 1, overrides: 3 });
  assert.deepEqual(await sql`SELECT * FROM editorial_overrides WHERE article_id IN ${sql(ids)} ORDER BY article_id`, before);
  assert.deepEqual(await retireSelectedState(sql, true, 2), { epoch: 1, overrides: 2 });
  assert.deepEqual(await retireSelectedState(sql, true, 2), { epoch: 0, overrides: 1 });
  assert.deepEqual(await retireSelectedState(sql, true, 2), { epoch: 0, overrides: 0 });
  const after = await sql`SELECT * FROM editorial_overrides WHERE article_id IN ${sql(ids)} ORDER BY article_id`;
  assert.deepEqual([...after], before.map(row => ({ ...row, fields: { titleZh: "保留标题", selected: false } })));
  assert.equal((await sql`SELECT value FROM settings WHERE key = 'retirement-valid'`)[0]!.value.enabled, true);
});


test("collection outcomes API protects private data and strictly validates Beijing dates", async () => {
  const saved = config.devAdmin;
  try {
    config.devAdmin = null;
    const denied = await app.inject({ url: "/api/admin/runs/outcomes?day=2025-02-03" });
    assert.equal(denied.statusCode, 401);
    assert.equal(denied.headers["cache-control"], "no-store");
    config.devAdmin = { displayName: "outcomes-test" };
    for (const query of ["", "?day=", "?day=2025-02-30", "?day=2025-2-03", "?day=9999-01-01", "?day=2025-02-03&day=2025-02-03", "?day[]=2025-02-03"]) {
      const invalid = await app.inject({ url: `/api/admin/runs/outcomes${query}` });
      assert.equal(invalid.statusCode, 400, query);
      assert.equal(invalid.headers["cache-control"], "no-store");
    }
    const valid = await app.inject({ url: "/api/admin/runs/outcomes?day=2024-02-29" });
    assert.equal(valid.statusCode, 200);
    assert.equal(valid.json().day, "2024-02-29");
    assert.equal(valid.headers["cache-control"], "no-store");
    assert.equal((await app.inject({ url: "/api/site/runs/outcomes?day=2024-02-29" })).statusCode, 404);
  } finally { config.devAdmin = saved; }
});
