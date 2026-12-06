---
name: run-workflow
description: Orchestrate the Automated Enterprise 5-node adversarial Maker-Checker pipeline (S1 Proposer -> S2 4D Risk Gate -> Consolidated Builder -> Parallel Blind R1/R2/R3 Red Team -> J1 Neutral Assessor with 2-round circuit breaker).
---

# `/run-workflow` — Automated Enterprise Pipeline Orchestrator

Use this skill whenever the user invokes `/run-workflow` or asks to run the Automated Enterprise governance pipeline (end-to-end or starting from a specific gate such as S1/S2 ideation, Maker build, or Blind Red Team + J1 release audit).

---

## Pre-Flight Check

1. Confirm `./AGENTS.md` exists at the workspace root. If missing, run `/automated-enterprise` first to bootstrap the kernel and author the project's Policy Cartridge.
2. Check current pipeline state:
   ```bash
   python3 scripts/run_workflow.py status
   ```

---

## Step-by-Step Execution

### Phase A — Opportunity Mining & 4D Strategy Gate (`S1` -> `S2`)
*(Skip directly to Phase B if the user has already supplied an approved specification.)*

1. Initialize the proposal state:
   ```bash
   python3 scripts/run_workflow.py init --proposal-id <slug>
   ```
2. Invoke `s1-opportunity-miner` via `invoke_subagent` (`Workspace: "inherit"`, `Model: "inherit"`). Verify it completed Phase 0 external web retrieval and `pipeline/` deduplication.
3. Invoke `s2-strategy-gate` via `invoke_subagent` (`Workspace: "inherit"`, `Model: "inherit"`) on `pipeline/proposals/<slug>.md`, save its JSON verdict, and run:
   ```bash
   python3 scripts/run_workflow.py record-s2 --verdict-file pipeline/runs/<slug>/s2-verdict.json
   ```
4. **Gate Routing**:
   - `REJECTED_BY_S2`: Do NOT interrupt the user for low-scoring drafts (`< 75` or `Compliance == 0`); either iterate with a stronger S1 wedge or report a concise batch summary if requested.
   - `PROMOTED_FOR_SIGN_OFF`: Present the 3-bullet executive brief and pause for user sign-off. Record the user's exact reply verbatim (zero editing):
     ```bash
     python3 scripts/run_workflow.py approve-s2 --verbatim-notes "<EXACT_USER_REPLY>"
     ```

### Phase B — Unified Maker Execution (`consolidated-builder`)
*(If starting directly from a user-approved spec without S1/S2, run `init --proposal-id <slug>` and `approve-s2 --verbatim-notes "<EXACT_USER_REQUEST>"` first.)*

1. Invoke `consolidated-builder` via `invoke_subagent` (`Workspace: "inherit"`, `Model: "inherit"`), instructing it to:
   - Read `./AGENTS.md` and `pipeline/state.json` (`Verbatim_Notes`).
   - Execute Phase 0 Self-Equipping (`banned_terms`, design tokens, `scripts/strip_exif.py`).
   - Build full-stack implementation + growth assets.
   - Start a local server (`IsDaemon: true`) and verify mobile geometry (`390x844px`, first-fold `<= 680px`, hit targets `>= 44x44px`) via the `browser` subagent (`Model: "flash"`).
   - Pass `python3 scripts/run_workflow.py check-policy`.

### Phase C — Blind Parallel Red Team (`parallel(R1, R2, R3)`)

1. Call `invoke_subagent` **once** with all three auditors in the `Subagents` array so they execute in parallel inside three completely isolated blank contexts:
   - `r1-product-ux` (`Role: "R1 Product UX Blind Auditor"`, `Model: "inherit"`, `Workspace: "inherit"`)
   - `r2-growth-truth` (`Role: "R2 Growth Truth Blind Auditor"`, `Model: "inherit"`, `Workspace: "inherit"`)
   - `r3-sec-compliance` (`Role: "R3 Security Compliance Blind Auditor"`, `Model: "inherit"`, `Workspace: "inherit"`)
2. Write each subagent's returned JSON block to `pipeline/runs/<slug>/round_<N>/r{1,2,3}.json` and validate:
   ```bash
   python3 scripts/run_workflow.py record-redteam \
     --r1 pipeline/runs/<slug>/round_<N>/r1.json \
     --r2 pipeline/runs/<slug>/round_<N>/r2.json \
     --r3 pipeline/runs/<slug>/round_<N>/r3.json
   ```

### Phase D — J1 Final Adjudication & Bounded Rework Loop

1. Invoke `j1-neutral-assessor` via `invoke_subagent` (`Workspace: "inherit"`, `Model: "inherit"`) to cold-verify R1–R3 findings against actual source lines under the Four Iron Laws.
2. Save J1's JSON output and validate deterministically:
   ```bash
   python3 scripts/run_workflow.py record-j1 --verdict-file pipeline/runs/<slug>/round_<N>/j1-raw.json
   ```
3. **Final Routing**:
   - `PASS_TO_RELEASE`: Ship / deploy and leave a clean `Done / Next Decision / Blockers` checkpoint.
   - `REWORK_REQUIRED`: Recall `consolidated-builder` strictly for `validated_p0_list` + `single_top1_ev_fix` (ignoring `dismissed_ids`), then repeat Phases C–D (up to `MAX_ROUNDS = 2`).
   - `ESCALATE_DECISION_MAKER`: Stop rework immediately and present crisp executive options to the user.
