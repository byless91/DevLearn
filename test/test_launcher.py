import os
from pathlib import Path
import subprocess
import sys
import time

import httpx


def test_normal_entrypoint_and_second_launch(tmp_path):
    env = {
        **os.environ,
        "DEVLEARN_DATA_DIR": str(tmp_path),
        "PYTHONUTF8": "1",
        "DEVLEARN_DEV_PROXY": "0",
    }
    cmd = [sys.executable, "-m", "backend.serve"]
    server = subprocess.Popen(
        cmd, env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE, encoding="utf8"
    )
    try:
        assert "8765" in server.stdout.readline()
        auth_line = server.stdout.readline()
        assert "有效" in auth_line
        code = auth_line.split()[-1]
        base = "http://127.0.0.1:8765"
        with httpx.Client(
            base_url=base, headers={"Origin": base}, trust_env=False
        ) as c:
            for _ in range(70):
                try:
                    if c.get("/").status_code == 200:
                        break
                except httpx.ConnectError:
                    pass
                time.sleep(0.05)
            assert c.post("/api/pair", json={"code": code}).status_code == 200
            second = subprocess.run(
                cmd, env=env, capture_output=True, encoding="utf8", timeout=10
            )
            assert second.returncode != 0 and "无法绑定" in second.stderr
            assert c.get("/api/health").json()["status"] == "ready"
            assert (
                c.get(
                    "/api/health", headers={"Origin": "http://127.0.0.1:5173"}
                ).status_code
                == 403
            )
            assert (
                "frame-ancestors 'none'"
                in c.get("/").headers["Content-Security-Policy"]
            )
    finally:
        server.kill()
        server.wait(timeout=10)
