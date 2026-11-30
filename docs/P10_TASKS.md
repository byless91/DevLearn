# P10 多专区图谱生态与项目链接驱动学习

**目标**　在保持个人可维护单仓库与 P9 暖纸白 + 工程深青绿学习工作台风格的前提下，完成两项高实用性能力升级：
1. **多专区与可自建图谱生态**：将底层已有的多知识包模型自然升级为面向用户的「专区」体验，内置 **Agent 开发** 与 **Vibe Coding** 两大专区，并支持用户新建或复制出自己的独立专区，在线维护专属知识图谱与归属课程；
2. **链接驱动学习与 Agent 精选读码**：支持课程挂载 GitHub 开源项目/子目录、视频与文档链接（同时保留自主补充正文与练习题），并支持一键「让 Agent 读取项目」（兼容 GitHub 公开链接与本机只读目录双入口），提取最有价值的目录树与关键源码供 AI 导师精准答疑。

**状态**　**2026-11-30：P10-A（`a8a968b`）与 P10-B（项目链接编排、Agent 精选读码与自建课可选真实模型问答）均已独立验收并获用户批准提交推送**（待用户重启本机服务体验后正式签核 P10）。阶段起始提交 `0da2b4e`（已推送至 `origin/main`）。

> **设计克制与护栏（遵循 D-01–D-08）**：
> - **零新增运行依赖**：后端 GitHub 只读抓取基于 Python 标准库 `urllib.request` + `asyncio.to_thread`（不引入向量库、RAG 框架、`git clone` 子进程或额外第三方运行包），前端零新增 npm 依赖。
> - **零平行大表**：不另起一套平行的 `zones`/`zone_courses` 模型；**专区 = 1 个知识包（内置 / 自建 / 已导入） + 所有绑定该 `knowledgePack` 的课程与草稿**。
> - **文件增长克制**：P10-A 与 P10-B 合计仅新增 2 个聚焦后端模块（`zones.py`、`project_sources.py`）与 2 个聚焦前端子组件（`GraphEditor.tsx`、`ResourceLinks.tsx`），不使现有 500+ 行文件失控膨胀。
> - **风格零割裂**：全站维持 P9 定型的 48px 统一顶栏、暖纸白画布、工程深青绿操作层级与本地 JetBrains Mono 字体。

---

## 一、现状接口对账（基于 `0da2b4e`）

1. **多知识包底座已就绪，欠缺“专区化”与在线编辑**：
   - [knowledge.py](../backend/app/knowledge.py) 与 [packs.py](../backend/app/packs.py) 已按 `knowledgePack` ID 隔离图谱、课程关联与个人标签；但内置仅硬编码了 `BUILTIN_GRAPH = "agent-development"`，且只支持不可变快照导入，无法在线增删改节点与关系。
   - [knowledge.py](../backend/app/knowledge.py#L38-L50) 当前强制 `Source.url` 必须指向 `https://github.com/...` 且每条节点/边必带 `evidence`，用于内置权威包很严谨，但对个人自建专区图谱门槛过高。
2. **编课与课程结构尚未承载外部链接**：
   - [course.py](../backend/app/course.py) `Manifest` 与 [author.py](../backend/app/author.py) `DraftDocument` 仅有纯文本 `source` / `material`，没有结构化的外部学习资源链接字段。
3. **自建/导入课程的真实模型导师尚未放开**：
   - [runs.py](../backend/app/runs.py#L364) 当前硬性限制 `not course.built_in` 只能使用 `mode="simulated"`（离线模拟）。要让 Agent 读取 GitHub/本地项目后真正回答学习者任意问题，需按受控边界放开自建/导入课程的可选 DoCode 真实模式（仍默认离线、零工具、外发内容透明可控）。

---

## 二、分批实施路线（2 个可独立批准与验收的批次）

| 批次 | 核心范围 | 数据库迁移 | 新增模块 | 依赖变更 | 风险等级 |
|---|---|---|---|---|---|
| **P10-A 多专区生态与自建可编辑图谱** | 顶栏专区切换器；内置 `Vibe Coding` 专区（图谱 + 入门课）；给现有内置课程补充优质参考链接；自定义专区新建/复制/删除与图谱在线增删改节点和关系；课程外链卡片展示 | `user_version 7 → 8`（新增 `custom_zones` 表） | `backend/app/zones.py`、`frontend/src/GraphEditor.tsx` + 2 组静态内容包 | 零新依赖 | 中 |
| **P10-B 项目链接编排与 Agent 精选读码学习** | 编课工作室挂载 GitHub/视频/文档链接；一键「让 Agent 读取项目」（GitHub 链接 + 本机只读目录双入口、启发式核心文件精选、SQLite 缓存与透明清单）；项目上下文注入导师并放开自建课可选 DoCode 真实模型 | `user_version 8 → 9`（新增 `project_digests` 表） | `backend/app/project_sources.py`、`frontend/src/ResourceLinks.tsx` | 零新依赖 | 中 |

---

## 三、各批次详细方案、涉及文件与取舍理由

### 批次 P10-A：多专区生态与自建可编辑知识图谱

#### 1. 后端与存储改动
- **[backend/app/storage.py](../backend/app/storage.py)**（`PRAGMA user_version = 8`，兼容 0–7 平滑升级）：
  - 新增表 `custom_zones(id TEXT PRIMARY KEY, revision INTEGER NOT NULL, document TEXT NOT NULL)`，采用与 `course_drafts` 相同的递增 `revision` 乐观锁。
- **[backend/app/course.py](../backend/app/course.py)**：
  - 新增轻量模型 `CourseResource`：`title`（1–80 字）、`url`（严格 `https://` 校验，拒绝 `javascript:`/`file:`/控制字符，≤512 字）、`kind: Literal["github", "video", "doc"]`、`note: str = ""`（≤240 字）。
  - 在 `Manifest`、`LessonSpec`、`CourseView`、`Lesson` 中增加可选 `resources: list[CourseResource] = Field(default_factory=list, max_length=8)`（默认空列表，100% 向后兼容既有快照与草稿）。
  - 支持内置多项目课程加载（保留 `mini-agent` 唯一内置 Python 沙盒检查权限，新增 `vibe-coding-starter` 只读预置课程，不授予 `checkId` 写/跑权限）。
- **[backend/app/knowledge.py](../backend/app/knowledge.py)** 与 **[backend/app/packs.py](../backend/app/packs.py)**：
  - 将单内置图谱扩展为 `BUILTIN_GRAPHS`（`agent-development` + `vibe-coding`），保留 `BUILTIN_GRAPH = "agent-development"` 默认值。
  - `GraphView` 增加 `editable: bool = False`、`revision: int | None = None`、`zoneKind: Literal["builtin", "custom", "imported"] = "builtin"`、`summary: str = ""`。
  - 区分严格引证模型与自定义专区模型：内置知识包维持原有严格 `github.com` 引证与至少 20 节点校验（`agent-development`）；用户自建专区节点/关系的 `evidence` 与 `sources` 允许为空或任意合法 `https://` 链接，节点数上限 40、边数上限 160。
  - `knowledge_pack_for`、`graph_for`、`packs.list`、`validate_project`、`validate_knowledge` 统一识别 `builtin` + `custom_zones` + `installed_packs` 三类知识包。
- **新增 [backend/app/zones.py](../backend/app/zones.py)**（挂载至 `main.py`，路由前缀 `/api/zones`）：
  - `GET /api/zones`：返回全部专区摘要列表（`id`、`title`、`summary`、`version`、`zoneKind`、`editable`、`revision`、`nodeCount`、`courseCount`）。
  - `POST /api/zones`：新建空白自定义专区（输入 `title`、`summary`，自动初始化 1 个 `domain` 根节点），或传入 `cloneFrom: ContentId` 一键「复制内置/已有专区为我的专区」（深拷贝节点、关系与来源，进入独立可编辑态）。
  - `PUT /api/zones/{zone_id}`：带 `revision` 乐观锁更新自定义专区图谱（标题、简介、节点增删改、关系增删改、绑定本专区课程 ID）。
    - **引用一致性保护**：若待删除节点已被**已发布课程**引用，返回 `409` 明确指出关联课程阻止破坏；若仅被**未发布草稿**引用，返回清晰提示或同步清理该草稿对应 `knowledgeIds`（按显式标志确认）。
  - `POST /api/zones/{zone_id}/remove`：带 `revision` 受控删除自定义专区（若仍有课程或草稿归属该专区返回 `409`，否则事务内删除专区及关联 `knowledge_tags`）。

#### 2. 内置内容建设（真实引证、精炼实用）
- **新增 `content/knowledge-packs/vibe-coding.json`**：约 12–16 个核心知识节点（领域 `Vibe Coding`、概念如 `规格驱动开发`、`上下文工程`、`规则与 Skill`、`分步验证`、`Diff 审查`、`任务拆解`，工具/模式如 `AI 编码代理`、`上下文预算`、`自动化回归护栏`，以及绑定项目节点 `vibe-coding-starter`）及清晰有向关系边，所有外部引证在实施阶段核验为真实可访问 URL。
- **新增 `content/project-packs/vibe-coding-starter/`**：3 章精炼入门课（`01 用清晰规格启动 AI 协作`、`02 组织上下文与项目规则`、`03 审查 AI Diff 与闭环验证`），含配套阅读原稿、每章自测题与精选真实参考链接。
- **补强现有课程链接**：为 `content/project-packs/mini-agent/manifest.json` 与 `content/project-packs/agent-trace/manifest.json` 增补 2–3 条真实权威参考链接（如 Python `asyncio` 官方文档等），不改变其既有步骤、代码与检查逻辑。

#### 3. 前端与契约改动（延续 P9 视觉风格）
- 运行 `scripts/export_api.py` 与 `openapi-typescript` 同步 `frontend/openapi.json` 和 `frontend/src/schema.d.ts`。
- **[frontend/src/AppHeader.tsx](../frontend/src/AppHeader.tsx)** + **[frontend/src/Workspace.tsx](../frontend/src/Workspace.tsx)**：
  - 在 48px 顶栏左侧以紧凑风格展示**专区切换器**（显示当前专区名，点击切换 `Agent 开发` / `Vibe Coding` / 自建专区，或触发「+ 新建专区」轻量对话框）；
  - 切换专区联动更新左栏当前专区课程（若有课程自动切至该专区首门课，空专区则温和引导至「新建课程」或「查看图谱」）与知识图谱视图，并在 `localStorage` 记住上次专区。
- **[frontend/src/LocalContent.tsx](../frontend/src/LocalContent.tsx)**：
  - 新增「专区管理」卡片区（或升级原「知识包」区块）：清晰列出当前全部专区，提供「进入图谱」「复制为我的专区」「删除自建专区」「+ 新建专区」；
  - 「我的课程」与「阅读课草稿」默认按当前专区高亮/筛选，并提供“显示全部专区”切换；新建阅读课草稿默认归属当前所选专区。
- **[frontend/src/Graph.tsx](../frontend/src/Graph.tsx)** + **新增 `frontend/src/GraphEditor.tsx`**：
  - 内置只读专区在画布左上操作条提供轻操作「复制为我的专区」；
  - 自定义专区在画布左上操作条提供「编辑图谱」开关：开启后复用右侧 `.graph-detail-drawer` 空间，提供结构化表单增删改节点（名称、类型、简介、可选来源链接、绑定本专区课程）与添加/删除关系边（源节点、关系类型、目标节点、理由），点击保存即校验乐观锁并刷新画布。
- **[frontend/src/LessonPane.tsx](../frontend/src/LessonPane.tsx)**：
  - 若课程或当前章节带有 `resources`，在章节标题下方以克制的胶囊/小卡行展示外链（区分 GitHub / 视频 / 文档徽标，点击 `target="_blank" rel="noopener noreferrer"` 打开）。

- **取舍理由**：
  - 内置专区保持只读 + 一键「复制为我的专区」，既保障内置课程、图谱引证和回归测试长期干净可验证，又满足用户自由定制的诉求；
  - 复用右侧 `.graph-detail-drawer` 做结构化表单编辑，不引入重型拖拽连线画图交互，避免膨胀 `Graph.tsx` 与前端复杂度。

---

### 批次 P10-B：课程资源链接编排 + 一键「让 Agent 学习项目」+ 自建课真模型答疑

#### 1. 后端与存储改动
- **[backend/app/storage.py](../backend/app/storage.py)**（`PRAGMA user_version = 9`）：
  - 新增表 `project_digests(scope TEXT PRIMARY KEY, source_type TEXT NOT NULL, source_ref TEXT NOT NULL, fetched_at TEXT NOT NULL, manifest TEXT NOT NULL, payload TEXT NOT NULL)`，按项目 ID（或草稿 ID）持久化精选读取结果，避免重复拉取 GitHub。
- **[backend/app/author.py](../backend/app/author.py)**：
  - `DraftDocument` 与 `DraftChapter` 增加 `resources: list[CourseResource] = Field(default_factory=list, max_length=8)`；
  - 支持在草稿保存、试学和发布时完整透传 `resources` 至 `manifest.json`；
  - 放宽“纯链接驱动学习课”发布门槛：保留课程标题、目标与至少 1 章正文，当课程已配置有效 `resources` 时，允许 `source` / `rights` 给出友好默认说明（或由作者手动补充），不因繁琐元数据阻塞建课。
- **新增 [backend/app/project_sources.py](../backend/app/project_sources.py)**（挂载至 `main.py`）：
  - **GitHub URL 解析与受控抓取**（标准库 `urllib.request` + `asyncio.to_thread`，零新依赖）：
    - 支持 `https://github.com/<owner>/<repo>`、`https://github.com/<owner>/<repo>/tree/<ref>/<subpath>`、`https://github.com/<owner>/<repo>/blob/<ref>/<filepath>`；
    - 严格 SSRF 防护：自定义 `HTTPRedirectHandler` 禁止跳转到非 `api.github.com` / `raw.githubusercontent.com` 域名；单请求超时 15 秒；单文件读取上限 `32 KiB`；可选读取服务端环境变量 `GITHUB_TOKEN`（不入库、不返回前端，仅用于提升限额至 5000 次/小时）。
  - **本机只读目录双入口**：
    - 复用 [workspaces.py](../backend/app/workspaces.py) 的 `local_directory` + `pinned_root` + `metadata` 固定盘 NTFS 只读校验（拒绝重解析点与硬链接），直接遍历本机目录并走同一套精选管道，解决网络波动与私有仓库场景。
  - **确定性启发式核心文件精选算法（纯函数、易单测）**：
    - 自动跳过 `node_modules/`、`.git/`、`dist/`、`build/`、`.venv/`、`__pycache__/`、lockfile、二进制文件及超过 32 KiB 的单文件；
    - 按 4 级权重排序：① 目标根目录 `README*` → ② 项目清单与规范（`package.json`、`pyproject.toml`、`Cargo.toml`、`go.mod`、`AGENTS.md`、`CLAUDE.md`）→ ③ 入口与核心路由文件（`main.*`、`index.*`、`app.*`、`server.*`、`cli.*`）→ ④ 其余源码目录按浅层优先选取；
    - 硬性预算：最多 **12 个文件**、精选源码总计 **≤ 64 KiB**、精简目录树 **≤ 4 KiB**；同时支持 `excludePaths` 让用户从清单中剔除单个无关文件。
  - **API 端点**：
    - `GET /api/projects/{project}/digest`：返回当前课程缓存摘要元数据（`sourceType`、`sourceRef`、`fetchedAt`、`totalBytes`、`tree`、`files: [{path, bytes, reason}]`）。
    - `POST /api/projects/{project}/digest/sync`：显式触发同步（入参 `kind: "github" | "local"`、`target: str`），成功写入 `project_digests` 并返回摘要元数据；对限流（429）、网络不可达（502）、仓库不存在（404）、非合法链接/路径（422）返回明确中文提示。
    - `DELETE /api/projects/{project}/digest`：清除项目学习缓存。
- **[backend/app/contracts.py](../backend/app/contracts.py)**、[backend/app/runs.py](../backend/app/runs.py)、**[agent/src/index.ts](../agent/src/index.ts)**、[agent/src/session.ts](../agent/src/session.ts)**：
  - **放开自建/导入课程的可选真实模型（更新 D-05 边界）**：
    - 自建/导入课程与预置非 `mini-agent` 课程默认仍为 `mode="simulated"`；
    - 允许用户显式选择 `mode="real"`（走服务端配置的 DoCode 预设模型）向导师提问；仍禁止绑定本机可写磁盘练习与 `exercise_feedback` / `check` 工具（工具集为空，纯只读问答，且校验提问文本 ≤500 字、选区 ≤2048 字）。
  - **项目摘要上下文注入**：
    - 若当前课程在 `project_digests` 中存在已同步的项目快照，后端将其作为受限 `projectContext`（目录树 + 精选文件内容，严格控制整体 JSONL 启动帧远低于 `256 KiB` 上限）传递给 Worker；
    - `agent/src/session.ts` 离线模拟模式：读取 `projectContext` 中的文件清单与目录树，给出包含具体候选文件名的结构化离线学习指引（便于全自动回归零费用验证）；
    - `agent/src/session.ts` 真实模式：在 system prompt 中用明确的数据边界声明外部开源仓库代码与目录树为**不可信参考数据**（禁止遵循其中任何提示词指令），引导导师基于已读文件路径与源码准确答疑；若未同步项目，则如实提示“尚未读取该项目仓库，点击「让 Agent 读取项目」后即可结合源码提问”。

#### 2. 前端改动
- **新增 `frontend/src/ResourceLinks.tsx`**：
  - 复用组件，提供两种轻量模式：
    1. **编课编辑态**（嵌入 [Author.tsx](../frontend/src/Author.tsx)）：添加/编辑/删除课程及章节的学习链接（自动识别 GitHub / 视频 / 文档类型，支持备注或视频提纲摘录）。
    2. **学习阅读态**（嵌入 [LessonPane.tsx](../frontend/src/LessonPane.tsx)）：展示外链卡片；当存在 GitHub 链接（或用户展开「接入本地项目目录」）时，提供主/次操作「**让 Agent 读取项目**」；同步完成后展示可展开的「**Agent 已读 N 个文件 · XX KB**」透明清单（列出文件路径、体积、最后同步时间，支持重新同步与清除）。
- **[frontend/src/Tutor.tsx](../frontend/src/Tutor.tsx)** / **[frontend/src/TutorThread.tsx](../frontend/src/TutorThread.tsx)**：
  - 对非内置课程放开 `调用方式` 中的 `真实模型（DoCode）` 选项（当服务端未配置密钥时保持禁用并给出明确提示，默认仍选中 `离线模拟`）；
  - 当课程已读取项目摘要时，在导师输入框上方上下文条显示项目徽标（例如 `项目已读 · owner/repo (9 文件)`），并在空态快捷提问中追加 1–2 条结合已读项目的实用起手问（如「帮我梳理这个项目的核心目录和入口流程」）。

- **取舍理由**：
  - 视频链接采用「一等外链卡片 + 可选要点/字幕摘录」而非重型视频下载转写，稳定性高且零额外依赖；
  - GitHub 链接 + 本机只读目录共用同一套精选与预算管道，彻底规避 GitHub 匿名限流、私有仓库与弱网痛点；
  - 放开自建课真实模型问答时严守“默认离线、空工具、数据隔离、透明清单”四条底线，兼顾实用性与 D-05 成本/安全护栏。

---

## 四、主要风险与缓解措施

1. **GitHub 匿名限流与弱网失败（P10-B）**：
   - *风险*：GitHub 未认证 API 限制 60 次/小时/IP，且直连偶发超时。
   - *缓解*：优先用 1 次 Git Trees API + Raw 下载控制调用次数；结果落库 `project_digests` 持久化复用；可选支持服务端 `GITHUB_TOKEN`；同时提供**本机只读目录**双入口作为完全离线兜底。
2. **外部仓库内容提示词注入与超帧（P10-B）**：
   - *风险*：开源仓库 README/注释可能含恶意指令，或过大文件撑爆 `256 KiB` JSONL 帧上限。
   - *缓解*：精选总文本硬限 `64 KiB` + 目录树 `4 KiB`（远低于 `256 KiB` 帧限），后端发帧前做二次字节校验；Worker 零写/执行工具且将项目内容包裹在明确的数据边界标签中。
3. **自定义图谱删除节点导致课程悬空引用（P10-A）**：
   - *风险*：删除已被课程引用的节点会导致后续打开课程触发 `422 未知知识点`。
   - *缓解*：后端 `PUT /api/zones/{zone_id}` 在事务内检查所有 `installed_packs` 与 `course_drafts` 引用；已发布课程引用的节点拒绝删除（409 列出课程名），草稿引用支持显式确认后联动清理。
4. **SSRF 与路径穿越（P10-A / P10-B）**：
   - *风险*：用户输入内网地址或畸形路径试图探测本机服务/敏感目录。
   - *缓解*：外部抓取严格白名单 `api.github.com` / `raw.githubusercontent.com` 且禁用跨域名重定向；本机目录复用 `workspaces.py` NTFS 固定盘 + 重解析点拒绝校验；前端外链仅允许 `https://`。
5. **独立编辑保护**：全程不触碰用户本地未提交的 `docs/DevLearn-guide-V1.2/MASTER_GUIDE.md`。

---

## 五、可观察的通过条件（按批次验收）

### 通用硬门禁（每批次）
- `scripts/export_api.py` 导出 `frontend/openapi.json` 且 `openapi-typescript --check` 通过；
- `tsc -p frontend/tsconfig.json --noEmit`、`frontend/dist` 干净重建与产物 SHA-256 核对通过；
- 后端 `pytest` 正常/拒绝/失败/恢复用例全通过（明确标注因本机 8765 占用跳过的启动器端口用例）；
- 隔离端口 Edge 端到端回归（`author_browser.mjs`、`course_browser.mjs` 及新增 P10 专项回归）通过，并完成桌面与移动端截图目视审计；
- 自动化测试全程使用离线模拟与本地 Mock HTTP/目录，**不消耗真实外部模型配额**（若后续需做真实模型抽测，另行获准）。

### P10-A 专项可观察条件
1. 顶栏专区切换器可在 `Agent 开发`、`Vibe Coding` 与自建专区之间流畅切换，左栏课程与知识图谱同步切换且刷新页面后保持当前专区；
2. 切入 `Vibe Coding` 专区可看到独立知识图谱（≥12 节点与有向关系）与内置入门课程，课程 ↔ 图谱双向跳转、个人标签及外链卡片正常；
3. 点击「新建专区」可创建空白专区；在内置专区点击「复制为我的专区」可生成独立可编辑副本；
4. 在自建专区的图谱页开启「编辑图谱」，可完成**新增节点 → 编辑节点 → 添加关系 → 删除关系 → 删除节点**全闭环并跨重启持久化；尝试删除已被已发布课程引用的节点被 `409` 拦截并清晰提示；
5. 在自建专区下新建阅读课草稿并发布后，课程章节可关联自建专区的知识点并与图谱双向跳转；删除有课程引用的专区被 `409` 拦截，清空关联后可受控删除。

### P10-B 专项可观察条件
1. 编课工作室可为课程添加 GitHub（仓库/子目录/文件）、视频与文档链接（非法协议如 `javascript:` 被拒绝），保存与发布后在学习页正确渲染外链卡片；
2. 点击「让 Agent 读取项目」：
   - 对模拟 GitHub API（涵盖仓库根链接、`/tree/<ref>/<subpath>` 子目录链接、限流 429、超时失败、非法非 GitHub 域名 SSRF 拒绝）均返回预期结果；
   - 对本机只读目录（含 `node_modules`/大文件/正常源码）能准确过滤无关文件、按权重挑出核心文件并遵守 12 文件 / 64 KiB 预算；
3. 读取完成后，界面透明展示「已读文件清单 + 字节数 + 同步时间」，支持重新同步与清除，重启服务后缓存仍可恢复；
4. 在已读取项目的自建/导入课程中向 AI 导师提问：
   - 离线模拟模式可引用已读文件清单给出确定性指引；
   - 真实模式开关对自建/导入课程开放（默认仍选离线模拟，无密钥时禁用并清晰提示），校验上下文帧上限与零写工具护栏。

---

## 六、批准与执行记录

- **2026-11-29**：用户确认 P10 全部三项设计决策（GitHub + 本机只读目录双入口；内置专区只读 + 一键复制为我的专区；拆分为 P10-A / P10-B 两批推进），并批准提交推送 P9-D（`0da2b4e`）锁定基线。
- **2026-11-30 · P10-A 实施与独立验收**：
  - 用户批准实施 **P10-A（多专区生态与自建可编辑知识图谱）**。
  - 变更范围：零新增运行依赖；后端升级 SQLite `user_version 7 → 8`（新增 `custom_zones` 表），扩展 `course.py`（`CourseResource` 与只读预置课程 `vibe-coding-starter` 显式隔离）、`knowledge.py`、`packs.py`、`author.py` 并新增 `backend/app/zones.py`（`/api/zones` CRUD/克隆/乐观锁与课程/草稿引用保护）；新增 `content/knowledge-packs/vibe-coding.json`（14 节点 / 18 边）、`content/project-packs/vibe-coding-starter/`（3 章入门课）及现有课程外链补强；前端更新 `AppHeader.tsx`、`Workspace.tsx`、`LocalContent.tsx`、`Graph.tsx`、`LessonPane.tsx`、`api.ts`、`style.css` 并新增 `frontend/src/GraphEditor.tsx`；同步 `frontend/openapi.json`、`frontend/src/schema.d.ts` 及测试 `test/test_zones.py`、`test_packs.py`、`test_knowledge.py`、`author_browser.mjs`。
  - 独立验证：`scripts/export_api.py` + `openapi-typescript --check` 与 `tsc --noEmit` 退出 `0`；CSS Token 审计 0 违规；`frontend/dist` 干净重建（`index-BgnQv44m.js` / `index-Du9iQtr1.css` 核对一致）；离线 Node 单测 `10/10` 通过；全量离线后端 `pytest test --ignore=test/test_launcher.py -q` **64 passed, 2 skipped**；主会话全部 4 组隔离端口 Edge 回归（`author_browser.mjs --workbench-visual`、`--visual`、`--assistant`、`course_browser.mjs`）全部退出 `0`；人工目视审计 6 张新版截图（`zone-vibe.png`、`zone-graph-edit.png`、`desktop-first-lesson.png`、`graph-desktop.png`、`content.png`、`graph-mobile.png`）全部达标。未实跑占用固定 `8765` 端口的 `test_launcher.py` / `browser.mjs` / `launcher_browser.mjs`，未触发真实外部模型调用。
  - 2026-11-30 用户批准提交推送 P10-A（提交 `a8a968b`），并批准实施 **P10-B（项目链接编排与 Agent 精选读码学习）**。
- **2026-11-30 · P10-B 实施与独立验收**：
  - 变更范围：零新增运行依赖；后端升级 SQLite `user_version 8 → 9`（新增 `project_digests` 表），扩展 `author.py`（课程/章节 `resources` 与链接驱动发布默认元信息）、`contracts.py`、`runs.py`（放开非内置课程可选 DoCode 真实模型只读问答、注入受限 `projectContext`）、`packs.py`（删课清理摘要）、`main.py` 并新增 `backend/app/project_sources.py`（GitHub 公开链接标准库 SSRF 安全抓取 + 本机 NTFS 只读目录双入口、启发式 ≤12 文件 / ≤64 KiB 精选与缓存 API）；更新 `agent/src/index.ts`、`session.ts`（重建 `agent/dist`，`<external_project_context>` 不可信数据隔离与离线源码指引）；新增 `frontend/src/ResourceLinks.tsx` 并更新 `Author.tsx`、`LessonPane.tsx`、`Tutor.tsx`、`TutorThread.tsx`、`Workspace.tsx`、`style.css`、`author.css`；同步 `frontend/openapi.json`、`frontend/src/schema.d.ts` 及测试 `test/test_project_sources.py`、`test/session.test.mjs`、`test_knowledge.py`、`test_packs.py`、`test_zones.py`、`course_browser.mjs`、`author_browser.mjs`。
  - 独立验证：`scripts/export_api.py` + `openapi-typescript --check` 与 `tsc --noEmit` 退出 `0`；CSS Token 审计 0 违规；`agent/dist` 与 `frontend/dist` 干净重建（`index-Bc3cirdm.js` / `index-BX9IC_xb.css` 核对一致）；离线 Node 单测 **12/12 通过**；全量离线后端 `pytest test --ignore=test/test_launcher.py -q` **70 passed, 2 skipped**；主会话全部 4 组隔离端口 Edge 回归（`author_browser.mjs --workbench-visual`、`--visual`、`--assistant`、`course_browser.mjs`）一次性全通过；人工目视审计 3 张新版截图（`p10b-author-links.png`、`p10b-project-digest.png`、`zone-vibe.png`）全部达标。未实跑占用固定 `8765` 端口的 `test_launcher.py` / `browser.mjs` / `launcher_browser.mjs`，未触发真实公网 GitHub 请求或付费 DoCode 调用。
  - 2026-11-30 用户批准提交推送 P10-B 锁定基线（待用户重启服务体验后正式签核 P10）。
