# Freeze six event-type categories with a funding-first tie-break

Status: accepted

The engine puts each category `key` into public URLs, RSS feeds, the API and MCP (`/all?category=`, `/feed/category/<key>.xml`), and `PUBLIC_CATEGORIES` cannot keep a merged-away key as an alias. Adding a key later leaves earlier items misfiled, and renaming or removing one breaks subscribers. So we freeze six keys now and treat each key's **meaning**, not only its spelling, as frozen. Sectors (赛道) stay in tags and topic pages, never in categories.

| key | label | what it holds |
|---|---|---|
| `funding` | 融资 | An operating company raising a round (**融资轮次**), including rumours as a separate status |
| `ma-ipo` | 并购与上市 | Acquisitions, IPO milestones (辅导, 受理, 过会, 上市) |
| `fund` | 基金募资 | A fund vehicle raising LP commitments (募资, 首关, 终关) |
| `policy` | 政策 | A government rule or programme, even if it names a target amount |
| `industry` | 产业动态 | Non-capital company and technology milestones: product launches, tape-outs, mass production, contracts, deliveries |
| `opinion` | 观点 | Analysis or forecasts where the author's interpretation is the main contribution (`commentary: true`) |

**Tie-break when an item fits several:** `funding` > `ma-ipo` > `fund` > `policy` > `industry` > `opinion`. A Series B announced together with a product launch is `funding`. The question that separates the capital categories is *who is raising the money*: a company is `funding`, a fund is `fund`.

`industry` (not `tech`) is deliberate: it keeps contracts, mass production and deliveries from being homeless, and the engine already treats a key named `industry` as its fallback section in the daily report.

## Considered options

- **Five keys without `fund`.** Rejected. Fund-raises would sit under `policy` or `funding` until `fund` is added, and LLM classifiers confuse 募资 with 融资, which would corrupt round records. Both Codex and Agy reviewed this and argued for `fund`.
- **Merging `ma-ipo` into `funding`.** Rejected. IPOs and M&A are exits, not primary rounds, and would distort round counts and leaderboards.
- **Sectors as categories.** Rejected. One article often spans sectors, and the sector list will change while keys cannot.

## Consequences

- `fund` may launch as a low-velocity feed if sources under-cover LP and GP news. Accepted as cheaper than the misfiling history.
- The classifier guides in `industry/prompts/structure.md` and the `guide` strings in `taxonomy.ts` must state the tie-break order and the "who is raising the money" rule. Round-level recall must be tested on hand-labelled mixed articles and roundups before these guides are finalised.
- Round extraction must read source text independently of the article's category, because the engine's composite path can link existing facts but cannot create missing rounds. This is a requirement for `modules/funding`. **First release (see ADR-0003): rows are built only from articles the classifier put in `funding`; the same detection also runs on other categories only to count suspected misses; category-independent extraction is deferred to the structured-extraction step.**
