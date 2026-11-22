import json
import subprocess
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


class WorkerTest(unittest.TestCase):
    def test_handshake_busy_and_close(self):
        start = {
            "v": 1,
            "requestId": "1",
            "runId": "a",
            "type": "start",
            "mode": "simulated",
            "context": {"objective": "工具调用"},
        }
        commands = [
            start,
            {**start, "runId": "b"},
            {"v": 1, "type": "shutdown", "requestId": "3"},
        ]
        p = subprocess.run(
            ["node", "agent/dist/index.js"],
            cwd=ROOT,
            input="".join(json.dumps(c) + "\n" for c in commands),
            text=True,
            encoding="utf8",
            capture_output=True,
            timeout=10,
        )
        self.assertEqual(p.returncode, 0, p.stderr)
        frames = [json.loads(line) for line in p.stdout.splitlines()]
        self.assertEqual(frames[0]["sdk"], "1.6.0")
        self.assertIn("rejected", [f["type"] for f in frames])
        self.assertEqual(frames[-1]["type"], "cancelled")

    def test_bad_frames(self):
        for frame in (b'{"v":2}\n', b'{"unterminated"', b"x" * 262145):
            p = subprocess.run(
                ["node", "agent/dist/index.js"],
                cwd=ROOT,
                input=frame,
                capture_output=True,
                timeout=10,
            )
            self.assertEqual(p.returncode, 1)
