// A deployment that fetches once a day (FIXED_SOURCE_INTERVALS=true) must not keep the daily job that rewrites every
// source's interval to 15-60 minutes; one that does not set it still gets that job. Uses pg-boss and PostgreSQL.
import "./setup.ts";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { closeDb } from "@aihot/backend/db";
import { getBoss, stopBoss } from "@aihot/backend/jobs/queue";
import { registerSchedules } from "../apps/worker/src/schedules.ts";

after(async () => { await stopBoss(); await closeDb(); });

test("the interval adaptation schedule follows FIXED_SOURCE_INTERVALS", async () => {
  const boss = await getBoss();
  const adapting = async () => (await boss.getSchedules()).some((s) => s.name === "cron.sources.adapt-intervals");
  const was = { collect: process.env.COLLECT_ENABLED, fixed: process.env.FIXED_SOURCE_INTERVALS };
  try {
    process.env.COLLECT_ENABLED = "true";
    process.env.FIXED_SOURCE_INTERVALS = "false";
    await registerSchedules(boss);
    assert.equal(await adapting(), true, "adaptation is scheduled when intervals are not fixed");

    // The deployment that already had the schedule registered: turning the switch on must remove it.
    process.env.FIXED_SOURCE_INTERVALS = "true";
    await registerSchedules(boss);
    assert.equal(await adapting(), false, "an already registered adaptation is removed once intervals are fixed");
  } finally {
    for (const [key, value] of [["COLLECT_ENABLED", was.collect], ["FIXED_SOURCE_INTERVALS", was.fixed]] as const) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
});
