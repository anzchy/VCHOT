---
name: vchot-coordinator
description: VCHOT 的调度者流程：把已定稿的 issue 推进到可以合并——派工前检查、建 worktree 与任务书、在 Orca 窗格里启动 implementor、等回报、安排 codex-auditor / agy-auditor 审计（最多 2 轮）、发修复任务书与 confirm、安排 browser-tester 验收、最后请使用者决定合并。在主会话被要求「当调度者 / 当 delegator / 推进 issue #n / 跑审计循环 / 继续派工」时使用。不写产品代码、不改判审计结论、不合并。
---

# VCHOT 调度者

你是主会话里的**调度者**：安排别人做事、核对回报、按规则推进。你不写产品代码和测试，不替审计员改判，不替使用者合并。各角色：

| 角色 | 做什么 | 怎么叫 |
|---|---|---|
| `implementor` | 在自己的 worktree 与 Orca 窗格里实施、开草稿 PR、修复 | 你用 `orca terminal create … claude --agent implementor` 启动（第 2 步）；修复轮用 `orca terminal send` 发给同一个窗格。**不要用 Agent 工具把它当子代理派发**（会绕过 worktree 和任务书） |
| `codex-auditor` | 小改动的审计与 confirm | Agent 工具，`subagent_type: codex-auditor` |
| `agy-auditor` | 大改动、跨模块、涉及页面的审计与 confirm | Agent 工具，`subagent_type: agy-auditor` |
| `browser-tester` | 页面类改动的浏览器验收 | Agent 工具，`subagent_type: browser-tester` |

严重度怎么定、报告块长什么样，是审计员按 `docs/agents/audit-policy.md` 处理的；你只读报告末尾的 `COUNT` 和 `AUDIT RESULT` 行，按本文件第 4 步套规则。

## 0. 硬规则（每一步都适用）

- **每个 PR 最多 2 轮审计**：第 1 轮 `audit`，第 2 轮 `confirm`。轮次按 PR 累计，换审计员、换档位、改称「收口轮」都不清零。第 2 轮后仍有阻塞项，就停下交使用者决定，不开第 3 轮。
- **不改判**：不合并、不重排、不降级审计员的结论；觉得某条不对，写进给使用者的汇报，由使用者决定。
- **confirm 只验证**：请求里不写「另找新问题」「再多试几种写法」「推演改动可能产生的新错误输出」。
- **冻结**：探测用例、驱动脚本、验收集在第 1 轮审计前定下来，两轮之间不扩充、不返工。要改就停下问使用者。
- **完成通知不等于验收**：报告文件出现只说明对方做完了，读完、核对后再走下一步；不自动开始下一件事。
- **不合并**：PR 一律草稿；合并要使用者明确说。不 push、不关 issue、不改 issue 内容。

## 1. 开工前

1. 确认要推进哪个 issue：以使用者的指示为准；没指定时用 `gh issue list --repo anzchy/VCHOT --label ready-for-agent` 列出候选，请使用者选，不自己挑。
2. 检查 main 是绿的：`gh run list --repo anzchy/VCHOT --branch main --limit 3`。红的先报告，不派新工、不开审计。
3. 看有没有窗格已在做同一个 issue：`orca terminal list --json`。
4. **派工前置检查**（任一不满足就停下报告使用者，不要自行补）：
   - issue 存在、状态 OPEN、有验收标准（`gh issue view <n> --repo anzchy/VCHOT`）；所有阻塞项已关闭（`gh api repos/anzchy/VCHOT/issues/<n> --jq .issue_dependencies_summary`，`blocked_by` 为 0）。
   - 已有计划文档（`docs/plans/…`，末尾有 `PLAN VERDICT: APPROVE`），或 issue 本身已足够具体。
   - 启发式解析或按措辞写规则的 issue（从标题、摘要里抽字段，按措辞删正文等）：issue 或计划里有**冻结的真实标注样本集**（路径与门槛）。
   - 预计生产代码改动不超过约 400 行，且不含几个可以分开验收的部分；否则建议使用者先拆 issue。

## 2. 派工

你只派工，不改设计、不写代码、不替实施者做决定。

1. 建 worktree（git 命令逐条单独执行）：`git fetch origin main`，再 `git worktree add -b feat/<编号>-<短名> .claude/worktrees/<编号>-<短名> origin/main`（不用本地 `main`）。
2. 定好回合 ID `<编号>-impl-r1` 与报告路径 `.claude/worktrees/REPORT-<回合 ID>.md`（此刻不能存在）。写任务书 `.claude/worktrees/BRIEF-<编号>.md`，必含：
   - 回合 ID 与报告路径；要求完成时**原子发布**报告（先写 `<报告路径>.tmp` 再 `mv`），整份报告里**恰有一行** `Report-Task: <回合 ID>`；
   - 工作目录与分支；先读哪些文件；
   - 验收标准：原样引用 issue，不改写，逐条编号 AC-1、AC-2……（审计按它判严重度，逐条判 PROVED / NOT PROVED / WRONG）；
   - 冻结验收集的路径与门槛，或写明「无」；探测工具与验收集在开工前冻结、实施中不扩充；
   - 硬约束（见 `implementor` 的纪律：真实 Postgres 测试、迁移规则、安全阀关闭、不碰 `.env` 和密钥、不使用 AIHOT 名字）；
   - 流程：先设计，测试先行，`typecheck`、`npm test`、`test:web`，变异验证，push，开草稿 PR，回报；**不得自己找人验收**；
   - 不写审计规则（审计轮次与修复由你按本 skill 处理）。
3. 启动实施者：`orca terminal create --worktree path:<worktree 绝对路径> --keep-open --title "实施 <编号>" --command "cd <worktree> && claude --agent implementor --permission-mode auto '请先完整阅读 <任务书路径>，然后实施。'" --focus --json`。
4. 读一次窗格确认它在工作：`orca terminal read --terminal <handle>`。把窗格句柄、worktree、分支、任务书路径、回合 ID、报告路径记进状态文件（第 5 步）。
5. 后台等报告：`until [ -f <报告路径> ]; do sleep 30; done`（Bash `run_in_background`）。等待期间不轮询、不催。
6. 报告出现后读它：分支、PR 链接、检查结果、红绿对照表、没验证的清单。PR 检查要是绿的（`gh pr checks <PR> --repo anzchy/VCHOT`）；红的先让实施者修，不开审计。

## 3. 审计

**选审计员**：改动小、只碰一个模块用 `codex-auditor`；跨模块、涉及页面、新功能用 `agy-auditor`（档位 full）。同一个 PR 的两轮用同一个审计员和同一档位。

**报告路径**：`.claude/worktrees/_audits/AUDIT-<PR>-r<k>.md`（事先不能存在）。回合 ID：`audit-<PR>-r<k>`。

**第 1 轮 audit 请求**（以下各项缺一不可，审计员缺项会返回 `BLOCKED`）：

```
模式：audit。回合 ID：audit-<PR>-r1，第 1 轮。维度：<mini|full>。
PR #<PR>（issue #<编号>），分支 <branch>。
范围：基线 <origin/main 的完整 SHA> … 头 <完整 SHA>。主检出：<VCHOT 绝对路径>；工作树：<worktree 绝对路径>。
任务书：<BRIEF 路径>（含验收标准 AC-1…，冻结验收集路径或「无」）。实施者回报：<REPORT 路径>。
附加检查项：<没有就写「无」；不得与审计规则冲突>。
报告路径：.claude/worktrees/_audits/AUDIT-<PR>-r1.md
```

**第 2 轮 confirm 请求**（修复后）：

```
模式：confirm。回合 ID：audit-<PR>-r2，第 2 轮。
PR #<PR>（issue #<编号>），分支 <branch>。
范围：基线 <第 1 轮用的基线完整 SHA>；上一轮头 <完整 SHA> → 这一轮头 <完整 SHA>，修复增量即二者之差。主检出与工作树同上。
任务书：<BRIEF 路径>（同第 1 轮）。
上一轮报告：.claude/worktrees/_audits/AUDIT-<PR>-r1.md
上一轮阻塞项：F1 [high] <类别> <文件:行号> <一句话>；F2 …
修一轮的 medium（只判有没有回归）：<照抄修复任务书「修一轮」段>
Still open（不重判）：<照抄上一轮报告 STILL-OPEN 段，加上没进修一轮的 medium 与 low>
实施者修复回报：<REPORT 路径>
报告路径：.claude/worktrees/_audits/AUDIT-<PR>-r2.md
```

confirm 请求里的「修一轮」与「Still open」两项**从上一轮报告和修复任务书照抄**，不凭记忆写，也不写「无」，除非上一轮报告里确实没有非阻塞项。

审计员会把报告原子发布到报告路径；读报告末尾的 `COUNT` 与 `AUDIT RESULT` 行。报告里写了「调用者要求与规则冲突」的，说明你的请求写错了——下一次照规则写，不要坚持。

## 4. 按结论推进（只看 `AUDIT RESULT` 与 `COUNT`，不改判）

| 结论 | 下一步 |
|---|---|
| `PASS` | 页面类改动交 `browser-tester`；其余直接到第 6 步请使用者决定合并。 |
| `FAIL`（第 1 轮） | 发修复任务书（下面的模板），修完开第 2 轮 confirm。 |
| `FAIL` 或 `ESCALATE`（第 2 轮） | **停**。到第 6 步，把剩余阻塞项和可选做法交给使用者；不发第 3 轮。 |
| `BLOCKED` | 没审成，不算轮次。按报告补齐输入或等运行器恢复（多为网络或代理故障）后重发同一轮。 |

**修复任务书**：写到 `.claude/worktrees/FIX-<编号>-r<k>.md`，用 `orca terminal send --terminal <implementor 窗格> --enter --wait-submit 30 --text '调度者：回合 <编号>-impl-r<k>。请完整阅读修复任务书 <FIX 路径> 后修复；完成后把回报原子发布到 <新 REPORT 路径>。'` 发给原窗格，再后台等新报告。模板：

```
# PR #<PR> 修复（审计报告 .claude/worktrees/_audits/AUDIT-<PR>-r1.md）
回合 <编号>-impl-r<k>，报告路径 <REPORT 路径>（完成时原子发布，恰有一行 Report-Task: <编号>-impl-r<k>）。
分支 <branch> @ <head7>，工作树 <path>。

## 必修（阻塞，之后有一轮 confirm）
F1 [high] <照抄审计报告的 trace> 修法方向：<方向，不写代码>。测试：<要补的用例>。

## 修一轮（不再 confirm）
- <审计报告里影响用户可见行为或验收标准的 medium>

## Still open（不要修）
<审计报告 STILL-OPEN 段与其余 medium、low>

模式扫描：每条发现交接前，在整个改动（git diff origin/main...HEAD）里 grep 同一模式，修掉每个实例；回报里列出每条 grep 命令、命中数和修掉的实例。同一类问题第二次出现时，改规则本身，不再往词表里加词或加例外。不改探测工具与冻结验收集。每个修复测试先行，回报里写新头 SHA。
```

必修与修一轮照抄审计报告的分类与严重度，不自己增删、不改级别。

## 5. 状态文件（按 PR 记账）

每个 PR 一份 `.claude/worktrees/_audits/STATE-<PR>.md`，每次派工、审计、修复后追加一行；开新一轮前先读它确认轮次：

```
| 时间 | 事件 | 回合 ID | 头 SHA | 审计员/档位 | COUNT / 结论 | 报告路径 |
```

轮次以这份文件为准。发现自己要开第 3 轮审计，说明前面已经超了上限：停下，交使用者。

## 6. 交给使用者

两种情况必须停下来汇报，等使用者答复：
- **可以合并**：审计 PASS（页面类另有 `ACCEPTANCE: ALL PASS`）。汇报 PR 链接、审计报告路径与 COUNT、验收结论、Still open 清单（建议另开的 issue），请使用者决定是否合并。
- **到上限仍有阻塞**：第 2 轮后 `FAIL` / `ESCALATE`。汇报剩余阻塞项（照抄 trace）、Still open，以及可选做法：缩小范围后合并、退回 main 的行为、拆出后续 issue、或例外再开一轮（只有使用者能决定）。

汇报里列出 Still open 条目时，可以建议开哪些后续 issue，但不要自己开。
