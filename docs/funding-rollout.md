# 融资轮次表上线手册（#27）

生产操作状态仍是**灰度上线准备**，本地 #28 正式路由候选未部署，候选实施记录见末章。下表的旧代码位置是切换前盘点基线。本手册用于核对候选提交、安排首次回填、记录灰度证据和准备 #28 的路由切换。新冻结验收、生产首次回填和线上观察均待执行。此阶段现行入口仍是 `/preview/daily`、`/preview/weekly`、`/preview/monthly`。

## 冻结和放行门槛

历史依据是[融资规则的冻结复测](funding-rules.md#冻结复测)：原冻结提交 `13adc8792f3005bd472ba1867826dcfd5c84a581` 的投资方精度为 **23/27（85.2%），低于 90%**；该轮传闻盲评正反分母均为 0。正式切换仍受阻。已有开发回归、旧冻结结果和本地 smoke 各记录在自己的栏位。

### 新样本与执行顺序

1. 先在开发资料上收尾解析器、回归和指标，协调 #46 的规则提交。采样人另取至少 20 条未用于调参的留出报道，并准备传闻、易混淆反例、负面进展、汇总稿及相应确认对照。有公开来源的报道默认纳入素材。分类和字段以报道发表时的原文表述为准，逐笔交易事实无需另行核验。这里的盲评检验引擎能否正确读取报道，样本不用于投资决策。记录 ID、原文链接、原样标题／摘要、发布时间及精度、来源、按报道初标的公司／轮次／字段、交易分组及标注人。参见 [#27 采样口径更新](https://github.com/anzchy/VCHOT/issues/27#issuecomment-7544869135)。
2. 在浏览评估输出之前做跨集合排重。同一笔交易的原稿、转载、后续披露和传闻／确认配对放在同一套内。结合已有开发集、历史留出集、已知回归和此前报告里已点名的样本，按 ID、归一化标题和已知交易关系排除重叠。原文没有足够信息时，保留样本并分别记录未知字段或归属。素材纳入与正式计分分开，缺少可计分标签或实际分母不足时如实报告。
3. 固定候选的解析器 commit、门槛与指标定义、评估脚本、精确命令和独立标签快照的版本或摘要。评估必须实际调用候选的 `modules/funding/backend/merge.ts` 与其传闻、字段归属路径。候选提交使用下文的[运行候选引擎评估](#运行候选引擎评估)命令。历史 `scripts/eval-funding.ts` 继续保留 prototype 的结果和复现命令。
4. 对冻结候选只跑一次独立留出和各盲评集。保存逐条分类、字段、成员、合并行、分子／分母和通过结论，归档样本版本、日期、候选 SHA 和复核人。另外在**原 122 条全部报道**上重建，用人工真实轮次逐一核对所有多成员行，记录实际合并行分母及每一个跨真实轮次的错误。全量审计不能替代独立留出评估。
5. 任一硬门槛失败或样本不足时保留灰度和解析提示。规则修改后先跑开发回归，再冻结新候选与新独立样本；已经看过结果的集合退出盲评。当前 #27 没有执行新冻结评估。

| 正式切换检查 | 通过线和分母 |
| --- | --- |
| 错并 | 全量 122 条建表及独立留出各为 0，分别至少有 10 个实际多成员合并行。 |
| 公司键和轮次 | 开发及独立留出各 ≥95%，各至少 20 条实际读出值。轮次以精确合并键计，未标注不算读出。 |
| 金额和投资方 | 开发及独立留出各 ≥90%，各至少 15 条实际读出值。投资方一条报道列出的名字需全部正确；字段填充率、名称召回另外报数。 |
| 传闻误判 | 0。盲评集至少 20 条原文明确写为待定或未经确认的传闻，以及 20 条易混淆反例，并报传闻召回。按报道发表时的措辞判断融资状态及其修饰对象。 |
| 负面进展和汇总建行 | 各为 0。按[既定口径](funding-rules.md#门槛)，负面进展与确认对照、汇总与单笔对照分别各至少 20 条。 |

零容忍项发现一条错误即失败，缺少分母的其他结果标“样本不足”。**正式切换和去掉提示分开审批**。除独立留出硬门槛外，去掉“解析可能有误”还须留出召回 ≥90%、误拆 ≤10%（规则内拆分单列，分母沿用既定口径），以及上线后连续 14 天无读者反馈错并或错金额、每天抽查 10 行无错并。几天灰度观察作为切换证据单列。

### 运行候选引擎评估

评估入口使用 Node.js 24。先在候选工作树记录完整 HEAD SHA，把每套独立标注的 JSON 和预定报告路径交给执行人。预检只读原文与标注，核对类型、ID、同源同时间同文重复、必需标签及分类套的样本数，输出 `evidence.input.sha256`、`coverage`、`short`。单套预检不看其他套；跨套及与历史材料的排重、清单摘要和复核由下文的[冻结预检](#冻结预检)检查，同公司同轮次的交易级相符由复核人逐条签核。`coverage` 保留非空金标和多篇交易的计数，用于了解样本构成。

```bash
node scripts/eval-funding-engine.ts --candidate "$candidate" --suite "$suite" \
  --input "$fixture" --validate-only --output "$preflight"
node scripts/eval-funding-engine.ts --candidate "$candidate" --suite "$suite" \
  --input "$fixture" --input-sha256 "$fixture_sha256" --final --output "$report"
```

`$suite` 逐套取 `holdout`、`rumours`、`negatives`、`roundups`。从预检复制 `$fixture_sha256`。正式执行要求干净的候选工作树、相同的输入摘要和新的输出路径。报告含候选、Node 版本、输入摘要与适用硬门槛。进程退出码 2 表示命令或输入错误。成功产出 JSON 后以 `verdict` 判读。任一套观察到的错并、传闻误判、负面进展建行或汇总稿建行都列入 `zeroToleranceFailures`，总评失败。其余适用的硬门槛失败也计失败。若没有这些错误，`preflightVerdict` 或本套适用硬门槛的样本不足进入总评。正式字段精度分母按候选实际读值计。对明确为 `null` 或 `[]` 的金标误读出值，该读值进分母并计错。全量和留出套的错并分母取实际多成员行，最低 10 行。`warningRemoval` 另列留出集的召回和误拆门槛。误拆的至少 10 个多篇真实轮次要求仅用于撤提示，线上观察证据另行归档。每套只运行一次正式评估。JSON 明细含原文标注与候选判读，应放在独立评估的证据目录。

| 输入 `{ "items": [...] }` | 填写口径 |
|---|---|
| 每篇的 `id`、`title`、`summary`、`publishedAt`、`source` | 唯一 ID、发布标题、发布摘要（缺摘要填 `null`）、带时区的 ISO 时间或北京时间日期 `YYYY-MM-DD`、`{ "id": "...", "name": "..." }`。 |
| `discoveredAt`、`dateOnly`、`revision`、`tags`、`composite` | 独立输入填写候选实际收到的发现时间、日期精度、发布版本、发布标签和复合范围。历史快照可用 `timelineAt`，缺少发现时间时沿用 `publishedAt`。兼容缺项时，版本默认为 1、标签为空、日期输入自动为仅日期，其他标记默认为 `false`。 |
| 每篇的 `gold.kind` | `holdout` 支持 `confirmed`、`rumour`、`negative`、`roundup`。`rumours` 用真传闻及 `confirmed` 或 `negative` 易混淆对照，选填 `trap` 命名陷阱。`negatives` 和 `roundups` 分别用对应类型及 `confirmed` 对照。 |
| 确认轮次及字段 | `gold.round` 是人工认定的真实交易 ID，同一轮的多篇文章复用该 ID。`gold.company` 为公司名（认可的等价名用 `/` 分隔），`gold.label` 为合并键（无标注轮次写 `未标注`），`gold.amount` 为金额原文或 `null`，`gold.investors` 为具名投资方数组（无填 `[]`）。开发套和留出集的确认报道需显式填写上述字段，省略记为缺标签。错并审计的确认报道需要真实交易 ID。汇总稿套的单笔对照也填 `gold.company`。 |
| 确认链接对照 | 真传闻和后续确认报道可填写同一 `gold.pair` 人工交易 ID。报告列出时间差、实际链接及 60 天窗内外报数。 |

`detail.called` 是逐篇独立运行的分类、轮次和字段，供逐篇精度、正确填充和投资方召回计分。`confirmedRows` 和 `rumourRows` 来自整套输入分别经过生产合并，保留成员 ID、来源、合并键、末轮展示和确认链接。金额列同时给出生产选值及冲突披露；发布者为输入快照里的来源名。分组审计列出每个实际多成员行、成员的真实交易标注、错并及缺标注，真实交易分组列出缺行、误拆和规则内拆分。确认字段未标注时单列 `unevaluable`（存在读值）和 `missingGold`（缺金标）。有无法核对的读值时，该指标至多为样本不足。

原 122 报道错并审计及 40 条开发子集是开放回归。分别以 `audit` 或 `dev` 运行，使用不同报告路径。原 122 篇审计要求 `auditScope: historical-122`，由篇数、原始快照与历史标注的两个固定 SHA-256 共同确认。`auditScope: custom` 的结论仅覆盖该次自定义样本。

```bash
node scripts/eval-funding-engine.ts --candidate "$candidate" --suite audit \
  --input tests/fixtures/funding/snapshot-2026-12-06.json \
  --labels tests/fixtures/funding/labels.json --output "$audit_report"
```

### 冻结预检

r7 的采样代理在交接后改写了排重辅助文件，封存摘要与实际文件不再一致；汇总套又有两篇出现在上一轮的原始候选池里。单套预检看不到这类问题。冻结前，样本负责人写一份冻结清单，在候选工作树运行预检；复核人拿到同一份清单再跑一次，核对报告里的摘要后登记复核。

```bash
node scripts/funding-freeze-preflight.ts --manifest "$manifest" --output "$freeze_preflight"
```

清单（路径相对清单所在目录，`sha256` 为封存时的摘要；时间都带时区）：

```json
{
  "version": 1, "round": "r8", "candidate": "<完整 HEAD SHA>", "operator": "<样本负责人>", "createdAt": "<带时区时间>",
  "suites": [
    { "suite": "dev", "input": { "path": "…", "sha256": "…" }, "labels": { "path": "…", "sha256": "…" } },
    { "suite": "audit", "input": { "path": "snapshot-2026-12-06.json", "sha256": "…" }, "labels": { "path": "labels.json", "sha256": "…" } },
    { "suite": "holdout", "input": { "path": "holdout.json", "sha256": "…" },
      "provenance": { "sampler": "<采样人>", "collectedAt": "<日期>", "pool": "<取样范围与来源>" } }
  ],
  "exclusions": [
    { "name": "r7-consumed", "round": "r7", "kind": "consumed", "path": "r7/holdout.json", "sha256": "…" },
    { "name": "r7-pool", "round": "r7", "kind": "pool", "path": "r7/candidate-pool.json", "sha256": "…" }
  ],
  "review": { "reviewer": "<第二人>", "manifestDigest": "<预检报告的 manifestDigest>", "reviewedAt": "<带时区时间>",
    "acknowledgements": [ { "by": "deal", "suite": "holdout", "id": "…", "with": "r6-consumed", "reason": "<核对过的理由>" } ] }
}
```

（示例只写出部分套；正式清单 `rumours`、`negatives`、`roundups` 与 `holdout` 写法相同，r5–r7 每轮各列 `consumed` 和 `pool`。）

每套先得到自己的结论 `suites[].local`（`结构通过`／`样本不足`／`错误`）和按计分层的分母，单独一套也能看结构和分母。总的 `verdict` 是 #27 验收是否可以开始，与单套结论分开：

| 检查 | 不通过时 |
| --- | --- |
| 正式必需的六套都在且各列一次：`dev`、`audit`、`holdout`、`rumours`、`negatives`、`roundups`；`audit` 是固定的原 122 篇快照加历史标注（`historical-122`） | 缺套或审计不是原 122 篇：`不完整`，逐项列在 `gaps`。同一套列两次：`拒绝`，否则重复的套之间不比排重 |
| 排重材料：r5、r6、r7 每轮的已消耗集合（`kind: "consumed"`）和原始候选池（`kind: "pool"`，含未入选候选、摘录、原始 URL、转载）都列在 `exclusions`，每份各是一个文件，至少有一条可比记录（有效链接、8 字以上的标题，或已标注的公司加轮次）。报告的 `exclusions` 列出每份的可比记录数和链接、标题、交易数 | 缺任一项：`不完整`，列在 `gaps`。列出的文件读不到、没有可比记录（如 `{"items": []}`，或只有 ID、短标题、备注），或同一份文件列作两份材料：`拒绝`。工具不会去找没列出的目录 |
| 清单里每个文件的 SHA-256 与封存值一致；候选是当前工作树的 HEAD | `拒绝`。封存后的文件不改；补查另建新文件并重新封存 |
| 独立样本与本轮其他套、排重材料、仓库 `tests/fixtures/funding/` 全部材料比对。链接去掉协议、`www.`、片段、末尾斜杠和跟踪参数后比；标题经 NFKC、忽略大小写、空白和标点后比（不足 8 字不比）；同一 `gold.round` 或 `gold.pair` 出现在两套 | `拒绝`，列在 `overlaps`。同一交易的多篇报道在同一套内是应有的 |
| 可信交易标识：独立样本金标的公司（每个 `/` 分隔的名称）加轮次标签，与其他套或排重材料里同公司同轮次的条目相符；或 ID 与清单列出的排重材料相同 | 列在 `pendingMatches`，`不完整`。复核人逐条核对后在 `review.acknowledgements` 写明理由才算签核（移入 `acknowledged`）；空理由不算。仓库夹具的 ID 是测试编号，不比 |
| 每篇有原文链接和计分层，每套有采样人、采集日期和取样范围 | `拒绝`，列出缺项的 ID |
| 按计分层分别读样本（与评估同一个读取和覆盖函数）。硬门槛按 `published` 层判断，`original` 层单列。留出集的金标已低于最低分母的，直接记为样本不足：公司、轮次 20，金额、投资方 15，多篇真实轮次 10 | `样本不足`。实际有效分母是候选读出的值，以正式评估报告为准 |
| 复核：`review.manifestDigest` 等于本次报告的 `manifestDigest`（不含复核块的清单加全部文件摘要和仓库夹具摘要）；复核人非空，不是 `operator`，也不是任何一套的采样人；`reviewedAt` 带时区，不早于 `createdAt`，不晚于现在 | `摘要不符`、`复核无效` 或 `未复核`，总结论为 `未复核` |

结论按 `拒绝` → `不完整` → `样本不足` → `未复核` → `机器预检通过` 的顺序取第一个成立的。只有 `机器预检通过` 时才能对候选只跑一次正式评估。`dev` 和 `audit` 是开放回归，不当作独立证据，不查排重。

**机器判定与人工判断的边界。** 工具只判定能从文件本身算出来的事：文件在不在、摘要对不对、套和材料齐不齐、链接／标题／交易标识是否相符、字段和时间是否合规、分母是否够。以下由人负责，报告的 `humanChecks` 逐项列出：复核人的身份与签名（报告里 `signatureVerified` 始终为 `false`，工具只登记复核记录）；排重材料是否列全、内容是否如实（工具只保证每份有可比记录，并报告条数，不判断条数是否够）；金标、计分层和来源是否属实；已签核的同公司同轮次相符理由是否成立。`机器预检通过` 不等于 #27 验收通过。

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

**观察记录绑定候选。** 7 个北京日的报告只能证明在同一份部署上的表现。每天记录部署的提交和镜像、`requested`／`applied`、`last_success.at`、核对时间、复核人，以及 10 行抽查。旧版生产的回填、追平代次和抽查不能代替候选版。用冻结预检同时核对：

```bash
node scripts/funding-freeze-preflight.ts --manifest "$manifest" --observations "$observations" --output "$observation_report"
```

```json
{ "candidate": "<冻结清单的候选 SHA>", "deployment": { "image": "<镜像 ID/tag>", "deployedAt": "<带时区时间>" },
  "days": [ { "day": "2026-12-13", "deploySha": "…", "image": "…", "requested": 31, "applied": 31,
    "lastSuccessAt": "<带时区时间>", "checkedAt": "<带时区时间>", "reviewer": "…",
    "gap": { "visibleRows": 6, "reason": "<当天可见行不足 10 的原因>" },
    "rows": [ { "roundKey": "…", "window": "daily:2026-12-13", "evidence": "…", "wrongMerge": false, "wrongAmount": false } ] } ] }
```

| 规则 | 结论 |
| --- | --- |
| 某天不是部署之后的完整北京日（部署当天及之前）、当天还没结束，或核对时间在未来；`deploySha` 不是候选、镜像为空或与部署记录不同；任何时间没有时区 | `拒绝`：那一天的证据属于别的版本，或还不能存在 |
| `lastSuccessAt` 不在当天；`checkedAt` 不在当天或次日，或早于 `lastSuccessAt` | `拒绝`：每天要有当天自己的成功重建，核对在当天结束后的次日内完成 |
| `requested`／`applied` 不是非负整数，`applied` 超过 `requested`，或不高于前一个记录日（复制同一条状态） | `拒绝` |
| 同一轮次键在两天被重复抽查；记录的候选不是冻结清单的候选 | `拒绝` |
| `applied` 小于 `requested`（当天未追平） | `证据不足`：当天不计入 |
| `gap` 写明的可见行数少于当天列出的抽查行数（如可见 0 行却抽查 1 行，可见 3 行却抽查 4 行） | `拒绝`：记录自相矛盾 |
| 某行缺轮次键、证据，或 `wrongMerge`／`wrongAmount` 不是布尔值；`window` 不是当天所在的窗口：`daily:<当天>`、`weekly:<当天所在 ISO 周，如 2026-W50>` 或 `monthly:<当天所在月，如 2026-12>`（与融资页的窗口键相同，按北京日期计算），写错年份、日期不存在或多出其他内容都不算 | 该行不算已检查。别的日子窗口里的行不算这一天的抽查 |
| 当天已检查不足 10 行：没有 `gap`，或 `gap` 不是 `{visibleRows, reason}`，或已检查的行少于写明的可见行数；当天没有已检查的行；缺复核人 | `证据不足`：当天不计入。写明可见行数和原因、可见行全部检查的短日计入，列在 `gaps` |
| 可计入的日子不足部署后连续 7 个北京日 | `证据不足` |
| 抽查发现错并或错金额 | `有错误`，逐条列出，不按平均值折算 |
| 以上都没有 | `通过` |

`拒绝` 是记录本身不成立，`证据不足` 是记录成立但还不够证明，两者都不能当作完成；补的是新的观察日，不是改写已有的时间或缺口。机器只核对这些字段彼此一致；部署提交、镜像、代次和重建时间要附只读查询或后台截图，每行核对的内容是否如实由复核人抽查证据（报告的 `humanChecks`）。`通过` 只说明记录完整且未见错误，是否切换仍由切换责任人结合冻结报告和回填证据判断。

另记每天队列失败、`oldestPendingChangeAt`、撤回后的可见性、回源缓存头和匿名抽查，保留实际结果而非“全通过”占位。收齐冻结报告、回填证据和实际灰度观察记录后，由切换责任人确认是否交给 #28。14 天撤提示另立观察记录。

## #28 旧引用与切换清单（切换前基线）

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

### 旧刊出链和 RSS 自动发现

历史成刊的刊发键与融资窗口的首次披露键语义不同，即使日期写法相同也不能直接互换。#28 切换前逐项登记已批准的处理方式、目标地址和实际响应。若沿用某个历史后端出口，其网页出链也需要同步决定。以下是切换清单，兼容入口的设置待 #28 确认。

| 消费者与源处 | 现行旧刊语义 | #28 去留与回归定位 |
| --- | --- | --- |
| 文章详情的两处「收录于」。[item.tsx](../apps/web/app/routes/item.tsx) 中的 `daily` 构造 `/daily/${item.daily.key}`，供桌面侧栏 `RailSection` 和手机正文末的首枚标签使用。[detail.ts](../packages/backend/src/publication/detail.ts) 通过 [reports.ts](../packages/backend/src/publication/reports.ts) 的 `firstDaily` 提供刊期及头条标识。 | 链接指向最早实际刊载该文章的成刊，是否头条也来自该刊期。文章可能不属于确认融资轮次，刊发日也可能落在融资窗口之外。 | 两处入口成对处理。保留可点击的刊载关系时，链接须指向经批准的历史成刊兼容入口；没有兼容入口时，移除旧出链，并按确定的文案决定是否保留静态刊载信息。用 [page-links.standalone.test.ts](../tests/page-links.standalone.test.ts) 的 `links-lead`、`links-entry`、`links-none` 核对桌面及手机、头条、无刊载关系，并补切换后目标响应断言。[report-outlets.test.ts](../tests/report-outlets.test.ts) 中 `an article page names the first daily…` 等用例核对后端刊载归属，保留历史后端时继续运行。 |
| Agent Markdown 使用说明。[agent.ts](../packages/backend/src/publication/agent.ts) 的 `agentGuide`，经 [routes/agent.ts](../apps/api/src/routes/agent.ts) 的 `GET /api/v1/agent` 输出。 | 开场和问答表仍把 `/api/v1/agent/{daily,weekly,monthly}` 及指定期介绍为可获取的最新或指定成刊。这里的地址是历史 Markdown 报告，与 Agent 网页面板列出的 JSON API 分开。 | 与 Agent 面板及 `llms.txt` 一起更新现行能力说明。保留旧 Markdown 端点时明确是历史成刊，并在确定兼容方案后保留历史引导。用 [agent-public.test.ts](../tests/agent-public.test.ts) 的 `Agent discovery uses the configured identity, address and categories` 核对指南 HTTP／ETag；在该用例补日周月最新／指定期文案断言，并核对中文及已启用的英文。对 `/api/v1/agent` 的旧缓存重新验证。 |
| 旧刊 JSON 的网页出链。[links.ts](../packages/backend/src/publication/links.ts) 的 `dailyUrl`／`periodUrl`，及 [reports.ts](../packages/backend/src/publication/reports.ts) 的 `v1Dailies`、`dailyWithNotes`／`v1Daily`、`v1Periods`／`v1Period`。同族消费者还包括 [publication/agent.ts](../packages/backend/src/publication/agent.ts) 的 `dailyAnswer`／`periodAnswer`，以及 [MCP](../apps/api/src/routes/mcp.ts) 调用的成刊回答。 | JSON 的 `links.aihot` 与 `attribution.url` 指向成刊页面；无条目 ID 的引用可能以同一成刊 URL 作为归属。Agent Markdown 和 MCP 文本也会输出此链接。单篇条目的 `/items/:id` 及原文链接有各自语义。 | 保留旧端点时，核对成刊链接和归属是否都迁至已批准的兼容地址，或按另行批准的契约调整处理。旧刊正文、期号、条目及原文链接继续按旧契约读。用 [report-outlets.test.ts](../tests/report-outlets.test.ts) 的 `dailyOutlets` 与周月对照，核对最新、指定期和列表的 JSON、Markdown，补成刊链接及落点验证；对 MCP 成刊回答做同样核对。不要把这些历史字段当成融资窗口链接。 |
| 旧刊订阅的频道和条目出链。[feeds.ts](../packages/backend/src/publication/feeds.ts) 的日周月 `FEEDS.homePath`、`channel`、`issueXml`、`reportFeed`，通过 [routes/feeds.ts](../apps/api/src/routes/feeds.ts) 注册。 | 不仅频道 `<link>` 指向旧 `/daily`、`/weekly`、`/monthly`，每一期的 `<item><link>` 和描述内的归属链接也指向旧带键成刊。频道自链接与已有 GUID 供订阅器识别订阅和期号。 | 新融资页不宣传旧刊 RSS；若历史订阅继续服务，分别为频道主页、条目及描述出链落实已批准的历史落点，同时核对订阅 self、GUID 及正文条目链接契约。以 [report-outlets.test.ts](../tests/report-outlets.test.ts) 的虚构成刊夹具补 `GET /feed/{daily,weekly,monthly}.xml` 的频道和期条目断言，[public-cache.test.ts](../tests/public-cache.test.ts) 核对所保留 feed 的 HTTP 缓存，并复查遗留订阅读取旧 ETag 后的可见结果。 |
| 关于页与旧刊内部导航。[about.tsx](../apps/web/app/routes/about.tsx) 的「读最新日报」直达 `/daily`。同族扫描还确认 [ReportNav.tsx](../apps/web/app/features/report/ReportNav.tsx)、[ReportPaper.tsx](../apps/web/app/features/report/ReportPaper.tsx)、[daily-archive.tsx](../apps/web/app/routes/daily-archive.tsx) 经 `reportPath` 或硬编码链接导向旧期、旧存档，含无脚本存档链接和存档 JSON-LD。 | 关于页承诺最新一期文章式日报；旧刊导航的前后是期号序列，存档的结构化条目也是旧刊。 | 迁移或移除关于页旧刊 CTA 与对应中英文文案。如保留历史前端兼容入口，旧期之间的导航及结构化条目也要指向同一历史入口。用 [page-links.standalone.test.ts](../tests/page-links.standalone.test.ts) 的 SSR 接缝补 `GET /about` 的文案、href、目标断言；用 [Web report-ordinals](../apps/web/tests/report-ordinals.test.ts) 和 [page-metadata.standalone.test.ts](../tests/page-metadata.standalone.test.ts) 的旧刊对照定位要迁移的期号、面包屑及存档断言。 |
| 旧刊 RSS 自动发现。[format.ts](../apps/web/app/features/report/format.ts) 的 `feedLink` 由 [report-latest.tsx](../apps/web/app/routes/report-latest.tsx) 和 [report-detail.tsx](../apps/web/app/routes/report-detail.tsx) 加入旧刊 RSS alternate。全站 [root.tsx](../apps/web/app/root.tsx) 另有通用 `/feed.xml` alternate。 | 旧最新页和指定期可向订阅器宣告旧成刊订阅。通用 alternate 指向全部动态。HTTP RSS 服务的保留与页面广告是两项核对。 | #28 的日周月新页面（无键、有键、规范尾斜杠落点）不得在 `<head>` 自动发现旧 `/feed/{daily,weekly,monthly}.xml`，继续宣告通用 `/feed.xml`。在 [page-metadata.standalone.test.ts](../tests/page-metadata.standalone.test.ts) 的各期 HTML meta 用例补 RSS selector 的正反断言。另复验 [report-discovery.test.ts](../apps/web/tests/report-discovery.test.ts) 的 Agent 面板，核对显式历史入口与新页面自动发现的区别。 |

同族复查可从仓库根目录运行以下只读扫描。查到动态拼装的 URL 后，继续查看调用方和现有断言，避免仅按绝对路径排查。

```sh
rg -n '/daily|/weekly|/monthly|feedLink\(|firstDaily\(|dailyUrl\(|periodUrl\(|agentGuide\(' \
  apps/web/app packages/backend/src/publication apps/api/src/routes site/public/openapi-v1.json
rg -n '收录于|feed/(daily|weekly|monthly)|/api/v1/agent|/daily/2026-11-07' \
  tests/page-links.standalone.test.ts tests/page-metadata.standalone.test.ts \
  tests/agent-public.test.ts tests/report-outlets.test.ts apps/web/tests/report-discovery.test.ts
```

现行对照可直接运行，切换后按上表更新针对历史兼容和融资语义的断言。第一组使用已构建的 Web 与本机夹具；第二组沿用下文的安全阀和专用本机 `_test` 数据库。

```sh
node --test tests/page-links.standalone.test.ts tests/page-metadata.standalone.test.ts \
  apps/web/tests/report-discovery.test.ts
node --test-global-setup=tests/databases.ts --import ./tests/databases.ts \
  --test tests/agent-public.test.ts tests/report-outlets.test.ts
```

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

## #28 原子切换候选实施记录（2026-12-12，未部署）

三组正式融资路由由模块统一提供，旧报告前端及专用站内 API 删除；旧生产模型任务保持关闭。历史报告公共 JSON、Markdown、RSS、MCP 保留，报告级链接指向历史 JSON，文章级链接仍指向原文章。融资 API 是站内读取接口，不承诺新版公共交易 API 契约。旧报告 OG 暂留以兼容历史分享，但新窗口只用 `/og/pages/{daily,weekly,monthly}.png`。

正式窗口与 API 使用 no-cache，关闭客户端载荷复用，条件请求回源后按有效内容验证。存档与尾斜杠由融资 loader 归一，查询串保留；筛选页面 noindex，canonical 去筛选。窗口索引用内容哈希，不输出 lastmod。旧 RSS 不在新页面自动发现；通用 RSS 保留。

本候选仅供审查，**没有生产发布**。正式放行仍须完成上方 #27 首次成功已应用代、独立冻结及灰度观察记录。API → worker → Web 必须共用候选版本；切流前清除旧 HTML／`.data`／别名／索引缓存，验证后再开放流量。回滚恢复记录的兼容 API、worker、Web 镜像并重新清理这批缓存；派生表保留，不还原公开文章，旧 REPORTS.enabled 继续 false。解析提示须保留到独立 14 天条件通过。
