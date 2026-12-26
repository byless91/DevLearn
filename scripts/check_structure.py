"""Offline ratchet checker for source file size, function length, and React hook counts.

Enforces two invariants across backend/app, agent/src, and frontend/src:
1. Tracked legacy/hotspot files in tooling/structure_baseline.json may never exceed their recorded baseline.
2. Any untracked (new) source file must stay within the hard limits in `newFileLimits`.

Inline exemptions:
- File-level: include `# structure-ok: <reason>` or `// structure-ok: <reason>` within the first 5 lines.
- Function-level: include that marker on the declaration line or within the 2 lines immediately above it.
"""

from __future__ import annotations

import argparse
import ast
import json
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
BASELINE_PATH = ROOT / "tooling" / "structure_baseline.json"

SCAN_DIRS = (
    ("backend/app", (".py",)),
    ("agent/src", (".ts",)),
    ("frontend/src", (".ts", ".tsx")),
)
IGNORED_FILES = {
    "frontend/src/schema.d.ts",
}
CORE_HOTSPOTS = {
    "frontend/src/Workspace.tsx",
    "frontend/src/Tutor.tsx",
    "frontend/src/TutorThread.tsx",
    "frontend/src/Author.tsx",
    "frontend/src/LessonPane.tsx",
    "frontend/src/Graph.tsx",
    "agent/src/session.ts",
    "backend/app/runs.py",
    "backend/app/author.py",
    "backend/app/zone_bundles.py",
    "backend/app/project_sources.py",
    "backend/app/zones.py",
}
DEFAULT_NEW_FILE_LIMITS = {
    "maxLines": 600,
    "maxPyFunctionLines": 150,
    "maxTsFunctionLines": 200,
    "maxUseState": 25,
    "maxUseEffect": 12,
}

EXEMPT_RE = re.compile(r"(?:#|//)\s*structure-ok:\s*\S+")
USE_STATE_RE = re.compile(r"\buseState\s*(?:<|\()")
USE_EFFECT_RE = re.compile(r"\buseEffect\s*\(")
TS_FUNC_DECL_RE = re.compile(
    r"^(?:export\s+(?:default\s+)?)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\b"
)
TS_ARROW_DECL_RE = re.compile(
    r"^(?:export\s+)?const\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s+)?(?:\(|[A-Za-z_$][\w$]*\s*=>)"
)


def _has_file_exemption(lines: list[str]) -> bool:
    return any(EXEMPT_RE.search(line) for line in lines[:5])


def _has_decl_exemption(lines: list[str], start_line: int) -> bool:
    lo = max(0, start_line - 3)
    hi = min(len(lines), start_line)
    return any(EXEMPT_RE.search(lines[idx]) for idx in range(lo, hi))


def _strip_ts_comments_and_strings(text: str) -> str:
    """Replace comments, strings, and regex literals with spaces while preserving newlines."""
    out: list[str] = []
    i = 0
    n = len(text)
    state = "code"
    last_sig = ""
    in_regex_class = False
    while i < n:
        ch = text[i]
        nxt = text[i + 1] if i + 1 < n else ""
        if state == "code":
            if ch == "/" and nxt == "/":
                state = "line_comment"
                out.extend((" ", " "))
                i += 2
                continue
            if ch == "/" and nxt == "*":
                state = "block_comment"
                out.extend((" ", " "))
                i += 2
                continue
            if ch == "/" and last_sig in ("", "(", "=", ",", ":", ";", "[", "!", "&", "|", "?", "{", "}", "\n"):
                # Likely regex literal (not division or JSX closing tag </).
                if nxt not in ("/", "*", ">") and last_sig != "<":
                    state = "regex"
                    in_regex_class = False
                    out.append(" ")
                    i += 1
                    continue
            if ch in ("'", '"', "`"):
                state = ch
                out.append(" ")
                last_sig = ch
                i += 1
                continue
            out.append(ch)
            if not ch.isspace() or ch == "\n":
                last_sig = ch
            i += 1
        elif state == "regex":
            if ch == "\\" and i + 1 < n:
                out.append("\n" if nxt == "\n" else " ")
                out.append(" ")
                i += 2
                continue
            if ch == "\n":
                state = "code"
                out.append("\n")
                last_sig = "\n"
            elif ch == "[" and not in_regex_class:
                in_regex_class = True
                out.append(" ")
            elif ch == "]" and in_regex_class:
                in_regex_class = False
                out.append(" ")
            elif ch == "/" and not in_regex_class:
                state = "code"
                out.append(" ")
                last_sig = "/"
            else:
                out.append(" ")
            i += 1
        elif state == "line_comment":
            if ch == "\n":
                state = "code"
                out.append("\n")
                last_sig = "\n"
            else:
                out.append(" ")
            i += 1
        elif state == "block_comment":
            if ch == "*" and nxt == "/":
                state = "code"
                out.extend((" ", " "))
                i += 2
            else:
                out.append("\n" if ch == "\n" else " ")
                i += 1
        else:
            if ch == "\\" and i + 1 < n:
                out.append("\n" if nxt == "\n" else " ")
                out.append(" ")
                i += 2
                continue
            if ch == state:
                state = "code"
                out.append(" ")
            else:
                out.append("\n" if ch == "\n" else " ")
            i += 1
    return "".join(out)


def _analyze_python(path: Path) -> dict:
    raw = path.read_text(encoding="utf-8")
    lines = raw.splitlines()
    tree = ast.parse(raw, filename=str(path))
    max_fn = 0
    max_fn_name = ""
    for node in ast.walk(tree):
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            if _has_decl_exemption(lines, node.lineno):
                continue
            end_line = getattr(node, "end_lineno", node.lineno) or node.lineno
            length = end_line - node.lineno + 1
            if length > max_fn:
                max_fn = length
                max_fn_name = node.name
    return {
        "kind": "py",
        "lines": len(lines),
        "fileExempt": _has_file_exemption(lines),
        "maxFunctionLines": max_fn,
        "maxFunctionName": max_fn_name,
    }


def _analyze_ts(path: Path) -> dict:
    raw = path.read_text(encoding="utf-8")
    lines = raw.splitlines()
    clean = _strip_ts_comments_and_strings(raw)
    clean_lines = clean.splitlines()
    # Pad clean_lines to lines length if trailing empty line differs.
    while len(clean_lines) < len(lines):
        clean_lines.append("")

    max_fn = 0
    max_fn_name = ""
    brace_depth = 0
    paren_depth = 0
    # active dict tracks a top-level function/arrow from declaration through its body closing brace.
    active: dict | None = None

    for idx, clean_line in enumerate(clean_lines):
        lineno = idx + 1
        stripped = clean_line.strip()
        if active is None and brace_depth == 0 and paren_depth == 0 and stripped:
            m_func = TS_FUNC_DECL_RE.match(stripped)
            m_arrow = None if m_func else TS_ARROW_DECL_RE.match(stripped)
            m = m_func or m_arrow
            if m and not _has_decl_exemption(lines, lineno):
                active = {
                    "name": m.group(1),
                    "start": lineno,
                    "is_arrow": m_arrow is not None,
                    "saw_params": False,
                    "saw_arrow": False,
                    "in_body": False,
                    "body_target_depth": 0,
                }

        i = 0
        line_len = len(clean_line)
        while i < line_len:
            ch = clean_line[i]
            nxt = clean_line[i + 1] if i + 1 < line_len else ""
            if ch == "(":
                paren_depth += 1
                if active is not None and not active["in_body"]:
                    active["saw_params"] = True
            elif ch == ")":
                paren_depth = max(0, paren_depth - 1)
            elif ch == "=" and nxt == ">":
                if active is not None and not active["in_body"] and paren_depth == 0:
                    active["saw_arrow"] = True
                i += 2
                continue
            elif ch == "{":
                brace_depth += 1
                if active is not None and not active["in_body"] and paren_depth == 0:
                    ready = (
                        active["saw_arrow"]
                        if active["is_arrow"]
                        else active["saw_params"]
                    )
                    if ready:
                        active["in_body"] = True
                        active["body_target_depth"] = brace_depth - 1
            elif ch == "}":
                brace_depth = max(0, brace_depth - 1)
                if active is not None and active["in_body"] and brace_depth == active["body_target_depth"]:
                    length = lineno - active["start"] + 1
                    if length > max_fn:
                        max_fn = length
                        max_fn_name = active["name"]
                    active = None
            elif ch == ";" and active is not None and not active["in_body"] and paren_depth == 0 and brace_depth == 0:
                # Declaration without block body (e.g. concise expression arrow or overload signature).
                active = None
            i += 1

    result: dict = {
        "kind": "ts",
        "lines": len(lines),
        "fileExempt": _has_file_exemption(lines),
        "maxFunctionLines": max_fn,
        "maxFunctionName": max_fn_name,
    }
    if path.suffix == ".tsx":
        result["useState"] = len(USE_STATE_RE.findall(clean))
        result["useEffect"] = len(USE_EFFECT_RE.findall(clean))
    return result


def collect_metrics() -> dict[str, dict]:
    metrics: dict[str, dict] = {}
    for rel_dir, exts in SCAN_DIRS:
        base = ROOT / rel_dir
        if not base.exists():
            continue
        for file_path in sorted(base.rglob("*")):
            if not file_path.is_file() or file_path.suffix not in exts:
                continue
            rel = file_path.relative_to(ROOT).as_posix()
            if rel in IGNORED_FILES:
                continue
            metrics[rel] = _analyze_python(file_path) if file_path.suffix == ".py" else _analyze_ts(file_path)
    return metrics


def build_baseline(metrics: dict[str, dict], limits: dict[str, int]) -> dict:
    tracked: dict[str, dict[str, int]] = {}
    for rel, m in sorted(metrics.items()):
        fn_limit = limits["maxPyFunctionLines"] if m["kind"] == "py" else limits["maxTsFunctionLines"]
        exceeds = (
            m["lines"] > limits["maxLines"]
            or m["maxFunctionLines"] > fn_limit
            or m.get("useState", 0) > limits["maxUseState"]
            or m.get("useEffect", 0) > limits["maxUseEffect"]
        )
        if rel in CORE_HOTSPOTS or exceeds:
            entry: dict[str, int] = {
                "maxLines": m["lines"],
                "maxFunctionLines": m["maxFunctionLines"],
            }
            if "useState" in m:
                entry["maxUseState"] = m["useState"]
                entry["maxUseEffect"] = m["useEffect"]
            tracked[rel] = entry
    return {
        "newFileLimits": limits,
        "trackedHotspots": tracked,
    }


def check_against_baseline(metrics: dict[str, dict], baseline: dict) -> list[str]:
    limits = baseline["newFileLimits"]
    tracked = baseline["trackedHotspots"]
    errors: list[str] = []

    for rel, m in sorted(metrics.items()):
        entry = tracked.get(rel)
        if entry is not None:
            if not m["fileExempt"] and m["lines"] > entry["maxLines"]:
                errors.append(
                    f"{rel}: lines {m['lines']} exceeds baseline {entry['maxLines']}"
                )
            if m["maxFunctionLines"] > entry["maxFunctionLines"]:
                errors.append(
                    f"{rel}: longest function '{m['maxFunctionName']}' is {m['maxFunctionLines']} lines, exceeds baseline {entry['maxFunctionLines']}"
                )
            if "maxUseState" in entry and m.get("useState", 0) > entry["maxUseState"]:
                errors.append(
                    f"{rel}: useState count {m.get('useState', 0)} exceeds baseline {entry['maxUseState']}"
                )
            if "maxUseEffect" in entry and m.get("useEffect", 0) > entry["maxUseEffect"]:
                errors.append(
                    f"{rel}: useEffect count {m.get('useEffect', 0)} exceeds baseline {entry['maxUseEffect']}"
                )
        else:
            if not m["fileExempt"] and m["lines"] > limits["maxLines"]:
                errors.append(
                    f"{rel}: new/untracked file has {m['lines']} lines, exceeds hard limit {limits['maxLines']}"
                )
            fn_limit = limits["maxPyFunctionLines"] if m["kind"] == "py" else limits["maxTsFunctionLines"]
            if m["maxFunctionLines"] > fn_limit:
                errors.append(
                    f"{rel}: function '{m['maxFunctionName']}' has {m['maxFunctionLines']} lines, exceeds hard limit {fn_limit}"
                )
            if m.get("useState", 0) > limits["maxUseState"]:
                errors.append(
                    f"{rel}: useState count {m['useState']} exceeds hard limit {limits['maxUseState']}"
                )
            if m.get("useEffect", 0) > limits["maxUseEffect"]:
                errors.append(
                    f"{rel}: useEffect count {m['useEffect']} exceeds hard limit {limits['maxUseEffect']}"
                )
    return errors


def load_baseline_from_ref(ref_or_path: str) -> dict:
    """Load a structure baseline JSON from either a filesystem path or a Git ref."""
    candidate = Path(ref_or_path)
    if candidate.is_file():
        return json.loads(candidate.read_text(encoding="utf-8"))
    if not candidate.is_absolute() and (ROOT / candidate).is_file():
        return json.loads((ROOT / candidate).read_text(encoding="utf-8"))
    rel_baseline = BASELINE_PATH.relative_to(ROOT).as_posix()
    proc = subprocess.run(
        ["git", "show", f"{ref_or_path}:{rel_baseline}"],
        cwd=ROOT,
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
    )
    if proc.returncode != 0:
        detail = proc.stderr.strip() or f"exit code {proc.returncode}"
        raise ValueError(f"Unable to load baseline from '{ref_or_path}': {detail}")
    return json.loads(proc.stdout)


def check_baseline_ratchet(base_baseline: dict, current_baseline: dict) -> list[str]:
    """Verify current_baseline never relaxes newFileLimits or trackedHotspots vs base_baseline."""
    errors: list[str] = []
    base_limits = base_baseline.get("newFileLimits") or {}
    cur_limits = current_baseline.get("newFileLimits") or {}
    for key, base_val in sorted(base_limits.items()):
        if key not in cur_limits:
            errors.append(f"newFileLimits.{key}: removed from baseline (was {base_val})")
        elif cur_limits[key] > base_val:
            errors.append(f"newFileLimits.{key}: relaxed from {base_val} to {cur_limits[key]}")

    base_tracked = base_baseline.get("trackedHotspots") or {}
    cur_tracked = current_baseline.get("trackedHotspots") or {}
    for rel in sorted(set(cur_tracked) - set(base_tracked)):
        errors.append(
            f"{rel}: newly added to trackedHotspots (not in base baseline); keep new files within newFileLimits"
        )
    for rel, cur_entry in sorted(cur_tracked.items()):
        base_entry = base_tracked.get(rel)
        if base_entry is None:
            continue
        for metric in ("maxLines", "maxFunctionLines", "maxUseState", "maxUseEffect"):
            if metric not in base_entry:
                continue
            if metric not in cur_entry:
                errors.append(f"{rel}: {metric} removed from trackedHotspots entry (was {base_entry[metric]})")
            elif cur_entry[metric] > base_entry[metric]:
                errors.append(f"{rel}: {metric} relaxed from {base_entry[metric]} to {cur_entry[metric]}")
    return errors


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Check DevLearn source structure ratchet.")
    parser.add_argument(
        "--write-baseline",
        action="store_true",
        help="Write current measurements to tooling/structure_baseline.json",
    )
    parser.add_argument(
        "--baseline",
        default=None,
        help="Path to the current structure baseline JSON (default: tooling/structure_baseline.json)",
    )
    parser.add_argument(
        "--check-ratchet",
        metavar="REF_OR_PATH",
        default=None,
        help="Verify the current baseline never relaxes limits or adds trackedHotspots compared to a Git ref or JSON path",
    )
    args = parser.parse_args(argv)

    metrics = collect_metrics()
    baseline_path = Path(args.baseline) if args.baseline else BASELINE_PATH
    if not baseline_path.is_absolute():
        baseline_path = ROOT / baseline_path

    if args.write_baseline:
        baseline_path.parent.mkdir(parents=True, exist_ok=True)
        baseline = build_baseline(metrics, dict(DEFAULT_NEW_FILE_LIMITS))
        baseline_path.write_text(json.dumps(baseline, indent=2) + "\n", encoding="utf-8")
        print(
            f"Wrote structure baseline for {len(baseline['trackedHotspots'])} tracked files "
            f"(scanned {len(metrics)} source files)."
        )
        return 0

    if not baseline_path.exists():
        print(f"Missing baseline file: {baseline_path}", file=sys.stderr)
        return 2

    baseline = json.loads(baseline_path.read_text(encoding="utf-8"))
    errors = check_against_baseline(metrics, baseline)
    if args.check_ratchet:
        try:
            base_baseline = load_baseline_from_ref(args.check_ratchet)
        except (OSError, ValueError, json.JSONDecodeError) as exc:
            print(f"Structure ratchet comparison failed: {exc}", file=sys.stderr)
            return 2
        errors.extend(check_baseline_ratchet(base_baseline, baseline))

    if errors:
        print("Structure ratchet check failed:", file=sys.stderr)
        for item in errors:
            print(f"  - {item}", file=sys.stderr)
        return 1

    ratchet_note = f", ratchet verified against {args.check_ratchet}" if args.check_ratchet else ""
    print(
        f"Structure check passed ({len(metrics)} files scanned, "
        f"{len(baseline['trackedHotspots'])} tracked hotspots within baseline{ratchet_note})."
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
