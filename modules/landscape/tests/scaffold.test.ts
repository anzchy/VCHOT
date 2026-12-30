// The landscape module as the site installs it (issue #106): its data answers previewers only, and its
// place-holding queue and nightly task leave nothing in the worker's queues while they are off.
import "../../../tests/setup.ts";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { closeDb } from "@aihot/backend/db";
import { stopBoss } from "@aihot/backend/jobs/queue";
import { defineServerModule, installModules } from "@aihot/backend/modules";
import { SERVER_MODULES } from "@aihot/site/modules/server";
import { buildApp } from "../../../apps/api/src/app.ts";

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
