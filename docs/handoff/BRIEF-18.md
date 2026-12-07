# 任务书：issue #18 融资轮次表 A：解析原型、标注样本与上线门槛（不写迁移）

回合 ID：`18-impl-r1`
报告路径：`/Users/jackcheng/Documents/01_Coding/Front-end-projects/vchot/VCHOT/.claude/worktrees/REPORT-18-impl-r1.md`
完成时**原子发布**报告：先写 `<报告路径>.tmp`，再 `mv`；整份报告里**恰有一行** `Report-Task: 18-impl-r1`。

工作目录：`/Users/jackcheng/Documents/01_Coding/Front-end-projects/vchot/VCHOT/.claude/worktrees/18-parser-prototype`，分支 `feat/18-parser-prototype`（基于 origin/main）。

## 先读（按顺序）
1. `AGENTS.md`、`.claude/agents/implementor.md`（你的角色定义，照它执行）
2. issue #18 全文（`gh issue view 18 --repo anzchy/VCHOT --json title,body,comments`），及父 issue #16（规格 v4，55 条用户故事，**交付切片 0**，上线门槛，测试决定）
3. `docs/adr/0003-funding-rounds-as-a-derived-table.md`、`docs/adr/0001-six-event-type-categories.md`、`docs/adr/0002-show-everything-no-value-judgement.md`、`GLOSSARY.md`
4. `packages/backend/src/publication/scope.ts`、`publication/publish.ts`（理解“公开”条件与 revision）、`content/materials.ts`（`fact.subject` 何时产生）
5. 原型分支 `proto-reports-variants` 里的解析启发式（粗糙，**只作参考，不要直接合并**）：`git show proto-reports-variants:apps/web/app/features/report-proto/data.ts`

## 验收标准（原样引用 issue #18，不改写）
- [ ] 60 条按公司和轮次成簇划分（兄弟报道整组同侧）的人工标注：40 条开发、20 条留出（留出只在冻结后跑一次）
- [ ] 盲评传闻集：≥20 条真传闻标题、≥20 条易混淆反例，与 20 条留出集分开，传闻与其确认报道成对放同一边；另补跨月历史样本
- [ ] 核实 `fact.subject` 在代码里何时产生、历史回填是否有；只有量出明确收益并有可靠失效路径才采用
- [ ] 定稿：公司键的确定性匹配算法（锚点、歧义放弃合并，A/AB/ABC 乱序用例）、汇总稿判定表、负面进展词表、传闻措辞规则、60 天上限的校准结果
- [ ] 报告精度、召回、错并、误拆、规则内拆分，每个字段写明分母和最少评估条数；明确哪些门槛挡预览、正式切换、去掉“解析可能有误”提示
- [ ] 不改引擎、不写迁移

## 数据
- 122 条线上融资类快照在 `/Users/jackcheng/.claude/jobs/9c180804/tmp/funding-fixture.json`（2026-11-25 到 2026-12-06）。**先把它复制进仓库的样本目录（位置按周围约定选，如 `tests/fixtures/funding/`）**，不要依赖该临时路径（它会随任务清理而消失）。数据来自公开信源，不含密钥。
- 传闻正例和反例、跨月历史样本需要你补：优先从公开信源手工整理标题（不访问付费接口、不调模型）；拿不到的如实标注数量不足，**不要编造**。
- 标注由你做，Codex 独立复核，使用者抽查 15 条；**留出的 20 条只在冻结解析器和门槛后跑一次**。

## 硬约束
- 不改引擎代码、不写迁移、不改 `site/`、不改页面；产出是样本、评估脚本、规则文档（如 `docs/funding-rules.md` 及对应样本和脚本）。
- 评估脚本不访问外部服务、不调模型；结果不依赖运行机器的时区（北京时间）。
- 安全阀保持关闭；不碰 `.env` 和密钥；不使用 AIHOT 的名字。
- shell 在 worktree 里可能拒绝复杂的 git 复合命令：拆成单条命令。所有 `gh` 命令带 `--repo anzchy/VCHOT`。
- 不替使用者决定：站名、信源、什么算重要。拿不准的取舍先停下回报。

## 流程
先设计（样本怎么放、评估脚本怎么跑、规则文档结构）→ 跑出开发集数字 → 冻结后跑留出集一次 → 写规则文档与门槛 → `npm run typecheck` → push → `gh pr create --repo anzchy/VCHOT --draft` → 回报。
PR 正文写：改了什么、数字（精度、召回、错并、误拆、规则内拆分，含分母）、**没验证的清单**、对应 issue #18（不要写 `Closes`）。
**不得自己找人验收**。
