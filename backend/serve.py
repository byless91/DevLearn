"""Windows single-process entry point. Reserve the port before touching persistent state."""

import socket
from pathlib import Path
from shutil import which

import uvicorn

ROOT = Path(__file__).resolve().parents[1]


def preflight(root: Path):
    for relative in ("frontend/dist/index.html", "agent/dist/index.js"):
        if not (root / relative).is_file():
            raise SystemExit(f"DevLearn 构建产物缺失（{relative}）。请在项目根目录运行 pnpm build。")
    if not which("node"):
        raise SystemExit("DevLearn 未找到 Node.js。请按 README 配置运行环境。")


def main():
    preflight(ROOT)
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
