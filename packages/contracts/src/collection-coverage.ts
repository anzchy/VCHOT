/** Admin-only scheduler evidence; null counts mean unknown history, never zero coverage. */
export type CollectionAttempt = {
  id: number;
  status: string;
  startedAt: string;
  finishedAt: string | null;
  elapsedMs: number | null;
  failureCategory: "request_timeout" | "collection_failed" | "detail_failed" | "skipped" | null;
  foundCount: number;
  newCount: number;
  detailPending: number;
  detailFailures: number;
};
export type CollectionObligation = {
  taskId: number | null;
  dueAt: string;
  dueKnown: boolean;
  evidence: "task" | "plan";
  cancelledAt: string | null;
  completedAt: string | null;
  completedBy08: boolean;
  dueBy08: boolean;
  detailGap: boolean;
  emptySuccess: boolean;
  attempts: CollectionAttempt[];
};
export type CollectionState =
  | "unknown"
  | "paused"
  | "not_due"
  | "scheduled"
  | "overdue"
  | "failed"
  | "timeout"
  | "detail_pending"
  | "detail_failed"
  | "late"
  | "success"
  | "empty_success";
export type CollectionCoverageRow = {
  sourceId: string;
  name: string;
  configured: boolean;
  live: boolean;
  knowledge: "known" | "partial" | "unknown";
  firstObservedAt: string | null;
  state: CollectionState;
  dueCount: number | null;
  cancelledCount: number;
  completedCount: number;
  completedBy08: number;
  finalCompletedAt: string | null;
  obligations: CollectionObligation[];
  outstandingPrior: CollectionObligation[];
  drift: null | {
    enabled: boolean;
    kind: boolean;
    tier: boolean;
    participation: boolean;
    interval: boolean;
    timezone: boolean;
    selectors: boolean;
    config: boolean;
  };
};
export type CollectionSwitches = {
  collectionEnabled: boolean;
  modelCallsEnabled: boolean;
  publishAllEnabled: boolean;
  fixedSourceIntervals: boolean;
};
export type CollectionCoverage = {
  day: string;
  timezone: "Asia/Shanghai";
  checkedAt: string;
  cutoffAt: string;
  cutoffReached: boolean;
  rows: CollectionCoverageRow[];
  switches: {
    apiConfig: CollectionSwitches;
    worker: null | CollectionSwitches;
    workerStatus: "fresh" | "stale" | "missing" | "unknown";
    workerAt: string | null;
    workerRelease: string | null;
  };
  queuesKnown: boolean;
  queues: {
    name: string;
    state: string;
    count: number;
    oldestAt: string | null;
  }[];
};
