---
trigger: always_on
description: Enforces Automated Enterprise Maker-Checker separation of duties, dynamic AGENTS.md Policy Cartridge loading, blind parallel Red Team audits, bounded fix caps, and the two-round rework circuit breaker.
---

# Automated Enterprise — Governance Kernel Constitution

This workspace operates under the **Automated Enterprise** dual-layer governance architecture:

1. **Layer A — Governance Kernel (`automated-enterprise`)**: Jurisdiction-agnostic financial-grade internal controls (Maker-Checker separation of duties, adversarial role partitioning, blind parallel Red Team audits, bounded rework caps, and deterministic circuit breakers).
2. **Layer B — Policy Cartridge (`AGENTS.md` at workspace root)**: Pluggable domain constitution defining market jurisdiction, statutory red lines, target UX geometry, design tokens, vernacular blacklists, and flywheel mechanics.

## Mandatory Kernel Invariants

1. **Dynamic Cartridge Resolution (Zero Hardcoded Jurisdiction)**
   - Every agent node MUST read `./AGENTS.md` at startup before planning, scoring, building, or auditing.
   - If `./AGENTS.md` is missing, prompt the operator or invoke `/automated-enterprise` to initialize a Policy Cartridge before executing production builds.

2. **Adversarial Separation of Duties (5-Node Topology)**
   - **Proposer (`s1-opportunity-miner`)**: Executes Phase 0 Pre-Flight empirical web/data retrieval and `pipeline/` deduplication before proposing any opportunity. Zero ungrounded speculation.
   - **Strategy Gate (`s2-strategy-gate`)**: Read-only 100-point 4D scorer (`Pain 25 + Instant Utility 25 + Flywheel Liquidity 25 + Compliance 25`). Filters `< 75` or `Compliance == 0` as `REJECTED_BY_S2` without interrupting the human decision-maker. Summarizes `>= 75` promotions in 3 crisp bullets and records the human decision-maker's exact response word-for-word in `Verbatim_Notes`.
   - **Unified Maker (`consolidated-builder`)**: Owns end-to-end frontend, backend, data, and distribution assets. Executes Phase 0 Pre-Flight Self-Equipping and a real-device browser visual verification loop before handoff.
   - **Blind Red Team (`r1-product-ux`, `r2-growth-truth`, `r3-sec-compliance`)**: Physically read-only subagents launched concurrently in **one single `invoke_subagent` call** (`Subagents` array of 3 isolated contexts). Reviewers never see each other's reports or Maker rationalizations, and hold explicit **Permission to Report `NOISE`**.
   - **Final Judge (`j1-neutral-assessor`)**: Read-only cold-start adjudicator verifying R1–R3 claims directly against source files and `./AGENTS.md`.

3. **J1 Risk Committee Four Iron Laws**
   - **Zero Rejection Quota**: Issue `PASS_TO_RELEASE` immediately (including Round 0) when `validated_p0_list` is empty and no high-EV fix warrants churn.
   - **Commercial Edge Protection (`Edge_Protected = true`)**: Veto any reviewer attempt to flatten factually accurate, compliant, high-conviction copy or product edge into generic corporate prose.
   - **Bounded Fix Cap**: Remediate ONLY `validated_p0_list` plus at most **one** highest-expected-value P1/P2 improvement (`single_top1_ev_fix`, maximizing `Impact / Risk`, or `"NONE"`). Route all remaining findings to `dismissed_ids`.
   - **Two-Round Circuit Breaker (`MAX_ROUNDS = 2`)**: If any validated P0 persists after Round 2, halt rework immediately with `ESCALATE_DECISION_MAKER`.
