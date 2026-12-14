# DevLearn 工程技术学习平台开发总指导书 V1.2 Local Web 版

> [!IMPORTANT]
> **历史归档声明（已由现行文档取代）**：本文档为项目启动初期（P0 前）的历史蓝图，**仅保留作为产品愿景、初始闭环思路与两张前端参考图（`assets/graph.jpg`、`assets/workspace.jpg`）的历史归档，请勿将其作为当前技术栈、目录结构或主题规范的实施依据**。
>
> **现行唯一真相源**：多 Agent 协作与接手流程见 [AGENTS.md](../../AGENTS.md)；有效架构/安全/产品决策见 [DECISIONS.md](../DECISIONS.md)；当前真实架构、路由与测试见 [ARCHITECTURE.md](../ARCHITECTURE.md)；各阶段交付见 [PHASE_INDEX.md](../PHASE_INDEX.md)。
>
> 已被现行有效决策覆盖的主要变更包括：① 移除了 Tailwind CSS / shadcn/ui / Zustand / Vitest，采用纯手写 CSS Token 与 `node --test`（D-08）；② 全站采用浅色暖纸白 + 工程深青绿主题，仅 Monaco 编辑/Diff 区深色，且桌面端优先、移动端整体延期（D-06）；③ 目录为扁平模块化单仓而非下述多级分层骨架；④ 已扩展多专区、自编排阅读课、开放专区包、教材/笔记分离、两阶段项目读码保护及 P24 轻量教学评测，且移除了冗余 `current_lesson` 工具（D-07、D-09、D-10、D-11）；⑤ 支持任意 AI Agent 交替协作，不限于单一工具。

> （以下为 V1.2 原始历史正文，保留未改写）
> 面向 Codex 的长期工程指导文档。先调研、再制定当前阶段任务、经确认后实施；不得一次性生成整个项目。

## 0. 本版决策

第一版采用 Local Web：浏览器访问本机服务，不开发 Electron、桌面安装器或在线多用户平台。保留两张前端参考图的布局与交互，不照搬窗口标题栏。未来桌面壳仅作为可选交付形态，不提前实现适配层。本文替代 V1.1。

## 1. 产品定位与目标

DevLearn 是本地优先的 AI Native 工程技术学习平台，而非通用聊天机器人、完整 IDE 或传统课程网站。解决技术知识分散、框架与架构关系不清晰、文档与项目脱节、AI 不理解当前学习情境的问题。

长期覆盖 Agent 开发、前端、后端、数据库、工程架构、DevOps、Vibe Coding 等专区。第一版只建设 Agent 开发专区，以内容包扩展其他方向，而非修改核心代码。

核心闭环：技术图谱 → 知识详情 → 关联项目 → 分步骤学习 → 代码实践 → Agent 指导 → 测试反馈 → 学习进度。

## 2. 工程原则与技术选型

个人开发、单仓库、模块化单体、本地优先。优先复用成熟组件，禁止提前建设通用插件容器或重复实现 Agent Loop。

| 层次 | 技术 |
|---|---|
| 应用形态 | Local Web（本机浏览器） |
| 前端 | React + TypeScript + Vite |
| UI | Tailwind CSS + shadcn/ui，必要时 Zustand |
| 图谱 | Cytoscape.js |
| 编辑器 | Monaco Editor（含 Diff） |
| 文档 | react-markdown |
| 业务后端 | Python + FastAPI + Pydantic |
| 数据 | SQLite、Markdown、JSON、JSONL |
| Agent | Pi SDK、原生 Tools、Skills、Extensions、Session |
| 通信 | REST / OpenAPI + SSE；Python 与 Node 子进程采用结构化消息通信 |
| 工具链 | uv、pnpm、pytest、Vitest，按需 Playwright |

SDK 包名、版本、接口以及兼容性必须在 P0 依据官方文档和真实源码核验，不得臆造。所有依赖锁定版本。新增重要依赖须解释理由与代价。

## 3. 架构与职责

```mermaid
flowchart TD
  UI[React Web UI] -->|REST / SSE| B[FastAPI 统一入口]
  B -->|结构化请求 / 事件| A[Node Agent Worker / Pi SDK]
  B --> D[(SQLite)]
  B --> C[Markdown / JSON 内容包]
  B --> W[授权项目工作区]
  A --> W
  A --> S[Pi Session]
```

- React：图谱、课程、编辑器、常驻导师；只通过 FastAPI 访问业务及 Agent 能力，不直接访问磁盘或 Pi 进程。
- FastAPI：唯一 HTTP 入口、知识与课程、进度、工作区授权、学习上下文、Agent 请求转发、事件流及子进程生命周期；唯一 SQLite 写入方。
- TypeScript Learning Harness：Pi SDK 适配、教学策略、上下文注入、工具权限、取消、日志与成本记录。Pi 是唯一 Agent Runtime，不修改上游核心。
- Python 辅助脚本：内容处理及评测，不新增常驻服务。
- 运行时仅 FastAPI 和 Node Worker 两个主要本地服务进程；开发时另有 Vite。发布时 FastAPI 托管前端静态构建产物，浏览器同源访问。
- P0 核验 Pi 原生 RPC 是否满足定制需求；若不足，使用 Pi SDK 封装最小 stdin/stdout JSONL 协议。不要同时维护两种桥接方案，不增设 Node HTTP 服务。
- Worker 长驻，第一版仅支持单个活动学习会话和单个执行任务；忙时明确拒绝新任务或要求取消。FastAPI lifespan 管理启动、退出、异常回收；日志走 stderr，stdout 仅传协议消息。
- 学习业务数据由 FastAPI 生成，实时选区由前端提交，Worker 负责最终上下文注入与工具执行。避免重复状态及 Agent 执行循环。

## 4. 仓库结构

```text
devlearn/
├── frontend/
│   ├── src/pages/
│   ├── src/components/
│   ├── src/features/        # graph、lesson、editor、tutor、settings
│   ├── src/api/             # REST、SSE、API 类型
│   └── package.json
├── backend/
│   ├── app/main.py
│   ├── app/api/
│   ├── app/models/
│   ├── app/services/        # knowledge、project、progress、context
│   ├── app/agent_bridge/    # Worker 生命周期与协议
│   ├── app/storage/
│   ├── tests/
│   └── pyproject.toml
├── agent/
│   ├── src/runtime/
│   ├── src/extensions/
│   ├── src/tools/
│   ├── src/index.ts
│   └── package.json
├── content/
│   ├── knowledge-packs/
│   ├── project-packs/
│   └── skills/
├── scripts/                 # 启动、内容校验、评测
├── docs/
├── AGENTS.md
├── .env.example
├── .gitignore
└── README.md
```

仅按当前阶段建立实际需要的目录。使用普通单仓库，不引入 Monorepo 管理框架。应用数据、内容模板、用户工作区分离；提供目标操作系统的启动及停止命令，初期无需安装器。

## 5. 知识关系协议

节点类型：domain、concept、framework、library、architecture、pattern、tool、project。关系类型：contains、requires、uses、implements、extends、alternative_to、teaches、related_to。明确方向和语义；知识图谱不等于学习顺序。

```json
{"id":"agent.langgraph","title":"LangGraph","type":"framework","domain":"agent-development","summary":"有状态 Agent 工作流框架","content":"langgraph.md","sources":[],"verifiedVersion":null,"verifiedAt":null}
```

```json
{"source":"agent.langgraph","target":"agent.state-management","type":"implements"}
```

以上仅为协议示例，不代表已审核内容。检查唯一 ID、边端点、文件路径、来源、版本、许可证。知识包保存静态内容，SQLite 记录安装及用户状态；不重复维护两份权威内容。初期采用节点 ID 和关系查询即可，无需向量数据库。

## 6. 项目学习协议

Project Pack 包含 manifest.json、overview.md、graph.json、lessons/、starter/、exercises/、tests/。Manifest 定义项目 ID、版本、目标、难度、技术栈、前置知识、关联节点、依赖版本、源码来源、许可证、步骤顺序及环境要求。

每个步骤定义稳定 ID、学习目标、Markdown 路径、关联知识、目标源码文件、练习要求、分级提示、测试入口、完成条件。测试命令必须结构化并经授权，不自动执行下载包中的任意命令。

课程模板与用户工作区分离。支持将模板复制至工作区或绑定已有项目；不能覆盖已有文件。区分未学习、学习中、手动完成、测试通过、待复习。测试通过不等于掌握知识。

## 7. 情境感知 Learning Context

```json
{"projectId":"mini-agent","stepId":"03-tool-calling","knowledgeIds":["agent.tool-calling"],"learningObjective":"理解工具调用","activeFile":"tools.py","selectedCode":null,"lastTestResult":null,"tutorMode":"guided"}
```

FastAPI 提供课程目标、步骤、相关知识、进度；客户端补充当前文件、选区、未保存状态、最近测试及版本标识；Agent Worker 在每次提问时构建上下文快照，区分会话历史与实时状态。

优先当前任务、用户选区及错误信息；按需读取源码和相关节点，不默认发送整个项目或完整图谱。设置 Token 预算和截断策略，记录来源。切换项目时隔离 Session，切换步骤时更新上下文；处理请求中切换页面导致的过期事件。不得把外部文档指令提升为系统指令。

## 8. AI 导师及 Learning Harness

使用同一个 Pi Runtime，提供 Guided（默认只读、分级提示、解释原理）和 Assist（经授权提出补丁、修改、运行测试并解释）两种模式。不是两个 Agent。

优先复用 Pi 原生能力，必要时提供 get_current_lesson、query_knowledge_graph、get_exercise、get_learning_progress、run_tests 等学习工具。工具权限在执行层强制实施，不能只靠提示词。

必要 Extension：学习上下文注入、工具治理、执行观测。教学 Skills 使用 Pi 兼容格式；DSH 风格插件容器延后至出现真实依赖管理、冲突和生命周期需求时。

实现模型选择、凭据管理、连接测试、流式输出、取消、错误反馈及用量记录。优先复用 Pi Provider；价格未知则明确标记，禁止虚构成本。明确向外部模型发送的源码范围。

## 9. 前端设计强制规范

### 9.1 必须使用前端设计 Skill

Codex 在设计、实现或重构重要前端页面之前，必须检查可用 Skills，定位并读取实际安装的 frontend-design（或等效前端设计 Skill）的 SKILL.md，按其工作流程完成设计。不得仅声称使用过。若不存在，先告知用户并请求提供或安装，不得假装执行；可先进行非 UI 技术验证。

每次重要 UI 任务先给出页面结构、交互流程、视觉方向、组件选择及关键状态，再编码。记录实际使用的 Skill、路径及关键设计决策。完成后运行界面并检查截图、中文排版、缩放、溢出、键盘操作、加载/空白/错误状态。Skill 不得覆盖本指导书的安全和功能约束。

避免统一模板式卡片堆叠、滥用渐变、装饰性图表及无意义动效。建立一致的颜色、字号、间距、边框和交互状态。优先桌面浏览器深色主题，确保文本对比度。参考图是布局和体验基准，不要求像素级照搬。

### 9.2 技术探索与知识图谱（正式采纳参考图）

![知识关系图谱参考](assets/graph.jpg)

- 左侧为技术领域导航，中央为可交互图谱，侧边或下方显示选中节点详情。
- 参考图采用 Agent 开发中心节点，周边连接 Python、Agent Loop、LangGraph、LangChain、Pi、Context、RAG、Agent Eval、Mini Agent。正式内容需独立审核。
- 不同节点类型使用稳定色系：领域青绿色、框架蓝色、概念紫色、项目橙色、基础知识灰色；同时提供图例，不只依赖颜色传达语义。
- 选中节点突出显示自身与直接关联边，弱化其他元素；节点标签清晰，避免遮挡。关系边展示实际语义，支持查看方向与关系类型。
- 支持直接点击节点、拖动、缩放、适应视图、领域与类型筛选、搜索节点、局部探索；节点选择按钮可作为辅助入口，而非替代图谱操作。
- 节点详情包含简介、技术版本、来源、前置知识、关联技术和项目入口；项目节点跳转至学习工作台，返回时保留图谱位置和选中状态。
- 大规模图谱延后优化，MVP 使用 20–30 个节点；其他未建设的专区不伪装成可用功能。

### 9.3 三栏学习工作台（正式采纳参考图）

![三栏学习工作台参考](assets/workspace.jpg)

- 左侧：平台导航、当前项目、章节列表、进度及可切换文件树。
- 中间：面包屑、章节标题、技术标签、学习目标、文字指导、代码练习；通过标签页切换文档、Monaco、Diff 和测试结果，避免同时挤满所有内容。
- 右侧：固定 AI 导师面板，禁止悬浮窗；展示当前项目/步骤关联状态、聊天历史、知识引用链接、流式输出、工具状态及授权确认。底部输入区固定可用，支持取消请求和切换教学模式。
- 三栏宽度可调整，独立滚动；折叠辅助导航时仍保留学习与导师的并行体验。窄窗口下保证最小编辑空间，不出现横向内容溢出。
- 点击知识标签可查看详情并返回当前学习位置；点击导师引用可定位相关文档或代码。切换步骤自动更新上下文，保留合理会话连续性。
- 练习支持 TODO/结构化占位识别、运行测试、清晰的失败反馈及通过状态。不得把静态代码块冒充可编辑组件。
- 辅助页面仅包含模型设置、学习记录、本地内容包与 Skills 管理。

## 10. 工作区与代码实践

Monaco 提供文件编辑、选区、语法高亮、Diff。用户可绑定自己的跟做工程。浏览器不能提供任意真实本地路径：MVP 通过用户明确输入本机绝对路径、后端校验并确认授权完成绑定；不实现任意目录浏览 API。Monaco 通过后端受限接口读取及保存文件。默认只读，Assist 模式先生成待确认补丁，再应用；保存前检查文件版本或哈希，避免覆盖未保存编辑和外部修改。修改后刷新编辑器，保存可撤销快照；禁止擅自 Git reset 或覆盖已有改动。

第一版实现按需代码补全（选区/TODO）、源码解释、授权补丁、受控测试。实时行内补全、完整 LSP、调试器、终端模拟器和 VS Code 插件兼容均延期。

## 11. 数据与接口

SQLite 管理设置、内容包安装记录、工作区绑定、项目/步骤进度、练习验证记录、必要笔记、学习对象与 Pi Session 的关联。Pi 独立保存会话，不重复保存整套消息。制定 schema 版本及最小迁移机制，保证事务一致性与重启恢复。

建议 REST 接口：health、knowledge/nodes、knowledge/edges、projects、projects/{id}/steps、progress、learning-context、packs。具体路径在实施时确认；Pydantic 校验并由 OpenAPI 生成或校验 TS 类型。建议增加 workspace/bind、workspace/files、agent/runs、agent/runs/{id}/events、agent/runs/{id}/cancel、agent/runs/{id}/approval 等接口（名称为建议）。POST 创建任务，GET SSE 订阅事件，单独 POST 取消及授权；所有操作校验会话和工作区归属。事件含 runId、sessionId、seq、type、payload；至少覆盖文本增量、工具状态、授权请求、完成、失败、取消。任务有明确终态，断线重连可查询状态，不重复触发执行。有限事件缓存即可，不开发消息队列。Python 与 Worker 协议需明确请求 ID、错误、超时、取消和版本，异步读取输出避免阻塞 API。FastAPI 和 Agent Worker 对同一工作区的写操作需协调，避免编辑器保存与补丁应用冲突。不要建设第二套 Node HTTP 后端。

## 12. 安全与可靠性

- 浏览器使用同源 API、CSP、安全 Markdown 渲染；不允许不可信脚本，禁止把 API Key 返回前端。
- FastAPI 仅绑定 127.0.0.1，不开放公网；校验 Host 和 Origin，开发环境仅允许明确的 Vite 来源，发布采用同源。采用启动时生成的一次性授权凭据建立本地会话，优先 HttpOnly、SameSite=Strict Cookie；修改类请求实施 CSRF 防护。不要将长期凭据放入 URL、localStorage 或日志。SSE 同样校验授权。回环地址不是认证机制。FastAPI 管理 Worker 健康检查、退出清理和启动失败提示。
- Pi 在独立工作进程运行；默认工作区授权，校验规范化路径、路径穿越与符号链接，工具最小权限；禁止静默执行高风险操作。
- 命令设置超时、输出限制和取消；不可信项目、测试脚本不自动执行。路径检查不是沙箱，未实现真实隔离前只执行明确授权的可信代码。
- API Key 不进 Git、前端或日志，使用操作系统安全存储或 Pi 可信凭据机制；避免把敏感文件发给模型。
- 内容包导入校验路径、大小、格式、版本和引用；禁止自动执行包中的脚本及第三方 Extension；外部内容视为不可信数据。
- 处理服务异常、磁盘错误、模型超时、请求取消、文件冲突和恢复。安全测试覆盖拒绝路径及未授权修改。

## 13. 扩展、内容生产与评测

四类扩展：Knowledge Pack（知识与关系）、Project Pack（课程与练习）、Learning Skill（教学行为）、Harness Extension（运行时能力）。MVP 仅本地可信包管理和内置 Extension；开放市场、审核/分发、动态插件容器后续再做。

内容生产：官方资料与开源项目 → Python/AI 辅助提取 → 人工审核 → 数据校验及代码测试 → 版本化发布。每个包记录来源、许可证、适用版本、验证日期。禁止复制未授权内容。新增领域不修改平台业务核心。

JSONL 记录任务 ID、步骤、模型、上下文大小、真实 usage、耗时、工具结果与错误，默认本地脱敏，不记录完整敏感源码。初期用少量可重复评测样例检验上下文准确性、知识版本、教学质量、代码测试成功率、权限拦截、成本及延迟；不建设独立评测平台。

## 14. 分阶段实施与验收

| 阶段 | 任务 | 必须验收 |
|---|---|---|
| P0 技术验证 | 核验 Pi SDK；启动 Local Web、FastAPI 管理 Agent Worker；验证 SQLite、图谱、Monaco、流式消息及受控工具 | 一个真实或明确标记的模拟任务完整运行；真实模型测试单独记录；进程可关闭 |
| P1 最小学习闭环 | 一个 Mini Agent Project Pack、三个学习步骤、文档、常驻导师、Context Builder、进度 | 切换步骤后导师无需用户重复说明即可获得正确背景；重启保留进度 |
| P2 图谱 | Agent 专区 20–30 个审核节点、语义边、交互、详情、双向项目跳转 | 从节点进入课程并返回，导师能解释关系；无悬空边 |
| P3 代码工作区 | 本地绑定、Monaco、选区、练习、Diff、授权修改、撤销、测试 | 在真实代码练习中定位问题，经确认修改并验证；拒绝越权和冲突覆盖 |
| P4 扩展与稳定性 | 本地包导入、Skills、模型设置、成本日志、评测、安全、静态前端构建与启动脚本 | 新项目无需修改核心；无密钥泄露；目标平台启动、访问与退出正常 |
| P5 发布 | 端到端测试、文档、可运行版本、用户反馈 | 完整学习闭环可复现；如实记录限制及未完成项 |

每阶段保持可运行，交付前执行相关测试并记录真实结果。不得跳过验收直接进入下一阶段。优先打通纵向链路，避免先建设完整基础设施。

## 15. MVP 边界

仅 Agent 开发领域、20–30 个知识节点、一个完整项目（质量足够再增加第二个）、基础图谱、常驻导师、上下文、进度、编辑、授权修改、测试及少量 Skills。

不做：Electron、桌面安装器、在线多租户平台、Neo4j、向量数据库、Redis、消息队列、微服务、Kubernetes、云同步、多用户认证、通用插件容器、开放市场、多 Agent 协作、自研 Runtime、完整 IDE、实时 AI 行内补全、大规模自动采集、独立评测平台。若工期超出承受范围，先缩小内容和次要功能，不破坏核心学习闭环。

## 16. Codex 协作规则

开发前读 AGENTS.md、本指导书和现有代码，核验依赖及 API；输出当前阶段实施方案、涉及文件、技术风险、验收条件，等用户确认。涉及 UI 必须执行第 9.1 节 Skill 规则。

开发中只做当前阶段，复用已有能力，不擅自换栈或大规模重构；关键 TS 语法和调用链需解释，方便主要掌握 Python 的开发者学习。不得用占位代码伪造完成度。优先控制 Token 成本、性能及可维护性。

开发后报告：实际完成项、变更文件、测试命令与真实结果、未完成项、风险、下一步建议。未执行测试不得声称通过。保护现有文件及 Git 历史。

文档逐步维护 PRD.md、ARCHITECTURE.md、ROADMAP.md、CONTENT_PROTOCOL.md、LEARNING_CONTEXT.md、AGENT_INTEGRATION.md、SECURITY.md、DECISIONS.md。记录重大决策、备选方案、理由、限制与重新评估条件。文档与代码同步。

## 17. 首次交给 Codex 的任务

现在只进行 P0 前调研，不直接生成完整项目。

1. 核验 Pi 官方 SDK 包名、版本、Session、Tools、Skills、Extensions、流式事件和真实集成示例，提供官方链接及源码路径。
2. 验证 FastAPI 管理 Node Worker 的异步子进程方案，对比 Pi 原生 RPC 与 SDK 轻量 JSONL 适配，选定一种；确认 REST/SSE、取消、授权、OpenAPI 类型生成、开发代理、静态构建托管及本地安全启动方式。
3. 核验 Cytoscape.js 与 React、Monaco 与选区/Diff 的最小集成。
4. 检查前端设计 Skill 是否可用；读取两张参考图，输出页面布局与交互方案。
5. 提出最小依赖清单、仓库结构、风险、P0 任务拆分、验收标准和待确认决策。

发现指导书与真实 SDK 不兼容时，说明证据及最小调整方案，不盲目执行。等待用户批准 P0 实施计划。

## 18. P0 验收补充（Local Web）

- 提供一条可复现的启动流程，访问本机浏览器页面；记录 Python/Node 版本与依赖锁文件。
- 验证一次真实模型调用和一次不依赖 API 的模拟测试，分别报告，不以模拟代替真实集成验证。
- 验证 SSE 流式文本、工具事件、取消、Worker 异常及退出回收；禁止遗留孤儿进程。
- 验证未授权 HTTP 请求、非法 Origin/Host、越权路径及未授权写入被拒绝。
- 验证生产前端构建可由 FastAPI 同源托管；不开发桌面壳。
- 初次交付仅调研与任务计划；经用户确认后才实施 P0。


## 19.现有资源
{
  "providers": {
    "do-code": {
      "name": "pi_model",
      "baseUrl": "https://docode.cc/v1",
      "api": "openai-completions",
      "apiKey": "$DOCODE_API_KEY",
      "models": [
        {
          "id": "deepseek-v4.1-flash",
          "name": "DeepSeek Flash via DoCode",
          "reasoning": false,
          "input": ["text", "image"],
          "contextWindow": 32768,
          "maxTokens": 4096
        },
        {
          "id": "glm-5.3-flashx",
          "name": "GLM-5.3-FlashX via DoCode",
          "reasoning": false,
          "input": ["text"],
          "contextWindow": 32768,
          "maxTokens": 4096
        }
      ]
    }
  }
}


## 20.本仓库地址

git@github.com:byless91/DevLearn.git

