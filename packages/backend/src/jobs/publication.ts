// Publication jobs: re-deriving a whole source after an admin change.
import type { PgBoss } from "pg-boss";
import { sql, type Db } from "../db.ts";
import { republishSource } from "../publication/publish.ts";
import { computeHotRanking } from "../events/hot.ts";
import { emit } from "../modules.ts";
import { enqueue, QUEUES, work } from "./queue.ts";

export const republishKey = (sourceId: string) => `republish.source:${sourceId}`;

/** Re-derives a source's public rows (in the worker) after a change to fields they are derived from. */
export async function requestRepublish(tx: Db, sourceId: string, actor: string) {
  const [request] = await tx<{ generation: number }[]>`
    INSERT INTO settings (key, value, updated_by)
    VALUES (${republishKey(sourceId)}, ${tx.json({ status: "queued", queuedAt: new Date().toISOString(), generation: 1 })}, ${actor})
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value ||
      jsonb_build_object('generation', coalesce((settings.value->>'generation')::int, 0) + 1),
      updated_by = EXCLUDED.updated_by, updated_at = now()
    RETURNING (value->>'generation')::int AS generation`;
  await enqueue(QUEUES.republishSource, { sourceId }, { singletonKey: sourceId }, tx);
  return request!.generation;
}

async function progress(sourceId: string, generation: number, value: Record<string, unknown>) {
  // Progress from a worker that started before a newer request must not overwrite the newer request.
  await sql`INSERT INTO settings (key, value, updated_by)
            VALUES (${republishKey(sourceId)}, ${sql.json({ ...value, generation } as never)}, 'worker')
            ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()
            WHERE coalesce((settings.value->>'generation')::int, 0) = ${generation}`;
}

export async function registerPublicationJobs(boss: PgBoss) {
  await work(boss, QUEUES.republishSource, { localConcurrency: 1, pollingIntervalSeconds: 2 }, async ({ sourceId }) => {
    // A queued job can represent several requests. Capture the generation before reading any articles.
    const [request] = await sql<{ generation: number | null }[]>`
      SELECT (value->>'generation')::int AS generation FROM settings WHERE key = ${republishKey(sourceId)}`;
    const generation = request?.generation ?? 0;
    const startedAt = new Date().toISOString();
    await progress(sourceId, generation, { status: "running", done: 0, total: null, startedAt });
    const { previousCategories, changedPublicCategories, ...result } = await republishSource(sourceId,
      (done, total) => progress(sourceId, generation, { status: "running", done, total, startedAt }));
    if (result.reduced > 0) {
      // The hot board may show one of the source's articles: re-rank now rather than within five minutes.
      await computeHotRanking();
    }
    // Names and redistribution rights are also read live, without changing selected/body-mode.
    await emit("sourceRepublished", { sourceId, previousCategories, changedPublicCategories, generation });
    await progress(sourceId, generation, { status: "done", ...result, startedAt, finishedAt: new Date().toISOString() });
    return result;
  });
}
