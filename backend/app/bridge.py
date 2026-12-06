import asyncio
import json
import os
from pathlib import Path
import shutil
import subprocess
import uuid

from .tutor_settings import CREDENTIALS_FILENAME, docode_key, plain_key

ROOT = Path(__file__).resolve().parents[2]
LIMIT = 262144


class Worker:
    def __init__(self, on_event, on_exit, directory, credentials_file=None):
        self.on_event = on_event
        self.on_exit = on_exit
        self.directory = Path(directory)
        self.credentials_file = (
            Path(credentials_file)
            if credentials_file is not None
            else self.directory.parent / CREDENTIALS_FILENAME
        )
        self.lock = asyncio.Lock()
        self.process = None
        self.credential_configured = False
        self.tasks = []

    async def open(self):
        self.directory.mkdir(parents=True, exist_ok=True)
        env = {
            k: v
            for k, v in os.environ.items()
            if k.upper()
            in {
                "PATH",
                "SYSTEMROOT",
                "WINDIR",
                "TEMP",
                "TMP",
                "USERPROFILE",
                "APPDATA",
                "LOCALAPPDATA",
                "HTTPS_PROXY",
                "HTTP_PROXY",
                "NO_PROXY",
                "SYSTEMDRIVE",
                "COMSPEC",
            }
        }
        for key_name in ("OPENAI_API_KEY", "DEEPSEEK_API_KEY", "DOCODE_API_KEY", "DEVLEARN_API_KEY"):
            val = plain_key(os.environ.get(key_name))
            if val:
                env[key_name] = val
        credential = docode_key()
        self.credential_configured = bool(credential)
        if credential and "DOCODE_API_KEY" not in env:
            env["DOCODE_API_KEY"] = credential
        env["DEVLEARN_CREDENTIALS_FILE"] = str(self.credentials_file.resolve())
        env["PI_OFFLINE"] = "1"
        env["PI_CODING_AGENT_DIR"] = str(self.directory.resolve())
        self.process = await asyncio.create_subprocess_exec(
            shutil.which("node") or "node",
            str(ROOT / "agent/dist/index.js"),
            cwd=self.directory,
            env=env,
            stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
            creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
            limit=LIMIT,
        )
        p = self.process
        self.tasks = [asyncio.create_task(self.drain_errors(p))]
        try:
            hello = json.loads(await asyncio.wait_for(p.stdout.readline(), 15))
            if hello != {"v": 1, "type": "ready", "sdk": "1.6.0"}:
                raise ValueError("Pi SDK 或协议版本不匹配")
            self.tasks.append(asyncio.create_task(self.read(p)))
        except BaseException:
            await self.close()
            raise

    async def drain_errors(self, p):
        while await p.stderr.read(8192):
            pass  # SDK diagnostics can contain provider payloads.

    async def read(self, p):
        try:
            while line := await p.stdout.readline():
                obj = json.loads(line)
                if (
                    not isinstance(obj, dict)
                    or obj.get("v") != 1
                    or not isinstance(obj.get("payload"), dict)
                ):
                    raise ValueError("invalid event")
                self.on_event(obj)
        except (ValueError, KeyError, UnicodeError):
            pass
        finally:
            if p.returncode is None and not p.stdout.at_eof():
                p.kill()
            try:
                await asyncio.wait_for(p.wait(), 2)
            except TimeoutError:
                if p.returncode is None:
                    p.kill()
                await p.wait()
            self.on_exit()

    async def send(self, kind, **fields):
        body = (
            json.dumps(
                {"v": 1, "requestId": uuid.uuid4().hex, "type": kind, **fields},
                ensure_ascii=False,
            ).encode()
            + b"\n"
        )
        if len(body) > LIMIT:
            raise ValueError("协议消息超长")
        async with self.lock:
            p = self.process
            if p is None or p.returncode is not None:
                raise RuntimeError("Worker 已退出")
            p.stdin.write(body)
            await asyncio.wait_for(p.stdin.drain(), 3)

    async def close(self):
        p = self.process
        if not p:
            return
        if p.returncode is None:
            try:
                await self.send("shutdown")
                p.stdin.close()
                await asyncio.wait_for(p.wait(), 5)
            except (TimeoutError, OSError, RuntimeError):
                if p.returncode is None:
                    p.kill()
                await p.wait()
        await asyncio.gather(*self.tasks, return_exceptions=True)
        self.process = None
