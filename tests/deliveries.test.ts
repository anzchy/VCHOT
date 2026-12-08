import { pollFor } from "./poll.ts";
// Failure cases: concurrent claims duplicate a fact; an ambiguous webhook reply looks delivered;
// a retry bypasses target disable; enabling a group must not replay older items.
import { gate, tag } from "./setup.ts";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { config } from "@aihot/backend/config";
import { closeDb, sql } from "@aihot/backend/db";
import { deliverContent, resendDelivery } from "@aihot/backend/notify/deliver";

const T = tag();
const TARGET = `test-delivery-${T}`;
const WEBHOOK = "https://delivery.invalid/test";
const ids: number[] = [];
const requests: number[] = [];
let answer = async (_id: number) => Response.json({ code: 0 });

before(async () => {
  process.env.TEST_DELIVERY_WEBHOOK = WEBHOOK;
  // Exercise the live branch entirely in-process; any unexpected network request fails the test.
  globalThis.fetch = (async (input, init) => {
    assert.equal(String(input), WEBHOOK);
    const id = JSON.parse(String(init?.body)).card.id as number;
    requests.push(id);
    return answer(id);
  }) as typeof fetch;
  config.feishuContentPushEnabled = true;
  await sql`INSERT INTO notify_targets (key, purpose, kind, config_ref, enabled)
    VALUES (${TARGET}, 'content', 'feishu_webhook', 'TEST_DELIVERY_WEBHOOK', true)`;
});
const realFetch = globalThis.fetch;
after(async () => {
  globalThis.fetch = realFetch;
  config.feishuContentPushEnabled = false;
  await closeDb();
});

/** A delivery that sends the card it stored. */
async function delivery(status = "unknown", subjectKind = "test") {
  const [row] = await sql<{ id: number }[]>`INSERT INTO deliveries (target_key, subject_kind, subject_id, dedupe_key, status)
    VALUES (${TARGET}, ${subjectKind}, 'test', ${`${T}-${ids.length}`}, ${status}) RETURNING id`;
  ids.push(row.id);
  await sql`UPDATE deliveries SET payload = ${sql.json({ id: row.id })} WHERE id = ${row.id}`;
  return row.id;
}
const state = async (id: number) => (await sql<{ status: string; attempts: number; version: string }[]>`
  SELECT status, attempts, updated_at::text AS version FROM deliveries WHERE id = ${id}`)[0];
test("disabled pushes and missing credentials leave the retry available without sending", async () => {
  const id = await delivery();
  const before = await state(id);
  config.feishuContentPushEnabled = false;
  try { await assert.rejects(resendDelivery(id), /disabled/); }
  finally { config.feishuContentPushEnabled = true; }
  delete process.env.TEST_DELIVERY_WEBHOOK;
  try { await assert.rejects(resendDelivery(id), /webhook not configured/); }
  finally { process.env.TEST_DELIVERY_WEBHOOK = WEBHOOK; }
  assert.deepEqual(await state(id), before);
  assert.equal(requests.filter((n) => n === id).length, 0);
});

test("only an explicit webhook acknowledgement counts as delivered", async () => {
  for (const [reply, expected] of [
    [() => new Response("<html>proxy error</html>"), "unknown"],
    [() => Response.json({}), "unknown"],
    [() => Response.json(null), "unknown"],
    [() => Response.json({ code: 0 }, { status: 503 }), "unknown"],
    [() => Response.json({ code: 99 }), "failed"],
    [() => new Response("rejected", { status: 400 }), "failed"],
    [() => Response.json({ StatusCode: 0 }), "sent"],
    [() => Response.json({ code: 0 }), "sent"],
    [() => { throw new Error("connection lost"); }, "unknown"],
  ] as const) {
    const id = await delivery("failed");
    answer = async () => reply();
    try {
      assert.equal((await resendDelivery(id)).status, expected);
      assert.equal((await state(id)).status, expected);
    } finally { answer = async () => Response.json({ code: 0 }); }
  }
});

// The push of newly selected items is gone (#34); its stored cards were built for an item that may since
// have been withdrawn or corrected, and nothing checks them again.
test("a delivery of the removed selected push is not sent again", async () => {
  const id = await delivery("failed", "selected");
  const before = await state(id);
  await assert.rejects(resendDelivery(id), /不再重发/);
  assert.deepEqual(await state(id), before);
  assert.equal(requests.filter((n) => n === id).length, 0);
});

test("a disabled target cannot receive a manual retry", async () => {
  const id = await delivery();
  const before = await state(id);
  await sql`UPDATE notify_targets SET enabled = false WHERE key = ${TARGET}`;
  try {
    await assert.rejects(resendDelivery(id), /disabled|停用/);
    assert.deepEqual(await state(id), before);
    assert.equal(requests.filter((n) => n === id).length, 0);
  } finally { await sql`UPDATE notify_targets SET enabled = true WHERE key = ${TARGET}`; }
});

test("enabling a group excludes earlier content and includes content arriving at its activation time", async () => {
  const enabledAt = new Date(Date.now() - 60_000);
  const before = requests.length;
  await sql`UPDATE notify_targets SET enabled_at = ${enabledAt} WHERE key = ${TARGET}`;
  try {
    for (const [offset, expected] of [[-1, 0], [0, 1]] as const) {
      const id = `${T}-activation${offset}`;
      await deliverContent({ subjectKind: "test", subjectId: id, dedupeKey: id, contentAt: new Date(enabledAt.getTime() + offset), card: { id: 1000 + offset } });
      assert.equal(requests.length - before, expected, `arrival ${offset}ms relative to activation`);
      assert.equal((await sql`SELECT 1 FROM deliveries WHERE target_key = ${TARGET} AND subject_id = ${id}`).length, expected);
    }
  } finally { await sql`UPDATE notify_targets SET enabled_at = NULL WHERE key = ${TARGET}`; }
});

test("concurrent sibling claims reserve a target once, including the pending delivery", async () => {
  const blocker = gate<number>();
  const release = gate();
  const holding = sql.begin(async (tx) => {
    await tx`LOCK TABLE deliveries IN SHARE MODE`;
    blocker.open((await tx<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`)[0]!.pid);
    await release.promise;
  });
  const pid = await blocker.promise;
  const subjects = [`${T}-sibling-a`, `${T}-sibling-b`];
  const before = requests.length;
  const done = Promise.all(subjects.map((subjectId) => deliverContent({
    subjectKind: "test", subjectId, dedupeKey: subjectId, contentAt: new Date(), card: { id: 999 }, siblings: subjects,
  })));
  try {
    await pollFor(async () => {
      const [row] = await sql<{ n: number }[]>`WITH RECURSIVE waiting(pid) AS (
        SELECT pid FROM pg_stat_activity WHERE ${pid} = ANY(pg_blocking_pids(pid))
        UNION SELECT a.pid FROM pg_stat_activity a JOIN waiting w ON w.pid = ANY(pg_blocking_pids(a.pid))
      ) SELECT count(*)::int AS n FROM waiting`;
      return row!.n >= 2;
    }, "concurrent requests to reach the database lock");
  } finally { release.open(); await holding; }
  await done;
  assert.equal(requests.length - before, 1);
});
