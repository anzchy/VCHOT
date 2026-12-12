import "./setup.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { addDays, beijingDate } from "@aihot/contracts/time";
import {
  captureEvidence,
  archiveEvidence,
  verifyEvidence,
} from "../scripts/collection-evidence.ts";

test("isolated simulation archives real read-only readers and leaves unknown history blocked", async () => {
  process.env.COLLECT_ENABLED = "false";
  process.env.MODEL_CALLS_ENABLED = "false";
  const day = addDays(beijingDate(new Date()), -1);
  const snapshot = await captureEvidence(day, "b".repeat(40), "simulation");
  assert.equal(snapshot.environment, "simulation");
  assert.equal(snapshot.provenance.outcomes, "current-guarded-read");
  assert.ok(snapshot.sources.length > 0);
  assert.ok(snapshot.sources.some((s) => s.knowledge === "unknown"));
  assert.equal(verifyEvidence([snapshot], day).status, "blocked");
  const dir = await mkdtemp(path.join(tmpdir(), "collection-evidence-db-"));
  try {
    const file = path.join(dir, "dry-run.json");
    await archiveEvidence(file, snapshot);
    const text = await readFile(file, "utf8");
    assert.ok(!text.includes("https://"));
    assert.ok(!text.includes("http://"));
    assert.ok(!text.includes("DATABASE_URL"));
    assert.equal(JSON.parse(text).schema, "vchot.collection-evidence/v1");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
