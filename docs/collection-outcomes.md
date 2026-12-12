# 逐源结果对账读取契约（#55 P0 A4）

入口 `readCollectionOutcomes(day, now?)` 位于 backend/admin/collection-outcomes；共享类型从 contracts/admin 导出。它只读数据库、不发采集或模型请求。必须由受保护的管理员消费者调用，本片不添加 HTTP 路由。

- `day` 是严格北京日。`articles` 是该日 article_discoveries 的文章集合；相同来源不同 via 合成一次发现，保留最早时间。ID、当前版本、原始标题/链接、发布者、当前分类、处理状态、脱敏原因码、失败次数与当前重试结果分开列出。没有发现记录的历史不推断为当天发现。
- 发现日与披露日独立。`funding.rounds` 只计该北京首次披露日、通过现有 memberIsCurrent 守卫的确认轮次。撤回、隐藏、修订、类别、发布日期精度及 composite 变化会即时遮蔽整个旧轮次；读取不重建表。`funding.articles` 是发现文章的当前轮次与排除原因：无日期、待发布、传闻、负面、汇总、疑似漏分、重复报道等。主报道不标为重复。
- `sources` 按独立 source ID 计贡献，含跨日发现、同源页面不重复轮次；`publishers` 按发现来源的 publicSourceName 规范发布者名称合并分页。`uniqueRounds` 指只有该来源/发布者贡献的轮次。一个多来源轮次可计入多个来源，但全局只计一笔。当前归属可随撤回或重建改变，不是冻结历史快照。
- `costs.day/month` 按 attempt.started_at 北京日/月统计 live 模型尝试，失败与重试也算，receipt 汇总费用不相加。仅严格 `article:<id>@<revision>` subject 归到文章发布者；发现页面不瓜分或重复费用，其余为 sourceId=null。币种、服务、模型、实际/估算/未计价分别分组，不做汇率换算。
- 原 attempt 有金额及币种、basis 时优先采用；无金额但有完整 token 用量和价格时复用价格 helper，以当前 service_prices 的模型价或服务默认价估算，显式返回每百万 token 价格依据。缺用量/价格/币种/basis 保留为 unpriced（amount=null），不是零费用。预算仅标示模型每月 CNY100 的运营约束，不含正文抓取等外部服务；有未计价或其他币种时不能凭 CNY 小计断言预算通过。
- 原始 processing_error、provider request/response、密钥与错误正文不返回。retryFailures 是处理账本的当前连续失败次数（恢复后重置），retryOutcome 的 recovered 要求当前版本同目的的模型失败后有成功 attempt 且文章已 analyzed；其他值是当前状态（scheduled/failed/recovered/none），不是完整重试日志。

验收使用本地 PostgreSQL、固定样例及现有融资守卫回归；生产连续七日快照、真实来源覆盖和预算核对留给 P0 A 的运营验收。

## 管理员结果视图（#55 A5a）

`GET /api/admin/runs/outcomes?day=YYYY-MM-DD` 经过 `adminHandler`，所有结果（含拒绝请求）均为 `no-store`。必须提供唯一的有效北京日，不接受重复参数、日期溢出、非补零日期或未来日期；未登录返回 401。它只调用现有读取层，不触发采集、模型、重试或重建。

后台运行页的“逐源结果对账”进入 `/admin/runs/collection?day=...`。未指定日期时规范化为昨日北京日；地址中的日期决定读取范围，页面不轮询、不在刷新或跨日时改写已选日期。前后日、刷新、浏览器返回及返回运行页后再进入均保留日期。

页面分开显示发现日文章和通过守卫的披露日确认轮次，列出轮次成员 ID、每源及发布者独有贡献。来源可展开核对原始标题、仅允许无凭据 HTTP(S) 的原文链接、文章 ID/版本、分类、当前公开状态、脱敏处理原因和重试结果；重复报道也显示所属轮次。失败计数按处理账本的**当前连续失败计数**显示，恢复后会重置，不宣称为完整历史累计。原始错误正文、模型请求/响应和凭据不进入 UI。

日/月模型费用各自按币种与 actual/estimated 汇总；未计价按尝试次数单列，下方保留发布者来源归属、未归属项、模型/服务和价格依据。不换汇、不将未知费用作零，不根据 CNY 小计判定每月 ¥100 的模型预算通过。

覆盖卡片当前明确标记“覆盖待核对”：应采任务与截止完成情况由 A5b 接入后再验收。A5b 可替换 `apps/web/app/routes/admin/collection.tsx` 中日期表单之后的覆盖卡片；结果接口与 `loaderData.result: CollectionOutcomes` 保持独立。无发现或无可见轮次只表示当前记录为空，不表示收齐或零融资。

本片测试使用本地 API 桩与 Chromium，覆盖 1280px 桌面、320px 手机、日期历史、原文链接过滤、费用分组与空态；实际生产逐源覆盖和连续七日运营验收未执行。

实现验收（隔离 PG17 `outcomes_view_test` / Node 24.23.0）：API 测试先红 `404 !== 401`，页面测试先红 `404 !== 302`；实现后管理员 API 与 staged architecture 47/47 通过，完整数据库 1475 通过、26 跳过、0 失败，完整 Web 91 通过、3 跳过、0 失败，类型与构建通过，本地 built-site smoke 29/29 通过。未改 schema、预算、采集或模型链路；未连接生产，未更改公共域名。

## 脱敏处理原因细分（#55 P0 A）

`processingReason` 保留原有通用码，新增仅由现有落库格式明确支持的原因：`extract-timeout`（正文提取请求超时）、`provider-refused`（服务明确拒绝请求）、`budget-wait`（预算窗口等待）与 `receipt-unknown`（请求回执结果未知）。正文提取按明确超时标记与 `extract-failed` 区分；`Budget for … exhausted (…)` 只有同时存在重试时间才归为预算等待；`receipt <数字> outcome unknown` 只用于实际失败状态。服务拒绝仅采用保存的服务名加明确 HTTP 400/401/402/403/404/422 或 content-filter finish-reason 格式，429/5xx、普通“refused”词句及其他模糊错误维持通用处理失败，不能凭耗时或错误词猜原因。

只有当前失败或当前安排重试的文章才读取这些错误证据；已分析文章的旧错误不会重新显示成失败原因。界面使用固定中文标签，原始错误/凭据不进入结果；重试结果、连续失败次数、发现日与披露日口径、费用和预算均不改变。这些原因不是完整失败历史，也不保证能细分缺少明确证据的旧记录。
