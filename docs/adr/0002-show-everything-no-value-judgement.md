# Show everything that is collected; the model annotates but never decides visibility

Status: accepted

The engine was built to publish a curated selection: a prefilter drops what looks irrelevant, two scoring calls plus a threshold decide what is "selected", and only the selection feeds the home page, the daily, weekly and monthly issues and the hot ranking. This site is a funding-information hub for deal sourcing, where missing a funding round is the worst failure, so no model may decide whether a reader can see an item. We keep the model as an annotator (Chinese title and summary, category, sector and round tags, event grouping) and remove its role as a judge.

What changed, all in this site's configuration and a few small switches:
- Every source uses the tier `EXCLUDE_MP`. It has no entry in `industry/selection.ts`, so `selectionThreshold` returns null and no scoring call is made; items go to 全部动态, and the unchanged `browseFloor` does not apply to unscored items.
- `industry/prompts/prefilter.md` always answers PASS. The call is kept (about 0.001 CNY per item) instead of changing core code to skip it.
- The deployment setting `HOME_IS_ALL=true` (read by the web server, passed through `docker-compose.yml`, default off) makes the front page redirect to 全部动态, keeping the filters. That feed is ordered by collection time for new items (the engine's timeline rule) and by the original publication time only for imported or stale ones. It is a runtime setting rather than a site constant because the browser tests exercise the real front page, which stays unchanged when the setting is off.
- `REPORTS.enabled = false` stops the daily, weekly and monthly issues and their missing-issue alerts. They are compiled from selected items only; a "funding daily" will be generated from structured funding rounds (M4) instead.
- `ITEM_COPY.showScore = false`: there are no scores to show.

## Considered options

- **Clear `SELECTION.thresholds`.** Rejected: the daily issue then fails with "nothing judged", `PICK_FLOOR` becomes `Infinity`, and many tests that read the thresholds break.
- **A "select-all" mode that fakes the scores** (threshold 0 skips the model, stores a constant). Rejected after review: a synthetic score object has to satisfy the score contract, passing scores still trigger the more expensive "understand" writing, and it contaminates SelectBench and threshold sweeps. A site-wide admission mode would touch analysis, publication and reports, with the largest upstream divergence.
- **Threshold 0 with real scoring.** Rejected: pays for two score calls per item (about 39% of input tokens) to produce a number nothing uses.

## Consequences

- Noise is shown to readers on purpose: advertorials without investors, repeated old news, rumours. Category, tags and the later `/funding` page, not a model, are how readers narrow things down.
- Event grouping still merges reports of the same occurrence, and 全部动态 lists a merged event once. That is wanted for funding rounds seen in several sources; the other reports stay on the event page.
- An item still needs a title and a summary to enter the pool. If the model fails to write them the item is not shown. A fallback to the source's own title, link and excerpt is a follow-up.
- Items analysed before this change keep their old verdicts (the prompt version is a content hash) and must be re-processed.
- The front page redirect drops the home page's structured data and webmaster-verification tag. Revisit before the site is public.
