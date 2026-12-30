# VCHOT · 创投线索

[v0.1.1 更新说明](CHANGELOG.md)

VCHOT 持续跟踪硬科技公司的融资动态。读者可以按报道查看新消息，也可以按融资轮次查看一段时间内有哪些公司获得投资、金额如何披露、哪些机构参与。每笔融资都能回到相关报道核实。

[全部动态](https://vchot.jackcheng.tech/all) · [融资日报](https://vchot.jackcheng.tech/daily) · [融资周报](https://vchot.jackcheng.tech/weekly) · [融资月报](https://vchot.jackcheng.tech/monthly) · [主题](https://vchot.jackcheng.tech/topics) · [运行指南](docs/guide/README.md)

## 每天如何更新

后台 worker 每分钟检查哪些信源到了采集时间。仓库预配 **6 个 RSS 和 11 个网页列表任务**，各自的采集间隔为 24 小时。任务分时运行，关掉浏览器不影响采集。投资界的 8 个分页分别调度，对外展示时合并发布方。

**今天抓到的消息可能更新前几天的日报。** 例如，12 月 13 日采到一篇 12 月 11 日披露的融资报道，系统会按披露日归入 11 日。多家媒体报道同一公司同一轮融资时，有充分依据才归并，原报道仍可查看。传闻、日期待核和人工排除的记录不计入确认笔数。

| 想了解什么 | 去哪里看 |
| --- | --- |
| 最近收录了哪些报道 | [全部动态](https://vchot.jackcheng.tech/all)，可按分类筛选或搜索 |
| 某天、某周或某月有哪些融资 | [日报示例](https://vchot.jackcheng.tech/daily/2026-12-09)、[周报示例](https://vchot.jackcheng.tech/weekly/2026-W50)、[月报示例](https://vchot.jackcheng.tech/monthly/2026-12)，可按轮次和赛道筛选 |
| 某个行业或公司的进展 | [主题目录](https://vchot.jackcheng.tech/topics)，例如[大模型](https://vchot.jackcheng.tech/topics/foundation-models) |
| 如何订阅或接入工具 | [接入说明](https://vchot.jackcheng.tech/agent)，提供 RSS、公开 API 和 MCP |
| 为什么某天没有新一期、如何纠错 | [采集对账与融资纠错](docs/guide/README.md#运营排查) |

日报、周报、月报读取同一张融资轮次表。无日期地址打开最近有记录的周期。当前周报和月报提供明细与筛选，趋势图和环比汇总尚未上线。自动解析可能出错，使用金额和投资方信息前请核对原文。

## 在本地运行

准备 Node.js 24.22.1 或更高的 24.x 版本、Docker 和 Docker Compose。首次启动会创建数据库并导入预置信源。

```bash
git clone https://github.com/anzchy/VCHOT.git
cd VCHOT
node scripts/init-env.ts
```

保存终端显示的管理员密码，按 [.env.example](.env.example) 配置本机的 `.env`。**示例配置默认开启采集和模型调用**。只想检查服务能否启动时，先将 `COLLECT_ENABLED` 和 `MODEL_CALLS_ENABLED` 都设为 `false`。空库不会因此自动产生示例融资数据。需要实际处理新文章时再配置模型服务并开启相关开关，调用可能产生费用。不要提交密钥。

```bash
docker compose up -d --build
docker compose ps
```

打开 [本地首页](http://localhost:3000/) 和 [管理后台](http://localhost:3000/admin)。已有部署升级前先备份数据库和文件卷，按[运行指南](docs/guide/README.md#升级到-v011)核对迁移与融资表重建。

## 开发与运维

| 位置 | 用途 |
| --- | --- |
| [industry](industry/) · [site](site/) | 信源、分类、主题、模型配置、站点文案和站内更新日志 |
| [apps/worker](apps/worker/) · [packages/backend](packages/backend/) | 调度、采集、文章处理、发布和任务记录 |
| [modules/funding](modules/funding/) | 融资识别、轮次归并、日期处理、人工纠错和报表 |
| [modules/landscape](modules/landscape/) | 图谱（建设中，仅灰度预览） |
| [apps/api](apps/api/) · [apps/web](apps/web/) | 数据接口、读者页面和管理后台 |

[运行指南](docs/guide/README.md) · [部署](docs/deploy.md) · [融资规则](docs/funding-rules.md) · [上线验收](docs/funding-rollout.md) · [更新日志](CHANGELOG.md)

VCHOT 基于 [AIHOT](https://github.com/KKKKhazix/AIHOT) 开发，保留内部 `@aihot/*` 包名。代码许可见 [LICENSE](LICENSE)，第三方材料与品牌说明见 [NOTICE](NOTICE)。报道版权归各自发布方。
