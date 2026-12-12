// Explicit loader projection: unexpected diagnostic/config fields never enter page hydration data.
import type {
  CollectionCoverage,
  CollectionObligation,
  CollectionSwitches,
} from "@aihot/contracts/collection-coverage";
function fields<T, K extends keyof T>(
  value: T,
  keys: readonly K[],
): Pick<T, K> {
  return Object.fromEntries(keys.map((key) => [key, value[key]])) as Pick<T, K>;
}
function switches(value: CollectionSwitches): CollectionSwitches {
  return fields(value, [
    "collectionEnabled",
    "modelCallsEnabled",
    "publishAllEnabled",
    "fixedSourceIntervals",
  ]);
}
function task(value: CollectionObligation): CollectionObligation {
  return {
    ...fields(value, [
      "taskId",
      "dueAt",
      "dueKnown",
      "evidence",
      "cancelledAt",
      "completedAt",
      "completedBy08",
      "dueBy08",
      "detailGap",
      "emptySuccess",
    ]),
    attempts: value.attempts.map((attempt) =>
      fields(attempt, [
        "id",
        "status",
        "startedAt",
        "finishedAt",
        "elapsedMs",
        "failureCategory",
        "foundCount",
        "newCount",
        "detailPending",
        "detailFailures",
      ]),
    ),
  };
}
export function coverageForDisplay(
  value: CollectionCoverage,
): CollectionCoverage {
  return {
    ...fields(value, [
      "day",
      "timezone",
      "checkedAt",
      "cutoffAt",
      "cutoffReached",
      "queuesKnown",
    ]),
    rows: value.rows.map((row) => ({
      ...fields(row, [
        "sourceId",
        "name",
        "configured",
        "live",
        "knowledge",
        "firstObservedAt",
        "state",
        "dueCount",
        "cancelledCount",
        "completedCount",
        "completedBy08",
        "finalCompletedAt",
      ]),
      obligations: row.obligations.map(task),
      outstandingPrior: row.outstandingPrior.map(task),
      drift: row.drift
        ? fields(row.drift, [
            "enabled",
            "kind",
            "tier",
            "participation",
            "interval",
            "timezone",
            "selectors",
            "config",
          ])
        : null,
    })),
    switches: {
      ...fields(value.switches, ["workerStatus", "workerAt", "workerRelease"]),
      apiConfig: switches(value.switches.apiConfig),
      worker: value.switches.worker ? switches(value.switches.worker) : null,
    },
    queues: value.queues.map((queue) =>
      fields(queue, ["name", "state", "count", "oldestAt"]),
    ),
  };
}
