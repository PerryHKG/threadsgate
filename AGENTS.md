# Policy Cartridge — `AGENTS.md` (threadsgate)

> **Layer B Policy Cartridge** mounted onto the [`automated-enterprise`](https://github.com/PerryHKG/automated-enterprise) Governance Kernel.
> All adversarial nodes (`s1`, `s2`, `consolidated-builder`, `r1`–`r3`, `j1`) and deterministic hooks read this file at runtime.
> **Scope**: this cartridge governs the *engine*. Brand voice, vernacular and link rules live in each brand's own private `AGENTS.md` and are injected per batch (see §6).

---

## 1. Mission, Market & Flywheel Thesis

- **Project Identifier**: `threadsgate`
- **Target Jurisdiction & Locale**: `GLOBAL` (engine is locale-agnostic; brands declare locale in their own cartridges)
- **Primary User Persona**: Solo founders and small brand operators who run 1–5 Threads accounts, review content in short mobile check-ins, and need *provable* control over what an AI agent publishes on their behalf.
- **Three-Gear Flywheel**:
  - **Gear 1 (Zero-CAC Organic Acquisition)**: Public MIT repo + README demo of the hash-locked approval + post-publish reconciliation loop; every brand onboarded is a live reference deployment.
  - **Gear 2 (<= 3-Second Instant Utility)**: Simulator renders the exact Threads layout (1F/2F chain, line breaks, character budget, lint verdict) on first load of a review link — zero setup for the reviewer.
  - **Gear 3 (Give-to-Get Loop)**: Each brand's calibration fixtures (how Threads actually renders spacing/emoji/CJK) are contributed back as anonymized test fixtures, making the simulator more faithful for every user.

---

## 2. S2 Strategy Gate — 4D Rubric Calibration (100 Points)

- **Dimension 1 — Pain Severity (0–25)**: Measurable operator time lost to manual copy/paste/formatting, or reputational risk from unreviewed AI posts.
- **Dimension 2 — Instant Utility (0–25)**: Reviewer sees a faithful preview and a lint verdict in one tap from Antigravity.
- **Dimension 3 — Reuse Liquidity (0–25)**: Feature works for any brand via policy injection, with zero brand-specific code.
- **Dimension 4 — Platform & Privacy Compliance (0–25)**: Uses only official Meta Threads API surfaces and documented permissions. **Score `0` triggers automatic `REJECTED_BY_S2`.**
- **Pass Threshold**: `total_score >= 75` AND `regulatory_compliance_score > 0`.

---

## 3. Platform, Privacy & Security Red Lines (P0 Hard Gates)

1. **Official API Only**: Use only the documented Threads Graph API (`graph.threads.com`). Never use private/undocumented endpoints, browser automation, scraping, or credential sharing. **No DM automation of any kind** (no public DM API exists).
2. **Maker-Checker Separation (enforced in code)**: The agent credential (`AGENT_API_KEY`) can create and edit drafts and upload media but can **never** approve, revoke, or connect accounts. Approval requires a human identity verified via Cloudflare Access JWT and listed in `APPROVER_EMAILS`.
3. **Exact-Bytes Integrity**: Approval locks a SHA-256 of the canonical post payload. Any edit invalidates approval. The publisher recomputes the hash before publishing and refuses on mismatch; after publishing it reads the post back and records a reconciliation verdict.
4. **Secret Hygiene**: Zero credentials in source control. Threads user tokens are encrypted at rest (AES-GCM, `TOKEN_ENC_KEY`) and never returned by any API. App secret lives only in Worker secrets.
5. **Application Security Invariants**:
   - 100% parameterized D1 queries (`.prepare().bind()`); zero string-interpolated SQL.
   - Zero unsafe `innerHTML` with dynamic content in any UI; use DOM APIs / `textContent`.
   - OAuth `state` is HMAC-signed and time-boxed.
6. **Media Hygiene**: Uploaded images are rejected if they carry EXIF/XMP/IPTC/C2PA or non-allowlisted PNG chunks. Sanitize first with `python3 scripts/strip_exif.py`.
7. **Platform Disclosure**: Honor `is_made_with_ai` when a brand cartridge requires it.

---

## 4. Product, Visual & Anti-Slop UX Standards (`r1-product-ux` & Maker)

- **Target Viewport**: `390x844px` mobile-first baseline (review happens in short phone check-ins).
- **First-Fold Budget**: The next post to review, its rendered preview and its lint verdict render within `<= 680px` without scrolling.
- **Tactile Geometry**: Every interactive control `>= 44x44px`.
- **Fidelity over Decoration**: The simulator must mirror Threads typography and whitespace behaviour; calibrated rules beat assumptions. Use `white-space: pre-wrap` semantics; never collapse author whitespace silently.
- **Visual Direction**: High-contrast, utilitarian, tabular numerals for counters (`font-variant-numeric: tabular-nums`). No purple gradients or glassmorphism.

---

## 5. Voice & Documentation Rules (`r2-growth-truth` & Maker)

- **Engine Docs Register**: Plain, precise English for a global developer audience. Claims about Meta platform behaviour must cite official docs or calibration fixtures.
- **Edge Protection**: Keep sharp, factual positioning (`Edge_Protected = true`): "hash-locked approval" and "post-publish reconciliation" are the differentiators — do not dilute them.
- **Asset Hygiene**: Sanitize any README/social images via `python3 scripts/strip_exif.py`.
- **Banned Clichés**: See machine-readable block below.

---

## 6. Brand Policy Injection Contract

Brands keep their Threads rules in their own cartridge under a `threads` key of their `enterprise-policy` JSON. The agent sends that object with each batch; threadsgate stores an audit snapshot (`policy_sha256`) but treats the brand repo as the source of truth. Schema: see [`src/core/policy.ts`](src/core/policy.ts).

---

## 7. Machine-Readable Cartridge Policy (`enterprise-policy`)

```json
{
  "schema_version": "1.0",
  "project_id": "threadsgate",
  "jurisdiction": "GLOBAL",
  "s2_pass_threshold": 75,
  "max_rework_rounds": 2,
  "scan_directories": ["src", "public", "functions", "content"],
  "banned_terms": [
    "delve into",
    "in today's fast-paced digital landscape",
    "seamless one-stop empowerment",
    "game-changer",
    "revolutionize"
  ],
  "forbid_unsafe_inner_html": true,
  "require_parameterized_sql": true,
  "require_clean_image_metadata_dirs": ["content/images", "public/social"]
}
```
