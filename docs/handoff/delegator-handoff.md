# 交接：融资轮次表（issue #16）的派工（delegator 角色）

写于 2026-12-07。接手者：在**交互式** Claude 会话里（不是后台任务会话）担任 `delegator`，把 #18 到 #29 逐个派给 `implementor`。

## 为什么要换会话
上一个会话是后台任务，harness 强制它只能在自己的 worktree 里做 git 写操作：`git worktree add` 到共享检查出的路径、`git -C`、写别的 worktree 的文件都被拒（报 "Refusing to run it"），在 project settings 里放开权限也不改变这一点。所以派工要放到普通交互式会话里做。

## 项目是什么
VCHOT：AIHOT 的 fork，站名“创投线索”（https://vchot.jackcheng.tech），VC 融资信息中心。远端 `origin` = `anzchy/VCHOT`；`KKKKhazix/AIHOT` 也是 remote，**所有 `gh` 命令必须带 `--repo anzchy/VCHOT`**（曾经漏写差点改到上游）。规则见 `AGENTS.md`、`GLOSSARY.md`、`docs/adr/0001` 到 `0003`、`design/DESIGN.md`、`docs/feature-ledger.md`。

## 已完成
- 规格 v4：issue #16（`gh issue view 16 --repo anzchy/VCHOT`）；ADR-0003、术语表已合并到 `main`（PR #17）。评审做了三轮（Codex 与 Agy），第四轮按使用者决定停止；第三轮的 CRITICAL 与 HIGH 已写进 v4，**没有经过第四轮复核**。
- 12 个 ticket（#18 到 #29）已发布，是 #16 的子 issue，带 `ready-for-agent`，阻塞关系是 GitHub 原生依赖。
- 6 个项目 Agent 已合并（PR #30）：`.claude/agents/{planner,implementor,delegator,codex-auditor,agy-auditor,browser-tester}.md`，`.agent` 是指向它的软链接。**还没有真正跑过**。

## Ticket 依赖
```
#18 解析原型（不写迁移）→ #19 单行灰度日报 → #20 发布触发与告警
                                          → #21 公司键与归并 → #22 补充披露/来源/赛道
                                          → #23 日周月窗口与导航
#22 + #23 → #24 筛选/手机卡片/无障碍
#21 + #23 → #25 传闻与确认链接守卫
#20 + #25 → #26 后台指标
#24 + #26 → #27 上线清单、冻结验收、首轮回填、灰度观察
#27 → #28 三组路由原子切换 → #29 周月汇总
```
**当前只有 #18 可以开始**（`blocked_by` 为 0）。使用者已选方案 B：先单做 #18，#19 完成后并行 #20 加 #23；#21 与 #20 都碰重建入口，不要同时做。查某票是否解锁：`gh api repos/anzchy/VCHOT/issues/<n> --jq .issue_dependencies_summary`（`blocked_by` 必须为 0）。

## #18 的状态
- 任务书：`docs/handoff/BRIEF-18.md`（本分支里；已写好回合 ID `18-impl-r1` 和报告路径）。
- **没有任何实施产出**。我曾用 Agent 工具的 `isolation: "worktree"` 派过一个子代理，被使用者停掉。它留下 worktree `.claude/worktrees/agent-a099ca29471a7cf38`（分支 `feat/18-parser-prototype`，与 `main` 同一提交 `4b1e2ae`，**有没有未提交的改动没有检查**）。重新开始前先看一眼，没有价值就删掉：`git worktree remove <路径>` 并 `git branch -D feat/18-parser-prototype`。
- 样本数据：122 条线上快照在 `/Users/jackcheng/.claude/jobs/9c180804/tmp/funding-fixture.json`（2026-11-25 到 2026-12-06）。**这个路径随旧任务会话清理会消失**，接手后先把它复制到一个稳定位置，再放进 #18 的样本目录（任务书已要求复制）。
- 传闻正例与反例、跨月历史样本只能手工从公开信源整理，数量可能不足，**不要编造**；使用者要抽查 15 条标注。

## 派工流程（delegator 照 `.claude/agents/delegator.md` 执行）
1. 前置检查：issue 开放且有验收标准；`blocked_by` 为 0；没有别的窗格在做同一个 issue（`orca terminal list --json`）。
2. 建 worktree（`git` 命令逐条单独运行）：
   `git fetch origin main`
   `git worktree add -b feat/<编号>-<短名> .claude/worktrees/<编号>-<短名> origin/main`
3. 写任务书到 `.claude/worktrees/BRIEF-<编号>.md`（可参照 `docs/handoff/BRIEF-18.md`）：回合 ID、报告路径、先读哪些文件、验收标准**原样引用 issue**、硬约束、流程。
4. 启动实施者：
   `orca terminal create --worktree path:<worktree 绝对路径> --keep-open --title "实施 <编号>" --command "cd <worktree> && claude --agent implementor --permission-mode auto '请先完整阅读 <任务书路径>，然后实施。'" --focus --json`
   注意：Orca 里登记的 `vchot` 是文件夹而不是 git 仓库，`orca worktree create` 用不了；`--worktree path:` 对未登记的路径是否有效**没有验证过**，不行就去掉该参数，用 `cd` 进入。
5. 用 `orca terminal read --terminal <handle>` 确认它在工作；等待报告文件：`until [ -f <报告路径> ]; do sleep 30; done`。
6. 实施者回报后：改动较小用 `codex-auditor`，跨模块或涉及页面用 `agy-auditor`；页面类（#19、#23、#24）再用 `browser-tester` 验收。**收到完成通知不等于验收，不要自动开始下一步。**

## 使用者定的规则
- 评审模型：Codex（`gpt-6.2-sol`，high）加 Agy（`Gemini 4 Neon (High)`）；Fable 额度不稳定，不用。
- 合并：没有 CRITICAL 与 HIGH 才合并；**不替使用者合并**，PR 先开草稿，合并要使用者说。
- 使用者做凭据类步骤；密钥不进对话；`/mattpocock-skills:to-tickets` 这类技能由使用者自己运行。
- 不替使用者决定站名、信源、什么算重要、分类、条款内容。
- 安全阀默认关闭（`COLLECT_ENABLED`、`MODEL_CALLS_ENABLED` 等）；不碰 `.env` 和密钥；不使用 AIHOT 名字和 Logo。

## 还没处理的事项
- 3 个没开的小 ticket：旧后端报告机制清理、“订阅出口为空”（`feed.xml`、`/api/v1/items`、MCP `get_latest` 默认读到空集合）、导航里的“精选”和“日报”死入口。
- 第一次自动抓取检查：2026-12-07 北京时间 05:35 左右（`FIXED_SOURCE_INTERVALS=true`，17 个信源每 24 小时一次）。
- 规格里的待办：#18 之前的 `fact.subject` 描述需要核实；从灰度转正式没有现成上线清单（#27 负责）。
- 浏览器验收需要本机已安装 Playwright 浏览器，没有验证过。
- 主检出现在停在分支 `env-example-switches`，并留有多个旧 worktree（`m1-taxonomy`、`setup-agent-skills`、`sources-*`、`vc-glossary` 等），是否清理由使用者决定。

## 已知的坑
- 评审员有时把不存在的函数当成事实，抽查 CRITICAL 与 HIGH 的代码行。
- 无头模式下 Agy 不能运行 shell（`git diff` 会被拒），要把 diff 存成文件再给它读。
- 本机 `curl` 访问公开域名被拒时，通过 ssh 到服务器上执行；`cut -c` 对中文字节会截断；BSD `sed -i` 需要 `-i ''`。
- 线上：服务器 `~/vcleads`（docker compose），Cloudflare Tunnel 容器 `cloudflared`，后台走 Cloudflare Access。
