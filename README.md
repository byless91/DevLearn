# DevLearn · 本机工程学习工作台

> **平台与定位**：Local-First 的个人工程技术学习工作台，**Windows 10/11 桌面端优先**（本机目录锁定、文件夹选择器、DPAPI 密钥保护与受控 Python 检查器基于 Windows NTFS 与 Job Object 实现；移动端适配计划在整体桌面功能完成后再专项评估）。

DevLearn 不是通用聊天框，也不是传统静态文档站——它把**知识图谱、微课教材、阅读与代码练习、真实项目读码、以及懂你当前卡点的 AI 学习导师**放进同一个纯本机运行的工作台：

- **开箱即用，零费用体验**：默认以**离线演示模式**启动，不花一分钱即可体验完整学习、练习、图谱、编课与专区导出闭环；
- **自带模型，无厂商锁定**：随时在「导师设置」中接入你自己的 **OpenAI / DeepSeek / Ollama（本机）/ DoCode / 任意 OpenAI 兼容端点**；
- **数据完全留在本机**：所有学习进度、笔记、自编课程与专区包都保存在你的电脑中，无中心服务器、无需注册账号。

---

## 界面实拍

| 课程学习、代码练习与连续会话导师 | 宽屏知识关系图谱与学习记录 |
|---|---|
| ![课程学习与导师工作台](docs/assets/workbench-study.png) | ![知识关系图谱与学习证据](docs/assets/knowledge-graph.png) |

| 知识点微课「教材 / 我的笔记」直达视图 | 自编课 AI 辅助编题与双向试跑校验 |
|---|---|
| ![知识点微课与私人笔记](docs/assets/node-study-notes.png) | ![自编课 AI 编题与双向试跑校验](docs/assets/author-ai-exercise.png) |

---

## 核心功能一览

| 能力 | 你能做什么 |
|---|---|
| **多专区知识图谱与微课** | 在宽屏交互式图谱中切换/自建学习专区、拖拽整理布局、打个人标签；点开任意节点通过顶部「教材 / 我的笔记」直达视图学习微课或记录私密笔记，可点「让导师考考我」基于当前已保存教材做单题隔离自检，实时查看关联章节完成度与笔记记录，并手动标记「已学」点亮图谱徽章。 |
| **专注工作台与代码练习** | 支持左右分栏拖拽、一键收起/展开目录与导师栏（持久化布局，`Alt+[` / `Alt+]` / `Alt+/` 快捷切换）；内置 `Mini Agent`、`Vibe Coding 实战入门` 与任意自编 Python 题均支持页面测试、四级递进排查与通过后「换个情境试试」追问纠偏；阅读课支持「本章自测 → 请导师点评」。 |
| **安全可控的项目与文档读码** | 在课程或知识点页展开「项目读码」，按「选源看点 → 预览清单按需勾选文件 → 确认再替换」读取公开 GitHub 仓库、本机只读目录（≤12 文件 / 64 KiB，自动过滤敏感文件）或静态 HTTPS 参考文档（严格防 SSRF），读取后可一键「引用提问」直挂导师 `@` 引用。 |
| **懂进度的连续会话 AI 导师** | 按课程 / 知识点 / 图谱保持连续对话并自动按学习要点做 6 段压缩；默认针对窄侧栏优化首句点题与短分段表达，并在「导师设置」提供「通俗易懂 / 只看重点 / 深入原理」三档表达偏好（下轮生效、不清空对话，与「分级引导 / 直接讲解」互不影响，直接讲解支持「换个说法」快捷追问）；感知已学进度与卡点，支持正文/代码划选常驻引用预览条、`@` 点读资料、GFM 表格与中文加粗清晰渲染，并可在导师回答中划选片段「存选中片段」或一键「查看笔记」直达。 |
| **AI 辅助自编课与开放专区包** | 在「课程与内容 → 创建内容 ▾」一站式新建阅读课、从已有 Markdown / `.md` 文件离线围栏感知拆章建稿或新建学习专区（顶栏内置「创作指南」，编课目录提供「完善建议」快速定位缺项，发布后可一步「导出专区包」）；配置真实模型后支持图谱「AI 提取节点与关系」、编课「AI 补目标与关联」、知识点「AI 起草微课」（均做原文依据校验且绝不读取私人笔记）及 Python 5 件套编题与双向试跑校验；支持原地发布更新、`.zip` / GitHub URL 导入导出，以及脱离主仓库的独立 `devlearn-creator` Skill 外部 Agent 白箱创课。 |
| **本机 NTFS 练习区与一键备份** | 可选绑定本机空 NTFS 目录做真实磁盘练习、Diff 预览落盘与单步撤销；支持在「课程与内容」页面内一键导出独立 `.db` 学习库备份，或通过命令行在线备份与离线安全恢复。 |

---

## 快速上手（3 步开始）

### 第 1 步：启动 DevLearn（两种方式二选一）

**浏览器支持**：日常使用支持**任意现代桌面浏览器（Chrome / Edge / Firefox / Brave 等）**，启动后自动调用系统默认浏览器打开并完成免复制配对。

#### 方式一：Windows 绿色便携包（推荐，零环境配置）

无需安装 Python、Node.js、uv、pnpm 或 Git：

1. 前往本仓库 **GitHub Releases** 下载最新 `DevLearn-*-win-x64.zip`（可按同目录 `.sha256` 校验完整性）；
2. 解压到任意本机 NTFS 目录（支持中文与空格路径，请保持整个 `DevLearn` 目录完整）；
3. 直接**双击 `DevLearn.cmd`**，稍候会自动在系统默认浏览器打开并完成 `#pair=` 免复制配对；关闭命令行窗口或按 `Ctrl+C` 即优雅停止。

更新便携版前，先在「课程与内容」导出学习库备份，再把新包解压到新目录。学习数据默认在
`%USERPROFILE%\.devlearn`。如需试用候选包，请先在 PowerShell 设置
`$env:DEVLEARN_DATA_DIR = (Join-Path $env:TEMP 'DevLearn-候选测试')`，再从新目录启动
`.\DevLearn.cmd`。请给每次独立试用选用一个新的空目录名。

#### 方式二：开发者从源码运行 / 自行打包便携版

源码环境要求：**Windows 10/11**、**Node 24**、**Corepack**、**uv** 与 **Python 3.13**（仓库锁定 `pnpm@10.32.1`）。在项目根目录打开 PowerShell 运行：

```powershell
# 1. 可选：先检查本机运行环境与构建产物状态
.\scripts\start.ps1 -CheckOnly

# 2. 首次运行：自动同步 Python 3.13 虚拟环境、安装前后端依赖并完成生产构建
.\scripts\start.ps1 -Setup

# 3. 启动 DevLearn（也可直接双击根目录 DevLearn.cmd）
.\scripts\start.ps1
```

如需在本地打包绿色便携 `.zip`（输出到 `dist/`，含 `.sha256`）：

```powershell
.\scripts\package_portable.ps1 -Version "v1.3.0"
```

<details>
<summary>查看手动分步安装命令</summary>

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

</details>

启动后会自动打开浏览器，通过一次性 URL 片段 `#pair=<16位配对码>` 完成**免复制自动配对**（页面加载后立即擦除地址栏片段，绝不发往服务端或写入日志）。

- 仅启动服务不自动弹浏览器：运行 `.\scripts\start.ps1 -NoBrowser`（或 `.\backend\.venv\Scripts\python.exe -m backend.serve --no-browser`），再打开 [http://127.0.0.1:8765](http://127.0.0.1:8765) 输入终端显示的一次性配对码（5 分钟有效、最多 5 次尝试、兑换即失效）。
- 应用数据默认位于 `%USERPROFILE%\.devlearn`（可用 `DEVLEARN_DATA_DIR` 覆盖）；若 `8765` 端口被占用，先在已有 DevLearn 终端按 `Ctrl+C` 停止。

### 第 2 步：开始学习，按需接入自己的 AI 模型

1. **漫游图谱与课程**：左栏切换「学习」「知识关系图谱」「课程与内容」，刷新页面自动通过 Hash URL 恢复当前位置。
2. **体验项目读码**：在章节顶部点「项目读码」，先看自带 GitHub 推荐看点或选择本机只读目录，预览文件清单后再点「使用此项目」，随后在已读文件清单点「引用提问」或在右侧输入 `@` 点读单个源码文件。
3. **切换真实模型（可选）**：点右侧导师栏顶部的「离线演示」按钮打开「导师设置」，选择预设（**OpenAI / DeepSeek / Ollama / DoCode / 自定义兼容端点**），点击「测试连接」验证后保存即可在导师与编课助手启用真实模型。

### 第 3 步：练习、追问、沉淀与分享

- **做题与纠偏**：在 `Mini Agent` 编辑代码并运行测试；遇到失败点「问导师排查」可获得分级引导（默认启用 `guided-hints 1.1.0`，前两轮不直接剧透完整代码）；全部通过后可点「换个情境试试」，直接在输入框写出你的预测和理由，导师会顺着你的误解反问纠偏，而不是直接抛答案。
- **知识点自检与表达偏好**：在知识点教材页点击「让导师考考我」进入单题自检（仅基于当前已保存教材，隔离私人笔记与项目源码，不自动打分或改「已学」状态）；在「导师设置 → 表达偏好」可按需选择「通俗易懂（默认）」「只看重点」或「深入原理」，保存后下一轮生效并保留当前对话与教学方式。
- **笔记与分享隔离**：知识点微课中「编辑教材」用于可分享的正文和链接；「我的笔记」标签页独立存放你的私密笔记、个人链接与导师摘记。直接提问、 `@` 引用和导出专区包默认只读取教材与摘要，不带私人笔记与已学标记（导出专区包默认甚至不带微课正文，需手动勾选）。
- **课程与内容**：用「我的课程」「编课草稿」「学习专区」「数据备份」切换任务。课程和草稿可查看当前专区或全部专区。已完成的课程显示「复习课程」，复习会保留进度。点「返回学习位置」回到原章节、知识点或图谱。
- **章节进度与知识点**：在章末用「标记完成」或「取消完成」。取消后，仅当前课程版本和练习目录中的这一章回到学习中，测试、代码、笔记和导师记录仍保留。图谱把有已完成关联章节的知识点标为「已接触」。只有在知识点页手动标记后才显示「已学」，且可随时取消。旧版仅因课程达成而自动点亮的节点会显示为「已接触」，手动标记会保留。
- **自编课程**：在「课程与内容 → 创建内容 ▾」选择「新建阅读课」空白建稿，或选「从 Markdown 创建」离线将已有 Markdown 教程按 `##` 拆章并调整合并后一次创建草稿（顶栏「创作指南」可随时查看简明本地指引）；编课时可展开章节目录「完善建议」按缺项跳到对应章节补齐可选目标、关联或自测；源草稿仍可从「编课草稿」继续编辑，原地再发布会保留已有学习进度；发布成功后可直接一步「导出专区包」。
- **网页端 AI 创作辅助（配置真实模型后可用）**：图谱编辑器支持「AI 提取节点与关系」、编课页支持「AI 补目标与关联」、知识点教材编辑态支持「AI 起草微课」；三项能力均仅使用显式选择的本专区课程/草稿或粘贴材料，绝不读取私人笔记，须经原文依据校验与人工勾选/确认后才会填入编辑态。见[创作指南和可复制样章](docs/CONTENT_AUTHORING.md)。

---

## 进阶用法

普通学习使用页面内编辑器与自测。重新打开 DevLearn 根地址时，同一个浏览器会恢复上次打开的有效课程章节；章节链接可直接打开指定位置。

在「课程与内容 → 创建内容 ▾ → 导入已有内容」中选择专区包（ZIP / GitHub）或本机目录，先预览再确认导入。

### 外部 Agent 自包含创课（`devlearn-creator` Skill）

如果希望在自己的笔记或代码仓库中用外部 AI Agent（Claude Code / Codex / Cursor / Antigravity 等）直接生产可导入 DevLearn 的 `.devlearn-zone.zip` 专区包，无需克隆 DevLearn 仓库或安装 `.venv`：

- **获取与安装**：前往本仓库 **GitHub Releases** 下载独立归档 `devlearn-creator-skill-*.zip`（附 `.sha256` 校验文件），或直接复制仓库内的 [skills/devlearn-creator/](skills/devlearn-creator/SKILL.md) 目录，放入所用 Agent 的 Skills 目录即可。
- **零依赖白箱打包闭环**：Skill 自包含完整契约/写作参考（`references/`）与纯 Python 3.10+ 标准库脚本 `scripts/devlearn_pack.py`（零第三方依赖），覆盖阅读课、受控 Python 代码题（含迁移情境支架）与带资源头的微课：
  - `init <dir> [--with-python]`：生成阅读课或含 Python 题与微课的起步骨架；
  - `validate <dir> --json`：一次性报出全部契约、枚举、引用与体积错误及修复提示；
  - `test-exercises <dir> [--run-code] --json`：默认仅做只读静态 AST 预检，经作者显式授权加 `--run-code` 后以 `python -I -S -B` 执行与 DevLearn 同款的双向校验（参考实现全过、初始代码至少一项未过）；
  - `check-upgrade <old> <new> --json`：离线比对旧版 ZIP/目录与新版，提前拦截破坏性 ID 变更或节点删除；
  - `build <dir> <out.zip> --json`：全量校验通过后在内存中重算清单与 SHA-256 并输出确定性 `.devlearn-zone.zip`（绝不改动源目录）。
- **延伸阅读**：路径选择、样章与升级实践见[课程与学习专区开发者指南](docs/COURSE_DEVELOPER_GUIDE.md)与[创作指南和可复制样章](docs/CONTENT_AUTHORING.md)。

### 进阶：本机目录练习（Windows NTFS）

如果希望在真实磁盘目录里跟写 `Mini Agent` 并使用受控 Python 检查器：

1. 在本机固定 NTFS 磁盘新建空目录，在课程页打开代码编辑视图，点「进阶：本机目录练习」，选「在空目录初始化练习」并依次预览、确认，工作台会生成 `loop.py`（已有非空目录默认只读接入，不覆盖已有文件）。
2. 在「编辑」中手写代码或用导师 `Assist` 生成候选补丁，在「修改对比（Diff）」核对后确认原子落盘；支持单步撤销。
3. 在「测试」中依次点「预览本步测试 → 确认运行测试」验证通过后手动标记章节完成。

> 不绑定本机目录时，页面内也可直接编辑与运行内置检查，编辑暂存于当前浏览器页面。

### 本机个人备份与恢复

- **页面内一键导出**：打开「课程与内容 → 数据备份」，点击「导出学习库备份」并确认，可下载独立 `.db` 快照文件（含进度、私人笔记、自编课程与自定义图谱，**不含 API 密钥**）。
- **命令行备份与恢复**：在源码根目录或便携版解压目录打开 PowerShell。备份可在服务运行时执行，读取当前 `DEVLEARN_DATA_DIR`（未设置时为 `%USERPROFILE%\.devlearn`）。把示例路径替换成实际路径，备份请选数据目录外已存在的本机 NTFS 目录和未使用的文件名。先退出 DevLearn，再向新建或已存在的空目录恢复。

```powershell
$python = if (Test-Path '.\runtime\python\python.exe') {
  '.\runtime\python\python.exe'
} else {
  '.\backend\.venv\Scripts\python.exe'
}
& $python -m backend.serve --backup '.\学习快照.db'
# 在服务退出后执行下一行
& $python -m backend.serve --restore '.\学习快照.db' --into '.\恢复副本'
```

在另开的 PowerShell 中指定恢复目录，用同一窗口启动 DevLearn。退出服务并关闭试开窗口后，按原方式启动即可回到原库。

```powershell
$env:DEVLEARN_DATA_DIR = (Resolve-Path '.\恢复副本').Path
.\DevLearn.cmd
```

- 仅恢复本命令生成的独立快照（支持 `v13` / `v14`）到同机新空目录，不要直接覆盖正在运行且含 WAL 日志的原 `learning.db`。恢复后原磁盘绑定自动降为只读。
- **备份快照未加密，请勿当作分享包**：快照可能包含私人笔记、项目读码缓存与历史代码，不含独立密钥文件、运行日志、Pi 会话目录与磁盘练习原文件。

---

## 安全与隐私边界

- **仅限单机本机访问**：服务仅绑定 `127.0.0.1:8765`，启用一次性配对码、`HttpOnly; SameSite=Strict` Cookie、`X-CSRF-Token` 与 `Host`/`Origin` 白名单，**切勿暴露到局域网或公网**。
- **密钥零入库、DPAPI 可选加密**：新填写的 API Key 默认仅留本次服务内存；勾选“在此 Windows 账户保存”后经当前账户 DPAPI 加密写入独立的 `<DATA_DIR>/provider-credentials.json`（同账户程序仍须信任），严禁进入 `learning.db`、日志、前端或 Git。自定义模型端点仅允许远端 `https://`（拦截私网与云元数据地址）或本机回环 `http://127.0.0.1` / `localhost`。
- **代码自测执行边界**：内置与自编 Python 检查在临时目录经 Windows Job Object（5 s 超时、4 KiB 输出上限）运行，**并非操作系统级沙箱**，仍以当前 Windows 用户权限执行；运行自编 Python 题前请展开核对测试脚本（刷新页面后须重新确认）。

---

## 本地开发与离线验证

开发模式：在终端 1 启动后端代理放行，在终端 2 启动 Vite 并访问 [http://127.0.0.1:5173](http://127.0.0.1:5173)：

```powershell
# 终端 1
$env:DEVLEARN_DEV_PROXY = "1"
.\backend\.venv\Scripts\python.exe -m backend.serve

# 终端 2
pnpm.cmd dev
```

所有自动化测试与 CI（[.github/workflows/ci.yml](.github/workflows/ci.yml)）默认 **100% 离线运行**（切勿设置 `DEVLEARN_TEST_REAL` 或 `DEVLEARN_EVAL_LIVE`）：

```powershell
Remove-Item Env:DEVLEARN_TEST_REAL, Env:DEVLEARN_EVAL_LIVE -ErrorAction SilentlyContinue
pnpm.cmd build
.\backend\.venv\Scripts\python.exe scripts/export_api.py
pnpm.cmd --filter devlearn-web exec openapi-typescript openapi.json -o src/schema.d.ts --check
node test/eval/run_eval.mjs
node --test test/markdown.test.mjs test/markdown-split.test.mjs test/eval/eval.test.mjs test/hash-route.test.mjs test/session.test.mjs test/teaching-settings.test.mjs test/approval.test.mjs test/author-session.test.mjs test/dev-proxy.test.mjs
.\backend\.venv\Scripts\python.exe -m pytest -p no:cacheprovider test --ignore=test/test_launcher.py -q
```

隔离端口浏览器端到端回归（自动化脚本默认复用 Windows 自带的 Microsoft Edge 作为 Playwright 驱动，日常使用不限浏览器；**请逐条串行运行**，不干扰占用 8765 的日常实例）：

```powershell
node test/author_browser.mjs frontend/dist --p22
node test/author_browser.mjs frontend/dist --p23
node test/author_browser.mjs frontend/dist --p26
node test/author_browser.mjs frontend/dist --p27
node test/author_browser.mjs frontend/dist --p28
node test/author_browser.mjs frontend/dist --p30
node test/author_browser.mjs frontend/dist --p32
node test/author_browser.mjs frontend/dist --p33
node test/author_browser.mjs frontend/dist --p33-supplement
node test/author_browser.mjs frontend/dist --p34-a
node test/author_browser.mjs frontend/dist --p34-b
node test/author_browser.mjs frontend/dist --p37-0
node test/author_browser.mjs frontend/dist --p37-a
node test/author_browser.mjs frontend/dist --p37-b
node test/author_browser.mjs frontend/dist --p37-c
node test/author_browser.mjs frontend/dist --p38
node test/author_browser.mjs frontend/dist --workbench-visual
node test/author_browser.mjs frontend/dist --p21-c --desktop
node test/author_browser.mjs frontend/dist --p21-d
node test/course_browser.mjs frontend/dist
```

如需运行绑定 `8765` 的启动器与配对全套测试（`pytest test/test_launcher.py`、`node test/browser.mjs`、`node test/launcher_browser.mjs`），请先退出正在运行的 DevLearn 实例。

---

## 文档导航与开源许可

- **工程架构与决策**：[架构现状](docs/ARCHITECTURE.md) · [有效决策（D-01 – D-11）](docs/DECISIONS.md)
- **课程开发与外部创课**：[课程与学习专区开发者指南](docs/COURSE_DEVELOPER_GUIDE.md) · [创课样章](docs/CONTENT_AUTHORING.md) · [外部 Agent 创课 Skill（devlearn-creator）](skills/devlearn-creator/SKILL.md)
- **多 Agent 协作与阶段档案**：[协作规范（AGENTS.md）](AGENTS.md) · [阶段档案总索引（P0 – P39）](docs/PHASE_INDEX.md) · 最近阶段：[P37 Markdown 拆章与 AI 创作闭环](docs/P37_TASKS.md) · [P38 创作者引导与流程优化](docs/P38_TASKS.md) · [P39 自包含外部 Agent 创课 Skill 与 v1.3.0 准备](docs/P39_TASKS.md)
- **开源许可**：[MIT License](LICENSE) — 个人开发维护的开源本地学习工具，欢迎试用与交流。
