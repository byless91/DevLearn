@echo off
setlocal
chcp 65001 >nul

set "APP_ROOT=%~dp0"
set "PY="
if exist "%APP_ROOT%runtime\python\python.exe" set "PY=%APP_ROOT%runtime\python\python.exe"
if not defined PY if exist "%APP_ROOT%backend\.venv\Scripts\python.exe" set "PY=%APP_ROOT%backend\.venv\Scripts\python.exe"

if not defined PY goto :missing_python

cd /d "%APP_ROOT%"
"%PY%" -m backend.serve --open %*
set "EXIT_CODE=%ERRORLEVEL%"
if not "%EXIT_CODE%"=="0" goto :failed
exit /b 0

:missing_python
echo [DevLearn] 未找到 Python 运行时。
echo - 便携版用户：请完整解压整个压缩包，不要将 DevLearn.cmd 单独移出目录，确认 runtime\python\python.exe 存在。
echo - 源码开发者：请先在项目根目录的 PowerShell 运行 .\scripts\start.ps1 -Setup 完成环境准备。
pause
exit /b 1

:failed
echo.
echo [DevLearn] 服务异常退出（退出码 %EXIT_CODE%）。请查看上方提示后按任意键关闭窗口。
pause
exit /b %EXIT_CODE%
