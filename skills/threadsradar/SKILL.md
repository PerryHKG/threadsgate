---
name: threadsradar
description: Autonomous daily topic radar (Maker role) for threadsgate. Harvests fresh news signals from the last 7 days (Google News RSS + Web Search grounding + optional Meta /trending_topics inspiration), deduplicates against a brand's content ledger, grounds numbers in deterministic brand calculators/benchmarks, generates N (default 3) candidate 1F/2F Threads drafts with zero-metadata 4:5 editorial data cards and UTM attribution, and pushes them into threadsgate as one Pick-1-of-N candidate_group for 1-tap human sign-off.
---

# ThreadsRadar — Governed Daily Topic Scout (`Maker` Role)

Use this skill whenever an operator or scheduled background automation runs **ThreadsRadar** to turn the last 7 days of domain news into a **Pick-1-of-N** candidate batch inside **threadsgate**.

## Separation-of-Duties & Platform Red Lines

1. **Maker Only (`AGENT_API_KEY`)**: You can upload sanitized media (`PUT /api/agent/media`) and submit draft batches (`POST /api/agent/batches`). You can **never** approve, publish, or modify active brand policies without human Checker acknowledgement.
2. **Strict 7-Day Freshness Window**: Every news hook must carry a verified publication date within `freshness_days` (default **7 days**). Never recycle stale articles as breaking hooks.
3. **Zero Hallucinated Numbers**: Every figure in `1F`, `2F`, or the data card must come either from the cited news article or from executing the brand's deterministic calculator/model script. Record both in `reviewer_note`.
4. **Meta Trending ToS Compliance**: If Meta's official `GET /trending_topics` API (`US`/`TW`/`JP`/`BR`/`VN`) is queried with an app token, treat topic keywords strictly as **internal topic inspiration only** — never quote, store, redistribute, or modify trending Threads data.
5. **Zero-Metadata Media (`0% EXIF/XMP/IPTC/C2PA`)**: Every generated `4:5` (`1080×1350`) card image must pass `threadsgate` chunk/marker verification before upload.

Required environment variables for live push:
- `THREADSGATE_URL`: base URL of the `threadsgate` Worker
- `THREADSGATE_AGENT_API_KEY` (or `THREADSGATE_AGENT_KEY`): Maker bearer key

---

## Step 1 — Load Brand Radar Config, Policy, Content Ledger & Recent Insights

Read the target brand's radar files (typically stored in the operator's private repository):
1. `RADAR_CONFIG.json`:
   - `brand_id`, `locale`, `market_gl` (e.g. `"US"`), `market_hl` (e.g. `"en-US"`), `freshness_days` (`7`)
   - `candidates_per_run` (default `3`), `schedule_runs` (e.g. `07:00` → slot `21:30`, `18:00` → next-day slot `07:30`)
   - `rss_queries`, `search_focus`, `calculator_command` (optional deterministic CLI), `landing_pages`, `utm_campaign` (`"threadsradar"`)
2. `BRAND_POLICY.json` (or `AGENTS.md` `threads` block): slots, IANA timezone, `primary_post_max_links`, `reply_link_allowed_domains`, `forbidden_link_domains`, `banned_terms`.
3. `CONTENT_LEDGER.md`: inspect **Retired / Already Published Topics** and recent active batches so no angle or headline is repeated.
4. **Live Performance Feedback (`GET /api/agent/insights` or throttled `POST /api/agent/insights/sync`)**:
   Query recent 30-day official Threads performance from `threadsgate` before drafting:
   ```bash
   curl -fsSL -X POST "$THREADSGATE_URL/api/agent/insights/sync?brand=<brand_id>&days=30" \
     -H "Authorization: Bearer $THREADSGATE_AGENT_API_KEY"
   ```
   *(Falls back gracefully to `GET /api/agent/insights?brand=<brand_id>&days=30` if a brand is not yet connected. 15-minute server throttle prevents redundant Meta calls.)*
   Inspect `summary.top_hooks` and `summary.by_topic`: double down on the hook structures and topic tags generating the highest replies/reposts/shares per view while avoiding patterns that stalled.

Determine the target `(local_date, slot)` and deterministic identifiers:
- `candidate_group`: `radar-<local_date>-<slot_compact>` (e.g. `radar-2026-12-14-0830`)
- `batch_id`: `radar-<local_date>-<slot_compact>`
- `client_ref` per candidate: `<batch_id>-opt-a`, `<batch_id>-opt-b`, `<batch_id>-opt-c`

---

## Step 2 — Harvest Last-7-Days Signals

1. **Deterministic RSS Sweep (`<= 7 days`)**:
   Run `fetch_news_rss.py` bundled with this skill:
   ```bash
   python3 <path-to-threadsradar>/scripts/fetch_news_rss.py --config <brand_dir>/RADAR_CONFIG.json --limit 30
   ```
2. **Web Search Verification & Fact Extraction**:
   Select the top 5–6 candidate headlines relevant to the brand's domain and verify the underlying numbers, dates (`<= 7` days old), and named entities via web search (`google_search`). Discard vague opinion pieces with no concrete numbers or verifiable facts.
3. **Candidate Selection (`N = 3` Distinct Angles)**:
   Pick `3` distinct stories (or `3` distinct angles across top stories) that:
   - Connect naturally to one of the brand's live tools/landing pages (optimizing **qualified link clicks**, not off-topic viral fluff).
   - Do not overlap with `CONTENT_LEDGER.md`.
   - Span complementary hook archetypes:
     - **Option A — Data Anomaly / Dollar Delta**
     - **Option B — Contrarian Industry Breakdown**
     - **Option C — Actionable Benchmark / Checklist**

---

## Step 3 — Compute Exact Tool Numbers & Render `4:5` Data Cards

1. **Run the Brand's Deterministic Calculator** (when configured in `RADAR_CONFIG.json`):
   Execute the calculator CLI with explicit inputs derived from each news story (e.g. compensation package, FX invoice amount, fee tier) and capture the exact output numbers.
2. **Draft `1F → 2F` & `reviewer_note` for Each Option (`A`, `B`, `C`)**:
   - `1F` (`segment 0`): Plain text only (zero Markdown `**`/`#`/`\$`), `<= 500` Meta-weighted chars, paragraphs `<= 220` chars separated by `\n\n`, **zero URLs and zero bare domains** when `primary_post_max_links == 0`, plus `1` attached `4:5` (`1080×1350`) editorial data card image with descriptive `alt_text`.
   - `2F` (`segment 1`): Standalone takeaway adding an extra data point + the allowlisted landing-page URL tagged with UTM parameters:
     `?utm_source=threads&utm_medium=social&utm_campaign=threadsradar&utm_content=<client_ref>`
   - `topic_tag`: High-liquidity native-language tag (`1–50` chars, no `.` or `&`).
   - `candidate_group`: Shared across all `3` options so approving `1` in `threadsgate` automatically revokes the other `2` (`post.sibling_revoked`).
   - `reviewer_note`: Concise human verification brief (never published to Threads):
     `Option <A|B|C> · News: <Headline> (<Publisher>, <YYYY-MM-DD>) · <Source URL> · Calc inputs: <inputs> -> <headline output>`
3. **Render & Scrub Data Cards**:
   - If `threadsgate-studio` (`studio_pipeline.py`) is installed, write a 3-post `campaign.json` (1 slide per post under `carousel.slides`) and run `studio_pipeline.py build` — it renders `1080×1350` cards via Takumi, strips all non-allowlisted PNG chunks (`0% EXIF/C2PA`), and runs exact `threadsgate` P0/P1 lint.
   - Otherwise, render clean PNG/JPEG cards and run `python3 scripts/strip_exif.py` before upload, verifying zero P0/P1 findings.

---

## Step 4 — Push Candidate Group & Radar Intelligence Feed to `threadsgate`

1. Upload each sanitized card (`PUT /api/agent/media`) and submit the batch (`POST /api/agent/batches`) — or run `studio_pipeline.py push --build-dir <out_dir> --url "$THREADSGATE_URL"`.
2. Confirm `results[]` reports `0` P0 findings and `candidate_group` set on all `3` drafts.
3. **Publish Discovered Topics to the `Radar` Header Tab (`POST /api/agent/radar/runs`)**:
   Send the full list of scored signals (the `3` drafted winners linked via `post_id` + `candidate_group`, plus top skipped/watching signals with `reason`) so the human reviewer can inspect ThreadsRadar's findings directly inside `threadsgate`:
   ```bash
   curl -fsSL -X POST "$THREADSGATE_URL/api/agent/radar/runs" \
     -H "Authorization: Bearer $THREADSGATE_AGENT_API_KEY" \
     -H "Content-Type: application/json" \
     -d '{
       "brand_id": "<brand_id>",
       "market": "<market_gl>",
       "summary": "Scanned N signals (<=7d); drafted 3 Pick-1-of-3 options.",
       "candidate_group": "<candidate_group>",
       "topics": [
         {
           "title": "<headline>",
           "angle": "<one-line hook + calculator delta>",
           "market": "<market_gl>",
           "source_name": "<publisher>",
           "source_url": "<https://...>",
           "published_at": "<YYYY-MM-DD>",
           "heat_score": 92,
           "status": "drafted",
           "reason": "Option A in Queue · grounded in brand calculator",
           "post_id": "<post_id_from_batch>",
           "candidate_group": "<candidate_group>"
         }
       ]
     }'
   ```
4. Keep the run output concise (built for 30-second mobile review):
   - Target slot (brand timezone + US/UK equivalent) & `candidate_group`
   - One bullet per option (`Option A`, `Option B`, `Option C`): news hook (`YYYY-MM-DD`), headline metric, and target UTM landing page
   - Direct review links: `${THREADSGATE_URL}/app/?brand=<brand_id>` (`Queue`) and `${THREADSGATE_URL}/app/?brand=<brand_id>&tab=radar` (`Radar`)
