#!/usr/bin/env python3
"""Stop event governance gate for Automated Enterprise.

Contract (Antigravity Verified):
- MUST always exit with code 0 (non-zero exit codes fail open as script errors).
- Emits `{}` when governance invariants pass or when waiting on human sign-off.
- Emits `{"decision": "continue", "reason": "<specific violation>"}` when an active
  build attempts to stop before passing Policy Cartridge checks or Maker-Checker gates.
- Includes a bounce circuit breaker (`MAX_CONSECUTIVE_BOUNCES = 2`) so the agent can
  never be trapped in an infinite continuation loop.
"""
from __future__ import annotations

import hashlib
import json
from pathlib import Path
import sys


MAX_CONSECUTIVE_BOUNCES = 2
ACTIVE_MAKER_CHECKER_STATES = {
    "IN_BUILD",
    "RED_TEAM_PENDING",
    "J1_PENDING",
    "REWORK_REQUIRED",
}


def resolve_workspace_root() -> Path:
    cwd = Path.cwd().resolve()
    if cwd.name == ".agents" and (cwd.parent / "scripts").exists():
        return cwd.parent
    return cwd


def run_cartridge_policy_violations(root: Path) -> list[str]:
    run_wf = root / "scripts" / "run_workflow.py"
    if not run_wf.is_file() or not (root / "AGENTS.md").is_file():
        return []
    import importlib.util

    spec = importlib.util.spec_from_file_location("run_workflow", run_wf)
    if spec is None or spec.loader is None:
        return []
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod.evaluate_cartridge_policy(root)


def check_and_increment_bounce(bounce_file: Path, fingerprint: str) -> bool:
    """Return True if allowed to emit `continue`, False if bounce cap reached."""
    try:
        data = (
            json.loads(bounce_file.read_text(encoding="utf-8"))
            if bounce_file.is_file()
            else {}
        )
    except Exception:
        data = {}

    if data.get("fingerprint") == fingerprint:
        count = int(data.get("count", 0)) + 1
    else:
        count = 1

    bounce_file.parent.mkdir(parents=True, exist_ok=True)
    bounce_file.write_text(
        json.dumps({"fingerprint": fingerprint, "count": count}, indent=2),
        encoding="utf-8",
    )
    return count <= MAX_CONSECUTIVE_BOUNCES


def clear_bounce(bounce_file: Path) -> None:
    if bounce_file.is_file():
        try:
            bounce_file.unlink()
        except OSError:
            pass


def main() -> int:
    try:
        raw = sys.stdin.read().strip()
        payload = json.loads(raw) if raw else {}
        if not isinstance(payload, dict):
            payload = {}

        root = resolve_workspace_root()
        state_path = root / "pipeline" / "state.json"
        bounce_file = root / "pipeline" / ".stop_hook_bounces.json"

        # Always run deterministic Cartridge policy checks if AGENTS.md exists
        policy_violations = run_cartridge_policy_violations(root)

        gate_reasons: list[str] = list(policy_violations)

        if state_path.is_file():
            state = json.loads(state_path.read_text(encoding="utf-8"))
            status = str(state.get("status", "IDLE"))
            round_num = int(state.get("round", 0))
            max_rounds = int(state.get("max_rounds", 2))

            # Never block stopping when waiting on human sign-off / escalation / clean terminal states
            if status in {"AWAITING_DECISION_MAKER", "REJECTED_BY_S2", "ESCALATE_DECISION_MAKER"}:
                if not policy_violations:
                    clear_bounce(bounce_file)
                    print("{}")
                    return 0
            elif status in ACTIVE_MAKER_CHECKER_STATES:
                gate_reasons.append(
                    f"Pipeline status is `{status}` (round {round_num}/{max_rounds}). "
                    "Complete Blind Parallel Red Team (`r1-product-ux`, `r2-growth-truth`, "
                    "`r3-sec-compliance`) and `j1-neutral-assessor` adjudication until "
                    "`PASS_TO_RELEASE` or `ESCALATE_DECISION_MAKER` before stopping."
                )

        if not gate_reasons:
            clear_bounce(bounce_file)
            print("{}")
            return 0

        combined_reason = " | ".join(gate_reasons)
        fp = hashlib.sha256(combined_reason.encode("utf-8")).hexdigest()[:16]
        if not check_and_increment_bounce(bounce_file, fp):
            # Safety escape hatch to guarantee zero infinite deadlock
            print("{}")
            return 0

        print(
            json.dumps(
                {
                    "decision": "continue",
                    "reason": f"[Automated Enterprise Stop Gate] {combined_reason}",
                },
                separators=(",", ":"),
            )
        )
    except Exception:
        print("{}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
