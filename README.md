# DevLearn · 本机工程学习工作台

**在同一个窗口里读教材、改代码，带着失败的测试问 AI 导师。**

DevLearn 是一款本地优先的个人学习工具。你可以选中几行代码请导师给提示，沿着知识图谱找到相关概念，再让导师根据教材出一道题。把这次的误区存成卡片，下次提问时导师就能参考它。想把经验教给别人，还能将 Markdown 笔记做成带图谱和自测题的课程。

[**下载 Windows 便携版 v2.0.0**](https://github.com/byless91/DevLearn/releases/download/v2.0.0/DevLearn-v2.0.0-win-x64.zip) · [SHA-256](https://github.com/byless91/DevLearn/releases/download/v2.0.0/DevLearn-v2.0.0-win-x64.zip.sha256) · [发行说明](https://github.com/byless91/DevLearn/releases/tag/v2.0.0) · [MIT 许可](LICENSE)

Windows 10/11 x64 · 解压即用 · 无需注册 · 阅读、内置 Python 练习和编课均可离线使用。真实 AI 问答需另接模型。

[第一次学习](#第一次学习) · [AI 导师与项目读码](#ai-导师与项目读码) · [图谱与个人知识库](#图谱与个人知识库) · [制作与分享课程](#制作与分享课程) · [备份与升级](#备份恢复与版本升级) · [安全与隐私](#安全与隐私边界) · [本地开发](#本地开发与离线验证) · [**文档导航与开源许可**](#文档导航与开源许可)

> **从 v1.3.0 升级？** 请先在旧版「课程与内容 → 数据备份」导出学习库。新版首次打开旧库会升级数据格式，回退需要这份备份。[查看升级步骤](#备份恢复与版本升级)

![Mini Agent 第一章工作台，左侧选章，中间读教材和练习，右侧向导师提问](docs/assets/workbench-study.png)

*文中截图取自早期版本，展示学习流程。下文操作名称以 v2.0.0 为准。*

## 第一次学习

将[便携包](https://github.com/byless91/DevLearn/releases/download/v2.0.0/DevLearn-v2.0.0-win-x64.zip)完整解压到本机 NTFS 磁盘的新空目录，双击 **`DevLearn.cmd`**。默认浏览器会自动打开并配对。使用期间保留启动窗口，退出时回到窗口按 `Ctrl+C`。

### 模型为什么忘了上一句？

打开「课程与内容」，选择 **Mini Agent → 消息与单次调用**。这门课用五个 Python 练习带你从一条消息写到工具调用和上下文管理。第一章用预设回复模拟一次对话，全程可以断网完成。

1. **先看测试为什么失败。** 点「打开 loop.py」，找到 `build_messages` 里的 `TODO 01`。点「运行测试」，对照预期和实际结果，看看消息列表里少了谁的回复。
2. **卡住时展开「分级提示」。** 一次只看一级，给自己留点推理空间。已连接模型时，还可以在未通过的用例旁点「问导师排查」。
3. **改完再验证。** 补全这一步，点「重新运行」。以 `build_messages("你好", "收到")` 为例，应该得到两条消息，先是用户说「你好」，然后是助手说「收到」。再看「使用实际传入的内容」这条用例，确认换了输入也能通过。
4. **进入第二章。** 测试通过后，点「标记本章完成 → 进入第 2 章」。在「Agent Loop」中，你会看到程序如何判断该继续下一轮，还是停下来。想多练一次，也可以先点「换个情境试试」。

**想先读一门课？** 选择「Vibe Coding 实战入门」，练习把需求说清楚、给 AI 合适的上下文，再检查它改了什么。阅读课里的自测题可以跳过。

<details>
<summary>启动、配对与常用快捷键</summary>

- **校验下载**　在 ZIP 所在目录打开 PowerShell，运行 `Get-FileHash .\DevLearn-v2.0.0-win-x64.zip -Algorithm SHA256`，与[校验文件](https://github.com/byless91/DevLearn/releases/download/v2.0.0/DevLearn-v2.0.0-win-x64.zip.sha256)比对。
- **浏览器没有打开**　访问 [本机工作台](http://127.0.0.1:8765)，输入启动窗口中的 16 位配对码。配对码 5 分钟内有效，最多尝试 5 次，使用后失效。想手动配对，可在便携版目录运行 `.\runtime\python\python.exe -m backend.serve --no-browser`，源码版用 `.\scripts\start.ps1 -NoBrowser`。
- **提示 8765 被占用**　已有 DevLearn 在运行时，回到原页面即可。要切换版本或数据目录，先退出原实例。其他程序占用时请先确认来源。
- **调整阅读空间**　拖动分隔线调整栏宽。`Alt+[` 切换目录栏，`Alt+]` 切换导师栏，`Alt+/` 聚焦导师输入框。
- **在磁盘上练习**　默认用页面编辑器即可。要把 `loop.py` 保存到磁盘，可在代码视图点「进阶：本机目录练习」，选择本机固定 NTFS 磁盘上的空目录。已有非空目录默认只读，写入前可以对照差异，写入后支持单步撤销。

</details>

## AI 导师与项目读码

默认的「离线演示」用模板展示交互。想让导师针对你的代码回答，打开「导师设置」，选择 OpenAI、DeepSeek、DoCode 或自定义兼容服务，填写模型与凭据，测试连接后点「保存导师设置」。使用本机 Ollama 时，可点「探测本机 Ollama」选取模型。回到导师栏，确认当前是「真实模型」。

**从选中几行代码开始问。** 选中第一章的 `build_messages`，引用到导师输入框，试试下面的问法。

> 先别给我改好的代码。假设我说「你好」，助手说「收到」，请带我逐行看列表里留下了什么。最后给我一个能验证自己猜想的例子。

想自己推理，选「分级引导」。想先看答案，选「直接讲解」。还可以独立设置「通俗易懂」「只看重点」或「深入原理」。导师按课程、知识点和图谱分别保留对话，长对话会压缩为学习要点。

### 把课上的例子和真实项目对照

1. 在章节或知识点里打开「项目读码」，选择本机只读目录、公开 GitHub 仓库或静态 HTTPS 文档。
2. 预览文件清单，按需勾选。点「使用此项目」或「使用此文档」才会替换本机缓存。选错了就点「放弃预览」，原来的资料仍可用。
3. 在导师框输入 `@` 引用具体文件。比如选中项目的对话处理文件，问「第一章把消息保存在列表里。这个项目在哪里保存历史，又在哪里把它交给下一轮调用？请指出对应的函数。」

> **发送前展开「本轮附带」。** 项目默认只附索引，检查你引用的正文、代码和文件。普通提问还默认开启「结合我的知识库」，可能带上其他课程的相关卡片和个人 Wiki 摘录。可在这里关闭，选择在当前标签页生效。关闭会停止新的检索，已发送的内容仍在对话里。

<details>
<summary>回答还没结束、连接中断或想核对费用时</summary>

- 想接着问，选「排队下一问」。想换方向，选「打断改问」。若提问已暂停，请先核对内容再发送。连接中断后，已经显示的回答会保留。
- 展开回答下方的「调用详情」查看耗时、检索与实际附带条数、重试和用量。普通提问最多 1,500 字，题卡点评最多提交 3,000 字。
- 外部模型可能收费。在「导师设置」填入每百万 Token 的输入和输出单价，两项都填才显示估算。切换模型后请核对价格，实际费用以服务商账单为准。

</details>

## 图谱与个人知识库

**学完一章，怎么知道自己真的懂了？** 初次学完第一章后，关联的「Agent Loop」会显示「已接触」。是否「已学」由你逐个确认。章末的「取消完成」只撤销章节进度，代码、笔记和对话都会保留。

| 沿图谱找到关联章节 | 在同一知识点切换教材和笔记 |
| --- | --- |
| ![知识关系图谱中选中的 Agent Loop 节点和关联章节](docs/assets/knowledge-graph.png) | ![Agent Loop 知识点页的教材与我的笔记](docs/assets/node-study-notes.png) |

1. **找概念。** 打开「知识关系图谱」，搜索或点选「Agent Loop」，点「打开知识点学习」。图谱节点可以拖动，也可以打上「待复习」这样的个人标签。
2. **试着讲出来。** 连接模型后，在「教材」里点「让导师考考我 → 出一道题」。导师只围绕当前已保存的教材出题。写下判断和理由，看完点评可再答一次、看讲解或再出一道。自检不会读取私人笔记，也不会修改进度。
3. **自己确认。** 能解释清楚时，点「标记为已学」。以后发现理解还有偏差，点「取消已学标记」即可。

### 让下一次提问用得上这次的收获

- **留下一条经验。** 例如「我总把工具返回值当成最终回答」。可以写进「我的笔记」，也可以划选真实导师回复中的关键几句「存为记忆卡片」。题卡点评还提供「存为误区卡片」。
- **整理成自己的解释。** 在「我的笔记」点「AI 整理为个人 Wiki」。模型会收到待整理的笔记和关联卡片。先看新旧差异，确认后才写入笔记，原教材保持不变。
- **管理以后用什么。** 在「我的知识库」搜索、归档卡片或停用学习约束。普通提问可结合这些内容，知识点自检、图谱关系解释和编课助手不会自动检索个人知识库。

## 制作与分享课程

**课程安排学习顺序，专区把共用的知识点连起来。** 比如「HTTP 排错」和「读懂一次 API 调用」两门课，都可以链接到同一个「响应状态码」。先写一章能试学的内容，再补图谱。这里有一份[可以直接粘贴的两章 HTTP 样例](docs/COURSE_DEVELOPER_GUIDE.md#在网页建课)。

### 从一篇 Markdown 教程开始

1. **建稿。** 在「课程与内容 → 创建内容 → 从 Markdown 创建」粘贴文章或选取 `.md` 文件，预览按 `##` 拆出的章节，调整顺序后保存草稿。从零写可选「新建阅读课」，需要独立图谱时先选「新建学习专区」。
2. **给每章一个可以检查的目标。** 例如「看到 404 后，说出先核对哪个请求路径」。每章可加一道 Markdown 自测题，参考答案可选。学员可点「请导师点评」，也可跳过。题卡里的代码只供阅读和作答，旧包中的 Python 题保留题干和参考答案。
3. **按需请 AI 帮忙。** 图谱编辑器可以从材料提取节点与关系，编课页能「AI 补目标与关联」，知识点页能起草微课。也可以点「问 Agent」自由提问。检查引用和关联，再决定采用哪些建议。
4. **试学再发布。** 展开「完善建议」查漏，点「保存草稿 → 试学本章」。确认内容后，点「返回编辑 → 发布到本机 → 确认发布」。以后在「编课草稿」继续修改，重新发布后学员才能看到更新。

### 把课交给别人

- **作者**　在发布成功后点「导出专区包」，核对课程、图谱、署名与许可。想把微课一起交付，勾选「包含微课教材与教材链接」。分享下载的 **`.devlearn-zone.zip`**，它不含私人笔记、卡片和学习进度。
- **学员**　打开「课程与内容 → 创建内容 → 导入已有内容 → 专区包」，选取文件，看完预览再确认。导入得到可学习的课程快照，不会生成编课草稿。
- **后续修订**　作者保留原草稿或[本地源目录](docs/COURSE_DEVELOPER_GUIDE.md#用本地源目录制作)，保持已有 ID 稳定，提升版本后重新导出。学员核对变更后选择「覆盖升级」可保留原进度与私人笔记。

### 让外部 Agent 根据学习进度创课

想让自己的编码助手出一门补习课，可以组合使用两个独立工具。直接在网页编课时可跳过这一节。

| 工具 | 能帮你做什么 | 怎样启用 |
| --- | --- | --- |
| [只读 MCP](mcp/README.md) | 按专区查询教材、图谱和学习进度，找出值得复习的知识点 | 便携版已附 `mcp/devlearn_mcp.py`，默认关闭。只连接可信客户端，个人 Wiki 和活跃卡片需另行授权 |
| [devlearn-creator 创课 Skill](https://github.com/byless91/DevLearn/releases/download/v2.0.0/devlearn-creator-skill-v2.0.0.zip) · [SHA-256](https://github.com/byless91/DevLearn/releases/download/v2.0.0/devlearn-creator-skill-v2.0.0.zip.sha256) | 让外部 Agent 用 Python 3.10+ 标准库校验和打包，无需克隆主仓库 | 解压后将 `devlearn-creator/` 整个目录放入 Agent 的 Skills 目录，按[使用说明](skills/devlearn-creator/SKILL.md)操作 |

配置好两者后，可以把下面这段话交给外部 Agent。

> 只查看「Agent 开发」专区的教材、图谱和进度，找出最多两个还没标记为已学的前置概念，说明推荐复习的依据。先给我一份复习课大纲和一章样稿，每章用一个场景题检查理解。等我确认后，用 devlearn-creator 校验并生成专区包。

<details>
<summary>手动校验与打包命令</summary>

在解压后的 `devlearn-creator/` 目录运行。先初始化一次，编辑 `my-zone` 中的材料，再校验和打包。

```bash
python -I -S scripts/devlearn_pack.py init ./my-zone
python -I -S scripts/devlearn_pack.py validate ./my-zone --json
python -I -S scripts/devlearn_pack.py build ./my-zone ./my-zone-v1.0.0.devlearn-zone.zip --json
```

下一次改稿后，先与上次交付的 ZIP 比较，核对 ID 和删除节点的影响，再用新版本号打包。

```bash
python -I -S scripts/devlearn_pack.py check-upgrade ./my-zone-v1.0.0.devlearn-zone.zip ./my-zone --json
```

</details>

将生成的 `.devlearn-zone.zip` 交给 DevLearn 预览导入。Skill 安装包只给外部 Agent 使用。只读权限仅约束 MCP，外部 Agent 自己的文件权限与模型服务由其配置决定。

## 备份、恢复与版本升级

学习库默认位于 `%USERPROFILE%\.devlearn`。在「课程与内容 → 数据备份」导出独立 `.db` 快照，另存到安全位置。**快照未加密，含私人笔记和历史代码，不含 API 密钥。** 分享课程只发专区包。

**从 v1.3.0 升级到 v2.0.0**

1. 在旧版导出备份，确认快照已保存，再按 `Ctrl+C` 退出。
2. 将新版解压到新空目录，双击新版 `DevLearn.cmd`。默认沿用原学习库，之前用过 `DEVLEARN_DATA_DIR` 的请沿用原设置。首次启动会把库结构从 v14 升到 v15，请核对进度、笔记和草稿。
3. 如需回退，退出新版，保留新版数据目录。用 [v1.3.0](https://github.com/byless91/DevLearn/releases/tag/v1.3.0) 和升级前的快照，按下方命令恢复到新空目录，再用旧版打开恢复副本。旧快照不含升级后新增的记录。

<details>
<summary>先用空白学习库试用新版</summary>

退出正在运行的实例，在新版目录打开 PowerShell。下面的设置只在这个窗口中生效。试用结束后退出并关闭窗口，按原方式启动即可回到原库。

```powershell
$env:DEVLEARN_DATA_DIR = Join-Path $env:TEMP ("DevLearn-独立试用-" + [guid]::NewGuid())
.\DevLearn.cmd
```

</details>

<details>
<summary>用命令行备份、恢复和打开副本</summary>

在便携版解压目录或源码根目录打开 PowerShell。先选取当前版本的 Python。

```powershell
$python = if (Test-Path '.\runtime\python\python.exe') {
  '.\runtime\python\python.exe'
} else {
  '.\backend\.venv\Scripts\python.exe'
}
```

**备份**可以在服务运行时执行。已经导出快照的用户可跳过这一步。

```powershell
& $python -m backend.serve --backup '.\学习快照.db'
```

**恢复前必须退出 DevLearn。** 把示例中的快照路径替换为实际路径，目标必须是新空目录。请勿直接覆盖 `learning.db`。v2.0.0 可恢复 v13、v14 和 v15 的独立快照，恢复后原磁盘绑定降为只读。

```powershell
& $python -m backend.serve --restore '.\学习快照.db' --into '.\恢复副本'
```

确认恢复成功后，在同一窗口打开副本。退出应用并关闭窗口后，按原方式启动即可回到原库。

```powershell
$env:DEVLEARN_DATA_DIR = (Resolve-Path '.\恢复副本').Path
.\DevLearn.cmd
```

</details>

## 安全与隐私边界

- **本机单人使用。** 服务绑定 `127.0.0.1:8765`，使用一次性配对码、会话 Cookie 和请求来源校验。请勿将端口开放到局域网或公网。
- **模型与密钥。** 真实模型会收到本轮提交的材料。自定义远程模型和参考文档使用公网 HTTPS 地址，本机模型可用回环地址。API 密钥默认只在本次服务内存中，选择保存后由当前 Windows 账户的 DPAPI 加密，独立于学习库。同一账户下运行的程序仍需信任。
- **只运行可信代码。** 仅内置 Mini Agent 提供 Python 运行检查，使用临时目录、隔离解释器和 Windows Job Object，限时 5 秒，输出上限 4 KiB。代码仍以当前 Windows 用户权限执行，不能当作系统级沙箱。自编与导入课使用静态题卡，服务端不运行外部课程的 Python 测试脚本。

<a id="开发与验证"></a>

## 本地开发与离线验证

源码开发需要 Windows 10/11、Node 24、Corepack（仓库锁定 `pnpm@10.32.1`）、uv 和 Python 3.13。在仓库根目录打开 PowerShell，首次检查环境，再同步依赖、构建并启动。

```powershell
.\scripts\start.ps1 -CheckOnly
.\scripts\start.ps1 -Setup
```

之后运行 `.\scripts\start.ps1` 或双击仓库根目录的 `DevLearn.cmd` 即可。

<details>
<summary>手动安装、前端热更新与便携版打包</summary>

需要逐步排查环境时，可用以下命令代替 `-Setup`。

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

需要前端热更新时，先退出原服务，在终端 1 启动后端并允许开发代理。

```powershell
$env:DEVLEARN_DEV_PROXY = "1"
.\backend\.venv\Scripts\python.exe -m backend.serve
```

在终端 2 运行 `pnpm.cmd dev`，访问 [Vite 开发页面](http://127.0.0.1:5173)。需要本地打包时，以下命令会将 Windows 便携包和校验文件输出到 `dist/`。

```powershell
.\scripts\package_portable.ps1 -Version "v2.0.0"
```

</details>

<details>
<summary>静态检查、生产构建、接口契约、离线评测与单元测试</summary>

自动化测试与 [CI](.github/workflows/ci.yml) 全部离线运行，请勿开启真实模型评测。Windows 终端和重定向日志建议使用 UTF-8，常规回归跳过占用日常端口的启动器测试。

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

</details>

<details>
<summary>浏览器回归与启动器专项测试</summary>

先完成生产构建。以下 Playwright 用例默认使用 Windows 上的 Microsoft Edge 和隔离端口。**逐条串行运行**，不要与重型 pytest 任务并行。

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
- **多 Agent 协作与阶段档案**　[协作规范](AGENTS.md) · [阶段档案总索引](docs/PHASE_INDEX.md) · [v2.0.0 发布与升级验收](docs/P43_TASKS.md) · [个人知识库](docs/P41_TASKS.md) · [导师与知识协作](docs/P42_TASKS.md)
- **开源许可**：[MIT License](LICENSE) — 个人开发维护的开源本地学习工具，欢迎试用与交流。
