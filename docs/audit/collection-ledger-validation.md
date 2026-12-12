# Collection ledger validation — first P0 A slice

Refs #55. Base `ac3f77f`, branch `feat/55-collection-ledger`. Node 24.23.0 and PostgreSQL 17.12 on isolated port 56284; only `*_test` databases and runner-generated copies. Fake HTTP fixtures only. No live source or external provider requests; smoke used disabled collection/model valves.

## Red → green

Before implementation, both initial `tests/collection-ledger.test.ts` cases failed because `collection_tasks` and `collection_plan_events` did not exist (`/tmp/ledger-red.log`). After implementation both passed. The final six ledger tests also cover detail debt with distinct future occurrences, held duplicate delivery, exact admin pause/resume, preserving retained attempts, and pause during in-flight completion. Original due fixtures use the runtime's Beijing day.

## Final checks

Use `PATH=/opt/homebrew/opt/node@24/bin:/opt/homebrew/opt/postgresql@17/bin:$PATH`; existing backup tests need PostgreSQL binaries. Final database: `postgres://jackcheng@127.0.0.1:56284/ledger_final_test`.

| Command | Result | Local evidence |
|---|---|---|
| `npm run typecheck` | Passed | `/tmp/ledger-types-final.log` |
| `DATABASE_URL=… npm test` | 1,492: 1,466 passed, 26 skipped, 0 failed | `/tmp/ledger-full-complete.log` |
| `npm run build -w @aihot/web` | Passed | `/tmp/ledger-build.log` |
| `npm run test:web` | 89: 86 passed, 3 skipped, 0 failed | `/tmp/ledger-web.log` |
| `node scripts/smoke.ts --base http://127.0.0.1:58310` | All page, machine-exit and MCP checks passed | `/tmp/ledger-smoke.log` |
| `node scripts/check-migrations.ts --base ac3f77f` | Passed | terminal output |
| `git diff --check` | Passed | terminal output |

Earlier full runs exposed environment problems (missing `pg_dump` PATH, then a hyphenated test database name rejected by the existing restore-name assertion). These were corrected. One later run hit the existing concurrent batch-call-count assertion in `tests/events.test.ts` (expected 3, actual 2); its immediate full-file rerun (events + ledger: 37/37) and the final complete suite passed. No backup/event product code changed. An initial web test run could not bind localhost under the sandbox; the permitted rerun passed.

## Unexecuted acceptance

Production source inventory/selectors, live flags/queues/budgets, per-page fan-out, seven Beijing days, per-article publication/funding attribution and disappeared-URL recovery remain unverified. See [the data contract](../collection-ledger.md). No admin read layer/UI, production deploy, merge or external collection. Existing skipped tests remain skipped. Local smoke servers were stopped.
