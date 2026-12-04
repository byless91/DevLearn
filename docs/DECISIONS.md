# DevLearn 有效决策记录（P0–P8）

> 本文档汇总当前仍在生效的核心架构、安全与产品决策，便于新会话快速校准边界。若早期 [V1.2 总指导书](DevLearn-guide-V1.2/MASTER_GUIDE.md) 与本文档或最新已批准阶段任务书存在差异，**以本文档及最新经用户确认的阶段任务书为准**。

---

## D-01：固定版本 Pi SDK 1.6.0 轻量 JSONL Worker

- **决定**：使用单一常驻 Node 子进程封装固定版本 `@earendil-works/pi-coding-agent@1.6.0`，通过 stdin/stdout JSONL（协议 `v=1`）与 FastAPI 通信；不采用 Pi 原生 RPC，也不增设第二套 Node HTTP 服务。
- **原因与权衡**：FastAPI 需要独占业务鉴权、SQLite 写入和协议边界。轻量 JSONL Worker 仅暴露 `start`/`cancel`/`approval`/`shutdown` 四类命令与受控事件，避免双 HTTP 入口带来的认证分叉与端口管理复杂度；代价是需自行维护少量协议与生命周期胶水代码。
- **生效范围与限制**：每次仅运行单任务，帧上限 256 KiB，启动时强制核对 `sdk === "1.6.0"`。升级 Pi SDK 须先验证 `createAgentSession`、`ModelRuntime` 与 `agent_settled` 语义变化。
- **重新评估条件**：出现明确的多并发 Agent 会话需求，或 Pi SDK 官方提供可关闭环境加载与外网模型发现的同等级嵌入接口。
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
- **重新评估条件**：需要跨平台支持（macOS/Linux）或引入需要读取用户现有工程的可写模式时，另行设计平台路径锁定与权限模型。
- **关联源码与任务书**：[workspaces.py](../backend/app/workspaces.py)、[folder_picker.py](../backend/app/folder_picker.py)、[exercise_runner.py](../backend/app/exercise_runner.py)、[P3 任务与签核](P3_TASKS.md)、[P5 任务与签核](P5_TASKS.md)

## D-04：Local Web 本地信任与会话恢复边界

- **决定**：正式服务仅监听 `127.0.0.1:8765`（Windows 下启用 `SO_EXCLUSIVEADDRUSE`），强制校验 `Host` 与 `Origin` 白名单；每次启动生成 16 字符一次性配对码（5 分钟有效、最多 5 次尝试、兑换即失效），兑换后下发 `HttpOnly; SameSite=Strict; Path=/api` Cookie 并对所有写请求校验 `X-CSRF-Token`。会话失效时前端不直接清空界面，而是展示顶部 `.session-notice` 保稿条引导复制后再重配。
- **原因与权衡**：防止本机其他网页通过 DNS Rebinding 或跨站请求操作本地学习服务与磁盘文件；会话过期保稿条减少重启服务导致正在编辑内容丢失的风险。
- **生效范围与限制**：仅服务单机单用户；开发模式需显式开启 `DEVLEARN_DEV_PROXY=1` 才额外放行 `127.0.0.1:5173`，Vite 侧同样拦截非法 `Host`。
- **重新评估条件**：若未来转向多用户部署或局域网共享，必须重新设计完整身份认证、传输加密与权限隔离方案。
- **关联源码与任务书**：[serve.py](../backend/serve.py)、[security.py](../backend/app/security.py)、[api.ts](../frontend/src/api.ts)、[main.tsx](../frontend/src/main.tsx)、[vite.config.ts](../frontend/vite.config.ts)、[P0 验收](P0_ACCEPTANCE.md)、[P5 任务与签核](P5_TASKS.md)

## D-05：默认离线模拟与真实外部模型调用约束

- **决定**：导师、图谱关系解释与编课助手默认使用本机离线模拟响应；真实外部模型调用（DoCode 预设 `deepseek-v4.1-flash` / `glm-5.3-flashx`）须显式选择——经 P8（`a6cefeb`）、P10-B（`f9380b4`）与 P11-A 逐步放开后，编课助手及全课程学习导师（含内置 `mini-agent` 与自编/导入/只读预置课程）均支持显式选择「真实模型（DoCode）」进行自由提问（≤500 字）与代码选区（≤2048 字）只读问答，默认仍为离线模拟、零自动写盘、外部项目摘要封装在 `<external_project_context>` 不可信数据边界内。本机可写磁盘绑定与图谱关系解释当前仍走离线链路；服务端未实测网关或未知用量/成本时如实显示未知，不伪造为 0。
- **原因与权衡**：保证日常启动、回归测试和离线练习零外部费用且可重复验证，防止意外把本机私有代码或未审阅长文本外发给第三方模型。
- **生效范围与限制**：自动化测试默认不得设置 `DEVLEARN_TEST_REAL`；模型凭据仅由后端从 `DOCODE_API_KEY` 或受限 `~/.pi/agent/models.json` 读取并注入 Worker 环境，不向浏览器暴露。
- **重新评估条件**：在用户明确批准真实模型评测并验证内容质量、成本控制与外发范围后，再评估放开编课助手或更多场景的真实调用。
- **关联源码与任务书**：[tutor_settings.py](../backend/app/tutor_settings.py)、[runs.py](../backend/app/runs.py)、[agent/src/session.ts](../agent/src/session.ts)、[P4 任务与签核](P4_TASKS.md)、[P8 任务与签核](P8_TASKS.md)

## D-06：全站统一浅色暖纸白与工程深青绿主题（覆盖总指导书 §9.1 深色默认）

- **决定**：2026-11-28 经用户明确要求并签核全站浅色化，2026-11-29 经 UI-1（`54f793f`）进一步提纯为“暖纸白 `#faf9f7` + 纯白表面 `#ffffff` + 纯净石板浅灰辅栏 `#f3f2ee` + 石墨正文 `#18181b` + 工程深青绿主操作与选中 `#0f766e` / `#115e59` / `#e6f4f1`”，统一全站 `6px`/`10px` 圆角与 `1px` 边框体系；**仅 Monaco 代码编辑与 Diff 工具区（含 `#1c2331` 深色文件顶栏与内部 Ctrl+F 查找控件）保持深色**（`#141923`）。浏览「课程与内容」时桌面端隐藏无关的学习导师栏。此项决定正式更新并覆盖 [V1.2 总指导书](DevLearn-guide-V1.2/MASTER_GUIDE.md) 第 9.1 节的深色主题默认，同时呼应总指导书两张参考图的青绿品牌基因与空间布局结构。
- **原因与权衡**：暖纸白与纯净中性灰彻底去除先前的紫雾滤镜感，高对比深青绿既回归原参考图工程辨识度，又与图谱概念紫/框架蓝/项目橙拉开色相区分；深色代码区配同色系文件顶栏使终端代码块自然融入浅色文档。
- **生效范围与限制**：覆盖所有应用内前端视图；操作系统原生文件夹选择框与浏览器原生确认框沿用系统外观；支持 `prefers-reduced-motion`、键盘焦点与 125% 缩放。
- **重新评估条件**：后续若确有深浅双主题切换需求，应基于现有 CSS 变量体系增量扩展，不回退已统一的变量结构。
- **关联源码与任务书**：[style.css](../frontend/src/style.css)、[author.css](../frontend/src/author.css)、[Editor.tsx](../frontend/src/Editor.tsx)、[Graph.tsx](../frontend/src/Graph.tsx)、[P8 全站视觉统一](P8_TASKS.md#2026-11-28-全站视觉统一)

## D-07：自编排阅读课的草稿修订锁与只读快照发布

- **决定**：自编排阅读课采用本地 `course_drafts` 表保存单层有序章节列表、稳定章节 ID、知识包节点关联和可选自测题，使用递增 `revision` 乐观锁防止多标签页覆盖；发布前校验最小必填项与知识包版本，确认后在单事务内生成只读课程快照写入 `installed_packs`（复用现有学习入口、图谱双向跳转与按项目隔离的进度机制）。经 P11-A 体验减法后，已发布草稿支持**原地继续编辑、使用编课助手并重新发布**（内容变更时自动递增补丁版本号并在单事务内平滑迁移既有章节学习进度），同时保留“另存为新课”创建副本；编课自由问答与章内拟题/审题使用独立作者上下文与空工具集，候选必须经原文引用校验并由作者显式采纳才写入草稿。2026-12-04 经用户确认进一步降低个人编课发布门槛：仅**课程名称、每章名称、每章正文**为发布核心必填（若某章主动添加了自测题，则校验该题核心项：简答题须有题干与参考答案，判断依据可选；Python 代码题须有题目说明、初始代码与测试脚本），课程目标、来源/使用说明、章节目标、关联知识点与自测题均作为可选补充，留空亦可直接发布。
- **原因与权衡**：避免引入自由拖拽画布、多版本历史进度迁移与模型直写课件的风险，让个人本地编课以零新增运行依赖快速跑通“编排 → 试学 → 发布 → 学习”闭环，同时避免过多非必要必填项打断创作心流。
- **生效范围与限制**：章节上限 12 章、每章最多一道自测题（支持简答或受控 Python 代码题），允许 0 道自测题与 0 个知识点关联发布纯阅读课；编课问答当前保留在本次编辑器会话内。
- **重新评估条件**：真人编课实际出现多前置依赖分支或原地修订已发布课程的强需求时，再评估是否引入版本迁移或关系画布。
- **关联源码与任务书**：[author.py](../backend/app/author.py)、[Author.tsx](../frontend/src/Author.tsx)、[AuthorAssistant.tsx](../frontend/src/AuthorAssistant.tsx)、[LessonReading.tsx](../frontend/src/LessonReading.tsx)、[P8 任务与签核](P8_TASKS.md)

## D-08：个人可维护单仓库与 500+ 行文件演进护栏

- **决定**：坚持个人可维护的单仓库结构（`frontend/`、`backend/`、`agent/`、`content/`、`test/`），拒绝提前引入 Monorepo 编排框架、数据库 ORM、向量检索、消息队列或额外 UI 组件库；对当前 6 个 500–800 行核心文件（`style.css`、`Workspace.tsx`、`workspaces.py`、`runs.py`、`Author.tsx`、`Graph.tsx`）采取“新职责优先抽离独立子模块、不做无需求驱动的大重构”原则。
- **原因与权衡**：降低依赖升级、排查与 Windows 离线部署成本，避免为了抽象而制造跨文件跳转负担，同时防止核心文件随后续阶段持续膨胀难以维护。
- **生效范围与限制**：引入任何新的运行依赖或跨层架构调整前，均须说明成本与替代方案并获得确认。
- **重新评估条件**：当单模块承担多套独立状态机导致回归成本显著上升，或项目超出个人本地工具边界时，再按具体痛点局部演进。
- **关联源码与任务书**：[架构现状 §6](ARCHITECTURE.md#6-模块演进护栏)、[AGENTS.md](../AGENTS.md)
