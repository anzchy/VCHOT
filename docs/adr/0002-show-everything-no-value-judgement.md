# Show everything that is collected; the model annotates but does not admit or reject

Status: accepted

The engine was built to publish a curated selection: a prefilter drops what looks irrelevant, two scoring calls plus a threshold decide what is "selected", and only the selection feeds the home page, the daily, weekly and monthly issues and the hot ranking. This site is a funding-information hub for deal sourcing, where missing a funding round is the worst failure, so no model may decide whether an item is admitted. We keep the model as an annotator (Chinese title and summary, category, sector and round tags, event grouping) and remove its role as a judge.

What changed, in this site's configuration and a few small switches:
- `PUBLISH_ALL=true` (deployment setting, default off, `packages/backend/src/config.ts`): the relevance prefilter is not asked at all. An answer of the model, or text injected into an article, cannot return BLOCK because no question is put. `industry/prompts/prefilter.md` also says "always PASS", for deployments that leave the setting off.
- Every source uses the tier `EXCLUDE_MP`. It has no entry in `industry/selection.ts`, so `selectionThreshold` returns null and no scoring call is made; items go to 全部动态, and the unchanged `browseFloor` does not apply to unscored items.
- The front page redirects to 全部动态, keeping the filters and a search. That feed is ordered by collection time for new items (the engine's timeline rule) and by the original publication time for imported or stale ones. This was first a runtime setting, `HOME_IS_ALL`; since #34 the redirect is unconditional, the setting is no longer read, and the selected timeline that only the old front page read is gone with its API route (`/api/site/timeline`), its hot strip and its "只看未读" switch. The site's own structured data (organization, founder, search) moved to the first unfiltered page of 全部动态.
- Since #34 every public exit (RSS, `/api/v1/items`, the Agent routes, MCP `get_latest`) reads 全部动态 by default; the selected sync (`/api/v1/selected/*`), its ledger and the push of newly selected items to content groups are removed. One deliberate leftover: readers' browsers may still hold the switch's `aihot-unread-only` key in local storage. Nothing reads it, and removing it would mean shipping code that runs on every visit to delete one stale boolean, so it stays.
- `REPORTS.enabled = false` stops the daily, weekly and monthly issues and their missing-issue alerts. They are compiled from selected items only; a "funding daily" will be generated from structured funding rounds (M4) instead.
- `ITEM_COPY.showScore = false`: no new score is shown. Scores already stored on older items stay in the data and can still reach the API.

## What this does not guarantee

- **Annotation must succeed for an item to be listed.** An item needs a Chinese title and summary to enter the pool. A refused or malformed model answer, a missing page body, an exhausted budget, or a very short text (the summarizer writes no summary under 20 characters) leaves it waiting, not shown. A fallback that lists the source's own title, link and permitted excerpt independently of annotation is a follow-up. Until then, check regularly for collected articles that are not listed.
- **全部动态 is a feed, not an archive of every row.** It shows at most 50 pages of 40 rows, and imported or undated backfill items are subject to the engine's backfill rules.
- Event grouping still exists and affects event pages and hot ranking; this ADR does not rely on 全部动态 folding several reports of one event into one line.
- Noise is shown to readers on purpose: advertorials without investors, repeated old news, rumours. Category, tags and the later `/funding` page, not a model, are how readers narrow things down.
- The navigation still offers 精选 and 日报 entries (#35), and `llms.txt` and the sitemap still advertise issues. Revisit before the site is public. (Since #34 `/feed.xml` carries 全部动态, so the autodiscovery link points at a feed with items.)

## Cutover on a system that already ran under the old rules

The database keeps what was decided under the old rules: `sources.json` is read only on first start, and the prompt version is a content hash, so already analysed items keep their old BLOCK verdicts and scores (a score below the browse floor still hides an item). Order matters, and a worker that starts before the tiers change buys unwanted score calls:

1. Back up the database and `/data`. List the sources, the collected article ids and any manual overrides.
2. Pause collection (`COLLECT_ENABLED=false`), stop the worker, set `PUBLISH_ALL=true` (it only changes analysis, so the re-run below skips the prefilter), and build and start the new release (setup runs the migrations; none are needed for this change). Leave the worker stopped.
3. Change the tier of every existing source to `EXCLUDE_MP` through the admin source edit (it queues republication). Keep source ids and cursors; do not re-seed or delete sources.
4. Start the worker with collection still off. Re-run the analysis of the already collected articles in a bounded batch (admin rerun, step `analyze`, one request id per article), then check overrides that still set a low score or a non-pass relevance.
5. Compare the article ids that should be public with what `/all` and the API (`mode=all`) actually return.
6. Only then resume collection. (Before #34 this step also set `HOME_IS_ALL=true`; the front page now always redirects.)

## Considered options

- **Clear `SELECTION.thresholds`.** Rejected: the daily issue then fails with "nothing judged", `PICK_FLOOR` becomes `Infinity`, and many tests that read the thresholds break.
- **A "select-all" mode that fakes the scores** (threshold 0 skips the model, stores a constant). Rejected after review: a synthetic score object has to satisfy the score contract, passing scores still trigger the more expensive "understand" writing, and it contaminates SelectBench and threshold sweeps. A site-wide admission mode would touch analysis, publication and reports, with the largest upstream divergence.
- **Threshold 0 with real scoring.** Rejected: pays for two score calls per item (about 39% of input tokens) to produce a number nothing uses.
- **Only change the prefilter prompt.** Rejected after audit: the code still accepts BLOCK, so a model answer or injected text could hide an item.
