# DevLearn 架构现状

> 本文档对应基准提交 `4b069a5`，仅描述当前仓库已落地的真实实现。设计取舍与有效约束见 [有效决策](DECISIONS.md)。

## 1. 运行时进程拓扑

DevLearn 是面向 Windows 的个人 Local Web 单仓库应用，采用“单 HTTP 入口 + 单常驻 Harness Worker”拓扑：

```text
Microsoft Edge (React 19.3 + Vite 8.3)
   │  HTTP + SSE (/api/*)
   │  开发模式: http://127.0.0.1:5173 (Vite 仅校验 Host 后代理 /api → 8765)
   │  生产模式: http://127.0.0.1:8765 (FastAPI 静态托管 frontend/dist)
   ▼
FastAPI 0.165 / Uvicorn 0.54 (backend/serve.py → backend/app/main.py)
   │  • 独占全部业务 HTTP 入口、安全中间件、SQLite 写入与本机磁盘文件写入
   │  • 练习检查：临时目录 + Windows Job Object 受控子进程 (exercise_runner.py)
   │
   │  stdin/stdout JSONL (v=1, 单帧上限 256 KiB, 无额外 Node HTTP 服务)
   ▼
单常驻 Node 24 Worker (agent/dist/index.js)
   │  • 封装固定版本 @earendil-works/pi-coding-agent@1.6.0
   │  • 默认离线模拟；获准真实模式时通过 DoCode OpenAI-compatible 网关调用
```

- **正式启动入口**：[backend/serve.py](../backend/serve.py) 先检查 `frontend/dist/index.html`、`agent/dist/index.js` 和 `node`，以 `SO_EXCLUSIVEADDRUSE` 独占绑定 `127.0.0.1:8765` 后再启动单进程 Uvicorn（`workers=1`，`timeout_graceful_shutdown=3`）。
- **静态托管与 API 隔离**：[backend/app/main.py](../backend/app/main.py) 禁用 `/docs`、`/redoc`、`/openapi.json`；存在 `frontend/dist` 时在 `/` 挂载 `StaticFiles(..., html=True)`。
- **契约生成**：通过 `scripts/export_api.py` 导出 `frontend/openapi.json`，由 `openapi-typescript` 校验/生成 [frontend/src/schema.d.ts](../frontend/src/schema.d.ts)。

## 2. 后端 API 路由分区

| 模块 | 路由前缀 / 核心端点 | 职责 |
|---|---|---|
| [main.py](../backend/app/main.py) | `POST /api/pair`、`GET /api/health`、`GET /api/projects/{project}`、`GET /api/history`、`POST /api/progress`、`GET /api/knowledge/graph`、`GET/POST /api/knowledge/tags`、`POST /api/workspaces/{workspace}/tests/preview`、`GET /api/workspaces/{workspace}/tests/{step}` | 配对鉴权与健康检查、课程与历史查询、手动进度保存、知识图谱与个人标签、本步检查预览与结果查询 |
| [runs.py](../backend/app/runs.py) | `/api/runs`：`POST ""`、`GET /{run_id}`、`POST /{run_id}/cancel`、`POST /{run_id}/approval`、`GET /{run_id}/events` | 统一任务管理器（导师提问、图谱解释、练习检查、编课任务共享单任务槽）、幂等提交键、SSE 流式事件（`update`/`reset`，支持 `after` 与 `Last-Event-ID`） |
| [workspaces.py](../backend/app/workspaces.py) | `/api/workspaces`：`GET ""`、`POST /folder-picker`、`POST /preview`、`POST /confirm`、`GET /{workspace}/file`、`POST /{workspace}/unbind`、`POST /{workspace}/save/preview`、`POST /{workspace}/undo/preview`、`GET /{workspace}/changes/{change_id}`、`GET /{workspace}/recovery`、`POST /{workspace}/commit` | NTFS 本机目录校验与绑定、Windows 文件夹选择器、文件读写/哈希核对、保存/Assist/撤销预览、统一落盘与中断恢复比较 |
| [packs.py](../backend/app/packs.py) | `/api/packs`：`GET ""`、`POST /preview`、`POST /confirm`、`POST /cancel` | 已安装项目包与知识包列表、内置轨迹课（`agent-trace`）及本机目录预览校验与只读快照入库（上限 16 包、单文件 64 KiB、总计 256 KiB） |
| [tutor_settings.py](../backend/app/tutor_settings.py) | `/api/settings/tutor`：`GET ""`、`POST ""` | 本机非密钥导师偏好（DoCode 预设模型 `deepseek-v4.1-flash` / `glm-5.3-flashx`、内置 `guided-hints` Skill 开关）与服务端凭据配置状态 |
| [author.py](../backend/app/author.py) | `/api/author/drafts`：`GET/POST ""`、`GET/POST /{draft_id}`、`POST /{draft_id}/copy`、`POST /{draft_id}/publication`、`POST /{draft_id}/publish`、`POST /{draft_id}/prepare-review`、`POST /{draft_id}/tasks`、`GET /{draft_id}/tasks/{run_id}`、`POST /{draft_id}/adopt` | 自编排阅读课草稿 CRUD、乐观修订锁、发布缺项检查与原子发布、已发布课另存新课、编课自由问答与章内拟题/审题及采纳 |

## 3. 数据存储与恢复语义

运行数据默认保存在 `%USERPROFILE%\.devlearn`（可通过 `DEVLEARN_DATA_DIR` 覆盖），包含三类职责清晰分离的数据：

### 3.1 SQLite `learning.db`（`PRAGMA user_version = 7`）

由 [backend/app/storage.py](../backend/app/storage.py) 独占初始化与迁移，当前共 8 张表：

| 表名 | 关键字段 | 职责 |
|---|---|---|
| `runs` | `id`, `request_key UNIQUE`, `signature`, `workspace`, `step`, `view` | 任务快照、幂等提交键与参数摘要、历史回复与最近一次练习检查查询 |
| `progress` | `PRIMARY KEY (workspace, step)`, `status` | 章节学习进度（`learning` / `completed`）；导师完成仅 `DO NOTHING` 补写 `learning`，不覆盖手动完成 |
| `bindings` | `id`, `root`, `identity UNIQUE`, `writable` | 本机练习目录绑定记录及 NTFS 卷/索引身份标识 |
| `file_changes` | `id`, `workspace`, `kind`, `before_hash`, `after_hash`, `previous BLOB`, `state` | 磁盘写入审计、单步撤销快照（`previous`）及异常中断恢复状态（`pending`/`applied`/`failed`/`conflict`/`superseded`） |
| `installed_packs` | `id`, `kind`, `version`, `digest`, `info`, `snapshot` | 导入或作者发布的只读项目包/知识包快照（内置 `mini-agent` 与 `agent-development` 直接从仓库 `content/` 读取） |
| `tutor_preferences` | `id CHECK(id=1)`, `value` | 单行本机导师设置（所选预设模型与分级提示 Skill 开关，不含密钥） |
| `knowledge_tags` | `PRIMARY KEY (name, pack_id, pack_version, node_id)` | 跨知识包的个人节点标签关联 |
| `course_drafts` | `id`, `revision`, `document`, `published_id` | 自编排阅读课本地草稿、递增修订号与发布课程 ID 绑定 |

### 3.2 中断恢复与脱敏运行日志

- **任务中断恢复**：服务启动初始化 `History` 时，自动将 `runs` 中处于 `starting`/`running`/`cancelling` 的遗留任务置为 `failed`（`reason = "service_interrupted"`）并补记终态日志。
- **文件写入恢复**：读取绑定文件前 `Workspaces.reconcile()` 会核对 `file_changes` 中残留的 `pending` 记录与磁盘实际 SHA-256，归类为 `applied`、`failed` 或 `conflict`，冲突项通过 `/recovery` 提供差异比对。
- **脱敏指标日志**：终态记录追加写入 `runs.jsonl`，仅保留项目/步骤/模式/状态/模型/耗时/用量与白名单原因码（不写入正文、选区、代码或提问文本），超过 `1 MiB` 自动轮转为 `runs.previous.jsonl`。
- **静态内容与 Pi Session 分离**：课程、知识包和内置 Skill 以静态文件存放于 `content/`（[project-packs](../content/project-packs)、[knowledge-packs](../content/knowledge-packs)、[skills](../content/skills)）；Pi Session 文件隔离保存在 `<DATA_DIR>/worker/sessions/<sha256>/`，仅承载模型对话历史，不作为业务真相来源。

## 4. Agent Harness 与安全边界

- **单任务槽与协议护栏**（[bridge.py](../backend/app/bridge.py)、[runs.py](../backend/app/runs.py)、[agent/src/index.ts](../agent/src/index.ts)）：
  - 启动时仅向 Worker 传递最小系统环境变量白名单、`PI_OFFLINE=1`、`PI_CODING_AGENT_DIR` 及服务端读取的 `DOCODE_API_KEY`。
  - 握手强校验 `{"v": 1, "type": "ready", "sdk": "1.6.0"}`（15 s 超时）；单帧 JSONL 上限 `262144` 字节；`Manager.active` 限制同时仅运行一个任务（任务总超时 150 s、取消宽限 5 s、单次回答文本上限 512 KiB、SSE 内存缓冲上限 256 条 / 1 MiB）。
- **工具与模型收敛**（[agent/src/session.ts](../agent/src/session.ts)、[agent/src/tools.ts](../agent/src/tools.ts)）：
  - `DefaultResourceLoader` 显式禁用环境扩展、环境 Skills、上下文文件、主题与提示模板（`noExtensions/noSkills/noContextFiles/noThemes/noPromptTemplates: true`）；模型运行期凭据库为只读内存接口。
  - 真实模式仅允许内置 `mini-agent` 默认问题与 ≤512 字的原稿选区，工具仅限 `current_lesson` 及需 60 s 单次人工确认的 `exercise_feedback`；图谱解释、磁盘工作区与编课助手不授予写/命令工具（编课助手独立会话且工具集为空）。
- **唯一磁盘写路径与受控检查**（[workspaces.py](../backend/app/workspaces.py)、[exercise_runner.py](../backend/app/exercise_runner.py)）：
  - 本机目录须为固定 NTFS 盘上的普通目录（拒绝重解析点与硬链接），操作期间用 `CreateFileW` 句柄锁定祖先目录；写入全部经临时文件 `fsync` + 原子替换，并前后校验文件身份与 SHA-256。
  - 练习测试将已保存副本写入临时目录，在 Windows Job Object（`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`）下执行内置检查器（5 s 超时、4 KiB 输出上限）。
- **HTTP 与会话边界**（[security.py](../backend/app/security.py)、[api.ts](../frontend/src/api.ts)、[main.tsx](../frontend/src/main.tsx)）：
  - 校验 `Host`（仅 `127.0.0.1:8765`，`DEVLEARN_DEV_PROXY=1` 时增加 `127.0.0.1:5173`）与 `Origin`；配对码为 16 字符 URL-safe 随机串（5 分钟有效、最多 5 次尝试、兑换即失效）；鉴权采用 `HttpOnly; SameSite=Strict; Path=/api` Cookie + 写请求 `X-CSRF-Token`，并下发 CSP、`nosniff`、`no-referrer`、`no-store`。
  - 会话失效返回 `403`（`本机授权无效`）时，前端复核 `/health` 后在顶部展示保留当前页面的 `.session-notice` 提示条，便于复制未保存内容后再重新配对。

## 5. 前端视图与主题边界

- **主要视图模块**：
  - 入口与会话恢复：[frontend/src/main.tsx](../frontend/src/main.tsx)（连接检测、服务不可达重试、配对表单、会话失效保稿条）。
  - 三栏学习工作台：[frontend/src/Workspace.tsx](../frontend/src/Workspace.tsx)（左栏目录/练习目录/布局宽度，中栏指导/编辑/修改对比/测试，右栏 [Tutor.tsx](../frontend/src/Tutor.tsx)；子模块含 [LessonReading.tsx](../frontend/src/LessonReading.tsx)、[ExercisePanel.tsx](../frontend/src/ExercisePanel.tsx)、[Editor.tsx](../frontend/src/Editor.tsx)）。
  - 知识关系图谱与标签：[frontend/src/Graph.tsx](../frontend/src/Graph.tsx)（Cytoscape 画布、拖拽坐标本地持久化、搜索筛选、关系依据、「我的标签」侧栏抽屉）。
  - 课程与内容管理：[frontend/src/LocalContent.tsx](../frontend/src/LocalContent.tsx)（课程与草稿列表、知识包、本机目录导入预览、导师设置）。
  - 自编排阅读课与试学：[frontend/src/Author.tsx](../frontend/src/Author.tsx)、[AuthorAssistant.tsx](../frontend/src/AuthorAssistant.tsx)、[AuthorPresentation.tsx](../frontend/src/AuthorPresentation.tsx)。
- **全站视觉边界**（[style.css](../frontend/src/style.css)、[author.css](../frontend/src/author.css)、[Editor.tsx](../frontend/src/Editor.tsx)、[Graph.tsx](../frontend/src/Graph.tsx)）：
  - 全站统一为浅色暖纸白 + 工程深青绿主题（`color-scheme: light`，画布 `#faf9f7`、表面 `#ffffff`、侧栏与辅栏统一石板浅灰 `#f3f2ee`、正文 `#18181b`、工程深青绿主操作/选中 `#0f766e` / `#115e59` / `#e6f4f1`），统一圆角体系（`6px` 控件 / `10px` 面板 / `1px` 边线），遵守 `prefers-reduced-motion` 与清晰焦点环；浏览「课程与内容」时桌面端切换为两栏隐藏无关的右侧学习导师栏。
  - **唯一深色保留区**：仅 Monaco 代码编辑与 Diff 工具区（外层 `.code-surface` 含 `#1c2331` 文件顶栏与 `#141923` `devlearn` `vs-dark` 编辑器及深色 Ctrl+F 查找条）维持深色；全局表单控件样式通过 `:not(:where(.code-editor *))` 隔离。
  - 阅读课只读非 Python 原稿使用浅色 Monaco 主题 `devlearn-reading`（`#ffffff`）；Cytoscape 通过 `getComputedStyle` 读取主题变量与图例色保持同源。

## 6. 模块演进护栏

当前仓库中有 6 个 500–800 行核心关注文件（按 `4b069a5` 统计）：

| 文件 | 当前行数 | 主要职责 |
|---|---|---|
| [frontend/src/style.css](../frontend/src/style.css) | 791 | 全站设计变量、三栏工作台、图谱、内容页、配对与响应式样式 |
| [frontend/src/Workspace.tsx](../frontend/src/Workspace.tsx) | 649 | 学习工作台主容器、视图切换、绑定/差异/进度协调 |
| [backend/app/workspaces.py](../backend/app/workspaces.py) | 586 | NTFS 路径校验、绑定、文件读写、预览、落盘与恢复 |
| [backend/app/runs.py](../backend/app/runs.py) | 563 | 单任务槽、幂等校验、Worker 调度、SSE 流式分发 |
| [frontend/src/Author.tsx](../frontend/src/Author.tsx) | 551 | 编课目录、章节编辑、试学、发布与助手编排 |
| [frontend/src/Graph.tsx](../frontend/src/Graph.tsx) | 516 | Cytoscape 画布、拖拽布局、关系详情与个人标签抽屉 |

**演进原则**：上述文件目前均保持单一清晰边界且处于可控范围，**不做无业务需求驱动的机械拆分或重写**；后续新增独立职责的功能模块时，优先抽离独立子模块（类似已有的 `AuthorAssistant.tsx`、`AuthorPresentation.tsx`、`exercise_runner.py`、`folder_picker.py`），避免上述文件继续失控膨胀。
