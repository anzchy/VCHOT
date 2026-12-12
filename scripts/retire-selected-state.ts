// One-time bounded maintenance, outside online schema migrations (which reject data writes).
import { pathToFileURL } from "node:url";
import type postgres from "postgres";

export async function retireSelectedState(db: postgres.Sql, apply = false, batchSize = 500) {
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 500) throw new Error("batchSize must be 1–500");
  if (!apply) {
    const [row] = await db`SELECT (SELECT count(*)::int FROM settings WHERE key = 'selected_ledger_epoch') AS epoch,
      (SELECT count(*)::int FROM editorial_overrides WHERE fields ? 'silent') AS overrides`;
    return { epoch: row!.epoch as number, overrides: row!.overrides as number };
  }
  return db.begin(async tx => {
    await tx`SET LOCAL lock_timeout = '1s'`;
    await tx`SET LOCAL statement_timeout = '5s'`;
    const epoch = await tx`DELETE FROM settings WHERE key = 'selected_ledger_epoch'`;
    const overrides = await tx`UPDATE editorial_overrides SET fields = fields - 'silent'
      WHERE article_id IN (SELECT article_id FROM editorial_overrides WHERE fields ? 'silent' ORDER BY article_id LIMIT ${batchSize} FOR UPDATE)`;
    return { epoch: epoch.count, overrides: overrides.count };
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  if (args.some(arg => arg !== '--apply')) throw new Error("Usage: node scripts/retire-selected-state.ts [--apply]");
  const { sql, closeDb } = await import("@aihot/backend/db");
  try { console.log(JSON.stringify(await retireSelectedState(sql, args.includes('--apply')))); }
  finally { await closeDb(); }
}
