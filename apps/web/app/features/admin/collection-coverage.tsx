import type {
  CollectionCoverage,
  CollectionCoverageRow,
  CollectionObligation,
  CollectionState,
  CollectionSwitches,
} from "@aihot/contracts/collection-coverage";
import { Badge, Card, Empty, Stat } from "./ui";
import { bj, num } from "./format";

const STATES: Record<CollectionState, string> = {
  unknown: "历史未知",
  paused: "已暂停",
  not_due: "当日未到期",
  scheduled: "已计划",
  overdue: "应采已逾期",
  timeout: "请求超时",
  failed: "采集失败",
  detail_pending: "详情积压",
  detail_failed: "详情失败",
  late: "截止后恢复",
  success: "任务完成",
  empty_success: "成功无新增",
};
const DRIFT: Record<keyof NonNullable<CollectionCoverageRow["drift"]>, string> =
  {
    enabled: "启用状态",
    kind: "类型",
    tier: "等级",
    participation: "参与方式",
    interval: "间隔",
    timezone: "时区",
    selectors: "选择器",
    config: "完整配置",
  };
const SWITCHES: Array<[keyof CollectionSwitches, string]> = [
  ["collectionEnabled", "采集"],
  ["modelCallsEnabled", "模型调用"],
  ["publishAllEnabled", "全部发布"],
  ["fixedSourceIntervals", "固定间隔"],
];
const WORKER = {
  fresh: "worker 心跳正常",
  stale: "worker 心跳已过期",
  missing: "worker 心跳缺失",
  unknown: "worker 开关未知",
};
const ATTEMPTS: Record<string, string> = {
  running: "进行中",
  ok: "成功",
  failed: "失败",
  skipped: "跳过",
};
const FAILURES = {
  request_timeout: "请求超时",
  collection_failed: "采集失败",
  detail_failed: "详情失败",
  skipped: "已跳过",
};
export const sourceResultsId = (id: string) =>
  `source-results-${encodeURIComponent(id)}`;
const hasDetailDebt = (task: CollectionObligation) =>
  task.detailGap || !!task.attempts.at(-1)?.detailPending;
const finished = (task: CollectionObligation) =>
  !!task.completedAt && !hasDetailDebt(task);
const changed = (row: CollectionCoverageRow) =>
  row.drift &&
  Object.entries(row.drift)
    .filter(([, value]) => value)
    .map(([key]) => DRIFT[key as keyof typeof DRIFT]);
const rowState = (row: CollectionCoverageRow) =>
  row.knowledge !== "known" ? "历史未知" : (STATES[row.state] ?? "状态未知");

function needsAttention(row: CollectionCoverageRow): boolean {
  return (
    row.knowledge !== "known" ||
    row.dueCount === null ||
    !row.live ||
    !row.configured ||
    !!changed(row)?.length ||
    !!row.outstandingPrior.length ||
    [
      "failed",
      "timeout",
      "detail_pending",
      "detail_failed",
      "overdue",
      "unknown",
    ].includes(row.state) ||
    row.obligations.some((task) => !task.cancelledAt && hasDetailDebt(task))
  );
}

function Tasks({ tasks }: { tasks: CollectionObligation[] }) {
  return (
    <ol className="space-y-3">
      {tasks.map((task, index) => (
        <li
          key={`${task.taskId}:${task.dueAt}:${index}`}
          className="min-w-0 rounded-control bg-surface-2 p-3 text-ui-label"
        >
          <div className="flex flex-wrap items-center gap-2">
            <strong>
              {task.taskId === null
                ? "已观察计划（未派发）"
                : `任务 #${task.taskId}`}
            </strong>
            {task.cancelledAt && <Badge>已取消</Badge>}
            {task.emptySuccess && !hasDetailDebt(task) && (
              <Badge tone="ok">成功无新增</Badge>
            )}
            {task.detailGap && <Badge tone="bad">详情缺口</Badge>}
          </div>
          <p className="mt-2">
            原应采时间：{bj(task.dueAt, true)}
            {!task.dueKnown && "（原到期时间未知）"}
          </p>
          <p className="mt-1">
            08:00 前完成：
            {task.completedBy08 && finished(task) ? "是" : "未证实"} ·
            最终完成：{finished(task) ? bj(task.completedAt, true) : "未收齐"}
          </p>
          {task.cancelledAt && (
            <p className="mt-1">
              取消于 {bj(task.cancelledAt, true)}；不计入应采分母。
            </p>
          )}
          {!task.attempts.length && (
            <p className="mt-2 text-ink-3">
              没有已记录的采集尝试；不能推断已执行。
            </p>
          )}
          <ol className="mt-2 space-y-2">
            {task.attempts.map((attempt, index) => (
              <li
                key={attempt.id}
                className="break-words border-l-2 border-line pl-3"
              >
                <p className="font-medium">
                  {index === 0 ? "首次尝试" : `重试 ${index}`} ·{" "}
                  {ATTEMPTS[attempt.status] ?? "状态未知"} · 尝试 #{attempt.id}
                </p>
                <p className="mt-1 text-ink-3">
                  {bj(attempt.startedAt, true)} →{" "}
                  {attempt.finishedAt
                    ? bj(attempt.finishedAt, true)
                    : "尚未结束"}{" "}
                  · 耗时{" "}
                  {attempt.elapsedMs === null
                    ? "未知"
                    : `${num(attempt.elapsedMs / 1000, 1)} 秒`}
                </p>
                <p className="mt-1">
                  发现 {attempt.foundCount} · 新增 {attempt.newCount} ·
                  详情待处理 {attempt.detailPending} · 详情失败{" "}
                  {attempt.detailFailures}
                </p>
                {attempt.failureCategory && (
                  <p className="mt-1 text-hot">
                    原因类别：{FAILURES[attempt.failureCategory] ?? "未知"}
                  </p>
                )}
              </li>
            ))}
          </ol>
        </li>
      ))}
    </ol>
  );
}

function Source({
  row,
  onShowResults,
}: {
  row: CollectionCoverageRow;
  onShowResults: (id: string) => void;
}) {
  const drift = changed(row);
  const problem =
    !["success", "empty_success", "not_due", "paused"].includes(row.state) ||
    row.knowledge !== "known";
  return (
    <details className="min-w-0 rounded-control border border-line p-3">
      <summary className="cursor-pointer text-ui-label">
        <span className="break-words font-semibold">{row.name}</span>
        <span className="mt-1 flex flex-wrap items-center gap-2">
          <Badge tone={problem ? "warn" : "muted"}>{rowState(row)}</Badge>
          {!row.live && <Badge tone="bad">数据库缺失</Badge>}
          {!row.configured && <Badge tone="warn">配置文件外来源</Badge>}
          {!!drift?.length && <Badge tone="warn">配置有差异</Badge>}
          <span className="text-ui-caption text-ink-3">
            应采 {row.dueCount === null ? "未知" : `${row.dueCount} 项`} · 08:00
            已完成{" "}
            {row.knowledge !== "known" || row.dueCount === null
              ? "未知"
              : `${row.obligations.filter((t) => !t.cancelledAt && t.completedBy08 && finished(t)).length} 项`}
          </span>
        </span>
      </summary>
      <div className="mt-3 space-y-3">
        <p className="break-all text-ui-caption text-ink-3">
          来源 ID：{row.sourceId}
        </p>
        <p className="text-ui-label">
          首次观察：
          {row.firstObservedAt ? bj(row.firstObservedAt, true) : "未知"} ·{" "}
          {row.knowledge === "known"
            ? "当日历史已知"
            : row.knowledge === "partial"
              ? "当日历史不完整"
              : "当日历史未知"}
        </p>
        <p className="text-ui-label">
          最终完成：
          {row.finalCompletedAt
            ? bj(row.finalCompletedAt, true)
            : "未证实收齐"}{" "}
          · 已取消 {row.cancelledCount} 项
        </p>
        <p className="text-ui-label">
          当前配置对照：
          {!row.configured ? (
            "仅数据库存在，配置文件无对应来源"
          ) : !row.live ? (
            "仅配置文件存在，数据库缺失"
          ) : drift === null ? (
            "比较不可用"
          ) : drift.length ? (
            <span className="text-amber">{drift.join("、")}</span>
          ) : (
            "与配置文件一致"
          )}
        </p>
        <a
          className="inline-block break-all text-ui-label text-accent"
          href={`#${sourceResultsId(row.sourceId)}`}
          onClick={() => onShowResults(row.sourceId)}
        >
          查看 {row.sourceId} 文章结果
        </a>
        {row.obligations.length ? (
          <Tasks tasks={row.obligations} />
        ) : (
          <p className="text-ui-label text-ink-3">
            {row.dueCount === 0
              ? "当日无已记录的应采任务；暂停或间隔不代表漏采。"
              : "缺少可核对的当日计划证据。"}
          </p>
        )}
        {!!row.outstandingPrior.length && (
          <div>
            <h3 className="mb-2 text-ui-label-lg font-semibold">
              前日未清任务
            </h3>
            <Tasks tasks={row.outstandingPrior} />
          </div>
        )}
      </div>
    </details>
  );
}

export function Coverage({
  value: c,
  onShowResults,
}: {
  value: CollectionCoverage;
  onShowResults: (id: string) => void;
}) {
  const unknown = c.rows.filter(
    (row) => row.knowledge !== "known" || row.dueCount === null,
  ).length;
  const known = c.rows.filter(
    (row) => row.knowledge === "known" && row.dueCount !== null,
  );
  const tasks = known.flatMap((row) =>
    row.obligations.filter((task) => !task.cancelledAt),
  );
  const gaps = c.rows.filter(
    (row) =>
      row.knowledge !== "known" ||
      row.dueCount === null ||
      !row.live ||
      row.outstandingPrior.length ||
      row.obligations.some((task) => !task.cancelledAt && !finished(task)),
  );
  const due = known.reduce((sum, row) => sum + row.dueCount!, 0);
  const due08 = tasks.filter((task) => task.dueBy08).length;
  const by08 = tasks.filter(
    (task) => task.dueBy08 && task.completedBy08 && finished(task),
  ).length;
  const final = tasks.filter(finished).length;
  const incomplete =
    !c.rows.length || !!unknown || !!gaps.length || !c.cutoffReached;
  const driftCount = c.rows.filter(
    (row) => !row.live || !row.configured || changed(row)?.length,
  ).length;
  // Stable sorting preserves the API order within attention and clean groups.
  const sourceRows = c.rows.toSorted(
    (a, b) => Number(needsAttention(b)) - Number(needsAttention(a)),
  );
  return (
    <>
      <Card title="采集覆盖" className="mb-5 min-w-0">
        <div className="mb-3 flex flex-wrap gap-2">
          <Badge tone={incomplete ? "warn" : "muted"}>
            {incomplete ? "覆盖未收齐" : "任务无已知缺口"}
          </Badge>
          {!c.cutoffReached && <Badge tone="warn">08:00 截止尚未到达</Badge>}
          {!!unknown && (
            <Badge tone="warn">{unknown} 个来源历史未知或不完整</Badge>
          )}
          <Badge>
            {c.rows.filter((row) => row.configured).length} 个配置来源 ·{" "}
            {c.rows.filter((row) => row.live).length} 个数据库来源
          </Badge>
        </div>
        <p className="text-ui-label text-ink-2">
          {c.day} 北京日 · 截止 {bj(c.cutoffAt, true)}；读取于{" "}
          {bj(c.checkedAt, true)}。
          {incomplete ? "尚不能确认当天收齐；" : "仅反映已记录的采集任务；"}
          不能据此判断零融资。
        </p>
        <p className="mt-2 text-ui-caption-lg text-ink-3">
          历史未知不计作零，取消任务不计入分母。08:00
          快照与最终恢复分开列示；手工采集不抵消应采。下方开关、队列与配置对照为当前状态。
        </p>
      </Card>
      <div className="mb-5 grid min-w-0 gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Stat
          label="已知应采任务"
          value={
            known.length ? `${due} 项${unknown ? "（已知部分）" : ""}` : "未知"
          }
          hint={
            unknown
              ? `${unknown} 个来源分母未知，不纳入合计`
              : "按原到期日去重，排除已取消任务"
          }
        />
        <Stat
          label="08:00 截止完成"
          value={known.length ? `${by08} / ${due08} 项` : "未知"}
          hint={`${c.cutoffReached ? "截止已到" : "截止未到，当前为临时读数"}；分母仅含已知应于 08:00 前采集的任务`}
        />
        <Stat
          label="最终完整任务"
          value={known.length ? `${final} / ${due} 项` : "未知"}
          hint="仅含已知部分；排除详情缺口，保留跨日重试结果"
        />
        <Stat
          label="待核对来源"
          value={`${gaps.length} 个`}
          tone={gaps.length ? "warn" : undefined}
          hint={`其中 ${unknown} 个历史未知；${driftCount} 个当前配置差异或缺失`}
        />
      </div>
      <Card title="逐源采集任务" className="mb-5 min-w-0">
        <p className="mb-3 text-ui-caption-lg text-ink-3">
          每页独立对账。展开来源查看原计划、尝试与重试、取消、详情缺口和跨日债务；成功无新增仅指该次采集。
        </p>
        <div className="space-y-3">
          {sourceRows.map((row) => (
            <Source
              key={row.sourceId}
              row={row}
              onShowResults={onShowResults}
            />
          ))}
        </div>
        {!c.rows.length && (
          <Empty>覆盖证据不可用，不能把缺失记录当作零任务或已收齐。</Empty>
        )}
      </Card>
      <details className="mb-5 min-w-0 rounded-panel bg-surface p-4 ring-1 ring-line">
        <summary className="cursor-pointer text-ui-label-lg font-semibold">
          当前 worker 与队列 ·{" "}
          <span>{WORKER[c.switches.workerStatus] ?? "worker 状态未知"}</span>
        </summary>
        <div className="mt-3 space-y-3 text-ui-label">
          <p className="break-words">
            worker 观察于 {bj(c.switches.workerAt, true)} · 版本{" "}
            {c.switches.workerRelease ?? "未知"}
          </p>
          <p className="text-ink-3">
            过期、缺失或旧版本心跳的 worker 开关均为未知。API 配置单列，不能证明
            worker 使用了相同开关。
          </p>
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <h3 className="mb-2 font-semibold">worker 实际开关</h3>
              {SWITCHES.map(([key, name]) => (
                <p key={key}>
                  {name}：
                  {c.switches.workerStatus !== "fresh" || !c.switches.worker
                    ? "未知"
                    : c.switches.worker[key]
                      ? "开"
                      : "关"}
                </p>
              ))}
            </div>
            <div>
              <h3 className="mb-2 font-semibold">API 配置（仅本进程）</h3>
              {SWITCHES.map(([key, name]) => (
                <p key={key}>
                  {name}：{c.switches.apiConfig[key] ? "开" : "关"}
                </p>
              ))}
            </div>
          </div>
          <h3 className="font-semibold">当前队列</h3>
          {!c.queuesKnown ? (
            <p>队列状态未知，不能推断为空。</p>
          ) : !c.queues.length ? (
            <p>没有已记录的待执行、重试或执行中任务。</p>
          ) : (
            <ul className="space-y-2">
              {c.queues.map((queue) => (
                <li key={`${queue.name}:${queue.state}`} className="break-all">
                  {queue.name} ·{" "}
                  {(
                    {
                      created: "待执行",
                      retry: "待重试",
                      active: "执行中",
                    } as Record<string, string>
                  )[queue.state] ?? "状态未知"}{" "}
                  {queue.count} 项 · 最早 {bj(queue.oldestAt, true)}
                </li>
              ))}
            </ul>
          )}
        </div>
      </details>
    </>
  );
}
