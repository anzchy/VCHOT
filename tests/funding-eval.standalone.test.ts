// The funding-round rule prototype (issue #18) is measured by scripts/eval-funding.ts against the labelled samples in
// tests/fixtures/funding/. These checks hold what step 0 promises for later rule changes: on the development split
// the hard gates of docs/funding-rules.md still pass, the table does not depend on the order the reports come in
// (A / AB / ABC), and the frozen sets (holdout, blind rumours, full audit) are not run by accident.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import path from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";

const exec = promisify(execFile);
const script = path.join(import.meta.dirname, "..", "scripts", "eval-funding.ts");
const run = async (...args: string[]) => JSON.parse((await exec(process.execPath, [script, ...args, "--json"])).stdout);

test("the development split passes the hard gates: no wrong merge, displayed fields precise enough", async () => {
  const dev = await run("--set", "dev");
  assert.equal(dev.reports, 40);
  assert.equal(dev.grouping.wrongMerges.n, 0, dev.grouping.wrongMergeRows.join("; "));
  assert.ok(dev.grouping.wrongMerges.d >= 5, "the split still contains merges to judge");
  assert.ok(dev.precision.company.rate >= 0.95 && dev.precision.company.d >= 20);
  assert.ok(dev.precision.label.rate >= 0.95 && dev.precision.label.d >= 20);
  assert.ok(dev.precision.amount.rate >= 0.9 && dev.precision.amount.d >= 15);
  assert.ok(dev.precision.investors.rate >= 0.9 && dev.precision.investors.d >= 15);
});

test("rows do not depend on input order, and two anchors make a report abstain", async () => {
  const order = await run("--set", "order");
  for (const c of order.cases) {
    assert.ok(c.stable, `${c.name}: rows change with input order`);
    assert.deepEqual(c.rows, c.expect, c.name);
  }
  assert.ok(order.snapshotStable, "the snapshot table changes when its reports are shuffled");
});

test("the frozen sets refuse to run without --final", async () => {
  for (const set of ["holdout", "rumours", "audit"]) {
    await assert.rejects(exec(process.execPath, [script, "--set", set]), (error: { code?: number }) => error.code === 2);
  }
});
