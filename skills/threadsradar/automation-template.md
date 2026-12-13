# ThreadsRadar × `threadsgate-studio v2.0` — Scheduled Cloud Automation Template

ThreadsRadar runs headless as a **Maker** agent on a recurring schedule (e.g. **Google Antigravity Cloud Automations** via `/automation`, GitHub Actions cron, or a standalone Worker cron). Because `threadsgate` enforces physical Maker-Checker separation, unattended runs only hold `AGENT_API_KEY`:
- **Upstream (`ThreadsRadar`)**: harvests `<= 7d` domain news, deduplicates against `CONTENT_LEDGER.md`, and runs deterministic brand calculators.
- **Midstream (`threadsgate-studio v2.0`)**: crafts 6/10 Insider Whistleblower copy (passing Meta Dec 7, 2026 CRACK + 2-Row Hook + 3/5–3/4 Curtain-Peek QA), produces 3 distinct high-CTR `4:5` visual archetypes (`D / E / F` or brand-configured roster via Full-AI Vision QA + Takumi native chat UI), scrubs 100% EXIF/C2PA, and packs Archetype + math + First-Hour Reply Playbook into `reviewer_note`.
- **Downstream (`threadsgate`)**: the **single human control surface** where the operator reviews side-by-side Pick-1-of-3 candidates, tweaks schedule time if desired, taps Approve / Publish Now (auto-revoking siblings), and copies the First-Hour Reply Playbook directly from `reviewer_note`.

## 1. Prerequisites

1. Deploy `threadsgate` with migration [`0003_candidate_group.sql`](../../migrations/0003_candidate_group.sql) applied (`npm run db:migrate:remote`).
2. Save `THREADSGATE_AGENT_API_KEY` as a project secret/credential scoped to your `threadsgate` Worker host.
3. Store your brand's `RADAR_CONFIG.json`, `BRAND_POLICY.json`, and `CONTENT_LEDGER.md` in a connected repository (keep brand-specific strategy private if `threadsgate` is forked publicly).

Example `RADAR_CONFIG.json`:

```json
{
  "brand_id": "acme",
  "locale": "en-US",
  "market_gl": "US",
  "market_hl": "en-US",
  "freshness_days": 7,
  "candidates_per_run": 3,
  "studio_v2": {
    "autonomous_mode": true,
    "hook_intensity": "6/10",
    "primary_archetypes": ["D", "E", "F"],
    "secondary_archetypes": ["A", "C"],
    "chat_platforms": ["email", "slack"],
    "confirm_archetypes_before_batch": false,
    "hook_2row_max_chars": 100,
    "root_1f_target_chars": [340, 460]
  },
  "threadsgate_url": "https://threadsgate.example.workers.dev",
  "runs": [
    { "run_local": "07:00", "target_slot": "21:30", "day_offset": 0, "label": "US Morning Commute (08:30 ET)" },
    { "run_local": "18:00", "target_slot": "08:30", "day_offset": 1, "label": "US Evening Commute (19:30 ET)" }
  ],
  "rss_queries": [
    "B2B cross-border payments FX spread",
    "SEPA Instant corporate treasury settlement",
    "FedNow corporate cash management"
  ],
  "landing_pages": [
    { "url": "https://acmepay.example.com/fx-audit", "use_when": "FX spread or correspondent fee leak" },
    { "url": "https://acmepay.example.com/spread-check", "use_when": "Mid-market rate benchmark" }
  ],
  "utm": {
    "utm_source": "threads",
    "utm_medium": "social",
    "utm_campaign": "threadsradar"
  }
}
```

## 2. Antigravity `/automation` Setup

In an Antigravity project with your repositories attached, run:

```text
/automation
```

- **Schedule (twice daily in your local timezone)**:
  `CRON_TZ=Asia/Hong_Kong 0 7,18 * * *` *(customizable to any IANA timezone and cadence ≥ 1×/day)*
- **Self-contained prompt**:

```text
Activate the `threadsradar` and `threadsgate-studio` skills in autonomous mode (zero chat confirmations). Read `<private-repo>/projects/<brand>/RADAR_CONFIG.json`, `BRAND_POLICY.json`, and `CONTENT_LEDGER.md`.
1. Determine the next target (local_date, slot) from RADAR_CONFIG.json based on the current wall-clock time; poll pending human draft requests via `GET <threadsgate_url>/api/agent/radar/requests?brand=<brand>&status=PENDING` (`$THREADSGATE_AGENT_API_KEY`); read recent scans via `GET <threadsgate_url>/api/agent/radar?brand=<brand>&limit=5` (never `GET /api/agent/radar/runs`, which is `POST`-only); and sync 30d Threads performance via `POST <threadsgate_url>/api/agent/insights/sync?brand=<brand>&days=30`.
2. Harvest industry news strictly published within the last 7 days via `fetch_news_rss.py` and web search verification; discard stale items (>7 days) and any angle already listed in `CONTENT_LEDGER.md` or recent `GET /api/agent/radar` results.
3. Select 3 distinct click-converting angles tied directly to our live calculator/tools (prioritizing any `PENDING` human request first, and keeping 2–3 runner-up signals as `watching`), compute exact numbers using our deterministic calculator CLI, and assign 3 distinct visual archetypes from `studio_v2.primary_archetypes` (e.g. D, E, F) across Options A/B/C.
4. Draft 6/10 Insider Whistleblower copy passing Meta Dec 7, 2026 CRACK + 2-Row Hook (<=50 CJK / <=100 EN) + 3/5–3/4 Curtain-Peek 1F fill + standalone UTM-tagged 2F + 2–4 First-Hour Reply Playbook entries. Generate Full-AI 4:5 posters (with Vision QA verification via `view_file`) for non-chat archetypes and pixel-perfect Takumi native UI (`type: "chat"`) for Archetype E.
5. Run `studio_pipeline.py build` (0 P0, 0 P1, 100% Reach Scorecard, 0% EXIF/C2PA, auto-embedding Archetype + source math + First-Hour Reply Playbook into `reviewer_note`) and `studio_pipeline.py push` under one shared `candidate_group` (`radar-<local_date>-<slot>`), fulfill any drafted requests via `POST /api/agent/radar/requests/:id/fulfill`, publish the run via `POST /api/agent/radar/runs`, then output a 5-line summary with `<threadsgate_url>/app/?brand=<brand>`.
```
