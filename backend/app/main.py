from contextlib import asynccontextmanager
from pathlib import Path
from typing import Literal
import os

from fastapi import FastAPI, HTTPException, Request, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from .security import Pairing, guard
from .runs import Manager, router


@asynccontextmanager
async def lifespan(app):
    app.state.auth = Pairing()
    print(f"DevLearn 一次性配对码（5 分钟内有效） {app.state.auth.code}", flush=True)
    directory = Path(os.environ.get("DEVLEARN_DATA_DIR") or Path.home() / ".devlearn")
    app.state.manager = Manager(directory)
    try:
        await app.state.manager.worker.open()
        yield
    finally:
        await app.state.manager.worker.close()
        app.state.manager.history.db.close()


app = FastAPI(lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)
app.middleware("http")(guard)
app.include_router(router)


class PairCode(BaseModel):
    code: str = Field(min_length=1, max_length=128)


@app.post("/api/pair")
async def pair(body: PairCode, request: Request, response: Response):
    auth = request.app.state.auth
    if not auth.redeem(body.code):
        raise HTTPException(403, "配对码错误、过期或已使用，请检查启动终端")
    response.set_cookie(
        "devlearn", auth.cookie, httponly=True, samesite="strict", path="/api"
    )
    return {"csrf": auth.csrf}


@app.get("/api/health")
async def health(request: Request):
    return {"status": "ready", "csrf": request.app.state.auth.csrf}


@app.get("/api/history")
async def history(
    request: Request,
    workspace: Literal["practice-a", "practice-b"],
    step: Literal["loop", "tools"],
):
    return request.app.state.manager.history.recent(workspace, step)


dist = Path(__file__).resolve().parents[2] / "frontend" / "dist"
if dist.is_dir():
    app.mount("/", StaticFiles(directory=dist, html=True), name="workspace")
