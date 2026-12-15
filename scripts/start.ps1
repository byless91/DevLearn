param(
    [switch]$NoBrowser,
    [switch]$CheckOnly,
    [switch]$Setup
)

$ErrorActionPreference = "Stop"

if ($CheckOnly -and $Setup) {
    Write-Error "不能同时指定 -CheckOnly 与 -Setup，请分开执行。"
    exit 1
}

$RepoRoot = Split-Path -Parent $PSScriptRoot
$VenvPython = Join-Path $RepoRoot "backend\.venv\Scripts\python.exe"
$FrontendEntry = Join-Path $RepoRoot "frontend\dist\index.html"
$AgentEntry = Join-Path $RepoRoot "agent\dist\index.js"

function Get-ToolVersionLine {
    param(
        [string]$CommandName,
        [string[]]$VersionArgs
    )
    $cmd = Get-Command $CommandName -ErrorAction SilentlyContinue
    if (-not $cmd) {
        return $null
    }
    try {
        $raw = & $cmd.Source @VersionArgs 2>&1
        if ($LASTEXITCODE -ne 0) {
            return $null
        }
        $line = ($raw | Select-Object -First 1)
        if ($null -eq $line) {
            return ""
        }
        return ([string]$line).Trim()
    } catch {
        return $null
    }
}

function Get-NodeInfo {
    $ver = Get-ToolVersionLine -CommandName "node" -VersionArgs @("-v")
    if (-not $ver) {
        return @{ Found = $false; Ok = $false; Version = ""; Major = 0 }
    }
    $major = 0
    if ($ver -match '^v?(\d+)') {
        $major = [int]$Matches[1]
    }
    return @{ Found = $true; Ok = ($major -ge 24); Version = $ver; Major = $major }
}

function Write-CheckLine {
    param(
        [bool]$Ok,
        [string]$Label,
        [string]$Detail
    )
    $tag = if ($Ok) { "[OK]  " } else { "[缺失]" }
    Write-Host ("{0} {1} - {2}" -f $tag, $Label, $Detail)
}

if ($CheckOnly) {
    Write-Host "DevLearn 运行环境体检"
    Write-Host "----------------------------------------"
    $nodeInfo = Get-NodeInfo
    $uvVer = Get-ToolVersionLine -CommandName "uv" -VersionArgs @("--version")
    $corepackVer = Get-ToolVersionLine -CommandName "corepack" -VersionArgs @("--version")
    $hasVenv = Test-Path -LiteralPath $VenvPython -PathType Leaf
    $venvPyVer = ""
    if ($hasVenv) {
        try {
            $rawPy = & $VenvPython --version 2>&1
            if ($LASTEXITCODE -eq 0 -and $rawPy) {
                $venvPyVer = ([string]($rawPy | Select-Object -First 1)).Trim()
            }
        } catch {
            $venvPyVer = ""
        }
    }
    $hasFrontend = Test-Path -LiteralPath $FrontendEntry -PathType Leaf
    $hasAgent = Test-Path -LiteralPath $AgentEntry -PathType Leaf

    $nodeDetail = if (-not $nodeInfo.Found) { "未找到 node 命令（需要 Node 24+）" } elseif (-not $nodeInfo.Ok) { "$($nodeInfo.Version)（版本过低，需要 Node 24+）" } else { $nodeInfo.Version }
    $uvDetail = if ($uvVer) { $uvVer } else { "未找到 uv 命令" }
    $corepackDetail = if ($corepackVer) { "corepack $corepackVer" } else { "未找到 corepack 命令" }
    $venvDetail = if ($hasVenv) { if ($venvPyVer) { $venvPyVer } else { "已就绪" } } else { "未找到 backend\.venv\Scripts\python.exe" }
    $frontendDetail = if ($hasFrontend) { "frontend/dist/index.html 已就绪" } else { "未找到 frontend/dist/index.html" }
    $agentDetail = if ($hasAgent) { "agent/dist/index.js 已就绪" } else { "未找到 agent/dist/index.js" }

    Write-CheckLine -Ok $nodeInfo.Ok -Label "Node.js (>= 24)" -Detail $nodeDetail
    Write-CheckLine -Ok ([bool]$uvVer) -Label "uv" -Detail $uvDetail
    Write-CheckLine -Ok ([bool]$corepackVer) -Label "Corepack" -Detail $corepackDetail
    Write-CheckLine -Ok $hasVenv -Label "后端虚拟环境" -Detail $venvDetail
    Write-CheckLine -Ok $hasFrontend -Label "前端生产构建" -Detail $frontendDetail
    Write-CheckLine -Ok $hasAgent -Label "Agent 构建产物" -Detail $agentDetail
    Write-Host "----------------------------------------"

    $runtimeMissing = @()
    if (-not $nodeInfo.Ok) { $runtimeMissing += "请安装 Node.js 24 LTS 并重新打开终端（https://nodejs.org/）" }
    if (-not $uvVer) { $runtimeMissing += "请安装 uv：powershell -ExecutionPolicy ByPass -c `"irm https://astral.sh/uv/install.ps1 | iex`"" }
    if (-not $corepackVer) { $runtimeMissing += "请确认 Node 24 自带的 corepack 在 PATH 中可用" }

    $needsSetup = (-not $hasVenv) -or (-not $hasFrontend) -or (-not $hasAgent)
    if ($runtimeMissing.Count -eq 0 -and -not $needsSetup) {
        Write-Host "全部检查通过！可运行 .\scripts\start.ps1 启动 DevLearn。"
        exit 0
    }
    if ($runtimeMissing.Count -gt 0) {
        Write-Host "基础运行时待补齐："
        foreach ($hint in $runtimeMissing) {
            Write-Host "  - $hint"
        }
    }
    if ($needsSetup) {
        Write-Host "环境或构建产物尚未准备完成，请运行：.\scripts\start.ps1 -Setup"
    }
    exit 1
}

if ($Setup) {
    $nodeInfo = Get-NodeInfo
    $uvVer = Get-ToolVersionLine -CommandName "uv" -VersionArgs @("--version")
    $corepackVer = Get-ToolVersionLine -CommandName "corepack" -VersionArgs @("--version")

    $missing = @()
    if (-not $nodeInfo.Ok) {
        $missing += "Node.js 24+（当前：" + ($(if ($nodeInfo.Found) { $nodeInfo.Version } else { "未安装" })) + "）"
    }
    if (-not $uvVer) {
        $missing += "uv（未找到）"
    }
    if (-not $corepackVer) {
        $missing += "corepack（未找到）"
    }
    if ($missing.Count -gt 0) {
        $summary = $missing -join "、"
        Write-Error "缺少基础运行时：$summary。请先手动安装上述工具（本脚本不会静默下载未知安装器），再运行 .\scripts\start.ps1 -Setup。"
        exit 1
    }

    $tempBin = Join-Path ([System.IO.Path]::GetTempPath()) ("devlearn-corepack-" + [System.Guid]::NewGuid().ToString("N"))
    $oldPath = $env:PATH
    New-Item -ItemType Directory -Path $tempBin -Force | Out-Null
    Push-Location $RepoRoot
    try {
        Write-Host "[1/3] 同步 Python 3.13 后端虚拟环境..."
        & uv sync --project backend --locked --python 3.13
        if ($LASTEXITCODE -ne 0) {
            Write-Error "后端依赖同步失败（退出码 $LASTEXITCODE）。请检查网络连接或 Python 3.13 可用性后重试。"
            exit $LASTEXITCODE
        }

        Write-Host "[2/3] 启用受控 Corepack pnpm 并安装前端/Agent 依赖..."
        & corepack enable --install-directory $tempBin pnpm
        if ($LASTEXITCODE -ne 0) {
            Write-Error "Corepack 启用 pnpm 失败（退出码 $LASTEXITCODE）。"
            exit $LASTEXITCODE
        }
        $env:PATH = "$tempBin;$oldPath"
        $pnpmCmd = Join-Path $tempBin "pnpm.cmd"
        if (-not (Test-Path -LiteralPath $pnpmCmd -PathType Leaf)) {
            $pnpmCmd = "pnpm.cmd"
        }
        & $pnpmCmd install --frozen-lockfile
        if ($LASTEXITCODE -ne 0) {
            Write-Error "前端与 Agent 依赖安装失败（退出码 $LASTEXITCODE）。"
            exit $LASTEXITCODE
        }

        Write-Host "[3/3] 构建 Agent Worker 与前端生产产物..."
        & $pnpmCmd build
        if ($LASTEXITCODE -ne 0) {
            Write-Error "生产构建失败（退出码 $LASTEXITCODE）。"
            exit $LASTEXITCODE
        }

        Write-Host "DevLearn 环境准备与生产构建已完成！接下来运行 .\scripts\start.ps1 即可启动。"
        exit 0
    } finally {
        $env:PATH = $oldPath
        Pop-Location
        Remove-Item -LiteralPath $tempBin -Recurse -Force -ErrorAction SilentlyContinue
    }
}

if (-not (Test-Path -LiteralPath $VenvPython -PathType Leaf)) {
    Write-Error "未找到后端虚拟环境（backend\.venv\Scripts\python.exe）。请在项目根目录运行：.\scripts\start.ps1 -Setup"
    exit 1
}

$nodeRuntime = Get-NodeInfo
if (-not $nodeRuntime.Found) {
    Write-Error "未找到 Node.js。请先安装 Node 24 并确认 node 命令在 PATH 中可用（可先运行 .\scripts\start.ps1 -CheckOnly 诊断）。"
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
    Write-Error "DevLearn 构建产物缺失（$MissingList）。请在项目根目录运行 .\scripts\start.ps1 -Setup 后再启动。"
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
