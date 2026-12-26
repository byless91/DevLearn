# DevLearn 架构现状

> 本文档已更新至 **P42**（SQLite `v15`，`guided-hints 1.1.0`，个人知识库闭环：记忆卡片 `memory_cards` + 零 Trigger 中文 bigram FTS5 `knowledge_fts` + 图谱一跳与 FTS5 候选统一排序 + 个人 Wiki Diff 整理 + 压缩工作记忆卡与手动「整理一下」）。设计取舍与有效约束见 [有效决策](DECISIONS.md)，多 Agent 协作流程见 [AGENTS.md](../AGENTS.md)。

## 1. 运行时进程拓扑

DevLearn 是面向 Windows 优先的个人 Local Web 单仓库应用，采用“单 HTTP 入口 + 单常驻 Harness Worker”拓扑：

```text
任意现代桌面浏览器（Chrome / Edge / Firefox 等，React 19.3 + Vite 8.3，纯手写 CSS Token 体系，无 Tailwind 依赖）
   │  HTTP + SSE (/api/*) + 原生 Hash URL 单源视图同步 (#/zone/..., #/author/...)
   │  开发模式: http://127.0.0.1:5173 (Vite 仅校验 Host 后代理 /api → 8765)
   │  生产模式: http://127.0.0.1:8765 (FastAPI 静态托管 frontend/dist)
   ▼
FastAPI / Uvicorn (backend/serve.py → backend/app/main.py)
   │  • 独占全部业务 HTTP 入口、安全中间件、SQLite WAL 写入、DPAPI 独立凭据与磁盘文件写路径
   │  • 练习检查：临时目录 + Windows Job Object 受控子进程 (exercise_runner.py)
   │  • 进程内存态：项目读码暂存预览 (PendingRead, ≤4 项 / 120s TTL)、页面测试通过态 (page_passes / transfer_issued)
   │
   │  stdin/stdout JSONL (v=1, 单帧上限 256 KiB, 无额外 Node HTTP 服务)
   ▼
单常驻 Node 24 Worker (agent/dist/index.js)
   │  • 封装固定版本 @earendil-works/pi-coding-agent@1.6.0
   │  • 默认离线演示；切至真实模型时经可插拔 OpenAI 兼容端点调用（OpenAI / DeepSeek / Ollama / DoCode / 自定义）
   │  • 动态上下文注入 (before_agent_start) + 学习向 6 段压缩摘要 (session_before_compact)
```

- **正式启动与绿色便携分发**：[backend/serve.py](../backend/serve.py)（及双击入口 [DevLearn.cmd](../DevLearn.cmd)、PowerShell 封装 [scripts/start.ps1](../scripts/start.ps1) 支持 `-CheckOnly` 与 `-Setup`）先检查 `frontend/dist/index.html`、`agent/dist/index.js` 和 Node.js（[bridge.py](../backend/app/bridge.py) `find_node()` 优先命中包内 `runtime/node/node.exe`，缺失时回落系统 PATH），以 `SO_EXCLUSIVEADDRUSE` 独占绑定 `127.0.0.1:8765` 后启动单进程 Uvicorn（`workers=1`，`timeout_graceful_shutdown=3`）。交互终端启动或传入 `--open`（未传 `--no-browser` / `DEVLEARN_NO_BROWSER=1`）时，端口就绪后自动在系统默认浏览器打开 `http://127.0.0.1:8765/#pair=<16位配对码>`。[scripts/package_portable.ps1](../scripts/package_portable.ps1) 与 [.github/workflows/release.yml](../.github/workflows/release.yml) 负责打包带独立 Python 3.13、单文件 `node.exe`、前端静态产物与自包含 `agent` 生产依赖的 `DevLearn-<version>-win-x64.zip` 及 `.sha256`。
- **静态托管与 API 隔离**：[backend/app/main.py](../backend/app/main.py) 禁用 `/docs`、`/redoc`、`/openapi.json`；存在 `frontend/dist` 时在 `/` 挂载 `StaticFiles(..., html=True)`。
- **契约与离线 CI**：由 [scripts/export_api.py](../scripts/export_api.py) 导出 `frontend/openapi.json`，由 `openapi-typescript` 校验/生成 [frontend/src/schema.d.ts](../frontend/src/schema.d.ts)；[.github/workflows/ci.yml](../.github/workflows/ci.yml) 在 `windows-latest` 执行纯离线 `ruff`、`eslint`、结构阈值门禁（[check_structure.py](../scripts/check_structure.py)）、契约校验、构建、Node 单测、离线教学评测与 `pytest` 回归。

---

### 可选的本地只读 MCP 进程

外部客户端按需通过 stdio 启动 [devlearn_mcp.py](../mcp/devlearn_mcp.py)，独立于 HTTP 服务和 Worker。它与导师共用纯标准库 [knowledge_search.py](../backend/app/knowledge_search.py) 的分词、FTS5 候选和图谱遍历逻辑。每次工具调用以只读事务查询 v15 学习库，无数据库时读取内置内容。四项工具和授权边界见 [MCP 使用说明](../mcp/README.md)。课程 ZIP 仍由创课 Skill 另行生成，经原有专区包预览与确认接口导入。

## 2. 后端 API 路由分区（与源码同步）

| 模块 | 路由前缀 / 实际端点 | 职责 |
|---|---|---|
| [main.py](../backend/app/main.py) | `POST /api/pair`、`GET /api/health`、`GET /api/knowledge/graph`、`GET/POST /api/knowledge/tags`、`GET /api/history`、`POST /api/sessions/reset`、`POST /api/sessions/clear`、`POST /api/sessions/compact`、`POST /api/maintenance/backup`、`GET /api/projects/{project}`、`POST /api/exercises/run`、`POST /api/workspaces/{workspace}/tests/preview`、`GET /api/workspaces/{workspace}/tests/{step}`、`POST /api/progress` | 配对鉴权与健康检查、图谱与标签（含关联章节完成态）、多场景会话历史/重置/清空/手动压缩整理、独立个人 `.db` 备份导出、课程加载、内置 `Mini Agent` 页面检查（更新 `page_passes`）、磁盘测试预览与进度更新 |
| [memory.py](../backend/app/memory.py) · [retrieval.py](../backend/app/retrieval.py) | `/api/memory`：`GET/POST /cards`、`PUT/DELETE /cards/{card_id}`、`GET /overview`、`POST /wiki/{pack_id}/{node_id}/synthesize`、`GET /wiki/{pack_id}/{node_id}/tasks/{run_id}` | SQLite `v14→v15` 迁移、纯标准库中文 bigram 分词与零 Trigger FTS5 同步/自愈、全仓删区/删节点/删课无损解绑钩子、记忆卡片 CRUD 与总览、图谱一跳与 FTS5 混合检索（≤1,800 字，自动跳过 `legacy=1` 与 `archived`/`resolved`）及 4 段个人 Wiki 合成预览任务 |
| [runs.py](../backend/app/runs.py) · [context.py](../backend/app/context.py) | `/api/runs`：`POST ""`、`GET /{run_id}`、`POST /{run_id}/cancel`、`POST /{run_id}/approval`、`GET /{run_id}/events` | 单任务槽调度（课程/知识点/图谱/检查/编课/手动压缩共享）、由 `context.py` 承担纯只读动态上下文预算裁剪（含 `personalKnowledgeContext`）/`@` 引用解析/`learnerContext`/受控 `exerciseContext` 组装、`usePersonalKnowledge` 隔离开关与 `knowledgeHits`/`compactionSummary` 透明回传、内置 `Mini Agent` 逐级引导与迁移题校验、通用轻量题卡静态点评 `self_test_review` 与知识点隔离自检 `node_check_*`、普通问答下发 `expressionStyle`、优雅超时取消、幂等提交键与 SSE 分发 |
| [workspaces.py](../backend/app/workspaces.py) | `/api/workspaces`：`GET ""`、`POST /folder-picker`、`POST /preview`、`POST /confirm`、`GET /{workspace}/file`、`POST /{workspace}/unbind`、`POST /{workspace}/save/preview`、`POST /{workspace}/undo/preview`、`GET /{workspace}/changes/{change_id}`、`GET /{workspace}/recovery`、`POST /{workspace}/commit` | NTFS 目录校验与绑定、Windows 文件夹选择器、文件读写/哈希核对、保存/Assist/撤销预览、统一原子落盘与中断恢复 |
| [packs.py](../backend/app/packs.py) | `/api/packs`：`GET ""`、`POST /preview`、`POST /confirm`、`POST /cancel`、`POST /{pack_id}/remove` | 已安装包列表、本机目录导入预览/确认/取消与已安装只读包移除 |
| [zones.py](../backend/app/zones.py) | `/api/zones`：`GET/POST ""`、`PUT /{zone_id}`、`POST /{zone_id}/remove`、`POST /{zone_id}/ai/extract`、`GET /{zone_id}/ai/tasks/{run_id}` | 多学习专区管理、自定义图谱节点与关系编辑、课程跨专区归属、级联删除与专区 AI 图谱骨架提取 |
| [zone_bundles.py](../backend/app/zone_bundles.py) | `/api/zones/{zone_id}/bundle`（`GET /summary`、`POST /export` 下载）与 `/api/zones/bundles`（`POST /preview/zip`、`POST /preview/github`、`POST /confirm`、`POST /cancel`） | 开放学习专区包（`.zip` / 公开 GitHub URL）打包导出、防 Zip-Bomb 与结构校验、冲突策略（升级/副本）与单事务导入 |
| [knowledge_notes.py](../backend/app/knowledge_notes.py) | `/api/knowledge/nodes/{pack_id}/{node_id}`：`GET/PUT/DELETE ""`、`POST /append`、`POST /mastery`、`GET /digest`、`POST /digest/preview`、`POST /digest/cancel`、`POST /digest/apply`、`DELETE /digest`、`POST /ai/draft-material`、`GET /ai/tasks/{run_id}` | 可分享教材（`knowledge_materials`）与私人笔记（`knowledge_notes`）分区读写、导师摘记追加、已学标记切换、节点级两阶段项目读码保护与基于关联章节/材料的 AI 微课起草 |
| [project_sources.py](../backend/app/project_sources.py) | `/api/projects/{project}/digest`：`GET ""`、`POST /preview`、`POST /cancel`、`POST /apply`、`DELETE ""` | 课程级外部 GitHub / 本机只读项目核心源码精选（≤12 文件 / 64 KiB、敏感文件过滤）与静态 HTTPS 参考文档直读（SSRF 校验 + `html.parser` 正文提取 ≤32 KiB），统一走两阶段预览确认替换 |
| [tutor_settings.py](../backend/app/tutor_settings.py) | `/api/settings/tutor`：`GET ""`、`POST ""`、`POST /legacy`、`POST /test`、`POST /ollama-probe` | 可插拔 OpenAI 兼容服务商偏好（含 `expressionStyle` 三档表达偏好：`plain` / `concise` / `deep`）、防 SSRF 校验、内存/DPAPI 独立凭据管理、旧明文迁移/清除、可选模型单价、`/models` 连通性检查与手动本机 Ollama 探测 |
| [author.py](../backend/app/author.py) | `/api/author/drafts`：`GET/POST ""`、`GET/POST /{draft_id}`、`POST /{draft_id}/copy`、`POST /{draft_id}/delete`、`POST /{draft_id}/publication`、`POST /{draft_id}/publish`、`POST /{draft_id}/tasks`、`GET /{draft_id}/tasks/{run_id}` | 自编排阅读课草稿 CRUD（含 `POST ""` 多章原子初始化与通用轻量 Markdown 题卡）、乐观修订锁、原地再发布与进度迁移、编课自由问答（`chat`，支持默认勾选附带当前正在编辑的实时章节/题卡/选区上下文及 6,000 字裁剪）与章节 AI 补目标/知识点关联（`chapter_assist`） |

---

## 3. 数据存储与恢复语义

运行数据默认保存在 `%USERPROFILE%\.devlearn`（可通过 `DEVLEARN_DATA_DIR` 覆盖），四类数据职责分离：

### 3.1 SQLite `learning.db`（`PRAGMA journal_mode = WAL`，`PRAGMA busy_timeout = 5000`，`PRAGMA user_version = 15`）

由 [backend/app/storage.py](../backend/app/storage.py) 与 [backend/app/memory.py](../backend/app/memory.py) 独占初始化与显式逐级迁移（支持 `v0–v14 → v15`，拒绝 `> 15` 未来版本），共 **15 张业务主表 + 1 张零 Trigger 可重建 FTS5 派生虚表**与 4 个辅助索引（`idx_runs_scope_epoch`、`idx_runs_workspace_step`、`idx_memory_cards_node`、`idx_memory_cards_kind_status`）：

| 表名 | 关键字段 | 职责 |
|---|---|---|
| `runs` | `id`, `request_key UNIQUE`, `signature`, `workspace`, `step`, `view` | 任务快照、幂等提交键与历史回复查询；启动时按保留上限（全局最近 500 + 每 `scope` 最近 30，绝不清理活跃任务与 `file_changes` 关联项）温和裁剪 |
| `progress` | `PRIMARY KEY (workspace, step)`, `status` | 章节学习进度（`learning` / `completed`）。`POST /api/progress` 省略 `completed` 时沿用标记完成，传 `false` 时在同一课程版本及练习目录改回 `learning`。导师结束仅以 `DO NOTHING` 补写首次学习记录。 |
| `bindings` | `id`, `root`, `identity UNIQUE`, `writable` | 本机练习目录绑定记录及 NTFS 卷/索引身份标识 |
| `file_changes` | `id`, `workspace`, `kind`, `before_hash`, `after_hash`, `previous BLOB`, `state` | 磁盘写入审计、单步撤销快照及中断恢复状态 |
| `installed_packs` | `id`, `kind`, `version`, `digest`, `info`, `snapshot` | 导入或作者发布的只读项目包/知识包快照（内置包直接读取仓库 `content/`） |
| `tutor_preferences` | `id CHECK(id=1)`, `value` | 单行本机导师偏好（服务商、Base URL、模型名、窗口大小、分级提示 Skill 开关与三档表达偏好 `expressionStyle`，不含密钥） |
| `knowledge_tags` | `PRIMARY KEY (name, pack_id, pack_version, node_id)` | 跨知识包的个人节点标签 |
| `course_drafts` | `id`, `revision`, `document`, `published_id` | 自编排阅读课草稿、乐观修订锁与发布课程 ID 绑定 |
| `custom_zones` | `id`, `revision`, `document` | 用户自建学习专区图谱与节点/关系定义 |
| `project_digests` | `scope PRIMARY KEY`, `source_type`, `source_ref`, `manifest`, `payload` | 课程或知识点关联的外部 GitHub / 本机只读项目或静态参考文档摘要缓存 |
| `knowledge_notes` | `PRIMARY KEY (pack_id, node_id)`, `markdown`, `resources`, `updated_at`, `legacy` | 私人笔记、导师摘记、个人链接及旧库混合内容（专区包永不导出，非历史笔记默认可参与普通提问的个人知识检索） |
| `knowledge_materials` | `PRIMARY KEY (pack_id, node_id)`, `markdown`, `resources`, `updated_at` | 可编辑、复制与确认导入/分享的教材正文及链接（直接提问与 `@` 引用默认来源） |
| `node_mastery` | `PRIMARY KEY (pack_id, node_id)`, `mastered_at` | 知识点微课手动「已学」状态（独立于标签，导出自动排除，删除专区/节点级联清理） |
| `tutor_sessions` | `scope PRIMARY KEY`, `epoch`, `updated_at` | 课程 / 知识点 / 图谱连续对话会话代际号，支持独立“新对话”重置 |
| `memory_cards` | `id PRIMARY KEY`, `pack_id`, `node_id`, `course_id`, `step_id`, `kind`, `title`, `content`, `status`, `source`, `created_at`, `updated_at` | 原子级个人记忆卡片（`misconception` / `insight` / `qa` / `preference`；`active` / `resolved` / `archived`），自动纳入个人备份、导出专区包永久排除、删区/删节点/删课无损解绑 |
| `knowledge_fts`（FTS5 虚表） | `doc_key`, `kind`, `pack_id`, `node_id`, `title_tokens`, `body_tokens` | 零 Trigger 可随时重建的中英文 bigram 派生全文索引，由 Python 写事务显式同步并在启动时自愈校验 |

图谱与知识点页复用关联章节的 `completed` 证据，由后端按当前课程版本与有效练习目录汇总。节点已有手动标记则显示「已学」，其余节点按关联章节是否至少完成一章显示「已接触」或「尚未学习」。

### 3.2 独立凭据、个人备份、中断恢复与脱敏日志

- **个人备份与恢复**：[maintenance.py](../backend/app/maintenance.py) 用 SQLite 生成独立快照（支持 `v13` / `v14` / `v15`，强制校验零 Trigger/View 及 `memory_cards` / `knowledge_fts` 结构）。受 Cookie + CSRF 保护的 `POST /api/maintenance/backup` 在线程内用独立连接生成快照，期间允许健康检查和 SSE 继续，重复请求返回 409。下载完成、失败或取消后清理暂存（`Cache-Control: no-store`）。CLI `--backup` 可在线执行，`--restore --into <空目录>` 仅用于离线恢复，拒绝活动日志源文件，原绑定降为只读并清除撤销记录。
- **独立密钥存储**：默认仅驻留服务端内存；用户选择持久化时以 Windows 当前账户 DPAPI 加密写入 `<DATA_DIR>/provider-credentials.json`（旧明文须逐项确认原地址后迁移或清除）。
- **中断恢复**：启动初始化 `History` 时将遗留活跃任务置为 `failed`（`service_interrupted`）；读取绑定文件前 `Workspaces.reconcile()` 核对 `pending` 写记录与磁盘 SHA-256。
- **脱敏运行日志**：终态记录追加写入 `runs.jsonl`（超 `1 MiB` 轮转 `runs.previous.jsonl`），仅记项目/步骤/模式/状态/服务商/模型/耗时/用量、整型 `knowledgeHitCount` 与白名单原因码（含 `compaction_extension_failed` / `compaction_aborted` / `offline_mode` / `too_short`），绝不写正文、源码、密钥、提问文本、`knowledgeHits` 内容或 `compactionSummary`。
- **Pi Session 目录分离与清理**：保存于 `<DATA_DIR>/worker/sessions/<sha256>/`，目录名按 `[scope, epoch, skillVersion]`（无 Skill 时 `[scope, epoch]`）哈希并附 `scope.json` 标记；启动与删区时 `cleanup_pi_sessions()` 静默清理孤儿与超 30 天过期旧代际目录。

---

## 4. Agent Harness、教学上下文与安全边界

- **运行恢复与指标**。Pi 会话最多退避重试两次，关闭 Provider 层额外重试。Worker 通过 `retry` 事件通知页面。首次文本输出后断流，保留已生成内容并交给用户重试。前端 [TutorResilience.tsx](../frontend/src/TutorResilience.tsx) 只暂存一条待发消息，等待旧任务终态后再核对上下文与服务商。已有 `runId` 关联 `State.metrics` 和轮转日志，记录上下文准备、检索耗时、候选和实际附带条数、是否裁剪、重试次数与可选估算费用。检索耗时包含在上下文准备中。
- **单任务槽与协议护栏**（[bridge.py](../backend/app/bridge.py)、[runs.py](../backend/app/runs.py)、[agent/src/index.ts](../agent/src/index.ts)）：
  - 启动仅传递最小系统环境变量白名单、`PI_OFFLINE=1`、`PI_CODING_AGENT_DIR`；密钥仅随单次 JSONL `runtimeKey` 传入。
  - 强校验 `{"v": 1, "type": "ready", "sdk": "1.6.0"}`（15 s 超时）；单帧上限 `262144` 字节；任务总超时 150 s（先发 `cancel` 宽限 5 s 保持 Worker 常驻）；单次回答上限 512 KiB、SSE 缓冲上限 256 条 / 1 MiB。
  - 版本握手从包元数据读取。离线导师与确认反馈无需加载 Pi SDK；导师、编课与评测使用模型时按需加载 SDK。
- **检索与来源**。最多固定两条生效学习约束。图谱与跨课 FTS5 候选按相关性、误区类型与图谱距离统一去重排序，合计最多六条。后端以 UTF-16 长度核算动态预算，预留标签开销，按条装配，`knowledgeHits` 只记录实际附带的来源。
- **动态伴读上下文、混合 RAG、学习向压缩与教学策略**（[agent/src/session.ts](../agent/src/session.ts)、[agent/src/session-runtime.ts](../agent/src/session-runtime.ts)、[agent/src/memory-prompts.ts](../agent/src/memory-prompts.ts)、[coaching.json](../content/project-packs/mini-agent/coaching.json)、[SKILL.md](../content/skills/guided-hints/SKILL.md)）：
  - `session-runtime.ts` 统一封装三套受控会话生命周期（`withManagedSession`）、事件观察器（`observeRun`）与防 SSRF Provider Runtime 传输护栏；`memory-prompts.ts` 独立承载 `<personal_knowledge_context>` 安全策略、`personal_wiki` 合成提示与 `compactOnly` 手动压缩；内置 `Mini Agent` 5 步辅导线索与迁移题外置为纯数据文件 `content/project-packs/mini-agent/coaching.json`。
  - 通过 Pi `before_agent_start` 动态投影每轮系统提示（不污染跨轮 `.jsonl` 历史），总预算 ≤ 8000 字符，按优先级 `referenced → learner → code → test → exercise → lesson / node / graph → personal_knowledge(≤1800) → project` 裁剪。
  - 课程和知识点共用项目上下文投影，从已确认文件重建索引，模型侧使用「本机项目」。完整路径仅随 API 视图显示给本机用户。默认索引不含正文，显式全文和单项引用按用户确认范围构造。
  - `learnerContext`（≤ 400 字）汇总只读 `progress`、`node_mastery` 与前端附带的非过期 `PracticeState`，不泄露 `<learner_state>` 原文；取消测试附带时自动排除 `practiceState`，不同失败用例不串用 `failedLabel`/`streak`。
  - 教学会话（`createTeachingSession`，不含 `createAuthorSession`）注册 Pi 1.6.0 `session_before_compact`，在 75% 窗口阈值通过 6 段学习模板（已理解概念 / 误解与卡点 / 提示进度 / 学习者思路 / 引用资料 / 下一步待验证）生成摘要，异常安全回退并记白名单原因码。
  - `guided-hints` Skill 保持 `1.1.0`（≤ 4096 字节）及原有 Pi 会话键不变，覆盖通用、排错、读代码（含静默忽略注入注释）、概念关系与迁移题追问；配合 `coachAction`（`diagnose` / `locate` / `example` / `suggest` / `transfer` / `transfer_answer` / `explain` 服务内置 `Mini Agent`，`self_test_review` 服务全站通用轻量 Markdown 题卡并严守“静态判断不等于代码实际运行验证”诚实边界）。
  - 普通教学问答（含 `guided` / `direct` 及关闭 Skill 场景）在 `buildDynamicSystemPrompt` 中将统一的窄侧栏表达规范与所选 `expressionStyle`（`plain` / `concise` / `deep`）后置注入于动态上下文 `dynamic.text` 之后，并明确任务专项规则（防泄题、迁移题、轻量题卡静态点评与安全边界）优先级严格高于表达偏好；保存 `expressionStyle` 不切会话代次，下轮即生效且不影响 `teachingStyle`、自检或编课会话。
  - 知识点自检（`node_check_ask` / `node_check_answer` / `node_check_explain`）通过独立只读空工具内存会话（`createSelfCheckSession`）执行，仅取当前已保存教材（`materialDigest` 绑定防过期），严格隔离私人笔记、项目读码、引用、选区、历史普通对话与 `learnerContext`；同题「再答一次」仅附带该题最近 1 轮作答与反馈，不打分、不改进度或已学标记。
- **工具收敛与安全执行**（[agent/src/tools.ts](../agent/src/tools.ts)、[workspaces.py](../backend/app/workspaces.py)、[exercise_runner.py](../backend/app/exercise_runner.py)）：
  - `DefaultResourceLoader` 禁用所有环境扩展、Skills、上下文文件与模板；`ModelRuntime` 始终 `allowModelNetwork: false`。
  - 模型探测和实际请求均直连经过校验的地址，保留原 Host 和 TLS 主机校验，拒绝重定向与混合地址结果。Worker 复用固定 SDK 随带的 HTTP 客户端，为单次 Runtime 安装独立传输。参考文档的每一跳独立校验并锁定地址。
  - 冗余 `current_lesson` 已移除（`contracts.py` 保留历史反序列化兼容）；非磁盘内置练习保留 `exercise_feedback` 授权往返，磁盘/编课/图谱会话工具集为空，真实模式零自动写盘。
  - 内置 `Mini Agent` 页面检查与磁盘测试在临时目录及 Windows Job Object 下执行，限时 5 秒、输出上限 4 KiB（受控并发，仍以当前 Windows 用户权限运行）。自编课与外部包统一采用静态轻量 Markdown 题卡，不再在服务端执行外部自定义 Python 测试脚本。

---

## 5. 前端视图与视觉边界

- **核心模块**：
  - 入口与配对恢复：[main.tsx](../frontend/src/main.tsx)（`#pair=` 即时片段擦除自动配对、手动配对兜底、`.session-notice` 保稿条）。
  - 单源路由与工作台：[hashRoute.ts](../frontend/src/hashRoute.ts)、[useHashRoute.ts](../frontend/src/useHashRoute.ts)、[Workspace.tsx](../frontend/src/Workspace.tsx)（含左右栏一键折叠、`devlearn.layout` 持久化、`Alt+[` / `Alt+]` / `Alt+/` 快捷键、浏览器本地 `devlearn.lastPosition` 根路径续学与首次上手轻量引导条），协调 [AppHeader.tsx](../frontend/src/AppHeader.tsx)、[LessonPane.tsx](../frontend/src/LessonPane.tsx)、[LessonReading.tsx](../frontend/src/LessonReading.tsx)、[NodeStudy.tsx](../frontend/src/NodeStudy.tsx)（含真实学习记录证据条）、[ResourceLinks.tsx](../frontend/src/ResourceLinks.tsx)（两阶段读码预览卡、多文件按需勾选 + 三步引导 + 一键「引用提问」）、[ActionMenu.tsx](../frontend/src/ActionMenu.tsx)、[ExercisePanel.tsx](../frontend/src/ExercisePanel.tsx)、[Editor.tsx](../frontend/src/Editor.tsx)、[BindingDialog.tsx](../frontend/src/BindingDialog.tsx)、[ZoneBundleExportDialog.tsx](../frontend/src/ZoneBundleExportDialog.tsx)、[ZoneBundleImportPanel.tsx](../frontend/src/ZoneBundleImportPanel.tsx)。
  - 连续会话导师与设置：[Tutor.tsx](../frontend/src/Tutor.tsx)、[selfCheck.ts](../frontend/src/selfCheck.ts)（知识点自检状态恢复与退出保护）、[TutorThread.tsx](../frontend/src/TutorThread.tsx)（含逐条离线标记、首段前等待提示、划词存摘记、一键查看笔记与直接讲解快捷追问「换个说法」）、[TutorSettingsDialog.tsx](../frontend/src/TutorSettingsDialog.tsx)（含「表达偏好」三档选择）、[markdown.tsx](../frontend/src/markdown.tsx)（全站统一安全 Markdown 渲染、`remark-gfm` 表格横向滚动与 AST 级中文加粗边界修复）。
  - 个人知识库与记忆沉淀：[MemoryVault.tsx](../frontend/src/MemoryVault.tsx)（左侧主导航「我的知识库」`#/zone/:zoneId/memory`，FTS5 秒搜、筛选、卡片 CRUD 与个人 Wiki 列表）、[MemoryCardPopover.tsx](../frontend/src/MemoryCardPopover.tsx)（跨 4 入口复用的记忆卡片新建/编辑弹窗）、[PersonalWikiAssist.tsx](../frontend/src/PersonalWikiAssist.tsx)（知识点「我的笔记」关联卡片清单 +「AI 整理为个人 Wiki」行级 LCS Diff 确认写入）、[TutorMemoryStrip.tsx](../frontend/src/TutorMemoryStrip.tsx)（「结合我的知识库」开关、可折叠来源条与一键「标为已掌握」、可折叠「工作记忆卡」与转存入口）、[memory.css](../frontend/src/memory.css)。
  - 多专区图谱与编课：[Graph.tsx](../frontend/src/Graph.tsx)、[GraphEditor.tsx](../frontend/src/GraphEditor.tsx)、[GraphAiAssist.tsx](../frontend/src/GraphAiAssist.tsx)（AI 提取节点与关系）、[LocalContent.tsx](../frontend/src/LocalContent.tsx)、[markdownSplit.ts](../frontend/src/markdownSplit.ts) 与 [MarkdownImportDialog.tsx](../frontend/src/MarkdownImportDialog.tsx)（纯本地围栏感知 Markdown 拆章建课）、[Author.tsx](../frontend/src/Author.tsx)、[ChapterAiAssist.tsx](../frontend/src/ChapterAiAssist.tsx)（章节 AI 补目标与关联）、[NodeMaterialAiAssist.tsx](../frontend/src/NodeMaterialAiAssist.tsx)（知识点 AI 起草微课教材）、[AuthorAssistant.tsx](../frontend/src/AuthorAssistant.tsx)、[AuthorPresentation.tsx](../frontend/src/AuthorPresentation.tsx)。
- **视觉边界**：遵循 [D-06](DECISIONS.md#d-06全站统一浅色暖纸白与桌面端优先覆盖总指导书-91-深色默认)，全站纯手写 CSS Token（[style.css](../frontend/src/style.css)、[author.css](../frontend/src/author.css)），暖纸白浅色主题 + 深青绿主操作，**仅 Monaco 编辑/Diff 工具区保持深色**，支持 `prefers-reduced-motion`、键盘焦点与 125% 缩放。
- **阅读与内容管理**：知识点阅读宽度由工作台现有栏位状态决定，教材、笔记和资源工具共用阅读边界。课程与内容按四个本页任务切换；课程状态来自与入口同课程、版本及练习目录的已加载课程快照。管理列表复用现有包与课程接口，未知进度显示「进入课程」，不对每门课程单发请求。

---

## 6. 模块演进护栏与离线测试入口

### 6.1 演进原则
不维护易过时的手工文件行数表；由 [scripts/check_structure.py](../scripts/check_structure.py) 与 [tooling/structure_baseline.json](../tooling/structure_baseline.json) 提供自动化“只降不升”结构基线门禁，同时对新增 `.py` / `.ts` / `.tsx` 文件施加上限约束（总行数 ≤ 600、单函数 ≤ 150/200 行、单组件 `useState` ≤ 25 / `useEffect` ≤ 12）。新增独立能力时优先下沉到高内聚子模块或专用文件，避免无业务驱动的机械拆分。

### 6.2 标准离线测试与评测矩阵
所有自动化检查默认 100% 离线（禁止设置 `DEVLEARN_TEST_REAL` / `DEVLEARN_EVAL_LIVE`）：

| 层级 | 命令 | 覆盖范围 |
|---|---|---|
| 静态检查与结构护栏 | `backend\.venv\Scripts\ruff.exe check --config backend/pyproject.toml backend scripts test mcp skills/devlearn-creator/scripts/devlearn_pack.py`；`pnpm.cmd run lint`；`backend\.venv\Scripts\python.exe scripts/check_structure.py --check-ratchet HEAD` | Python `E/F/I` 规范、前端与 Worker ESLint（零 `any` / `@ts-ignore`）、热点文件与新文件结构阈值门禁 |
| 构建与契约 | `pnpm.cmd build`；`backend\.venv\Scripts\python.exe scripts/export_api.py`；`pnpm.cmd --filter devlearn-web exec openapi-typescript openapi.json -o src/schema.d.ts --check` | Worker `tsc`、前端 `tsc` + Vite 生产构建、OpenAPI 与 TS 类型一致性 |
| Node 单元与协议 | `node --test test/markdown.test.mjs test/markdown-split.test.mjs test/eval/eval.test.mjs test/hash-route.test.mjs test/session.test.mjs test/retry.test.mjs test/teaching-settings.test.mjs test/approval.test.mjs test/author-session.test.mjs test/dev-proxy.test.mjs` | Markdown 渲染与拆章、路由、Pi 会话、学习向压缩、工具策略、授权、编课/图谱/微课 AI 会话、代理与评测护栏 |
| 离线教学质量契约评测 | `node test/eval/run_eval.mjs --json-out test-results/eval-offline.json` | 20 条结构化场景（覆盖 Mini Agent 5 章、本机桩 4096 窗口 6 段压缩、轻量代码题卡静态点评诚实边界、阅读课自测点评、个人知识库防泄题优先级与动态注入不落盘 `.jsonl`）；真实模型评测须经用户授权并传 `--live --confirm-live` + `DEVLEARN_EVAL_LIVE=1` |
| 检索质量门禁 | `backend\.venv\Scripts\python.exe test/eval/run_rag_eval.py --check-gates` | 固定语料测 Recall@6、MRR、前置误区召回、无关误注入、来源一致和隔离红线。实际模型效果仍需单独授权抽检。 |
| 后端离线 `pytest` | `backend\.venv\Scripts\python.exe -m pytest -p no:cacheprovider test --ignore=test/test_launcher.py -q` | 全部后端 API、SQLite `v15` 迁移与 FTS5、备份恢复、混合 RAG、个人 Wiki 合成与手动压缩、凭据 DPAPI、读码保护、专区包、轻量题卡与旧包平滑降级 |
| 隔离端口 Edge 回归（**严格串行**） | 依次执行 `node test/author_browser.mjs frontend/dist` 加 `--p42-b`、`--p42-c`、`--p41`、`--p40`、`--p38`、`--p37-0`、`--p37-a`、`--p37-b`、`--p37-c`、`--p34-a`、`--p34-b`、`--p33`、`--p33-supplement`、`--p30`、`--p28`、`--p26`、`--p23`、`--p22`、`--visual`、`--workbench-visual`、`--p21-c --desktop`、`--p21-d` 及 `node test/course_browser.mjs frontend/dist` | 桌面端 1280/1440 px、原生 125% 缩放、键盘焦点、视觉与端到端业务闭环 |
