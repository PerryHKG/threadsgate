# Enterprise Adversarial Pipeline (`/run-workflow`)

Declarative specification for the **Automated Enterprise** 5-Node Maker-Checker Pipeline. Every stage dynamically mounts `./AGENTS.md` (the active Policy Cartridge) and records verifiable state checkpoints via `python3 scripts/run_workflow.py`.

---

## Stage Topology

```text
Stage 1: s1-opportunity-miner (Phase 0 Empirical Retrieval + Dedup)
   │
   ▼
Stage 2: s2-strategy-gate (Read-Only 4D 100-pt Gate)
   ├── [< 75 or Compliance == 0] ──► REJECTED_BY_S2 (Silent Drop)
   └── [>= 75 & Compliance > 0]  ──► 3-Bullet Executive Brief ──► Human Sign-Off (`Verbatim_Notes`)
                                                                          │
                                                                          ▼
Stage 3: consolidated-builder (Phase 0 Self-Equipping + Full-Stack Build + Browser Visual Loop) ◄─┐
   │                                                                                              │
   ▼                                                                                              │
Stage 4: parallel(r1-product-ux, r2-growth-truth, r3-sec-compliance)                              │
         (3 Physically Isolated Read-Only Contexts, Zero Cross-Visibility, `NOISE` Allowed)       │
   │                                                                                              │
   ▼                                                                                              │
Stage 5: j1-neutral-assessor (Cold-Start Verification + 4 Iron Laws)                              │
   ├── [P0 == 0 & EV Fix == NONE] ──────────────────► PASS_TO_RELEASE                             │
   ├── [Round < 2 & (P0 > 0 or Top-1 EV Fix)] ──────► REWORK_REQUIRED (Bounded Fix Cap) ──────────┘
   └── [Round >= 2 & P0 > 0] ───────────────────────► ESCALATE_DECISION_MAKER (Circuit Breaker)
```

---

## Execution Protocol

### 1. Initialize & Propose (`S1`)
1. Run `python3 scripts/run_workflow.py init --proposal-id <slug>`.
2. Delegate to `s1-opportunity-miner` (`invoke_subagent`, `Model: "inherit"`). Ensure Phase 0 web retrieval and `pipeline/` deduplication complete before `pipeline/proposals/<slug>.md` is written.

### 2. Strategy Gate & Executive Sign-Off (`S2`)
1. Delegate `s2-strategy-gate` (`invoke_subagent`, `Model: "inherit"`) to audit `pipeline/proposals/<slug>.md` against `./AGENTS.md`.
2. Save the S2 JSON output and run `python3 scripts/run_workflow.py record-s2 --verdict-file <path>`.
3. If `REJECTED_BY_S2`, archive silently without interrupting the decision-maker.
4. If `PROMOTED_FOR_SIGN_OFF`, present ONLY the 3-point executive brief to the decision-maker. Upon receiving their response, record it **100% word-for-word** via:
   ```bash
   python3 scripts/run_workflow.py approve-s2 --verbatim-notes "<exact_human_reply>"
   ```

### 3. Unified Maker Build & Real-Device Loop (`Maker`)
1. Delegate to `consolidated-builder` (or execute Maker protocol if running as `consolidated-builder`), passing `./AGENTS.md` and `Verbatim_Notes`.
2. Complete Phase 0 Self-Equipping, build full-stack code + growth assets, sanitize images with `python3 scripts/strip_exif.py`, verify live mobile rendering via the `browser` subagent (`Model: "flash"`), and run `python3 scripts/run_workflow.py check-policy`.

### 4. Blind Parallel Red Team (`parallel(R1, R2, R3)`)
1. Launch **all three** read-only auditors concurrently in **one single `invoke_subagent` call** (`Subagents` array with 3 entries) so each starts in a clean, isolated context with zero cross-contamination:
   - `TypeName: "r1-product-ux"`, `Role: "R1 Product & UX Blind Auditor"`
   - `TypeName: "r2-growth-truth"`, `Role: "R2 Growth & Truth Blind Auditor"`
   - `TypeName: "r3-sec-compliance"`, `Role: "R3 Security & Compliance Blind Auditor"`
2. Persist their JSON outputs and validate via:
   ```bash
   python3 scripts/run_workflow.py record-redteam --r1 <r1.json> --r2 <r2.json> --r3 <r3.json>
   ```

### 5. Risk Committee Adjudication & Circuit Breaker (`J1`)
1. Delegate to `j1-neutral-assessor` (`invoke_subagent`, `Model: "inherit"`) with paths to the R1–R3 reports.
2. Validate and record J1's verdict via:
   ```bash
   python3 scripts/run_workflow.py record-j1 --verdict-file <j1.json>
   ```
3. Route strictly by deterministic status:
   - `PASS_TO_RELEASE`: Proceed to release / deployment checkpoint.
   - `REWORK_REQUIRED` (`round <= 2`): Return ONLY `validated_p0_list` + `single_top1_ev_fix` to `consolidated-builder`, then re-run Stages 4–5.
   - `ESCALATE_DECISION_MAKER` (`round == 2` circuit breaker tripped): Halt immediately and present crisp trade-off options to the human decision-maker.
