param(
    [string]$Version = "local",
    [string]$OutputDir = "dist",
    [string]$PythonDir = "",
    [string]$NodeExe = "",
    [switch]$SkipBuild,
    [switch]$KeepStaging
)

$ErrorActionPreference = "Stop"

if ([string]::IsNullOrWhiteSpace($Version) -or $Version -notmatch '^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$' -or $Version.Contains("..")) {
    throw "无效的 -Version 参数：$Version（仅允许以字母或数字开头、长度 1–64、仅含字母/数字/点/下划线/短横线且不含 .. 的版本标识）。"
}

$RepoRoot = Split-Path -Parent $PSScriptRoot
if ([System.IO.Path]::IsPathRooted($OutputDir)) {
    $ResolvedOutputDir = $OutputDir
} else {
    $ResolvedOutputDir = Join-Path $RepoRoot $OutputDir
}
New-Item -ItemType Directory -Path $ResolvedOutputDir -Force | Out-Null
$ResolvedOutputDir = (Resolve-Path -LiteralPath $ResolvedOutputDir).Path

function Resolve-NodeBinary {
    param([string]$ExplicitPath)
    if (-not [string]::IsNullOrWhiteSpace($ExplicitPath)) {
        if (-not (Test-Path -LiteralPath $ExplicitPath -PathType Leaf)) {
            throw "指定的 -NodeExe 不存在：$ExplicitPath"
        }
        $candidate = (Resolve-Path -LiteralPath $ExplicitPath).Path
    } else {
        $cmd = Get-Command "node" -ErrorAction SilentlyContinue
        if (-not $cmd) {
            throw "未找到 node 命令。请安装 Node 24+ 或通过 -NodeExe 指定 node.exe 路径。"
        }
        $candidate = $cmd.Source
    }

    $rawVer = & $candidate -v 2>&1
    if ($LASTEXITCODE -ne 0 -or -not $rawVer) {
        throw "无法获取 Node.js 版本：$candidate"
    }
    $verLine = ([string]($rawVer | Select-Object -First 1)).Trim()
    $major = 0
    if ($verLine -match '^v?(\d+)') {
        $major = [int]$Matches[1]
    }
    if ($major -lt 24) {
        throw "Node.js 版本过低（$verLine），便携包需要 Node 24+。"
    }
    return @{ Path = $candidate; Version = $verLine }
}

function Copy-TreeClean {
    param(
        [string]$SourceDir,
        [string]$DestDir,
        [string[]]$ExcludeDirPatterns = @("__pycache__", ".venv", ".pytest_cache"),
        [string[]]$ExcludeFilePatterns = @("*.pyc", "*.pyo", "*.pdb", ".DS_Store", "Thumbs.db")
    )
    $srcRoot = (Resolve-Path -LiteralPath $SourceDir).Path.TrimEnd('\', '/')
    New-Item -ItemType Directory -Path $DestDir -Force | Out-Null

    $items = Get-ChildItem -LiteralPath $srcRoot -Recurse -Force
    foreach ($item in $items) {
        $rel = $item.FullName.Substring($srcRoot.Length).TrimStart('\', '/')
        $parts = $rel -split '[\\/]'

        $skip = $false
        foreach ($part in $parts) {
            if ($ExcludeDirPatterns.Where({ $part -like $_ }, "First").Count -gt 0) {
                $skip = $true
                break
            }
        }
        if ($skip) { continue }

        $target = Join-Path $DestDir $rel
        if ($item.PSIsContainer) {
            if (-not (Test-Path -LiteralPath $target -PathType Container)) {
                New-Item -ItemType Directory -Path $target -Force | Out-Null
            }
        } else {
            foreach ($pat in $ExcludeFilePatterns) {
                if ($item.Name -like $pat) {
                    $skip = $true
                    break
                }
            }
            if ($skip) { continue }
            $parent = Split-Path -Parent $target
            if (-not (Test-Path -LiteralPath $parent -PathType Container)) {
                New-Item -ItemType Directory -Path $parent -Force | Out-Null
            }
            Copy-Item -LiteralPath $item.FullName -Destination $target -Force
        }
    }
}

$uvCmd = Get-Command "uv" -ErrorAction SilentlyContinue
if (-not $uvCmd) {
    throw "未找到 uv 命令。便携包打包需要 uv（用于获取可重定位 Python 3.13 与导出锁定依赖）。"
}

$nodeInfo = Resolve-NodeBinary -ExplicitPath $NodeExe
Write-Host ("[package] Node.js: {0} ({1})" -f $nodeInfo.Version, $nodeInfo.Path)

$WorkTemp = Join-Path ([System.IO.Path]::GetTempPath()) ("devlearn-pkg-" + [System.Guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $WorkTemp -Force | Out-Null

$TempCorepackBin = $null
$OldPath = $env:PATH
$AgentDeployRel = "dist\.agent-deploy-" + [System.Guid]::NewGuid().ToString("N")
$AgentDeployFull = Join-Path $RepoRoot $AgentDeployRel

if ($KeepStaging) {
    $StageParent = Join-Path $ResolvedOutputDir ("DevLearn-" + $Version + "-staging")
    if (Test-Path -LiteralPath $StageParent) {
        Remove-Item -LiteralPath $StageParent -Recurse -Force
    }
} else {
    $StageParent = Join-Path $WorkTemp "stage"
}
$StageDir = Join-Path $StageParent "DevLearn"

try {
    # 1. Resolve pnpm (system pnpm.cmd/pnpm or temporary Corepack shim)
    $pnpmCmdObj = Get-Command "pnpm.cmd" -ErrorAction SilentlyContinue
    if (-not $pnpmCmdObj) {
        $pnpmCmdObj = Get-Command "pnpm" -ErrorAction SilentlyContinue
    }
    if ($pnpmCmdObj) {
        $PnpmCmd = $pnpmCmdObj.Source
    } else {
        $corepackObj = Get-Command "corepack" -ErrorAction SilentlyContinue
        if (-not $corepackObj) {
            throw "未找到 pnpm 或 corepack 命令。"
        }
        $TempCorepackBin = Join-Path $WorkTemp "corepack-bin"
        New-Item -ItemType Directory -Path $TempCorepackBin -Force | Out-Null
        & $corepackObj.Source enable --install-directory $TempCorepackBin pnpm
        if ($LASTEXITCODE -ne 0) {
            throw "Corepack 启用 pnpm 失败（退出码 $LASTEXITCODE）。"
        }
        $env:PATH = "$TempCorepackBin;$OldPath"
        $PnpmCmd = Join-Path $TempCorepackBin "pnpm.cmd"
        if (-not (Test-Path -LiteralPath $PnpmCmd -PathType Leaf)) {
            $PnpmCmd = "pnpm.cmd"
        }
    }

    # 2. Build frontend & agent unless -SkipBuild
    Push-Location $RepoRoot
    try {
        if (-not $SkipBuild) {
            Write-Host "[package] [1/7] 构建 Agent Worker 与前端生产产物 (pnpm build)..."
            & $PnpmCmd build
            if ($LASTEXITCODE -ne 0) {
                throw "pnpm build 失败（退出码 $LASTEXITCODE）。"
            }
        } else {
            Write-Host "[package] [1/7] 跳过构建 (-SkipBuild)，复用已有 frontend/dist 与 agent/dist..."
        }
    } finally {
        Pop-Location
    }

    $FrontendDist = Join-Path $RepoRoot "frontend\dist"
    $AgentDist = Join-Path $RepoRoot "agent\dist"
    if (-not (Test-Path -LiteralPath (Join-Path $FrontendDist "index.html") -PathType Leaf)) {
        throw "缺少前端生产构建产物：frontend/dist/index.html。请移除 -SkipBuild 或先运行 pnpm build。"
    }
    if (-not (Test-Path -LiteralPath (Join-Path $AgentDist "index.js") -PathType Leaf)) {
        throw "缺少 Agent 构建产物：agent/dist/index.js。请移除 -SkipBuild 或先运行 pnpm build。"
    }

    # 3. Create staging root and top-level launcher/docs
    Write-Host "[package] [2/7] 准备便携包目录结构与启动入口..."
    New-Item -ItemType Directory -Path $StageDir -Force | Out-Null
    Copy-Item -LiteralPath (Join-Path $RepoRoot "DevLearn.cmd") -Destination (Join-Path $StageDir "DevLearn.cmd") -Force
    Copy-Item -LiteralPath (Join-Path $RepoRoot "LICENSE") -Destination (Join-Path $StageDir "LICENSE") -Force

    $PortableReadme = @(
        "DevLearn Windows 绿色便携版使用说明"
        "===================================="
        ""
        "1. 启动方式：直接双击 DevLearn.cmd，稍候会自动在系统默认浏览器中打开并完成配对。"
        "2. 浏览器兼容：支持任意现代桌面浏览器（Chrome / Edge / Firefox 等），无需安装特定浏览器。"
        "3. 目录完整：请保持整个 DevLearn 文件夹完整，不要将 DevLearn.cmd 单独移出（可右键创建快捷方式）。"
        "4. 离线与模型：默认以本机离线演示模式启动；可在左下角「导师设置」（或导师栏顶部「离线演示 / 设置」入口）中接入 OpenAI / DeepSeek / Ollama 等兼容模型。"
        "5. 课程与题卡：内置 Mini Agent 保留 Python 代码练习与检查；自编与导入课程统一采用轻量 Markdown 题卡（旧版含 Python 题的课程包导入后自动平滑降级阅读，不执行外部测试脚本）。"
        "6. 数据位置：学习进度、个人笔记、记忆卡片和自建课程默认保存在 %USERPROFILE%\.devlearn，可由 DEVLEARN_DATA_DIR 覆盖。"
        "7. 备份、升级与退回：升级前请先在旧版「课程与内容」导出学习库备份（不含 API 密钥），退出旧版后再将新包解压到新目录。"
        "   升级后如需退回旧版，请退出当前版本并用升级前的旧版备份在旧版中恢复到新空目录（升级后新增记录不会自动回到旧版）。"
        '   如需用独立数据试用，先在 PowerShell 设置 $env:DEVLEARN_DATA_DIR = (Join-Path $env:TEMP "DevLearn-候选测试")，并换用新的空目录名。'
        "   从同一个 PowerShell 运行 .\DevLearn.cmd，让启动器继承设置。"
        "8. 可选只读 MCP：随包附带 mcp\devlearn_mcp.py（默认不启用、不新增后台服务），如需让外部编码 Agent 只读查询教材、图谱或进度，请按 mcp\README.md 手动配置；默认绝不暴露私人笔记与记忆卡片。"
        "9. 停止服务：直接关闭 DevLearn 命令行窗口，或在窗口内按 Ctrl+C 即可优雅退出。"
    ) -join "`r`n"
    [System.IO.File]::WriteAllText(
        (Join-Path $StageDir "README-便携版说明.txt"),
        ($PortableReadme + "`r`n"),
        (New-Object System.Text.UTF8Encoding($false))
    )

    # 4. Assemble relocatable standalone Python 3.13 + locked production backend dependencies
    Write-Host "[package] [3/7] 组装可重定位 Python 3.13 与锁定生产依赖..."
    $PortablePyDir = Join-Path $StageDir "runtime\python"
    New-Item -ItemType Directory -Path (Join-Path $StageDir "runtime") -Force | Out-Null

    if (-not [string]::IsNullOrWhiteSpace($PythonDir)) {
        if (-not (Test-Path -LiteralPath (Join-Path $PythonDir "python.exe") -PathType Leaf)) {
            throw "指定的 -PythonDir 不含 python.exe：$PythonDir"
        }
        if (Test-Path -LiteralPath (Join-Path $PythonDir "pyvenv.cfg")) {
            throw "禁止打包虚拟环境（检测到 pyvenv.cfg）：$PythonDir。请提供可重定位 standalone Python 3.13 目录。"
        }
        $SourcePyDir = (Resolve-Path -LiteralPath $PythonDir).Path
    } else {
        $TempPyInstall = Join-Path $WorkTemp "py-install"
        New-Item -ItemType Directory -Path $TempPyInstall -Force | Out-Null
        & $uvCmd.Source python install 3.13 --install-dir $TempPyInstall --no-bin --no-registry --managed-python
        if ($LASTEXITCODE -ne 0) {
            throw "uv python install 3.13 失败（退出码 $LASTEXITCODE）。"
        }
        $pyCandidates = Get-ChildItem -LiteralPath $TempPyInstall -Directory | Where-Object {
            ($_.Name -like "cpython-3.13*") -and
            (-not ($_.Attributes -band [System.IO.FileAttributes]::ReparsePoint)) -and
            (Test-Path -LiteralPath (Join-Path $_.FullName "python.exe") -PathType Leaf)
        } | Sort-Object Name -Descending
        $chosenPy = $pyCandidates | Select-Object -First 1
        if (-not $chosenPy) {
            throw "未在 $TempPyInstall 中找到已安装的 cpython-3.13.* 目录。"
        }
        $SourcePyDir = $chosenPy.FullName
    }

    Copy-TreeClean -SourceDir $SourcePyDir -DestDir $PortablePyDir `
        -ExcludeDirPatterns @("__pycache__", ".venv") `
        -ExcludeFilePatterns @("*.pyc", "*.pyo", "*.pdb")

    $PortablePyExe = Join-Path $PortablePyDir "python.exe"
    if (-not (Test-Path -LiteralPath $PortablePyExe -PathType Leaf)) {
        throw "便携 Python 组装失败：缺少 $PortablePyExe"
    }
    if (Test-Path -LiteralPath (Join-Path $PortablePyDir "pyvenv.cfg")) {
        throw "便携 Python 不可包含 pyvenv.cfg：$PortablePyDir"
    }

    $TempReqs = Join-Path $WorkTemp "backend-prod-reqs.txt"
    & $uvCmd.Source export --project (Join-Path $RepoRoot "backend") --locked --no-dev --no-hashes --no-emit-project -o $TempReqs
    if ($LASTEXITCODE -ne 0) {
        throw "uv export 导出后端生产依赖失败（退出码 $LASTEXITCODE）。"
    }
    & $uvCmd.Source pip install --python $PortablePyExe --break-system-packages --requirement $TempReqs
    if ($LASTEXITCODE -ne 0) {
        throw "uv pip install 安装后端生产依赖失败（退出码 $LASTEXITCODE）。"
    }

    # Trim non-runtime bloat and launcher shims containing build-machine paths
    $TrimPyDirs = @(
        "Lib\test",
        "Lib\idlelib",
        "Lib\tkinter",
        "Lib\turtledemo",
        "Lib\ensurepip",
        "tcl",
        "Tools",
        "include",
        "Doc",
        "Scripts"
    )
    foreach ($relTrim in $TrimPyDirs) {
        $trimTarget = Join-Path $PortablePyDir $relTrim
        if (Test-Path -LiteralPath $trimTarget) {
            Remove-Item -LiteralPath $trimTarget -Recurse -Force
        }
    }
    $TrimSitePkgs = Join-Path $PortablePyDir "Lib\site-packages"
    if (Test-Path -LiteralPath $TrimSitePkgs -PathType Container) {
        Get-ChildItem -LiteralPath $TrimSitePkgs -Force | Where-Object {
            $_.Name -eq "pip" -or $_.Name -like "pip-*.dist-info"
        } | ForEach-Object { Remove-Item -LiteralPath $_.FullName -Recurse -Force }
    }
    Get-ChildItem -LiteralPath $PortablePyDir -Directory -Recurse -Force -ErrorAction SilentlyContinue |
        Where-Object { $_.Name -eq "__pycache__" } |
        ForEach-Object { Remove-Item -LiteralPath $_.FullName -Recurse -Force -ErrorAction SilentlyContinue }
    Get-ChildItem -LiteralPath $PortablePyDir -File -Recurse -Force -ErrorAction SilentlyContinue |
        Where-Object { $_.Extension -in @(".pyc", ".pyo", ".pdb") } |
        ForEach-Object { Remove-Item -LiteralPath $_.FullName -Force -ErrorAction SilentlyContinue }

    # Keep the import check from recreating build-path bytecode after cleanup.
    & $PortablePyExe -I -B -c "import sqlite3, ssl, ctypes, html.parser, webbrowser, fastapi, uvicorn, pydantic"
    if ($LASTEXITCODE -ne 0) {
        throw "便携 Python 运行时核心模块自检失败（退出码 $LASTEXITCODE）。"
    }

    # 5. Copy Node 24+ single binary
    Write-Host "[package] [4/7] 复制便携 Node.js 单文件运行时..."
    $PortableNodeDir = Join-Path $StageDir "runtime\node"
    New-Item -ItemType Directory -Path $PortableNodeDir -Force | Out-Null
    Copy-Item -LiteralPath $nodeInfo.Path -Destination (Join-Path $PortableNodeDir "node.exe") -Force

    # 6. Copy backend, frontend/dist, agent (deployed prod hoisted), content, mcp
    Write-Host "[package] [5/7] 组装 backend、frontend/dist、agent、content 与 mcp..."
    $StageBackend = Join-Path $StageDir "backend"
    New-Item -ItemType Directory -Path $StageBackend -Force | Out-Null
    Copy-Item -LiteralPath (Join-Path $RepoRoot "backend\serve.py") -Destination (Join-Path $StageBackend "serve.py") -Force
    $BackendInit = Join-Path $RepoRoot "backend\__init__.py"
    if (Test-Path -LiteralPath $BackendInit -PathType Leaf) {
        Copy-Item -LiteralPath $BackendInit -Destination (Join-Path $StageBackend "__init__.py") -Force
    }
    Copy-TreeClean -SourceDir (Join-Path $RepoRoot "backend\app") -DestDir (Join-Path $StageBackend "app") `
        -ExcludeDirPatterns @("__pycache__", ".venv", ".pytest_cache") `
        -ExcludeFilePatterns @("*.pyc", "*.pyo", "*.pdb", "test_*.py", "*_test.py")

    Copy-TreeClean -SourceDir $FrontendDist -DestDir (Join-Path $StageDir "frontend\dist")

    # Deploy devlearn-agent using relative target path (avoids pnpm v10 Windows cross-drive hoisted bug)
    Push-Location $RepoRoot
    try {
        & $PnpmCmd --filter devlearn-agent deploy --prod --config.inject-workspace-packages=true --config.node-linker=hoisted --prefer-offline $AgentDeployRel
        if ($LASTEXITCODE -ne 0) {
            throw "pnpm deploy devlearn-agent 失败（退出码 $LASTEXITCODE）。"
        }
    } finally {
        Pop-Location
    }

    $StageAgent = Join-Path $StageDir "agent"
    $AgentPackagingDirs = @(".agent-deploy-*", ".deploy-*")
    Copy-TreeClean -SourceDir $AgentDeployFull -DestDir $StageAgent `
        -ExcludeDirPatterns (@(".pnpm") + $AgentPackagingDirs) `
        -ExcludeFilePatterns @(".modules.yaml", "*.tsbuildinfo", "*.pdb", ".DS_Store", "Thumbs.db")

    # Ensure compiled agent/dist/index.js is present (in case deploy ignored gitignored dist)
    if (-not (Test-Path -LiteralPath (Join-Path $StageAgent "dist\index.js") -PathType Leaf)) {
        Copy-TreeClean -SourceDir $AgentDist -DestDir (Join-Path $StageAgent "dist") `
            -ExcludeDirPatterns $AgentPackagingDirs `
            -ExcludeFilePatterns @("*.tsbuildinfo", "*.map")
    }
    foreach ($agentCleanup in @("src", "tsconfig.json")) {
        $p = Join-Path $StageAgent $agentCleanup
        if (Test-Path -LiteralPath $p) {
            Remove-Item -LiteralPath $p -Recurse -Force
        }
    }

    Copy-TreeClean -SourceDir (Join-Path $RepoRoot "content") -DestDir (Join-Path $StageDir "content")

    $StageMcp = Join-Path $StageDir "mcp"
    New-Item -ItemType Directory -Path $StageMcp -Force | Out-Null
    foreach ($mcpFile in @("devlearn_mcp.py", "README.md")) {
        $mcpSrc = Join-Path $RepoRoot (Join-Path "mcp" $mcpFile)
        if (-not (Test-Path -LiteralPath $mcpSrc -PathType Leaf)) {
            throw "缺少必需的只读 MCP 文件：mcp\$mcpFile"
        }
        Copy-Item -LiteralPath $mcpSrc -Destination (Join-Path $StageMcp $mcpFile) -Force
    }

    # 7. Strict hygiene & integrity checks
    Write-Host "[package] [6/7] 执行便携包纯净度与路径完整性校验..."
    $RequiredRelFiles = @(
        "DevLearn.cmd",
        "LICENSE",
        "README-便携版说明.txt",
        "runtime\python\python.exe",
        "runtime\node\node.exe",
        "backend\serve.py",
        "backend\app\main.py",
        "backend\app\knowledge_search.py",
        "frontend\dist\index.html",
        "agent\dist\index.js",
        "content\skills\guided-hints\SKILL.md",
        "mcp\devlearn_mcp.py",
        "mcp\README.md"
    )
    foreach ($req in $RequiredRelFiles) {
        $fullReq = Join-Path $StageDir $req
        if (-not (Test-Path -LiteralPath $fullReq -PathType Leaf)) {
            throw "打包校验失败：缺少必需文件 $req"
        }
    }

    if (Test-Path -LiteralPath (Join-Path $StageDir "runtime\python\pyvenv.cfg")) {
        throw "打包校验失败：runtime\python 中存在 pyvenv.cfg"
    }

    $reparsePoints = @(Get-ChildItem -LiteralPath $StageDir -Recurse -Force -ErrorAction SilentlyContinue |
        Where-Object { $_.Attributes -band [System.IO.FileAttributes]::ReparsePoint })
    if ($reparsePoints.Count -gt 0) {
        $sample = ($reparsePoints | Select-Object -First 5 | ForEach-Object { $_.FullName }) -join "; "
        throw "打包校验失败：发现 $($reparsePoints.Count) 个符号链接/目录联接（ReparsePoint），可能导致解压后失效：$sample"
    }

    $allItems = Get-ChildItem -LiteralPath $StageDir -Recurse -Force -ErrorAction SilentlyContinue
    foreach ($entry in $allItems) {
        $name = $entry.Name
        if ($name -eq ".modules.yaml") {
            throw "打包校验失败：发现 pnpm 本机构建元数据：$($entry.FullName)"
        }
        if ($name -eq "__pycache__" -or (-not $entry.PSIsContainer -and $entry.Extension -in @(".pyc", ".pyo"))) {
            throw "打包校验失败：发现 Python 字节码缓存：$($entry.FullName)"
        }
        if (($name -match '^\.env($|\.)' -and $name -ne ".env.example") -or
            ($name -in @("provider-credentials.json", ".devlearn", "test-results", ".venv"))) {
            throw "打包校验失败：发现禁止打入的文件或目录：$($entry.FullName)"
        }
        if (-not $entry.PSIsContainer -and $entry.Extension -in @(".db", ".sqlite", ".sqlite3", ".key")) {
            throw "打包校验失败：发现禁止打入的敏感/数据库文件：$($entry.FullName)"
        }
        if (-not $entry.PSIsContainer -and $entry.Extension -eq ".pem") {
            $isPublicCa = ($entry.Name -like "*ca*.pem" -or $entry.Name -eq "cert.pem")
            $rawPem = [System.IO.File]::ReadAllText($entry.FullName)
            if (-not $isPublicCa -or $rawPem -match 'PRIVATE KEY') {
                throw "打包校验失败：发现禁止打入的私钥或非公开证书文件：$($entry.FullName)"
            }
        }
    }

    $SitePackages = Join-Path $StageDir "runtime\python\Lib\site-packages"
    if (Test-Path -LiteralPath $SitePackages -PathType Container) {
        $forbiddenPy = @(Get-ChildItem -LiteralPath $SitePackages -Force | Where-Object {
            $_.Name -match '^(pytest|httpx)([._-]|$)'
        })
        if ($forbiddenPy.Count -gt 0) {
            $names = ($forbiddenPy | ForEach-Object { $_.Name }) -join ", "
            throw "打包校验失败：检测到开发测试依赖混入 runtime/python：$names"
        }
    }

    $AgentModules = Join-Path $StageDir "agent\node_modules"
    foreach ($forbiddenNpm in @("typescript", "playwright", "playwright-core")) {
        if (Test-Path -LiteralPath (Join-Path $AgentModules $forbiddenNpm)) {
            throw "打包校验失败：检测到开发依赖混入 agent/node_modules：$forbiddenNpm"
        }
    }

    # 8. Compress to zip (with top-level DevLearn/ folder and UTF-8 entry names) & write SHA-256
    Write-Host "[package] [7/7] 压缩生成 ZIP 并计算 SHA-256..."
    Add-Type -AssemblyName System.IO.Compression
    Add-Type -AssemblyName System.IO.Compression.FileSystem

    $ZipFileName = "DevLearn-$Version-win-x64.zip"
    $ZipPath = Join-Path $ResolvedOutputDir $ZipFileName
    $ShaPath = "$ZipPath.sha256"

    if (Test-Path -LiteralPath $ZipPath) { Remove-Item -LiteralPath $ZipPath -Force }
    if (Test-Path -LiteralPath $ShaPath) { Remove-Item -LiteralPath $ShaPath -Force }

    [System.IO.Compression.ZipFile]::CreateFromDirectory(
        $StageDir,
        $ZipPath,
        [System.IO.Compression.CompressionLevel]::Optimal,
        $true,
        [System.Text.Encoding]::UTF8
    )

    $Hash = (Get-FileHash -LiteralPath $ZipPath -Algorithm SHA256).Hash.ToLowerInvariant()
    [System.IO.File]::WriteAllText(
        $ShaPath,
        "$Hash  $ZipFileName`n",
        (New-Object System.Text.UTF8Encoding($false))
    )

    $ZipBytes = (Get-Item -LiteralPath $ZipPath).Length
    $ZipMB = [Math]::Round($ZipBytes / 1MB, 2)
    Write-Host "----------------------------------------"
    Write-Host "[package] 打包完成！"
    Write-Host "  ZIP   : $ZipPath"
    Write-Host "  SIZE  : $ZipMB MB ($ZipBytes bytes)"
    Write-Host "  SHA256: $Hash"
    Write-Host "  SUMS  : $ShaPath"
    if ($KeepStaging) {
        Write-Host "  STAGE : $StageDir"
    }
    Write-Host "----------------------------------------"
} finally {
    $env:PATH = $OldPath
    if (Test-Path -LiteralPath $AgentDeployFull) {
        Remove-Item -LiteralPath $AgentDeployFull -Recurse -Force -ErrorAction SilentlyContinue
    }
    if (Test-Path -LiteralPath $WorkTemp) {
        Remove-Item -LiteralPath $WorkTemp -Recurse -Force -ErrorAction SilentlyContinue
    }
}
