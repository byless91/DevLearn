# DevLearn · 本机工程学习工作台

> **最新版本**：[**v1.3.0**](https://github.com/byless91/DevLearn/releases/tag/v1.3.0)（Windows 10/11 桌面端绿色便携包 + 可独立下载的 `devlearn-creator` 外部创课 Skill）· **开源许可**：[MIT](LICENSE)

DevLearn 是一个 **Local-First（本地优先）** 的个人工程技术学习工作台。它不是通用聊天框，也不是静态文档站——它把**知识关系图谱、知识点微课、阅读与 Python 代码练习、项目读码、懂你进度的 AI 学习导师，以及自编课与专区包分享**放进同一个纯本机运行的工作台里：

- **开箱即用，零费用体验**：默认以**离线演示模式**启动，无需注册账号、无需先买 API Key，解压双击即可体验完整学习、练习、图谱与编课闭环。
- **自带模型，无厂商锁定**：随时在「导师设置」接入自己的 **OpenAI / DeepSeek / Ollama（本机）/ DoCode / 任意 OpenAI 兼容端点**。
- **本地保存，按需分享**。学习进度、私人笔记和课程保存在本机。使用真实模型时，本轮附带的内容会发给所选服务商。请在发送前检查「本轮附带」。

> **版本口径**：当前最新正式发行版仍为 [**v1.3.0**](https://github.com/byless91/DevLearn/releases/tag/v1.3.0)（SQLite v14，不含新版个人知识库、轻量题卡体系、排队追问和只读 MCP）。下文描述当前源码版及候选构建（SQLite v15）：统一采用通用轻量 Markdown 题卡，随包附带按需启用的只读 `mcp/devlearn_mcp.py`（默认不启用、不暴露私人数据）。首次用源码版或候选版打开旧学习库前，**请务必先在旧版导出备份**；升级至 v15 后若需退回 `v1.3.0` 旧版，请用升级前的旧版备份在旧版中恢复到新空目录（升级后新增的记忆卡片与个人 Wiki 不会自动回到旧版）。

**按你的目的快速直达：**
[30 秒安装上手](#快速上手3-步开始) · [学习与练习怎么用](#核心体验) · [制作与分享课程（网页 / 外部 Agent Skill）](#制作与分享课程) · [备份与升级](#备份恢复与版本升级) · [安全与隐私](#安全与隐私边界) · [本地开发与测试](#本地开发与离线验证)

---

## 界面实拍

| 课程学习、代码练习与连续会话导师 | 宽屏知识关系图谱与学习记录 |
|---|---|
| ![课程学习与导师工作台](docs/assets/workbench-study.png) | ![知识关系图谱与学习证据](docs/assets/knowledge-graph.png) |

| 知识点微课「教材 / 我的笔记」直达视图 | v1.3.0 历史界面，源码版已改用轻量题卡 |
|---|---|
| ![知识点微课与私人笔记](docs/assets/node-study-notes.png) | ![自编课 AI 编题与双向试跑校验](docs/assets/author-ai-exercise.png) |

---

## 核心体验

| 你想做什么 | DevLearn 提供的能力 |
|---|---|
| **理清知识脉络** | 在宽屏交互式图谱中切换或自建学习专区、拖拽整理布局、打个人标签；点开任意知识点，在顶部「教材 / 我的笔记」直达视图读微课、记私密笔记、查看关联章节进度，并手动标记「已学」点亮图谱徽章。 |
| **动手学、不只看** | 内置 `Mini Agent`（5 步 Python 编程实战，支持页面编辑器运行测试、分级排错与「换个情境试试」迁移追问）与 `Vibe Coding 实战入门`；自编课与导入课统一采用通用轻量 Markdown 题卡（支持代码块卡片、等宽输入、可选参考答案、导师静态点评与无阻拦跳过），旧版含 Python 题的专区包导入自动平滑降级阅读。 |
| **检验真懂还是假懂** | 在知识点页点「让导师考考我」，AI 仅基于当前已保存教材出一道隔离自检题（不读私人笔记、不强行打分或改「已学」状态），帮你发现理解盲区。 |
| **结合真实项目读码** | 在章节或知识点页展开「项目读码」，按「选源 → 预览清单按需勾选 → 确认使用」安全读取公开 GitHub 仓库、本机只读目录或静态 HTTPS 参考文档，再一键引用交给导师对照讲解。 |
| **拥有懂进度的 AI 导师** | 按课程 / 知识点 / 图谱分别保持连续对话，长对话自动按学习要点压缩；支持正文或代码划选引用、`@` 点读资料、导师回复划词存摘记；可在「导师设置」自由组合「分级引导 / 直接讲解」与「通俗易懂 / 只看重点 / 深入原理」三档表达偏好。 |
| **把笔记做成可分享课程** | 支持在网页端直接把 Markdown 教程一键拆章建稿、用 AI 辅助建图 / 补目标与关联 / 起草微课、粘贴轻量 Markdown 题卡并导出 `.devlearn-zone.zip`；也支持用独立 **`devlearn-creator` Skill** 在外部 AI Agent 中零依赖白箱出包。 |

---

## 快速上手（3 步开始）

> **环境与浏览器**：面向 **Windows 10/11 桌面端**；日常使用支持**任意现代桌面浏览器（Chrome / Edge / Firefox / Brave 等）**，启动后自动调用系统默认浏览器打开并完成免复制配对。

### 第 1 步：下载并启动（零环境配置，推荐）

无需安装 Python、Node.js、uv、pnpm 或 Git：

1. 前往 [**GitHub Releases (v1.3.0)**](https://github.com/byless91/DevLearn/releases/tag/v1.3.0) 下载 `DevLearn-v1.3.0-win-x64.zip`（可选用同目录 `.sha256` 校验完整性）；
2. 解压到任意本机 NTFS 目录（支持中文与空格路径，请保持整个 `DevLearn` 目录完整）；
3. **双击 `DevLearn.cmd`**，几秒后会自动打开浏览器并完成自动配对；用完关闭命令行窗口或按 `Ctrl+C` 即可优雅退出。

<details>
<summary>不自动弹浏览器 / 切换数据目录 / 从源码运行？点此展开</summary>

- **仅启动服务不弹浏览器**：运行 `.\scripts\start.ps1 -NoBrowser`（或便携包内 `.\runtime\python\python.exe -m backend.serve --no-browser`），再访问 [http://127.0.0.1:8765](http://127.0.0.1:8765) 输入终端里的一次性 16 位配对码（5 分钟有效、最多 5 次尝试、兑换即失效）。
- **学习数据位置**：默认保存在 `%USERPROFILE%\.devlearn`（可通过环境变量 `DEVLEARN_DATA_DIR` 指定独立目录，适合干净试用新版本）。
- **从源码运行**（需 Windows 10/11、Node 24、Corepack、uv、Python 3.13）：
  ```powershell
  .\scripts\start.ps1 -Setup   # 首次同步环境并构建
  .\scripts\start.ps1          # 启动（或直接双击根目录 DevLearn.cmd）
  ```

</details>

### 第 2 步：开始学习，按需接入自己的 AI 模型

1. **漫游与专注阅读**：左栏在「学习」「知识关系图谱」「课程与内容」间切换；支持拖拽栏宽与快捷键收起/展开侧栏（`Alt+[` / `Alt+]` / `Alt+/`），刷新或下次重开会自动回到上次位置。
2. **用离线模式先体验**：无需配置即可完整体验 `Mini Agent`、`Vibe Coding 实战入门`、图谱、笔记与编课流程。
3. **接入真实模型（推荐）**：点击右侧导师栏顶部的「离线演示」打开「导师设置」，任选预设（**OpenAI / DeepSeek / Ollama / DoCode / 自定义兼容端点**），点「测试连接」通过后保存即可在导师与编课助手启用真实模型。

### 第 3 步：练习、自检、记笔记

- **动手练习与轻量化自测**：在内置 `Mini Agent` 中直接编辑并运行 5 步 Python 检查，失败时点「问导师排查」获得不直接剧透的分级提示，全部通过后点「换个情境试试」做迁移追问；在阅读课与自编课中，通过轻量 Markdown 题卡作答（支持代码等宽输入与 Tab 缩进），完成后可点「请导师点评」或随时跳过继续学习。
- **个人知识库**。把导师回复或划选片段存为记忆卡片，在「我的知识库」搜索、归档或停用学习约束。知识点的「我的笔记」可用 AI 整理成个人 Wiki。核对差异后再确认写入，整理期间笔记有更新时，需要重新生成预览。
- **控制每轮附带内容**。普通提问默认开启「结合我的知识库」，可能附带其他课程的相关卡片或个人 Wiki 摘录。展开「本轮附带」可关闭，偏好保存在当前标签页。关闭后停止新检索，已有对话仍保留。知识点自检、图谱关系解释与编课助手不自动读取这些内容。
- **追问与恢复**。导师回答时，可以「排队下一问」或「打断改问」。请先核对暂停的提问，再决定是否发送。连接中断后已显示的回答会保留。题卡点评最多提交 3,000 字，普通提问最多 1,500 字。
- **查看耗时和费用**。展开回答下的「调用详情」查看检索与实际附带条数、重试次数和用量。可在「导师设置」填写当前模型每百万 Token 的输入、输出单价，两项都填后才显示估算，缺一项显示「—」。换模型时请核对价格，估算仅供参考。使用本机 Ollama 时，可点击「探测本机 Ollama」，选择模型后保存。
- **章节进度可逆**：章末可随时「标记完成」或「取消完成」（不会丢失代码、笔记与对话）；图谱中会区分「已接触」（完成过关联章节）与「已学」（你在知识点页手动确认掌握）。

---

## 制作与分享课程

无论你想在网页里点几下整理自己的笔记，还是习惯在外部 AI 编码助手里用 Git 维护一套课程，DevLearn 都提供了顺手的闭环（详细选型与完整样例见 [课程与学习专区开发者指南](docs/COURSE_DEVELOPER_GUIDE.md)）：

### 路径一：直接在 DevLearn 网页里制作（零命令行）

1. 打开「课程与内容 → **创建内容 ▾**」（顶栏可随时展开「创作指南」查看简明步骤）：
   - **从 Markdown 创建**：粘贴或选择本地 `.md` 文件，离线按 `##` 拆章并预览调整，一键建稿；
   - **新建阅读课**：从空白草稿开始，逐章编写正文与可选轻量 Markdown 自测题卡（支持代码块、填空、简答、选择或留空参考答案的开放思考题，并支持即时预览）；
   - **新建学习专区**：创建新专区后可直接从图谱详情区一步进入建课。
2. **按需启用 AI 创作辅助（需配置真实模型）**：图谱编辑器「AI 提取节点与关系」、编课页「AI 补目标与关联」、知识点页「AI 起草微课」以及右上角自由问答「问 Agent」（回答可一键复制粘贴进题卡）——均只读取你显式选中的材料，**绝不读取私人笔记**，经人工确认才生效。
3. **试学、发布与分享**：用章节目录「完善建议」查漏补缺 → 点「试学本章」验收 → 点「发布到本机」→ 在发布成功条直接一步点「导出专区包」下载 `.devlearn-zone.zip`（微课正文需手动勾选才会导出）。后续改稿直接从「编课草稿」原地更新发布，保留已有进度。

### 路径二：在外部 AI Agent 中独立出包（`devlearn-creator` Skill）

如果你习惯在 **Claude Code、Codex、Cursor、Antigravity** 等外部 Agent 中直接把笔记或开源项目整理成课程，**无需克隆 DevLearn 仓库，也无需安装任何第三方依赖（仅需本机 Python 3.10+）**：

1. **获取 Skill**：前往 [**GitHub Releases (v1.3.0)**](https://github.com/byless91/DevLearn/releases/tag/v1.3.0) 下载 `devlearn-creator-skill-v1.3.0.zip`（或直接复制仓库的 [skills/devlearn-creator/](skills/devlearn-creator/SKILL.md)），解压后把 `devlearn-creator/` 放入你所用 Agent 的 Skills 目录。
2. **低黑箱白箱出包**：让外部 Agent 按 Skill 内置的契约参考（`references/`）与纯标准库脚本 `scripts/devlearn_pack.py` 走四阶段流程（定纲 → 1 章样章确认 → 确定性校验/题测 → 打包），产出的 `.devlearn-zone.zip` 可直接拖进 DevLearn「课程与内容 → 创建内容 ▾ → 导入已有内容 → 专区包」预览导入（同样支持粘贴公开 GitHub 仓库 URL 导入）。

<details>
<summary>查看 devlearn_pack.py 提供的 4 个零依赖白箱命令</summary>

```bash
python -I -S scripts/devlearn_pack.py init ./my-zone                           # 生成含轻量 Markdown 题卡与微课的合法起步骨架
python -I -S scripts/devlearn_pack.py validate ./my-zone --json                # 一次性列出全部结构、枚举、引用与体积错误
python -I -S scripts/devlearn_pack.py check-upgrade ./v1.zip ./my-zone --json  # 升级前核查 ID 稳定与删节点 409 风险
python -I -S scripts/devlearn_pack.py build ./my-zone ./my-zone-v1.0.0.devlearn-zone.zip --json
```

</details>

---

### 可选步骤 · 让外部 Agent 根据进度创课

源码版与 `v2.0.0` 起（含候选版）的绿色便携包均包含 [只读 MCP 配置说明](mcp/README.md)（`v1.3.0` 旧便携包不含；默认不启用、不新增服务，未配置 `--allow-personal` 时绝不暴露私人笔记与记忆卡片，且无库时不建库）。可按需限制访问专区，先让外部 Agent 查询进度、找出尚未掌握的前置知识，再用上面的 Skill 制作补缺课程包。请在 DevLearn 预览课程、教材和冲突处理方式，确认后导入。MCP 本身只提供只读查询，外部 Agent 的文件操作和模型服务由其自身配置决定。

## 备份、恢复与版本升级

- **升级便携包或试用候选版（例如从 `v1.3.0` 升级至新候选版 / 源码版）**：
  1. 先在旧版「课程与内容 → **数据备份**」一键导出独立 `.db` 学习库备份留底（不含 API 密钥，但包含私人笔记与卡片，勿当作课程包分享）；
  2. 退出旧版，把新版 ZIP 解压到**一个新的空目录**，双击新目录的 `DevLearn.cmd`——应用会自动读取 `%USERPROFILE%\.devlearn` 中原有的进度、笔记与自编课程并平滑升级（旧版含 Python 题的课程与草稿将自动降级为轻量 Markdown 题卡阅读，保留原题干与参考答案）；
  3. **退回旧版**：若升级至 v15 后需要退回 `v1.3.0` 旧版，请先退出当前版本，再用升级前留存的旧版 `.db` 备份在旧版中通过 `--restore --into <新空目录>` 恢复（升级后新增的记忆卡片与个人 Wiki 不会自动回到旧版）。
- **干净试用而不影响日常数据**：在 PowerShell 指定一个新的空目录再启动：
  ```powershell
  $env:DEVLEARN_DATA_DIR = (Join-Path $env:TEMP 'DevLearn-独立试用')
  .\DevLearn.cmd
  ```
- **命令行在线备份与离线恢复**：

<details>
<summary>展开查看命令行备份、恢复与本机 NTFS 磁盘练习说明</summary>

在源码根目录或便携版解压目录打开 PowerShell（备份可在服务运行时执行；**恢复须先退出 DevLearn，且目标必须为新空目录**）：

```powershell
$python = if (Test-Path '.\runtime\python\python.exe') {
  '.\runtime\python\python.exe'
} else {
  '.\backend\.venv\Scripts\python.exe'
}
& $python -m backend.serve --backup '.\学习快照.db'
# 退出 DevLearn 后执行恢复：
& $python -m backend.serve --restore '.\学习快照.db' --into '.\恢复副本'
```

试开恢复副本（退出并关闭该窗口后，按原方式启动即可回到原库）：

```powershell
$env:DEVLEARN_DATA_DIR = (Resolve-Path '.\恢复副本').Path
.\DevLearn.cmd
```

- 源码版支持恢复本命令生成的 `v13`、`v14`、`v15` 独立快照。切勿直接覆盖运行中的原 `learning.db`，恢复后原磁盘绑定自动降为只读。
- **备份快照未加密且包含私人笔记与历史代码，请勿当作课程分享包发送他人**（不包含 API 密钥）。

**进阶：本机 NTFS 目录练习（`Mini Agent`）**：普通学习推荐直接使用页面内编辑器与自测。如需在真实磁盘目录里跟写 `loop.py`，可在课程代码视图点「进阶：本机目录练习」，在固定 NTFS 磁盘新建空目录初始化（已有非空目录默认只读），支持 Diff 预览落盘与单步撤销。

</details>

---

## 常见问题（FAQ）

- **Q：不配 API Key 或没装 Ollama 能用吗？**
  可以。默认「离线演示」模式支持完整阅读、代码运行测试、图谱、笔记、Markdown 拆章建课和专区包导入导出；需要真实 AI 导师对话或网页 AI 创作辅助时再填模型配置即可。
- **Q：我的私人笔记和 API Key 安全吗？**
  API Key 默认只留在本次服务内存，选择保存后由当前 Windows 账户的 DPAPI 加密存入独立文件。导出的专区包排除私人笔记、记忆卡片和个人进度。真实模型整理 Wiki 时会收到待整理材料，普通提问也可能附带个人知识。只读 MCP 默认提供教材、图谱和进度，需另行授权才允许外部 Agent 读取个人 Wiki 和活跃卡片。
- **Q：双击 `DevLearn.cmd` 提示 8765 端口被占用怎么办？**
  通常说明已有一个 DevLearn 窗口在运行；切回原终端按 `Ctrl+C` 停止后再重新启动即可。
- **Q：导出的 `.devlearn-zone.zip` 给别人导入后，对方能继续在网页编课草稿里改吗？**
  接收方导入的是**可学习的只读课程快照**（不会在对方生成网页编课草稿）。长期修订请保留你的网页「编课草稿」或本地源目录，改完提高版本号再发布/导出，对方选择「覆盖升级」即可保留学习进度与私人笔记。

---

## 安全与隐私边界

- **仅限本机单人访问**：服务独占绑定 `127.0.0.1:8765`，启用一次性配对码（`#pair=` 加载即擦除）、`HttpOnly; SameSite=Strict` Cookie、`X-CSRF-Token` 与 `Host`/`Origin` 白名单，**切勿暴露到局域网或公网**。
- **密钥零入库与防 SSRF**：独立 DPAPI 凭据存储（同 Windows 账户程序仍须信任）；自定义模型端点与参考文档直读仅允许公网 `https://`（拦截私网与云元数据地址）或本机回环。
- **代码自测执行边界**：仅内置 `Mini Agent` 课程在临时目录经 Windows Job Object（5 s 超时、4 KiB 输出上限）与隔离解释器（`-I -S -B`）运行受控 Python 检查，**并非操作系统级沙箱**，仍以当前 Windows 用户权限执行；所有自编与导入课程统一采用静态轻量 Markdown 题卡，服务端绝不执行外部自定义 Python 测试脚本。

---

## 本地开发与离线验证

源码环境要求：**Windows 10/11**、**Node 24**、**Corepack**（仓库锁定 `pnpm@10.32.1`）、**uv** 与 **Python 3.13**。

```powershell
# 首次环境检查与一键初始化
.\scripts\start.ps1 -CheckOnly
.\scripts\start.ps1 -Setup

# 开发模式（终端 1 启动后端代理放行，终端 2 启动 Vite 并访问 http://127.0.0.1:5173）
$env:DEVLEARN_DEV_PROXY = "1"; .\backend\.venv\Scripts\python.exe -m backend.serve
pnpm.cmd dev

# 本地打包 Windows 绿色便携版（输出到 dist/，含 .sha256）
.\scripts\package_portable.ps1 -Version "v1.3.0"
```

在 Windows 终端或重定向日志时，建议使用 UTF-8 输出，避免中文评测报告因系统编码报错。所有自动化测试与 CI（[.github/workflows/ci.yml](.github/workflows/ci.yml)）默认 **100% 离线运行**（切勿设置 `DEVLEARN_TEST_REAL` 或 `DEVLEARN_EVAL_LIVE`）：

```powershell
Remove-Item Env:DEVLEARN_TEST_REAL, Env:DEVLEARN_EVAL_LIVE -ErrorAction SilentlyContinue
.\backend\.venv\Scripts\ruff.exe check --config backend/pyproject.toml backend scripts test mcp skills/devlearn-creator/scripts/devlearn_pack.py
pnpm.cmd run lint
.\backend\.venv\Scripts\python.exe scripts/check_structure.py --check-ratchet HEAD
pnpm.cmd build
.\backend\.venv\Scripts\python.exe scripts/export_api.py
pnpm.cmd --filter devlearn-web exec openapi-typescript openapi.json -o src/schema.d.ts --check
node test/eval/run_eval.mjs --json-out test-results/eval-offline.json
.\backend\.venv\Scripts\python.exe test/eval/run_rag_eval.py --check-gates --json-out test-results/rag-eval-offline.json
node --test test/markdown.test.mjs test/markdown-split.test.mjs test/eval/eval.test.mjs test/hash-route.test.mjs test/session.test.mjs test/retry.test.mjs test/teaching-settings.test.mjs test/approval.test.mjs test/author-session.test.mjs test/dev-proxy.test.mjs
.\backend\.venv\Scripts\python.exe -m pytest -p no:cacheprovider test --ignore=test/test_launcher.py -q
```

<details>
<summary>查看手动分步安装命令与全部隔离端口浏览器回归命令（请逐条串行运行）</summary>

手动分步安装：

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

隔离端口浏览器端到端回归（默认复用 Windows 自带 Microsoft Edge 作为 Playwright 驱动，不干扰日常 `8765` 实例）：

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
node test/author_browser.mjs frontend/dist --p40
node test/author_browser.mjs frontend/dist --p41
node test/author_browser.mjs frontend/dist --p42-b
node test/author_browser.mjs frontend/dist --p42-c
node test/author_browser.mjs frontend/dist --workbench-visual
node test/author_browser.mjs frontend/dist --p21-c --desktop
node test/author_browser.mjs frontend/dist --p21-d
node test/course_browser.mjs frontend/dist
```

如需运行绑定 `8765` 的启动器与配对全套测试（`pytest test/test_launcher.py`、`node test/browser.mjs`、`node test/launcher_browser.mjs`），请先退出正在运行的 DevLearn 实例。

</details>

---

## 文档导航与开源许可

- **课程制作与外部创课**：[课程与学习专区开发者指南](docs/COURSE_DEVELOPER_GUIDE.md) · [创课样章](docs/CONTENT_AUTHORING.md) · [外部 Agent 创课 Skill（devlearn-creator）](skills/devlearn-creator/SKILL.md)
- **工程架构与决策**：[架构现状](docs/ARCHITECTURE.md) · [有效决策（D-01 – D-11）](docs/DECISIONS.md)
- **多 Agent 协作与阶段档案**　[协作规范](AGENTS.md) · [阶段档案总索引](docs/PHASE_INDEX.md) · [v1.3.0 发布记录](docs/P39_TASKS.md) · [个人知识库](docs/P41_TASKS.md) · [教学质量、运行可靠性与知识协作](docs/P42_TASKS.md)
- **开源许可**：[MIT License](LICENSE) — 个人开发维护的开源本地学习工具，欢迎试用与交流。
