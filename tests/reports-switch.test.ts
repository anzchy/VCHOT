// A site that publishes no daily, weekly or monthly issues (site/site.ts REPORTS.enabled) must not keep a
// schedule that composes them; one that does publish them still gets it. Uses pg-boss and PostgreSQL.
import "./setup.ts";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { REPORTS } from "@aihot/site";
import { closeDb } from "@aihot/backend/db";
import { getBoss, stopBoss } from "@aihot/backend/jobs/queue";
import { reportsEnabled } from "@aihot/backend/reports/compose";
import { registerSchedules } from "../apps/worker/src/schedules.ts";

after(async () => { await stopBoss(); await closeDb(); });

test("the report composition schedule follows REPORTS.enabled", async () => {
  const boss = await getBoss();
  const composing = async () => (await boss.getSchedules()).some((s) => s.name === "cron.reports.compose");
  const was = REPORTS.enabled;
  try {
    REPORTS.enabled = false;
    assert.equal(reportsEnabled(), false);
    await registerSchedules(boss);
    assert.equal(await composing(), false, "no composition is scheduled while issues are off");

    REPORTS.enabled = true;
    assert.equal(reportsEnabled(), true);
    await registerSchedules(boss);
    assert.equal(await composing(), true, "composition is scheduled again once issues are on");
  } finally {
    REPORTS.enabled = was;
  }
});
