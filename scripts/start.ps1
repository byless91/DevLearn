param(
    [switch]$NoBrowser
)

$ErrorActionPreference = "Stop"

$RepoRoot = Split-Path -Parent $PSScriptRoot
$VenvPython = Join-Path $RepoRoot "backend\.venv\Scripts\python.exe"
$FrontendEntry = Join-Path $RepoRoot "frontend\dist\index.html"
$AgentEntry = Join-Path $RepoRoot "agent\dist\index.js"

if (-not (Test-Path -LiteralPath $VenvPython -PathType Leaf)) {
    Write-Error "未找到后端虚拟环境（backend\.venv\Scripts\python.exe）。请在项目根目录先运行：uv sync --project backend --locked --python 3.13"
    exit 1
}

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    Write-Error "未找到 Node.js。请先安装 Node 24 并确认 node 命令在 PATH 中可用。"
    exit 1
}

$MissingAssets = @()
if (-not (Test-Path -LiteralPath $FrontendEntry -PathType Leaf)) {
    $MissingAssets += "frontend/dist/index.html"
}
if (-not (Test-Path -LiteralPath $AgentEntry -PathType Leaf)) {
    $MissingAssets += "agent/dist/index.js"
}

if ($MissingAssets.Count -gt 0) {
    $MissingList = $MissingAssets -join "、"
    Write-Error "DevLearn 构建产物缺失（$MissingList）。请在项目根目录先运行 pnpm build 后再启动。"
    exit 1
}

$BrowserFlag = "--open"
if ($NoBrowser) {
    $BrowserFlag = "--no-browser"
}

Push-Location $RepoRoot
try {
    & $VenvPython -m backend.serve $BrowserFlag
    exit $LASTEXITCODE
} finally {
    Pop-Location
}
