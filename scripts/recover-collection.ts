// Read-only by default. An explicit --apply enqueues one existing obligation; no provider is called here.
import { parseArgs } from "node:util";
import { closeDb } from "@aihot/backend/db";
import { stopBoss } from "@aihot/backend/jobs/queue";
import { inspectCollectionTask, recoverCollectionTask } from "@aihot/backend/operations/collection-recovery";

const {values}=parseArgs({options:{task:{type:"string"},apply:{type:"boolean",default:false},reason:{type:"string"},help:{type:"boolean"}}});
if (values.help) {
  console.log("node --env-file=.env scripts/recover-collection.ts --task <id> [--apply --reason <note>]");
} else {
  try {
    if (!/^\d+$/.test(values.task ?? "") || !Number.isSafeInteger(Number(values.task)) || Number(values.task)<1) throw new Error("positive --task required");
    const taskId=Number(values.task);
    const result=values.apply
      ? await recoverCollectionTask(taskId,{reason:values.reason ?? ""},"ops:collection-recovery")
      : await inspectCollectionTask(taskId);
    if (!result) throw new Error("task not found");
    console.log(JSON.stringify({apply:values.apply,...result}));
  } finally { await stopBoss(); await closeDb(); }
}
