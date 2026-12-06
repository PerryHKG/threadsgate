#!/usr/bin/env python3
"""SessionStart hook for Automated Enterprise.

Always exits with code 0 and emits valid JSON on stdout.
"""
from __future__ import annotations

import json
from pathlib import Path
import sys


def resolve_workspace_root() -> Path:
    cwd = Path.cwd().resolve()
    if cwd.name == ".agents" and (cwd.parent / "scripts").exists():
        return cwd.parent
    return cwd


def main() -> int:
    try:
        _ = sys.stdin.read()
        root = resolve_workspace_root()
        notes: list[str] = []

        cartridge = root / "AGENTS.md"
        state_path = root / "pipeline" / "state.json"

        if cartridge.is_file():
            notes.append("Automated Enterprise Policy Cartridge (`./AGENTS.md`) detected and active.")
        else:
            notes.append(
                "No `./AGENTS.md` Policy Cartridge found yet. Run `/automated-enterprise` "
                "or `python3 scripts/bootstrap_enterprise.py` before starting production builds."
            )

        if state_path.is_file():
            state = json.loads(state_path.read_text(encoding="utf-8"))
            status = state.get("status", "UNKNOWN")
            proposal_id = state.get("proposal_id", "unknown")
            round_num = state.get("round", 0)
            notes.append(
                f"Active pipeline state: proposal=`{proposal_id}`, status=`{status}`, round={round_num}."
            )

        if notes:
            print(
                json.dumps(
                    {
                        "hookSpecificOutput": {
                            "hookEventName": "SessionStart",
                            "additionalContext": " ".join(notes),
                        }
                    },
                    separators=(",", ":"),
                )
            )
        else:
            print("{}")
    except Exception:
        print("{}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
