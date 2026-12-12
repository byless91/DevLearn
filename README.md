# DevLearn · 本机工程学习工作台

> **平台说明：Windows 10/11 优先**（本机目录锁定、文件夹选择器与受控 Python 检查器基于 Windows NTFS 与 Job Object 实现；前端默认面向 Microsoft Edge 桌面与窄屏使用）。

DevLearn 是一个 Local-First 的个人工程学习工作台：你可以在宽屏交互式**多专区知识图谱**中梳理概念、点开**知识点微课**记笔记，在**阅读课与代码练习**中结合真实 GitHub / 本机源码向**连续会话 AI 学习导师**通过 `@` 精准引用提问，并在应用内自编排可发布、可自测的阅读课。

- 默认以**离线演示模式**开箱即用（零 API 费用）；
- 随时在「**导师设置**」中填入你自己的 **OpenAI / DeepSeek / Ollama（本机）/ DoCode / 任意 OpenAI 兼容端点** API Key 切换真实模型；
- 刷新页面通过原生 Hash URL 自动恢复当前专区、图谱、课程章节或微课位置。

---

## 快速上手（3 步体验）

### 第 1 步：安装、构建与启动配对

在检出的项目根目录打开 PowerShell。准备 **Microsoft Edge**、**Node 24**、**Corepack**、**uv** 与 **Python 3.13**（项目锁定 `pnpm@10.32.1`）：

```powershell
$devLearnBin = Join-Path ([IO.Path]::GetTempPath()) ("devlearn-pnpm-" + [guid]::NewGuid())
New-Item -ItemType Directory -Path $devLearnBin | Out-Null
corepack enable --install-directory $devLearnBin pnpm
$env:Path = "$devLearnBin;$env:Path"
pnpm.cmd install --frozen-lockfile
uv sync --project backend --locked --python 3.13
pnpm.cmd build
.\scripts\start.ps1
```

启动后会自动打开默认浏览器并通过一次性 URL 片段 `#pair=<16位配对码>` 完成**免复制自动配对**（浏览器进入页面后立即擦除地址栏片段，绝不向服务端发送或写入访问日志）。如需仅启动服务不自动弹浏览器，可运行 `.\scripts\start.ps1 -NoBrowser`（或 `.\backend\.venv\Scripts\python.exe -m backend.serve --no-browser`），再手动打开 [http://127.0.0.1:8765](http://127.0.0.1:8765) 复制终端显示的 16 位「一次性配对码」（5 分钟有效，最多尝试 5 次，兑换即失效）。

- 应用数据默认保存在 `%USERPROFILE%\.devlearn`（可用 `DEVLEARN_DATA_DIR` 覆盖，SQLite 开启 `WAL` 模式）。
- 若 `8765` 端口被占用，请先在已有 DevLearn 终端按 `Ctrl+C` 停止后再启动。

### 第 2 步：探索知识图谱与阅读课，按需配置自己的 AI 模型

1. **漫游多专区知识图谱与微课**：从顶部或左栏进入「知识关系图谱」，可切换或新建学习专区、拖拽整理节点位置、打上个人标签，点击任意节点打开**知识点微课**查看精简要点并编辑个人 Markdown 笔记。
2. **开始课程与项目读码**：打开内置 `Mini Agent` 课程或「课程与内容」中的阅读课（如《读懂一次 Agent 调用轨迹》），可在章节上方展开「**项目读码**」读取公开 GitHub 仓库或本机只读项目目录的核心源码。
3. **接入真实模型（可选，BYOK / Ollama）**：点击右侧导师栏顶部的「**离线演示**」状态按钮或「**配置模型**」打开「**导师设置**」：
   - 选择预设服务商（**OpenAI** / **DeepSeek** / **Ollama（本机）** / **DoCode** / **自定义兼容端点**），填写 Base URL、模型名与 API Key（本机 Ollama 无需密钥）；
   - 点击「**测试连接**」探测 `/models` 连通性与可用模型样例，保存后即可在导师栏与编课助手切至真实模型。

### 第 3 步：连续伴读提问、一键沉淀笔记与自编排阅读课

- **伴读与 `@` 精准引用**：右侧「AI 学习导师」按课程 / 知识点 / 图谱分场景保持连续对话（超 75% 上下文自动压缩，可随时点「新对话」开启新一轮）；在输入框键入 `@` 或点击 `+ 引用` 可按需挂载本课其他章节、知识点或已读项目源码文件；可将满意回复一键沉淀到对应知识点笔记。
- **自编排阅读课**：在「课程与内容」点击「新建阅读课」，填写课程名、章节名与 Markdown 正文即可发布到本机（可选添加简答题或受控 Python 代码自测题，支持原地编辑再发布与真实模型编课助手拟题/审题）。

---

## 分享教材，保留我的笔记

在知识点微课中，点「编辑教材」修改可分享的正文和教材链接。正文下方的「我的笔记」独立保存个人链接、手写笔记和导师摘记。恢复默认教材不会清除笔记。升级后，旧库中的混合正文与链接仍在「我的笔记」，标为「原有内容，仅自己可见」。如需分享，请自行选取并复制到教材。

节点提问与 `@` 引用默认只取该知识点的摘要和教材。要讨论私人内容，请主动选中相关文字再提问。历史对话里的内容仍会保留。

导出专区包默认不带微课正文。勾选后只加入教材和教材链接，分享前也要检查所选课程。导入含正文的 v1 包时，先确认是否把正文与链接作为教材，不确定可选「仅导入结构与课程」。同 ID 默认另存副本，覆盖升级时可单独确认替换教材，不替换个人笔记。

## 进阶练习：本机 NTFS 代码工作区（可选）

如果希望在真实磁盘上完成 `Mini Agent` 代码练习并运行受控 Python 检查器：

1. 在本机固定 NTFS 磁盘创建一个空目录，在课程页点「配置练习目录 → 绑定本机目录」，选「在空目录初始化练习」并依次预览、确认，工作台会在该目录生成 `loop.py`（已有目录默认只读接入）。
2. 在「编辑」中修改代码或用导师 `Assist` 模式生成修改提案，在「修改对比（Diff）」核对后确认落盘；支持单步「预览撤销 / 确认撤销」。
3. 打开「测试」依次点「预览本步测试 → 确认运行测试」验证通过后手动标记章节完成。

> 如果暂不绑定磁盘，可直接使用内置演示目录（编辑仅在当前页面保留，进度与导师对话按目录隔离保存）。

---

## 本机个人备份与恢复

在仓库根目录运行。备份使用当前 `DEVLEARN_DATA_DIR`，未指定时读取本人主目录下的 `.devlearn`。服务运行时也可备份。请在数据目录外选择本人可控、已有的本地 NTFS 目录和未使用的文件名。

```powershell
.\backend\.venv\Scripts\python.exe -m backend.serve --backup "D:\DevLearnBackups\学习快照.db"
.\backend\.venv\Scripts\python.exe -m backend.serve --restore "D:\DevLearnBackups\学习快照.db" --into "D:\DevLearn恢复"
```

只恢复上述命令生成的本人可信独立快照到同机的新空目录。当前维护入口支持 v13、v14 学习库。首次启动服务时会把旧库升级到 v14，建议升级前先备份。不要直接恢复原 `learning.db`，运行中的新提交可能仍在 WAL 中。原服务退出后，在新的 PowerShell 窗口从仓库根目录试开副本。

```powershell
$env:DEVLEARN_DATA_DIR = "D:\DevLearn恢复"
.\backend\.venv\Scripts\python.exe -m backend.serve
```

核对课程、草稿、专区、笔记、标签、进度、已学及对话。原练习目录保留绑定记录，恢复后只读，访问时重新核对目录身份。不会接续执行任务或恢复撤销权限。退出试用窗口并按原方式启动可回原库。

**快照未加密，请勿当作分享包。** SQLite 备份可能含私人正文、历史代码和路径，不含独立凭据文件、运行日志、Pi 会话目录、浏览器暂存和磁盘练习原文件。对话仅恢复库内保留记录，无法还原完整模型上下文。

## 开发与离线验证

开发模式先在后端终端设置 `$env:DEVLEARN_DEV_PROXY='1'` 并启动 `.\backend\.venv\Scripts\python.exe -m backend.serve`，另开终端运行 `pnpm.cmd dev` 访问 [http://127.0.0.1:5173](http://127.0.0.1:5173)。

所有自动化测试默认纯离线运行（**切勿设置 `DEVLEARN_TEST_REAL`**），与 [.github/workflows/ci.yml](.github/workflows/ci.yml) 保持一致：

```powershell
Remove-Item Env:DEVLEARN_TEST_REAL -ErrorAction SilentlyContinue
pnpm --filter devlearn-agent build
.\backend\.venv\Scripts\python.exe scripts/export_api.py
pnpm --filter devlearn-web exec openapi-typescript openapi.json -o src/schema.d.ts --check
pnpm --filter devlearn-web build
node --test test/hash-route.test.mjs test/session.test.mjs test/teaching-settings.test.mjs test/approval.test.mjs test/author-session.test.mjs test/dev-proxy.test.mjs
.\backend\.venv\Scripts\python.exe -m pytest test --ignore=test/test_launcher.py -q
```

隔离端口 Edge 端到端回归（逐条顺序运行，不依赖占用 8765 的日常实例）：

```powershell
node test/author_browser.mjs frontend/dist --workbench-visual
node test/author_browser.mjs frontend/dist --assistant
node test/author_browser.mjs frontend/dist --visual
node test/author_browser.mjs frontend/dist --p19-a
node test/author_browser.mjs frontend/dist --p19-d
node test/course_browser.mjs frontend/dist
```

如需运行绑定 `8765` 的启动器与配对全套验证，请先退出运行中的 DevLearn 实例后再执行 `pytest test/test_launcher.py`、`node test/browser.mjs`、`node test/launcher_browser.mjs` 等用例。

---

## 安全边界与开源说明

- **仅限单机本机使用**：服务仅绑定 `127.0.0.1:8765`，依赖一次性配对码、`HttpOnly; SameSite=Strict` Cookie、`X-CSRF-Token` 与 `Host`/`Origin` 白名单防护，**切勿暴露到局域网或公网**。
- **代码自测执行边界**：内置练习测试与自编 Python 自测在临时目录通过 Windows Job Object（5 秒超时、4 KiB 输出上限）执行，**并非操作系统级安全沙箱**，仍以当前 Windows 用户权限运行；请先展开并检查完整测试脚本。当前页面仅对同一课程、版本、章节和脚本记住确认，刷新后须重新确认。
- **凭据隔离与防 SSRF**：新密钥默认只在本次服务内存中使用。选择“在此 Windows 账户保存”后，由用户级 DPAPI 加密写入独立的 `<DATA_DIR>/provider-credentials.json`。同账户运行的程序仍须信任。密钥按服务商和完整 Base URL 区分，临时密钥优先，服务重启后原有保存项仍生效。“清除此地址密钥”移除该地址的临时和保存项。旧版明文文件须逐项确认原地址后迁移或全部清除，迁移失败会保留原明文。服务商专用环境变量只用于对应预设地址，旧 Pi 配置只兼容原 DoCode 地址。通用 `DEVLEARN_API_KEY` 不再自动使用。自定义端点仅放行远端 `https://`（拦截私网与云元数据地址）或本机回环 `http://127.0.0.1` / `http://localhost`；项目读码会自动跳过 `.env` / `.env.*`（模板文件除外）、私钥、证书及常见凭据文件。
- **开源许可与维护说明**：本项目采用 [MIT License](LICENSE) 开源，为个人开发维护的本地学习工具，按个人节奏持续迭代，欢迎试用与交流。

## 文档与阶段记录

- **架构与决策**：[架构现状](docs/ARCHITECTURE.md) · [有效决策](docs/DECISIONS.md)
- **阶段记录**：[P0–P17 完整目录见 AGENTS.md](AGENTS.md#阶段计划与交接) · 最新阶段：[P16 开放学习专区包导出与一键导入](docs/P16_TASKS.md) · [P17 界面减法、状态单源化与免复制配对](docs/P17_TASKS.md)
