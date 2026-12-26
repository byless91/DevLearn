# DevLearn 有效决策记录（P0–P42）

> 本文档汇总当前仍在生效的核心架构、安全与产品决策（覆盖至 P42），是所有 Agent 与开发者核对边界的单一真相源。若历史 [V1.2 总指导书](DevLearn-guide-V1.2/MASTER_GUIDE.md) 与本文档或最新已签核阶段任务书存在差异，**一律以本文档及最新已签核阶段任务书为准**。

---

## D-01：固定版本 Pi SDK 1.6.0 轻量 JSONL Worker

- **决定**：使用单一常驻 Node 子进程封装固定版本 `@earendil-works/pi-coding-agent@1.6.0`，通过 stdin/stdout JSONL（协议 `v=1`）与 FastAPI 通信；不采用 Pi 原生 RPC，也不增设第二套 Node HTTP 服务。
- **原因与权衡**：FastAPI 独占业务鉴权、SQLite 写入和协议边界。轻量 JSONL Worker 仅暴露 `start` / `cancel` / `approval` / `shutdown` 四类命令与受控事件，避免双 HTTP 入口带来的认证分叉与端口管理复杂度；代价是需维护少量协议与生命周期胶水代码，且暂不支持 Worker 反向异步调用后端读取超大仓库。
- **生效范围与限制**：每次仅运行单任务，帧上限 256 KiB，启动时强制核对 `sdk === "1.6.0"`。升级 Pi SDK 或扩展双向工具查询帧（如未来支持超大仓库主动查代码）须另行验证并经用户批准。
- **重新评估条件**：出现明确的多并发 Agent 会话需求、需要支持远超 64 KiB 的仓库按需检索，或 Pi SDK 提供可关闭环境加载与外网模型发现的同等级嵌入接口。
- **关联源码与任务书**：[bridge.py](../backend/app/bridge.py)、[agent/src/index.ts](../agent/src/index.ts)、[agent/src/session.ts](../agent/src/session.ts)、[P0 调研](P0_RESEARCH.md)、[P0 验收](P0_ACCEPTANCE.md)

## D-02：FastAPI 作为唯一磁盘文件写路径

- **决定**：一切磁盘写操作（用户手写保存、Assist 候选补丁应用、单步撤销）全部由 FastAPI 在校验会话、预览令牌、文件身份和 SHA-256 修订后经临时文件 `fsync` 原子替换完成；Pi 原生文件写入与命令执行工具保持禁用。
- **原因与权衡**：模型输出不可直接信任。收口到单一写路径后，所有变更共享统一的 Diff 预览、人工确认、`file_changes` 审计与中断恢复机制；代价是 AI 无法在单轮内自动连续修改多文件。
- **生效范围与限制**：当前绑定模型针对内置课程声明的单个练习文件（`loop.py`，大小上限 32 KiB，UTF-8 且换行一致）；仅支持最近一步已应用变更的撤销。
- **重新评估条件**：未来新增多文件编程项目且明确需要跨文件补丁集时，在保持 FastAPI 唯一落盘与人工确认的前提下扩展变更集模型。
- **关联源码与任务书**：[workspaces.py](../backend/app/workspaces.py)、[runs.py](../backend/app/runs.py)、[P3 任务与签核](P3_TASKS.md)

## D-03：本机 NTFS 工作区权限边界

- **决定**：通过显式本机绝对路径或 Windows 系统文件夹选择器绑定目录；仅接受本机固定磁盘的普通 NTFS 目录（拒绝重解析点、保留名和硬链接）。已有目录默认**只读接入**；写入、撤销与受控 Python 检查仅对用户显式确认在**空目录初始化**的练习副本开放。
- **原因与权衡**：最大程度避免误改或破坏学习者已有代码仓库，同时让练习副本能够落盘并用真实 Python（Windows Job Object、5 s 超时、4 KiB 输出上限）运行内置检查器。
- **生效范围与限制**：面向 Windows NTFS；不支持网络盘、FAT/exFAT 或非空目录直接开启可写；练习检查以当前 Windows 用户权限在临时目录运行副本，须由用户确认仅运行受信代码。
- **产品定位**：页面内编辑与自测是默认学习路径。本机 NTFS 绑定定位为「进阶：本机目录练习」，冻结新功能迭代，继续维护现有安全链路与回归。
- **重新评估条件**：需要跨平台支持（macOS/Linux）或引入需要读取用户现有工程的可写模式时，另行设计平台路径锁定与权限模型。
- **关联源码与任务书**：[workspaces.py](../backend/app/workspaces.py)、[folder_picker.py](../backend/app/folder_picker.py)、[exercise_runner.py](../backend/app/exercise_runner.py)、[P3 任务与签核](P3_TASKS.md)、[P5 任务与签核](P5_TASKS.md)

## D-04：Local Web 本地信任、`#pair=` 自动配对与会话恢复边界

- **决定**：正式服务仅监听 `127.0.0.1:8765`（Windows 下启用 `SO_EXCLUSIVEADDRUSE`），强制校验 `Host` 与 `Origin` 白名单；每次启动生成 16 字符一次性配对码（5 分钟有效、最多 5 次尝试、兑换即失效），兑换后下发 `HttpOnly; SameSite=Strict; Path=/api` Cookie 并对所有写请求校验 `X-CSRF-Token`。交互终端启动 `python -m backend.serve`、通过 `scripts/start.ps1` 或双击 `DevLearn.cmd` 启动且未显式禁用（`--no-browser` / `DEVLEARN_NO_BROWSER=1`）时，端口就绪后自动在**系统默认浏览器**（Chrome / Edge / Firefox 等均可）打开 `http://127.0.0.1:8765/#pair=<code>` 完成免复制自动配对；`#pair=` 仅存于浏览器 URL fragment，前端发起任何请求前立即以 `history.replaceState` 擦除片段，未鉴权（`403`）时仅单次兑换，失败零重试回落至手动配对表单。会话失效时前端展示顶部 `.session-notice` 保稿条，不清空页面。面向普通 Windows 用户采用绿色便携 `.zip`（内置可重定位 standalone Python 3.13 + 单文件 `node.exe` + 预构建静态前端与自包含 `agent` 生产依赖，运行时 `find_node()` 优先命中 `runtime/node/node.exe`），不迁出 Local Web 架构至 Electron/Tauri。
- **原因与权衡**：防止本机其他网页通过 DNS Rebinding 或跨站请求操作本地服务与磁盘文件；免复制自动配对在零放松既有 Cookie/CSRF 安全不变量的前提下显著降低日常启动摩擦。
- **生效范围与限制**：仅服务单机单用户；非交互管道运行（如 `pytest` / CI）默认不打开浏览器；开发模式需显式开启 `DEVLEARN_DEV_PROXY=1` 才放行 `127.0.0.1:5173`，Vite 侧同样拦截非法 `Host`。
- **重新评估条件**：若未来转向多用户部署或局域网共享，必须重新设计完整身份认证、传输加密与权限隔离方案。
- **关联源码与任务书**：[serve.py](../backend/serve.py)、[main.py](../backend/app/main.py)、[security.py](../backend/app/security.py)、[hashRoute.ts](../frontend/src/hashRoute.ts)、[api.ts](../frontend/src/api.ts)、[main.tsx](../frontend/src/main.tsx)、[start.ps1](../scripts/start.ps1)、[P17 任务与验收](P17_TASKS.md)

## D-05：默认离线演示、可插拔 OpenAI 兼容端点与双锁真实评测边界

- **决定**：导师、图谱问答与编课助手默认以本机离线演示模式启动（清晰展示「离线演示」状态与「配置模型」入口，且离线编课禁止生成或采纳示例假题）；真实 AI 调用采用**可插拔 OpenAI 兼容协议**，内置 `OpenAI`、`DeepSeek`、`Ollama（本机）`、`DoCode` 与`自定义兼容端点`五类预设，支持用户在「导师设置」中自带 API Key（BYOK）或接入本机模型服务并执行 `/models` 连通性探测。
- **安全与隐私边界**：
  - **凭据存储（P20-B）**：新输入默认仅本次服务内存有效；用户主动选择持久化时经 Windows 当前账户 DPAPI 加密整份凭据并验证后原子替换 `<DATA_DIR>/provider-credentials.json`（同账户进程仍需信任）。旧明文只允许逐项确认原地址后迁移或清除，失败保留原件。临时项优先于保存项，按服务商和规范化完整 Base URL 匹配；专用环境变量仅用于对应原厂预设，旧 Pi 配置仅匹配 DoCode，不自动采用通用密钥。单次执行仅经私有管道传递目标密钥，Worker 不读凭据文件；公开响应仅显示来源与掩码；严禁在学习库、提示词、会话和日志保存密钥。
  - **防 SSRF 校验**：自定义 `baseUrl` 及评测脚本 `DEVLEARN_EVAL_BASE_URL` 仅允许远端 `https://`（拦截私网 IP、链路本地、保留段与云元数据地址，且禁止重定向 SSRF）或本机严格回环 `http://127.0.0.1` / `localhost` / `[::1]`。
  - **教学压缩与离线评测（P24）**：教学会话经 Pi `session_before_compact` 使用 6 段学习向摘要（异常回退仅记录白名单原因码）；自动化测试与 CI 严禁设置 `DEVLEARN_TEST_REAL` 或 `DEVLEARN_EVAL_LIVE`，真实协议链路通过本机 `127.0.0.1` OpenAI 兼容桩验证；`test/eval/run_eval.mjs --live` 强制要求 `--confirm-live` 与 `DEVLEARN_EVAL_LIVE=1` 双锁授权，报告限定在 `test-results/p24/` 内且密钥全程脱敏。
- **重新评估条件**：若后续需要接入非 OpenAI 兼容协议（如原生 Anthropic / Gemini SDK）或流式多模态输入，作为可选适配器扩展，不破坏当前零依赖 OpenAI 兼容底座与离线演示边界。
- **关联源码与任务书**：[tutor_settings.py](../backend/app/tutor_settings.py)、[bridge.py](../backend/app/bridge.py)、[runs.py](../backend/app/runs.py)、[agent/src/session.ts](../agent/src/session.ts)、[run_eval.mjs](../test/eval/run_eval.mjs)、[P15 任务与签核](P15_TASKS.md)、[P20 任务与签核](P20_TASKS.md)、[P24 任务与签核](P24_TASKS.md)

## D-06：全站统一浅色暖纸白与桌面端优先（覆盖总指导书 §9.1 深色默认）

- **决定**：全站统一为浅色“暖纸白 `#faf9f7` + 纯白表面 `#ffffff` + 石板浅灰辅栏 `#f3f2ee` + 石墨正文 `#18181b` + 工程深青绿 `#0f766e` / `#115e59` / `#e6f4f1`”，统一 `6px` / `10px` 圆角与 `1px` 边框体系；**仅 Monaco 代码编辑与 Diff 工具区（含 `#1c2331` 文件顶栏与 `#141923` 编辑器）保持深色**。工作台按 P23 原版精修桌面比例（1440 px 下 48 px 顶栏、216 px 左栏、300 px 导师栏、宽版正文卡片）与 C 图项目预览卡片排版。2026-12-13 用户确认**优先完成桌面端，移动端设计、适配与专项验收推迟至整个项目完成后再评估**（保留既有功能与回归，桌面 1280/1440 px、原生 125% 缩放、键盘焦点、减少动效检查照常执行）。
- **原因与权衡**：暖纸白 + 高对比深青绿与图谱多色节点清晰区分，同时聚焦桌面端核心工程学习体验，避免在功能迭代期把大量精力消耗在移动端专项适配上。
- **重新评估条件**：全项目桌面端主功能收敛后统一评估移动端适配；未来若有深浅双主题需求，基于现有纯 CSS Token 增量扩展。
- **关联源码与任务书**：[style.css](../frontend/src/style.css)、[author.css](../frontend/src/author.css)、[Editor.tsx](../frontend/src/Editor.tsx)、[Graph.tsx](../frontend/src/Graph.tsx)、[P8 全站视觉统一](P8_TASKS.md)、[P23 任务与签核](P23_TASKS.md)

## D-07：自编排阅读课的草稿修订锁、通用轻量题卡与只读快照发布

- **决定**：自编排阅读课采用本地 `course_drafts` 表保存单层有序章节列表、稳定章节 ID、知识包节点关联与可选通用轻量 Markdown 题卡（`SelfTest` / `DraftQuestion` 仅保留必填 `prompt` ≤ 4000 字符与可选 `answer` ≤ 4000 字符，支持代码块、填空、简答、选择、纠错与开放思考题），使用递增 `revision` 乐观锁防多标签页覆盖；发布核心必填仅为**课程名称、每章名称、每章正文**（主动添加题卡时仅校验题干非空，参考答案可留空），确认后在单事务内生成只读课程快照写入 `installed_packs`。已发布草稿支持原地编辑再发布（自动递增补丁版本并平滑迁移既有章节进度）与“另存为新课”。
- **历史旧包兼容与内置边界（P40）**：内置 `mini-agent` 实战代码课程保留页面 Monaco 编辑器、5 步内置检查器（`exercise_runner.py` / `exercise_checks.py`）、Windows Job Object 沙箱与进阶 NTFS 目录绑定；所有自编课、导入课与外部 Skill 均不再保留自编 `python_code` 代码运行、AST 预检弹窗（`/api/exercises/inspect`）、双向试跑（`/test-python`）及应用内 4 动作 AI 编题审题（`/prepare-review`、`/adopt`）。反序列化层通过显式历史字段白名单平滑只读降级旧草稿、旧快照与 `v1.3.0` ZIP（`kind: "python_code"` 的 `starterCode` 自动以代码块拼入 `prompt`、`rationale` 合入 `answer`），保持 `extra="forbid"` 防未知脏字段。编课侧保留自由问答「问 Agent」（默认勾选附带当前正在编辑的实时章节正文、大纲、选区与题卡，可随时取消勾选，绝不读取私人笔记，回复可一键复制粘贴进题卡）与章节 AI 补目标/关联（`chapter_assist`），与导师栏共享 `devlearn.tutorMode` 偏好并守住全新会话默认离线边界。
- **生效范围与限制**：章节上限 12 章、每章最多一道轻量 Markdown 题卡；学习页以全站共享安全 Markdown 渲染题面（代码块采用专属浅灰工程卡片背景，不嵌入 Monaco），答案框提供等宽/代码输入与 Tab 缩进切换，支持跳过继续学习或交由导师静态点评。
- **重新评估条件**：出现明确的多前置分支课程或多人协作编课需求时，再评估是否引入版本迁移或画布编排。
- **关联源码与任务书**：[course.py](../backend/app/course.py)、[author.py](../backend/app/author.py)、[Author.tsx](../frontend/src/Author.tsx)、[LessonReading.tsx](../frontend/src/LessonReading.tsx)、[AuthorAssistant.tsx](../frontend/src/AuthorAssistant.tsx)、[P8 任务与签核](P8_TASKS.md)、[P37 交付与签核](P37_TASKS.md)、[P38 交付与签核](P38_TASKS.md)、[P40 方案与验收](P40_TASKS.md)

## D-08：个人可维护单仓库、克制增量与渐进式抽离

- **决定**：坚持个人可维护的单仓库结构（`frontend/`、`backend/`、`agent/`、`content/`、`test/`），不引入重型 Monorepo 框架、前端路由库、数据库 ORM、向量检索、消息队列或额外 CSS/UI 组件库（P15-B 已移除未使用的 Tailwind 依赖，P17-B 抽出零依赖 `hashRoute.ts` / `useHashRoute.ts` 单源视图状态，P27-A 经用户批准引入 1 个官方配套 `remark-gfm` 与共享 `markdown.tsx` 统一全站 3 处安全 Markdown 渲染）。所有需求按统一判断顺序落地：**先保证体验与预期质量（正常/异常/恢复完整，不以减配体验换取少代码）→ 优先复用现有模块与数据结构 → 仅当职责独立、确实能降低耦合或真实复用时才新增文件、抽象层或配置项 → 替代旧路径时同步清理失效代码与冗余开关，避免只加不减**。对大文件坚持**“不因少建文件把无关职责硬塞进大文件，也不做形式化行数驱动的机械拆分”**。
- **生效范围与限制**：引入任何新的运行依赖、新增常驻服务或跨层架构调整前，均须说明成本与替代方案并获得用户确认；P40 引入纯开发期静态检查（后端 `ruff`、前端与 Worker `eslint`）与只降不升结构阈值门禁（[check_structure.py](../scripts/check_structure.py) + [structure_baseline.json](../tooling/structure_baseline.json)），零新增运行时依赖；规划方案须在「取舍」中说明新增文件或抽象的必要性，复核阶段同步检查过度设计与冗余残留。
- **重新评估条件**：当单模块承载多套紧耦合状态机导致回归成本显著上升时，围绕具体痛点做局部抽离。
- **关联源码与任务书**：[架构现状 §6](ARCHITECTURE.md#6-模块演进护栏与离线测试入口)、[AGENTS.md](../AGENTS.md)、[P15 任务与签核](P15_TASKS.md)、[P17 任务与验收](P17_TASKS.md)、[P39 方案与验收](P39_TASKS.md)

## D-09：可分享教材、私人笔记/记忆卡片隔离及个人备份边界（P19/P20/P41）

- **决定**：知识点微课与个人知识库严格分离可分享内容与私人积累——可编辑、复制与按需分享的教材存于 `knowledge_materials`；私人手写笔记、导师一键摘记、个人链接及旧库混合正文存于 `knowledge_notes`（`v13` 升级残留的旧库混合正文标记 `legacy = 1`，仅自己可见，绝不推断外发授权，也不参与自动 RAG，待用户保存或经 Diff 整理为个人 Wiki 后转为 `legacy = 0`）；原子级个人记忆卡片（`misconception` / `insight` / `qa` / `preference`）存于 `memory_cards`，并由零 Trigger 可重建的派生 FTS5 虚表 `knowledge_fts`（纯标准库中文 bigram + 英文词元归一化，由 Python 写事务显式同步）提供检索。专区包导出默认不含微课正文，勾选后仅导出 `knowledge_materials`，永久自动排除 `node_mastery`、`knowledge_notes` 与 `memory_cards`；删节点/删课程/删自定义专区或移除知识包时对 `memory_cards` 仅执行无损解绑（保留个人记忆正文，不静默删除）。个人数据备份支持 `backend.serve --backup` 及受 Cookie + CSRF 保护的页面内只导出接口 `POST /api/maintenance/backup`（SQLite `v15` 在线快照完整包含 `memory_cards` 与零 Trigger `knowledge_fts`，不含 API 密钥），严禁提供浏览器内热覆盖恢复；恢复始终经离线 `--restore --into <新空目录>` 执行并将原绑定降为只读。
- **原因与权衡**：确保学习者放心记录私人想法、误区卡片和外部摘记，在分享专区包、删改专区或离线恢复时既不意外泄露也不误丢个人知识积累。
- **关联源码与任务书**：[knowledge_notes.py](../backend/app/knowledge_notes.py)、[memory.py](../backend/app/memory.py)、[zone_bundles.py](../backend/app/zone_bundles.py)、[maintenance.py](../backend/app/maintenance.py)、[P19 任务与签核](P19_TASKS.md)、[P20 任务与签核](P20_TASKS.md)、[P41 方案与验收](P41_TASKS.md)

## D-10：项目读码两阶段预览保护与独立 `@` 引用协作（P23）

- **决定**：课程与知识点微课共用的外部资料读取（公开 GitHub 仓库/文件、本机只读目录，上限 12 个核心文件 / 64 KiB，自动过滤 `.env` 与私钥等敏感文件；**P25 新增静态 HTTPS 参考文档直读**，强制 `https://` + 443 端口 + 全量 DNS 公网 IP 与逐跳重定向防 SSRF 校验 + 响应头白名单 + 512 KiB 原始上限 + Python 标准库 `html.parser` 提取 `<main>`/`<article>`/`<body>` 正文 ≤ 32 KiB，空壳 JS 页返 422 引导）统一走 `preview → cancel / apply` 两阶段保护协议：选源、填路径或在「参考资源」点击「读入」均不自动发起扫描；读取中支持收起与取消；读取成功后仅暂存候选（每进程最多 4 个暂存项、120 秒 TTL）并在预览卡展示真实清单与替换影响（**P28-A 支持多文件项目预览按需勾选子集 `selectedPaths`**，空选或越界路径返 422 且保留预览，裁剪子集时清 `target` 防重同步静默恢复）；只有点击「使用此项目 / 使用此文档」并核对会话、范围、一次性令牌与旧版本后才原子更新 `project_digests`，旧同步入口不可绕过覆盖。换源后默认仅附带索引并清除旧文件引用；「项目读码」与导师栏「+ 引用」保持各自独立，通过已读清单「引用提问」或单文档应用引导条「引用此文档提问」无缝衔接；正文/代码选区统一在导师输入框正上方以常驻引用预览条呈现并支持一键清除。
- **关联源码与任务书**：[project_sources.py](../backend/app/project_sources.py)、[knowledge_notes.py](../backend/app/knowledge_notes.py)、[ResourceLinks.tsx](../frontend/src/ResourceLinks.tsx)、[Tutor.tsx](../frontend/src/Tutor.tsx)、[P23 任务与签核](P23_TASKS.md)、[P25 任务与签核](P25_TASKS.md)

## D-11：轻量教学辅导、个人知识库混合 RAG、工作记忆卡与隔离自检边界（P22/P24/P27/P33/P34/P40/P41/P42）

- **决定**：导师教学增强坚持零独立向量库、零黑盒记忆、零静默写盘。`context.py` 汇总当前会话的只读 `progress`、`node_mastery` 与前端附带的非过期 `PracticeState` 生成 ≤ 400 字 `learnerContext` 动态注入（不落入 Pi `.jsonl`）；页面代码练习的逐级求助与迁移题资格服务于内置 `Mini Agent` 课程（辅导线索与迁移题外置为纯数据文件 `content/project-packs/mini-agent/coaching.json`）；所有含通用轻量 Markdown 题卡的章节均支持「请导师点评」（`coachAction: "self_test_review"`）并严守**诚实静态边界**（绝不虚构测试通过或运行输出）。**P41–P42 个人知识库闭环**：学习者沉淀收口为「记忆卡片（`memory_cards`）」与节点级「个人 Wiki（升级 `knowledge_notes`『我的笔记』，『AI 整理为个人 Wiki』强制先逐行 Diff 预览再由用户显式确认乐观锁写入，绝不碰教材）」两层，通过左侧主导航「我的知识库」统一管理。普通教学/知识点/图谱自由提问默认开启「结合我的知识库」（`usePersonalKnowledge: true`，前端透明开关可随时关闭）：由 `retrieval.py` 保留最多两条生效学习约束，对图谱一跳和跨课 FTS5 的有效候选统一排序去重，合计最多六条，按实际可用预算逐条装配至 ≤ 1,800 字动态注入 `<personal_knowledge_context>`（置于 `lesson/node/graph` 之后、`project` 之前，永不落盘 Pi `.jsonl`，防泄题与诚实点评边界优先级严格高于用户 `preference` 卡片）；命中明细经 `State.knowledgeHits` 透传前端折叠展示与历史回放（绝不写入 `runs.jsonl`）。知识点隔离自检（`node_check_*`）、图谱边关系解释（`relation`）、磁盘测试、编课助手、微课起草与图谱提取均服务端硬隔离，0 读取/0 注入私人记忆。会话压缩透传 6 段学习摘要为可折叠「工作记忆卡」（`State.compactionSummary`，绝不写入 `runs.jsonl`），并支持顶栏「整理一下」（`POST /api/sessions/compact`，复用 D-01 `start` 帧 `compactOnly: true` 触发 Pi 1.6.0 `session.compact()`，离线或短会话优雅提示不报错）。教学技能 `guided-hints`（`1.1.0`）、三档表达偏好（`plain` / `concise` / `deep`）与知识点隔离自检边界保持不变。
- **P42 已批准的外部协作边界**。独立 [只读 MCP](../mcp/README.md) 默认允许查询教材、图谱和学习进度。可以按专区限制范围，访问非历史个人 Wiki 和生效卡片需要本机显式授权。它不参与配对、提交课程、修改学习库或读取服务商凭据。对外创课沿用预览确认流程。涉及写入或增加工具范围时需重新评估。
- **关联源码与任务书**：[context.py](../backend/app/context.py)、[memory.py](../backend/app/memory.py)、[retrieval.py](../backend/app/retrieval.py)、[runs.py](../backend/app/runs.py)、[agent/src/session.ts](../agent/src/session.ts)、[agent/src/session-runtime.ts](../agent/src/session-runtime.ts)、[agent/src/memory-prompts.ts](../agent/src/memory-prompts.ts)、[coaching.json](../content/project-packs/mini-agent/coaching.json)、[SKILL.md](../content/skills/guided-hints/SKILL.md)、[P22 任务与签核](P22_TASKS.md)、[P24 任务与签核](P24_TASKS.md)、[P27 任务与签核](P27_TASKS.md)、[P33 任务与签核](P33_TASKS.md)、[P34 任务与签核](P34_TASKS.md)、[P40 方案与验收](P40_TASKS.md)、[P41 方案与验收](P41_TASKS.md)
