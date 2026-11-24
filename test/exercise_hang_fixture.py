"""Trusted test fixture used only to exercise Windows process-tree cleanup."""
import os
from pathlib import Path
import subprocess
import sys
import time


if sys.stdin.buffer.read(1) != b"1":
    raise SystemExit(3)
child = subprocess.Popen([sys.executable, "-I", "-S", "-c", "import time; time.sleep(60)"])
Path(__file__).with_suffix(".pids").write_text(f"{os.getpid()} {child.pid}", encoding="ascii")
time.sleep(60)
