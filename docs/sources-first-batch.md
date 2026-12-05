# 第一批信源（VC 融资 Hub）

`industry/sources.json` 里只放了**地址已经验证、不需要猜选择器**的 RSS 信源。其余的信源要先在后台 `/admin/sources/new` 用“预览抓取”验证选择器或字段路径，通过后再创建（或补进 `sources.json`）。

核实日期 2026-12-04。核实方法：WebFetch 取一次，返回了真实、带日期的内容。这**不等于**选择器或 JSON 路径在引擎里一定可行，也没有逐站核对服务条款；`robots.txt` 是 WebFetch 摘要读到的，不是原始文件，M2 要对着真实文件再确认。全部信源只展示摘要和原文链接（`site_fulltext`、`syndicate_fulltext` 保持关闭）。

## 抓取间隔

所有信源每 24 小时抓一次（`interval_minutes: 1440`，这也是后台允许的最大值）。不要为了省钱拉到两天：花费跟进来的条数成正比，与刷新频率无关；而首次发现时原文已发布超过 48 小时的资料会被归档、不进“今天”（`STALE_ON_DISCOVERY_MS`），隔两天抓一次会让一部分条目踩线。

## 已写入 `sources.json`（5 个 RSS）

| id | 名称 | 地址 | 备注 |
|---|---|---|---|
| `rss-prnasia-it` | 美通社 PR Newswire Asia（IT科技） | `prnasia.com/story/industry-group/1-1.rss` | 企业发布稿，融资密度低，依赖预筛。其他分类 feed：`all-1.rss`、`4-1.rss`（能源）、`10-1.rss`（制造） |
| `rss-leiphone` | 雷峰网 | `leiphone.com/feed` | AI、具身智能、芯片；feed 约 250KB |
| `rss-china-money-network` | China Money Network | `chinamoneynetwork.com/feed` | 英文，中国 VC/PE 与 LP |
| `rss-pandaily` | Pandaily | `pandaily.com/feed/` | 英文，中国科技与 AI |
| `rss-fusion-industry-association` | Fusion Industry Association | `fusionindustryassociation.org/feed/` | 海外聚变；多为里程碑与政策，极少带轮次 |

所有 5 个都设为 `T2`、`editorial`。`T1_5` 的入选门槛更低，企业发布稿多、噪声大，先不放。**关键词过滤做不到**：`ingestNoiseFilter.keepIfMatches` 只是“不被 `dropMarkers` 丢掉”的豁免，不是白名单。融资密度低的源要靠预筛提示词（`industry/prompts/prefilter.md`）拦截，会消耗模型调用，M2 要估这笔成本，必要时用 `dropMarkers` 去掉明显无关的词（手机发布、体育、评奖等）。

英文源在引擎里怎么处理（`industry/english.ts` 目前为 null），M1 要确认。

## 待验证后再加（web_list / json_list）

先在后台预览，条目数、标题、原文链接、日期都对，再创建。

| 候选 id | 入口 | kind | tier | 还缺什么 |
|---|---|---|---|---|
| `web-chinaventure-flash` | `chinaventure.com.cn/flash/list.html` | web_list | T2 | 选择器；时间是相对值（“3小时前”），日期可从文章 URL（`/news/11x-YYYYMMDD-id.html`）取，需配 `detail` 或 `publishedAtRegex` |
| `web-koocool-events` | `koocool.cn/events` | web_list | T2 | 选择器；字段有低置信度，仅作线索；复用权限不明 |
| `web-spacedaily-funding` | `fund.spacedaily.com.cn/` | web_list | T2 | 表格行选择器；投资方列多有空白；有 `A` / `A+` 同时出现的重复行（中科天塔） |
| `json-quantumroundup` | `quantumroundup.com/data/funding-events.json` | json_list | T2 | `itemsPath`（顶层是数组还是对象未确认）；字段有 `company`、`date`、`round`、`amountOriginal`、`investors`、`summary`、`sourceUrl`、`confidence`、`reviewed`，需过滤 `reviewed`；CC BY 4.0，需署名；有摘要错配记录 |
| `json-szse-ipo` | `listing.szse.cn/api/ras/projectrends/query?bizType=1&pageIndex=0&pageSize=10` | json_list | T1 | 数组路径与原文链接模板未确认；字段有 `cmpnm`、`updtdt`、`prjprog`、`maramt`、`sprinst`；非公开文档的接口，降低频率 |
| `web-szvc-notice` | `szvc.com.cn/notice` | web_list | T1 | 列表标题全相同（引导基金拟出资子基金公告），需 `detail` 取文章标题与日期 |
| `web-pedaily-fusion` | `pedaily.cn/tag/440142/` | web_list | T2 | 选择器；标题带轮次，投资方需进文章页 |
| `web-fusionenergybase-funding` | `fusionenergybase.com/news?topic=funding` | web_list | T2 | 日期是相对值且无年份；条目链接是 `/api/v1/news/<id>/click/` 跳转，需确认能否解析到原文 |
| `web-semi-insights-*` | `semi-insights.com/list/19`、`/22`、`/33`、`/34` | web_list | T2 | 选择器；四个频道；抽样多为分析稿 |
| `web-laoyaoba-home` | `laoyaoba.com` 首页 | web_list | T2 | 选择器；**不要用页脚 RSS `/api/rss/hbb`**，robots.txt 禁止 `/api`；日期是相对值 |
| `web-zhidx-aichip` | `zhidx.com/aichip001` | web_list | T2 | 标题无日期，需 `detail`；“最新资讯”为 JS 加载；robots.txt 禁止 `/feed/` 与分页参数 |
| `web-sh-ssci-notice` | `sh-ssci.com/xxgk/ggxx/index.html` | web_list | T1 | 选择器；低频（最近一条 11-20），频率设长 |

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
