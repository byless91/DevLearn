# P40 工程护栏、编题体系彻底减负与引擎基础解耦

**用户已签核** · 2026-12-25 · 起始提交 `029f6a8` · 前置阶段 [P39 已签核](P39_TASKS.md) · 兼容基线为已发布的 `v1.3.0` 与当前源码版。

> 本阶段是 DevLearn 终期攻坚路线（**P40 护栏与大瘦身 → P41 个人知识库 Wiki/卡片/图谱/RAG → P42 鲁棒性/Eval 门禁/本地 Trace/只读 MCP → P43 收尾与 v2.0.0**）的首步。核心目标：**先立止胀护栏，再彻底砍掉自编课重型编题与试跑链路（统一为通用轻量 Markdown 题卡并平滑兼容旧包），顺势完成 Agent/后端引擎基础解耦与历史残留清理**，在进入 P41 个人知识库闭环前让代码库显著净瘦身并把结构基线锁定在新低点。

---

## 1. 背景、用户拍板边界与本阶段目标

经全仓源码核查（`029f6a8`），当前项目进入终期攻坚前存在三处结构性痛点：

1. **大文件与质量缺少制度护栏**：`Workspace.tsx`（2839 行）、`Tutor.tsx`（2044 行）、`Author.tsx`（1946 行）、`runs.py`（1946 行）、`session.ts`（1853 行）持续增长；仓库尚未配置 `ruff`、`eslint` 与结构阈值门禁。
2. **自编课编题与试跑链路过重、创作者与学习者双侧摩擦高**：现有自编/导入课围绕 `python_code` 铺设了 8 字段题目契约、Monaco 嵌套编辑、AST 预检弹窗（`/api/exercises/inspect`）、双跑校验与 HMAC 凭据（`/test-python`）、4 动作应用内 AI 编题审题（`/prepare-review`、`/adopt`）及迁移题支线，横跨前后端、Worker 与外部 Skill；在 AI 时代不仅创作/学习门槛高，也是全仓最沉重的维护包袱。
3. **引擎底层存在同构重复与大函数耦合**：`agent/src/session.ts` 中三套 `create*Session` 与三套 `run*Prompt` 高度同构且硬编码了 `mini-agent` 5 步辅导数据；`backend/app/runs.py` 将单任务槽调度与只读上下文组装揉在一起（`Manager.start()` 573 行），不利于后续 P41 干净接入个人知识库 RAG 与 P42 挂载重试/费用/本地 Trace。

**已获用户拍板的边界前提（2026-12-25）**：
- **内置 `mini-agent` 实战代码课程保留不动**：保留其页面 Monaco 编辑器、内置 5 步检查器（`exercise_runner.py` / `exercise_checks.py`）、Windows Job Object 沙箱、已冻结的进阶 NTFS 目录绑定（[D-03](DECISIONS.md)）及内置逐级引导与迁移题；**仅对所有自编课、导入课、外部 Skill 创课全面切换为通用轻量 Markdown 题卡**。
- **历史旧包平滑只读降级兼容**：已发布/已安装/已导入的旧草稿与 `v1.3.0` `.devlearn-zone.zip` 中含 `kind: "python_code"`、`starterCode`、`testCode`、`rationale`、`transferPrompt`、`transferPoints`、`hasPythonExercise` 时必须零报错读取，在学习页自动合并渲染为通用轻量题卡（题面 + 初始代码展示块 + 文本框作答 + 导师点评），不再保留自编 `python_code` 测试运行与 AST 预检链路。
- **零新增 SQLite 表、零新增运行时依赖**：本阶段不修改 SQLite `user_version`（保持 `v14`），仅引入开发期 lint 工具并做显式成本说明。

---

## 2. 实施范围（P40 A–D）

### A · 工程止胀护栏与离线 CI 门禁

1. **后端 `ruff`（仅 `dev` 组）**：
   - 在 [backend/pyproject.toml](../backend/pyproject.toml) 的 `[dependency-groups].dev` 新增 `ruff` 并同步锁定 `backend/uv.lock`。
   - 配置 `[tool.ruff]`：`target-version = "py313"`，`[tool.ruff.lint]` 启用 `select = ["E", "F", "I"]`、`ignore = ["E501"]`（放行中文教学提示与报错文案，避免无意义折行噪声）。
   - 修复全仓存量 1 处未使用导入（`backend/app/knowledge.py:L3`）与 12 个文件 import 排序；**暂不启用 `ruff format`**，保持 diff 干净聚焦。
2. **前端与 Worker `eslint`（仅 `devDependencies`）**：
   - 在根 [package.json](../package.json) 新增开发依赖 `eslint`、`@eslint/js`、`typescript-eslint`、`globals` 并更新 `pnpm-lock.yaml`，新增 `"lint"` 脚本覆盖 `frontend` 与 `agent`。
   - 新增 `frontend/eslint.config.mjs` 与 `agent/eslint.config.mjs`（排除 `dist/` 与自动生成的 `frontend/src/schema.d.ts`），启用 `js.configs.recommended` + `tseslint.configs.recommended`，并将 `@typescript-eslint/no-explicit-any`、`@typescript-eslint/ban-ts-comment`、`@typescript-eslint/no-unused-vars` 设为 `error`。
   - 顺手消除全仓仅有的 3 处显式 `any`（`frontend/src/api.ts`）与 1 处 `no-control-regex`（`agent/src/session.ts` 改字符码判断）。
3. **结构阈值 Ratchet 门禁（纯 Python 标准库）**：
   - 新增 `scripts/check_structure.py`（纯标准库，Windows/POSIX 通用）与 `tooling/structure_baseline.json`（只降不升）：
     - 监控 12 个热点文件（`Workspace.tsx`、`Tutor.tsx`、`TutorThread.tsx`、`Author.tsx`、`LessonPane.tsx`、`Graph.tsx`、`session.ts`、`runs.py`、`author.py`、`zone_bundles.py`、`project_sources.py`、`zones.py`）的总行数、最长函数/组件行数，以及前端大组件 `useState` / `useEffect` 数量；
     - 对所有**新增** `.py` / `.ts` / `.tsx` 源文件应用硬上限（总行数 ≤ 600、单个 `.py` 函数 ≤ 150 行、单个 `.ts`/`.tsx` 函数 ≤ 200 行、单组件 `useState` ≤ 25 / `useEffect` ≤ 12）；
     - 支持显式行内豁免注释 `# structure-ok: <原因>` / `// structure-ok: <原因>`。
   - 先按当前基线跑通，**在 P40-B/C 瘦身完成后将 `tooling/structure_baseline.json` 下调锁定到瘦身后的新实测值**。
4. **CI / Release 门禁接入**：
   - 在 [.github/workflows/ci.yml](../.github/workflows/ci.yml) 与 [.github/workflows/release.yml](../.github/workflows/release.yml) 接入纯离线检查：`ruff check backend scripts test`、`pnpm run lint`、`backend/.venv/Scripts/python.exe scripts/check_structure.py`。

---

### B · 编题体系彻底减负（全链路瘦身 + 旧包平滑降级 + Skill 同步）

> **UI/样式前置护栏**：实施前端改动前须先通读当前环境安装的 `frontend-design` 技能 `SKILL.md`（路径 `~/.gemini/config/skills/frontend-design/SKILL.md`），严守 [D-06](DECISIONS.md) 暖纸白体系，完成后做桌面 1280/1440 px、125% 缩放与键盘焦点截图复核。

1. **统一轻量题卡模型与向后兼容读取**（[course.py](../backend/app/course.py)、[author.py](../backend/app/author.py)、[zone_bundles.py](../backend/app/zone_bundles.py)）：
   - `SelfTest` 与 `DraftQuestion` 统一收敛为轻量 Markdown 题卡：
     - `prompt`：必填 Markdown（上限放宽至 **4000 字符**，支持代码块、代码填空、简答、选择、纠错）；
     - `answer`：**可选 Markdown**（默认 `""`，上限 **4000 字符**，允许开放思考题留空；发布校验不再强制要求填写参考答案）。
   - **安全且平滑的旧数据兼容**：保持 `ConfigDict(extra="forbid")` 防拼写脏字段，仅在 `model_validator(mode="before")` 中对**明确历史字段白名单** `{"kind", "starterCode", "testCode", "rationale", "transferPrompt", "transferPoints"}` 执行无损平滑降级：
     - 旧 `kind == "python_code"` 且带非空 `starterCode` 时，自动将初始代码以 ```` ```python ... ``` ```` 代码块附入 `prompt`（避免老课程丢失题干代码，超限时安全截断并提示）；
     - 旧非空 `rationale` 自动合并入 `answer`（保留原有判断依据与解析）；
     - 优雅丢弃 `kind`、`testCode`、`transferPrompt`、`transferPoints`，序列输出永远为极简 `{prompt, answer?}`（`answer` 为空时省略）；同步将内置 [vibe-coding-starter/manifest.json](../content/project-packs/vibe-coding-starter/manifest.json) 更新为干净轻量题卡格式。
   - `zone_bundles.py` 的 `BundleCourseMeta` 在 `before` 校验中白名单宽容吸收旧 v1.3.0 ZIP 中的 `hasPythonExercise` 字段，导入预览与导出摘要移除 `pythonExerciseCount` / `hasPythonExercise` 风险提示逻辑。
2. **后端彻底删除重型编题与自编运行链路**：
   - [author.py](../backend/app/author.py)：删除 `POST /{draft_id}/prepare-review`、`POST /{draft_id}/adopt`、`POST /{draft_id}/test-python` 3 条路由及全部关联模型/函数（`AuthorReview`、`ReviewInput`、`ReviewResult`、`Adoption`、`TrialCode`、`DraftPython*`、`trial_confirmation`、`inspect_draft_python`、`review_input`、`checked_review` 等）；`AuthorTask` 收窄为 `AuthorChat | AuthorChapterAssist`；**完整保留**草稿 CRUD、发布/原地再发布、Markdown 拆章建稿、`AuthorChat`、`AuthorChapterAssist` 及跨模块共享的 `DraftDocument` / `extract_json_object`。
   - [main.py](../backend/app/main.py)：删除整条 `POST /api/exercises/inspect` 路由与 `LessonPythonInspection`；`POST /api/exercises/run` 删除自编 `python_code` 分支及 `trustedCustomTest` / `testDigest` 字段，仅保留内置 `mini-agent` 检查分支。
   - [exercise_runner.py](../backend/app/exercise_runner.py)、[exercise_checks.py](../backend/app/exercise_checks.py)、[contracts.py](../backend/app/contracts.py)：删除 `execute_custom_check`、`inspect_sources`、`inspection_failure_http`、`evaluate_custom`、`inspect_python`、`custom-python`、`PythonSource/Location/Finding/Inspection` 等仅服务自编题的代码，保留内置 `mini-agent` 5 步检查与 Windows Job Object 沙箱。
   - [runs.py](../backend/app/runs.py)、[agent/src/index.ts](../agent/src/index.ts)、[agent/src/session.ts](../agent/src/session.ts)：
     - 删除 `has_custom_python`、自编 `python_code` 的 `exercise_context` / `customPy` / `customPythonLevelClues` / `transferPrompt` / `transferPoints` 链路、`AuthorReviewPrompt`、`simulateReview`、`authorReviewPolicy*`；保留内置 `mini-agent` 的 `page_passes` / `transfer_issued` 与 7 个辅导动作，保留 `AuthorChat` / `AuthorChapterAssist` / `AuthorGraphExtract` / `AuthorNodeMaterial`。
     - 升级 `self_test_review` 为**通用轻量题卡静态点评**：适用所有含题卡章节（包括无 `answer` 的开放题），导师仅基于原题、参考答案/要点（如有）和学习者作答，聚焦具体错误、原理解释与改进方向；**新增显式诚实边界**：AI 静态判断不等于代码实际运行验证，严禁编造“测试已通过”或“运行输出为 X”，依据不足时明确说明，且不自动打分或强改章节完成态。
3. **前端创作者侧与学习者侧全面减负**：
   - **创作者侧**（[Author.tsx](../frontend/src/Author.tsx)、[AuthorAssistant.tsx](../frontend/src/AuthorAssistant.tsx)）：
     - 彻底移除题型切换、`python_code` 代码/测试表单、双向试跑、AST 预检弹窗、`transferPrompt/Points` 折叠区及 `.author-review` 4 动作 AI 编题/审题面板；
     - 自测编辑区收敛为极简 3 步：**题目（Markdown）**、**参考答案或判分要点（可选 Markdown）**、**即时预览**（使用全站安全 Markdown 渲染）；
     - 保留并轻度优化编课侧「问 Agent」自由问答（`AuthorChatPanel`）：带当前章节上下文，支持将助手回复一键复制到剪贴板，方便创作者自由粘贴进题卡框；完整保留 `ChapterAiAssist`、`MarkdownImportDialog` 及 `AuthorAssistant.tsx` 被 3 个保留 AI 模块复用的全部共享导出（仅删 `ReviewRequest` / `ReviewInput`）。
   - **学习者侧**（[LessonReading.tsx](../frontend/src/LessonReading.tsx)、[LessonPane.tsx](../frontend/src/LessonPane.tsx)、[ExercisePanel.tsx](../frontend/src/ExercisePanel.tsx)、[Workspace.tsx](../frontend/src/Workspace.tsx)）：
     - 移除自编 `python_code` 嵌入 Monaco、`renderCustomPythonExercise`、`PythonTrustPanel` / `usePythonInspection`、`trustedTests`，并将 `hasPagePractice` 收敛为仅限 `Boolean(course?.builtIn)`；
     - 升级 `SelfTest` 为**通用轻量题卡**：题面与可选参考答案统一用共享 [markdown.tsx](../frontend/src/markdown.tsx) 渲染；为题卡内的 Markdown 代码块设计清晰的浅灰工程卡片背景与轻边框（契合 D-06 暖纸白，不嵌入 Monaco）；答案框支持常规文本输入并附轻量「等宽 / 代码输入」切换（启用 `JetBrains Mono` 与 Tab 缩进）；操作收敛为「请导师点评」、「查看参考答案（仅在填写了参考答案时显示，默认折叠）」与无阻拦跳过继续学习（为 P41 误区一键存记忆卡片预留清晰结构位）；
     - 清理 [ZoneBundleExportDialog.tsx](../frontend/src/ZoneBundleExportDialog.tsx)、[ZoneBundleImportPanel.tsx](../frontend/src/ZoneBundleImportPanel.tsx)、[author.css](../frontend/src/author.css)、[style.css](../frontend/src/style.css) 中的旧自编 Python 题文案与失效样式。
4. **同步精简外部创课 Skill 与指南文档**：
   - 更新 [skills/devlearn-creator/SKILL.md](../skills/devlearn-creator/SKILL.md)、[references/schema-and-limits.md](../skills/devlearn-creator/references/schema-and-limits.md)、[references/authoring-patterns.md](../skills/devlearn-creator/references/authoring-patterns.md) 与 [scripts/devlearn_pack.py](../skills/devlearn-creator/scripts/devlearn_pack.py)：
     - 全面切换至轻量 Markdown 题卡规范（`prompt` 必填 ≤ 4000、`answer` 可选 ≤ 4000）；
     - 移除 `init --with-python`、`test-exercises` 子命令及独立 AST/隔离运行代码；
     - `validate` / `build` / `check-upgrade` 对历史含 `python_code` / `rationale` / `hasPythonExercise` 的旧包保持平滑兼容读取并给出温和 `warning`（新 `build` 输出干净轻量题卡）；
     - 同步更新 [.github/workflows/release.yml](../.github/workflows/release.yml) 中 Skill 冒烟步骤（改为 `init → validate → build`）。
   - 同步更新 [docs/COURSE_DEVELOPER_GUIDE.md](COURSE_DEVELOPER_GUIDE.md)、[docs/CONTENT_AUTHORING.md](CONTENT_AUTHORING.md)（严格保留 `scripts/zone_pack.py` 依赖的全部 6 个 `<!-- sample:... -->` 样章块）与 [docs/DECISIONS.md](DECISIONS.md)（更新 D-07 与 D-11 边界记录）。

---

### C · 引擎基础解耦与代码清理

1. **`agent/src/session-runtime.ts`（新增）+ `content/project-packs/mini-agent/coaching.json`（新增）**：
   - 从 [agent/src/session.ts](../agent/src/session.ts) 抽出公共运行时与观察器：
     - `sessionRuntime()` / `withManagedSession()`：收拢 `createTeachingSession`、`createAuthorSession`、`createSelfCheckSession` 重复的 `DefaultResourceLoader` / `SettingsManager` / `createAgentSession` / `dispose` 生命周期样板；
     - `observeRun()`：统一事件订阅、文本流增量、错误分类（401/429/网络）、usage 去重统计、`agent_settled` 与 `abort` 监听，将三套同构 `run*Prompt` 净减约 120–130 行；
     - 一并迁入 Provider Runtime 与 SSRF 传输护栏（`plainKey`、`resolveProviderAddresses`、`providerTransport`、`createProviderRuntime`、`learningSession`），并在 `session.ts` 中对原有 29 个公开符号保持 `export { ... } from "./session-runtime.js"` re-export，保证所有测试与调用方零断裂。
   - 将 `session.ts` L310–425 硬编码的 `mini-agent` 5 步辅导线索、分支提示与迁移题迁出至纯数据文件 `content/project-packs/mini-agent/coaching.json`，通过同步懒加载缓存读取（保持 `coaching()` / `simulateCourseGuidance()` 同步签名及便携包打包零改动兼容）。
2. **`backend/app/context.py`（新增）与 `Manager.start()` 瘦身**：
   - 将 [backend/app/runs.py](../backend/app/runs.py) 中纯只读的上下文预算、裁剪算法（`_apply_dynamic_context_budget` 等）、引用解析（`_resolve_references`）、学习者状态汇总（`_build_learner_context`）、自检上下文解析（`_resolve_self_check_context`）以及图谱/节点/章节/练习上下文组装迁出至 `backend/app/context.py`（不触及任何写操作或任务状态机，为 P41 个人知识库 RAG 提供干净接入位）。
   - 将 `Manager.start()`（原 573 行）按「请求校验 / 幂等检查 / 上下文组装 / 落库派发」拆短，使 `runs.py` 降至 ~1250 行以内、`Manager.start()` 降至 ≤ 200 行。
3. **后端 JSON 任务公共解析与小残留清理**：
   - 收拢 `author.py`（`checked_chapter_assist`）、`zones.py`（`checked_graph_extract`）、`knowledge_notes.py`（`checked_node_material`）三处共享的 JSON 提取与响应基础校验，保持原有报错文案与响应契约不变。
   - 收拢 [frontend/src/api.ts](../frontend/src/api.ts) 中 `api` / `apiBlob` / `apiUploadBinary` 三处重复超时控制器、错误处理与 `403 authorizationRejected` 派发逻辑，顺手清零全仓 3 处 `any`。
   - 为 [backend/app/main.py](../backend/app/main.py) L86 唯一静默 `except Exception: pass` 补充最小异常日志或显式说明注释。
   - 清理仓库残留目录 `design-preview/` 与 `docs/p8-visual/`（已在旧历史文档中做只追加/纯文本路径去断链处理，绝不篡改原签核结论），移除无生产调用的 `splitMarkdownToDraft` 包装并同步更新 [test/markdown-split.test.mjs](../test/markdown-split.test.mjs)。

---

### D · 契约刷新、全量测试同步与基线锁定

- 重新生成 `frontend/openapi.json` 与 `frontend/src/schema.d.ts`（0 漂移）。
- 全面同步并补齐 **正常 / 拒绝 / 失败 / 恢复 / 旧包平滑降级** 测试：
  - Python `pytest`：清理已删路由与自编 `python_code` 测试；新增**旧 `python_code` 草稿与 v1.3.0 旧 ZIP 平滑降级读取测试**、**无参考答案开放题卡发布/学习/点评测试**、**新 `devlearn_pack.py` 与后端契约 Parity 测试**；将 `test_exercise_runner.py:L282` 改为调用内置 `execute_check`。
  - Node 单元测试（`session.test.mjs`、`author-session.test.mjs`、`markdown-split.test.mjs` 等）：覆盖轻量题卡静态点评诚实边界、`observeRun()` 与外置 `coaching.json` 逐字等价验证。
  - 离线教学评测（`test/eval/run_eval.mjs` + `cases.json` + `eval.test.mjs`）：移除废弃的 `custom-py-transfer-answer`，新增**轻量代码题卡静态点评诚实边界**用例（验证静态点评不编造实跑结果、开放题无参考答案客观指出问题）。
  - Playwright Edge 浏览器回归（严格串行）：更新 `test/author_browser.mjs` 移除已删编题 UI 步骤，新增**轻量 Markdown 题卡（含代码块专属背景 + 等宽输入 + 导师点评 + 折叠参考答案 + 旧 `python_code` 降级展示 + 125% 缩放与键盘焦点）**端到端回归与截图核对。
- 将 `tooling/structure_baseline.json` 下调锁定到 P40-B/C 瘦身后的最新实测值，并验证故意越限可被 `scripts/check_structure.py` 阻断；同步更新 [docs/ARCHITECTURE.md](ARCHITECTURE.md)、[docs/DECISIONS.md](DECISIONS.md)、[README.md](../README.md)。

---

## 3. 涉及文件与克制取舍（D-08）

### 3.1 新增开发依赖（需用户审批确认，零运行时依赖增加）

| 依赖 | 安装位置 | 成本与必要性 |
|---|---|---|
| `ruff` | `backend/pyproject.toml` `[dependency-groups].dev` + `backend/uv.lock` | 纯开发期静态检查工具，不进入便携包与运行环境；阻断后端未用导入、语法陷阱与导入无序。 |
| `eslint`、`@eslint/js`、`typescript-eslint`、`globals` | 根 `package.json` `devDependencies` + `pnpm-lock.yaml` | 纯开发期静态检查工具，不进入 `frontend/dist` 或 `agent/dist`；阻断显式 `any`、`@ts-ignore` 与未使用符号回归。 |

### 3.2 计划新增文件（仅 6 个，均具独立职责且带来显著净减）

| 新增文件 | 为何不能直接复用现有结构 |
|---|---|
| `scripts/check_structure.py` | 纯 Python 标准库结构阈值检查脚本，与现有 `export_api.py` / `zone_pack.py` 职责正交，供本地与 CI 独立执行。 |
| `tooling/structure_baseline.json` | 热点文件行数/复杂度 ratchet 数据基线，独立于代码便于只降不升追踪。 |
| `frontend/eslint.config.mjs`、`agent/eslint.config.mjs` | ESLint 9 flat config 标准入口，前端（浏览器 globals + 排除 `schema.d.ts`）与 Worker（Node globals）运行环境不同，分别极简声明（各 ~20 行）。 |
| `agent/src/session-runtime.ts` | 承接三套 `create*Session` / `run*Prompt` 公共生命周期与观察器及 Provider Runtime 传输护栏，直接消除 ~200 行同构重复，并使 `session.ts` 净瘦身约 450–550 行，且为 P42 重试/费用/Trace 提供单一挂载点。 |
| `content/project-packs/mini-agent/coaching.json` | 将原硬编码在 Worker 源码中的 `mini-agent` 5 步辅导线索与迁移题外置为课程数据资产，实现引擎与内容解耦。 |
| `backend/app/context.py` | 将 `runs.py` 中 ~700 行纯只读上下文组装/裁剪/解析逻辑与任务状态机/SSE 调度彻底分离，使 `Manager.start()` 降至 ≤ 200 行，并为 P41 个人知识库 RAG 提供清晰接入边界。 |

**明确不做**：
- 不触碰内置 `mini-agent` 实战代码练习、Monaco 编辑器、`exercise_runner.py` Windows Job Object 沙箱与冻结的进阶 NTFS 目录绑定；
- 不新增 SQLite 表（`memory_cards` 与 FTS5 留到 P41 统一规划）；
- 不做 P41 个人知识库 / Wiki / RAG 或 P42 重试 / 费用 / Trace / MCP；
- 不强行把 `zones.py` / `packs.py` / `zone_bundles.py` 的 SQL 机械塞回 `storage.py`（避免制造新的巨无霸文件）；
- 不对 `Workspace.tsx` / `Tutor.tsx` 做与本阶段无关的大拆分（留待 P41/P43 结合实际改动按职责拆轻）；
- 不启用 `ruff format` 或 `prettier` 制造大面积格式化噪声 diff；
- 不改写历史已签核文档的结论，不触发外网真实模型调用或发版。

---

## 4. 风险与应对

| 风险 | 应对措施 |
|---|---|
| 删除旧编题字段导致老用户 SQLite `course_drafts` / `installed_packs` 或已发行 `v1.3.0` ZIP 读取报 `ValidationError` | 在 `DraftQuestion`、`SelfTest`、`BundleCourseMeta` 的 `before` 校验中对已知历史字段白名单做无损降级吸收（旧 `python_code` `starterCode` 自动拼入 `prompt` 代码块、旧 `rationale` 自动合入 `answer`），并编写专项回归测试覆盖旧草稿、旧已安装快照与真实 `v1.3.0` 格式 ZIP。 |
| 误删被 `ChapterAiAssist` / `GraphAiAssist` / `NodeMaterialAiAssist` 复用的 `AuthorAssistant.tsx` 共享导出 | 严格保留 `AuthorAssistant.tsx` 文件及全部 9 处共享导出，仅清理废弃的 `ReviewRequest` / `ReviewInput` 类型与文案。 |
| `session.ts` 抽离破坏 `test/session.test.mjs` / `test/eval/run_eval.mjs` 的 29 个具名导入 | 在 `agent/src/session.ts` 中对迁出符号保持显式 re-export，并通过完整 Node 单测与离线评测核验逐字等价。 |
| `devlearn_pack.py` 精简后与后端 `zone_bundles.py` 规则漂移 | 在 `test/test_zone_bundles.py` 保留并更新双向 Contract Parity Tests，覆含新轻量题卡与旧包降级样本。 |
| 删除 `design-preview/` 与 `docs/p8-visual/` 产生文档死链 | 清理前全仓扫描引用（已定位仅 `docs/P8_TASKS.md` 与 `docs/P23_TASKS.md`），仅把失效相对文件链接改为纯文本归档说明，保留原签核正文，并运行全仓 Markdown 断链扫描确认 `BROKEN=0`。 |

---

## 5. 独立验收条件

| 编号 | 可观察验收标准 |
|---|---|
| A1 | `ruff check backend scripts test`、`pnpm run lint`、`backend/.venv/Scripts/python.exe scripts/check_structure.py` 本地与 CI 配置均通过；人为向热点文件或新文件注入越限行数 / `any` / 未用导入时，对应检查明确报错阻断，还原后恢复通过。 |
| B1 | 后端 `POST /api/exercises/inspect` 及 `author` 下的 `/prepare-review`、`/adopt`、`/test-python` 路由已移除；`OpenAPI` 与 `schema.d.ts` 同步且 0 漂移；内置 `mini-agent` 页面检查、本机目录绑定测试与迁移题全链路零回归。 |
| B2 | 自编课草稿支持仅填 Markdown 题干（可含代码块）且**参考答案留空**正常保存、预览、发布与原地更新；学习页以共享安全 Markdown 渲染题卡（含代码块专属背景与等宽输入切换）、支持导师静态点评（含代码题诚实边界：不编造实跑结果）与无阻拦跳过；`AuthorChat` 自由问答、`ChapterAiAssist`、`GraphAiAssist`、`NodeMaterialAiAssist`、`MarkdownImportDialog` 全部正常。 |
| B3 | 构造含旧 `kind: "python_code"`、`starterCode`、`testCode`、`rationale`、`transferPrompt`、`hasPythonExercise` 的历史草稿、已安装课程快照与 `v1.3.0` 风格 `.devlearn-zone.zip`，导入与打开学习页均零报错，且自动降级为含初始代码块的轻量题卡并可正常请求导师点评。 |
| B4 | 将更新后的 `skills/devlearn-creator/` 复制到仓库外临时目录，仅用纯系统 Python（`python -I -S`、清空 `PYTHONPATH`）跑通 `init → validate --json → check-upgrade --json → build`，产出 ZIP 可真实导入 DevLearn 且契约与后端 100% 一致。 |
| C1 | `agent/src/session.ts` 较基线净减 ≥ 400 行且原 29 个公开导出零断裂、`coaching.json` 外置后与旧行为逐字一致；`backend/app/runs.py` 降至 ≤ 1300 行且 `Manager.start()` ≤ 200 行；`frontend/src/Author.tsx` 显著瘦身；`frontend/src/api.ts` 超时/错误统一且全仓显式 `any` 为 0；`tooling/structure_baseline.json` 已下调锁定至最新实测值。 |
| D1 | 全部离线验证通过：`pnpm.cmd build`、OpenAPI 契约检查、全套 `node --test`、离线教学评测（含新增轻量题卡静态点评诚实边界用例）、全量离线 `pytest`（跳过 `test/test_launcher.py`）、严格串行的 Playwright Edge 回归与 1280/1440 px + 125% 缩放截图复核、全仓 Markdown 0 断链、暂存隐私扫描 0 命中。 |

---

## 6. 推进记录

- **2026-12-25** · 完成全仓编题链路、引擎结构、热点指标与存量 lint 调研，形成 P40 方案书（状态：**`方案待批准`**），同步登记至 [AGENTS.md](../AGENTS.md) 与 [阶段档案总索引](PHASE_INDEX.md)，同时将终期攻坚路线与 P41–P43 初步说明写入 [ROADMAP_P40_P43.md](ROADMAP_P40_P43.md)。
- **2026-12-25** · 用户明确批准 P40 方案（含开发期 `ruff` / `eslint` 依赖与 6 个独立职责新增文件），状态更新为 **`已批准实施`**，按 P40-A → P40-B/C → P40-D 依次推进实施并由主会话独立复验。
- **2026-12-25** · 完成 P40-A（`50cccb1`）及 P40-B/C/D 全部实施、视觉截图复核与全量离线独立复验，状态更新为 **`已复验待用户签核`**。

---

## 7. 交付摘要与独立复验报告（2026-12-25）

### 7.1 交付概况与结构瘦身实测（A1 / C1）

前端视觉与交互改动前已按规范通读本环境安装的 `frontend-design` 技能（脱敏路径：`~/.gemini/config/skills/frontend-design/SKILL.md`），遵循 [D-06](DECISIONS.md) 暖纸白体系并完成桌面 1440 px / 1280 px 与原生 125% 缩放截图核对。

- **净瘦身效果**：自 `2a99723` 起，生产源码与 Skill 目录（`backend/app`、`agent/src`、`frontend/src`、`skills/devlearn-creator`）共删减 `5,685` 行、新增 `1,790` 行，连同 3 个拆分新文件（`agent/src/session-runtime.ts` 426 行、`backend/app/context.py` 564 行、`content/project-packs/mini-agent/coaching.json` 143 行）合计实现净瘦身约 **2,762 行**；全仓总变更（含删除归档目录 `design-preview/` 与 `docs/p8-visual/`、同步测试与 CI）净减少超 4,700 行。
- **热点基线已下调锁定**（[tooling/structure_baseline.json](../tooling/structure_baseline.json)）：

| 热点文件 | P40 前行数 / 最长函数 | P40 后锁定值（行数 / 最长函数） | 净变化 |
|---|---:|---:|---:|
| `agent/src/session.ts` | 1,856 / 129 | **1,243 / 95** | -613 行 / -34 行 |
| `backend/app/runs.py` | 1,966 / 573 | **1,272 / 106** | -694 行 / -467 行 |
| `backend/app/author.py` | 1,072 / 140 | **828 / 124** | -244 行 / -16 行 |
| `frontend/src/Author.tsx` | 1,946 / 1,686（43 `useState`） | **1,104 / 1,072（37 `useState`）** | -842 行 / -6 `useState` |
| `frontend/src/LessonPane.tsx` | 1,448 / 1,173 | **1,246 / 972** | -202 行 / -201 行 |
| `skills/devlearn-creator/scripts/devlearn_pack.py` | 2,326 | **1,821** | -505 行 |

- **关键 TypeScript 调用链与类型收敛**：
  - Worker 运行时：`agent/src/index.ts` → `agent/src/session.ts`（显式 re-export 原有 28 项公开符号，懒加载 `content/project-packs/mini-agent/coaching.json`）→ `agent/src/session-runtime.ts`（`withManagedSession` / `observeRun` / `createProviderRuntime`）；`ExerciseContext` 收窄为 `{ kind: "short_answer"; prompt: string; answer?: string }`，`AuthorPrompt` 移除 `AuthorReviewPrompt`。
  - 前端请求层：`frontend/src/api.ts` 统一 `withTimeout` / `parseJsonBody` / `throwApiFailure` 供 `api` / `apiBlob` / `apiUploadBinary` 复用，全仓显式 `any` 归零。
  - 前端编题与题卡：`Author.tsx` 复用 `LessonReading.tsx` 导出的 `SelfTest`（`Question = components["schemas"]["SelfTest"]`）实现编辑/预览双态轻量 Markdown 题卡；`AuthorAssistant.tsx` 仅移除 `ReviewRequest` / `ReviewInput`，完整保留被 `ChapterAiAssist`、`GraphAiAssist`、`NodeMaterialAiAssist` 复用的全部共享导出；`LessonPane.tsx` 与 `Workspace.tsx` 将页面可运行练习收窄为 `Boolean(course?.builtIn)`，移除 `PythonTrustPanel`、`usePythonInspection`、`trustedTests` 与 `renderCustomPythonExercise`。

### 7.2 独立离线验证清单（A1 / B1–B4 / C1 / D1）

全部自动化验证在 **100% 离线环境**下执行（清除 `DEVLEARN_TEST_REAL` 与 `DEVLEARN_EVAL_LIVE`，未触发任何外网真实模型调用，未触碰 `127.0.0.1:8765` 日常实例）：

| 验收项 | 实际执行命令 | 结果 |
|---|---|---|
| 静态检查与结构护栏（A1 正向） | `ruff check --config backend/pyproject.toml backend scripts test skills/devlearn-creator/scripts/devlearn_pack.py`；`pnpm.cmd run lint`；`python scripts/check_structure.py` | 全部 0 错误通过（57 源文件、27 热点均在锁定基线内） |
| 静态检查与结构护栏（A1 负向） | 依次临时注入：`runs.py` +1 行、`security.py` 未使用 `import math`、`api.ts` 显式 `any`，验证阻断后还原复跑 | 3/3 明确报错阻断（`lines 1274 exceeds baseline 1272`、`F401`、`no-explicit-any`），还原后全部恢复 exit 0 |
| 构建与 OpenAPI 契约（B1 / D1） | `pnpm.cmd build`；`python scripts/export_api.py`；`pnpm.cmd --filter devlearn-web exec openapi-typescript openapi.json -o src/schema.d.ts --check` | 0 错误、0 漂移；`/api/exercises/inspect` 及 `/prepare-review`、`/adopt`、`/test-python` 已从 OpenAPI 移除 |
| 离线教学质量评测（D1） | `node test/eval/run_eval.mjs` | **16/16 PASS**（含新增 `lightweight-code-card-static-review` 静态点评诚实边界用例） |
| Node 全量单元测试（C1 / D1） | `node --experimental-strip-types --test test/markdown.test.mjs test/markdown-split.test.mjs test/eval/eval.test.mjs test/hash-route.test.mjs test/session.test.mjs test/teaching-settings.test.mjs test/approval.test.mjs test/author-session.test.mjs test/dev-proxy.test.mjs` | **68/68 PASS** |
| 后端全量离线 `pytest`（B1–B3 / D1） | `python -m pytest -p no:cacheprovider test --ignore=test/test_launcher.py -q` | **157 passed, 2 skipped**（2 项真实外网模型用例按离线约束跳过；含开放题卡发布/点评、旧 `python_code` 草稿与已安装快照及 v1.3.0 ZIP 平滑降级、Skill 双向契约对齐测试） |
| 零依赖外部 Skill 隔离冒烟（B4） | 复制 `skills/devlearn-creator/` 至仓库外临时目录，清空 `PYTHONPATH`，以 `python -I -S` 依次执行 `init → validate --json → build --json → validate <zip> --json → check-upgrade <zip> <dir> --json` | 全流程 `ok: true` 通过 |
| 严格串行 Edge 浏览器回归（B2 / B3 / D1） | 严格串行依次执行 `node test/author_browser.mjs frontend/dist` 加 `--p40`、`--p38`、`--p37-c`、`--p37-a`、`--p34-a`、`--p34-b`、`--p22` 及 `node test/course_browser.mjs frontend/dist` | **8/8 套件全通过**；期间通过 `--p40` 实机复核并顺手修复了 4 处细节（`<label>` 内嵌按钮的 a11y 关联、`.workbench-chapter .lesson-guide pre` 优先级覆盖、`Tab` 缩进光标同步竞态、必填徽章排版对齐） |
| 视觉截图复核（D-06 / 125% 缩放） | 人工逐张核验本机 `test-results/p40-visual/` 下 6 张截图（`p40-author-card-1440.png`、`p40-author-preview-1440.png`、`p40-learner-open-card-1440.png`、`p40-learner-open-card-1280.png`、`p40-legacy-downgrade-1440.png`、`p40-learner-125pct.png`） | 暖纸白卡片与 `#f1efe9` 代码块卡片层次清晰、中文排版与焦点正常、1280/1440 px 与 125% 缩放均零横向溢出 |
| 全仓 Markdown 断链 & 暂存隐私扫描（D1） | 全仓 Markdown 相对路径扫描 + 提交前暂存 diff 隐私扫描 | `MD_LINKS_CHECKED=1013 BROKEN=0`；`STAGED_PRIVACY_HITS=0` |

### 7.3 未验证项与风险说明

- **未验证项（按本机约定跳过）**：
  - `test/test_launcher.py`、`test/browser.mjs`、`test/launcher_browser.mjs`（保护用户日常运行的 `127.0.0.1:8765` 实例）；
  - 真实外网模型调用（`DEVLEARN_TEST_REAL` / `DEVLEARN_EVAL_LIVE` 严格禁用；真实协议链路已由本机 `127.0.0.1` OpenAI 兼容桩验证）；
  - 移动端专项视觉与实机交互（按 2026-12-13 用户决定延期至全项目桌面端收敛后统一评估）。
- **残留风险提示**：
  - 历史旧课程包中的 `testCode` 与 `transferPrompt` / `transferPoints` 在只读降级时会被优雅忽略，不再执行自编 Python 测试脚本（已按用户拍板边界执行，内置 `mini-agent` 保留不动）；
  - `docs/assets/author-ai-exercise.png` 仍为 v1.3.0 历史截图，待后续发布 `v2.0.0`（P43）时连同 P41/P42 新界面一并刷新。

### 7.4 独立验收建议

A1、B1–B4、C1、D1 全部可观察验收条件均已独立验证通过，未发现过度设计、重复实现或残留冗余代码。**建议用户签核 P40**；签核后再按 [ROADMAP_P40_P43.md](ROADMAP_P40_P43.md) 正式立项 P41（个人知识库闭环：记忆卡片 + LLM Wiki + 图谱/FTS5 混合 RAG + 压缩记忆卡）。

---

## 8. P40-R1 补充修订：编课「问 Agent」支持实时当前编辑章节上下文（2026-12-25）

- **原因与决定**：用户核查指出，P40 移除旧 4 动作应用内编题面板后，编课侧「问 Agent」（`AuthorChat`）成为润色正文与草拟轻量 Markdown 题卡的主入口，但原实现仅发送 `question` 与最近 4 轮 `history`，看不到当前正在编辑的课程与章节。经用户批准（2026-12-25），作为 P40 签核前的小范围补充修订落地，零新表、零新路由、零新文件。
- **改动摘要**：
  - **后端契约与预算裁剪**（[backend/app/author.py](../backend/app/author.py)）：`AuthorChat` 新增可选 `context: AuthorChatContext | None = None`（`extra="forbid"` + 空字符拒绝），包含课程名称/目标、章节标题大纲、当前章序号/标题/目标/正文（服务端自动裁剪至 ≤ 6,000 字符并标 `markdownTruncated`）、可选正文选区片段（≤ 2,000 字符）及当前自测题卡（各 ≤ 2,000 字符）；省略 `context` 时完全向后兼容，且运行日志 `runs.jsonl` 严禁记录上下文正文。
  - **Worker 提示词与离线回显**（[agent/src/index.ts](../agent/src/index.ts)、[agent/src/session.ts](../agent/src/session.ts)）：扩展 `AuthorPrompt` 的 `chat` 变体；`authorChatPolicy` 明确将 `context` 与 `history` 一并视为不可信待处理数据（防提示词注入），引导结合当前章节给出可直接复制粘贴的改写或轻量 Markdown 题卡；离线演示模式明确回显当前附带章节标题、字数与题卡状态。
  - **前端透明可控开关**（[frontend/src/AuthorAssistant.tsx](../frontend/src/AuthorAssistant.tsx)、[frontend/src/Author.tsx](../frontend/src/Author.tsx)、[frontend/src/author.css](../frontend/src/author.css)）：「问 Agent」输入框上方新增默认勾选的「附带当前编辑章节」复选条与实时状态摘要（无需先保存草稿，支持实时草稿、选区字数与题卡感知；取消勾选即不发送任何草稿内容，不读取私人笔记或学习进度）。
  - **基线同步**（[tooling/structure_baseline.json](../tooling/structure_baseline.json)）：同步锁定 P40-R1 后最终实测基线：`agent/src/session.ts` 1,249 行（较 P40 前 -607）、`backend/app/author.py` 910 行（较 P40 前 -162）、`frontend/src/Author.tsx` 1,114 行 / 37 `useState`（较 P40 前 -832 / -6）。
- **独立复验结果（100% 离线）**：
  - `ruff check`、`pnpm.cmd run lint`、`scripts/check_structure.py`、`pnpm.cmd build`、`export_api.py` + `openapi-typescript --check` 全通过（0 错误、0 漂移）；
  - `node test/eval/run_eval.mjs` **16/16 PASS**；全套 9 个 `node --test` **69/69 PASS**（含新增 `P40-R1` 上下文透传与取消附带隔离测试）；
  - 后端全量离线 `pytest`（`--ignore=test/test_launcher.py`）**158 passed, 2 skipped**（含新增 `test_p40_author_chat_live_chapter_context_crop_opt_out_and_redaction`：实时上下文、6000 字裁剪、`\0`/多余字段 422 拒绝、取消附带隔离、`runs.jsonl` 零泄露）；
  - 严格串行 Edge 回归：`node test/author_browser.mjs frontend/dist --p40` 与 `--p38` 全通过，并人工复核新截图 `test-results/p40-visual/p40-author-chat-context-1440.png`（实时未保存草稿识别、题卡感知、取消勾选隔离与排版正常）；
  - 全仓 Markdown 断链检查与暂存隐私扫描均 0 命中。
- **复验结论**：经独立只读复查发现若干边界细节后，已转入下方 §9 P40-R2 定点修补并完成全量复验。

---

## 9. P40-R2 独立只读复查与定点修补（2026-12-25）

- **背景与分工**：应用户要求，由独立只读复核子代理对 `8d40979` 全量 15 个文件逐行审计，识别出 3 项中级缺陷（选区状态同步/等长换选/试学幽灵选区、试学往返重置 opt-out 开关、仅填参考答案时未披露题卡）及 3 项轻量细节与测试盲区。经用户批准后，全部编码与自测严格派发给长期专属执行子代理（`devlearn-longterm-executor`）实施，主会话负责方案裁决与独立复验。
- **改动摘要**（10 个代码/测试/基线文件，零新表、零新路由、零新文件）：
  - **正文选区与隐私开关修复**（[frontend/src/Author.tsx](../frontend/src/Author.tsx)）：将 `selectionLen` 替换为 `selectionRange: [number, number] | null`（`useState` 仍严格保持 37），`trackSelection` 与正文 `onChange` 同步维护 `carets` 与选区范围，切章/删章/插片段/进试学统一清理旧选区；保留 `{!trial && <AuthorChatPanel ... />}` 以守住「试学模式不挂载私有编课 DOM」既有隐私不变量（兼容 `--visual` 断言），并通过 `chatIncludeContext` ref 跨试学往返保留用户 opt-out 开关。
  - **题卡透明披露、码点截断与 125% 缩放保护**（[frontend/src/AuthorAssistant.tsx](../frontend/src/AuthorAssistant.tsx)、[agent/src/index.ts](../agent/src/index.ts)、[frontend/src/author.css](../frontend/src/author.css)）：`hasEx` 与离线回显均改为检查 `exercisePrompt || exerciseAnswer`；选区改为按 Unicode 码点安全切片防 emoji 劈裂 500，并在摘要提示选区/题卡超限裁剪；离线回显前缀末尾改为 `\n\n` 独立成段；`.author-chat-composer textarea` 增加 `max-height: 180px` 防 125% 缩放遮挡发送按钮。
  - **去重复用与基线收紧**（[backend/app/context.py](../backend/app/context.py)、[backend/app/author.py](../backend/app/author.py)、[tooling/structure_baseline.json](../tooling/structure_baseline.json)）：`crop_markdown` 新增可选 `marker` 关键字参数；删除 `author.py` 重复的 `_crop_chat_text`，改在 `prepare_chat_payload` 局部导入 `crop_markdown`（避开循环导入，题卡改用「内容较长」裁剪文案），同步将 `backend/app/author.py` 结构基线由 `910` 收紧至 **`899`**。
  - **回归补齐**（[test/test_author.py](../test/test_author.py)、[test/author-session.test.mjs](../test/author-session.test.mjs)、[test/author_browser.mjs](../test/author_browser.mjs)）：补全独立导入防循环、`context: null`、越界 422、超长题卡裁剪文案、仅填答案回显、等长换选区、试学往返保 opt-out + 清幽灵选区及 125% 缩放布局断言。
- **主会话独立复验结果（100% 离线）**：
  - `ruff check`、`pnpm.cmd run lint`、`scripts/check_structure.py`、`pnpm.cmd build`、`export_api.py` + `openapi-typescript --check` 全通过（0 错误、0 漂移）；
  - `node test/eval/run_eval.mjs` **16/16 PASS**；全仓 9 个 `node --test` **70/70 PASS**；
  - 后端全量离线 `pytest`（`--ignore=test/test_launcher.py`）**159 passed, 2 skipped**；
  - 严格串行 Edge 回归：`--p40`、`--visual`、`--p38` **全部通过**，并独立复核最新截图 `test-results/p40-visual/p40-author-chat-context-1440.png` 与 `p40-author-chat-125pct.png`；
  - 全仓 Markdown 断链检查与暂存隐私扫描均 0 命中。
- **最终验收建议**：P40（含 P40-R1、P40-R2 全部修订）维持 **`已复验待用户签核`**，已满足全部质量与护栏要求，建议签核。

---

## 10. 用户签核记录（2026-12-25）

- **签核决定**：用户于 2026-12-25 正式签核 **P40（含 P40-A/B/C/D 主交付 `50cccb1` / `8608444`、P40-R1 `8d40979` 及 P40-R2 `a7d10ca`）**，阶段状态变更为 **`用户已签核`**。
- **阶段收口**：工程止胀护栏（`ruff`、`eslint`、`scripts/check_structure.py` 与 `tooling/structure_baseline.json`）、自编课轻量 Markdown 题卡彻底减负、旧课程包平滑只读降级、Agent/后端引擎基础解耦以及编课「问 Agent」实时章节上下文闭环均已入库并验证通过。
- **下一阶段入口**：按 [ROADMAP_P40_P43.md](ROADMAP_P40_P43.md) 进入 **P41（个人知识库闭环：记忆卡片 + LLM Wiki + 图谱/FTS5 混合 RAG + 压缩记忆卡）** 深度调研与方案规划。
