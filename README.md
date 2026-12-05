# DevLearn · 本机学习工作台

在 Windows 浏览器中学习 Mini Agent 的三章代码练习和《读懂一次 Agent 调用轨迹》的两章阅读练习，同时支持在交互式知识图谱上整理节点与个人标签、在应用内自编排可自测的阅读课。导师与编课助手默认使用离线模拟。

## 第一次安装与构建

在检出的项目根目录打开 PowerShell。准备 Microsoft Edge、Node 24.14.0、Corepack 0.34.6、uv 0.11.28 和 Python 3.13.12。项目锁定 pnpm 10.32.1。首次安装需要网络或完整的本机依赖缓存。下面的 Corepack 命令将 pnpm 启动文件放在临时目录，只为当前 PowerShell 会话添加 PATH，构建脚本里的 pnpm 也会使用它。

```powershell
$devLearnBin = Join-Path ([IO.Path]::GetTempPath()) ("devlearn-pnpm-" + [guid]::NewGuid())
New-Item -ItemType Directory -Path $devLearnBin | Out-Null
corepack enable --install-directory $devLearnBin pnpm
$env:Path = "$devLearnBin;$env:Path"
pnpm.cmd --version
pnpm.cmd install --frozen-lockfile
uv sync --project backend --locked --python 3.13.12
pnpm.cmd build
```

`pnpm.cmd --version` 应输出 `10.32.1`。默认依赖源连接失败时，先修复网络，或使用你信任且可访问的 npm 镜像。设置 `COREPACK_NPM_REGISTRY` 后重试 pnpm 版本命令，并在安装命令末尾加 `--registry=<同一镜像的 HTTPS 地址>`。已有完整缓存时，可分别在 pnpm 安装和 uv 同步命令后加 `--offline`。

## 日常启动与停止

在项目根目录运行以下命令。构建完成后，日常启动和离线练习无需重新安装依赖或提供 API 密钥。

```powershell
.\backend\.venv\Scripts\python.exe -m backend.serve
```

用 Edge 打开 [本机工作台](http://127.0.0.1:8765)，输入终端显示的一次性配对码。进入后应看到 Mini Agent 的三个章节、指导内容和导师栏。配对码 5 分钟有效，最多尝试 5 次，成功兑换后立即失效。失效时按 Ctrl+C 退出，重启获取新码。

应用数据默认保存在用户主目录的 `.devlearn` 下。可在启动前用 `DEVLEARN_DATA_DIR` 指定私有目录，重启后继续使用同一目录即可找回绑定和进度。

- 浏览器显示连接被拒绝时，检查启动终端是否仍在运行。缺少构建产物时，完成上面的安装与构建后再启动。
- 8765 被占用时，检查是否已有 DevLearn 实例。要重启该实例，在它的 PowerShell 窗口按 Ctrl+C，等退出后再启动。

## 首次练习 · 实现工具调用

1. 打开「知识关系图谱」，搜索并选中「工具调用」。可展开「直接关系」查看节点之间的联系。点「Mini Agent／学习：实现工具调用」进入第三章。
2. 在本机 NTFS 磁盘创建空目录。点「配置练习目录」，或展开左栏「练习目录」后点「绑定本机目录」。点「选择文件夹」或填入绝对路径，选「在空目录初始化练习」，依次预览、确认。工作台会切换到该目录，并在磁盘创建 `loop.py`。已有目录可以只读接入。
3. 打开「测试」，依次点「预览本步测试」和「确认运行测试」。原稿缺少第三章实现，应显示「检查未通过」。检查将已保存文件的副本放到临时目录，由当前 Windows 用户权限运行真实 Python。只确认运行你信任的代码。
4. 回到「指导」，点「打开 loop.py」，选中 `# TODO 03` 注释下一行的整条 `raise NotImplementedError("练习 03：等待工具")`。在导师栏用 Guided 提问，阅读分级提示。切换到 Assist 再提问，点「查看修改提案」看「修改对比」，核对后点「应用修改」。两种导师模式都使用本机模拟，确认应用后才会保存到磁盘。也可在「编辑」中手写代码，经修改对比确认保存。
5. 再运行本步测试，确认显示「检查通过」，回「指导」点「标记完成」。测试结果对应一个文件版本，章节完成状态由学习者确认。
6. 在服务终端按 Ctrl+C，重启并重新配对，展开「练习目录」，从「当前练习目录」选回原目录，再打开第三章。应能找回已保存代码、导师回复、测试和完成状态。若要撤销应用，在「编辑」中点「预览撤销」再「确认撤销」。撤销后测试页会标出「旧版本结果」，手动完成仍保留。

如果先用演示练习 A/B，编辑只在当前页面保留，刷新会清除。两个演示目录的进度和导师会话各自保存。窄屏可以通过「章节 / 学习 / 导师」切换面板。

### 开始阅读课 · 读懂一次 Agent 调用轨迹

打开左栏「课程与内容」，点「预览轨迹课」并确认导入，即可开始第一章。课程随源码提供。打开 `trace.txt` 找到首次响应，再按调用 ID 匹配两条交错返回的工具结果。原稿只读，可向离线导师提问，核对后手动标记完成。之后可在左栏课程选择器、课程列表或图谱中的「工具调用」节点进入对应章节。

### 导入内容与设置导师

打开「课程与内容」，展开「导入本机目录」，选择项目包或知识包，填写本机目录的绝对路径并预览、确认。项目包使用 manifest.json、声明的章节 Markdown 和静态原稿，知识包使用 knowledge.json。可参考 test/fixtures 中的 P4 小样。导入后从课程列表或知识图谱打开。导入课程支持离线指导和手动进度，已有课程记录按项目隔离。

同页展开「导师设置」可启停分级提示 Skill，或在 DoCode 预设中选择 deepseek-v4.1-flash 与 glm-5.3-flashx。凭据从启动服务的环境或受限的 Pi 配置读取，界面只显示本地配置状态。真实模式使用 Pi SDK 1.6.0，仅接受内置问题与不超过 512 字的原稿选区。真实绑定和导入课程仅使用离线导师。网关连通和成本未经实测时显示未知。

### 交互图谱与个人标签

从左栏打开「知识关系图谱」，可直接拖动节点整理布局（位置按浏览器与知识包版本保存，可随时「恢复默认布局」），也能按关键词、类型或「局部探索」筛选并向离线导师询问关系依据。在节点详情点「添加标签」即可为知识点打上个人标签；点击右上「我的标签」可跨知识包汇总并一键定位回对应节点。

### 自编排阅读课

在「课程与内容」点「新建阅读课」，可按章编写标题、目标、Markdown 正文与简答自测题，支持拖拽或键盘上移/下移排序、关联已安装知识包节点、展开右侧「问 Agent」自由提问或请助手按本章材料拟题/审题（离线模拟默认开启）。点「试学本章」以学习者视角先答后看答案；确认无缺项后点「发布到本机」，即可从课程列表与图谱进入学习。已发布课程需调整时，可从草稿列表点「另存为新课」。

## 开发与验证

开发模式先在后端终端设置 `$env:DEVLEARN_DEV_PROXY='1'`，用日常启动命令运行后端。另开终端在根目录准备 pnpm 后运行 `pnpm.cmd dev`，访问 [开发工作台](http://127.0.0.1:5173)。生产模式在新终端使用默认环境。开发浏览器验收需要 5173 空闲，生产和正式启动器验收需要 8765 空闲。运行以下离线回归前退出已启动的开发和生产服务。

```powershell
Remove-Item Env:DEVLEARN_TEST_REAL -ErrorAction SilentlyContinue
.\backend\.venv\Scripts\python.exe -m pytest -q test
node --test test/approval.test.mjs test/session.test.mjs test/dev-proxy.test.mjs test/teaching-settings.test.mjs
.\backend\.venv\Scripts\python.exe scripts/export_api.py
node frontend/node_modules/openapi-typescript/bin/cli.js frontend/openapi.json -o frontend/src/schema.d.ts --check
node test/browser.mjs --dev
node test/browser.mjs
node test/launcher_browser.mjs
node test/launcher_browser.mjs --mini-agent
node test/course_browser.mjs frontend/dist
# 配对独立回归需传入隔离的静态构建副本（不可直接传 frontend/dist）
$pairDist = Join-Path ([IO.Path]::GetTempPath()) ("devlearn-pair-" + [guid]::NewGuid().ToString("N"))
Copy-Item -Recurse -Force frontend/dist $pairDist
try { node test/pairing_browser.mjs $pairDist } finally { Remove-Item -Recurse -Force $pairDist -ErrorAction SilentlyContinue }
node test/author_browser.mjs frontend/dist --workbench-visual --formal
node test/author_browser.mjs frontend/dist --visual --formal
node test/author_browser.mjs frontend/dist --formal --assistant
```

浏览器验收使用本机 Edge 和独立临时数据。正式启动器用例在同一个临时配置中两次启动并用 Windows Ctrl+C 事件停止。`--mini-agent` 复跑上述首练，文件摘要、重启归属和截图写入 `test-results/p5-formal/`。双课程用例使用独立回环端口，记录写入 `test-results/p6/courses/`。全站视觉与编课正式回归记录写入 `test-results/p8/author/`。外部模型检查由单独的 `test/compare_latency.py` 提供。

## 安全边界与开源说明

- **仅限单机本机使用**：服务仅绑定 `127.0.0.1:8765`，依赖一次性配对码、`HttpOnly; SameSite=Strict` Cookie、`X-CSRF-Token` 与 `Host`/`Origin` 白名单防护，**切勿暴露到局域网或公网**。
- **代码自测执行边界**：内置练习测试与自编 Python 测试在临时目录通过 Windows Job Object（5 秒超时、4 KiB 输出上限）执行，**并非操作系统级安全沙箱**，仍以当前 Windows 用户权限运行。请仅运行你信任的代码与自编课程测试脚本。
- **外部模型与凭据读取**：导师与编课助手默认使用本机离线模拟，不会自动发送任何数据到外部接口。显式切换为真实模型时，服务端从环境变量 `DOCODE_API_KEY` 或受限的 `~/.pi/agent/models.json`（仅匹配 `https://docode.cc/v1`）读取凭据，不向浏览器暴露；「接入本地项目目录」读取源码时会自动跳过 `.env` / `.env.*`（`.env.example` 等模板除外）、私钥/证书及常见凭据文件。
- **开源许可与维护说明**：本项目采用 [MIT License](LICENSE) 开源，为个人开发维护的本地学习工具，按个人节奏持续迭代，欢迎试用与交流。

## 文档与阶段记录

- **架构与决策**：[架构现状](docs/ARCHITECTURE.md) · [有效决策](docs/DECISIONS.md)
- **阶段记录**：[P0 技术验证](docs/P0_ACCEPTANCE.md) · [P1 最小学习闭环](docs/P1_TASKS.md) · [P2 知识图谱](docs/P2_TASKS.md) · [P3 代码工作区](docs/P3_TASKS.md) · [P4 扩展与本机启停](docs/P4_TASKS.md) · [P5 Windows 候选版](docs/P5_TASKS.md) · [P6 学习工作台与多课程](docs/P6_TASKS.md) · [P7 交互图谱与个人标签](docs/P7_TASKS.md) · [P8 自编排阅读课](docs/P8_TASKS.md)
