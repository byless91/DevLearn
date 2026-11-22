"""Test harness that stops Uvicorn gracefully on parent stdin EOF."""

import asyncio
import sys
from pathlib import Path

import uvicorn

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from backend.app.main import app


async def serve():
    server = uvicorn.Server(
        uvicorn.Config(app, host="127.0.0.1", port=8765, log_level="warning")
    )
    task = asyncio.create_task(server.serve())
    while not server.started and not task.done():
        await asyncio.sleep(0.03)
    if task.done():
        await task
        return
    child = app.state.manager.worker.process
    print(f"READY {child.pid}", flush=True)
    await asyncio.to_thread(sys.stdin.readline)
    server.should_exit = True
    await asyncio.wait_for(task, 10)
    assert child.returncode is not None
    print("WORKER_REAPED", flush=True)


asyncio.run(serve())
