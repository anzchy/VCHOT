// The landscape module as the site installs it (issue #106): its data answers previewers only, and its
// place-holding queue and nightly task leave nothing in the worker's queues while they are off.
import "../../../tests/setup.ts";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { closeDb } from "@aihot/backend/db";
import { getBoss, stopBoss, workModuleQueues } from "@aihot/backend/jobs/queue";
import { defineServerModule, installModules } from "@aihot/backend/modules";
import { SERVER_MODULES } from "@aihot/site/modules/server";
import { buildApp } from "../../../apps/api/src/app.ts";
import { registerSchedules } from "../../../apps/worker/src/schedules.ts";

const PREVIEWER = "landscape-previewer=yes";
installModules([...SERVER_MODULES, defineServerModule({ name: "previewers", preview: async (cookie) => cookie === PREVIEWER ? { name: "Previewer", actor: "test:previewer" } : null })]);
const app = await buildApp();
after(async () => { await app.close(); await stopBoss(); await closeDb(); });

test("the landscape list answers previewers and refuses anonymous readers", async () => {
  const denied = await app.inject("/api/landscape");
  assert.equal(denied.statusCode, 401);
  assert.doesNotMatch(denied.body, /landscapes/);
  const answer = await app.inject({ url: "/api/landscape", headers: { cookie: PREVIEWER } });
  assert.equal(answer.statusCode, 200);
  assert.deepEqual(answer.json(), { landscapes: [] });
  assert.equal(answer.headers["cache-control"], "private, no-cache");
});

test("the module declares its nightly matching task, and the worker neither schedules it nor opens its queue", async () => {
  const declared = SERVER_MODULES.find((m) => m.name === "landscape")?.schedules?.map((s) => s.name);
  assert.deepEqual(declared, ["landscape.match-daily"]);
  const boss = await getBoss();
  await registerSchedules(boss);
  await workModuleQueues(boss);
  const queues = (await boss.getQueues()).map((q) => q.name);
  assert.ok(queues.includes("cron.funding.rebuild-daily") && queues.includes("funding.rebuild"), "the other module's jobs run");
  assert.deepEqual(queues.filter((name) => name.includes("landscape")), []);
  assert.deepEqual((await boss.getSchedules()).filter((s) => s.name.includes("landscape")), []);
});
