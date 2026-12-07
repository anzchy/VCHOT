# 更新日志

本站（创投线索 / vcleads）从 [KKKKhazix/AIHOT](https://github.com/KKKKhazix/AIHOT) 的 AI 热点框架 fork 而来，改造成面向创投投资人的融资线索 Hub。下面只记录自 fork 以来新增和改变的内容；框架本身的更新见上游。

## 未发布

自 v0.0.1 之后已经合并或正在合并的内容：

- **公网上线**：通过 Cloudflare Tunnel 发布在 `https://vchot.jackcheng.tech`，服务器不开放 80、443；`/admin`、`/api/admin*`、`/api/auth*` 由 Cloudflare Access 保护；SSH 只允许密钥登录。
- **信源**：智东西 RSS、投资界快讯（投融资，第 1 到 8 页，按类型标签 `t76` 过滤、详情页取发布时间）；`industry/sources.json` 与线上一致，共 17 个信源。
- **新开关 `FIXED_SOURCE_INTERVALS`**：打开后不再注册“每日把采集间隔改成 15–60 分钟”的任务，保持 24 小时；`PUBLISH_ALL`、`HOME_IS_ALL`、`FIXED_SOURCE_INTERVALS` 已写进 `.env.example`。
- **去掉页脚“由 AIHOT 驱动”署名**。
- **设计与台账文档**：`design/DESIGN.md`（现有设计如实整理）、`design/mockup/`（用户旅程页面与 12 张单页稿）、`docs/feature-ledger.md`（读者页面、API、RSS、MCP、后台共 84 行，含线上实测证据）。

## v0.0.1 — 2026-12-06

第一个可运行版本：部署在香港服务器上，通过 SSH 隧道访问，尚未对公网开放（Cloudflare、`/admin` 保护、SSH 加固待做）。

### 新增

- **六类事件分类（ADR-0001，#3、#6）**：融资、并购、IPO、募资、政策、技术突破等，按“融资优先”的并列规则归类；标签分为分类标签、赛道标签（十五五先导和前沿产业）、轮次和实体标签；兜底标签“其他”不对读者展示。`GLOSSARY.md` 定义了读者、融资轮次、修订、传闻、事件、赛道等术语。
- **站点身份（#6）**：站名“创投线索”，MCP 前缀 `vcleads`，爬虫标识 `VCLeadsBot/1.0`，关于页文案，中英文词表、主题和实体词表换成创投领域。
- **“抓到的都展示，不做价值判断”（ADR-0002，#8）**：
  - 预筛一律放行，`EXCLUDE_MP` 档的信源不打分，模型只做标注（分类、标签、主体、事实），不决定条目收不收。
  - 运行期开关 `PUBLISH_ALL`（后端，跳过预筛，任何模型回答都不能藏起条目）和 `HOME_IS_ALL`（前端，首页 `/` 跳转到 `/all`），都写进了 `docker-compose.yml`。
  - 站点开关 `REPORTS.enabled`：日报、周报、月报暂停，报告相关的定时任务和告警随之关闭，等结构化的“融资日报”再恢复。
  - 前端不再显示分数（`showScore: false`）。
  - 冒烟检查 `scripts/smoke.ts` 接受 `/` 跳转 `/all`。
- **信源采集（#4、#5）**：
  - 首批 5 个经核实的公开 RSS 信源，间隔 24 小时（`interval_minutes: 1440`），说明见 `docs/sources-first-batch.md`，候选信源清单同在其中。
  - 网页列表信源支持 `excerptSelector`（#9）：把列表行自己的文字当作条目摘要，列表行已经写明发生了什么时，即使链接的正文页读不到，条目也能显示。
- **文档与流程**：`docs/adr/` 两篇决策记录，`docs/agents/` 下的 issue 追踪（GitHub）、分流标签、领域文档约定（#2）。

### 已在服务器上配置但不在仓库里的信源

下面三个网页列表信源只存在于服务器数据库，没有写进 `industry/sources.json`，需要的话可以另开改动补进去：

- 太空日报融资库（摘要取公司名列，不含金额，因为金额列不可靠）
- Koocool 投融资事件
- 投中网 24 小时快讯

### 已知限制

- 太空日报的摘要很薄（单个选择器取不到多列）。
- 首页导航、订阅、站点地图和 `llms.txt` 仍然列出“精选”和“日报”，而这两项暂停了。
- 标注失败时没有兜底卡片。
- 半导体融资暂缺专门的信源；投中网内部接口无法使用，集微网是产业新闻、融资密度低，暂未接入。
- `.env.example` 尚未写入 `HOME_IS_ALL` 和 `PUBLISH_ALL`。
