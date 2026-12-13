---
name: threadsradar
description: Autonomous daily topic radar (Maker role) for threadsgate + threadsgate-studio v2.0. Polls human-requested topics from threadsgate's Radar tab (GET /api/agent/radar/requests), reads recent radar scans (GET /api/agent/radar?brand=<id>&limit=5) for deduplication, harvests fresh news signals from the last 7 days (Google News RSS + Web Search grounding + optional Meta /trending_topics inspiration), syncs full-account 30d Threads insights, deduplicates against a brand's content ledger, grounds numbers in deterministic brand calculators/benchmarks, delegates hands-free to threadsgate-studio v2.0 (6/10 Insider Whistleblower copy + Meta Dec 7 2026 CRACK & 3/5-3/4 Curtain-Peek QA + 1-per-archetype 4:5 posters via Full-AI Vision QA and Takumi native chat UI), embeds archetype + math + First-Hour Reply Playbook into reviewer_note, publishes discovered signals to threadsgate's Radar tab, fulfills human draft requests (POST /api/agent/radar/requests/:id/fulfill), and pushes all N (default 3) candidates into threadsgate as one Pick-1-of-N candidate_group so 100% of human interaction happens solely inside threadsgate.
---

# ThreadsRadar — Governed Daily Topic Scout (`Maker` Role, Two-Way Autonomous Loop)

Use this skill whenever an operator or scheduled background automation runs **ThreadsRadar** to execute the complete zero-chat two-way pipeline:

```text
Human "+ Request Draft" in threadsgate Radar Tab (optional priority queue)
   + ThreadsRadar (<=7d news + 30d full-account Insights + calc grounding)
   -> threadsgate-studio v2.0 (6/10 copy + 1-per-archetype 4:5 posters + Meta Dec 7 QA)
   -> threadsgate (/app/ Queue + Radar Tab — SINGLE human surface for review, scheduling, approval & Reply Playbook)
```

## Separation-of-Duties & Platform Red Lines

1. **Maker Only (`AGENT_API_KEY`)**: You can upload sanitized media (`PUT /api/agent/media`), sync full-account insights (`POST /api/agent/insights/sync`), poll pending human draft requests (`GET /api/agent/radar/requests`), read recent radar runs (`GET /api/agent/radar?brand=<id>&limit=5`), fulfill requests (`POST /api/agent/radar/requests/:id/fulfill`), publish radar intelligence (`POST /api/agent/radar/runs`), and submit draft batches (`POST /api/agent/batches`). You can **never** approve, publish, create/cancel human draft requests, or modify active brand policies without human Checker acknowledgement.
2. **Zero Chat Friction**: Never pause to ask the human operator for archetype selection, copy approval, or confirmation during an autonomous Radar run. All human decisions happen inside `threadsgate`'s `/app/` Queue & Radar UI.
3. **Strict 7-Day Freshness Window**: Every automated news hook must carry a verified publication date within `freshness_days` (default **7 days**). Never recycle stale articles as breaking hooks.
4. **Zero Hallucinated Numbers**: Every figure in `1F`, `2F`, or any poster/chat UI must come either from the cited news article or from executing the brand's deterministic calculator/model script. Record both in `reviewer_note`.
5. **Meta Trending ToS Compliance**: If Meta's official `GET /trending_topics` API (`US`/`TW`/`JP`/`BR`/`VN`) is queried with an app token, treat topic keywords strictly as **internal topic inspiration only** — never quote, store, redistribute, or modify trending Threads data.
6. **Zero-Metadata Media (`0% EXIF/XMP/IPTC/C2PA`)**: Every `1080×1350 (4:5)` poster or Takumi chat card must pass `studio_pipeline.py build` pixel/chunk verification (`0` metadata markers, `0 P0 / 0 P1`) before upload.

Required environment variables for live push:
- `THREADSGATE_URL`: base URL of the `threadsgate` Worker
- `THREADSGATE_AGENT_API_KEY` (or `THREADSGATE_AGENT_KEY`): Maker bearer key

---

## Step 1 — Load Brand Config, Policy, Content Ledger, Insights & Pending Human Requests

Read the target brand's files (typically stored in the operator's private repository):
1. `RADAR_CONFIG.json`:
   - `brand_id`, `locale`, `market_gl`, `market_hl`, `freshness_days` (`7`)
   - `candidates_per_run` (default `3`), `runs` (cron slots & target publishing slots)
   - `studio_v2`: `autonomous_mode` (`true`), `hook_intensity` (`"6/10"`), `primary_archetypes` (e.g. `["D", "E", "F"]`), `secondary_archetypes` (e.g. `["A", "C"]`), `chat_platforms`, `hook_2row_max_chars` (`50` CJK / `100` EN), `root_1f_target_chars` (`[240, 360]` CJK / `[340, 460]` EN)
   - `rss_queries`, `calculator_command` (optional deterministic CLI), `landing_pages`, `utm`
2. `BRAND_POLICY.json` (or `AGENTS.md` `threads` block): slots, IANA timezone, `primary_post_max_links`, `reply_link_allowed_domains`, `forbidden_link_domains`, `banned_terms`.
3. `CONTENT_LEDGER.md`: inspect **Retired / Already Published Topics** and active staged queue so no angle or headline is repeated.
4. **Poll Human-Requested Topics FIRST (`GET /api/agent/radar/requests`)**:
   Check whether the human approver tapped **`+ Request Draft`** (or **`+ Custom Topic`**) inside `threadsgate`'s `Radar` tab:
   ```bash
   curl -fsSL "$THREADSGATE_URL/api/agent/radar/requests?brand=<brand_id>&status=PENDING&limit=10" \
     -H "Authorization: Bearer $THREADSGATE_AGENT_API_KEY"
   ```
   **Priority Rule**: Any `PENDING` human request (up to `candidates_per_run`) takes **first priority** among the `N` drafted options for this run, honoring `human_note` (e.g. requested visual archetype or calculator focus) while still grounding all numbers in verified sources and the brand calculator. Fill remaining slots (`N - pending_count`) from fresh RSS/web signals.
5. **Read Recent Radar Scans (`GET /api/agent/radar`)**:
   Fetch recent scans for cross-run topic deduplication alongside `CONTENT_LEDGER.md`:
   ```bash
   curl -fsSL "$THREADSGATE_URL/api/agent/radar?brand=<brand_id>&limit=5" \
     -H "Authorization: Bearer $THREADSGATE_AGENT_API_KEY"
   ```
   > **Endpoint Note**: Read recent radar scans via `GET /api/agent/radar?brand=<brand_id>&limit=5` (do **not** send `GET` to `/api/agent/radar/runs`, which is `POST`-only and returns `404`).
6. **Sync Full-Account 30d Performance (`POST /api/agent/insights/sync`)**:
   ```bash
   curl -fsSL -X POST "$THREADSGATE_URL/api/agent/insights/sync?brand=<brand_id>&days=30" \
     -H "Authorization: Bearer $THREADSGATE_AGENT_API_KEY"
   ```
   *(Falls back gracefully to `GET /api/agent/insights?brand=<brand_id>&days=30` if a brand is not yet connected. 15-minute server throttle prevents redundant Meta calls.)*
   Inspect `summary.top_hooks` (both `threadsgate` and native/phone posts) and `summary.by_topic`: bias hooks toward proven high-reply / high-share structures.

Determine the target `(local_date, slot)` and deterministic identifiers:
- `candidate_group`: `radar-<local_date>-<slot_compact>` (e.g. `radar-2026-12-14-0830`)
- `batch_id`: `radar-<local_date>-<slot_compact>`
- `client_ref` per candidate: `<batch_id>-opt-a`, `<batch_id>-opt-b`, `<batch_id>-opt-c`

---

## Step 2 — Harvest Last-7-Days Signals & Assign 3 Distinct Archetypes

1. **Deterministic RSS Sweep (`<= 7 days`)**:
   ```bash
   python3 <path-to-threadsradar>/scripts/fetch_news_rss.py --config <brand_dir>/RADAR_CONFIG.json --limit 30
   ```
2. **Web Search Verification & Fact Extraction**:
   Select the top 5–6 candidate headlines relevant to the brand's domain (plus verify any `PENDING` human draft requests) and confirm the underlying numbers, dates (`<= 7` days old for automated signals), and named entities via web search (`google_search`). Discard vague opinion pieces with no verifiable figures.
3. **Select `N = 3` Distinct Angles Mapped 1-to-1 to Brand Visual Archetypes**:
   - Place fulfilled human `PENDING` requests first, then fill remaining slots with the strongest fresh news angles.
   - Assign **3 distinct archetypes** from `studio_v2.primary_archetypes` (rotating `secondary_archetypes` across days) across Options A, B, and C so every human 1-tap approval in `threadsgate` also acts as live visual A/B selection.
   - Each angle MUST connect naturally to one of the brand's live landing pages/calculators (`link_clicks` focus) and never overlap with `CONTENT_LEDGER.md` or recent `GET /api/agent/radar` results.
   - Keep 2–3 runner-up verified news signals as `status: "watching"` (without `post_id`) to publish into `Radar` so the human operator can tap **`+ Request Draft`** on any of them for the next run.

---

## Step 3 — Hand Off to `threadsgate-studio v2.0` (Autonomous Creative + Vision QA + Build)

Activate and follow **`threadsgate-studio` v2.0 in Autonomous Mode** (`studio_v2.autonomous_mode: true`):

1. **Compute Exact Tool Numbers**:
   Execute `calculator_command` from `RADAR_CONFIG.json` with explicit inputs derived from each story and capture the exact deterministic outputs.
2. **Draft 6/10 Insider Whistleblower Copy (`1F → 2F`) + `reply_playbook` (Meta Dec 7, 2026 QA)**:
   - **`1F` (`segment 0`)**:
     - Paragraph 1 (**2-Row Hook Gate**): **`<= 50` chars (CJK)** or **`<= 100` chars (EN)** containing a concrete number + sharp emotional/wallet tension.
     - Full `1F` (**3/5–3/4 Curtain-Peek Fill**): **`240–360` chars (CJK)** or **`340–460` chars (EN)** across **3–5 punchy paragraphs** (`\n\n` breaks, every paragraph `<= 220` chars, total `<= 500`), zero Markdown, **zero URLs and zero bare domains** when `primary_post_max_links == 0`, plus 1 genuine perspective line.
   - **`2F` (`segment 1`)**: Standalone value-add reply (`>= 80` chars with a number, never opening with "Source:") + UTM-tagged allowlisted landing-page URL (`?utm_source=threads&utm_medium=social&utm_campaign=threadsradar&utm_content=<client_ref>`) + experience-inviting closing question.
   - **`reply_playbook`**: 2–4 standalone value-add replies (objection / experience / extension) for the first 60 minutes (0 P0 / 0 P1).
   - **`reviewer_note`**: News headline + publisher + `YYYY-MM-DD` + Source URL + exact calculator inputs/outputs. (`studio_pipeline.py build` automatically prepends `[Archetype X · Meta CRACK 100% · Hook ...]` and appends the `First-Hour Reply Playbook` inside the 2,000-char `reviewer_note` limit.)
3. **Produce 1-Per-Archetype `4:5` Visuals (Top-1/3 Peek Composition)**:
   - **Archetype `E` (`conflict-chat`)**: Render pixel-perfect native UI (`whatsapp` / `imessage` / `slack` / `email`) deterministically via Takumi `carousel.slides` (`type: "chat"`). Zero AI typo risk; include anonymized scenario disclaimer.
   - **Archetypes `A, C, D, F, G, H`**: Generate via `generate_image` (`AspectRatio: "3:4"`) enforcing all 5 Prompt Iron Laws from `threadsgate-studio/references/visual-archetypes-6of10.md` (12% safe padding, Top-1/3 Peek cliffhanger, zero background micro-text, `████` redaction bars, no platform names). Inspect EVERY image via `view_file`; auto-regenerate up to 2× on any defect or edge clipping, and attach under `post.poster` (`crop_4x5: true`, `crop_gravity: "center"|"bottom"|"top"`).
4. **Deterministic Build & Zero-Error Verification**:
   Run `studio_pipeline.py build --campaign <campaign.json> --out-dir <build_dir>`. Inspect all final `1080×1350` outputs via `view_file` to verify zero clipped edges, and iterate until **`p0_count == 0`**, **`p1_count == 0`**, **`playbook_p0p1_count == 0`**, and **`reach_advisory_count == 0`**.

---

## Step 4 — Push Candidate Group, Fulfill Draft Requests & Publish Radar Feed

1. Run `studio_pipeline.py push --build-dir <build_dir> --url "$THREADSGATE_URL"`.
2. Confirm `results[]` reports `0` P0 findings, `candidate_group` set on all `3` drafts, and `uploaded_media == 3`. Record each returned `post_id`.
3. **Fulfill Any Human Draft Requests (`POST /api/agent/radar/requests/:id/fulfill`)**:
   For every `PENDING` human request drafted in this batch, link the newly created `post_id`:
   ```bash
   curl -fsSL -X POST "$THREADSGATE_URL/api/agent/radar/requests/<request_id>/fulfill" \
     -H "Authorization: Bearer $THREADSGATE_AGENT_API_KEY" \
     -H "Content-Type: application/json" \
     -d '{"post_id":"<post_id_from_batch>"}'
   ```
4. **Publish Discovered Topics to the `Radar` Header Tab (`POST /api/agent/radar/runs`)**:
   Send the full list of scored signals (the `3` drafted winners linked via `post_id` + `candidate_group`, plus `2–3` runner-up `watching` signals with `post_id: null` so the human can tap `+ Request Draft`, plus any `skipped_dup` items):
   ```bash
   curl -fsSL -X POST "$THREADSGATE_URL/api/agent/radar/runs" \
     -H "Authorization: Bearer $THREADSGATE_AGENT_API_KEY" \
     -H "Content-Type: application/json" \
     -d '{
       "brand_id": "<brand_id>",
       "market": "<market_gl>",
       "summary": "Scanned N signals (<=7d); drafted 3 Pick-1-of-3 options (Archetypes D/E/F) + 2 watching signals.",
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
           "reason": "Option A [Archetype D] in Queue · grounded in brand calculator",
           "post_id": "<post_id_from_batch>",
           "candidate_group": "<candidate_group>"
         }
       ]
     }'
   ```
5. Output a concise mobile-ready summary with direct links to `${THREADSGATE_URL}/app/?brand=<brand_id>` (`Queue`) and `${THREADSGATE_URL}/app/?brand=<brand_id>&tab=radar` (`Radar`).
