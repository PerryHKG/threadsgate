#!/usr/bin/env python3
"""Deterministic Governance Workflow Engine & Policy Validator (`run_workflow.py`).

Enforces Automated Enterprise's Maker-Checker state transitions, S2 4D scoring gates,
100% verbatim human sign-off preservation (`Verbatim_Notes`), Blind Red Team `NOISE`
handling, J1's Four Iron Laws (Zero Quota, `Edge_Protected = true`, Bounded Fix Cap
`P0 + max 1 EV fix`, and `MAX_ROUNDS = 2` Circuit Breaker), and `AGENTS.md` Cartridge
static/metadata checks.
"""
from __future__ import annotations

import argparse
from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path
import re
import sys
from typing import Any


JSON_BLOCK_RE = re.compile(r"```json\s*(\{.*?\})\s*```", re.DOTALL)
UNSAFE_INNER_HTML_RE = re.compile(
    r"\.(?:innerHTML|outerHTML)\s*=\s*(?!(?:''|\"\"|``)\s*(?:;|$))",
)
INTERPOLATED_SQL_RE = re.compile(
    r"`\s*(?:SELECT|INSERT|UPDATE|DELETE|REPLACE)\b[^`]*\$\{",
    re.IGNORECASE | re.DOTALL,
)
TEXT_SCAN_EXTS = {".html", ".htm", ".js", ".mjs", ".cjs", ".ts", ".tsx", ".jsx", ".md", ".txt", ".json"}
CODE_SCAN_EXTS = {".html", ".htm", ".js", ".mjs", ".cjs", ".ts", ".tsx", ".jsx"}


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def load_json_or_fenced(path: Path) -> dict[str, Any]:
    raw = path.read_text(encoding="utf-8").strip()
    if raw.startswith("{"):
        return json.loads(raw)
    match = JSON_BLOCK_RE.search(raw)
    if match:
        return json.loads(match.group(1))
    raise ValueError(f"Could not parse JSON object or fenced ```json block from {path}")


def extract_policy_from_agents_md(agents_md: Path) -> dict[str, Any]:
    if not agents_md.is_file():
        return {}
    text = agents_md.read_text(encoding="utf-8")
    for match in JSON_BLOCK_RE.finditer(text):
        try:
            obj = json.loads(match.group(1))
        except json.JSONDecodeError:
            continue
        if isinstance(obj, dict) and "schema_version" in obj:
            # Skip un-interpolated template files
            if str(obj.get("project_id", "")).startswith("{{"):
                return {}
            return obj
    return {}


def evaluate_cartridge_policy(root: Path) -> list[str]:
    """Run deterministic `AGENTS.md` Cartridge checks and return human-readable violations."""
    agents_md = root / "AGENTS.md"
    policy = extract_policy_from_agents_md(agents_md)
    if not policy:
        return []

    violations: list[str] = []
    scan_dirs = policy.get("scan_directories") or []
    banned_terms = [str(t) for t in (policy.get("banned_terms") or []) if str(t).strip()]
    forbid_inner_html = bool(policy.get("forbid_unsafe_inner_html", True))
    require_param_sql = bool(policy.get("require_parameterized_sql", True))
    image_dirs = policy.get("require_clean_image_metadata_dirs") or []

    for rel_dir in scan_dirs:
        target_dir = root / str(rel_dir)
        if not target_dir.exists():
            continue
        files = [target_dir] if target_dir.is_file() else sorted(target_dir.rglob("*"))
        for fpath in files:
            if not fpath.is_file() or fpath.suffix.lower() not in TEXT_SCAN_EXTS:
                continue
            try:
                content = fpath.read_text(encoding="utf-8")
            except UnicodeDecodeError:
                continue
            rel = fpath.relative_to(root)

            for term in banned_terms:
                if term.lower() in content.lower():
                    violations.append(f"Cartridge banned term `{term}` detected in `{rel}`.")

            if fpath.suffix.lower() in CODE_SCAN_EXTS:
                if forbid_inner_html and UNSAFE_INNER_HTML_RE.search(content):
                    violations.append(
                        f"Unsafe dynamic `.innerHTML`/`.outerHTML` assignment detected in `{rel}`."
                    )
                if require_param_sql and INTERPOLATED_SQL_RE.search(content):
                    violations.append(
                        f"String-interpolated SQL template literal detected in `{rel}` (use `.prepare().bind()`)."
                    )

    if image_dirs:
        strip_script = root / "scripts" / "strip_exif.py"
        if strip_script.is_file():
            import importlib.util

            spec = importlib.util.spec_from_file_location("strip_exif", strip_script)
            if spec and spec.loader:
                strip_mod = importlib.util.module_from_spec(spec)
                spec.loader.exec_module(strip_mod)
                for rel_img_dir in image_dirs:
                    img_dir = root / str(rel_img_dir)
                    if not img_dir.exists():
                        continue
                    for img in strip_mod.iter_images([str(img_dir)]):
                        markers = strip_mod.inspect_metadata_markers(img.read_bytes(), img.suffix)
                        if markers:
                            rel = img.relative_to(root)
                            violations.append(
                                f"Unsanitized image metadata ({', '.join(markers)}) in `{rel}` "
                                "(run `python3 scripts/strip_exif.py`)."
                            )

    return violations


def state_file(root: Path) -> Path:
    return root / "pipeline" / "state.json"


def read_state(root: Path) -> dict[str, Any]:
    sp = state_file(root)
    if not sp.is_file():
        raise FileNotFoundError(
            f"No active pipeline state at {sp}. Run `python3 scripts/run_workflow.py init --proposal-id <slug>` first."
        )
    return json.loads(sp.read_text(encoding="utf-8"))


def write_state(root: Path, state: dict[str, Any]) -> None:
    sp = state_file(root)
    sp.parent.mkdir(parents=True, exist_ok=True)
    state["updated_at"] = utc_now_iso()
    sp.write_text(json.dumps(state, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


def cmd_init(args: argparse.Namespace) -> int:
    root = Path(args.root).resolve()
    sp = state_file(root)
    if sp.is_file() and not args.force:
        print(f"Refusing to overwrite existing {sp} without --force.", file=sys.stderr)
        return 1

    policy = extract_policy_from_agents_md(root / "AGENTS.md")
    max_rounds = int(policy.get("max_rework_rounds", 2))
    s2_threshold = int(policy.get("s2_pass_threshold", 75))

    for sub in ("proposals", "rejected", "approved", "runs"):
        (root / "pipeline" / sub).mkdir(parents=True, exist_ok=True)

    state = {
        "proposal_id": args.proposal_id,
        "status": "S1_PROPOSING",
        "round": 0,
        "max_rounds": max_rounds,
        "s2_pass_threshold": s2_threshold,
        "s2_verdict": None,
        "Verbatim_Notes": "",
        "verbatim_sha256": None,
        "red_team_rounds": {},
        "j1_history": [],
        "created_at": utc_now_iso(),
    }
    write_state(root, state)
    print(f"INITIALIZED proposal=`{args.proposal_id}` max_rounds={max_rounds} threshold={s2_threshold}")
    return 0


def cmd_record_s2(args: argparse.Namespace) -> int:
    root = Path(args.root).resolve()
    state = read_state(root)
    verdict = load_json_or_fenced(Path(args.verdict_file))

    scores = verdict.get("scores") or {}
    dims = (
        "pain_bleeding_score",
        "instant_utility_score",
        "flywheel_liquidity_score",
        "regulatory_compliance_score",
    )
    for d in dims:
        if d not in scores or not isinstance(scores[d], (int, float)):
            raise ValueError(f"Missing numeric S2 score dimension `{d}`.")
        if not (0 <= scores[d] <= 25):
            raise ValueError(f"S2 dimension `{d}`={scores[d]} out of [0, 25] bounds.")

    computed_total = sum(scores[d] for d in dims)
    scores["total_score"] = computed_total
    threshold = int(state.get("s2_pass_threshold", 75))

    if computed_total < threshold or scores["regulatory_compliance_score"] == 0:
        enforced_decision = "REJECTED_BY_S2"
        state["status"] = "REJECTED_BY_S2"
        verdict["decision"] = enforced_decision
        state["s2_verdict"] = verdict
        rej_path = root / "pipeline" / "rejected" / f"{state['proposal_id']}.s2.json"
        rej_path.parent.mkdir(parents=True, exist_ok=True)
        rej_path.write_text(json.dumps(verdict, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
        write_state(root, state)
        print(
            f"REJECTED_BY_S2 total={computed_total}/{threshold} "
            f"compliance={scores['regulatory_compliance_score']} (executive undisturbed)"
        )
        return 0

    brief = verdict.get("three_point_executive_brief") or []
    if not isinstance(brief, list) or len(brief) != 3:
        raise ValueError("Promoted S2 verdict MUST provide exactly 3 items in `three_point_executive_brief`.")

    verdict["decision"] = "PROMOTED_FOR_SIGN_OFF"
    state["s2_verdict"] = verdict

    if args.verbatim_notes is not None:
        raw_notes = args.verbatim_notes
        verdict["Verbatim_Notes"] = raw_notes
        state["Verbatim_Notes"] = raw_notes
        state["verbatim_sha256"] = hashlib.sha256(raw_notes.encode("utf-8")).hexdigest()
        state["status"] = "IN_BUILD"
        write_state(root, state)
        print(f"PROMOTED_AND_SIGNED_OFF total={computed_total} -> status=IN_BUILD")
    else:
        state["status"] = "AWAITING_DECISION_MAKER"
        write_state(root, state)
        print(f"PROMOTED_FOR_SIGN_OFF total={computed_total} -> status=AWAITING_DECISION_MAKER")
    return 0


def cmd_approve_s2(args: argparse.Namespace) -> int:
    root = Path(args.root).resolve()
    state = read_state(root)
    if state.get("status") == "REJECTED_BY_S2":
        raise ValueError("Cannot approve a proposal that was REJECTED_BY_S2.")
    raw_notes = args.verbatim_notes
    if not raw_notes:
        raise ValueError("Verbatim_Notes cannot be empty on executive sign-off.")
    state["Verbatim_Notes"] = raw_notes
    state["verbatim_sha256"] = hashlib.sha256(raw_notes.encode("utf-8")).hexdigest()
    if isinstance(state.get("s2_verdict"), dict):
        state["s2_verdict"]["Verbatim_Notes"] = raw_notes
    state["status"] = "IN_BUILD"
    app_path = root / "pipeline" / "approved" / f"{state['proposal_id']}.s2.json"
    app_path.parent.mkdir(parents=True, exist_ok=True)
    app_path.write_text(json.dumps(state["s2_verdict"], indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    write_state(root, state)
    print("RECORDED_VERBATIM_NOTES -> status=IN_BUILD")
    return 0


def cmd_record_redteam(args: argparse.Namespace) -> int:
    root = Path(args.root).resolve()
    state = read_state(root)
    round_num = int(state.get("round", 0))

    reports = {
        "r1-product-ux": load_json_or_fenced(Path(args.r1)),
        "r2-growth-truth": load_json_or_fenced(Path(args.r2)),
        "r3-sec-compliance": load_json_or_fenced(Path(args.r3)),
    }
    for expected_name, rep in reports.items():
        status = rep.get("status")
        if status not in {"NOISE", "FINDINGS_DETECTED"}:
            raise ValueError(
                f"Invalid status `{status}` in {expected_name}; expected NOISE or FINDINGS_DETECTED."
            )
        findings = rep.get("findings")
        if not isinstance(findings, list):
            raise ValueError(f"`findings` in {expected_name} must be a list.")
        if status == "NOISE" and len(findings) != 0:
            raise ValueError(f"{expected_name} reported NOISE with non-empty findings.")

    round_dir = root / "pipeline" / "runs" / state["proposal_id"] / f"round_{round_num}"
    round_dir.mkdir(parents=True, exist_ok=True)
    for name, rep in reports.items():
        (round_dir / f"{name}.json").write_text(
            json.dumps(rep, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
        )

    state.setdefault("red_team_rounds", {})[str(round_num)] = {
        k: {"status": v["status"], "finding_count": len(v["findings"])}
        for k, v in reports.items()
    }
    state["status"] = "J1_PENDING"
    write_state(root, state)
    print(f"RECORDED_BLIND_RED_TEAM round={round_num} -> status=J1_PENDING")
    return 0


def is_none_ev_fix(val: Any) -> bool:
    return val is None or val == "NONE" or val == ""


def cmd_record_j1(args: argparse.Namespace) -> int:
    root = Path(args.root).resolve()
    state = read_state(root)
    round_num = int(state.get("round", 0))
    max_rounds = int(state.get("max_rounds", 2))

    j1 = load_json_or_fenced(Path(args.verdict_file))

    # Iron Law 2: Edge Protection MUST be true
    if j1.get("Edge_Protected") is not True:
        raise ValueError("J1 Iron Law Violation: `Edge_Protected` MUST be explicitly `true`.")

    p0_list = j1.get("validated_p0_list")
    if not isinstance(p0_list, list):
        raise ValueError("`validated_p0_list` must be a JSON array.")

    # Iron Law 3: Bounded Fix Cap (at most 1 P1/P2 EV fix)
    ev_fix = j1.get("single_top1_ev_fix", "NONE")
    if isinstance(ev_fix, list):
        raise ValueError(
            "J1 Bounded Fix Cap Violation: `single_top1_ev_fix` must be a single item or 'NONE', never a list."
        )

    dismissed = j1.get("dismissed_ids")
    if not isinstance(dismissed, list):
        raise ValueError("`dismissed_ids` must be a JSON array.")

    verdict = j1.get("verdict")
    if verdict not in {"PASS_TO_RELEASE", "REWORK_REQUIRED", "ESCALATE_DECISION_MAKER"}:
        raise ValueError(f"Unknown J1 verdict: `{verdict}`.")

    # Iron Law 1: Zero Mandatory Rejection Quota
    if len(p0_list) == 0 and is_none_ev_fix(ev_fix):
        if verdict != "PASS_TO_RELEASE":
            raise ValueError(
                "J1 Zero Quota Violation: When `validated_p0_list` is empty and "
                "`single_top1_ev_fix` is 'NONE', verdict MUST be `PASS_TO_RELEASE`."
            )

    if verdict == "PASS_TO_RELEASE" and len(p0_list) > 0:
        raise ValueError("Cannot issue `PASS_TO_RELEASE` while `validated_p0_list` is non-empty.")

    # Iron Law 4: Two-Round Rework Circuit Breaker (MAX_ROUNDS = 2)
    if round_num >= max_rounds and len(p0_list) > 0:
        if verdict != "ESCALATE_DECISION_MAKER":
            raise ValueError(
                f"J1 Circuit Breaker Violation: round={round_num} reached MAX_ROUNDS={max_rounds} "
                "with unresolved P0s; verdict MUST be `ESCALATE_DECISION_MAKER`."
            )

    j1["round"] = round_num
    round_dir = root / "pipeline" / "runs" / state["proposal_id"] / f"round_{round_num}"
    round_dir.mkdir(parents=True, exist_ok=True)
    (round_dir / "j1-verdict.json").write_text(
        json.dumps(j1, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )
    state.setdefault("j1_history", []).append(j1)

    if verdict == "PASS_TO_RELEASE":
        violations = evaluate_cartridge_policy(root)
        if violations:
            raise ValueError(
                "Cannot mark `PASS_TO_RELEASE` while Cartridge deterministic policy checks fail: "
                + "; ".join(violations)
            )
        state["status"] = "PASS_TO_RELEASE"
    elif verdict == "ESCALATE_DECISION_MAKER":
        state["status"] = "AWAITING_DECISION_MAKER"
    elif verdict == "REWORK_REQUIRED":
        if round_num >= max_rounds:
            raise ValueError(
                f"Circuit Breaker: round={round_num} reached MAX_ROUNDS={max_rounds}; rework forbidden."
            )
        state["round"] = round_num + 1
        state["status"] = "REWORK_REQUIRED"

    write_state(root, state)
    print(f"RECORDED_J1_VERDICT round={round_num} verdict={verdict} -> status={state['status']}")
    return 0


def cmd_check_policy(args: argparse.Namespace) -> int:
    root = Path(args.root).resolve()
    violations = evaluate_cartridge_policy(root)
    if violations:
        for v in violations:
            print(f"VIOLATION: {v}")
        return 1
    print("POLICY_OK: Zero Cartridge policy violations detected.")
    return 0


def cmd_status(args: argparse.Namespace) -> int:
    root = Path(args.root).resolve()
    sp = state_file(root)
    if not sp.is_file():
        print("STATUS: IDLE (no active pipeline/state.json)")
        return 0
    state = read_state(root)
    print(
        json.dumps(
            {
                "proposal_id": state.get("proposal_id"),
                "status": state.get("status"),
                "round": state.get("round"),
                "max_rounds": state.get("max_rounds"),
                "has_verbatim_notes": bool(state.get("Verbatim_Notes")),
                "updated_at": state.get("updated_at"),
            },
            indent=2,
            ensure_ascii=False,
        )
    )
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="Automated Enterprise Governance Workflow CLI.")
    parser.add_argument("--root", default=".", help="Workspace root directory (default: current directory).")
    sub = parser.add_subparsers(dest="cmd", required=True)

    p_init = sub.add_parser("init", help="Initialize pipeline state for a new proposal.")
    p_init.add_argument("--proposal-id", required=True)
    p_init.add_argument("--force", action="store_true")
    p_init.set_defaults(func=cmd_init)

    p_s2 = sub.add_parser("record-s2", help="Validate and record S2 4D Strategy Gate verdict.")
    p_s2.add_argument("--verdict-file", required=True)
    p_s2.add_argument("--verbatim-notes", default=None)
    p_s2.set_defaults(func=cmd_record_s2)

    p_app = sub.add_parser("approve-s2", help="Record exact human decision-maker Verbatim_Notes.")
    p_app.add_argument("--verbatim-notes", required=True)
    p_app.set_defaults(func=cmd_approve_s2)

    p_rt = sub.add_parser("record-redteam", help="Record parallel blind R1-R3 Red Team reports.")
    p_rt.add_argument("--r1", required=True)
    p_rt.add_argument("--r2", required=True)
    p_rt.add_argument("--r3", required=True)
    p_rt.set_defaults(func=cmd_record_redteam)

    p_j1 = sub.add_parser("record-j1", help="Validate and record J1 Neutral Assessor verdict.")
    p_j1.add_argument("--verdict-file", required=True)
    p_j1.set_defaults(func=cmd_record_j1)

    p_pol = sub.add_parser("check-policy", help="Run deterministic AGENTS.md Cartridge checks.")
    p_pol.set_defaults(func=cmd_check_policy)

    p_st = sub.add_parser("status", help="Show active pipeline status checkpoint.")
    p_st.set_defaults(func=cmd_status)

    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    try:
        return args.func(args)
    except Exception as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
