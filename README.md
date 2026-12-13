# threadsgate

**Governed Control Tower for Meta Threads.** An AI agent discovers topics and drafts posts, a human approves the exact rendered bytes on mobile or desktop, an edge scheduler publishes those exact bytes and reconciles them byte-for-byte against live Threads—then full-account engagement and website conversion data feed back into the next drafting cycle.

[![CI](https://github.com/PerryHKG/threadsgate/actions/workflows/ci.yml/badge.svg)](https://github.com/PerryHKG/threadsgate/actions/workflows/ci.yml)
[![Release](https://img.shields.io/badge/release-v1.4.0-181614)](https://github.com/PerryHKG/threadsgate/releases/tag/v1.4.0)
[![License: MIT](https://img.shields.io/badge/license-MIT-2563eb)](LICENSE)
[![Runtime: Cloudflare Workers](https://img.shields.io/badge/runtime-Cloudflare_Workers_+_D1_+_R2-f38020)](wrangler.jsonc)
[![API: Official Threads Graph API](https://img.shields.io/badge/API-graph.threads.com-16a34a)](https://developers.facebook.com/docs/threads)

**[Try the Live Interactive Control Tower Demo →](https://threadsgate.perryhkg.workers.dev/demo/)** *(zero login · runs the real SHA-256 hash engine, deterministic linter, Two-Way Radar `+ Request Draft` flow, and Full-Account Analytics in your browser)*

![threadsgate v1.3.0 Queue simulator showing Control Tower tab switcher, multi-brand selector, pending Maker policy diff gate, 390px Threads preview, and SHA-256 hash-locked Approve & Publish Now bar](docs/images/simulator-hero.png)

---

## Why

AI coding and writing agents can draft a week of Threads posts in thirty seconds, yet operators running real accounts hit two bad choices at the last mile:

1. **Manual phone copy-paste drudgery:** copying drafts into a phone every morning, fixing Markdown leaks (`**bold**`, `\$`) that Threads prints literally, re-spacing paragraphs that collapse on mobile, manually screen-capping images to strip generator metadata, and guessing which posts actually drive site clicks.
2. **Unchecked "auto-post" agents:** handing an MCP server or cron script direct publish credentials—a separation-of-duties failure where one hallucinated claim, broken placeholder (`[TODO]`), or unapproved link goes live under your brand.

**threadsgate treats every AI-drafted post like a bank payment instruction.** A **Maker** (your AI agent or PR contributor workflow) prepares drafts and clean media; a **Checker** (a human verified via Cloudflare Access) inspects a faithful `390px` Threads preview and signs off on a `SHA-256` content hash; the **Publisher** re-verifies that hash before calling `graph.threads.com`, and reconciles the live post text afterward.

| Capability | Raw MCP / Auto-Post Scripts | VPS Social Schedulers | **threadsgate (`v1.4.0`)** |
| :--- | :--- | :--- | :--- |
| **Separation of duties** | Agent holds publish token | Shared admin session | **Physical Maker (`AGENT_API_KEY`) vs. Checker (Cloudflare Access JWT) split** |
| **Approval binding** | None or boolean flag | Boolean database flag | **Hash-locked (`content_sha256`); editing 1 byte voids approval** |
| **Rulebook protection** | Prompt-only | Admin settings | **Agent policy proposals stay `pending` until human accepts field-by-field diff** |
| **Post-publish verification** | Fire-and-forget | HTTP `200` check only | **Byte-for-byte read-back reconciliation (`PUBLISHED` vs. `RECONCILE_MISMATCH`)** |
| **Two-way agent steering** | Manual chat prompts | N/A | **`Radar` tab with `+ Request Draft` & `+ Custom Topic` priority queue for upstream agents** |
| **Full-account & site funnel** | Separate spreadsheets | Managed posts only | **Tracks both managed & native phone posts alongside 4-step website UTM/payment funnel** |
| **Media metadata gate** | Uploads raw files | Uploads raw files | **Rejects EXIF/XMP/IPTC/ICC/C2PA (`422`); built-in 1-tap Screen-Cap Re-baker** |
| **Infrastructure** | Local CLI / cron | VPS + Docker + Postgres/Redis | **Zero-VPS Cloudflare Workers + D1 + R2 (runs inside free/low-cost edge tier)** |

---

## Control Tower Views (`Queue | Radar | Analytics`)

### 1. Two-Way `Radar` Tab — Steer Your Upstream AI Agent in One Tap

Upstream discovery skills such as [`ThreadsRadar`](skills/threadsradar/SKILL.md) publish every daily scan (heat scores, source links, drafted winners, runner-up `watching` signals, and dedup reasons) directly into the **`Radar`** tab. Spot a runner-up angle you want turned into a post—or have a breaking topic of your own? Tap **`+ Request Draft`** (with an optional angle/visual note) or **`+ Custom Topic`**; your upstream agent automatically polls `GET /api/agent/radar/requests`, prioritizes your queue on its next run, and links the resulting draft back via `POST /api/agent/radar/requests/:id/fulfill`.

![threadsgate v1.3.0 Radar tab showing Requested for Studio pending human queue, heat-scored topic intelligence cards, source links, and Open draft in Queue navigation](docs/images/radar-two-way.png)

### 2. Full-Account `Analytics` Tab — Threads Reach Meets Website Conversions

Most schedulers go blind whenever you post natively from your phone. `threadsgate` syncs your **entire Threads account** (`GET /{user_id}/threads` + `GET /{media_id}/insights` + `GET /{user_id}/threads_insights`) into an isolated `account_posts` table—separating `via threadsgate` from `Native / Phone` posts so your Maker-Checker approval ledger stays audit-pure—and pairs it with a **brand-agnostic 4-step website funnel** (`Page Visits → Tool/Calc Runs → Payment Sheet Opens → Payment Click Attempts`) via agent push or an SSRF-hardened, AES-GCM-encrypted HTTPS pull connector.

![threadsgate v1.3.0 Analytics tab showing full-account 30d Threads performance across native and managed posts alongside a 4-step website traffic and payment conversion funnel](docs/images/analytics-control-tower.png)

---

## Key Features (`v1.4.0`)

- **Multi-Brand Top-Left Switcher:** manage 1–N Threads accounts from one deployment (`GET /api/human/brands/list`). Switch brands in one tap with live OAuth status, draft/scheduled badges, and isolated per-brand policy cartridges—all connected through a single Meta App.
- **PR Team Google Doc -> `DRAFT` Importer (`v1.4.0`):** export collaborative Google Docs or local Markdown via [`scripts/import_gdoc.py`](scripts/import_gdoc.py) using [`docs/templates/pr-batch-template.md`](docs/templates/pr-batch-template.md). Automatically unwraps Google Docs escapes (`\$`, `\_`), `google.com/url?q=` redirects, Drive image links, and embedded base64 images; scrubs 100% of EXIF/XMP/IPTC/C2PA metadata via `strip_exif.py`; blocks P0 violations (`[TODO]`, banned terms, `1F` link leaks, off-policy slots) before any network call; and submits strictly as `DRAFT`.
- **Faithful `390px` Threads Simulator + Full-Screen Lightbox:** renders `pre-wrap` whitespace, `15/21px` typography, `1F → 2F` reply chains, topic tags, and `4:5` carousels in light or dark mode. Tap any photo or carousel slide to inspect it in a mobile full-screen lightbox (`object-fit: contain`) with touch swipe and keyboard navigation.
- **Pick-1-of-N Candidate Groups & Stale-Draft Auto-Collapse:** upstream radars submit `N` competing options for the same slot under a shared `candidate_group` (each carrying a non-published `reviewer_note` with news citations, math inputs, and First-Hour Reply Playbooks). Approving or publishing one option atomically revokes remaining `DRAFT` siblings (`post.sibling_revoked`), and unreviewed drafts `> 2h` past their slot collapse out of the active queue.
- **Human-Only `Publish Now` with Live Progress & Persistent Verification Banner:** release a clean `DRAFT` or `APPROVED` post immediately through the exact same `publishOne` hash-lock and reconciliation gates as the cron, with a live elapsed timer (`Publishing… 12s`) and a persistent green confirmation banner linking directly to the live `1F` / `2F` Threads posts.
- **Two-Way Human→Agent Draft Queue (`v1.3.0`):** humans queue `+ Request Draft` or `+ Custom Topic` items in D1 (`0006_radar_draft_requests.sql`) with strict Maker-Checker separation (agents can only poll `PENDING` requests and mark them `FULFILLED` against a verified same-brand `post_id`; only humans can create or cancel requests).
- **Full-Account Insights & Brand-Agnostic Website Funnel (`v1.2.0`):** tracks 30-day followers, views, likes, replies, reposts, shares, and link clicks across both managed and native phone posts, exports ranked Top Hooks (`GET /api/agent/insights`) so upstream agents continuously learn from real engagement, and attributes post UTMs to website landing pages and payment click attempts.
- **Zero-Metadata Media Gate & 1-Tap Screen-Cap Re-baker:** uploads carrying EXIF, XMP, IPTC, Display-P3 `APP2` ICC profiles, or C2PA (`APP11` / JUMBF) provenance chunks are rejected at ingest (`422`). Reviewers can re-bake any slide in-browser (`📱 Screen-Cap Bake` / `stripJpegMetadataSegments()`) or batch-sanitize upstream via `python3 scripts/strip_exif.py --screencap`.
- **Cross-Timezone Schedule Picker & Shared Deterministic Linter:** reschedule in the brand's IANA timezone alongside live **London (`LDN`)** and **New York (`NYC`)** clocks; character counting (ASCII/CJK = 1 per code point, emoji = UTF-8 byte length) and P0/P1 rules run identically in browser and Worker (`src/core`).
- **Drop-In Agent Skills (`threadsgate` + `ThreadsRadar` + `GDoc Import`):** includes [`skills/threadsgate/SKILL.md`](skills/threadsgate/SKILL.md) (batch drafting), [`skills/threadsradar/SKILL.md`](skills/threadsradar/SKILL.md) (autonomous daily topic radar + human request polling), and [`skills/threadsgate-gdoc-import/SKILL.md`](skills/threadsgate-gdoc-import/SKILL.md) (PR team Google Doc import).

---

## Architecture & Governance Controls

```mermaid
flowchart LR
  R["ThreadsRadar & Studio (Maker)"] -- "Poll /radar/requests · GET /insights" --> W["threadsgate Worker"]
  R -- "PUT /media · POST /batches · POST /radar/runs" --> W
  H["Human Approver (Checker)"] -- "Cloudflare Access JWT: Queue / + Request Draft / Publish Now" --> W
  W --> D[("D1: brands, posts, audit_log, account_posts, radar_*, web_analytics")]
  W --> M[("R2: content-addressed media")]
  C["Cron: 5m publish + daily token/insights sync"] --> W
  W -- "Official Graph API (publish + read-back + full-account insights)" --> T["graph.threads.com"]
  T -- "Fetches clean 0%-EXIF images" --> E["/media/sha256.ext"]
  E --> M
  S["Brand Website (HTTPS Pull / Agent Push)"] -- "Zero-PII UTM & conversion funnel" --> W
```

### Post Lifecycle

```mermaid
stateDiagram-v2
  [*] --> DRAFT: agent submits batch
  DRAFT --> DRAFT: edit or reschedule (agent or human)
  DRAFT --> APPROVED: human signs exact content_sha256
  APPROVED --> DRAFT: any edit or schedule change voids approval
  APPROVED --> REVOKED: human revokes
  APPROVED --> PUBLISHING: cron claims (compare-and-set)
  APPROVED --> APPROVED: human publish now (slot moved to now, same claim)
  DRAFT --> APPROVED: human publish now (clean lint, hash-bound approval)
  PUBLISHING --> APPROVED: transient 5xx/429, resumable retry
  PUBLISHING --> PUBLISHED: all segments read back byte-identical
  PUBLISHING --> RECONCILE_MISMATCH: live Threads text differs from approved bytes
  PUBLISHING --> FAILED: integrity, drift, daily cap, or fatal API error
  FAILED --> DRAFT: human reopens
  REVOKED --> DRAFT: human reopens
```

### Hash-Locked Approval & Post-Publish Reconciliation

```mermaid
sequenceDiagram
  participant Agent as AI Agent (Maker)
  participant TG as threadsgate
  participant Human as Human (Checker)
  participant Threads as Meta Threads API
  Human->>TG: Optional: POST /api/human/radar/requests (+ Request Draft)
  Agent->>TG: GET /api/agent/radar/requests + GET /api/agent/insights
  Agent->>TG: POST /api/agent/batches (segments, slot, candidate_group, policy)
  TG->>TG: normalize CRLF->LF, lint, sha256(canonical payload)
  Human->>TG: GET /app/ (inspects 390px rendered preview + content_sha256)
  Human->>TG: POST /approve or /publish-now {content_sha256}
  TG->>TG: UPDATE ... WHERE status='DRAFT' AND content_sha256=? (auto-dismiss siblings)
  Note over TG: Cron triggers at scheduled_at (or immediate via Publish Now)
  TG->>TG: recompute SHA-256 == approved_sha256 & re-lint against active policy
  TG->>Threads: create & publish 1F container (text / image / carousel)
  TG->>Threads: create & publish 2F reply container (reply_to_id = 1F)
  TG->>Threads: GET each published media object's live text
  TG->>TG: byte-for-byte compare -> PUBLISHED or RECONCILE_MISMATCH
```

### Control Matrix

| Control | Enforcement |
| :--- | :--- |
| **Maker-Checker route isolation** — agent key cannot approve, revoke, reopen, publish now, promote policies, create/cancel human radar requests, or connect OAuth | [`src/services/posts.ts`](src/services/posts.ts), [`src/services/radar.ts`](src/services/radar.ts), [`src/index.ts`](src/index.ts) |
| **Hash-locked approval (`content_sha256`)** — stale views return `409 STALE_VIEW`; any later edit voids `APPROVED` back to `DRAFT` | Conditional `UPDATE` in [`src/store.ts`](src/store.ts) |
| **Rulebook immutability** — agent policy updates land in `pending_policy` until a human accepts the hash-bound diff | `upsertPolicy` / `ackPolicy` in [`src/services/posts.ts`](src/services/posts.ts) |
| **Release-time integrity & policy-drift re-check** — publisher recomputes SHA-256 and re-lints against active policy before release | [`src/services/publisher.ts`](src/services/publisher.ts) |
| **Resumable multi-segment chains & double-post guard** — per-segment progress is persisted; rows stuck in `PUBLISHING` fail closed | [`src/services/publisher.ts`](src/services/publisher.ts) |
| **Stale-slot circuit breaker & local-day cap** — slots `> 2h` late never auto-fire; daily cap enforced in brand's IANA timezone | [`src/services/publisher.ts`](src/services/publisher.ts) |
| **Human-only "Publish now"** — hash-bound, runs the same `publishOne` claim & read-back as cron, with live elapsed clock and persistent confirmation banner | `publishNowPost` in [`src/services/posts.ts`](src/services/posts.ts), [`src/ui/app.ts`](src/ui/app.ts) |
| **Pick-1-of-N sibling dismissal (`candidate_group`)** — approving or publishing one candidate atomically revokes remaining `DRAFT` siblings (`post.sibling_revoked`); `reviewer_note` never alters `canonicalPostHash` | `dismissCandidateSiblings` in [`src/services/posts.ts`](src/services/posts.ts), [`migrations/0003_candidate_group.sql`](migrations/0003_candidate_group.sql) |
| **Two-way Radar draft request queue** — human-only `POST`/`cancel` with active-title dedup; agent `fulfill` validates `post_id` exists and matches `brand_id` | [`src/services/radar.ts`](src/services/radar.ts), [`migrations/0006_radar_draft_requests.sql`](migrations/0006_radar_draft_requests.sql) |
| **Full-account Threads monitoring** — official Meta `GET /{user_id}/threads` + `GET /{media_id}/insights` + `GET /{user_id}/threads_insights` stored in `account_posts` so the Maker-Checker `posts` ledger stays audit-pure | [`src/services/insights.ts`](src/services/insights.ts), [`migrations/0005_control_tower.sql`](migrations/0005_control_tower.sql) |
| **Website UTM & payment funnel connector** — zero-PII aggregates via agent push or human-configured HTTPS pull (SSRF-hardened private-IP/hostname blocklist + AES-GCM encrypted Bearer token) | [`src/services/web-analytics.ts`](src/services/web-analytics.ts), [`src/ui/control-tower.ts`](src/ui/control-tower.ts) |
| **Zero-metadata media gate** — rejects PNG/JPEG/WebP carrying EXIF, XMP, IPTC, ICC, or C2PA markers | [`src/core/media.ts`](src/core/media.ts), [`scripts/strip_exif.py`](scripts/strip_exif.py) |
| **Encrypted credentials & signed OAuth state** — AES-GCM encrypted tokens at rest (`TOKEN_ENC_KEY`) with automatic refresh; 10-min HMAC `state` | [`src/services/accounts.ts`](src/services/accounts.ts), [`src/lib/crypto.ts`](src/lib/crypto.ts) |
| **100% parameterized SQL & DOM-only UI** — `.prepare().bind()` across all D1 queries; zero dynamic `innerHTML` | [`src/store.ts`](src/store.ts), [`src/ui/dom.ts`](src/ui/dom.ts) |

---

## Brand Policy Contract & Linter

Each brand defines its own rules in JSON (kept in the brand's private repository and proposed with each batch). Lint, approvals, and publishing always enforce the **human-acknowledged active policy**:

```json
{
  "threads": {
    "brand_id": "acme",
    "display_name": "Acme Pay",
    "timezone": "Europe/London",
    "slots": ["08:30", "12:30", "18:30"],
    "max_posts_per_day": 3,
    "primary_post_max_links": 0,
    "reply_link_allowed_domains": ["acmepay.example.com"],
    "forbidden_link_domains": ["pages.dev", "workers.dev", "bit.ly"],
    "banned_terms": ["guaranteed yield", "risk-free returns"],
    "require_ai_label": false
  }
}
```

- **P0 findings (block approval & release):** empty post/segment, `> 500` Meta-weighted characters, `> 5` links, unfilled placeholders (`{{var}}`, `[TODO]`), banned terms, links (including bare domains like `acme.com`) in `1F` when `primary_post_max_links == 0`, forbidden domains, reply links outside `reply_link_allowed_domains`, or missing AI disclosure when required.
- **P1 findings (non-blocking formatting warnings with 1-click fixes):** Markdown artifacts (`**bold**`), trailing/edge whitespace, `3+` consecutive blank lines, paragraphs `> 220` characters, or missing image `alt_text`.

---

## Connecting Your AI Agent (`SKILL.md`)

Point **Google Antigravity**, **Claude Code**, **Cursor**, or **Codex** at [`skills/threadsgate/SKILL.md`](skills/threadsgate/SKILL.md) (batch drafting) and [`skills/threadsradar/SKILL.md`](skills/threadsradar/SKILL.md) (autonomous daily topic radar + human request polling):

```bash
# 1. Poll any human-requested topics from the Radar tab first
curl -fsSL "$THREADSGATE_URL/api/agent/radar/requests?brand=acme&status=PENDING" \
  -H "Authorization: Bearer $THREADSGATE_AGENT_KEY"

# 2. Sanitize slides to mobile screen-cap geometry with 0% EXIF/XMP/C2PA metadata
python3 scripts/strip_exif.py --screencap ./slides/

# 3. Upload clean image bytes (content-addressed by SHA-256)
curl -fsSL -X PUT "$THREADSGATE_URL/api/agent/media" \
  -H "Authorization: Bearer $THREADSGATE_AGENT_KEY" \
  -H "Content-Type: image/jpeg" \
  --data-binary "@./slides/slide-01.jpg"

# 4. Submit an idempotent Pick-1-of-N draft batch (1F + 2F reply chain)
curl -fsSL -X POST "$THREADSGATE_URL/api/agent/batches" \
  -H "Authorization: Bearer $THREADSGATE_AGENT_KEY" \
  -H "Content-Type: application/json" \
  -d @batch.json
```

### PR Team Google Doc Workflow (`v1.4.0`)

Share [`docs/templates/pr-batch-template.md`](docs/templates/pr-batch-template.md) with PR contributors in Google Docs, then compile, strip EXIF/C2PA metadata, lint P0/P1 rules locally, and submit strictly as `DRAFT`:

```bash
# Dry-run directly from a Google Doc URL or local Markdown file
python3 scripts/import_gdoc.py \
  --gdoc "https://docs.google.com/document/d/<DOC_ID>/edit" \
  --policy /path/to/brand/AGENTS.md \
  --screencap \
  --dry-run \
  --out-json /tmp/pr-batch.json

# Upload scrubbed media (PUT /api/agent/media) and push strictly DRAFT batch
THREADSGATE_URL="https://threadsgate.<subdomain>.workers.dev" \
THREADSGATE_AGENT_API_KEY="$THREADSGATE_AGENT_KEY" \
python3 scripts/import_gdoc.py \
  --gdoc "<DOC_ID>" \
  --policy /path/to/brand/AGENTS.md \
  --screencap \
  --push
```

Exit code `2` blocks on any P0 rule (`[TODO]`, banned terms, external links in `1F`, off-policy slots, `> 500` chars) before making any HTTP calls. See [`skills/threadsgate-gdoc-import/SKILL.md`](skills/threadsgate-gdoc-import/SKILL.md).

### API Surface

| Zone | Authentication | Endpoints |
| :--- | :--- | :--- |
| **Agent (Maker)** | `Authorization: Bearer $AGENT_API_KEY` | `PUT /api/agent/brands`, `PUT /api/agent/media`, `POST /api/agent/batches`, `GET /api/agent/posts?brand=`, `GET` & `PATCH /api/agent/posts/:id` (`DRAFT` only), `GET /api/agent/insights?brand=&days=30`, `POST /api/agent/insights/sync?brand=`, `GET /api/agent/radar?brand=&limit=`, `POST /api/agent/radar/runs`, `GET /api/agent/radar/requests`, `POST /api/agent/radar/requests/:id/fulfill`, `GET` & `POST /api/agent/analytics/web` |
| **Human (Checker)** | Cloudflare Access JWT + `APPROVER_EMAILS` | `GET /api/human/me`, `GET /api/human/brands/list`, `GET /api/human/brands?brand=`, `GET /api/human/posts?brand=`, `GET` & `PATCH /api/human/posts/:id`, `PUT /api/human/media`, `POST .../approve` `{content_sha256}`, `POST .../revoke`, `POST .../reopen`, `POST .../publish-now` `{content_sha256}`, `GET .../audit`, `POST /api/human/brands/:id/policy/ack`, `POST .../policy/reject`, `GET /api/human/insights?brand=&days=30`, `POST /api/human/brands/:id/insights/refresh`, `POST /api/human/posts/:id/insights/refresh`, `GET /api/human/radar`, `GET` & `POST /api/human/radar/requests`, `POST /api/human/radar/requests/:id/cancel`, `GET /api/human/web-analytics?brand=&days=`, `PUT /api/human/brands/:id/web-analytics`, `POST /api/human/brands/:id/web-analytics/refresh`, `GET /oauth/start?brand=` |
| **Public** | None | `GET /media/:sha256.:ext` (`GET` & `HEAD`), `GET /demo/` (in-browser sandbox, zero server data), `GET /healthz` |

`POST /api/human/posts/:id/publish-now` releases a post immediately instead of waiting for its slot. It accepts `APPROVED` posts whose approved hash equals `content_sha256`, or `DRAFT` posts with zero P0 findings (approved and published in one step, audited as `post.approved` + `post.publish_now`). Any other status returns `409 NOT_PUBLISHABLE`. The response is `{ outcome, post }`, where `outcome.result` is `PUBLISHED`, `RECONCILE_MISMATCH`, `FAILED`, `RETRY`, or `SKIPPED` (the scheduler claimed the row first).

---

## Self-Hosting Setup (5 Minutes on Cloudflare)

1. **Provision D1 & R2**
   ```bash
   npm ci
   npx wrangler d1 create threadsgate          # paste database_id into wrangler.jsonc
   npx wrangler r2 bucket create threadsgate-media
   npm run db:migrate:remote
   ```
2. **Configure Worker Secrets** *(zero operator emails, hostnames, or tokens live in git)*
   ```bash
   openssl rand -base64 32 | npx wrangler secret put TOKEN_ENC_KEY
   openssl rand -base64 32 | npx wrangler secret put STATE_HMAC_KEY
   openssl rand -hex 32    | npx wrangler secret put AGENT_API_KEY
   npx wrangler secret put THREADS_APP_ID
   npx wrangler secret put THREADS_APP_SECRET
   npx wrangler secret put APPROVER_EMAILS     # comma-separated human checker emails
   npx wrangler secret put PUBLIC_BASE_URL     # e.g. https://threadsgate.<subdomain>.workers.dev
   npx wrangler secret put ACCESS_TEAM_DOMAIN  # <team>.cloudflareaccess.com
   npx wrangler secret put ACCESS_AUD          # Cloudflare Access Application AUD tag
   ```
3. **Cloudflare Access Policy**
   - Create a Self-Hosted Application on your Worker hostname with an **Allow** policy for your approver emails.
   - Add **Bypass** policies for `/api/agent/*`, `/media/*`, `/demo/*`, and `/healthz` so Meta's media crawler can fetch images and your agent authenticates via bearer token.
4. **Meta Developer App (One App Serves All Brands)**
   - Create an app at `developers.facebook.com` with the **Access the Threads API** use case and enable `threads_basic`, `threads_content_publish`, `threads_read_replies`, `threads_manage_replies`, and `threads_manage_insights`.
   - Set Redirect Callback URL to `${PUBLIC_BASE_URL}/oauth/callback`.
   - Under **App roles → Roles**, invite each brand's Threads handle as a **Threads Tester** and accept inside the Threads mobile/web app (*Settings → Account → Website permissions → Invitations*). Development-mode Tester roles work immediately for all your own brand accounts without waiting for Meta App Review.
5. **Deploy & Connect**
   ```bash
   npm run deploy
   ```
   Push your first batch (or `PUT /api/agent/brands`), acknowledge the brand policy banner in `/app/`, and open `/oauth/start?brand=<brand_id>` once per account.

### Local Development & Verification

```bash
cp .dev.vars.example .dev.vars
npm run db:migrate:local
npm run dev

# Full typecheck + 80 Vitest (+ 11 Python importer) tests + UI bundle + policy gate:
npm run verify
npm run build:demo   # emits dist/simulator-demo.html
```

---

## Known Platform Boundaries

- **Official API only:** uses only documented `graph.threads.com` endpoints. Threads has no public DM API; any tool promising Threads DM automation relies on unofficial private endpoints or browser scraping.
- **Polling vs. Webhooks:** Development-mode Meta apps serve multiple owned accounts cleanly without App Review, whereas live webhooks require business verification.
- **Character counting calibration:** emoji byte-length and code-point counting follow Meta's documented rule; edge-case ZWJ/CJK read-back fixtures can be added in [`test/core.test.ts`](test/core.test.ts).

---

## Origin & Author

Built by **[Perry](https://github.com/PerryHKG)** — a Tier-1 global banking regional governance and process architect building AI-native operator tools.

`threadsgate` grew out of running multiple live Threads accounts alongside a demanding day job: AI agents made content drafting effortless, yet the last mile still meant either tedious phone copy-pasting or unsafe autonomous posting. Bringing institutional **Maker-Checker** controls, cryptographic hash locks, post-publish reconciliation, and a two-way Control Tower to lightweight serverless tooling turned daily multi-brand publishing into a 30-second mobile sign-off.

Built atop the [Automated Enterprise](https://github.com/PerryHKG/automated-enterprise) multi-agent governance kernel. Always glad to connect with builders, operators, and frontier AI teams working on agentic reliability, human-in-the-loop governance, and high-leverage productivity systems — open an issue or reach out via [@PerryHKG](https://github.com/PerryHKG).

## License

[MIT](LICENSE)
