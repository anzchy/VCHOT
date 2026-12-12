# 每日采集证据归档（#55 P0 A5）

脚本只读数据库和已安装模块，不采集、不调用模型、不改变频率或调度。部署包含任务账本、coverage 和 accounting 读取层的版本并完成迁移后，再开始真实观察。历史没有账本的日期仍标未知，不能补造七日通过。

## 生产记录

在生产主机、相同发布 checkout 和相同运行环境下使用 Node 24。按现有运维方式加载与 API/worker 一致的环境和数据库连接，不把环境、连接串或秘密写进命令输出。管理员在仅自己可读的目录归档（目录建议 0700，文件脚本固定 0600）。显式核对 worker 心跳中的完整 Git release SHA 与 checkout 一致；production capture 优先核对传入 SHA 等于显式 AIHOT_RELEASE（适用于无 .git 的 Docker 镜像），没有该变量时才核对 git HEAD；releaseProvenance 标明 environment/checkout。验证另核对新鲜 worker release。

每个北京日结束后，在次一北京日记录，建议次日 08:05；08:00 完成量来自任务账本，不依赖恰好 08:00 执行脚本。以下仅示例日期、路径和 release，须替换为实际部署；归档目录应已存在。

```sh
node --env-file=.env scripts/collection-evidence.ts capture 2026-12-12 /srv/vchot-evidence/2026-12-12--20261213T000500Z.json <40位生产GitSHA> production
```

参数依次为北京发现/应采日、新文件路径、完整小写 Git SHA、production 或 simulation。时钟使用主机当前时间，CLI 没有伪造时间参数。当天尚未结束直接拒绝；次一北京日捕获标 observed，更老的日子标 backfill。文件以 exclusive create 写入并 fsync，已存在的路径立即失败，不能覆盖；权限/磁盘错误可能留下不完整文件，需保留错误记录并用新路径重新归档，不将损坏文件当证据。重复运行必须使用新文件名，不能把多份同日快照当多天。可在现有外部运维日程中安排该只读命令，本片不安装或更改计划任务。

修复失败/迟到后用新文件补记；仍在次一北京日内的最后一次真实观察可作为该日最终记录，账本中的失败/恢复尝试仍保留。再晚修复是 backfill，可供解释但不能抹去当时的观察缺口。

## 验证七日

```sh
node scripts/collection-evidence.ts verify 2026-12-12 /srv/vchot-evidence/2026-12-12--*.json /srv/vchot-evidence/2026-12-13--*.json /srv/vchot-evidence/2026-12-14--*.json /srv/vchot-evidence/2026-12-15--*.json /srv/vchot-evidence/2026-12-16--*.json /srv/vchot-evidence/2026-12-17--*.json /srv/vchot-evidence/2026-12-18--*.json
```

验证起点起连续七个北京日，每日都须有标为 production、captureKind 为 observed 且实际 capturedAt 落在次一北京日的文件；重复日期、历史查询、simulation、日期缺口不补分母。同日多份真实观察选择最后一份，同时返回快照数。返回 JSON 的 observations 单独说明七日实际观察是否齐全，health 分 healthy/gaps/paused/unknown，逐日 reasons 是已记录缺口或未验证证据，reviewFlags 为需人工复核事项；status=pass 表示观察齐全且已验证账本无未解决缺口，仍须阅读 reviewFlags，不等于发布授权。exit 0 对应 pass，exit 2 对应 blocked 或 needs-review，exit 1 表示输入/数据库/文件执行错误。脚本不打印 provider 异常正文。

必须逐项检查 industry/sources.json 的全部 17 个配置 ID，每个都有且仅有一行；把 expected/completed/missing/cancelled/08:00 数量与实际 obligations 重算对照，已完成任务须有成功 attempt，不能凭汇总数字认定完成。观察日期齐全与采集健康独立：未验证的来源历史、遗漏 ID、数量不一致、缺成功证据、worker release/开关未知、队列或融资状态未知使 health=unknown、status=blocked，不会绿灯。

已记录的缺采、失败/详情缺口、跨日未完成、待应用融资变化、可核实 CNY 模型成本超预算使 health=gaps；七日观察仍可完整，status=needs-review，交值班人员说明缺口和恢复。已知暂停、不晚于最终观察的恢复成功/迟到、配置漂移、额外来源、历史 blocked/未发布和遗留精选计数属于 reviewFlags，不凭非零数值新增发布阻断规则。全部配置源都暂停时 health=paused；worker 的采集、模型、全量发布、固定间隔任一必需开关关闭，或发现配置漂移时 status=needs-review，不能声称已验证健康的无人值守采集，七日 observations 仍独立保留。详情缺口时按 API 语义 finalCompletedAt 应为 null；数量或最终时间对不上实际任务时标未知。月费用按原币种保留，估算注明费率依据，非 CNY 不擅自换算；非 CNY 或未计价使预算未核实并提示 needs-review，但不抹去已经齐全的七天观察。记录这些事项后按 #55 的实际验收约定人工决定，不要求为了通过脚本删除已有记录。

switches.currentProcess 是执行 CLI 进程的环境值，不是 API 实测开关；apiStatus=not-observed 始终如实标注。worker 值来自新鲜心跳，CLI/worker 的差异单列 reviewFlags。需要 API 开关实证时另由管理员后台取证，本脚本不冒充已观察。

文件保留逐源 expected/missing、08:00 完成、最终完成、取消、迟到、过期、详情缺口、失败和恢复尝试，计划/task 证据种类、首次观测与 known/partial/unknown；当前实际开关、worker 新鲜度/release、当前配置漂移布尔项、队列积压；守卫后披露笔数、分类/处理/排除原因分布和来源贡献；按 attempt 的日/月模型费用（实际/估算/未计价、币种、无归属分别保留，估算只输出数字费率依据）；重建待变化时间；历史 blocked、未发布文章与旧 selected_ledger_epoch/silent override 计数。

文件不包含文章标题、链接、正文、来源名称、配置原值、密钥、错误正文或 provider request/response。历史复核计数是全库当前汇总，不能代替 #7 要求的管理员抽样和历史重发核查；某个计数非零时保留 reviewFlags 并交管理员抽样，不删除数据，也不自动判定采集失败。publication 列中的未发布/分类等也是当前状态，不声称重建过历史当时的状态。空队列只证明当次观察；月成本可能随晚到账用量更新；已记录估算不是 provider 实际账单。

这是操作证据门槛，不是签名审计系统：production 标签、主机时钟、release 和文件完整性仍须运维保障。将目录置于备份/审计留存中，保留失败快照及实际生产发布记录；不能用手工改 JSON 来通过。

## 本地演练

仅对以 `_test` 结尾的隔离库迁移后执行 capture，并把环境写成 simulation；保留采集和模型安全阀关闭。`tests/collection-evidence.test.ts` 实际运行已安装模块和两个读取层，证明未知历史保持 BLOCKED；standalone 测试覆盖不可覆盖归档、脱敏、重复/补录/模拟/日期缺口、费用未知、配置漂移和无成功 attempt。测试中的七日是假样例，仅验证判定逻辑，不是七天生产验收。
