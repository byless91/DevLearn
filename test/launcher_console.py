"""Windows test harness for the real foreground launcher and console Ctrl+C."""
import ctypes
from ctypes import wintypes
import os
from pathlib import Path
import subprocess
import sys
import time


def launch(profile, output=subprocess.PIPE):
    environment = {**os.environ, "DEVLEARN_DATA_DIR": str(profile), "PYTHONUTF8": "1",
                   "DEVLEARN_DEV_PROXY": "0", "DOCODE_API_KEY": "P4_CONSOLE_OFFLINE_FIXTURE"}
    window = subprocess.STARTUPINFO()
    window.dwFlags = subprocess.STARTF_USESHOWWINDOW
    window.wShowWindow = subprocess.SW_HIDE
    return subprocess.Popen(
        [sys.executable, "-m", "backend.serve"], env=environment,
        stdout=output, stderr=subprocess.STDOUT, text=True, encoding="utf-8",
        creationflags=subprocess.CREATE_NEW_CONSOLE, startupinfo=window,
    )


def deliver_ctrl_c(pid):
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.FreeConsole()
    kernel.AttachConsole.argtypes = [wintypes.DWORD]
    kernel.SetConsoleCtrlHandler.argtypes = [ctypes.c_void_p, wintypes.BOOL]
    kernel.GenerateConsoleCtrlEvent.argtypes = [wintypes.DWORD, wintypes.DWORD]
    if not kernel.AttachConsole(pid):
        raise ctypes.WinError(ctypes.get_last_error())
    try:
        if not kernel.SetConsoleCtrlHandler(None, True):
            raise ctypes.WinError(ctypes.get_last_error())
        if not kernel.GenerateConsoleCtrlEvent(0, 0):  # CTRL_C_EVENT for this isolated console
            raise ctypes.WinError(ctypes.get_last_error())
        time.sleep(0.4)
    finally:
        kernel.FreeConsole()


def ctrl_c(server):
    subprocess.run(
        [sys._base_executable, __file__, "signal", str(server.pid)], check=True, timeout=5,
        capture_output=True, creationflags=subprocess.CREATE_NO_WINDOW,
    )


def serve_for_browser(output, stop_path):
    with Path(output).open("wb") as log:
        server = launch(os.environ["DEVLEARN_DATA_DIR"], log)
        try:
            while server.poll() is None and not Path(stop_path).exists():
                time.sleep(0.05)
            if server.poll() is not None:
                raise RuntimeError("formal launcher exited before Ctrl+C")
            ctrl_c(server)
            assert server.wait(timeout=15) == 0
        finally:
            if server.poll() is None:
                try:
                    ctrl_c(server)
                    server.wait(timeout=10)
                except (OSError, subprocess.SubprocessError):
                    server.kill()
                    server.wait(timeout=5)


if __name__ == "__main__":
    if len(sys.argv) == 3 and sys.argv[1] == "signal":
        deliver_ctrl_c(int(sys.argv[2]))
    elif len(sys.argv) == 4 and sys.argv[1] == "browser":
        serve_for_browser(*sys.argv[2:])
