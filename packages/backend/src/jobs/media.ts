// Media the image proxy asks for: animations re-encoded to video, AVIF variants and animated renditions,
// made in the background after a reader's first request.
import type { PgBoss } from "pg-boss";
import { convertAnimated, convertAvif, prepareGifVideo } from "../media/images.ts";
import { QUEUES, work } from "./queue.ts";

/** The push to content groups of newly selected items, removed with 精选 (#34). Drop this cleanup once every deployment has started this release. */
const RETIRED_QUEUES = ["notify.selected"];

export async function registerMediaJobs(boss: PgBoss) {
  await work(boss, QUEUES.prepareMedia, { localConcurrency: 1, pollingIntervalSeconds: 5 }, async (data) =>
    data.format === "mp4" ? await prepareGifVideo(data.url)
      : data.format === "avif" ? { avifSaved: await convertAvif(data.url, data.mode) }
      : { animatedSaved: await convertAnimated(data.url, data.mode) });
  // A retired queue leaves no waiting work behind; pg-boss deletes its jobs with it.
  for (const q of await boss.getQueues()) if (RETIRED_QUEUES.includes(q.name)) await boss.deleteQueue(q.name);
}
