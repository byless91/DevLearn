"""Test harness that stops Uvicorn gracefully on parent stdin EOF."""

import asyncio
import os
import socket
import sys
from pathlib import Path

import uvicorn
from fastapi.staticfiles import StaticFiles

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from backend.app import security, tutor_settings
from backend.app.main import app


async def serve():
    if stub_port := os.environ.get("DEVLEARN_BROWSER_OLLAMA_STUB_PORT"):
        tutor_settings.OLLAMA_PROBE_URL = f"http://127.0.0.1:{int(stub_port)}/api/tags"
    server = uvicorn.Server(
        uvicorn.Config(
            app, host="127.0.0.1", port=8765, log_level="warning", timeout_graceful_shutdown=3,
        )
    )
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as listener:
        if hasattr(socket, "SO_EXCLUSIVEADDRUSE"):
            listener.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        static_dir = os.environ.get("DEVLEARN_BROWSER_STATIC_DIR")
        port = 0 if os.environ.get("DEVLEARN_DEV_PROXY") == "1" or static_dir else 8765
        listener.bind(("127.0.0.1", port))
        port = listener.getsockname()[1]
        if static_dir:
            # Isolate the production bundle and its loopback allowlist from the running app.
            host = f"127.0.0.1:{port}"
            security.HOSTS.add(host)
            security.ORIGINS.add("http://" + host)
            workspace = next(
                (route for route in app.routes if getattr(route, "name", None) == "workspace"),
                None,
            )
            if workspace is None:
                app.mount("/", StaticFiles(directory=static_dir, html=True), name="workspace")
            else:
                workspace.app = StaticFiles(directory=static_dir, html=True)
        task = asyncio.create_task(server.serve(sockets=[listener]))
        while not server.started and not task.done():
            await asyncio.sleep(0.03)
        if task.done():
            await task
            return
        initial = app.state.manager.worker.process
        print(f"READY {initial.pid} {port}", flush=True)
        await asyncio.to_thread(sys.stdin.readline)
        current = app.state.manager.worker.process
        server.should_exit = True
        await asyncio.wait_for(task, 10)
        for worker in {initial, current} - {None}:
            assert worker.returncode is not None
            print(f"WORKER_REAPED {worker.pid}", flush=True)


asyncio.run(serve())
