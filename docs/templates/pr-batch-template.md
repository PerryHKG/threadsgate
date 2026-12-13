# PR Weekly Threads Batch — Acme

- **Batch ID:** 2027-W02
- **Brand:** acme

> Edit posts below directly in Google Docs using plain text (no bold/italic in `### 1F` / `### 2F`). Leave metadata keys (`Date`, `Slot`, `Topic`, `Candidate Group`, `Reviewer Note`, `Image`, `Alt`) intact, write `### 1F` with zero external links, and place deep links in `### 2F`.
> For images in Google Docs: paste a screenshot/chart directly inside `### 1F`, OR put a Google Drive file URL (`https://drive.google.com/file/d/<ID>/view`), OR write `Image: none`. Local relative paths (like `./assets/fx-audit-card.png` below) work when running against a local Markdown checkout or with `--media-dir`.

---

## Post 1 — Cross-Border FX Settlement Checklist

- **Date:** 2027-01-12
- **Slot:** 08:30
- **Client Ref:** pr-fx-checklist-01
- **Topic:** Treasury Ops
- **Candidate Group:** fx-audit-v1
- **Reviewer Note:** Option A (checklist framing). Source: Q1 2027 Treasury Settlement Review; zero external links in 1F, approved domain deep-link in 2F. First-hour reply prompt: Ask finance leads which fee line item surprises them most on weekend wires.
- **Image:** ./assets/fx-audit-card.png
- **Alt:** Clean 4:5 comparison chart of weekend wire FX spreads across three settlement rails

### 1F

Finance and treasury teams reviewing Q1 settlement statements should audit three items before locking next quarter's payout schedule:

1. Weekend corridor markups applied outside Friday market close hours.
2. Correspondent intermediary deductions that shrink vendor net receipts.
3. Cutoff timestamps between instruction approval and ledger settlement.

Spot any surprise variance on your January transfer slips?

### 2F

Full settlement audit worksheet and rail comparison breakdown: https://acme.example.com/fx-audit?utm_source=threads&utm_medium=social&utm_campaign=2027_w02

---

## Post 2 — Vendor Payout Timing Comparison

- **Date:** 2027-01-13
- **Slot:** 12:30
- **Client Ref:** pr-payout-timing-02
- **Topic:** Cross Border Payments
- **Reviewer Note:** Option B (timing angle) with no image attachment. Verify exact settlement window figures with Ops before human SHA-256 approval in threadsgate.

### 1F

Same invoice, same currency pair, yet two settlement banks delivered funds 36 hours apart last week.

The difference was rarely the central bank rail. It was internal batch release windows before regional clearing cutoffs.

Before switching providers, check what hour your payment instruction actually leaves the queue.

### 2F

Run your corridor settlement window check here: https://acme.example.com/corridor-timing?utm_source=threads&utm_medium=social&utm_campaign=2027_w02
