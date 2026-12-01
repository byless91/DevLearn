# P11 体验减法、可打开知识点微课、通俗化教材与页面代码自测

**目标**　围绕真实学习流畅度做“关键减法 + 高价值补强”：
1. **去掉早期演示围栏**：解除 AI 导师输入框只读锁与预填占位、解放代码编辑器尺寸与全屏编码、允许自编课原地更新再发布、弱化拗口的 `练习 A / 练习 B` 切换；
2. **让知识图谱真正可点开学习**：图谱中任意知识点可打开为类似阅读课的三栏学习页（左栏显当前知识点名与相邻节点、中栏可原地编辑正文与外链并复用 Agent 精选读码、右栏直接自由问导师）；
3. **补强高质量“说人话”学习内容**：为 Agent 专区全部 22 个知识点编写通俗实战内容，并将 `Mini Agent` 扩写为 5 章递进式真实学习流程；
4. **解放代码练习自测**：支持在页面编辑器代码上免绑定本机目录直接一键跑测，并让自编课程支持 Python 单文件代码练习题测试。

**状态**　**2026-12-01：P11-A（`ab0e296`）、P11-B（`670fbd7`）与 P11-C/D（全量 22 篇知识点微课 + `Mini Agent` 5 章扩写 + 页面免绑定跑测与自编 Python 代码题）均已完成独立验收并获用户签核提交推送**（按 `P11-A → P11-B → P11-C/D` 逐批批准、实施、验收与签核）。阶段起始提交 `f9380b4`（P10-B 已推送至 `origin/main`）。

> **适度与克制承诺（遵循 D-01–D-08）**：
> - **零新增运行依赖**：前后端不引入任何新第三方运行库或 Docker/多语言判题依赖；
> - **全阶段仅增 1 个后端模块 + 1 个前端子组件 + 1 张 SQLite 表**：后端仅增 `backend/app/knowledge_notes.py`，前端仅增 `frontend/src/NodeStudy.tsx`，数据库仅新增轻量表 `knowledge_notes`（复用 P10-B 的 `project_digests` 表与 `ResourceLinks.tsx` 组件）；
> - **视觉风格统一**：完全延续 P9 暖纸白 + 工程深青绿三栏设计体系、6 档字号 / 3 档字重 CSS Token 与本地 JetBrains Mono 字体。

---

## 一、分批实施路线（4 个可独立批准与验收的小批次）

| 批次 | 主题 | 核心交付 | 数据库迁移 | 新增代码文件 | 风险等级 |
|---|---|---|---|---|---|
| **P11-A** | 体验减法与编码区解放 | 解除导师真实模式 `readOnly` 与固定问题锁、改空白 + `placeholder` + 发后清空；代码框放大/撑宽/全屏编码/拖拽调高；弱化 `练习 A/B` 槽位；自编课支持原地修订再发布 | 无（保持 `v9`） | 0 | 低 |
| **P11-B** | 图谱知识点可打开学习页 | 图谱节点点击/双击打开三栏知识点学习页（左栏当前节点名+关联节点导航、中栏正文+外链+一键 Agent 读码+原地即改即存、右栏导师结合节点正文与源码自由问答） | `v9 → v10`（新增 `knowledge_notes` 表） | `backend/app/knowledge_notes.py`<br>`frontend/src/NodeStudy.tsx` | 中 |
| **P11-C** | Agent 22 篇知识点 + `Mini Agent` 5 章扩写 | 撰写 Agent 专区全部 22 个知识点通俗实战教材（含默认参考链接）；将 `Mini Agent` 扩写为 5 章“说人话”递进学习流（新增轮次容错与上下文窗口裁剪两章及对应检查器） | 无 | 纯内容文件 `content/knowledge-docs/agent-development/*.md` + 2 份课程 Markdown | 中（需同步 `Mini Agent` 既有测试断言） |
| **P11-D** | 页面直接跑测与自编 Python 代码题 | `Mini Agent` 支持对页面代码免绑定空目录直接一键跑测；自编课程章节自测新增「Python 代码练习题」（初始代码 + `assert` 测试脚本），复用 Windows Job Object 5s 沙盒执行并返回逐条用例结果 | 无 | 0（复用 `exercise_runner.py` / `exercise_checks.py`） | 中 |

---

## 二、各批次详细方案、涉及文件与取舍理由

### 批次 P11-A：体验减法与编码区解放（零迁移、立竿见影）

1. **彻底解放 AI 导师自由提问（同步更新 `D-05`）**：
   - [backend/app/runs.py](../backend/app/runs.py) & [agent/src/session.ts](../agent/src/session.ts)：移除 `Mini Agent` 在 `mode="real"` 下对 `question != course.manifest.question` 与 `len(selection) > 512 / not in starter` 的历史 P1 硬拒绝；保留单条提问 ≤500 字、选区 ≤2048 字与零自动写盘安全底线，支持在任意课程（含 `Mini Agent`）同步项目目录后自由提问。
   - [frontend/src/Tutor.tsx](../frontend/src/Tutor.tsx)：移除 textarea 的 `readOnly` 条件；不再把 `courseQuestion` 预填为 `value`，改为 `placeholder`（默认问题留在空态「快速开始」按钮里供一键点击）；发送后自动清空输入框，支持 `Ctrl+Enter` 发送；下拉选项统一为 `离线模拟` / `真实模型（DoCode）`。
2. **代码编辑器放大、撑宽、全屏编码与拖拽调高**：
   - [frontend/src/LessonPane.tsx](../frontend/src/LessonPane.tsx) & [frontend/src/style.css](../frontend/src/style.css)：
     - `.code-surface` 放开正文窄列限制，自动撑满中栏可用宽度；
     - `.code-editor` 默认高度提升至 `clamp(420px, 64vh, 840px)`，矮屏（`max-height: 780px`）保底 `clamp(340px, 56vh, 520px)`；
     - 代码顶栏新增一键 **「全屏编码 / 退出全屏」**（支持 `Esc` 退出，编辑与 Diff 模式均可铺满视口）；
     - 代码框底边增加轻量的指针拖拽调高把手（不引第三方库）。
3. **收口演示摩擦 & 自编课原地更新再发布（同步更新 `D-07`）**：
   - [frontend/src/LessonPane.tsx](../frontend/src/LessonPane.tsx)：未绑定本机目录时隐藏拗口的 `练习 A / 练习 B` 切换下拉，仅显示 `绑定本机目录` 按钮（绑定后自动展示目录切换与解绑入口，后端仍兼容 `practice-a` / `practice-b` 以免破坏旧回归）。
   - [backend/app/author.py](../backend/app/author.py)、[backend/app/packs.py](../backend/app/packs.py)、[frontend/src/Author.tsx](../frontend/src/Author.tsx)：
     - 放开已发布草稿的**原地编辑与重新发布**：`save_draft` 允许修改已发布草稿（保持乐观 `revision` 锁），`preview_publication` / `publish_draft` 检测同 ID 已发布课时递增补丁版本（如 `1.0.0 → 1.0.1`）并在单事务内原子更新 `installed_packs` 快照，**保留原章节 ID 的学习进度**；仍保留「另存为新课」按钮用于按需复制。
- **取舍理由**：先用最小改动一次性扫清最影响日常手感的 4 处历史摩擦，无需数据库迁移，回归面小、收益立现。

---

### 批次 P11-B：图谱知识点可打开学习页（类阅读课、即改即存 + 读码问答）

1. **后端与存储（`PRAGMA user_version 9 → 10`）**：
   - [backend/app/storage.py](../backend/app/storage.py)：新增单表：
     `knowledge_notes(pack_id TEXT NOT NULL, node_id TEXT NOT NULL, markdown TEXT NOT NULL, resources TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY(pack_id, node_id))`。
   - **新增 `backend/app/knowledge_notes.py`**（挂载至 `main.py`，前缀 `/api/knowledge/nodes`）：
     - `GET /api/knowledge/nodes/{pack_id}/{node_id}`：返回 `NodeStudyView`（节点基础信息、当前生效的 `markdown` 与 `resources`、是否来自个人覆盖 `hasOverride`、是否有默认内置文档 `hasDefault`、`updatedAt`、直接相邻的上下游知识点列表、关联课程列表及该节点已缓存的 `digest` 元信息）；
     - `PUT /api/knowledge/nodes/{pack_id}/{node_id}`：校验节点存在、Markdown ≤32 KiB、`resources` ≤8 条且严格 `https://`，写入 `knowledge_notes`（**即改即存，无草稿/发布繁琐流程**）；
     - `DELETE /api/knowledge/nodes/{pack_id}/{node_id}`：删除个人覆盖层，恢复默认内置教材（若无内置教材则回退节点简介）；
     - **复用 `project_sources.py`**：新增 `/api/knowledge/nodes/{pack_id}/{node_id}/digest`（`GET` / `POST /sync` / `DELETE`），共用 `project_digests` 表（`scope = f"node:{pack_id}:{node_id}"`），支持 GitHub 公开链接与本机只读目录双入口精选读码！
   - [backend/app/runs.py](../backend/app/runs.py) & [agent/src/session.ts](../agent/src/session.ts)：
     - 导师提问 `Start` 支持可选 `nodeRef: { packId: ContentId, nodeId: NodeId }`；传入时将当前知识点标题/正文（≤8 KiB 截断预算）与 `node:{packId}:{nodeId}` 的已缓存项目摘要注入 Worker（离线模拟模式可引用知识点与已读文件名，真实模式走零工具 + `<external_project_context>` 不可信数据隔离）。
2. **前端知识点学习页（新增聚焦子组件 `frontend/src/NodeStudy.tsx`）**：
   - [frontend/src/Graph.tsx](../frontend/src/Graph.tsx)：右侧详情抽屉新增主色按钮 **`打开知识点学习`**，同时支持**双击画布节点**直接打开。
   - **新增 `frontend/src/NodeStudy.tsx`**（嵌入 [Workspace.tsx](../frontend/src/Workspace.tsx) 三栏骨架）：
     - **左栏**：顶部醒目显示**当前知识点名称** + 类型色点 + 所属专区 + `← 返回知识图谱`，下方展示**直接关联知识点**列表（点击直接切到相邻知识点学习，像章节目录一样连贯）与关联课程快捷入口；
     - **中栏**：呈现 Markdown 正文（复用 `LessonReading` 渲染能力）、复用 `ProjectResourcesPanel`（外链胶囊 + 一键「让 Agent 读取项目」+ 透明已读文件清单）；右上角提供 **`编辑内容`** 开关，点击原地进入简洁的 Markdown 编辑器 + `ResourceLinksEditor`（保存即生效，已覆盖的内置节点提供「恢复默认」）；
     - **右栏**：直接复用 `Tutor`（上下文条显示当前知识点名称 + 已读项目文件数，支持自由提问）。
- **取舍理由**：采用“内置默认 Markdown + 本地 `knowledge_notes` 覆盖层”而非把长文塞进 64 KiB 的图谱 JSON，既保持图谱秒开，又让内置和自建专区的每一个节点都具备完整可读、可改、可挂外链、可让 Agent 读码的能力。

---

### 批次 P11-C：Agent 专区 22 篇“说人话”教材 + `Mini Agent` 5 章实战扩写

1. **Agent 专区全部 22 个知识点内容建设**：
   - 新增 `content/knowledge-docs/agent-development/` 目录下的 22 篇精炼 Markdown（每篇 ~600–1200 字，配合可选前置元信息或索引表挂 1–3 条真实权威参考链接），覆盖当前全部 22 个节点：
     `agent`、`mini`、`messages`、`roles`、`model-call`、`context`、`window`、`session`、`loop`、`stop`、`budget`、`tool-definition`、`registry`、`tools`、`arguments`、`tool-result`、`await`、`cancel`、`stream`、`approval`、`pi`、`python`。
   - **统一“说人话”写作规范**：拒绝晦涩名词套名词；每篇严格包含 4 段：① **大白话解释（它到底解决什么事）** → ② **最小数据/流程示意** → ③ **在 `Mini Agent` 或 DevLearn 里长什么样** → ④ **最常见的 2 个坑 + 自查问题**。
2. **`Mini Agent` 扩写为 5 章递进实战课**：
   - 保留原有 `messages`、`loop`、`tools` 三个核心章节 ID 并扩充为更完整、顺滑的 **5 章学习流程**：
     1. **`messages`（第 1 章：给 Agent 装上“短期记忆”）**：理解为什么模型本身不记上下文，手动构造 `user` + `assistant` 消息列表；
     2. **`loop`（第 2 章：让 Agent 自己多跑几步）**：看懂 Agent Loop 如何把“一次提问”变成“连续思考与行动”，区分正常回答与响应耗尽；
     3. **`tools`（第 3 章：给 Agent 接上外部工具）**：明白模型只负责“发调用单”、你的程序负责异步执行工具并把结果塞回消息列表；
     4. **`guardrails`（第 4 章：给循环装上“刹车与保险丝”）**：补齐工具执行异常捕获与清晰错误回填，避免单个工具报错直接拖垮整轮 Agent Loop；
     5. **`context`（第 5 章：聊天太长装不下怎么办）**：亲手实现一个轻量上下文窗口裁剪函数（保留首条问题/系统约束 + 最近 N 条消息），把“上下文窗口”从概念变成能跑的代码！
   - 同步更新 `content/project-packs/mini-agent/starter/loop.py`（保持精炼清晰 ~85 行、5 个明确 `TODO 01–05`）、`manifest.json`（5 章清单 + 关联对应知识点 + 精选参考链接）、`backend/app/course.py`（5 步校验与 `EXERCISE_EDITS`）、`backend/app/exercise_checks.py`（5 个内置检查器）与受影响的后端/前端测试断言。
   - 每章正文统一用**通俗大白话 5 步流**撰写：先讲真实痛点场景 → 带读 `loop.py` 关键几行 → 明确动手改什么 → 3 级渐进提示 → 跑测预期与下章衔接思考。
- **取舍理由**：把“说人话教材”和“扩写 `Mini Agent` 5 章”放在同一内容批次集中打磨并同步检查器，保证 22 篇知识点文档里的代码示例与新版 `loop.py` 100% 对应，不出现教材和代码脱节。

---

### 批次 P11-D：页面免绑定直接跑测 + 自编课程 Python 代码练习题测试

1. **页面代码免绑定一键跑测（`Mini Agent` 与自编 Python 代码题共用）**：
   - [backend/app/exercise_runner.py](../backend/app/exercise_runner.py) & [backend/app/main.py](../backend/app/main.py)：
     - 新增轻量端点 `POST /api/exercises/run`（受 `Host` / `Origin` / Cookie / `X-CSRF-Token` 全量校验，共享单任务或有界并发保护）：接收 `{ project, step, code, trustedCustomTest?: boolean }`（`code` ≤32 KiB），在临时目录 + Windows Job Object（5s 超时、4 KiB 输出上限、`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`）下执行检查并返回结构化 `CheckResult`（每条用例名称、通过/失败、精确中文错误/行号）。
     - `Mini Agent` 在未绑定本机目录时直接可对页面编辑器代码点「运行测试」；若已绑定本机目录，仍保留原预览→磁盘落盘测试链路兼容。
2. **自编课程支持「Python 代码练习题」**：
   - [backend/app/course.py](../backend/app/course.py) & [backend/app/author.py](../backend/app/author.py)：
     - 扩展 `SelfTest` / `DraftQuestion`：新增可选字段 `kind: Literal["short_answer", "python_code"] = "short_answer"`、`starterCode: str = ""`（≤16 KiB）、`testCode: str = ""`（≤16 KiB）；默认 `"short_answer"` 100% 向后兼容所有已有简答题草稿与已发布课程！
     - 当 `kind == "python_code"` 时，发布校验要求 `prompt`、`starterCode`、`testCode` 非空（`answer` / `rationale` 可作为参考实现与讲解选填或必填）。
   - [backend/app/exercise_checks.py](../backend/app/exercise_checks.py)：
     - 新增自编 Python 测试运行分支：先执行学习者代码，再在独立命名空间运行作者的 `testCode`——自动发现所有 `def test_*()` 函数逐条产出命名用例结果；若作者直接写了顶层 `assert` 语句，则作为一条「自编测试脚本校验」输出清晰通过/失败与 `AssertionError` / `SyntaxError` 行号；
     - **安全透明提示**：自编课程执行作者自定义 `testCode` 时，首次点击运行须在界面明示「将使用本机 Python 在 5 秒限时临时目录运行本课自编测试代码，请确认代码来源可信」并由用户点击确认（`trustedCustomTest: true`）。
   - [frontend/src/Author.tsx](../frontend/src/Author.tsx) & [frontend/src/LessonPane.tsx](../frontend/src/LessonPane.tsx)：
     - 编课「本章自测」新增 `简答自测 / Python 代码题` 切换：选代码题时提供初始代码框、测试脚本框与一键「试跑测试」按钮（边写题边验证测试用例无误！）；
     - 学习页打开含 `python_code` 练习的章节时，直接渲染大尺寸可全屏深色 Monaco 编辑器 +「运行测试」按钮与逐条通过/失败卡片（全部通过时温和提示可标记本章完成）。
- **取舍理由**：专注把开箱即用的 **Python 单文件测试**做到安全、顺滑、免建文件夹，不引入 Docker 或多语言运行时，保持个人 Windows 本机零额外环境依赖。

---

## 三、主要风险与缓解措施

1. **既有测试对 `Mini Agent` 3 章结构与旧锁定的依赖（P11-A / P11-C）**：
   - *风险*：`test_course.py`、`test_runs.py`、`test_workspaces.py`、`browser.mjs`、`course_browser.mjs`、`author_browser.mjs` 中存在对 `Mini Agent` 3 章与“真实模式拒绝自定义问题”的旧断言。
   - *缓解*：分批更新——P11-A 仅同步真实模式自由提问与自编课原地发布断言，P11-C 同步 5 章清单与检查器断言；每批跑通全量离线 `pytest` + 全部 4 组隔离端口 Edge 回归。
2. **自编 Python 测试代码在本地执行的安全边界（P11-D）**：
   - *风险*：作者/导入包里的 `testCode` 会在当前 Windows 用户权限的 Python 子进程中执行。
   - *缓解*：延续 `D-03` 口径，强制使用临时目录 + Windows Job Object（5s 超时、关闭即杀进程树、4 KiB 输出截断）+ 显式人工确认提示（`trustedCustomTest: true`），绝不静默自动执行任何代码，也不授予 AI 自动运行未确认测试的权限。
3. **22 篇知识点与 5 章教程的篇幅与可读性控制（P11-C）**：
   - *风险*：内容写得过长变成枯燥教科书，或篇幅太短缺乏干货。
   - *缓解*：严格约束单篇知识点 ~600–1200 字，强制“大白话 + 最小示例 + 源码落点 + 避坑自查”，验收时抽查渲染排版与实际可读性。
4. **独立编辑保护**：全程不触碰用户本地未提交的 `docs/DevLearn-guide-V1.2/MASTER_GUIDE.md`。

---

## 四、可观察的通过条件（按批次验收）

### 通用硬门禁（每批次）
- `scripts/export_api.py` + `openapi-typescript --check`、`tsc --noEmit`、CSS Token 审计（0 违规）、`frontend/dist`（及改到 Worker 时的 `agent/dist`）干净重建全通过；
- 全量离线后端 `pytest test --ignore=test/test_launcher.py -q`、离线 Node 单测与全部 4 组隔离端口 Edge 回归全通过；
- 人工逐张审计桌面与移动端新版截图，零横向溢出与遮挡；自动化测试全程离线零付费调用。

### 分批专项验收条件
- **P11-A**：`Mini Agent` 切到真实模型时输入框不再只读、默认空白且显示 `placeholder`、可输入任意自定义问题并发送后清空；代码编辑器默认明显变大且支持「全屏编码 / `Esc` 退出」与底边拖拽调高；未绑定目录时不再显示 `练习 A/B` 下拉；已发布自编课可原地修改再发布且保留已学章节进度。
- **P11-B**：在图谱中点击「打开知识点学习」或双击任意节点可进入三栏知识点页，左栏清晰显示当前知识点名与相邻节点并可跳转；中栏支持原地编辑 Markdown 与外链并持久化，支持一键「让 Agent 读取项目/目录」查看透明清单；右栏 AI 导师可结合当前知识点与已读项目自由问答；支持「恢复内置默认内容」。
- **P11-C**：Agent 专区全部 22 个知识点点开均有通俗、结构清晰、无乱码的中文实战内容与参考链接；`Mini Agent` 完整呈现 5 章递进教程与 5 个可运行的内置检查器，从第 1 章到第 5 章的参考答案全部通过检查。
- **P11-D**：未绑定任何本机文件夹时，在 `Mini Agent` 页面编辑器改完代码点击「运行测试」即可直接返回逐条通过/失败结果；编课页可新建「Python 代码题」（含初始代码与 `assert` 测试脚本）并试跑通过，发布后学习者在页面编辑器完成作答并经安全确认一键跑测通过，死循环/超长输出被 5s Job Object 干净拦截。

---

## 五、批准与执行记录

- **2026-11-30 · P11-A 实施与独立验收**：
  - 用户批准提交推送 P10-B（提交 `f9380b4`），并确认 P11 全部需求方向后批准实施 **P11-A（体验减法与编码区解放）**。
  - 变更范围：零数据库迁移、零新增依赖、零新增源码文件；后端更新 `runs.py`（移除 `Mini Agent` 真实模式固定问题/512 字选区硬锁）、`packs.py`、`author.py`（支持已发布自编课原地修改、自动递增补丁版本号再发布并保留原章节 `progress` 进度）；Agent 更新 `agent/src/session.ts` 并重建 `agent/dist`；前端更新 `Tutor.tsx`、`TutorThread.tsx`（去除 `readOnly`、默认空白 + `placeholder` + 发后清空 + `Ctrl+Enter`）、`LessonPane.tsx`、`style.css`（撑满中栏、高度提升、一键「全屏编码 / `Esc` 退出」、底边拖拽调高把手、未绑定时隐藏冗余 `练习 A/B` 切换）、`Author.tsx`、`LocalContent.tsx`（原地修订更新发布 + 保留另存为新课）；同步测试 7 份（`test_runs.py`、`test_course.py`、`test_author.py`、`session.test.mjs`、`author_browser.mjs`、`course_browser.mjs`、`browser.mjs`）。
  - 独立验证：`openapi-typescript --check` 与 `tsc --noEmit` 退出 `0`；CSS Token 审计 0 违规；`agent/dist` 与 `frontend/dist` 干净重建（`index-CpSgA8sw.js` / `index-HMf-XBav.css` 核对一致）；离线 Node 单测 **12/12 通过**；全量离线后端 `pytest test --ignore=test/test_launcher.py -q` **70 passed, 2 skipped**；主会话全部 4 组隔离端口 Edge 回归（`author_browser.mjs --workbench-visual`、`--visual`、`--assistant`、`course_browser.mjs`）全部退出 `0`；人工目视审计 3 张新版截图（`p11a-editor-fullscreen.png`、`desktop-first-lesson.png`、`dark-diff.png`）全部达标。未实跑占用固定 `8765` 端口的 `test_launcher.py` / `browser.mjs` / `launcher_browser.mjs`，未触发真实付费模型调用。
  - 2026-11-30 用户批准提交推送 P11-A（提交 `ab0e296`），并批准实施 **P11-B（图谱知识点可打开学习页）**。
- **2026-12-01 · P11-B 实施与独立验收**：
  - 变更范围：零新运行依赖；后端升级 SQLite `user_version 9 → 10`（新增 `knowledge_notes` 表），扩展 `storage.py`、`zones.py`（删节点/删专区同事务清理 `knowledge_notes` 与 `project_digests`）、`contracts.py`、`runs.py`、`main.py` 并新增 `backend/app/knowledge_notes.py`（按需加载 `content/knowledge-docs/<pack>/<node>.md` 默认文档 + `GET/PUT/DELETE /api/knowledge/nodes/{pack}/{node}` 即改即存与恢复默认 + 100% 复用 `project_sources.py` 的节点级读码 API）；Agent 更新 `agent/src/index.ts`、`session.ts`（重建 `agent/dist`，`<knowledge_node_context>` 与 `<external_project_context>` 双重不可信数据隔离及离线模拟指引）；前端新增 `frontend/src/NodeStudy.tsx`，更新 `Graph.tsx`（详情抽屉主按钮 + 画布双击打开）、`ResourceLinks.tsx`（支持 `digestBasePath` 零重复复用）、`Workspace.tsx`、`Tutor.tsx`、`TutorThread.tsx`、`style.css`；同步 `frontend/openapi.json`、`frontend/src/schema.d.ts` 及测试 8 份（新增 `test/test_knowledge_notes.py`）。
  - 独立验证：`scripts/export_api.py` + `openapi-typescript --check` 与 `tsc --noEmit` 退出 `0`；CSS Token 审计 0 违规；`agent/dist` 与 `frontend/dist` 干净重建（`index-BLW3KwcE.js` / `index-CChUGfx2.css` 核对一致）；离线 Node 单测 **13/13 通过**；全量离线后端 `pytest test --ignore=test/test_launcher.py -q` **74 passed, 2 skipped**；主会话全部 4 组隔离端口 Edge 回归（`author_browser.mjs --workbench-visual`、`--visual`、`--assistant`、`course_browser.mjs`）全部退出 `0`；人工目视审计 3 张新版截图（`p11b-node-study.png`、`p11b-node-edit.png`、`graph-desktop.png`）全部达标。未实跑占用固定 `8765` 端口的 `test_launcher.py` / `browser.mjs` / `launcher_browser.mjs`，未触发真实付费外部模型或公网 GitHub 请求。
  - 2026-12-01 用户批准提交推送 P11-B（提交 `670fbd7`），随后将未完成的 P11-C 与 P11-D 全权交回主会话统筹完成并验收。
- **2026-12-01 · P11-C & P11-D 实施、独立验收与用户签核**：
  - **P11-C 变更范围**：零数据库迁移、零新运行依赖；新增 Agent 专区全部 22 篇通俗微课 `content/knowledge-docs/agent-development/*.md`（含经核验的 `<!-- devlearn-resources: [...] -->`、单篇 `2,182–3,457 B`）；将 `Mini Agent` 扩写为 5 章递进实战流（新增 `guardrails.md`、`context.md`，重写 `messages.md`、`loop.md`、`tools.md`、`manifest.json`、`starter/loop.py`，同步 `agent-development.json`、`contracts.py`、`course.py`、`exercise_checks.py`）；在 `style.css` 修复移动端 390px 窄屏代码块横向溢出。
  - **P11-D 变更范围**：零数据库迁移、零新运行依赖、零新增前后端源码文件；后端扩展 `course.py`、`author.py`（`SelfTest` / `DraftQuestion` 新增向后兼容的 `kind: "short_answer" | "python_code"`、`starterCode`、`testCode` 及 `POST /api/author/drafts/{id}/test-python`）、`exercise_runner.py`、`exercise_checks.py`、`runs.py`、`main.py`（复用 Windows Job Object 5s / 4 KiB 沙盒，新增 `POST /api/exercises/run` 支持未绑定 `Mini Agent` 页面代码跑测与需 `trustedCustomTest: true` 人工确认的自编 Python 代码题测试）；前端同步 `openapi.json` / `schema.d.ts`，扩展 `ExercisePanel.tsx`、`LessonPane.tsx`、`Workspace.tsx`、`Author.tsx`、`LessonReading.tsx`、`style.css`、`author.css`；新增 `test/test_page_exercises.py` 并更新相关前后端与 Edge 浏览器测试（含 `author_browser.mjs` `--visual` 编辑器挂载就绪等待同步）。
  - **独立验证证据**：`scripts/export_api.py` + `openapi-typescript --check` 与 `tsc --noEmit` 退出 `0`；CSS Token 审计 0 违规；`frontend/dist` 干净重建（`index-FGGt0xDy.js` / `index-CXYpVxH5.css`）；离线 Node 单测 **13/13 通过**；全量离线后端 `pytest test --ignore=test/test_launcher.py -q` **78 passed, 2 skipped**；全部 4 组隔离端口 Edge 回归（`author_browser.mjs --workbench-visual`、`--visual`、`--assistant`、`course_browser.mjs`）全部退出 `0`；人工目视审计 6 张新版截图（`desktop-first-lesson.png`、`mobile-first-lesson.png`、`learning-directory.png`、`p11b-node-study.png`、`p11d-page-test.png`、`p11d-custom-python.png`）全部达标。
  - **遗留项与未验证项**：因本机默认 `8765` 端口被用户常驻 `backend.serve` 占用，跳过 `test_launcher.py` / `browser.mjs` / `launcher_browser.mjs`；全程离线验证，未触发真实付费模型调用；保留用户对 `docs/DevLearn-guide-V1.2/MASTER_GUIDE.md` 的独立编辑未纳入提交。
  - **用户签核决定**：2026-12-01 用户正式签核 P11-C 与 P11-D，并同意删除临时交接文档 `docs/P11_CD_HANDOFF.md` 后提交并推送至 `origin/main`。
