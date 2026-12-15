"""Windows single-process entry point. Reserve the port before touching persistent state."""

from collections.abc import Mapping, Sequence
from io import TextIOWrapper
import os
from pathlib import Path
from shutil import which
import socket
import sys

import uvicorn

from backend.app.bridge import find_node

ROOT = Path(__file__).resolve().parents[1]
_DEFAULT_WHICH = which


def preflight(root: Path):
    for relative in ("frontend/dist/index.html", "agent/dist/index.js"):
        if not (root / relative).is_file():
            raise SystemExit(f"DevLearn 构建产物缺失（{relative}）。请在项目根目录运行 pnpm build。")
    node = find_node(root, which=which) if which is not _DEFAULT_WHICH else find_node(root)
    if not node:
        raise SystemExit(
            "DevLearn 未找到 Node.js。请确认便携包 runtime/node/node.exe 完整，或按 README 安装 Node 24。"
        )


def should_open_browser(
    argv: Sequence[str],
    env: Mapping[str, str],
    stdout_isatty: bool,
) -> bool:
    if "--no-browser" in argv or env.get("DEVLEARN_NO_BROWSER") == "1":
        return False
    if "--open" in argv:
        return True
    return bool(stdout_isatty)


def main(argv: Sequence[str] | None = None):
    args = sys.argv[1:] if argv is None else list(argv)
    if any(arg.startswith(("--backup", "--restore", "--into")) for arg in args):
        from backend.app.maintenance import maintenance
        # Redirected Windows streams can inherit a code page that cannot print
        # the maintenance message after a snapshot has already been written.
        for stream in (sys.stdout, sys.stderr):
            if isinstance(stream, TextIOWrapper) and not stream.isatty():
                stream.reconfigure(encoding="utf-8", errors=stream.errors)
        return maintenance(args)
    preflight(ROOT)
    stdout_isatty = bool(getattr(sys.stdout, "isatty", lambda: False)())
    os.environ["DEVLEARN_AUTO_OPEN_BROWSER"] = (
        "1" if should_open_browser(args, os.environ, stdout_isatty) else "0"
    )
    address = ("127.0.0.1", 8765)
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as listener:
        if hasattr(socket, "SO_EXCLUSIVEADDRUSE"):
            listener.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        try:
            listener.bind(address)
        except OSError as error:
            raise SystemExit(
                "DevLearn 无法绑定 127.0.0.1:8765，请检查是否已经启动。"
            ) from error
        config = uvicorn.Config(
            "backend.app.main:app", loop="asyncio", workers=1, access_log=False,
            timeout_graceful_shutdown=3,
        )
        print("DevLearn  http://127.0.0.1:8765", flush=True)
        try:
            uvicorn.Server(config).run(sockets=[listener])
        except KeyboardInterrupt:
            # Uvicorn replays Ctrl+C after its lifespan shutdown completes.
            pass


if __name__ == "__main__":
    main()
