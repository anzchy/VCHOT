# 逐页采集与融资重建恢复手册（#55 P0 B 第一片）

本片复用采集台账、现有告警投递/恢复状态、worker watchdog 与融资重建队列，不改变采集间隔、模型路由或预算。开发验收只使用本地 PostgreSQL `*_test` 库、HTTP 假源和假模型；本手册不是生产执行记录。生产操作由当班负责人依据实际任务、文章及代次批准，先保存当前版本与脱敏证据。

## 告警口径

- `collection.source.<sourceId>` 单独核对每个启用的 editorial 页。依据原 `collection_tasks.due_at` 或已在到期前观察的正常计划，不用“距最后一篇新文章多久”推断 24 小时源漏采。已取消、未到期、已完成及暂停来源不新增页告警；已告警后暂停来源或关闭采集阀，不会把仍未完成的原任务误报为恢复；手动成功、其他页面成功、worker 心跳正常都不能替这一页销账。
- 一次已记录的 scheduled 失败立即列入当日处置；未尝试/仍运行/详情待处理超过处理宽限才告警。宽限为最近 20 次成功的最长实测耗时的三倍，最少 10 分钟（采集队列过期与调度保留时间），最多 1 小时。没有样本用 10 分钟；这不是新采集频率或已验证的生产 SLA。详情债务可能是旧页消失，不能因为后续列表为空就自动声称恢复。详情失败后任务已关闭的遗留情况仍以后台覆盖详情为准，本片页告警聚焦未清任务。
- 既有 `content.collect` 流量告警只适用于间隔短于安静窗口的来源；日采/更慢来源由其原计划逐页判断，正常日采不因一天没新文章误报。
- `funding.rebuild.pending` 独立检查 `requested/applied` 差及最老未应用文章/来源变更。无输入变更时用待执行/重试/执行中重建任务的创建时间；有代次差却无变更或任务时钟，显示 `oldest=unknown-no-pending-job`，不能当追平。新入队重建有同样的实测宽限；原有重建/入队失败告警仍保留。
- worker 死亡由 API 的既有 watchdog 独立检查，不依赖 worker 自己执行告警。它现有 30 分钟阈值与恢复通知不变；从未存在的 worker 心跳仍是未知，不自动证明正常。API/worker 同时停止时不能依赖站内投递，需服务器/外部监控发现。
- 新告警详情仅有 source/task/attempt ID、原到期时间、宽限/实测耗时及代次/最老时钟；不包含原始错误、URL、selector、密钥或模型正文。通知是否送达仍受既有发送阀、渠道和 hub 状态限制。

## 先做只读诊断

在已确认环境连接上执行下列 SELECT，不输出整份 source config、原始 processing_error、receipt request/response。`DATABASE_URL` 不放进工单或公开日志。

```sql
SELECT key, updated_at, value->>'release' AS release
FROM settings WHERE key='heartbeat.worker';
SELECT s.id, s.enabled, s.next_fetch_at, s.scheduled_collection_task_id,
       t.due_at, t.completed_at, t.cancelled_at
FROM sources s LEFT JOIN collection_tasks t ON t.id=s.scheduled_collection_task_id
ORDER BY t.due_at NULLS LAST, s.id;
SELECT id, collection_task_id, origin, status, started_at, finished_at,
       found_count, new_count, detail->>'detailPending' AS detail_pending
FROM fetch_runs WHERE collection_task_id = <TASK_ID> ORDER BY id;
SELECT requested, applied, requested-applied AS generation_gap FROM funding_rebuild_state;
SELECT min(changed_at) AS oldest_article_change FROM funding_pending_changes
WHERE generation > coalesce((SELECT applied FROM funding_rebuild_state),0);
SELECT min(changed_at) AS oldest_source_change FROM funding_pending_source_changes;
SELECT name, state, count(*), min(created_on) AS oldest_job
FROM pgboss.job WHERE name IN ('sources.fetch','content.analyze','content.extract-body','funding.rebuild','publication.republish-source')
  AND state IN ('created','retry','active') GROUP BY name,state ORDER BY name,state;
```

再打开 `/admin/runs/collection?day=<北京原应采日>` 展开目标页，记录 task ID、尝试/重试、文章 ID 和确认轮次。选中原披露日及跨周/月窗口，不用发现日替代披露日。保存独立 worker 心跳、队列、当前生产 SHA 与 `collection-evidence.ts` 脱敏归档；回填读取不能冒充当时实时观测。

## 漏页补采：一次只针对一个当前未清任务

先修复可复现的本地规则/网络原因。以下命令默认只读；`--apply` 仅把原任务身份送入正常队列，本进程不抓源、不调模型。

```bash
node --env-file=.env scripts/recover-collection.ts --task <TASK_ID>
node --env-file=.env scripts/recover-collection.ts --task <TASK_ID> --apply --reason '已核对原因、修复与预期影响；工单号'
```

执行要求采集阀已开启、来源存在且启用、任务到期未完成/取消，且仍是该来源当前 scheduled identity。新入队携带同一 `collectionTaskId`，不用 `force`，不改原 due 或 next_fetch_at/backoff；同源 singleton、运行中检查及原 worker 的任务锁防重复。成功入队与 `collection.recover` 审计同一事务，审计失败不会留下无记录队列。重复命令已入队/运行/结清时不制造第二条恢复任务或审计。

当前身份已前进的旧详情债务会明确拒绝，不自动跳到当前任务，也不把已撤文章恢复公开。不要用 `scripts/collect.ts` 的手动/强制抓取冒充原应采任务恢复；它的成功不会销原任务账。不要直接把任务 completed_at 写满来消警。缺失或已从列表消失的 URL、本片未覆盖的 X shard/WeChat/外部接入须单独定界恢复计划。

## 分析失败、重建失败或重启

1. 分析：在后台文章诊断页确认当前版本与脱敏原因。预算等待先等窗口，不提预算；结果未知回执按现有回执释放流程，明确计费为已知/未知与授权理由。普通失败使用现有指定文章的重新处理入口。核对 revision、处理状态、retry 结果、公开投影；不要清空 receipts 或换 paid identity 重买已结算步骤。
2. 来源投影：`funding_pending_source_changes` 未清时先恢复对应 `publication.republish-source` 正常批次，保留 generation。仅跑融资重建不能消耗尚未投影的来源隔离/恢复变化。
3. 重建：修复具体失败后，使用现有 `node --env-file=.env modules/funding/scripts/rebuild.ts --enqueue` 交给 worker。这是写操作；先核对 requested/applied、最老 pending、运行队列，避免把一次日志成功误认代次追平。已有正常排队/执行时无需反复请求。所有表替换和 applied 仍在现有一个事务里，失败保留旧 API 结果和 pending。
4. 进程重启：沿用服务管理器恢复 worker，先确认 API watchdog 的 worker 心跳恢复，再看 `ops.recover` 对本机已退出进程记录的 skipped 及审计。运行中/外机/身份未知记录不会凭年龄杀掉。不能用单纯更新时间戳伪装心跳。

## 复核、停止与回退

补采 >48 小时仍保留来源原发布日期和历史/回填标记，不伪装成当天新消息。确认原日、所属跨年周及原月都出现同一确认轮次；重复补采/重建不增加轮次成员；撤回后各窗口即时守卫隐藏，重跑列表和重建不得复活。文章到轮次的解析质量仍服从 #27/P0 C，恢复不绕过质量与可见性守卫。

恢复完成须同时看到：目标 scheduled task 及尝试有完成证据、待处理队列追平、requested=applied、最老文章/来源 pending 清空、失败告警恢复，且原日/周/月及撤回校验正确。任何一步缺证据就列明确缺口，不写“零融资/全部恢复”。

如新告警逻辑不适用，先保留证据并停止补采命令，由发布负责人回退应用版本；此片无迁移、不删除台账/回执/融资历史。已入队恢复任务属于普通采集队列，停 worker 前按现有 drain 流程处理；不要整库删 job 或改全体 next_fetch_at。回退代码不会撤销已经提交的文章、队列或审计；目标队列/内容撤回需要另行核对与授权。

本地演练覆盖漏页、原任务重试、>48 小时晚到跨年周/月、分析临时失败、重建事务失败、队列丢失、进程 SIGKILL、重复运行与撤回。未执行生产故障注入、实网补采、外部告警送达或完整 HK 重启；这些仍需在观察期单独留证，不能由本地测试代替。
