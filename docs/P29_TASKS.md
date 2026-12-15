# P29 计划与验收：Windows 绿色便携发行包、双击启动与浏览器说明纠偏

- **状态**：`用户已签核`
- **起始提交**：`7beb694`（`main` / `origin/main`）
- **前置参考**：[AGENTS.md](../AGENTS.md)、[DECISIONS.md](DECISIONS.md)（D-01–D-11）、[ARCHITECTURE.md](ARCHITECTURE.md)、[README.md](../README.md)

---

## 1. 阶段目标

彻底解决普通 Windows 使用者“必须自己装 Node 24 + Corepack + uv + Python 3.13 + 开 PowerShell 构建”以及“误以为必须使用 Microsoft Edge 浏览器”的两大上手门槛，在不迁出 Local Web 单仓库、不引入 Electron/Tauri 桌面壳的前提下，交付**零安装、解压双击即用、支持任意现代浏览器**的 Windows 绿色便携发行包闭环：

1. **运行时免系统 PATH 绑定**：后端启动预检与 Worker 启动优先查找包内 `runtime/node/node.exe`，找不到再回落系统 PATH；保持现有源码开发与 CI 行为 100% 兼容。
2. **双击即跑入口（`DevLearn.cmd`）**：普通用户解压便携包后直接双击启动（绕开 PowerShell 执行策略门槛），自动在**系统默认浏览器**（Chrome / Edge / Firefox 等均可）打开并完成 `#pair=` 免复制配对；异常退出时暂停保留报错信息，便于排查。
3. **可复现便携打包脚本（`scripts/package_portable.ps1`）与自动发版（`.github/workflows/release.yml`）**：打包出完全可重定位的 `DevLearn-win-x64.zip`（含 Astral standalone Python 3.13 + 锁定纯生产依赖 + 单文件 `node.exe` + 预构建 `frontend/dist` + 独立 `agent/` 生产包 + `backend/` + `content/` + `DevLearn.cmd`）与 SHA-256 校验文件；支持本机与 GitHub Actions `v*` tag 自动发布。
4. **文档纠偏与分级上手**：在 `README.md` 明确日常使用支持**任意现代浏览器**（Edge 仅用于开发端 Playwright 自动化回归），并将「下载便携包 → 解压双击 `DevLearn.cmd`」设为第 1 推荐上手方式。

---

## 2. 详细范围

### 2.1 后端运行时 Node 路径解析（最小改动，约 12 行）
- **`backend/app/bridge.py`**：新增小函数 `find_node(root: Path = ROOT) -> str | None`，优先检查 `root / "runtime" / "node" / "node.exe"` 是否存在且为文件，否则回落 `shutil.which("node")`。`Worker.open()` 改用 `find_node(ROOT) or "node"` 启动 `agent/dist/index.js`。
- **`backend/serve.py`**：`preflight(root)` 改为复用 `find_node(root)`（找不到时报错同时提示便携包完整性或系统 Node 24 安装指引），其他单实例独占锁（`SO_EXCLUSIVEADDRUSE`）、`#pair=` 自动打开默认浏览器与维护命令逻辑保持不变。
- **`backend/app/exercise_runner.py`**：已使用 `sys._base_executable`，在便携 standalone Python 3.13 下天然指向包内 `runtime/python/python.exe`，无需改动（需在便携包冒烟测试中实测验证）。

### 2.2 双击启动入口（`DevLearn.cmd`）
- 位于仓库根目录（同时打包进便携 zip 根目录），支持 UTF-8 控制台输出（`chcp 65001 >nul`）：
  1. 优先使用包内 `"%~dp0runtime\python\python.exe"`；
  2. 若不存在（例如开发者在源码仓库直接双击），回落 `"%~dp0backend\.venv\Scripts\python.exe"`；
  3. 两者均不存在时输出清晰中文指引（便携包请勿拆分目录 / 源码用户请先运行 `.\scripts\start.ps1 -Setup`）并 `pause` 后退出；
  4. 启动 `"%PY%" -m backend.serve --open %*`（若传入 `--no-browser` 等参数自动透传），服务异常非零退出时暂停保留报错现场，避免黑框一闪而过；正常 `Ctrl+C` 关闭直接退出。

### 2.3 便携包构建脚本（`scripts/package_portable.ps1`）
- 遵循 Windows PowerShell 5.1 与 PowerShell 7 双兼容、UTF-8 BOM 编码、支持参数：
  - `-Version`（默认读取版本号或 `local`，输出 `dist/DevLearn-<Version>-win-x64.zip` 与 `.sha256`）
  - `-OutputDir`（默认 `dist`）
  - `-PythonDir`（可选，指定已有可重定位 Python 3.13 目录；未传时通过 `uv python install 3.13 --install-dir <temp>` 或已有 `uv` 托管的 standalone Python 3.13 复制，严禁直接复制含绝对路径 `pyvenv.cfg` 的 `.venv`）
  - `-NodeExe`（可选，默认复制当前环境校验过的 Node 24+ `node.exe`）
  - `-SkipBuild`（可选，复用已生成的 `frontend/dist` 与 `agent/dist`）
- 组装目录结构（全量相对路径，支持含空格与中文目录解压）：
  ```text
  DevLearn/
    DevLearn.cmd
    README-便携版说明.txt（极简 10 行双击/备份/退出说明）
    LICENSE
    runtime/
      python/          # Astral standalone Python 3.13 + 锁定生产依赖（fastapi/uvicorn/pydantic，无 pytest/httpx）
      node/node.exe    # 单文件 Node 24+
    backend/           # serve.py + app/（不含 __pycache__ / .venv / 测试文件）
    frontend/dist/     # 已构建静态资源
    agent/             # pnpm --filter devlearn-agent deploy --prod --legacy 产出的自包含 dist + node_modules（无悬空符号链接）
    content/           # 内置课程、知识图谱与 guided-hints 1.1.0 技能
  ```
- 安全与体积卫生：
  - 自动清理 `__pycache__`、`*.pyc`、`*.pdb`、`tests/` 及非生产依赖；
  - 严禁打入 `.env`、`*.db`、`provider-credentials.json`、`.devlearn/`、`test-results/` 或开发者本机路径；
  - 生成 `.zip` 后自动计算并写出标准 `SHA256SUMS.txt`（或 `<zip>.sha256`）。

### 2.4 GitHub Release 自动打包工作流（`.github/workflows/release.yml`）
- 仅在推送 `v*` 标签（如 `v1.0.0`）或手动 `workflow_dispatch` 时触发，最小权限 `contents: write`。
- 在 `windows-latest` 上先跑核心离线验证（构建 + 契约 + 离线评测 + Node 单测 + 后端 `pytest`），再运行 `scripts/package_portable.ps1`，随后在**清空系统 Python/Node PATH 的隔离环境**执行便携包解压冒烟验证，全部通过后仅在 `refs/tags/v*` 时创建 GitHub Release 并上传 `DevLearn-<tag>-win-x64.zip` 与 `.sha256`。

### 2.5 离线单测与隔离便携包实测验证
- **后端单测（`test/test_launcher.py` 或新增独立非 8765 用例于 `test/test_portable.py` → 遵循 D-08 复用现有 `test/test_history.py` 或新建轻量测试）**：
  - 鉴于 `test/test_launcher.py` 在常规 Windows 回归中因 `8765` 端口被跳过，建议将不占 `8765` 的 `find_node()` 优先级与回落单测放入 `test/test_portable_runtime.py`（或现有非 8765 测试文件），确保 `pytest test --ignore=test/test_launcher.py` 与 CI 每次必跑！
- **便携包解压冒烟验证**（在独立临时含中文/空格目录如 `DevLearn 便携测试` 解压 `.zip`，清空 `PATH` 仅留 `C:\Windows\System32;C:\Windows`，设独立空 `DEVLEARN_DATA_DIR`，不占 `8765`）：
  1. 用便携 `runtime\python\python.exe` 验证 `backend.serve.preflight()` 命中包内 `runtime\node\node.exe`；
  2. 用便携 `runtime\python\python.exe` 启动隔离端口 Uvicorn（不碰 `8765`），实测 `/api/health`、`GET /`（静态托管）、`/api/knowledge/graph`、一次离线导师对话（真实拉起包内 `runtime\node\node.exe` + `agent/dist/index.js` 验证 Pi SDK `1.6.0` 就绪）、以及一次页面 Python 练习检查（验证 `sys._base_executable` 使用包内便携 Python 跑通 Job Object 检查）；
  3. 核查解压包内零本机用户名/绝对盘符路径/测试依赖/密钥文件。

### 2.6 文档更新
- `README.md`：
  - 将环境要求中的「Microsoft Edge」纠偏为 **「任意现代浏览器（Chrome / Edge / Firefox 等）」**，仅在「本地开发与离线验证」注明 Playwright 自动化回归默认复用 Edge；
  - 将「快速上手」重构为两条清晰路径：**方式一：下载 Windows 绿色便携包（推荐，解压双击 `DevLearn.cmd`，零环境配置）** 与 **方式二：开发者从源码运行（`.\scripts\start.ps1 -Setup` → `.\scripts\start.ps1`）**。
- `docs/ARCHITECTURE.md`、`docs/DECISIONS.md`（同步记录便携运行时查找优先级与绿色分发方式）。

---

## 3. 取舍与新增项说明（D-08 约束审查）

- **新增运行依赖**：**0 个**（零 Electron/Tauri、零新 Python/npm 依赖）。
- **SQLite 表结构变更**：**0 处**（维持 `user_version = 14`）。
- **计划新增文件及理由**：
  1. `DevLearn.cmd`：Windows 双击启动入口；现有 `scripts/start.ps1` 双击默认用记事本打开或受 PowerShell ExecutionPolicy 拦截，必须有 `.cmd` 才能实现普通用户真双击运行。
  2. `scripts/package_portable.ps1`：独立打包脚本；职责是组装外部可重定位运行时与压缩校验，与日常启动脚本 `scripts/start.ps1` 职责解耦，避免把打包逻辑硬塞进启动脚本。
  3. `.github/workflows/release.yml`：标签发版工作流；与每次 push/PR 执行的只读 `ci.yml` 权限分离（`contents: write` 仅限发版工作流），符合最小权限安全原则。
- **明确不做**：
  - 不迁 Electron / Tauri / WebView2 桌面壳；
  - 不做需要付费代码签名的 `.exe` 安装向导（待绿色便携包稳定后再按需评估 Inno Setup）；
  - 不改变 `127.0.0.1:8765` 正式监听边界与现有安全鉴权链（D-04）。

---

## 4. 风险与缓解

1. **打包把含绝对路径的 `.venv` 打进去导致换机失效**：禁止复制 `backend/.venv`，强制从 `uv` 托管的 Astral standalone Python 3.13 复制独立运行时并用 `uv export --locked --no-dev` 安装纯生产 wheel 至包内 `site-packages`。
2. **`pnpm` 符号链接打进 zip 解压断裂**：使用 `pnpm --filter devlearn-agent deploy --prod --legacy`（并在打包前校验 `agent/node_modules` 无指回源码仓库的外部符号链接/junction），确保解压后独立可运行。
3. **打包产物混入本地隐私数据或开发缓存**：白名单式复制文件，显式排除 `.env*`、`.devlearn`、`*.db`、`__pycache__`、`test-results`，并在验收中扫描便携包文本与目录清单。
4. **中文/空格解压路径与控制台乱码**：`DevLearn.cmd` 统一 `chcp 65001` 与双引号包裹 `"%~dp0..."`，冒烟测试强制在含中文与空格的解压路径验证通过。
5. **本机打包联机获取 standalone Python**：若开发者本机 `uv` 缓存尚未安装 standalone Python 3.13，首次执行 `package_portable.ps1` 需联网拉取官方 Python 3.13 压缩包（与日常离线 `pytest`/CI 分离；常规自动化测试保持 100% 离线）。

---

## 5. 可观察验收条件

1. **任意浏览器与文档纠偏**：`README.md` 明确支持任意现代浏览器且推荐绿色便携包双击启动，所有文档链接 0 错误。
2. **运行时优先级单测**：离线 `pytest` 验证 `find_node()` 优先命中 `runtime/node/node.exe`、缺失时回落系统 PATH，不依赖 `8765` 端口。
3. **绿色便携包零 PATH 独立运行**：在隔离的含中文与空格目录解压 `DevLearn-*-win-x64.zip`，**清空系统 Python/Node PATH** 后，用包内 `runtime\python\python.exe` 成功通过 `preflight`、隔离端口 `/api/health`、首页静态资源、知识图谱、一次离线导师对话（包内 `runtime\node\node.exe` + Pi SDK 1.6.0）以及一次 Python 页面测试检查（包内 Python Job Object），且不触碰 `127.0.0.1:8765`。
4. **体积、纯净度与校验**：便携包不含 `pytest`/`httpx`/`typescript`/源码 `.venv`/个人数据/本机路径，附带匹配一致的 `.sha256` 校验文件；全套既有构建、契约、Node 单测、离线评测与 `pytest` 零回归。

---

## 6. P29 交付与独立复验记录（2026-12-15）

### 6.1 实际改动范围与 D-08 复核结论
- **新增运行依赖 / SQLite 表结构变更**：均为 **0**（`user_version` 维持 `14`）。
- **后端**：
  - `backend/app/bridge.py`：新增 `find_node(root, which=None)` 优先查找 `runtime/node/node.exe`，缺失回落系统 PATH；`Worker.open()` 改用 `find_node(ROOT)`。
  - `backend/serve.py`：`preflight(root)` 改用 `find_node()` 并兼容既有 `serve.which` monkeypatch；缺 Node 时提示便携包路径与系统安装指引。
- **双击入口与便携打包**：
  - `DevLearn.cmd`：UTF-8 双击启动器（支持含中文/空格路径），优先用 `runtime\python\python.exe`、源码仓库回落 `backend\.venv\Scripts\python.exe`，自动在系统默认浏览器打开并免复制配对，异常退出暂停保留报错现场。
  - `scripts/package_portable.ps1`：PowerShell 5.1/7 兼容打包脚本（UTF-8 BOM），通过 `uv python install 3.13 --managed-python` 获取可重定位 standalone Python 3.13 + `uv export --locked --no-dev` 安装纯生产依赖，裁剪测试/开发冗余，复制单文件 `node.exe`、`backend/`、`frontend/dist/`、`content/` 及 `pnpm --filter devlearn-agent deploy --prod --legacy --config.node-linker=hoisted`（0 符号链接/目录联接），强制校验纯净度后输出 `DevLearn-<Version>-win-x64.zip` 与 `.sha256`。
  - `.github/workflows/release.yml`：支持 `v*` 标签与手动 `workflow_dispatch`，最小权限 `contents: write`，先跑离线验证 → 便携打包 → 清空系统 Python/Node PATH 解压冒烟自测 → 上传产物并在 tag 触发时自动发布 GitHub Release。
- **测试与文档**：
  - `test/test_history.py`：新增不占 `8765` 的 `test_portable_find_node_and_preflight` 单测。
  - `README.md`、`docs/ARCHITECTURE.md`、`docs/DECISIONS.md`：解除「必须用 Edge」限制，明确支持任意现代浏览器（Chrome / Edge / Firefox 等），并将绿色便携包双击 `DevLearn.cmd` 置为第 1 推荐上手方式。

### 6.2 独立复验命令与结果
| 检查项 | 命令 / 场景 | 结果 |
|---|---|---|
| 便携包产物与校验 | `dist/DevLearn-p29-test-win-x64.zip`（`85.59 MB`，`89,751,409` bytes）+ `.sha256` 校验 | **通过**（`SHA256_OK: 16ac34fb...1a11a`，0 符号链接，0 开发依赖，0 `pyvenv.cfg`） |
| 独立零 PATH 便携冒烟 | 解压至含中文与空格的临时目录（`DevLearn 独立复验 ...`），清空 `PATH` 仅留 `C:\Windows\System32;C:\Windows`，隔离空 `DEVLEARN_DATA_DIR`，不碰 `8765` | **通过**（`INDEPENDENT_PORTABLE_SMOKE_PASS`：`preflight`、`/`、`/api/pair`、`/api/health`、`22` 节点图谱、离线导师对话 `233` 字经便携 Node+Pi 1.6.0、Python Job Object 练习检查正反用例均通过） |
| 生产构建与契约 | `pnpm.cmd build`；`openapi-typescript openapi.json -o src/schema.d.ts --check` | **通过**（Exit 0） |
| 离线教学评测与 Node 单测 | `node test/eval/run_eval.mjs`；全部 8 份 Node 单测 | **通过**（16/16 PASS；54/54 PASS） |
| 后端离线 `pytest` | `backend\.venv\Scripts\python.exe -m pytest -p no:cacheprovider test --ignore=test/test_launcher.py -q` | **通过**（138 passed, 2 skipped） |
| 文档链接与隐私扫描 | 6 份核心文档链接/锚点检查 + 12 份 P29 文件隐私扫描 | **通过**（198 处链接 0 错误；隐私扫描 0 命中） |

- **未验证项**：`test/test_launcher.py`、`test/browser.mjs`、`test/launcher_browser.mjs`（按 Windows 8765 护栏跳过）；`.github/workflows/release.yml` 待推送 `v*` 标签或手动在 GitHub Actions 触发时做云端发版实测（其打包与零 PATH 冒烟脚本已在本地 Windows 环境实测通过）。
- **独立复核验收建议**：**建议签核 P29**。
- **用户签核**：2026-12-15 用户已签核 P29 并批准提交推送至 `origin/main`。

---

## 7. P29 追加修复记录（2026-12-16）：v1.0.0 发布冒烟的中文输出编码

- **原因**：v1.0.0 标签触发的 `Release Portable Windows Bundle` #2（run 49582754901，2026-12-15T15:57:28Z）在前 11 步通过后，第 12 步 `Smoke-test unzipped portable bundle with zero system Python/Node PATH` 失败。英文 Windows runner 的管道 stdout 使用 cp1252，`backend/app/main.py:91` 的配对码 print 含中文，抛出 `UnicodeEncodeError: 'charmap' codec can't encode characters in position 9-15: character maps to <undefined>`，导致 app 启动失败；第 13-14 步（上传产物、创建 Release）因此被跳过，GitHub 上 0 个 Release。另两次手动运行 #1（49582072008）、#3（49587797202）也报同一错误。
- **决定**：两层修复。`backend/app/main.py` 新增 `configure_redirected_stdio()`：仅对非 tty 的 `TextIOWrapper` 设置 `reconfigure(encoding="utf-8", errors=stream.errors)`，并在 `lifespan` 开头、配对码 print 前调用。`.github/workflows/release.yml` 的 `release-windows` job env 增加 `PYTHONUTF8: "1"`。`test/test_history.py` 新增 `test_app_lifespan_redirected_output_is_utf8`，以 `PYTHONIOENCODING=cp1252` 子进程进入 app lifespan 验证启动输出。
- **复验**：聚焦测试 `backend\.venv\Scripts\python.exe -m pytest -p no:cacheprovider test/test_history.py -q -k "redirected_output_is_utf8"` → `2 passed, 11 deselected`；全量 `backend\.venv\Scripts\python.exe -m pytest -p no:cacheprovider test --ignore=test/test_launcher.py -q` → `139 passed, 2 skipped`（上一基线 138 passed, 2 skipped，净增 1 个测试）；workflow YAML 用 Node `yaml` 解析通过且 `release-windows.env.PYTHONUTF8 == "1"`。
- **云端复验**：提交 `3a70edc` 已推送 `origin/main`，并将尚无 Release 的 `v1.0.0` 标签改指该提交（`f9cc7f5` → `4974b70`，指向 `3a70edc`）。触发的 `Release Portable Windows Bundle` #4（[run 49598840723](https://github.com/byless91/DevLearn/actions/runs/49598840723)，2026-12-15T17:10:13Z–17:14:38Z）**completed / success，19/19 步全部成功**（含第 12 步冒烟测试与第 14 步 Publish GitHub Release）；同提交 CI run 49598742041 也为 success。GitHub Release [v1.0.0](https://github.com/byless91/DevLearn/releases/tag/v1.0.0) 已发布（id 483599143，draft=false，prerelease=false），含 `DevLearn-v1.0.0-win-x64.zip`（92,468,913 bytes，sha256 `4d08cf163a16f5566559d3ce7c62e189b0302c22790b0a35c9866c9ed4112969`）与同名 `.sha256`，文件内校验值与 GitHub 的 asset digest 一致。
