# ThreadsRadar — Scheduled Cloud Automation Template

ThreadsRadar runs headless as a **Maker** agent on a recurring schedule (e.g. **Google Antigravity Cloud Automations** via `/automation`, GitHub Actions cron, or a standalone Worker cron). Because `threadsgate` enforces physical Maker-Checker separation, unattended runs only hold `AGENT_API_KEY` — they can stage candidate drafts and zero-metadata cards, while a human Checker picks 1 of N in `/app/`.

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
  "threadsgate_url": "https://threadsgate.example.workers.dev",
  "runs": [
    { "run_local": "07:00", "target_slot": "21:30", "day_offset": 0, "label": "US Morning Commute (08:30 ET)" },
    { "run_local": "18:00", "target_slot": "07:30", "day_offset": 1, "label": "US Evening Commute (18:30 ET)" }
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
Activate the `threadsradar` skill. Read `<private-repo>/projects/<brand>/RADAR_CONFIG.json`, `BRAND_POLICY.json`, and `CONTENT_LEDGER.md`.
1. Determine the next target (local_date, slot) from RADAR_CONFIG.json based on the current wall-clock time.
2. Harvest US industry news strictly published within the last 7 days via `fetch_news_rss.py` and web search verification; discard stale items (>7 days) and any angle already listed in `CONTENT_LEDGER.md`.
3. Select 3 distinct, click-converting angles tied directly to our live calculator/tools, run the deterministic calculator script for exact numbers, and render 3 zero-metadata 1080x1350 (4:5) data cards + plain-text 1F/2F chains (0 P0, 0 P1 lint findings) with UTM-attributed 2F links and full `reviewer_note` source citations.
4. Push all 3 options into threadsgate under one shared `candidate_group` (`radar-<local_date>-<slot>`) using `$THREADSGATE_AGENT_API_KEY`, then output a 5-line summary with the `/app/?brand=<brand_id>` review link.
```
