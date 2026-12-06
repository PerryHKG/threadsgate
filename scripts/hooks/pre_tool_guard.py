#!/usr/bin/env python3
"""PreToolUse safety hook for Automated Enterprise.

Prevents destructive force-pushes to protected branches and accidental secret writes.
Always exits with code 0 and prints valid JSON on stdout.
"""
from __future__ import annotations

import json
import re
import sys

FORCE_PUSH_MAIN_RE = re.compile(
    r"\bgit\s+push\b(?=.*(--force\b|-f\b))(?=.*\b(main|master)\b)",
    re.IGNORECASE,
)
PRIVATE_KEY_HEADER_RE = re.compile(r"-----BEGIN (RSA |EC |OPENSSH |)PRIVATE KEY-----")


def extract_tool_input(payload: dict) -> dict:
    candidate = (
        payload.get("tool_input")
        or payload.get("toolInput")
        or payload.get("toolCall")
        or {}
    )
    if not isinstance(candidate, dict):
        return {}
    if isinstance(candidate.get("args"), dict):
        merged = dict(candidate)
        merged.update(candidate["args"])
        return merged
    return candidate


def main() -> int:
    try:
        raw = sys.stdin.read().strip()
        payload = json.loads(raw) if raw else {}
        if not isinstance(payload, dict):
            print("{}")
            return 0

        tool_input = extract_tool_input(payload)
        cmd = str(
            tool_input.get("CommandLine")
            or tool_input.get("command")
            or tool_input.get("cmd")
            or ""
        )
        if cmd and FORCE_PUSH_MAIN_RE.search(cmd):
            print(
                json.dumps(
                    {
                        "decision": "deny",
                        "reason": (
                            "Automated Enterprise governance guard blocked destructive "
                            "`git push --force` to `main`/`master`."
                        ),
                    },
                    separators=(",", ":"),
                )
            )
            return 0

        content = str(
            tool_input.get("CodeContent")
            or tool_input.get("ReplacementContent")
            or ""
        )
        target_file = str(tool_input.get("TargetFile") or "")
        if (
            content
            and PRIVATE_KEY_HEADER_RE.search(content)
            and "test" not in target_file.lower()
        ):
            print(
                json.dumps(
                    {
                        "decision": "deny",
                        "reason": (
                            "Automated Enterprise secret hygiene guard blocked writing a raw "
                            "PEM private key into workspace files."
                        ),
                    },
                    separators=(",", ":"),
                )
            )
            return 0

        print("{}")
    except Exception:
        print("{}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
