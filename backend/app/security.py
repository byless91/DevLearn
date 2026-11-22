import secrets
import os
import time

from fastapi import Request
from starlette.responses import JSONResponse

HOSTS = {"127.0.0.1:8765"}
if os.environ.get("DEVLEARN_DEV_PROXY") == "1":
    HOSTS.add("127.0.0.1:5173")
ORIGINS = {"http://" + host for host in HOSTS}


class Pairing:
    def __init__(self):
        self.code = secrets.token_urlsafe(12)
        self.deadline = time.monotonic() + 300
        self.attempts = 5
        self.cookie = None
        self.csrf = None

    def redeem(self, candidate):
        if not self.code or self.attempts <= 0 or time.monotonic() >= self.deadline:
            return False
        self.attempts -= 1
        if not secrets.compare_digest(candidate.encode(), self.code.encode()):
            return False
        self.code = None
        self.cookie = secrets.token_urlsafe(32)
        self.csrf = secrets.token_urlsafe(32)
        return True


async def guard(request: Request, call_next):
    def denied():
        return JSONResponse({"detail": "本机授权无效"}, status_code=403)

    if request.headers.get("host") not in HOSTS:
        return denied()
    origin = request.headers.get("origin")
    mutation = request.method not in {"GET", "HEAD"}
    if (origin is not None or mutation) and origin not in ORIGINS:
        return denied()
    if request.url.path.startswith("/api/") and request.url.path != "/api/pair":
        auth = request.app.state.auth
        if not auth.cookie or not secrets.compare_digest(
            request.cookies.get("devlearn", "").encode(), auth.cookie.encode()
        ):
            return denied()
        if mutation and not secrets.compare_digest(
            request.headers.get("x-csrf-token", "").encode(), auth.csrf.encode()
        ):
            return denied()
    response = await call_next(request)
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["Referrer-Policy"] = "no-referrer"
    response.headers["Content-Security-Policy"] = (
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
        "worker-src 'self'; connect-src 'self'; img-src 'self' data:; font-src 'self' data:; "
        "frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'self'"
    )
    response.headers["Cache-Control"] = "no-store"
    return response
