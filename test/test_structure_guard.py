"""Offline regression tests for scripts/check_structure.py ratchet guardrails (P42-0 R6)."""

from __future__ import annotations

import copy
import json
import subprocess
import sys
from pathlib import Path

from scripts import check_structure as cs

ROOT = Path(__file__).resolve().parents[1]


def _sample_baseline() -> dict:
    return {
        "newFileLimits": {
            "maxLines": 600,
            "maxPyFunctionLines": 150,
            "maxTsFunctionLines": 200,
            "maxUseState": 25,
            "maxUseEffect": 12,
        },
        "trackedHotspots": {
            "backend/app/runs.py": {"maxLines": 1255, "maxFunctionLines": 106},
            "frontend/src/Tutor.tsx": {
                "maxLines": 2044,
                "maxFunctionLines": 1875,
                "maxUseState": 28,
                "maxUseEffect": 11,
            },
            "frontend/src/NodeStudy.tsx": {
                "maxLines": 783,
                "maxFunctionLines": 631,
                "maxUseState": 15,
                "maxUseEffect": 6,
            },
        },
    }


def test_r6_ratchet_allows_convergence_and_identical_baseline():
    base = _sample_baseline()
    assert cs.check_baseline_ratchet(base, copy.deepcopy(base)) == []

    tightened = copy.deepcopy(base)
    tightened["trackedHotspots"]["backend/app/runs.py"]["maxLines"] = 1200
    tightened["trackedHotspots"]["frontend/src/Tutor.tsx"]["maxUseState"] = 24
    tightened["newFileLimits"]["maxLines"] = 580
    assert cs.check_baseline_ratchet(base, tightened) == []


def test_r6_ratchet_allows_hotspot_graduation_removal():
    base = _sample_baseline()
    graduated = copy.deepcopy(base)
    graduated["trackedHotspots"].pop("frontend/src/NodeStudy.tsx")
    assert cs.check_baseline_ratchet(base, graduated) == []


def test_r6_ratchet_rejects_new_untracked_hotspot_entry():
    base = _sample_baseline()
    bloated = copy.deepcopy(base)
    bloated["trackedHotspots"]["frontend/src/NewGiant.tsx"] = {
        "maxLines": 720,
        "maxFunctionLines": 250,
        "maxUseState": 20,
        "maxUseEffect": 5,
    }
    errors = cs.check_baseline_ratchet(base, bloated)
    assert len(errors) == 1
    assert "frontend/src/NewGiant.tsx" in errors[0]
    assert "newly added to trackedHotspots" in errors[0]


def test_r6_ratchet_rejects_hotspot_threshold_relaxation():
    base = _sample_baseline()
    for field, new_val in (
        ("maxLines", 2045),
        ("maxFunctionLines", 1876),
        ("maxUseState", 29),
        ("maxUseEffect", 12),
    ):
        relaxed = copy.deepcopy(base)
        relaxed["trackedHotspots"]["frontend/src/Tutor.tsx"][field] = new_val
        errors = cs.check_baseline_ratchet(base, relaxed)
        assert errors, f"expected relaxation error for {field}"
        assert field in errors[0]


def test_r6_ratchet_rejects_new_file_limits_relaxation():
    base = _sample_baseline()
    for key in ("maxLines", "maxPyFunctionLines", "maxTsFunctionLines", "maxUseState", "maxUseEffect"):
        relaxed = copy.deepcopy(base)
        relaxed["newFileLimits"][key] += 1
        errors = cs.check_baseline_ratchet(base, relaxed)
        assert errors, f"expected relaxation error for newFileLimits.{key}"
        assert f"newFileLimits.{key}" in errors[0]


def test_r6_cli_check_ratchet_passes_head_and_rejects_relaxed_copy(tmp_path):
    ok = subprocess.run(
        [sys.executable, str(ROOT / "scripts" / "check_structure.py"), "--check-ratchet", "HEAD"],
        cwd=str(ROOT),
        capture_output=True,
        text=True,
        check=False,
    )
    assert ok.returncode == 0, ok.stderr
    assert "ratchet verified against HEAD" in ok.stdout

    current_baseline = json.loads((ROOT / "tooling" / "structure_baseline.json").read_text(encoding="utf-8"))
    head_baseline = cs.load_baseline_from_ref("HEAD")
    relaxed = copy.deepcopy(current_baseline)
    relaxed["trackedHotspots"]["backend/app/runs.py"]["maxLines"] = (
        max(
            current_baseline["trackedHotspots"]["backend/app/runs.py"]["maxLines"],
            head_baseline["trackedHotspots"]["backend/app/runs.py"]["maxLines"],
        )
        + 10
    )
    bad_path = tmp_path / "relaxed_baseline.json"
    bad_path.write_text(json.dumps(relaxed, indent=2) + "\n", encoding="utf-8")

    bad = subprocess.run(
        [
            sys.executable,
            str(ROOT / "scripts" / "check_structure.py"),
            "--baseline",
            str(bad_path),
            "--check-ratchet",
            "HEAD",
        ],
        cwd=str(ROOT),
        capture_output=True,
        text=True,
        check=False,
    )
    assert bad.returncode == 1
    assert "backend/app/runs.py: maxLines relaxed" in bad.stderr
