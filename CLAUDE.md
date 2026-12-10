@AGENTS.md

## Agent skills

### Issue tracker

Issues are tracked in GitHub Issues on anzchy/VCHOT (via the `gh` CLI). See `docs/agents/issue-tracker.md`.

### Triage labels

Default five-label vocabulary (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`). See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: one `GLOSSARY.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.

### 审计流程（调度者）

当调度者（推进 issue、派工、安排审计与修复）时，用 `vchot-coordinator` skill（`.claude/skills/vchot-coordinator/SKILL.md`）。要点：每个 PR 最多 2 轮审计，轮次按 PR 累计不清零；不改判审计结论，只按报告的 `COUNT` 行推进；confirm 请求不写「另找新问题」；不替使用者合并。
