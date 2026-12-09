# 融资轮次表上线手册（#27）

当前状态是**灰度上线准备**。本手册用于核对候选提交、安排首次回填、记录灰度证据和准备 #28 的路由切换。新冻结验收、生产首次回填和线上观察均待执行。此阶段现行入口仍是 `/preview/daily`、`/preview/weekly`、`/preview/monthly`。

## 冻结和放行门槛

历史依据是[融资规则的冻结复测](funding-rules.md#冻结复测)：原冻结提交 `13adc8792f3005bd472ba1867826dcfd5c84a581` 的投资方精度为 **23/27（85.2%），低于 90%**；该轮传闻盲评正反分母均为 0。正式切换仍受阻。已有开发回归、旧冻结结果和本地 smoke 各记录在自己的栏位。

### 新样本与执行顺序

1. 先在开发资料上收尾解析器、回归和指标，协调 #46 的规则提交。独立采样人另取至少 20 条未用于调参的留出报道，独立盲标真传闻与易混淆反例，并补负面进展、汇总稿及它们的确认对照。记录 ID、原文链接、原样标题／摘要、发布时间及精度、来源、人工公司／轮次／字段、交易分组、标注人及待复核项。
2. 在浏览评估输出之前做跨集合排重。同一笔交易的原稿、转载、后续披露和传闻／确认配对放在同一套内。检查已有开发集、历史留出集、已知回归和此前报告里已点名的样本，按 ID、归一化标题及交易证据排除重叠。独立标注有疑问先复核。样本或指标分母不足时，记录缺口，在首次开跑前完成补标。
3. 固定候选的解析器 commit、门槛与指标定义、评估脚本、精确命令和独立标签快照的版本或摘要。评估必须实际调用候选的 `modules/funding/backend/merge.ts` 与其传闻、字段归属路径。现有 `scripts/eval-funding.ts` 读取 prototype，`--final` 只有登记到 r3 的集合；给新冻结集配好候选评估入口并用合成对照核对分母后再冻结，当前没有可直接跑的 r4 命令。
4. 对冻结候选只跑一次独立留出和各盲评集。保存逐条分类、字段、成员、合并行、分子／分母和通过结论，归档样本版本、日期、候选 SHA 和复核人。另外在**原 122 条全部报道**上重建，用人工真实轮次逐一核对所有多成员行，记录实际合并行分母及每一个跨真实轮次的错误。全量审计不能替代独立留出评估。
5. 任一硬门槛失败或样本不足时保留灰度和解析提示。规则修改后先跑开发回归，再冻结新候选与新独立样本；已经看过结果的集合退出盲评。当前 #27 没有执行新冻结评估。

| 正式切换检查 | 通过线和分母 |
| --- | --- |
| 错并 | 全量 122 条建表及独立留出各为 0，分别至少有 10 个实际多成员合并行。 |
| 公司键和轮次 | 开发及独立留出各 ≥95%，各至少 20 条实际读出值。轮次以精确合并键计，未标注不算读出。 |
| 金额和投资方 | 开发及独立留出各 ≥90%，各至少 15 条实际读出值。投资方一条报道列出的名字需全部正确；字段填充率、名称召回另外报数。 |
| 传闻误判 | 0。盲评集至少 20 条真传闻及 20 条易混淆非传闻，并报真传闻召回。 |
| 负面进展和汇总建行 | 各为 0。按[既定口径](funding-rules.md#门槛)，负面进展与确认对照、汇总与单笔对照分别各至少 20 条。 |

零容忍项发现一条错误即失败，缺少分母的其他结果标“样本不足”。**正式切换和去掉提示分开审批**。除独立留出硬门槛外，去掉“解析可能有误”还须留出召回 ≥90%、误拆 ≤10%（规则内拆分单列，分母沿用既定口径），以及上线后连续 14 天无读者反馈错并或错金额、每天抽查 10 行无错并。几天灰度观察作为切换证据单列。

## 灰度发布、首次回填和回滚

以下是授予上线权限后的操作清单。所查数据库、站点和镜像均以当次审批记录为准。

### 1. 发布具备灰度能力的候选

- [ ] 保存上一个可回滚版本的 commit、共同应用镜像 ID/tag、部署配置版本和数据库／文件备份。Compose 的 `setup`、`api`、`worker`、`web` 共用 `aihot-app` 镜像标签，构建前保留可恢复产物。核对两版本迁移兼容性，尤其跨版本更新。预览部署与 #28 的正式路由版本分别记录。
- [ ] 按[部署更新规则](deploy.md#更新)构建，停旧 `api worker web` 后对健康的 DB 执行 `docker compose run --rm setup`，由 `scripts/migrate.ts` 和 `scripts/seed.ts` 完成迁移和种子设置。等待 setup 成功。迁移执行全量账本，应包含融资建表、代次 `0207`、字段、传闻及健康状态 `0260`–`0262` 等模块迁移。迁移错误先排查，保留旧入口的回滚预案。
- [ ] 依次启动新版 **API → worker → Web**。setup 已单独验证成功、DB 正常时，可用 `docker compose up -d --no-deps api`，通过 API 容器内部的 `http://127.0.0.1:3001/api/health` 验证 `200`、`db: "ok"` 及发布标识；接着用同样方式启动 `worker`，核对 worker 启动并注册 `funding.rebuild`，最后启动 `web`。非 Compose 用同一迁移入口，进程入口分别是 `apps/api/src/main.ts`、`apps/worker/src/main.ts`、`apps/web/server.ts`。实际版本也要核对镜像或进程提交，健康接口默认可能只报 `dev`。
- [ ] 在真实回填前验证守卫。匿名访问灰度 HTML、带键地址和 `.data` 返回 404，`/api/funding/{daily,weekly,monthly}` 返回 401；获准人员能读取灰度页面及 API。HTML 保留 `noindex, nofollow` 和 `private, no-store`，API 为 `private, no-cache`。预览别名须先鉴权再重定向；预览索引和推送仍禁用。操作记录禁止附会话值。

### 2. 首次回填与成功核对

- [ ] 记录请求前的 `requested`、`applied`、最近成功时间及数据库时间。状态行还未创建时按 0、0、无成功快照记。下面查询只读，不调整代次。

```sql
SELECT requested, applied, last_success->>'at' AS last_success_at,
       last_success->>'suspectedMissed' AS suspected_missed,
       last_success->>'roundups' AS roundups, clock_timestamp() AS observed_at
FROM funding_rebuild_state WHERE id = true;

SELECT job, status, started_at, finished_at
FROM job_runs
WHERE job IN ('funding.rebuild', 'funding.rebuild.enqueue')
ORDER BY id DESC LIMIT 20;
```

- [ ] 在新版 worker 可消费后执行 **一次**部署入队命令，记录提交时间和退出状态，再查询请求代次。当前命令只提交工作，已有等待作业时 pg-boss 的 `short` 去重仍可能返回成功。由值班人员核对本次请求的代次；并发有新请求时，使用入队后读到的 `requested` 作为保守目标水位。

```sh
docker compose run --rm api npm run rebuild -w @aihot/funding -- --enqueue
```

- [ ] 在后台“运行”及授权 `/api/admin/runs` 看 `funding.rebuild` 的记录和 `fundingHealth.lastSuccess`／`oldestPendingChangeAt`。**切换前必须看到一次实际提交**：`applied` 超过请求前值并达到目标代次、`last_success.at` 更新到本次回填之后，且复查时工作追到 `requested`。只有队列返回或一条无待办的 `ok` 记录不足以判通过。
- [ ] 核对灰度日周月与部署记录。看首次披露日、最早确认主稿、同轮成员、金额与投资方、传闻单列和链接、日期上下界、空态、筛选及 `ETag`。确认首轮回填在实际公开融资输入上应用了整表，必要时用授权只读来源计数交叉检查。健康指标是最后成功快照，`suspectedMissed` 和跳过原因用于排查，不能当成真实成交数。

### 3. 失败、健康和回滚

- **入队异常。** 命令非零可能表示请求代次已保存但写队列失败，后台有 `funding.rebuild.enqueue` 失败记录。先核对 `requested > applied`、数据库／队列连通和新版 worker 消费，修复后再通过同一入口补投，或等北京时间 00:00 的 `funding.rebuild-daily` 兜底；复查已应用代数和快照，不手改账本。
- **重建异常。** `funding.rebuild` 重试配置为 2 次、延后 60 秒。事务失败保留上一套提交的确认表、传闻表、`applied` 和 `last_success`，待处理变更仍在。读时版本守卫会把已失效成员对应的行或确认链接隐藏，即使上一快照存在。排障并重试，直到新快照已提交。直接重建是已有排障入口；省略 `--enqueue` 会立即写入派生表，值班人员明确批准后才使用，仍需核对应用代次。
- **代码回滚。** 先停止切换并将入口回到上一个可用灰度／旧路由版本。协调切回兼容的 API、worker、Web 镜像和路由缓存策略，避免公开 Web 搭配灰度 API，或旧 Web 配上已删除的内部接口。若数据库与旧镜像不兼容，先走已验证的备份恢复或前向修复流程；生产恢复须单独审批，记录恢复点后的写入影响。派生表可以从事实来源重建，避免为了撤回页面而还原公开文章。
- **回滚验收。** 对恢复版本复验健康、授权与匿名响应、导航地址及缓存命中规则，保存时间和版本。错误批量字段、错并、漏数据、灰度泄露或应用代次未推进时暂停 #28。

## 灰度观察记录

生产首轮证据和灰度观察**待执行**。上线后记录实际观察的起止日期（北京时间）和每天 **10 行** 的抽查。当天不足 10 行时记实有可见行与缺口，应用到多个可见日／周窗口时分别记它们的键，避免重复同一轮。每一行核对原报道、真实公司和轮次、首次披露时间、是否误合并或误拆、金额单点和币种、投资方、赛道、补充日和来源；有传闻邻近时同时核对其标签、时间和链接守卫。记录空值原因和发现后的处理、重建、复查。

| 北京日期／窗口 | 候选 SHA／已应用代 | 抽查数／缺口 | 轮次键与脱敏来源证据 | 错并／错金额／其他差异及复核 | 结论、复核人 |
| --- | --- | --- | --- | --- | --- |
| 待填写 | 待填写 | 待填写 | 待填写 | 待填写 | 待填写 |

另记每天队列失败、`oldestPendingChangeAt`、撤回后的可见性、回源缓存头和匿名抽查，保留实际结果而非“全通过”占位。收齐冻结报告、回填证据和实际灰度观察记录后，由切换责任人确认是否交给 #28。14 天撤提示另立观察记录。

## #28 旧引用与切换清单

| 区域 | 当前代码与引用 | #28 核对与去留 |
| --- | --- | --- |
| 路由与入口 | `packages/contracts/src/reader-pages.ts` 的七个旧路由指向 `report-latest.tsx`、`report-detail.tsx`、`daily-archive.tsx`；`apps/web/app/routes.ts` 引擎路由排在模块之前；`modules/funding/module.ts` 当前 `gray: true`。导航包括 `components/shell/nav.ts`、`site/site.ts` 的 `NAV.dailyReport`、`screens.ts` 和“我的”及返回路径。 | 同一候选替换三组无键／有键路由，删除旧报告前端及无消费者组件，新路由、公开 API 权限、导航、OG、台账和样稿一起生效。检查窄桌面侧栏、手机底栏、返回及“我的”。 |
| 存档、尾斜杠、别名 | 旧 `/daily/archive` 和 `/daily/archive.data` 当前打开旧存档；`modules/funding/web/daily.tsx` 的预览 loader 通过 `pagePathname` 和 `grayGet` 在授权后归一别名；`http-policy.ts` 的重定向表由 API/Web 共享。 | 切换后按 ADR 将 `/daily/archive` 301 到 `/daily`。逐个测三组无键／有键尾斜杠、存档尾斜杠、HTML 与 React Router `.data`（含查询串及无效日期）；确认一跳、合法目标和回源行为。灰度存续时保持授权先于预览重定向。核对旧英文报告路径的当前配置和其他语言分支。 |
| `llms.txt` | `packages/backend/src/publication/llms.ts` 的“按节奏轮询”和“更新节奏”两处无条件提日报周期，第一处还含周、月及旧 ETag 说明；RSS、v1、网页日报及 `/daily/archive` 链接由旧报告是否存在决定。 | 单独核对两条时刻文案；由新模块提供正式日周月地址，移除存档入口，按 `REPORTS.enabled` 和兼容方案处理旧报告宣传。保留全部动态和热点的真实轮询建议。 |
| Agent 与结构化数据 | `apps/web/app/routes/agent.tsx` 的 MCP／RSS／API meta 和首屏说明，`apps/web/app/features/agent/panels.tsx` 的日报周月 RSS、REST 路径、订阅频率及工具面板；`apps/web/app/lib/seo.ts` 的站点描述、DataDownload、旧报告图片、归档结构化数据。 | 核对实际提供的入口和周期，移走指向待退役产品或归档的宣传；历史公共接口如保留，应明示为历史出口。正式融资 HTML 与旧成刊 JSON、RSS、MCP 的用途分别描述，禁止把灰度 API 列为公开机器出口。检查 HTML/JSON-LD/OG/canonical 和英文参数。 |
| 站点地图与索引 | `packages/backend/src/publication/sitemap.ts` 目前列出旧日周月、存档和可见历史报告键；索引输出还含 IndexNow 的变更集。 | 关闭旧成刊的 sitemap/IndexNow 引用，改由融资模块提供可见正式窗口，剔除存档、灰度和筛选变体。核对 sitemap/news.xml、robots、普通／筛选 canonical 和撤回重新验证。 |
| 旧 OG | `apps/api/src/routes/og.ts` 的 `/og/reports/:kind/:file`，旧 `report-detail.tsx`／`seo.ts` 引用。 | 新融资页改用正式融资分享配置。旧 OG 如仍服务历史分享可暂留，保留旧图兼容契约并记录去留。确认无消费者才移除及更新 `tests/public-cache.test.ts`、`tests/page-metadata.standalone.test.ts`、`tests/report-outlets.test.ts` 中的旧期刊图预期。 |
| 五组站内报告 API | `apps/api/src/routes/site.ts` 的 `/api/site/reports/:kind`、`/:kind/latest-page`、`/:kind/navigation/:key`、`/daily/months/:month`、`/:kind/:key`，其中相对路径均接在 `/api/site/reports` 之后。旧报告 loaders 与 `ReportNav.tsx` 消费。 | 逐组确认前端及内部消费者迁移完毕，清理变为无消费者的站内路由和专用 fixtures。拆分仍需验证的公开发布层撤回、序号和缓存行为。检查 `tests/{english,publication,report-ordinals,report-outlets,readpath-performance}.test.ts` 中的直接请求。 |
| 公共旧报告出口 | 已注册的 `/api/v1/{dailies,weeklies,monthlies}` 和 Agent 对应周期路由、`/feed/{daily,weekly,monthly}.xml`、MCP 三个报告工具、OpenAPI。后台旧 `reports` 表、成刊任务、`REPORTS.enabled=false`。 | 本轮融资表的新版公共 REST、RSS、MCP 另行规划。历史对外契约或后台机制的退役由后续票管理。#28 先核对可发现性、保留历史说明与现有客户端兼容，不把旧端点响应悄悄改成融资表。 |
| 前端和 smoke 测试 | `apps/web/tests/report-ordinals.test.ts` 对 `/daily/archive`、最新及有键的旧刊头和导航断言；`tests/report-ordinals.test.ts` 另外覆盖后端发布层。相关 `apps/web/tests/{navigation-performance,cache,page-width,funding-windows,funding-daily,request-target,report-discovery}.test.ts`、`tests/page-metadata.standalone.test.ts`。 | 旧刊前端删除时替换或删除只依赖其刊头／导航呈现的测试，保留仍有效的发布层断言，新增融资时间窗和已保护 HTML／`.data` 断言。宽度覆盖 320–1280px、手机抽屉焦点和筛选；当前 `scripts/smoke.ts` 将旧存档期望为 200，#28 更新为 301 并加三组窗口及公开缓存检查。 |

### 切换缓存与符号表

- [ ] 对每个实际使用的代理／CDN，先列出缓存键和 TTL。旧最新／存档 loader 上限 600 秒，旧详情上限 3600 秒（回源或翻译状态可能缩短），旧站内报告 API 上限 60／120 秒，旧报告 OG 图的浏览器／共享缓存分别 300／3600 秒。现场以 `Cache-Control`、`Age` 和代理规则判定，分别查 HTML、`.data`、尾斜杠与错误／重定向缓存。发布前要能精确失效受影响的旧 URL，或关闭重用并等待剩余有效期结束。
- [ ] API 和 Web 切换使用同一候选。验证之前暂缓对外切流，确保无混合路由。按已知键清理三组无键、有键、带查询及 `.data`、旧存档／别名、涉及的旧站内 API、OG 和索引文档缓存。若入口经过自定义 CDN，操作在该 CDN 完成，仓库自身不代为清理。用新客户端和同一已开客户端复查，每次联机导航到融资页向回源确认；按 ADR 对这些路由关闭客户端载荷复用。
- [ ] 检查融资页与 API 回源头和 ETag，不使用共享 `s-maxage`。旧 ETag 在可见性变化后不应返回旧视图的 304。正式页按窗口给 canonical，筛选变体保持 noindex；公开前旧预览不进索引。缓存或源站不一致时按上述回滚步骤恢复灰度，并再清理受影响的公开缓存。

## 本地演练命令与边界

此次用已有集成夹具，Node 24 和本机 PostgreSQL，数据库专用 `funding27prep_test`。在仓库根目录运行（`PATH` 须能找到 Node 24 和 PostgreSQL 工具）。夹具通过测试加载器建立隔离副本，子进程直接调用 `modules/funding/scripts/rebuild.ts --enqueue`，避免读取站点环境文件。

```sh
env -i PATH="$PATH" USER="$(id -un)" HOME="$HOME" \
  DATABASE_URL=postgres://127.0.0.1:5432/funding27prep_test \
  COLLECT_ENABLED=false MODEL_CALLS_ENABLED=false \
  FEISHU_CONTENT_PUSH_ENABLED=false FEISHU_INTERNAL_ENABLED=false \
  DINGTALK_CONTENT_PUSH_ENABLED=false INDEXNOW_SUBMIT_ENABLED=false BAIDU_PUSH_ENABLED=false \
  node --test-global-setup=tests/databases.ts --import ./tests/databases.ts \
  --test modules/funding/tests/lifecycle.test.ts modules/funding/tests/windows.test.ts
```

**本地 39/39 通过。** 验证真实 CLI 首次入队、worker 发布预览、`applied == requested`、新请求追赶、注入失败后旧表及应用代次回滚、保留脏代次及告警、重试修复、守卫隐藏和 ETag。试验使用虚构报道和应用测试接缝。本地结果不替代生产回填、灰度观察、独立冻结或 #28 验收。
