"""Open the system folder dialog without granting a workspace binding."""

import asyncio
from base64 import b64encode
import os
from pathlib import Path
import subprocess

from fastapi import HTTPException

from .exercise_runner import Job


SCRIPT = """
$ErrorActionPreference = 'Stop'
if (-not [Environment]::UserInteractive) { exit 2 }
Add-Type -AssemblyName System.Windows.Forms
[Windows.Forms.Application]::EnableVisualStyles()
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$dialog = [Windows.Forms.FolderBrowserDialog]::new()
$owner = [Windows.Forms.Form]::new()
try {
    $dialog.Description = 'DevLearn'
    $dialog.ShowNewFolderButton = $false
    $owner.ShowInTaskbar = $false
    $owner.TopMost = $true
    $owner.Opacity = 0
    $owner.Show()
    if ($dialog.ShowDialog($owner) -eq [Windows.Forms.DialogResult]::OK) {
        [Console]::Write($dialog.SelectedPath)
    }
} finally {
    $dialog.Dispose()
    $owner.Dispose()
}
"""
COMMAND = b64encode(SCRIPT.encode("utf-16-le")).decode("ascii")
WINDOWS_ENV = {
    "SYSTEMROOT", "WINDIR", "SYSTEMDRIVE", "USERPROFILE", "APPDATA", "LOCALAPPDATA",
    "TEMP", "TMP", "USERNAME", "HOMEDRIVE", "HOMEPATH",
}
UNAVAILABLE = "无法打开 Windows 文件夹选择窗口，请手动输入绝对路径。"


class FolderPicker:
    def __init__(self):
        self.task: asyncio.Task[str | None] | None = None

    async def choose(self):
        if self.task is not None:
            raise HTTPException(409, "文件夹选择窗口已打开，请完成选择或取消。")
        self.task = asyncio.create_task(self.dialog())
        try:
            return await self.task
        finally:
            self.task = None

    async def close(self):
        if self.task is not None:
            self.task.cancel()
            await asyncio.gather(self.task, return_exceptions=True)

    async def dialog(self):
        system = os.environ.get("SystemRoot")
        if os.name != "nt" or not system:
            raise HTTPException(503, UNAVAILABLE)
        powershell = Path(system) / "System32" / "WindowsPowerShell" / "v1.0" / "powershell.exe"
        child = None
        try:
            with Job() as job:
                try:
                    child = await asyncio.create_subprocess_exec(
                        str(powershell), "-NoLogo", "-NoProfile", "-NonInteractive", "-STA",
                        "-EncodedCommand", COMMAND,
                        stdin=asyncio.subprocess.DEVNULL, stdout=asyncio.subprocess.PIPE,
                        stderr=asyncio.subprocess.DEVNULL, creationflags=subprocess.CREATE_NO_WINDOW,
                        env={key: value for key, value in os.environ.items() if key.upper() in WINDOWS_ENV},
                    )
                    job.assign(child.pid)
                    result, _ = await asyncio.wait_for(child.communicate(), 120)
                finally:
                    job.close()
                    if child is not None and child.returncode is None:
                        try:
                            child.kill()
                        except ProcessLookupError:
                            pass
                        await child.wait()
            if child.returncode != 0:
                raise HTTPException(503, UNAVAILABLE)
            return result.decode("utf-8") or None
        except (OSError, UnicodeError) as error:
            raise HTTPException(503, UNAVAILABLE) from error
        except TimeoutError as error:
            raise HTTPException(503, "等待文件夹选择超时，请重试或手动输入绝对路径。") from error
