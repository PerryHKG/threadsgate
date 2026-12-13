---
name: threadsgate-gdoc-import
description: Import PR team Markdown files or Google Docs directly into threadsgate as strictly DRAFT Maker batches with 0% EXIF/C2PA media sanitization and pre-flight P0/P1 deterministic linting.
---

# Google Doc → threadsgate Maker Importer

Convert a collaborative Google Doc (or local Markdown file) authored by PR/communications teammates into an idempotent `DRAFT` batch inside `threadsgate`, without bypassing Maker-Checker separation of duties.

## Governance Invariants

1. **Maker-Only Boundary (`DRAFT` only)**: This workflow only calls `PUT /api/agent/media` and `POST /api/agent/batches` using `$THREADSGATE_AGENT_API_KEY`. It never approves, revokes, publishes, or invokes `/api/human/*` endpoints.
2. **Zero Metadata Media Gate**: Every referenced image (local path, Google Drive file link, or pasted inline Google Docs screenshot) is rebuilt into clean pixels via `scripts/strip_exif.py` and verified to carry `0` EXIF/XMP/IPTC/C2PA markers before upload.
3. **Fail-Closed Pre-Flight Lint**: Unfilled placeholders (`[TODO]`, `{{var}}`), banned brand terms, external links in `1F` (when `primary_post_max_links == 0`), disallowed reply domains, off-policy slots, or >500-char segments exit with status `2` and make zero network requests.

## Authoring Template

Share [`docs/templates/pr-batch-template.md`](../../docs/templates/pr-batch-template.md) with PR contributors as a Google Doc. Each post uses:

- `## Post N — Working Title`
- Metadata lines (`Date`, `Slot`, optional `Client Ref`, `Topic`, `Candidate Group`, `Reviewer Note`, `Image`, `Alt`)
- `### 1F` primary post body and optional `### 2F` reply body

## Commands

```bash
# 1. Dry-run directly from a Google Doc URL or Doc ID (exports Markdown via gdrive CLI)
python3 scripts/import_gdoc.py \
  --gdoc "https://docs.google.com/document/d/<DOC_ID>/edit" \
  --policy /path/to/brand/AGENTS.md \
  --screencap \
  --dry-run \
  --out-json /tmp/batch.json

# 2. Push clean media (PUT /api/agent/media) and DRAFT batch (POST /api/agent/batches)
THREADSGATE_URL="https://threadsgate.example.workers.dev" \
THREADSGATE_AGENT_API_KEY="..." \
python3 scripts/import_gdoc.py \
  --gdoc "<DOC_ID>" \
  --policy /path/to/brand/AGENTS.md \
  --screencap \
  --push
```

Exit codes: `0` clean (`DRAFT` ready or pushed), `1` parse/IO/CLI error, `2` blocked by P0 lint or policy gate.
