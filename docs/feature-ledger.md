# 功能台账

**创投线索** · 首次建账 2026-12-06 · 分支 `main`（提交 `278d913` 之后）· 线上 `https://vchot.jackcheng.tech`

这份台账只回答一件事：**这个站现在实际有什么**。每个能力占一行，写明状态、代码位置，以及在线上怎么确认。范围是读者能看到的网页功能，加上公开 API、RSS 与站点文件、MCP、后台管理。

它不是 changelog、计划或 ADR。什么时候变的看 git 历史和 `CHANGELOG.md`；为什么这样做看 `docs/adr/`；设计规则看 [`design/DESIGN.md`](../design/DESIGN.md)；用户怎么走完一件事看 [`design/mockup/journeys.html`](../design/mockup/journeys.html)。

## 状态

状态只能是下面五个词之一：

| 状态 | 含义 |
|---|---|
| `Shipped` | 已实现，并在线上按“怎么确认”验证通过 |
| `Partial` | 能用，**但有一条写明的限制** |
| `Stub` | 路由、页面或接口存在，**没有内容或被配置关停**；对外不能说本站“有”这个功能 |
| `Absent` | 不存在 |
| `Unknown` | 取决于线上数据库或环境，从未确认，不做任何声称 |

- `Partial` 必须在“怎么确认”里写一条 `限制：`。
- 配置关停的功能（如旧刊接口）记 `Stub`，在“怎么确认”里写明是哪个开关。

## 验证

“验证”一格记录**最强的一次证据**：

| 验证 | 含义 |
|---|---|
| `线上` | 在公网地址或服务器上实际请求，看到了“怎么确认”里的结果；日期见本文件开头 |
| `代码` | 只读了源码，没有在线上操作；最多记 `Partial`，限制写“线上未验” |
| `无` | 没有证据 |

- `Shipped` 要求验证为 `线上`。
- 只在浏览器里才能确认的行为（点击、拖动、本地存储、深浅色）不属于“线上请求”能覆盖的范围，这类行最多记 `Partial`，限制写“浏览器操作未验”。
- 后台页面只验证了“登录后能打开（HTTP 200）”，没有逐个操作点击；因此后台行多为 `Partial`。

## 怎么写各列

| 列 | 写法 |
|---|---|
| ID | `区域-两位序号`，如 `READ-03`。一经分配不改、不复用；删掉的能力改记 `Absent` 并保留 ID |
| 能力 | 用户能感知到的一件事，一行一件 |
| 在哪 | 路径从仓库根写起，放在反引号里。不写行号、不写计数、不写构建产物 |
| 怎么确认 | 一个在线上能做的操作和应看到的结果，不是“看代码”。验收部分（“限制：”之前）不超过三句；列出几个入口，就是几个都要验 |

## 防止验收被悄悄放宽

- 状态升级的那次提交，可以追加或修改“限制：”，**不得改写“怎么确认”中的验收本身**；确需改验收，单独提交并引用用户原话或 ADR。
- 升级状态的人不能是唯一的验证者：`Shipped` 的线上证据要有可重复的请求（URL 或 curl）。
- 一行从 `Shipped` 退回 `Partial` 或更低，在同一次提交里写明原因，不删除原记录。

## 维护

- **改变用户可见行为的那次提交，同时改它的那一行。** 新能力、状态变化、发现某条声称是假的，都在当次提交里改。
- 改了页面或文案，同一次提交里还要同步[用户旅程](../design/mockup/journeys.html)和对应的 `design/mockup/*.html`；改了设计规则，同步 `design/DESIGN.md`。
- 新增的路由、API 端点、RSS、MCP 工具、后台页面，必须有对应的一行。
- 每个区域在文末“审查”表里有最近一次审查的日期；超过 30 天未审查、且这期间该区域有代码改动的，下一次合入前先审查。

---

## Part 1 — 读者网页（READ）

线上验证日期 2026-12-06。生产环境设置：`HOME_IS_ALL=true`（#34 起不再读取，首页一律跳转）、`PUBLISH_ALL=true`、`REPORTS.enabled=false`、所有信源 tier 为 `EXCLUDE_MP`（不打分、不精选）。

| ID | 能力 | 状态 | 验证 | 在哪 | 怎么确认 |
|---|---|---|---|---|---|
| READ-01 | 首页 `/` 跳转到全部动态，并带上原查询串 | Shipped | 线上 | `apps/web/app/routes/home.tsx` | 请求 `/`，应 302 到 `/all`；`/?category=funding` 带着参数跳转。#34 起跳转不再依赖 `HOME_IS_ALL`，原来的精选时间线页面已删除。 |
| READ-02 | 全部动态：按日分组、从新到旧的卡片流，每页 40 条 | Shipped | 线上 | `apps/web/app/routes/all.tsx`、`packages/backend/src/publication/pool.ts` | 打开 `/all`，页面有 40 条条目链接，底部有分页。#34 起无筛选的第一页还带站点结构化数据（Organization、WebSite）和站长验证标签（从旧首页移来），缓存期限与 API 的 `X-Accel-Expires` 对齐。结构化数据本地浏览器验收通过（BROWSER-38，2026-12-07，虚构数据）；验证标签（本站未配置）与缓存期限线上未验。 |
| READ-03 | 分页：越界跳到末页，最多 50 页 | Shipped | 线上 | `apps/web/app/routes/all.tsx` | 请求 `/all?page=9999`，302 到真实末页（当前是 `page=5`）；`page=abc` 按第 1 页，返回 200。结果为空时（例如筛选后没有条目）不会跳转。 |
| READ-04 | 搜索：标题与摘要；`tab=relevance` 按相关度并含正文；无结果给出提示 | Partial | 线上 | `apps/web/app/routes/all.tsx`、`packages/backend/src/publication/search-index.ts` | 打开 `/all?q=融资`，页面出现“找到 N 条”；打开 `/all?q=zzzzqqq`，出现“没有找到相关内容”，并给“试试按相关度”（只有存在筛选时才多一个“去掉筛选”）。限制：`tab=relevance` 只验证了返回 200，没有验证排序结果。 |
| READ-05 | 筛选：类别（融资、并购上市、基金募资、政策、产业动态、观点）、标签、频道 | Partial | 线上 | `apps/web/app/features/feed/Filters.tsx` | 打开 `/all?category=funding`，有 40 条；`category=bogus` 被忽略，按无筛选显示。限制：“一手”频道（`channel=firstParty`）返回 0 条，因为没有一手信源；标签筛选和筛选面板的点击未验。 |
| READ-06 | 搜索繁忙页：搜索过载时的兜底，5 秒后可重试 | Partial | 线上 | `apps/web/app/routes/search-busy.tsx` | 打开 `/all/search-busy`，应返回 200。限制：只验证页面可打开，过载时的重定向没有触发过。 |
| READ-07 | 条目详情：标题、摘要、来源、类别与标签、“另外 N 家也报道了”、原文链接 | Partial | 线上 | `apps/web/app/routes/item.tsx`、`apps/web/app/features/item/` | 从 `/all` 取任一条目链接，请求 `/items/<id>` 返回 200，页面带原文链接；站内全文默认关，只显示摘要加原文链接。限制：在浏览器里点卡片跳转没有验证。 |
| READ-08 | 条目原文视图 | Partial | 线上 | `apps/web/app/routes/item.tsx` | 请求 `/items/<id>/original`，返回 200。限制：站内全文关闭时，原文视图的内容可能与普通详情页相同。 |
| READ-09 | 条目 Markdown 导出 | Partial | 线上 | `packages/backend/src/publication/detail.ts` | 请求 `/items/<id>/markdown`，对抽样条目返回 200；有摘要的公开条目即使站内全文关闭也可导出。限制：不可导出的条目应返回 404，没有逐条验。 |
| READ-10 | 条目页操作：收藏、复制链接、分享、生成分享海报、导出或复制 Markdown | Partial | 代码 | `apps/web/app/features/item/ItemChrome.tsx` | 在条目页点书签、“更多操作”菜单。限制：浏览器操作未验。 |
| READ-11 | 热点榜：过去 48 小时 Top 10 事件 | Shipped | 线上 | `apps/web/app/routes/hot.tsx`、`packages/backend/src/publication/hot.ts` | 打开 `/hot`，返回 200，页面有事件链接。2026-12-15 有 8 件：上榜要有至少两个独立参与方，且其中至少一个是编辑源。 |
| READ-12 | 事件页：同一件事多篇报道的时间线 | Partial | 线上 | `apps/web/app/routes/story.tsx` | 用 `/hot` 或 `/api/v1/hot-topics` 里的事件 id 请求 `/story/<id>`，返回 200；不存在的 id 返回 404。限制：单一来源事件页 noindex、已合并事件的 308 跳转没有验。 |
| READ-13 | 主题目录：39 个主题 | Partial | 线上 | `apps/web/app/routes/topics.tsx`、`industry/topics.json`、`packages/backend/src/publication/topics.ts` | 打开 `/topics`，返回 200，列出 39 个主题链接。有动态的主题卡片显示最新一条、更新时间和“近 30 天 N 条”，与该主题详情页的数一致；没有动态的显示“暂无动态”。限制：2026-12-28 线上只确认 `/topics` 返回 200、页面有“公司与机构”“赛道”“事件类型”三组；卡片内容、计数与主题页是否一致未验；#73 起计数读全部动态，本地浏览器验收（虚构数据）通过。 |
| READ-14 | 主题页：主题简介、“N 条动态 · 近 30 天 · 合并自 N 篇报道”、文章列表 | Partial | 代码 | `apps/web/app/routes/topic.tsx`、`packages/backend/src/publication/topics.ts` | 打开 `/topics/funding`，列表有文章链接，各页条目数之和等于“N 条动态”；页头有“融资轮次表 →”，链到 `/daily`。列表与全部动态同一范围（`browsedCondition`），同一事实的几篇报道只列一次、计一次，由读取时选出的代表出面，“合并自 N 篇报道”数合并前的报道；没有动态的主题显示“这个主题暂时还没有动态”，越界页 404。限制：线上未验；本地浏览器验收（#73，虚构数据）通过。 |
| READ-15 | 融资日报、周报、月报 | Partial | 线上 | `modules/funding/web/daily.tsx` | `/daily`、`/weekly`、`/monthly` 和带键的 `/daily/2026-12-14`、`/weekly/2026-W51`、`/monthly/2026-12` 匿名请求，都返回 200（2026-12-28）；`/weekly`、`/monthly` 页标题是“融资周报”“融资月报”，页首有“解析可能有误”。限制：日、周、月切换与“前往”是浏览器操作，未验；#27 的冻结、生产已应用代和灰度证据未在本台账核对。 |
| READ-16 | 融资窗口键与旧存档别名 | Partial | 线上 | `modules/funding/web/daily.tsx` | 带键地址读对应融资窗口（`/weekly/2026-W51`、`/monthly/2026-12` 返回 200）；`/daily/archive` 301 到 `/daily`（2026-12-28）。限制：旧成刊的历史 JSON／Markdown 兼容没有在线上请求过。 |
| READ-17 | 关于页：站点介绍、信源河动画、实时统计 | Partial | 线上 | `apps/web/app/routes/about.tsx` | 打开 `/about`，返回 200。#35 起本站（`NAV.hidden` 含 `"/"`、`REPORTS.enabled=false`）第 3、4 步改为“标注”“展示”，不再显示精选条数和日报期数，按钮改为“看全部动态”，信源河不再有拦下的束；本地浏览器验收（虚构数据）通过；2026-12-15 在浏览器里读到线上页面：第 3、4 步为“标注”“展示”，按钮是“看全部动态”“读融资日报”，实时统计显示 17 个信源。限制：信源河动画和统计的实时变化是浏览器行为，未验；本地浏览器验收用的是虚构数据。 |
| READ-18 | 更新日志，带未读红点 | Partial | 线上 | `apps/web/app/routes/changelog.tsx`、`site/changelog.json` | 打开 `/changelog`，有“网站上线”。限制：2026-12-15 有两条（2026-12-12 的 v0.1.0 和 2026-10-01 的公告），后者正文还写“精选”“每天出一份日报”。 |
| READ-19 | 反馈表单：内容、邮箱、截图 | Partial | 线上 | `apps/web/app/routes/feedback.tsx`、`apps/api/src/routes/feedback.ts` | 打开 `/feedback`，返回 200；空提交 `POST /api/site/feedback` 返回 400。限制：成功提交会写库，未在线上提交过；`SITE.contactEmail` 为空，没有别的联系方式。 |
| READ-20 | Agent 接入页：MCP、RSS、API 三个页签，带地址和示例 | Partial | 代码 | `apps/web/app/routes/agent.tsx`、`apps/web/app/features/agent/panels.tsx` | 打开 `/agent` 和 `/agent?tab=rss`，返回 200；RSS 页签推荐的 `/feed.xml` 有条目，API 示例 `/api/v1/items?window=24h&limit=20` 有条目。限制：#34 之后线上未验。 |
| READ-21 | 使用规则、隐私说明 | Partial | 线上 | `apps/web/app/routes/terms.tsx`、`site/pages/` | 打开 `/terms`、`/privacy`，返回 200。限制：版本、生效日期、运营主体、联系方式四项仍是“请填写”，需要使用者本人确认。 |
| READ-22 | “我的”页：外观、字体、收藏入口、关于、反馈、页脚链接 | Partial | 线上 | `apps/web/app/routes/more.tsx` | 打开 `/more`，返回 200。限制：页脚 RSS 链接指向的 `/feed.xml` 自 #34 起读全部动态，线上未验；开关与入口的点击未验。 |
| READ-23 | 收藏页：本浏览器内的收藏，导出和导入 JSON | Partial | 线上 | `apps/web/app/routes/starred.tsx`、`apps/web/app/lib/local-state.ts` | 打开 `/starred`，返回 200。限制：数据只在浏览器本地（最多 500 条），添加、导入导出未在浏览器里验。 |
| READ-24 | 不存在的地址返回 404 页，非法条目链接规范化 | Shipped | 线上 | `apps/web/app/root.tsx`、`packages/contracts/src/http-policy.ts` | `/topics/nope`、`/story/nope`、`/daily/abc` 返回 404；`/items/bad!id` 返回 301。 |
| READ-25 | 分享卡片图（OG）：站点、页面、条目 | Shipped | 线上 | `apps/api/src/routes/og.ts`、`packages/backend/src/media/og.ts` | `/og/site.png` 返回 200 且为 `image/png`；`/og/pages/all.png`、`/og/items/<id>.png` 返回 200。 |
| READ-26 | 手机搜索浮层：近期搜索、主题快捷、当前热点 | Partial | 线上 | `apps/web/app/features/search/SearchOverlay.tsx` | `/api/site/search/suggestions` 返回 200。限制：浮层的显示和近期搜索的本地存储需在手机宽度下验证。 |
| READ-27 | 英文版 `/en/*` | Absent | 线上 | `site/site.ts` | `/en/all` 返回 404；`ENGLISH = null`，界面中的英文参数不会渲染。 |
| READ-28 | 融资日、周、月窗口 | Partial | 线上 | `modules/funding/`、`apps/web/tests/funding-windows.test.ts` | 匿名读者从 `/daily`、`/weekly`、`/monthly` 查看按北京时间分组的融资轮次。默认显示最近有数据的一天或其周期，可按有数据的窗口翻页、日期框列出所选窗口前后最多各 15 个有数据的窗口，选好后确认。空周、月切到“日”时打开最近有披露日，如没有则打开无键日报。区间内的空窗口仍能打开，区间外 404。整表为空时仅当前日、周、月有效。页面和数据接口都向匿名读者开放（`/api/funding/*` 匿名返回 200，只有内容可见性守卫生效）。旧预览路径 `/preview/*` 返回 404。每轮一行，显示公司、轮次（如 A+/A++轮）、各轮的北京首次披露日期或时间、主报道和去重后的发布者。仅公司名链接到最早确认报道，标题在下方单独显示。汇总稿与失败的融资不建确认行，标题另有具名且明确完成的融资时可按该笔确认。末轮未标注时单独注明模型标签。轮次及赛道多选以逗号分隔写入地址，同组任一匹配且两组同时满足。非法选择在 API 返回 400，网页忽略。窗口总数和前后翻页以全窗口为准，筛选结果单独报数。筛选页不索引，规范地址不带筛选。桌面保留语义表头和金额、来源展开，手机卡片打开底部抽屉，支持 Escape 与焦点返回。导航文案来自 site 配置。页面保留“解析可能有误”。融资相关的发布、撤回和改动触发异步重建，北京时间凌晨补跑一次。版本失效的行在下一次请求隐藏。首次入队和手工重建见 `docs/deploy.md`。传闻按自己的北京披露日留在表下折叠区，同一传闻的报道按发布者去重。仅有传闻的窗口会明确标示，也纳入翻页和最新日期，笔数仍只数确认轮次。无键日报回退到较早日期时会明确提示日期。确认注记和传闻本身分别随各自成员守卫即时更新。筛选只限制确认行，传闻及确认链接仍由原守卫决定。 限制：翻页、日期框、筛选、手机底部抽屉、传闻区、异步重建与缓存回源，区间外 404 和非法筛选 400，没有在线上请求过；导出 CSV 见 READ-29。 |
| READ-29 | 融资窗口导出 CSV：`/daily`、`/weekly`、`/monthly` 筛选区与表格之间的结果条 | Partial | 代码 | `modules/funding/web/daily.tsx`、`apps/web/tests/funding-daily.test.ts`、`apps/web/tests/page-width.test.ts` | 打开 `/daily`，筛选区和表格之间显示“本窗口 N 笔”（筛选后为“筛选后 N 笔”）和下载链接“导出 CSV”，链接带已解析的窗口键和已应用的筛选，不需要 JS。有日期待核的行时，展开“选项”有“导出（含日期待核 N 笔）”和文件名预览；没有可导出的轮次时显示“没有可导出的融资轮次”。限制：线上未验；真实浏览器里的下载文件名和 Excel 打开效果未验。 |
| READ-30 | 图谱：按产业链环节看公司 | Stub | 代码 | `modules/landscape/`、`apps/web/tests/landscape-preview.test.ts` | 管理员打开 `/preview/landscape`，看到“还没有图谱”；匿名打开是 404，匿名请求 `/api/landscape` 和 `/api/landscape/embodied-ai` 是 401；管理员请求后者，得到环节、收录企业、近 30 天已确认融资和各环节计数。后台“运行”的时间线里有 `landscape.refresh`；每张图谱的融资笔数和已确认笔数记在 `job_runs.detail`，页面不显示。限制：只有灰度空页，没有导航入口；具身智能的环节和名录已写成文件（`modules/landscape/rosters/`），worker 已按名字把融资对到名录（不用模型），结果存在 `landscape_matches`，接口已返回已确认的融资，页面还不读接口；智能匹配、未收录、待归类还没有；线上未验。 |

**READ-28 补充披露（#22）。** 表格逐轮显示赛道、完整披露的单点金额和具名投资方。区间、上下限、多轮合计及首期到款留空，投资方须有明确角色并保留名称中的原文括注。各家金额口径不一时可展开核对报道。后续报道提升金额档位、补齐金额或新增投资方，且晚于首次披露的北京日期，才显示“补充于”。同一轮在每个确认报道覆盖的赛道各占一笔。桌面表格占满内容区，手机以卡片和底部抽屉展示字段。

## Part 2 — 导航与本地偏好（NAV、LOCAL）

导航入口在页面里确认过：`/all` 的 HTML 含 `/`、`/all`、`/hot`、`/daily`、`/topics`、`/starred`、`/agent`、`/about`、`/changelog`、`/feedback`、`/more` 等链接。

| ID | 能力 | 状态 | 验证 | 在哪 | 怎么确认 |
|---|---|---|---|---|---|
| NAV-01 | 桌面侧栏（≥941px）：全部动态、热点榜、融资日报、主题、收藏，另有 Agent 接入、关于、更新日志、反馈 | Partial | 代码 | `apps/web/app/components/shell/nav.ts`、`apps/web/app/components/shell/Sidebar.tsx`、`site/site.ts` | 桌面宽度打开任一页看侧栏，没有“精选”。`site/site.ts` 的 `NAV.hidden` 写了 `"/"`（#35），删掉它侧栏回到有“精选”的样子。限制：线上未验；本地浏览器验收（#35，虚构数据）通过。 |
| NAV-02 | 手机底栏：全部、热点、融资日报、我的 | Partial | 代码 | `apps/web/app/components/shell/TabBar.tsx`、`apps/web/app/components/shell/nav.ts` | 手机宽度（含 320px）打开 `/all` 看底栏，第一格是“全部”（`/all`），没有“精选”；从文章页、找不到的页面返回都回到 `/all`。限制：线上未验；本地浏览器验收（#35，虚构数据）通过。 |
| NAV-03 | 窄桌面（700–940px）左侧 64px 竖条 | Partial | 代码 | `apps/web/app/components/shell/Sidebar.tsx` | 浏览器宽 700–940px 打开任一页，竖条是全部、热点、融资日报、我的，没有“精选”，“全部”只出现一次。限制：线上未验；本地浏览器验收（#35，虚构数据）通过。 |
| NAV-04 | 手机顶部“精选 \| 全部”切换条 | Absent | 代码 | `apps/web/app/features/feed/Filters.tsx` | 手机宽度打开 `/all`，顶栏只有站名、筛选和搜索，没有切换条（`NAV.hidden` 含 `"/"`，#35）。本地浏览器验收（虚构数据）通过。 |
| NAV-05 | “更多”浮层（桌面）：外观、字体 | Partial | 代码 | `apps/web/app/components/shell/MoreMenu.tsx` | 桌面侧栏底部点“更多”。限制：浏览器操作未验；语言项因无英文版不显示。 |
| LOCAL-01 | 深浅色与字体偏好，存在浏览器本地（键 `aihot-theme`、`aihot-font`） | Partial | 代码 | `apps/web/app/lib/local-state.ts` | 在“更多”里切换深色，刷新后保持。限制：浏览器操作未验。 |
| LOCAL-02 | 已读记录，最多 5000 条（键 `aihot-read-items`） | Partial | 代码 | `apps/web/app/features/feed/DayList.tsx`、`apps/web/app/lib/local-state.ts` | 在 `/all` 点开一条再回到列表，标题变灰。限制：浏览器操作未验。“只看未读”开关只在旧首页时间线上，#34 随之删除；读者浏览器里可能还留着键 `aihot-unread-only`，不再读取。 |
| LOCAL-03 | 近期搜索与反馈草稿（键 `aihot-recent-searches`、`aihot-feedback-draft-v1`） | Partial | 代码 | `apps/web/app/lib/local-state.ts` | 搜索一次再打开手机搜索浮层，看到近期搜索。限制：浏览器操作未验。 |

## Part 3 — 公开 API（API）

匿名只读，无 API Key，只允许 GET、HEAD、OPTIONS；`/api/v1/*` 带 `Access-Control-Allow-Origin: *`。**#34 起只有“全部动态”一个范围，默认请求就有内容；`mode` 只接受 `all`。**

| ID | 能力 | 状态 | 验证 | 在哪 | 怎么确认 |
|---|---|---|---|---|---|
| API-01 | 最近资讯（全部动态，也是唯一的范围）：可加 `window`、`category`、`limit`（1–100）、`cursor`；`mode` 只接受 `all` | Partial | 代码 | `apps/api/src/routes/v1.ts`、`packages/backend/src/publication/v1.ts` | 请求 `/api/v1/items?limit=5`（不带 `mode`），返回 5 条，字段含 `title`、`summary`、`source`、`category`、`links`。限制：#34 之后线上未验。 |
| API-02 | 精选模式 `mode=selected` | Absent | 代码 | `apps/api/src/routes/v1.ts` | 请求 `/api/v1/items?mode=selected`，返回 400，说明 `mode` 只能是 `all`（#34 去掉精选）。本地浏览器验收通过（BROWSER-38，2026-12-07，虚构数据）。 |
| API-03 | 搜索：`q`（2–200 字），搜全部公开动态 | Partial | 代码 | `packages/backend/src/publication/v1.ts` | 请求 `/api/v1/items?q=融资&limit=3`，返回 3 条。`q` 必须做 URL 编码。限制：#34 之后线上未验。 |
| API-04 | 当前热点 Top 10 | Shipped | 线上 | `apps/api/src/routes/v1.ts` | 请求 `/api/v1/hot-topics`，返回 1 条事件，含 `storyPublicId` 与来源名。 |
| API-05 | 事件详情 | Shipped | 线上 | `apps/api/src/routes/v1.ts` | 用 API-04 的 `storyPublicId` 请求 `/api/v1/stories/<id>`，返回 200。 |
| API-06 | 日报、周报、月报：索引、最新、按期 | Stub | 线上 | `apps/api/src/routes/v1.ts` | 请求 `/api/v1/dailies/latest`，返回 404。`REPORTS.enabled=false`。 |
| API-07 | 精选快照与增量：`/api/v1/selected/snapshot`、`/changes` | Absent | 代码 | `apps/api/src/routes/v1.ts` | #34 去掉精选后删除；请求两个地址都返回 404。本地浏览器验收通过（BROWSER-38，2026-12-07，虚构数据）。 |
| API-08 | 给 Agent 的 Markdown 接口：`/api/v1/agent`、`/latest`、`/search`、`/hot`、`/stories/:id`、日报周报月报 | Partial | 代码 | `apps/api/src/routes/agent.ts`、`packages/backend/src/publication/agent.ts` | `/api/v1/agent/latest?window=7d` 返回 10 条“全部公开动态”；`/api/v1/agent/search?q=融资` 直接搜全部公开动态。限制：#34 之后线上未验；日报相关返回 404。 |
| API-09 | 接口约束：写方法 405，未知参数 400，未知路径 404 | Shipped | 线上 | `apps/api/src/routes/v1.ts` | `POST /api/v1/items` 返回 405；`/api/v1/items?foo=1` 返回 400；`/api/v1/nope` 返回 404。 |
| API-10 | OpenAPI 描述 `/openapi-v1.json` | Partial | 线上 | `site/public/openapi-v1.json` | 请求返回 200，含 23 个路径。限制：仍列出已暂停的报告端点；#34 删除了精选同步的两个路径，说明里不再提精选，条目的 `selected` 只在事实的代表上为 true。 |
| API-11 | 站内 API（网页自用，不承诺稳定）：元信息、全部池、统计、联想、条目、事件 | Shipped | 线上 | `apps/api/src/routes/site.ts` | `/api/site/pool?page=1` 返回 40 条、`total` 183；`/api/site/stats` 返回 17 个信源（6 个 RSS、11 个网页列表）、`selected: 0`。 |
| API-12 | 站内 API：精选时间轴 `/api/site/timeline` | Absent | 代码 | `apps/api/src/routes/site.ts` | #34 随旧首页删除；请求返回 404。 |
| API-13 | 提交反馈 `POST /api/site/feedback` | Partial | 线上 | `apps/api/src/routes/feedback.ts` | 空请求体返回 400。限制：成功路径（201）与限流未验，会写库。 |
| API-14 | 图片代理 `/api/img-proxy`：只接受本站签名的地址 | Partial | 代码 | `apps/api/src/routes/media.ts` | 卡片里的图片请求走这里。限制：线上未验。 |
| API-15 | 采集上报入口 `POST /api/ingest/items`（Bearer 令牌） | Partial | 线上 | `apps/api/src/routes/ingest.ts` | 不带令牌请求返回 401。限制：成功路径未验；本站 17 个信源都是 RSS 和网页列表，不用它。 |
| API-16 | 融资窗口 CSV `GET /api/funding/{daily,weekly,monthly}/export.csv`（可选 `key`、`round`、`sector`、`pending=1`） | Partial | 代码 | `modules/funding/api/daily.ts`、`modules/funding/backend/export.ts`、`modules/funding/tests/export.test.ts` | 匿名请求 `/api/funding/daily/export.csv`（不带 `key` 为最新窗口，也可带 `key=<某个有数据的日期>`）返回 200 的 `text/csv` 附件，15 列中文表头，默认只含已计入的轮次，`pending=1` 追加日期待核的行，排除统计和传闻不导出。`key` 非法或未来返回 404，未知筛选值或 `pending` 不是单个 `1` 返回 400，不进站点地图、IndexNow 和 `llms.txt`。限制：线上未验；`/openapi-v1.json` 未收录。 |

## Part 4 — RSS 与站点文件（FEED、SITE）

**#34 起所有条目 RSS（`/feed.xml`、`/feed/full.xml`、`/feed/all.xml`、分类 feed）都读全部动态。**

| ID | 能力 | 状态 | 验证 | 在哪 | 怎么确认 |
|---|---|---|---|---|---|
| FEED-01 | 全部动态 RSS `/feed.xml`：最近 7 天，最新 50 条（#34 起不再是精选） | Partial | 代码 | `packages/backend/src/publication/feeds.ts`、`apps/api/src/routes/feeds.ts` | 请求 `/feed.xml`，有 `<item>`。限制：#34 之后线上未验。本地浏览器验收通过（BROWSER-38，2026-12-07，虚构数据）。 |
| FEED-02 | 全部动态全文 RSS `/feed/full.xml`（#34 起不再是精选） | Partial | 代码 | `packages/backend/src/publication/feeds.ts`、`apps/api/src/routes/feeds.ts` | 请求，有 `<item>`；允许转载的来源带 `<content:encoded>`。限制：#34 之后线上未验。本地浏览器验收通过（BROWSER-38，2026-12-07，虚构数据）。 |
| FEED-03 | `/feed/all.xml`：与 `/feed.xml` 同一个全部动态 RSS（旧地址保留） | Partial | 线上 | `packages/backend/src/publication/feeds.ts`、`apps/api/src/routes/feeds.ts` | 请求，50 条 `<item>`。限制：频道自引用地址改为 `/feed.xml`，#34 之后线上未验。本地浏览器验收通过（BROWSER-38，2026-12-07，虚构数据）。 |
| FEED-04 | 分类 RSS（6 类，摘要与全文），最近 7 天的全部动态 | Partial | 代码 | `packages/backend/src/publication/feeds.ts`、`apps/api/src/routes/feeds.ts` | `/feed/category/funding.xml` 有条目。限制：#34 之后线上未验。本地浏览器验收通过（BROWSER-38，2026-12-07，虚构数据）。 |
| FEED-05 | 日报、周报、月报 RSS | Stub | 线上 | `packages/backend/src/publication/feeds.ts`、`apps/api/src/routes/feeds.ts` | `/feed/daily.xml` 0 条。 |
| FEED-06 | RSS 别名与自动发现：`/feed`、`/rss`、`/rss.xml`、`/atom.xml` 跳转，页面 `<link rel="alternate">` | Partial | 线上 | `packages/contracts/src/http-policy.ts`、`apps/web/app/root.tsx` | `/rss`、`/feed`、`/atom.xml` 均 301 到 `/feed.xml`；页面自动发现标题为“创投线索 — 全部动态”，地址是 `/feed.xml`。限制：#34 之后 `/feed.xml` 有内容、标题已改，线上未验。本地浏览器验收通过（BROWSER-38，2026-12-07，虚构数据）。 |
| FEED-07 | Atom 或 JSON Feed | Absent | 线上 | — | `/atom.xml` 只是跳转到 RSS。 |
| SITE-01 | 站点地图 `/sitemap.xml` 加分段 | Partial | 线上 | `packages/backend/src/publication/sitemap.ts` | 索引含 `news`、`pages`、`topics`、`stories`、`funding` 五段（2026-12-28；`reports.xml` 已不存在，返回 404；`funding.xml` 列 40 个按日期的 `/daily/<日期>` 地址）。限制：没有条目地址分段（`items.xml` 没有任何条目链接，没有条目满足收录条件，该分段被省略），条目页不在站点地图里；2026-12-28 的 `pages.xml` 没有 `/` 这一项。 |
| SITE-02 | `robots.txt` | Shipped | 线上 | `site/public/robots.txt` | 请求返回 200，含 `Disallow` 规则（禁止 `/api/`、`/admin/` 等）。 |
| SITE-03 | `llms.txt` | Partial | 代码 | `packages/backend/src/publication/llms.ts` | 请求返回 200，推荐的 RSS、API 和页面都是全部动态。限制：#34 之后线上未验。 |
| SITE-04 | Web manifest 与图标 | Shipped | 线上 | `site/public/manifest.webmanifest`、`site/brand/` | `/manifest.webmanifest`、`/icon.png`、`/favicon.ico`、`/logo.svg` 均 200。 |
| SITE-05 | `/.well-known/security.txt` | Absent | 线上 | `apps/api/src/routes/static.ts` | 请求返回 404；路由已注册，但 `site/public/` 里没有这个文件。 |
| SITE-06 | 搜索引擎推送（IndexNow、百度） | Unknown | 无 | `packages/backend/src/operations/indexnow.ts`、`packages/backend/src/operations/baidu-push.ts` | 取决于 `INDEXNOW_SUBMIT_ENABLED`、`BAIDU_PUSH_ENABLED` 与密钥，线上未确认。百度推送第一次运行只记录基线、不提交，之后只提交相对基线新增的地址。 |
| SITE-07 | 页面内机器可读信息：JSON-LD、canonical、OG meta | Partial | 代码 | `apps/web/app/lib/seo.ts` | 查看 `/all` 页面源码：不带筛选的第一页有 Organization、WebSite、Dataset、ItemList，带筛选或搜索的没有；本地浏览器验收通过（BROWSER-38，2026-12-07，虚构数据）。限制：线上未逐项验。 |

## Part 5 — MCP（MCP）

端点 `https://vchot.jackcheng.tech/api/mcp`，Streamable HTTP，无状态，匿名只读，协议名 `vcleads`。

| ID | 能力 | 状态 | 验证 | 在哪 | 怎么确认 |
|---|---|---|---|---|---|
| MCP-01 | MCP 服务：工具列表与来源校验 | Shipped | 线上 | `apps/api/src/routes/mcp.ts`、`packages/contracts/src/mcp.ts` | 对 `/api/mcp` 发 `tools/list`，返回 7 个 `vcleads_*` 工具；`PUT` 返回 405；伪造 `Host` 被拒（经 Cloudflare 时返回 403）。 |
| MCP-02 | `vcleads_search`：搜 7 天内公司、赛道、话题 | Partial | 代码 | `apps/api/src/routes/mcp.ts` | 调用 `{"q":"融资"}`，返回 10 条，说明“以下是创投线索全部公开动态里的相关报道”。限制：#34 之后线上未验。 |
| MCP-03 | `vcleads_get_latest`：最近资讯（全部公开动态） | Partial | 代码 | `apps/api/src/routes/mcp.ts` | 调用 `{"window":"7d"}`（不带 `mode`）返回 10 条。限制：#34 之后线上未验。本地浏览器验收通过（BROWSER-38，2026-12-07，虚构数据）。 |
| MCP-04 | `vcleads_get_hot_topics`、`vcleads_get_story` | Partial | 线上 | `apps/api/src/routes/mcp.ts` | 调用 `get_hot_topics`，返回 1 条事件。限制：`get_story` 没有调用过。 |
| MCP-05 | `vcleads_get_daily`、`vcleads_get_weekly`、`vcleads_get_monthly` | Stub | 线上 | `apps/api/src/routes/mcp.ts` | `get_daily` 返回错误“还没有发布过日报”。 |

## Part 6 — 后台管理（ADMIN）

入口 `/admin`，**先过 Cloudflare Access（邮箱验证码），再过站点自己的管理员密码**。后台页面只验证了“登录后能打开”；写操作里，信源的创建、预览、立即采集、编辑在 2026-12 的部署中实际用过。

| ID | 能力 | 状态 | 验证 | 在哪 | 怎么确认 |
|---|---|---|---|---|---|
| ADMIN-01 | Cloudflare Access 保护 `/admin*`、`/api/admin*`、`/api/auth*` | Partial | 线上 | — | 未登录请求 `/admin`、`/api/admin/me`、`/api/auth/login`，均 302 到 Cloudflare 登录页；读者页面不受影响。限制：只验证了 GET 请求；保护由 Cloudflare Zero Trust 的应用配置决定，不在仓库里，没有配置可对照。 |
| ADMIN-02 | 站点密码登录、CSRF、登录限流 | Partial | 线上 | `apps/api/src/routes/admin-auth.ts` | 服务器本机登录后访问后台页返回 200；未登录请求 `/api/admin/sources` 返回 401；登录后不带 CSRF 令牌 `POST` 返回 403。限制：限流（每客户端 15 分钟 10 次）没有触发过。 |
| ADMIN-03 | 信源列表：搜索、按健康、类型过滤，统计卡 | Partial | 线上 | `apps/web/app/routes/admin/sources.tsx` | 打开 `/admin/sources`（`/admin` 会跳到这里），返回 200。限制：过滤和统计卡未逐项点过。 |
| ADMIN-04 | 新建信源：选类型、填配置、预览 | Partial | 线上 | `apps/web/app/routes/admin/source-new.tsx` | 打开 `/admin/sources/new`，返回 200。限制：页面表单未点过；同样的创建与预览通过管理接口做过 12 次。 |
| ADMIN-05 | 信源预览、立即采集、编辑（间隔、配置、等级、名称） | Shipped | 线上 | `apps/api/src/routes/admin.ts`、`packages/backend/src/admin/sources.ts` | `POST /api/admin/sources/preview` 返回条目；`POST /api/admin/sources/<id>/fetch` 入队；`PATCH /api/admin/sources/<id>`（带 `version` 乐观锁）返回 200。需要 CSRF 令牌。 |
| ADMIN-06 | 内容诊断：按 ID、链接、标题找条目，看全链路 | Partial | 线上 | `apps/web/app/routes/admin/content.tsx`、`apps/web/app/routes/admin/content-item.tsx` | 打开 `/admin/content`，返回 200。限制：详情页与各项操作（公开范围、人工修正、移出事件）未点过。 |
| ADMIN-07 | 重新评估、重新抽取正文、重新归组（`POST /api/admin/content/:id/rerun`，需 `Idempotency-Key`） | Partial | 代码 | `packages/backend/src/admin/content.ts` | 在内容诊断详情页点“重新评估”。限制：线上未验；重新评估和重新归组会产生模型调用费用。 |
| ADMIN-08 | 反馈管理：处理状态、封禁、删除提交者资料 | Partial | 线上 | `apps/web/app/routes/admin/feedback.tsx` | 打开 `/admin/feedback`，返回 200。限制：操作未点过。 |
| ADMIN-09 | 运行：worker 心跳、队列积压、失败任务、重新处理失败文章 | Partial | 线上 | `apps/web/app/routes/admin/runs.tsx` | 打开 `/admin/runs`，返回 200。限制：“重新处理”会产生模型调用，未点过。 |
| ADMIN-16 | 北京日逐源采集覆盖与文章结果对账 | Partial | 本地测试 | `apps/web/app/routes/admin/collection.tsx`、`apps/web/app/features/admin/collection-coverage.tsx` | 日期保留、未知分母、08:00 与最终完成、详情缺口、逐页配置差异、worker 开关及队列、源到文章结果跳转已用本地固定样例在桌面和 320px 浏览器验证；未上线核验，未完成连续七北京日留档、生产恢复与预算验收。 |
| ADMIN-15 | 运行：融资解析健康 | Partial | 代码 | `apps/web/app/routes/admin/runs.tsx`、`modules/funding/backend/health.ts` | 管理员在运行页读取最近一次成功重建的疑似漏收、汇总稿、按原因跳过的记录数，以及仍未应用的最早融资输入变化。疑似漏收只统计同一规则会确认的非融资类别公开文章。日期为北京时间，成功计数与融资表在同一事务提交。无已记录的待处理变化时留空。 |
| ADMIN-10 | 模型：每项能力当前模型、成功率、费用，切换模型 | Partial | 线上 | `apps/web/app/routes/admin/models.tsx` | 打开 `/admin/models`，返回 200。限制：切换未操作。 |
| ADMIN-11 | 设置：付费服务请求上限、通知目的地、二维码 | Partial | 线上 | `apps/web/app/routes/admin/settings.tsx` | 打开 `/admin/settings`，返回 200。限制：页面里的修改未点过；二维码在关于页不显示（`ABOUT.maker` 为空）。 |
| ADMIN-12 | 审计记录：谁、何时、改了什么、前后 JSON | Partial | 线上 | `apps/web/app/routes/admin/audit.tsx` | 打开 `/admin/audit`，返回 200。限制：过滤未点过。 |
| ADMIN-13 | SelectBench 精选评测对比 | Stub | 线上 | `apps/web/app/routes/admin/selectbench.tsx` | `/admin/selectbench` 返回 200，但本站不打分，没有评测运行。 |
| ADMIN-14 | 用户管理、日报周报管理、告警中心页面 | Absent | 线上 | — | `/admin/users`、`/admin/reports`、`/admin/alerts` 均 404；后台只有一个共享管理员密码。 |

## Part 7 — 后台任务（JOB）

这些任务决定读者能看到什么。状态按本部署的开关推导，未全部在线上逐项确认；“是否运行”以后台 `/admin/runs` 的定时任务表为准。

| 任务 | 作用 | 本部署 |
|---|---|---|
| `sources.schedule` | 每分钟找出到期的信源入队采集 | 运行（`COLLECT_ENABLED=true`），17 个信源每天一次 |
| `content.sweep` | 每 5 分钟捡起未处理的文章继续抽取、分析、发布 | 运行 |
| `hot.rank`、`hot.snapshot`、`stories.links` | 重算热点榜、记录热度、关联相关事件 | 运行 |
| `reports.compose` | 出日报、周报、月报 | **不注册**（`REPORTS.enabled=false`） |
| `sources.adapt-intervals` | 按产出把采集间隔改成 15–60 分钟 | **不注册**（`FIXED_SOURCE_INTERVALS=true`，线上已查询确认） |
| `content.english` | 英文版翻译 | 不注册（`ENGLISH=null`） |
| `content.translate` | 给已入选的全文条目翻译 | 注册，但本站没有精选，无事可做 |
| `sources.icons` | 刷新信源图标 | 运行 |
| `seo.indexnow`、`seo.baidu-push` | 向搜索引擎提交变化的地址 | 注册，是否真的提交取决于开关，未确认 |
| `ops.recover`、`ops.alerts`、`ops.digest`、`feedback.forward`、`ops.retention`、`reports.source-health` | 运维：恢复卡住的任务、告警、摘要、转发反馈、清理到期数据、信源健康周报 | 运行；告警和转发的送达取决于飞书开关，未确认 |
| `ops.backup` | 备份 | 仅当配置了备份，未确认 |

---

## 与定位不一致的地方（待处理）

站点定位是“抓到的都展示，不做价值判断”（[ADR-0002](adr/0002-show-everything-no-value-judgement.md)）。下面这些出口或文案仍按“精选”设计：

1. ~~**订阅出口为空（影响最大）。**~~ #34 已改：RSS、`/api/v1/items`、Agent 和 MCP 默认读全部动态，`/api/v1/selected/*` 删除；本地浏览器验收通过，线上未验。（FEED-01、FEED-04、FEED-06、API-02、API-07）
2. ~~**导航有死入口。**~~ #35 已改：`NAV.hidden` 写 `"/"` 去掉精选入口和手机切换条，返回与兜底改到 `/all`；本地浏览器验收通过，线上未验。融资日报见 READ-15。（NAV-01 到 NAV-04）
3. ~~**主题页没有文章。**~~ #73 已改：主题列表、计数和分页读全部动态的范围，同一事实合为一条；本地浏览器验收通过，线上未验。（READ-13、READ-14）
4. **条目页不在站点地图里；`llms.txt` 是否还在宣传已暂停的功能，#34 之后线上未验。**（SITE-01、SITE-03）
5. **文案残留。** 更新日志仍提到“精选”“日报”“AI 评分”（历史记录，不改；关于页 #35 已改）（`llms.txt`、OpenAPI、MCP 工具说明和 Agent 接入页已在 #34 改为全部动态；导航文案归 #35）；公开 API 的条目里，链接键名还是 `links.aihot`（上游遗留，属于公开约定）。（READ-17、READ-18、API-10、MCP-03）
6. **待补内容。** 使用规则和隐私说明的四项仍是“请填写”；没有 `security.txt`；没有联系方式。（READ-21、SITE-05、READ-19）

REST 搜索和 Agent、MCP 搜索原先不一致（`/api/v1/items?q=…` 默认读精选而空，Agent 和 MCP 搜索回退到全部）；#34 起三者都直接搜全部公开动态。

## 审查

| 区域 | 最近审查 | 审查人 | 范围 |
|---|---|---|---|
| READ、NAV、LOCAL | 2026-12-06 | Claude（读代码加公网实测） | `278d913` |
| API、FEED、SITE、MCP | 2026-12-06 | Claude（读代码加公网实测） | `278d913` |
| ADMIN、JOB | 2026-12-06 | Claude（读代码；后台页面在服务器本机登录后请求） | `278d913` |
| READ-13、READ-15、READ-16、READ-28、SITE-01 | 2026-12-28 | Claude（公网请求；浏览器交互未验） | PR #90 |

## #28 融资窗口及相关能力（逐行状态见各行）

| 能力 | 状态 | 验证 | 代码与确认方式 |
|---|---|---|---|
| 日／周／月融资表 | Partial | 线上 | `modules/funding`；匿名访问 `/daily`、`/weekly`、`/monthly` 及带键地址。限制：2026-12-28 线上匿名可读，但 #27 的冻结、生产已应用代和灰度证据未在本台账核对。冻结清单与 7 日观察记录用 `scripts/funding-freeze-preflight.ts` 预检（必需套与 r5–r7 排重材料是否齐全且各有可比记录、摘要、排重与同公司同轮次签核、来源与计分层、复核登记、部署后连续 7 个北京日的观察记录，抽查行须属当天的日／周／月窗口，可见行数与抽查行数一致）；签名真伪和核对内容由人判断。 |
| 融资回源与索引 | Partial | 代码 | HTML、`.data` 与 API 每次回源，ETag 随守卫后的内容变化；sitemap 仅列有数据窗口、不写 lastmod。限制：生产缓存清理未执行。 |

| 融资日期可信度与旧闻待核（#69） | Partial | 代码 | `modules/funding/backend/dates.ts`、`modules/funding/backend/date-reviews.ts`、`modules/funding/web/pending.tsx`；每行带发现时间、来源发布时间、原文日期和首次可信披露日。明确的历史冲突（原文更早的宣布日期、运营者证据、改版后失效的结论、一年以上的同轮跨稿疑似）显示在“日期待核”折叠区、不计入笔数；运营者用 `npm run date-review -w @aihot/funding` 附证据判旧闻、更正日期或确认；重建记录日、周、月前后笔数。限制：未部署；一年界线未经样本校准。运营者也可在后台“融资纠错”页给结论（#72）。 |
| 融资运营者纠错、审计与撤销（#72） | Partial | 代码 | `modules/funding/backend/corrections.ts`、`modules/funding/backend/correction-records.ts`、`modules/funding/web/corrections.tsx`；管理员在 `/admin/funding/corrections` 查找行，以某篇报道为依据更正公司、日期、轮次、金额、投资方，合并、拆分或排除统计，提交前预览受影响的报道和日、周、月笔数；更正绑定报道版本、附理由和证据、写审计、可撤销；提交的内容或预览显示的行和笔数有变（含并发提交）返回 409 且不写入；手动和定时重建都重新应用，报道改版则该行待核，撤回则更正不起作用；疑似同笔提示和传闻确认按更正后的值重算；每篇成员报道显示按当前文本读出的字段证据和缺失原因（#71）。限制：未部署；生产疑点只在隔离库演练。 |
| 融资受资主体识别与疑似同笔提示（#70） | Partial | 代码 | `modules/funding/backend/merge.ts`、`modules/funding/backend/identity.ts`；摘要第一句以同一轮次、金额报道同一笔交易时其主语作为别名证据并行，“X将A轮融资扩大至”不把“将”读进公司名；每行在 `funding_rounds.identity` 记录名字、别名来源和成员并入理由；不同主体的同轮同额只记疑似同笔提示、照常计数，`npm run identity-candidates -w @aihot/funding` 列出提示。限制：未部署；没有阅读界面；产品被写成受资方而报道里没有任何同一性证据时只能提示，处置靠 #72。 |

旧文章式报告前端已删除；旧 JSON、RSS、MCP、Markdown 仅保留历史兼容，成刊任务继续关闭。文章的历史收录链接落到历史 JSON，和融资披露窗口分开。
