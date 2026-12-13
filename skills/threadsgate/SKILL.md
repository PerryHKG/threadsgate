---
name: threadsgate
description: Submit governed Threads drafts, 1F->2F reply chains, and zero-metadata images/carousels to a self-hosted threadsgate instance via /api/agent/* without holding publish or approval credentials. Compatible with Google Antigravity, Claude Code, Cursor, and Codex.
---

# threadsgate Agent Skill (Maker Role)

Use this skill whenever an operator asks you to draft, stage, or update Threads posts in a **threadsgate** instance.

## Separation-of-Duties Contract

You act strictly as the **Maker** (`Authorization: Bearer $THREADSGATE_AGENT_KEY`):
- **Allowed**: sanitize local images, upload content-addressed media (`PUT /api/agent/media`), propose brand policy snapshots, submit draft batches (`POST /api/agent/batches`), edit `DRAFT` posts (`PATCH /api/agent/posts/:id`), and read 30-day post performance (`GET /api/agent/insights?brand=<id>&days=30` or throttled `POST /api/agent/insights/sync?brand=<id>`).
- **Forbidden by server**: you cannot approve, revoke, reopen, connect OAuth accounts, or promote policy changes. A human **Checker** reviews the rendered mobile layout in `/app/` and signs the exact `content_sha256`.

Required environment variables:
- `THREADSGATE_URL`: base URL of the Worker (e.g. `https://threadsgate.<subdomain>.workers.dev`)
- `THREADSGATE_AGENT_KEY`: bearer secret matching the Worker's `AGENT_API_KEY`

---

## Step 1 — Pre-Flight Content & Formatting Rules

Before submitting any post, verify every segment against the brand's `threads` policy object:
1. **Character budget**: `<= 500` characters per segment (ASCII & CJK count as 1 per code point; emoji count as UTF-8 byte length per Meta's specification).
2. **Plain text only**: never emit Markdown bold/headers (`**title**`, `###`), escaped dollars (`\$`), trailing spaces, or `3+` consecutive blank lines. Threads renders raw characters literally.
3. **Link placement**:
   - Notice that bare domains (`acme.example.com`, `@acme.example.com`) are parsed as links.
   - When `primary_post_max_links: 0`, keep `1F` (segment `0`) 100% link-free and place the destination URL in `2F` (segment `1`) using an allowlisted domain (`reply_link_allowed_domains`).
4. **Topic tags**: `topic_tag` may not contain `.` or `&` (`1–50` characters).
5. **No unfilled placeholders**: remove any `[TODO]`, `{{var}}`, or bracketed template markers.

---

## Step 2 — Sanitize & Upload Media (0% EXIF / XMP / IPTC / C2PA)

`threadsgate` rejects any PNG, JPEG, or WebP carrying EXIF, XMP, IPTC, ICC (`APP2`), or C2PA (`APP11` / JUMBF) metadata markers (`HTTP 422 MEDIA_METADATA`).

1. Strip all metadata (or rebuild at `<= 1080px` mobile screen-cap geometry with `--screencap`):
   ```bash
   python3 scripts/strip_exif.py --screencap ./slides/
   ```
2. Upload each clean file as raw bytes and record its returned `{ sha256, ext }`:
   ```bash
   curl -fsSL -X PUT "$THREADSGATE_URL/api/agent/media" \
     -H "Authorization: Bearer $THREADSGATE_AGENT_KEY" \
     -H "Content-Type: image/jpeg" \
     --data-binary "@./slides/slide-01.jpg"
   ```

---

## Step 3 — Submit an Idempotent Draft Batch

`POST /api/agent/batches` is idempotent on `(brand_id, batch_id, client_ref)`. All `slot` values must match one of the `HH:MM` entries in `policy.slots` (evaluated in `policy.timezone`) and lie in the future.

```bash
curl -fsSL -X POST "$THREADSGATE_URL/api/agent/batches" \
  -H "Authorization: Bearer $THREADSGATE_AGENT_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "batch_id": "2026-W51",
    "policy": {
      "brand_id": "acme",
      "display_name": "Acme Pay",
      "timezone": "Europe/London",
      "slots": ["08:30", "12:30", "18:30"],
      "max_posts_per_day": 3,
      "primary_post_max_links": 0,
      "reply_link_allowed_domains": ["acmepay.example.com"],
      "forbidden_link_domains": ["pages.dev", "workers.dev"],
      "banned_terms": ["guaranteed yield"],
      "require_ai_label": false
    },
    "posts": [
      {
        "client_ref": "mon-am-fx-a",
        "candidate_group": "radar-2026-12-14-0830",
        "reviewer_note": "Source: Q4 FX Spread Benchmark (2026-12-11) · Inputs: EUR 250k B2B payout",
        "local_date": "2026-12-14",
        "slot": "08:30",
        "topic_tag": "FintechOps",
        "is_made_with_ai": false,
        "segments": [
          {
            "text": "Three FX spread leaks to check before closing Q4 books.\n\n1. Weekend auto-conversion\n2. Unhedged 45-day supplier invoices\n3. Double correspondent wire hops",
            "media": [
              {
                "sha256": "<64-hex-sha256-from-step-2>",
                "ext": "jpg",
                "alt_text": "Q4 FX spread audit breakdown"
              }
            ]
          },
          {
            "text": "10-point treasury FX audit worksheet: https://acmepay.example.com/fx-audit"
          }
        ]
      }
    ]
  }'
```

---

## Step 4 — Verify Lint & Hand Off Review Link

1. Inspect each item in the response `results[]`:
   - Ensure `lint` contains **zero** `P0` findings (and clean up any `P1` formatting warnings via `PATCH /api/agent/posts/:id` before bothering the human reviewer).
2. Hand the human Checker a direct deep link to their brand queue:
   - `${THREADSGATE_URL}/app/?brand=<brand_id>`
