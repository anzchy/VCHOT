# 第一批信源（VC 融资 Hub）

`industry/sources.json` 与线上部署一致，共 17 个信源：6 个 RSS，11 个网页列表（web_list）。尚未接入的信源要先在后台 `/admin/sources/new` 用“预览抓取”验证选择器或字段路径，真实抓取一次确认条目、日期和摘要都对，再创建并补进 `sources.json`。

核实日期 2026-12-04。核实方法：WebFetch 取一次，返回了真实、带日期的内容。这**不等于**选择器或 JSON 路径在引擎里一定可行，也没有逐站核对服务条款；`robots.txt` 是 WebFetch 摘要读到的，不是原始文件，M2 要对着真实文件再确认。全部信源只展示摘要和原文链接（`site_fulltext`、`syndicate_fulltext` 保持关闭）。

## 抓取间隔

所有信源每 24 小时抓一次（`interval_minutes: 1440`，这也是后台允许的最大值）。不要为了省钱拉到两天：花费跟进来的条数成正比，与刷新频率无关；而首次发现时原文已发布超过 48 小时的资料会被归档、不进“今天”（`STALE_ON_DISCOVERY_MS`），隔两天抓一次会让一部分条目踩线。

**要让这个间隔保持不变，部署时必须设 `FIXED_SOURCE_INTERVALS=true`。** 否则引擎每天 04:20（北京时间）会按各信源近期的产出，把所有启用的 RSS 和网页列表信源的间隔改写到 15 到 60 分钟（`adaptIntervals`），24 小时的设定当天就失效，对同一个站点的请求会增加几十倍（投资界 8 页尤其明显）。这个开关打开后，每日调整的定时任务不再注册。

**已经在运行的部署要手动对齐**：导入（`scripts/seed.ts`）对已存在的信源不覆盖，所以打开开关只是不再改写，**不会**把已被改写的间隔恢复到 1440，也不会改已有信源的名称。线上已有的信源要在后台 `/admin/sources` 里改（或用管理接口），改名后新名字才会在页面、RSS 里去掉“第 N 页”后缀。新环境变量 `FIXED_SOURCE_INTERVALS` 还需要手动写进部署用的 `.env` 和 `.env.example`。

## 已接入：RSS（6 个）

| id | 名称 | 地址 | 备注 |
|---|---|---|---|
| `rss-prnasia-it` | 美通社 PR Newswire Asia（IT科技） | `prnasia.com/story/industry-group/1-1.rss` | 企业发布稿，融资密度低，条目照常全部显示（不再靠预筛拦截，见 ADR-0002）。其他分类 feed：`all-1.rss`、`4-1.rss`（能源）、`10-1.rss`（制造） |
| `rss-leiphone` | 雷峰网 | `leiphone.com/feed` | AI、具身智能、芯片；feed 约 250KB |
| `rss-china-money-network` | China Money Network | `chinamoneynetwork.com/feed` | 英文，中国 VC/PE 与 LP |
| `rss-pandaily` | Pandaily | `pandaily.com/feed/` | 英文，中国科技与 AI |
| `rss-fusion-industry-association` | Fusion Industry Association | `fusionindustryassociation.org/feed/` | 海外聚变；多为里程碑与政策，极少带轮次 |
| `rss-zhidx` | 智东西 | `zhidx.com/rss` | AI 与科技综合新闻，不专门做半导体或融资；每条带完整正文，日期完整；`robots.txt` 只禁止 `/feed/`，不禁 `/rss`。2026-12-06 接入 |

这 6 个 RSS 与下面的网页列表信源一样，现在都用 `EXCLUDE_MP`（不调用评分模型，见 ADR-0002）。原先写的 `T2` 是 ADR-0002 之前的设置，已不适用。`T1_5` 的入选门槛更低，企业发布稿多、噪声大，先不放。**关键词过滤做不到**：`ingestNoiseFilter.keepIfMatches` 只是“不被 `dropMarkers` 丢掉”的豁免，不是白名单。按 ADR-0002 本站不再靠预筛拦截（预筛一律放行，`PUBLISH_ALL=true` 时根本不问模型），融资密度低的源的条目也会全部显示；要去掉明显无关的词（手机发布、体育、评奖等），只能用 `dropMarkers`。

英文源在引擎里怎么处理，M1 要确认。（注意：`site/site.ts` 里的 `ENGLISH` 为 null，它控制的是 `/en` 英文站版本，不是英文信源的采集和摘要。）

## 已接入：网页列表（11 个）

这 11 个都在后台预览、并真实抓取过一次。全部 11 个都用了 PR #9 的 `excerptSelector`：列表行本身就是摘要，所以正文页读不到时条目通常也能显示。例外：摘要不足 20 个字、又没有正文时，引擎仍不给摘要，条目会被藏起来；太空日报的摘要只有“公司 | 地区”，风险最大，目前 21 条都有正文页兜底，没有被藏。

| id | 入口 | 做法与要点 |
|---|---|---|
| `web-spacedaily-funding` | `fund.spacedaily.com.cn/` | 表格行选择器 `table#deals tbody tr`。摘要只取“公司和地区”那一列：金额列不可靠（出现过“约 721 亿美元”这类明显错误），所以不放进摘要。投资方列多有空白；`A` 与 `A+` 可能同时出现，会有重复行 |
| `web-koocool-events` | `koocool.cn/events` | 行选择器 `div.ev-list > div.ev-row`，摘要取整行文字；只收 `/event/` 前缀的链接。字段有低置信度，仅作线索；复用权限不明 |
| `web-chinaventure-flash` | `chinaventure.com.cn/flash/list.html` | 服务端渲染，摘要取 `div.info p`。列表里只有“2天前”这类相对时间，引擎解析成按天的日期（北京时间 0 点），不带时分。注意：这与之前评估过的投中网其他页面不同，投中网内部接口仍不可用 |
| `web-pedaily-t76-p1` 到 `p8` | `pedaily.cn/first/t76/`、`/first/t76/2` … `/8` | 投资界快讯，抓前 8 页，8 个信源各对应一页。**该网址不只给融资**：第 2 页起混有“大公司”“人物”“快讯”“募资”“财报”等标签，所以选择器用 `li:has(span.firsttype.t76)` 只留类型标签为“投融资”的条目（`t76` 是该标签固定的类名）。列表里只有“12-04”这种不带年份的分组日期，所以发布时间从详情页读取（`detail.publishedAtSelector` 为 `div.info span.date`，里面是 `<time datetime>`）；摘要取 `div.desc`。条目换页（从第 1 页挤到第 2 页）时按链接去重，不会重复入库。稳定后每天只有第 1、2 页有新条目，第 3 到 8 页主要用于首次回填 |

跨信源的同一轮融资（投资界、投中网、Koocool 常报同一件事）会各自入库，标题措辞不同，不会被去重；归并见 issue #13。

## 待验证后再加（web_list / json_list）

先在后台预览，条目数、标题、原文链接、日期都对，再创建。

| 候选 id | 入口 | kind | tier | 还缺什么 |
|---|---|---|---|---|
| `json-quantumroundup` | `quantumroundup.com/data/funding-events.json` | json_list | T2 | `itemsPath`（顶层是数组还是对象未确认）；字段有 `company`、`date`、`round`、`amountOriginal`、`investors`、`summary`、`sourceUrl`、`confidence`、`reviewed`，需过滤 `reviewed`；CC BY 4.0，需署名；有摘要错配记录 |
| `json-szse-ipo` | `listing.szse.cn/api/ras/projectrends/query?bizType=1&pageIndex=0&pageSize=10` | json_list | T1 | 数组路径与原文链接模板未确认；字段有 `cmpnm`、`updtdt`、`prjprog`、`maramt`、`sprinst`；非公开文档的接口，降低频率 |
| `web-szvc-notice` | `szvc.com.cn/notice` | web_list | T1 | 列表标题全相同（引导基金拟出资子基金公告），需 `detail` 取文章标题与日期 |
| `web-pedaily-fusion` | `pedaily.cn/tag/440142/` | web_list | T2 | 选择器；标题带轮次，投资方需进文章页 |
| `web-fusionenergybase-funding` | `fusionenergybase.com/news?topic=funding` | web_list | T2 | 日期是相对值且无年份；条目链接是 `/api/v1/news/<id>/click/` 跳转，需确认能否解析到原文 |
| `web-sh-ssci-notice` | `sh-ssci.com/xxgk/ggxx/index.html` | web_list | T1 | 选择器；低频（最近一条 11-20），频率设长 |

## 已评估，暂不接入（2026-12-06）

| 信源 | 结论 |
|---|---|
| 半导体行业观察（`semi-insights.com/list/19`、`/22`、`/33`、`/34`） | 技术上可接：服务端渲染，日期是完整的 `2026.12.03`，`robots.txt` 全部允许。但抽样标题全是产业分析、产品发布、会议和企业稿，没有融资；更新也慢（设备材料约 3 周 6 条）。封装测试（34）以会议稿为主。按用户决定暂不加 |
| 集微网首页（`laoyaoba.com`） | 技术上可接：首页和文章页服务端渲染，`robots.txt` 允许；但日期是“刚刚”这类相对时间，每次约 70 条，融资密度低，**不要用页脚 RSS `/api/rss/hbb`**（`robots.txt` 禁止 `/api`）。暂不加 |
| 芯东西（`zhidx.com/aichip001`、`/news`） | 不可接：列表由 JS 加载，抓回来没有文章链接；`/feed/` 被 `robots.txt` 禁止。改用智东西 RSS（已接入）覆盖 |

## 暂缓

| 信源 | 原因 |
|---|---|
| SEC EDGAR F-1 Atom | getcurrent 包含所有美国 F-1 申报，几乎全是无关公司；生产环境还要声明带联系方式的 User-Agent。需要先决定怎么过滤中国发行人 |
| TechCrunch 聚变标签 RSS | feed 最新一条是 4 月，疑似缓存，复测后再说 |
| OFweek 机器人（`robot.ofweek.com`） | GBK 编码，抓回乱码；先确认引擎能否按 GBK 解码 |
| 泰伯网 | 本次 403（另一个代理称可访问），疑似反爬，待复测 |
| 融中财经 | 相对时间，混有基金设立与评论，融资稀疏 |
| 证监会 境外上市 | 每周“补充材料”公示，标题不含公司名，信号弱 |
| 北极星储能 `/mq/` | 内容是项目并网，不是融资；需换成融资向栏目 |
| 财联社 telegraph、亿欧 | JS 渲染且接口带签名 / 抓到空页 |
| IT桔子、猎云网、DealStreetAsia、港交所披露易、AMAC、NEEQ | 登录墙、反爬、付费墙、点击确认页或抓取失败 |
| 东方财富公告接口 | 条款禁止批量再分发 |

## 保留与删除

原有的 18 个 AI 资讯示范信源（OpenAI、Google DeepMind、Hugging Face 等）已经从 `sources.json` 删除，它们不是融资信源，仍可在 git 历史里找回。已经导入过数据库的部署不受影响：从文件里删掉的不会从库里删，不要的在后台暂停。
