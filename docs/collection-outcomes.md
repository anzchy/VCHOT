# 逐源结果对账读取契约（#55 P0 A4）

入口 `readCollectionOutcomes(day, now?)` 位于 backend/admin/collection-outcomes；共享类型从 contracts/admin 导出。它只读数据库、不发采集或模型请求。必须由受保护的管理员消费者调用，本片不添加 HTTP 路由。

- `day` 是严格北京日。`articles` 是该日 article_discoveries 的文章集合；相同来源不同 via 合成一次发现，保留最早时间。ID、当前版本、原始标题/链接、发布者、当前分类、处理状态、脱敏原因码、失败次数与当前重试结果分开列出。没有发现记录的历史不推断为当天发现。
- 发现日与披露日独立。`funding.rounds` 只计该北京首次披露日、通过现有 memberIsCurrent 守卫的确认轮次。撤回、隐藏、修订、类别、发布日期精度及 composite 变化会即时遮蔽整个旧轮次；读取不重建表。`funding.articles` 是发现文章的当前轮次与排除原因：无日期、待发布、传闻、负面、汇总、疑似漏分、重复报道等。主报道不标为重复。
- `sources` 按独立 source ID 计贡献，含跨日发现、同源页面不重复轮次；`publishers` 按发现来源的 publicSourceName 规范发布者名称合并分页。`uniqueRounds` 指只有该来源/发布者贡献的轮次。一个多来源轮次可计入多个来源，但全局只计一笔。当前归属可随撤回或重建改变，不是冻结历史快照。
- `costs.day/month` 按 attempt.started_at 北京日/月统计 live 模型尝试，失败与重试也算，receipt 汇总费用不相加。仅严格 `article:<id>@<revision>` subject 归到文章发布者；发现页面不瓜分或重复费用，其余为 sourceId=null。币种、服务、模型、实际/估算/未计价分别分组，不做汇率换算。
- 原 attempt 有金额及币种、basis 时优先采用；无金额但有完整 token 用量和价格时复用价格 helper，以当前 service_prices 的模型价或服务默认价估算，显式返回每百万 token 价格依据。缺用量/价格/币种/basis 保留为 unpriced（amount=null），不是零费用。预算仅标示模型每月 CNY100 的运营约束，不含正文抓取等外部服务；有未计价或其他币种时不能凭 CNY 小计断言预算通过。
- 原始 processing_error、provider request/response、密钥与错误正文不返回。retryFailures 是处理账本累计失败次数，retryOutcome 的 recovered 要求当前版本同目的的模型失败后有成功 attempt 且文章已 analyzed；其他值是当前状态（scheduled/failed/recovered/none），不是完整重试日志。

验收使用本地 PostgreSQL、固定样例及现有融资守卫回归；生产连续七日快照、真实来源覆盖和预算核对留给 P0 A 的运营验收。
