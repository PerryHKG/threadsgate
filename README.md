# threadsgate

**Governed publishing for Threads.** An AI agent drafts, a human approves exactly what they saw, and a scheduler publishes those exact bytes. It then reads each post back to confirm Threads shows what was approved.

threadsgate runs on Cloudflare Workers, D1, R2 and Cloudflare Access, and uses only the official Threads API. It is brand-agnostic: each brand plugs in its own policy and its own Threads account.

> Status: **Phase 1b**. The engine, API and WYSIWYG simulator are built. The Antigravity `/threadsgate` skill (Phase 1c) is next.

## The simulator

`/app/` is the reviewer's workspace. It is served only to approvers: the Worker checks the Access identity again even behind Cloudflare Access.

- **Week queue:** posts are grouped by local day, with status and P0/P1 counts on each.
- **Phone preview:** posts render the way Threads lays them out (`pre-wrap`, 15/21px type, 1F → 2F reply chain, carousels, links, topic tag, AI label), in light and dark themes.
- **Live checks while you type:** the character counter and lint run in the browser using the **same modules as the server** (`src/core`), so the preview and the publisher always agree.
- **Spacing tools you trigger yourself:** *Tidy spacing* strips `**`, trailing spaces and extra blank lines. *Break long paragraphs* splits paragraphs over 220 characters at `。！？`. Nothing changes without a click.
- **Approve exactly this:** the button sends the content hash on your screen. Unsaved edits disable it, and so do P0 findings.
- An audit trail is shown for every post.

Try it offline: `npm run build:demo` writes `dist/simulator-demo.html`, a single file with an in-browser backend and a sample week.

---

## Why

AI agents are good at drafting social posts and bad at the last mile:

- They paste walls of text with Markdown artifacts (`**bold**`, `\$`) that Threads renders literally.
- Spacing that looked right in a chat window collapses or changes once posted.
- "Auto-post" tools give the agent the publish button, which is a separation-of-duties failure.

threadsgate treats a social post like a payment instruction. A **maker** prepares it, a **checker** releases it, and the system guarantees that what gets released is what was checked.

## How it works

```mermaid
flowchart LR
  A["Agent (maker)"] -- "Bearer key: POST /api/agent/batches" --> W["threadsgate Worker"]
  H["Human (checker)"] -- "Cloudflare Access: review / edit / approve" --> W
  W --> D[("D1: posts, brands, audit_log")]
  W --> R[("R2: content-addressed media")]
  C["Cron every 5 min"] --> W
  W -- "official Graph API" --> T["Threads"]
  T -- "fetches images" --> M["/media/sha256.ext (public)"]
  M --> R
```

### Lifecycle

```mermaid
stateDiagram-v2
  [*] --> DRAFT: agent submits batch
  DRAFT --> DRAFT: edit (agent or human)
  DRAFT --> APPROVED: human approves with content_sha256
  APPROVED --> DRAFT: any edit voids approval
  APPROVED --> REVOKED: human revokes
  APPROVED --> PUBLISHING: cron claims (compare-and-set)
  PUBLISHING --> APPROVED: transient error, retry and resume
  PUBLISHING --> PUBLISHED: all segments read back identical
  PUBLISHING --> RECONCILE_MISMATCH: Threads shows different text
  PUBLISHING --> FAILED: gate or fatal error
  FAILED --> DRAFT: human reopens
  REVOKED --> DRAFT: human reopens
```

### Approve what you saw

```mermaid
sequenceDiagram
  participant Agent
  participant TG as threadsgate
  participant Human
  participant Threads
  Agent->>TG: batch (segments, slot, policy)
  TG->>TG: normalize line endings, lint, sha256(canonical post)
  Human->>TG: GET post (sees text plus content_sha256)
  Human->>TG: POST approve {content_sha256}
  TG->>TG: UPDATE ... WHERE status='DRAFT' AND content_sha256=?
  Note over TG: cron at slot time
  TG->>TG: recompute hash, must equal approved hash
  TG->>TG: re-lint against current brand policy
  TG->>Threads: create container 1F, publish
  TG->>Threads: create container 2F (reply_to 1F), publish
  TG->>Threads: GET each post's text
  TG->>TG: byte compare, PUBLISHED or RECONCILE_MISMATCH
```

## Controls

| Control | Where it is enforced |
|---|---|
| Separation of duties: the agent cannot approve, revoke, reopen or connect accounts | [`src/services/posts.ts`](src/services/posts.ts), route zones in [`src/index.ts`](src/index.ts) |
| Approval is bound to a SHA-256 of the exact content, and any edit voids it | conditional `UPDATE` in [`src/store.ts`](src/store.ts) |
| Integrity: the publisher recomputes the hash before release | [`src/services/publisher.ts`](src/services/publisher.ts) |
| The maker cannot change the checker's rulebook: agent policy changes stay **pending** until a human accepts a field-by-field diff (hash-bound), and approvals are blocked until a new brand's policy is acknowledged | `upsertPolicy` / `ackPolicy` in [`src/services/posts.ts`](src/services/posts.ts), banner in the simulator |
| Policy drift: content is re-linted against the brand's current policy at release | publisher |
| Stale slots (more than 2h late) are never published | publisher |
| Daily cap per brand, counted in the brand's local day | publisher |
| Resumable chains: progress is saved after every segment, so a retry never re-posts 1F | publisher |
| Crash safety: rows stuck in `PUBLISHING` go to `FAILED` for a human to decide, never auto-retried | publisher |
| Read-back reconciliation: each published segment's text is compared byte for byte | publisher |
| Exact bytes: the only transformation applied is CRLF → LF; no trimming, no Unicode normalization | [`src/core/text.ts`](src/core/text.ts) |
| Media hygiene: images with EXIF/XMP/C2PA metadata are **rejected**, never silently stripped | [`src/core/media.ts`](src/core/media.ts) |
| Tokens are encrypted with AES-GCM at rest and refreshed weekly | [`src/services/accounts.ts`](src/services/accounts.ts) |
| OAuth state is HMAC-signed, expires after 10 minutes, and is bound to the approver who started the flow | accounts |
| Append-only audit trail for every state change | `audit_log` table |

### Lint

**P0 findings block approval:**
- empty post or empty segment
- more than 500 characters (emoji count as UTF-8 bytes, per Meta)
- more than 5 links
- unfilled placeholder (`{{x}}`, `[TODO]`, `[待…填入]`)
- banned term
- links in the root post when the brand forbids them
- forbidden domains, or reply links outside the brand allowlist
- missing AI label when the brand requires it

**P1 findings are formatting hints:**
- Markdown artifacts
- trailing or edge whitespace
- 3+ consecutive blank lines
- a paragraph over 220 characters ("wall of text")
- missing alt text

## Brand policy contract

Each brand keeps its policy in its **own private repo**, under the `threads` key of the `AGENTS.md` policy JSON block. The agent sends the policy with each batch, but sending is only a **proposal**:

```mermaid
stateDiagram-v2
  [*] --> Unacknowledged: agent registers brand
  Unacknowledged --> Active: human acknowledges (approvals unlocked)
  Active --> Pending: agent sends a different policy
  Pending --> Active: human accepts diff (promote + re-lint open posts)
  Pending --> Active: human rejects (old policy kept)
```

Lint, approvals and publishing always use the **active** policy.

```json
{
  "banned_terms": ["game-changer"],
  "threads": {
    "brand_id": "acme",
    "display_name": "Acme",
    "timezone": "Asia/Hong_Kong",
    "slots": ["08:30", "12:30", "19:30"],
    "max_posts_per_day": 3,
    "primary_post_max_links": 0,
    "reply_link_allowed_domains": ["acme.example"],
    "forbidden_link_domains": ["pages.dev", "workers.dev"],
    "banned_terms": [],
    "require_ai_label": false
  }
}
```

## API

| Zone | Auth | Endpoints |
|---|---|---|
| Agent (maker) | `Authorization: Bearer $AGENT_API_KEY` | `PUT /api/agent/brands`, `PUT /api/agent/media` (raw image body), `POST /api/agent/batches`, `GET /api/agent/posts?brand=`, `GET` and `PATCH /api/agent/posts/:id` (DRAFT only) |
| Human (checker) | Cloudflare Access | `GET /api/human/me`, `GET /api/human/brands?brand=`, `GET /api/human/posts?brand=`, `GET` and `PATCH /api/human/posts/:id`, `POST .../approve` `{content_sha256}`, `POST .../revoke`, `POST .../reopen`, `GET .../audit`, `POST /api/human/brands/:id/policy/ack` `{policy_sha256}`, `POST /api/human/brands/:id/policy/reject` `{policy_sha256}`, `GET /oauth/start?brand=` |
| Public | none | `GET /media/:sha256.:ext`, `GET /demo/` (offline simulator demo, no server data), `GET /healthz` |

Batch example:

```json
{
  "batch_id": "2026-W50",
  "policy": { "...": "brand threads policy" },
  "posts": [
    {
      "client_ref": "mon-am",
      "local_date": "2026-12-07",
      "slot": "08:30",
      "segments": [
        { "text": "Three things to check this month.\n\nFirst, your pension statement." },
        { "text": "Checklist: https://acme.example/check" }
      ]
    }
  ]
}
```

## Setup

1. **Cloudflare resources**
   ```bash
   npm ci
   npx wrangler d1 create threadsgate          # put the id into wrangler.jsonc
   npx wrangler r2 bucket create threadsgate-media
   npm run db:migrate:remote
   ```
2. **Secrets**
   ```bash
   openssl rand -base64 32 | npx wrangler secret put TOKEN_ENC_KEY
   openssl rand -base64 32 | npx wrangler secret put STATE_HMAC_KEY
   openssl rand -hex 32    | npx wrangler secret put AGENT_API_KEY
   npx wrangler secret put THREADS_APP_ID
   npx wrangler secret put THREADS_APP_SECRET
   # Deployment-specific values are secrets too, so the public config stays operator-neutral
   npx wrangler secret put APPROVER_EMAILS     # comma-separated
   npx wrangler secret put PUBLIC_BASE_URL     # e.g. https://threadsgate.<subdomain>.workers.dev
   ```
3. **Cloudflare Access.** Create a self-hosted application on the Worker hostname, with an Allow policy for your approver emails. Then add **Bypass** policies for `/api/agent/*`, `/media/*`, `/demo/*` and `/healthz`. Threads must be able to fetch images, and the agent authenticates with its bearer key. Store the application AUD and your team domain as the `ACCESS_AUD` and `ACCESS_TEAM_DOMAIN` secrets.
4. **Meta app.**
   - Create an app with the Threads use case.
   - Add the redirect URI `${PUBLIC_BASE_URL}/oauth/callback`.
   - Add each brand account as a **Threads Tester**. The account accepts the invite in Threads → Settings → Account → Website permissions.
   - Testers can grant all permissions without App Review. That is enough for publishing to your own accounts.
5. **Deploy and connect.** Run `npm run deploy`. Register the brand policy, acknowledge it in the simulator, then open `/oauth/start?brand=<id>` as an approver.

Local development: copy `.dev.vars.example` to `.dev.vars`, run `npm run db:migrate:local`, then `npm run dev`.

## Known limitations

- **Character counting for CJK and complex emoji sequences** follows Meta's documented rule and has not yet been calibrated against live posts. Phase 0 will turn real read-backs into fixtures.
- **No webhooks.** They require a Live-mode app and business verification, so reply handling (Phase 2) will poll.
- **No DMs.** Threads has no public messaging API. Any tool that claims Threads DM automation is not using the official API.
- **One Meta app serves all brands.** This is simpler to operate, but a problem with that app affects every brand.

## Development

```bash
npm run verify   # tsc + vitest + governance policy check
```

The `.agents/` directory and `scripts/` hold the [Automated Enterprise](https://github.com/PerryHKG/automated-enterprise) maker-checker kernel used to build this repo. `AGENTS.md` is the engine's policy cartridge.

## License

[MIT](LICENSE)
