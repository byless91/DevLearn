# DevLearn 架构现状

> 本文档已更新至 P20 的数据保护实现。设计取舍与有效约束见 [有效决策](DECISIONS.md)。

## 1. 运行时进程拓扑

DevLearn 是面向 Windows 优先的个人 Local Web 单仓库应用，采用“单 HTTP 入口 + 单常驻 Harness Worker”拓扑：

```text
Microsoft Edge (React 19.3 + Vite 8.3，纯 CSS Token 体系，无 Tailwind 运行/构建依赖)
   │  HTTP + SSE (/api/*) + 原生 Hash URL 状态同步 (#/zone/..., #/author/...)
   │  开发模式: http://127.0.0.1:5173 (Vite 仅校验 Host 后代理 /api → 8765)
   │  生产模式: http://127.0.0.1:8765 (FastAPI 静态托管 frontend/dist)
   ▼
FastAPI 0.165 / Uvicorn 0.54 (backend/serve.py → backend/app/main.py)
   │  • 独占全部业务 HTTP 入口、安全中间件、SQLite WAL 写入、独立密钥存储与本机磁盘文件写入
   │  • 练习检查：临时目录 + Windows Job Object 受控子进程 (exercise_runner.py)
   │
   │  stdin/stdout JSONL (v=1, 单帧上限 256 KiB, 无额外 Node HTTP 服务)
   ▼
单常驻 Node 24 Worker (agent/dist/index.js)
   │  • 封装固定版本 @earendil-works/pi-coding-agent@1.6.0
   │  • 默认离线演示；显式切至真实模型时经可插拔 OpenAI 兼容端点调用（OpenAI / DeepSeek / Ollama / DoCode / 自定义兼容端点）
```

- **正式启动入口**：[backend/serve.py](../backend/serve.py)（以及 Windows 一键启动封装 [scripts/start.ps1](../scripts/start.ps1)）先检查 `frontend/dist/index.html`、`agent/dist/index.js` 和 `node`，以 `SO_EXCLUSIVEADDRUSE` 独占绑定 `127.0.0.1:8765` 后再启动单进程 Uvicorn（`workers=1`，`timeout_graceful_shutdown=3`）。交互终端启动或传入 `--open`（且未传 `--no-browser` / `DEVLEARN_NO_BROWSER=1`）时，在端口监听就绪后于后台守护线程自动打开 `http://127.0.0.1:8765/#pair=<16-char>`。
- **静态托管与 API 隔离**：[backend/app/main.py](../backend/app/main.py) 禁用 `/docs`、`/redoc`、`/openapi.json`；存在 `frontend/dist` 时在 `/` 挂载 `StaticFiles(..., html=True)`。
- **契约与离线 CI**：通过 `scripts/export_api.py` 导出 `frontend/openapi.json`，由 `openapi-typescript` 校验/生成 [frontend/src/schema.d.ts](../frontend/src/schema.d.ts)；[.github/workflows/ci.yml](../.github/workflows/ci.yml) 在 `windows-latest` 上执行纯离线全套契约、构建、Node 单测与 `pytest` 回归。

## 2. 后端 API 路由分区

| 模块 | 路由前缀 / 核心端点 | 职责 |
|---|---|---|
| [main.py](../backend/app/main.py) | `POST /api/pair`、`GET /api/health`、`GET /api/projects/{project}`、`GET /api/history`、`POST /api/progress`、`POST /api/sessions/reset`、`POST /api/sessions/clear`、`GET /api/knowledge/graph`、`GET/POST /api/knowledge/tags`、`POST /api/workspaces/{workspace}/tests/preview`、`GET /api/workspaces/{workspace}/tests/{step}`、`POST /api/projects/{project}/page-check` | 配对鉴权与健康检查、课程与多场景会话历史、进度与会话重置/清空、知识图谱与个人标签、本步检查与页面 Python 自测 |
| [runs.py](../backend/app/runs.py) | `/api/runs`：`POST ""`、`GET /{run_id}`、`POST /{run_id}/cancel`、`POST /{run_id}/approval`、`GET /{run_id}/events` | 统一任务管理器（课程导师、图谱问答、知识点微课、练习检查、编课任务共享单任务槽）、动态上下文预算与 `@` 引用解析、优雅超时取消（先发 `cancel` 宽限 5 s 再止损）、幂等提交键与 SSE 流式分发 |
| [workspaces.py](../backend/app/workspaces.py) | `/api/workspaces`：`GET ""`、`POST /folder-picker`、`POST /preview`、`POST /confirm`、`GET /{workspace}/file`、`POST /{workspace}/unbind`、`POST /{workspace}/save/preview`、`POST /{workspace}/undo/preview`、`GET /{workspace}/changes/{change_id}`、`GET /{workspace}/recovery`、`POST /{workspace}/commit` | NTFS 本机目录校验与绑定、Windows 文件夹选择器、文件读写/哈希核对、保存/Assist/撤销预览、统一落盘与中断恢复比较 |
| [packs.py](../backend/app/packs.py) | `/api/packs`：`GET ""`、`POST /preview`、`POST /confirm`、`POST /cancel` | 已安装项目包与知识包列表、内置轨迹课（`agent-trace`）及本机目录预览校验与只读快照入库 |
| [zones.py](../backend/app/zones.py) | `/api/zones`：`GET/POST ""`、`GET/PUT /{zone_id}`、`POST /{zone_id}/remove` 等 | 多知识学习专区管理、自定义专区图谱节点与关系 CRUD、课程跨专区挂载与归属 |
| [zone_bundles.py](../backend/app/zone_bundles.py) | `/api/zones/{zone_id}/bundle` 与 `/api/zones/bundles`：导出预览/下载、导入预览/确认与冲突策略 | 开放学习专区包（`.devlearn-zone.json` / `.zip`）打包导出、结构与安全校验、一键导入与回滚 |
| [knowledge_notes.py](../backend/app/knowledge_notes.py) | `/api/knowledge/nodes/{pack_id}/{node_id}`：`GET/PUT/DELETE ""`、`POST /append`、`POST /mastery`、`POST /digest/sync`、`DELETE /digest` | 教材与个人笔记分区读写、独立修订检查、导师摘记仅追加到个人区、手动已学状态切换与节点级项目读码缓存 |
| [project_sources.py](../backend/app/project_sources.py) | `/api/projects/{project}/digest`：`GET ""`、`POST /sync`、`DELETE ""` | GitHub 公开仓库或本机只读项目目录核心源码精选、敏感文件过滤（`.env`/密钥等）与目录树索引生成 |
| [tutor_settings.py](../backend/app/tutor_settings.py) | `/api/settings/tutor`：`GET ""`、`POST ""`、`POST /test` | 可插拔 OpenAI 兼容服务商偏好（OpenAI / DeepSeek / Ollama / DoCode / 自定义兼容端点）、`baseUrl` 防 SSRF 校验、独立凭据读写与 `/models` 连通性探测 |
| [author.py](../backend/app/author.py) | `/api/author/drafts`：`GET/POST ""`、`GET/POST /{draft_id}`、`DELETE /{draft_id}`、`POST /{draft_id}/copy`、`POST /{draft_id}/publication`、`POST /{draft_id}/publish`、`POST /{draft_id}/prepare-review`、`POST /{draft_id}/tasks`、`GET /{draft_id}/tasks/{run_id}`、`POST /{draft_id}/adopt` | 自编排阅读课草稿 CRUD、乐观修订锁、原地再发布与进度平滑迁移、编课自由问答与章内拟题/审题及采纳 |

## 3. 数据存储与恢复语义

运行数据默认保存在 `%USERPROFILE%\.devlearn`（可通过 `DEVLEARN_DATA_DIR` 覆盖），包含四类职责清晰分离的数据：

### 3.1 SQLite `learning.db`（`PRAGMA journal_mode = WAL`，`PRAGMA busy_timeout = 5000`，`PRAGMA user_version = 13`）

由 [backend/app/storage.py](../backend/app/storage.py) 独占初始化与显式逐级迁移（平滑支持 `v0–v13 → v14`，拒绝 `> 14` 未来版本），当前共 14 张表与 2 个 `runs` 查询索引（`idx_runs_scope_epoch`、`idx_runs_workspace_step`）：

| 表名 | 关键字段 | 职责 |
|---|---|---|
| `runs` | `id`, `request_key UNIQUE`, `signature`, `workspace`, `step`, `view` | 任务快照、幂等提交键与参数摘要、历史回复与最近一次练习检查查询；启动时自动按保留上限（全局最近 500 条 + 每 `scope` 最近 30 条，绝不清理活跃任务与 `file_changes` 关联项）温和裁剪 |
| `progress` | `PRIMARY KEY (workspace, step)`, `status` | 章节学习进度（`learning` / `completed`）；导师完成仅 `DO NOTHING` 补写 `learning`，不覆盖手动完成 |
| `bindings` | `id`, `root`, `identity UNIQUE`, `writable` | 本机练习目录绑定记录及 NTFS 卷/索引身份标识 |
| `file_changes` | `id`, `workspace`, `kind`, `before_hash`, `after_hash`, `previous BLOB`, `state` | 磁盘写入审计、单步撤销快照（`previous`）及异常中断恢复状态（`pending`/`applied`/`failed`/`conflict`/`superseded`） |
| `installed_packs` | `id`, `kind`, `version`, `digest`, `info`, `snapshot` | 导入或作者发布的只读项目包/知识包快照（内置 `mini-agent` 与 `agent-development` 等直接从仓库 `content/` 读取） |
| `tutor_preferences` | `id CHECK(id=1)`, `value` | 单行本机导师设置（服务商、Base URL、模型名、上下文窗口与分级提示 Skill 开关，不含密钥） |
| `knowledge_tags` | `PRIMARY KEY (name, pack_id, pack_version, node_id)` | 跨知识包的个人节点标签关联 |
| `course_drafts` | `id`, `revision`, `document`, `published_id` | 自编排阅读课本地草稿、递增修订号与发布课程 ID 绑定 |
| `custom_zones` | `id`, `revision`, `document` | 用户自建知识专区图谱与自定义节点/关系定义 |
| `project_digests` | `scope PRIMARY KEY`, `source_type`, `source_ref`, `manifest`, `payload` | 课程或知识点关联的外部 GitHub / 本机只读项目核心源码摘要缓存 |
| `knowledge_notes` | `PRIMARY KEY (pack_id, node_id)`, `markdown`, `resources`, `updated_at`, `legacy` | 私人笔记、导师摘记及个人链接。旧库混合正文原样保留并标记来源，不随专区导出 |
| `knowledge_materials` | `PRIMARY KEY (pack_id, node_id)`, `markdown`, `resources`, `updated_at` | 可编辑、复制或经确认导入的教材及其链接。无覆盖时读取内置教材或图谱摘要。直接提问及 `@` 引用默认只读教材与摘要 |
| `node_mastery` | `PRIMARY KEY (pack_id, node_id)`, `mastered_at` | 知识点微课手动「已学」状态持久化（独立于个人标签，导出专区包自动排除，删除自定义专区或节点时级联清理） |
| `tutor_sessions` | `scope PRIMARY KEY`, `epoch`, `updated_at` | 各学习场景（课程 / 知识点 / 图谱）连续对话会话代际号，支持独立“新对话”重置 |

### 3.2 独立凭据、中断恢复与脱敏运行日志

- **个人备份**通过 [maintenance.py](../backend/app/maintenance.py) 的 SQLite 备份接口生成独立快照，支持 v13、v14。恢复拒绝 WAL 模式或带活动日志的源文件，只向新空目录写入，绑定降为只读并清除撤销记录。
- **模型密钥**默认只留在服务端内存。选择持久保存时以当前 Windows 用户的 DPAPI 加密，验证后原子替换 `<DATA_DIR>/provider-credentials.json`。旧明文文件须确认各项地址后迁移或清除。连接探测与实际任务均按服务商和规范化完整 Base URL 取值，设置响应只提供脱敏状态。
- **任务中断恢复**：服务启动初始化 `History` 时，自动将 `runs` 中处于 `starting`/`running`/`cancelling` 的遗留任务置为 `failed`（`reason = "service_interrupted"`）并补记终态日志。
- **文件写入恢复**：读取绑定文件前 `Workspaces.reconcile()` 会核对 `file_changes` 中残留的 `pending` 记录与磁盘实际 SHA-256，归类为 `applied`、`failed` 或 `conflict`，冲突项通过 `/recovery` 提供差异比对。
- **脱敏指标日志**：终态记录追加写入 `runs.jsonl`，仅保留项目/步骤/模式/状态/服务商/模型/耗时/用量与白名单原因码（不写入正文、选区、代码、密钥或提问文本），超过 `1 MiB` 自动轮转为 `runs.previous.jsonl`。
- **静态内容与 Pi Session 分离**：课程、知识包和内置 Skill 以静态文件存放于 `content/`（[project-packs](../content/project-packs)、[knowledge-packs](../content/knowledge-packs)、[skills](../content/skills)）；Pi Session 文件隔离保存在 `<DATA_DIR>/worker/sessions/<sha256>/`，启动时静默清理孤儿与超 30 天归档目录，仅承载模型对话历史，不作为业务真相来源。

## 4. Agent Harness 与安全边界

- **单任务槽、动态伴读与协议护栏**（[bridge.py](../backend/app/bridge.py)、[runs.py](../backend/app/runs.py)、[agent/src/index.ts](../agent/src/index.ts)）：
  - 启动时仅向 Worker 传递最小系统环境变量白名单、`PI_OFFLINE=1`、`PI_CODING_AGENT_DIR`。服务端在派发时通过私有 JSONL 消息的 `runtimeKey` 传递本次任务所需密钥，Worker 不自行读取凭据文件。
  - 握手强校验 `{"v": 1, "type": "ready", "sdk": "1.6.0"}`（15 s 超时）；单帧 JSONL 上限 `262144` 字节；`Manager.active` 限制同时仅运行一个任务（任务总超时 150 s，超时先发 `cancel` 宽限 5 s 保持 Worker 常驻，仅在卡死超时未收敛时强杀；单次回答文本上限 512 KiB、SSE 内存缓冲上限 256 条 / 1 MiB）。
  - 伴读上下文通过 Pi `before_agent_start` 钩子动态注入（不污染跨轮对话历史），受控总预算 ≤ 8000 字符，支持当前章正文开关、项目索引默认轻量注入以及 `@章节` / `@知识点` / `@项目文件` 白名单精准引用（单轮最多 3 项，总长 ≤ 6000 字符）；上下文占用达 75% 时自动触发 Pi 会话压缩。
- **可插拔模型运行时与工具收敛**（[agent/src/session.ts](../agent/src/session.ts)、[agent/src/tools.ts](../agent/src/tools.ts)、[tutor_settings.py](../backend/app/tutor_settings.py)）：
  - `createProviderRuntime` 按服务端传入的 `providerConfig` 动态写入 `models.json`（`api: "openai-completions"`），保持 `allowModelNetwork: false`；自定义 `baseUrl` 仅允许远端 `https://`（拦截私网/链路本地/云元数据地址及重定向 SSRF）或本机回环 `http://127.0.0.1` / `http://localhost`（用于 Ollama / LM Studio / vLLM）。
  - `DefaultResourceLoader` 显式禁用环境扩展、环境 Skills、上下文文件、主题与提示模板（`noExtensions/noSkills/noContextFiles/noThemes/noPromptTemplates: true`）。
  - 真实模式默认只读，零自动写盘；编课助手使用独立会话且工具集为空，离线演示模式禁止生成/采纳示例假题。
- **唯一磁盘写路径与受控检查**（[workspaces.py](../backend/app/workspaces.py)、[exercise_runner.py](../backend/app/exercise_runner.py)）：
  - 本机目录须为固定 NTFS 盘上的普通目录（拒绝重解析点与硬链接），操作期间用 `CreateFileW` 句柄锁定祖先目录；写入全部经临时文件 `fsync` + 原子替换，并前后校验文件身份与 SHA-256。
  - 自编 Python 题在当前页面按课程、版本、章节与测试脚本 SHA-256 记住确认。后端在执行前核验确认、版本与脚本摘要。练习测试与页面自测将本次代码写入临时目录，在 Windows Job Object（`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`）下执行（5 s 超时、4 KiB 输出上限）。
- **HTTP、前端请求与会话边界**（[security.py](../backend/app/security.py)、[serve.py](../backend/serve.py)、[api.ts](../frontend/src/api.ts)、[hashRoute.ts](../frontend/src/hashRoute.ts)、[main.tsx](../frontend/src/main.tsx)）：
  - 校验 `Host`（仅 `127.0.0.1:8765`，`DEVLEARN_DEV_PROXY=1` 时增加 `127.0.0.1:5173`）与 `Origin`；配对码为 16 字符 URL-safe 随机串（5 分钟有效、最多 5 次尝试、兑换即失效）；鉴权采用 `HttpOnly; SameSite=Strict; Path=/api` Cookie + 写请求 `X-CSRF-Token`，并下发 CSP、`nosniff`、`no-referrer`、`no-store`。
  - 交互终端启动（或显式 `--open`）自动打开 `http://127.0.0.1:8765/#pair=<code>`；`#pair=` 位于浏览器本地 URL fragment，不随 HTTP 请求发送也不入服务端日志；[main.tsx](../frontend/src/main.tsx) 通过 `extractAutoPairCode()` 提取后在任何网络请求前立即以 `history.replaceState` 擦除地址栏片段，仅在未鉴权（`403`）时单次兑换，失败则零重试回落至手动配对表单并保持正常 `#/zone/...` 业务路由不受干扰。
  - 前端 `api()` 统一配备 `AbortController` 超时保护（默认 `15s`，项目读码同步与模型连通探测 `35s`）、非 JSON HTML 响应保护及中文错误格式化 `errorMessage()`；会话失效返回 `403` 时在顶部展示保留当前页面的 `.session-notice` 保稿条。

## 5. 前端视图与主题边界

- **主要视图模块**：
  - 入口与会话恢复：[frontend/src/main.tsx](../frontend/src/main.tsx)（连接检测、`#pair=` 一次性免复制自动配对与即时片段擦除、服务不可达重试、手动配对兜底、会话失效保稿条）。
  - 单源视图路由与工作台：[frontend/src/hashRoute.ts](../frontend/src/hashRoute.ts)（零 React 纯函数路由解析/格式化/等价判定与 `#pair=` 提取）、[frontend/src/useHashRoute.ts](../frontend/src/useHashRoute.ts)（监听 `popstate`/`hashchange` 的零依赖单源视图 Hook）与 [frontend/src/Workspace.tsx](../frontend/src/Workspace.tsx)（以 `useHashRoute()` 为唯一视图真相协调课程/图谱/微课/内容/编课视图、多专区切换、三栏可拖拽布局、绑定/差异/进度协调；核心子模块含 [AppHeader.tsx](../frontend/src/AppHeader.tsx)、[LessonPane.tsx](../frontend/src/LessonPane.tsx)、[LessonReading.tsx](../frontend/src/LessonReading.tsx)、[NodeStudy.tsx](../frontend/src/NodeStudy.tsx)、[ResourceLinks.tsx](../frontend/src/ResourceLinks.tsx)、[ExercisePanel.tsx](../frontend/src/ExercisePanel.tsx)、[Editor.tsx](../frontend/src/Editor.tsx)、[BindingDialog.tsx](../frontend/src/BindingDialog.tsx)、[ZoneBundleExportDialog.tsx](../frontend/src/ZoneBundleExportDialog.tsx)）。
  - 连续会话学习导师与设置：[frontend/src/Tutor.tsx](../frontend/src/Tutor.tsx)、[TutorThread.tsx](../frontend/src/TutorThread.tsx)（多轮对话流、上下文压缩条、`@` 引用选择器、一键沉淀至知识点笔记、离线演示提示条）、[TutorSettingsDialog.tsx](../frontend/src/TutorSettingsDialog.tsx)（OpenAI / DeepSeek / Ollama / DoCode / 自定义端点配置、连通测试与清空对话缓存）。
  - 多专区知识图谱与编辑：[frontend/src/Graph.tsx](../frontend/src/Graph.tsx)、[GraphEditor.tsx](../frontend/src/GraphEditor.tsx)（Cytoscape 宽屏画布、拖拽坐标本地持久化、自定义节点/关系编辑、搜索筛选、个人标签抽屉、双向跳转微课与课程）。
  - 课程与内容管理：[frontend/src/LocalContent.tsx](../frontend/src/LocalContent.tsx)（课程与草稿列表、知识包、本机目录导入预览）。
  - 自编排阅读课与试学：[frontend/src/Author.tsx](../frontend/src/Author.tsx)、[AuthorAssistant.tsx](../frontend/src/AuthorAssistant.tsx)、[AuthorPresentation.tsx](../frontend/src/AuthorPresentation.tsx)。
- **全站视觉边界**（[style.css](../frontend/src/style.css)、[author.css](../frontend/src/author.css)、[Editor.tsx](../frontend/src/Editor.tsx)、[Graph.tsx](../frontend/src/Graph.tsx)）：
  - 遵循已安装技能 `frontend-design`（`~/.gemini/config/skills/frontend-design/SKILL.md`）与 [D-06](DECISIONS.md#d-06全站统一浅色暖纸白与工程深青绿主题覆盖总指导书-91-深色默认)，全站统一为浅色暖纸白 + 工程深青绿主题（`color-scheme: light`，画布 `#faf9f7`、表面 `#ffffff`、辅栏 `#f3f2ee`、正文 `#18181b`、工程深青绿 `#0f766e` / `#115e59` / `#e6f4f1`），使用纯手写 CSS Token 与 `@layer base` 轻量 Reset（已移除闲置 Tailwind 依赖），遵守 `prefers-reduced-motion` 与清晰焦点环。
  - **唯一深色保留区**：仅 Monaco 代码编辑与 Diff 工具区（外层 `.code-surface` 含 `#1c2331` 文件顶栏与 `#141923` `devlearn` `vs-dark` 编辑器及深色 Ctrl+F 查找条）维持深色；全局表单控件样式通过 `:not(:where(.code-editor *))` 隔离。

## 6. 模块演进护栏

经 P9–P17 迭代沉淀后，当前仓库中 500+ 行核心关注文件如下（按 `P17-B` 当前代码实测统计，不含自动生成的 `schema.d.ts`）：

| 文件 | 当前行数 | 主要职责 |
|---|---|---|
| [frontend/src/style.css](../frontend/src/style.css) | 5562 | 全站 `@layer base` 重置、CSS Token、三栏工作台、宽屏图谱浮层、微课、导师、弹窗与响应式样式 |
| [frontend/src/Workspace.tsx](../frontend/src/Workspace.tsx) | 2037 | 多专区学习工作台主容器（基于 `useHashRoute()` 单源视图路由）、绑定/差异/进度协调 |
| [backend/app/zone_bundles.py](../backend/app/zone_bundles.py) | 1596 | 开放学习专区包导出打包、导入安全校验、冲突策略与事务入库 |
| [frontend/src/LessonPane.tsx](../frontend/src/LessonPane.tsx) | 1419 | 课程中栏阅读、代码/Diff/测试 Tab 编排与页面 Python 代码自测 |
| [backend/app/runs.py](../backend/app/runs.py) | 1361 | 单任务槽、动态上下文预算、`@` 引用解析、优雅超时取消与 SSE 流式分发 |
| [frontend/src/Author.tsx](../frontend/src/Author.tsx) | 1286 | 编课目录、章节编辑、试学、原地再发布与助手编排 |
| [frontend/src/Graph.tsx](../frontend/src/Graph.tsx) | 1278 | Cytoscape 宽屏画布、拖拽布局、悬浮关系详情、专区操作菜单与个人标签抽屉 |
| [frontend/src/Tutor.tsx](../frontend/src/Tutor.tsx) | 1129 | 伴读导师状态机、连续会话流、模式/风格切换与 `@` 引用选择器 |
| [agent/src/session.ts](../agent/src/session.ts) | 949 | Pi SDK 1.6.0 可插拔 `ModelRuntime`、动态上下文注入、自动压缩与离线模拟 |
| [frontend/src/TutorThread.tsx](../frontend/src/TutorThread.tsx) | 931 | 导师对话线程渲染、上下文指示条、调用详情折叠与一键沉淀至知识点笔记 |
| [frontend/src/author.css](../frontend/src/author.css) | 917 | 编课与试学专用排版与表单样式 |
| [frontend/src/ResourceLinks.tsx](../frontend/src/ResourceLinks.tsx) | 707 | 参考资源条、项目读码交互面板与紧凑路径脱敏展示 |
| [frontend/src/LocalContent.tsx](../frontend/src/LocalContent.tsx) | 642 | 课程与内容管理页、专区列表、专区包导入与本机内容包导入预览 |
| [backend/app/tutor_settings.py](../backend/app/tutor_settings.py) | 624 | 可插拔服务商预设、防 SSRF 校验、独立凭据读写与连通性探测 |
| [backend/app/project_sources.py](../backend/app/project_sources.py) | 598 | GitHub 与本机只读项目读码精选、敏感文件过滤与目录索引 |
| [backend/app/workspaces.py](../backend/app/workspaces.py) | 586 | NTFS 路径校验、绑定、文件读写、预览、落盘与恢复 |
| [backend/app/zones.py](../backend/app/zones.py) | 585 | 多知识学习专区 CRUD、图谱增量编辑与课程归属管理 |
| [backend/app/author.py](../backend/app/author.py) | 573 | 自编排阅读课草稿 CRUD、乐观修订锁、原地再发布与编课助手任务 |
| [frontend/src/GraphEditor.tsx](../frontend/src/GraphEditor.tsx) | 569 | 知识图谱可视化节点/关系增删改抽屉与内置专区增量编辑锁定 |
| [backend/app/knowledge.py](../backend/app/knowledge.py) | 535 | 知识图谱结构校验、加载合并与个人标签管理 |
| [backend/app/storage.py](../backend/app/storage.py) | 542 | SQLite WAL 初始化、显式逐级迁移（v14）、知识点已学持久化、会话历史查询与保留裁剪 |

**演进原则**：遵循“业务驱动、增量抽离、不做无需求的机械重写”原则——P9–P17 已按独立职责陆续抽离出 `hashRoute.ts`、`useHashRoute.ts`、`AppHeader.tsx`、`LessonPane.tsx`、`NodeStudy.tsx`、`ResourceLinks.tsx`、`TutorThread.tsx`、`TutorSettingsDialog.tsx`、`BindingDialog.tsx`、`GraphEditor.tsx`、`ZoneBundleExportDialog.tsx`、`zones.py`、`zone_bundles.py`、`knowledge_notes.py`、`project_sources.py` 等子模块；后续在 `style.css`、`Workspace.tsx`、`runs.py` 新增成块独立功能时，继续优先下沉到独立子模块或专用样式文件，避免单文件耦合失控。
