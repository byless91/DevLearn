# DevLearn · P0 前置调研

调研日为 2026-11-22。本文供实施前评审。依据为 V1.2 指导书、两张参考图、本机工具版本、上游发布元数据、版本化源码和官方文档。未安装项目依赖、启动 Worker、发送模型请求或运行代码实验。文中的协议、阈值和文件名属于 DevLearn 的拟议设计。

## 产品与领域边界

目标用户是希望把工程概念落实到可运行代码的学习者。典型路径是从 Agent Loop 的关联图找到 Mini Agent 项目，进入工具调用步骤，在编辑器中选中不能理解的一段代码提问，再依据提示修改、运行受控测试、回看知识点和进度。关系边解释技术之间的联系；课程步骤的先后由 Project Pack 单独定义。两者不能互相推导。

| 术语 | 在学习过程中的含义 |
|---|---|
| 知识节点 / 语义边 | 有稳定标识的知识对象，以及它与另一个对象之间有类型、有方向的关系 |
| 项目包 / 工作区 | 一套可复用的项目课程模板，以及学习者做这套练习的具体目录。一个模板可以对应多个练习目录 |
| 步骤 / 学习进度 | 步骤给出目标、练习和完成条件；进度记录学习者实际到达的状态。手动完成与测试通过分别记录 |
| 导师会话 / 提问任务 | 前者承接同一课程和工作区内的多次交流；后者是针对提问当刻学习情境的一次执行，有唯一终态 |
| 学习情境快照 | 提问时固定的项目、步骤、知识点、文件版本、选区和最近反馈，用于解释“当前代码”指什么 |

**已确认的三个场景。** 同课程换工作区时隔离 Pi 会话；从第 3 步切到第 4 步后，旧回答继续执行并显示在第 3 步，手动取消可中止；P0 真实验收只发内置合成课程和示例选区，验证一个文本模型。切页不解除单任务上限。工作区绑定采用独立 ID，清除绑定再绑定时不得仅凭目录字符串恢复历史。

MVP 只覆盖 Agent 专区、20–30 个审核节点、一个完整项目、常驻导师、代码练习与基础进度。P0 只验证一条导师链路，图谱用少量节点、编辑器用内存文件、SQLite 用一条能恢复的记录。完整三步课程归 P1，内容图谱归 P2，真实文件写入与撤销归 P3，本地包和 Skills 管理归 P4。

### 对指导书的核对

- §14 概览允许用模拟任务展示，§18 要求真实与模拟分别验证。验收采用 §18；缺少凭据或网关不可用时记录阻塞，模拟仍可独立验收。
- §14 将静态托管列在 P4，§18 要求 P0 验证。P0 构建一次并由 FastAPI 同源提供；完整启动分发流程留给 P4。
- §3 和 §11 允许 Worker、编辑器操作同一工作区。建议 P3 让 Worker 产生待审补丁，FastAPI 作为唯一文件提交方复核授权、哈希和编辑器脏状态；两条独立写路径会使撤销和冲突检测失效。待确认。
- §19 的 Provider 数据是配置输入；模型可用性、流式兼容、工具调用和计费仍需真实网关证据。P0 的图谱名称和示例课程也只作测试夹具。

## Pi 能力与集成选择

核验时 npm 的 stable 发布标签 latest 指向 **@earendil-works/pi-coding-agent 1.6.0**，包为 ESM，要求 Node ≥22.19.0。同版本源码位于 earendil-works/pi 的 v1.6.0 标签。批准实施后在 agent 包目录执行 `pnpm add --save-exact @earendil-works/pi-coding-agent@1.6.0`。SDK 已依赖同版本的 pi-ai、pi-agent-core；仅在直接导入相应包时声明其直接依赖。[发布元数据](https://registry.npmjs.org/@earendil-works/pi-coding-agent/1.6.0) · [迁移公告](https://pi.dev/changelog/2026/5/7/pi-has-a-new-home) · [入口源码](https://github.com/earendil-works/pi/blob/v1.6.0/packages/coding-agent/src/core/sdk.ts)

| 能力 | 复用的 Pi 接口或行为 | DevLearn 负责的部分 |
|---|---|---|
| Session 与 Loop | createAgentSession 创建会话，session.prompt 驱动执行；SessionManager 管理历史及恢复；session.dispose 释放旧实例 | 显式模型与目录、projectId + workspaceId 的映射、切换时重新订阅。P0 可用合成工作区，持久化集成单独验证 |
| 文本与工具事件 | 提问前 session.subscribe；message_update 内 text_delta 为增量，message_end 提供完整消息。tool_execution_start/update/end 表示工具状态 | 过滤允许的事件与字段，附加 runId、快照归属和 seq，合并文本。原始参数、stderr、推理内容均不直接转发 |
| 完成、错误、取消 | session.abort 等待空闲；agent_end 后可能还有自动恢复，agent_settled 表示不再自动继续 | 结合同一次 prompt 的完成、消息 stopReason、error 和 abort 状态选择唯一终态；单独处理初始化错误、硬超时和进程消失 |
| 只读工具与授权 | customTools 或 Extension 的 pi.registerTool；执行前 tool_call 可拦截，工具能接收取消信号 | 显式工具白名单，执行层复核作用域。授权绑定 run、调用、参数摘要、到期时间并只消费一次；拒绝、超时、取消均不执行 |
| 实时上下文 | 内置 Extension 可在 before_agent_start 附加消息，context 钩子可按请求调整模型可见消息 | FastAPI 解析课程版本，前端上报未保存选区，Worker 将固定快照作为有来源的数据注入。教学规则单独来自受信配置 |
| Skills 与 Extensions | ResourceLoader 加载 SKILL.md 与可执行扩展，支持显式附加路径或内置工厂 | P0 只用随应用发布的资源；隔离 cwd、agentDir，禁用工作区自动发现、MCP、模板与通用命令工具。独立设置 systemPrompt 与 appendSystemPrompt，noContextFiles 只管上下文文件 |
| Provider 与凭据 | ModelRuntime、模型注册表、兼容端点配置、环境变量引用由 Pi 解析 | 受信服务端配置仅选 do-code 的一个文本模型。§19 的 $DOCODE_API_KEY 在此版本是有效引用。校验缺失凭据并脱敏，禁用命令式凭据配置 |
| 用量与成本 | 从已完成 assistant 消息的 usage 分项读取，结合 stopReason 处理异常轮次 | 按消息去重后归到 run，记录模型、输入输出、缓存、耗时；无可靠用量或价格标记未知。网关账单另计 |

相关官方实现及已类型检查的例子：[Session 实现](https://github.com/earendil-works/pi/blob/v1.6.0/packages/coding-agent/src/core/agent-session.ts) · [会话管理](https://github.com/earendil-works/pi/blob/v1.6.0/packages/coding-agent/src/core/session-manager.ts) · [SDK 示例目录](https://github.com/earendil-works/pi/tree/v1.6.0/packages/coding-agent/examples/sdk) · [扩展事件及工具定义](https://github.com/earendil-works/pi/blob/v1.6.0/packages/coding-agent/docs/extensions.md) · [资源发现源码](https://github.com/earendil-works/pi/blob/v1.6.0/packages/coding-agent/src/core/resource-loader.ts) · [模型配置字段](https://github.com/earendil-works/pi/blob/v1.6.0/packages/coding-agent/docs/models-configuration.md) · [配置值解析](https://github.com/earendil-works/pi/blob/v1.6.0/packages/coding-agent/src/core/resolve-config-value.ts)

### 只推荐一条桥接路径

原生 RPC 自带长驻进程、LF 分帧、命令 ID、abort、流式事件和扩展 UI 请求/应答，用固定 TS 扩展也能承载教学逻辑。其 prompt 接受文本和图片，通用命令可执行扩展命令；会话事件通常不携带命令 ID。传递独立的结构化快照、工具许可和业务身份仍需约定可靠的绑定方式。RPC 的优点是上游直接维护进程协议。[RPC 协议](https://github.com/earendil-works/pi/blob/v1.6.0/packages/coding-agent/docs/rpc.md) · [命令定义](https://github.com/earendil-works/pi/blob/v1.6.0/packages/coding-agent/docs/rpc-commands.md) · [实现](https://github.com/earendil-works/pi/blob/v1.6.0/packages/coding-agent/src/modes/rpc/rpc-mode.ts)

**建议采用固定版本 SDK 的轻量 JSONL Worker。** 在同一条 start 记录携带 runId、快照和用户问题；受信扩展闭包读取该次任务的快照。Worker 主动构建受限资源和工具集，FastAPI 只理解 DevLearn 的少量事件。代价是自有分帧、背压、取消、版本协商和故障测试。若教学适配日后只剩纯文本，才重评 RPC。P0 仅实现推荐路径。[SDK 生命周期与订阅](https://github.com/earendil-works/pi/blob/v1.6.0/packages/coding-agent/docs/sdk.md)

## 最小运行架构和数据流

```text
浏览器 React ── POST /api/runs（问题、步骤、选区、文件版本）
                  ↓
FastAPI ── 校验本地会话和归属 → 从内容夹具、SQLite 补全快照
                  ↓ start（UTF-8 JSONL / stdin）
长驻 Node → 受信 Learning Harness → Pi Session → DoCode 模型
                  ↓ 文本、工具、审批、终态（JSONL / stdout）
FastAPI ── 有界事件缓存 → GET /api/runs/{id}/events（SSE）→ React
浏览器 ── POST cancel 或 approval → FastAPI → 同一 Worker
```

FastAPI 在 lifespan 中用 asyncio.create_subprocess_exec 执行绝对路径 node + 已编译 JS；启动等待 ready，握手比较协议版本和 Pi 版本。Windows 使用支持子进程的 Proactor 事件循环；固定 Uvicorn 0.54.0、单 worker、loop asyncio、关闭后端 reload，开发 HMR 交给 Vite。每个管道一个持续读取者，stdin 单写者 await drain；stdout 只收 LF 分帧的完整对象，stderr 独立排空并脱敏限量，禁止让慢浏览器阻塞读取。关停先取消、关闭 stdin、等退出；超时 terminate 并 wait。P0 工具不启动额外子进程；若要保证强杀父进程也能回收，应验证 Windows Job Object 的 kill-on-close 或等价的整树回收。仅用 lifespan 无法覆盖父进程被强杀。[Python 子进程](https://docs.python.org/3/library/asyncio-subprocess.html) · [Uvicorn Windows 源码](https://github.com/Kludex/uvicorn/blob/0.54.0/uvicorn/loops/asyncio.py) · [FastAPI lifespan](https://fastapi.tiangolo.com/advanced/events/) · [Windows Job Object](https://learn.microsoft.com/en-us/windows/win32/procthread/job-objects)

协议 v1 建议双方都验证请求 ID、版本、记录大小、字段类型和任务归属。控制请求为 start、cancel、approval、shutdown，响应按 requestId 匹配；通知由 ready、文本、工具、待批准、终态组成。单任务槽在创建 run 时原子占用，忙时返回 409。相同客户端提交键返回已有 run，传参不同则拒绝。Worker 启动或通讯失败应让等待者收到明确结果，重新启动仅接受新任务，避免重试产生第二次模型费用。

FastAPI 把 Worker 通知转换为 {runId, sessionId, seq, type, payload}，每个 run 的 seq 单调递增。HTTP POST 返回 runId 前建立缓存，GET SSE 校验所有者、使用 id=seq，订阅和回放衔接处去重。服务保存有限事件及当前完整回复和工具状态；事件缺口超出窗口则刷新快照并从快照 seq 续订。浏览器 EventSource 自动重连带 Last-Event-ID，页面刷新从显式游标或状态快照恢复。结束时客户端 close，点击取消单独 POST；浏览器断线只取消订阅。FastAPI 原生 EventSourceResponse 支持心跳。Pydantic 以 type 为鉴别字段，导出 app.openapi()，openapi-typescript 生成 TS；SSE 的 JSON 是另一层运行时输入，必须验证判别字段并处理未知版本。[FastAPI SSE](https://fastapi.tiangolo.com/tutorial/server-sent-events/) · [EventSource 规范](https://html.spec.whatwg.org/multipage/server-sent-events.html) · [OpenAPI 导出](https://fastapi.tiangolo.com/how-to/extending-openapi/) · [TS 类型生成](https://openapi-ts.dev/cli)

TS 调用链可从三处读起。控制循环收到 start 后保存快照并发起异步 prompt，继续读取 cancel/approval。session.subscribe 的回调根据 event.type 收窄联合类型，仅在 message_update 内继续检查 text_delta。finally 解除订阅、清理待批准操作并释放运行资源。进程与会话分别管理，因此取消提问后可以继续使用同一门课的导师会话。

### 建议的协议边界与失败判定

| 边界 | P0 初值（首次实测后可调整） | 触发后的动作 |
|---|---|---|
| 启动与帧 | ready 等待 15 秒；单帧最多 256 KiB，按字节拆 LF 再解码 UTF-8 | 超时或非法帧使 Worker 失效，释放等待者，关闭并回收该进程 |
| 快照与历史 | 选区最多 8 KiB，错误摘要最多 2 KiB；记录被截断字段，在模型窗口内另留输出预算 | 优先保留当前问题、选区和步骤目标；超出预算提示用户缩小范围 |
| 授权与取消 | 授权最多等 60 秒；取消后给 Worker 5 秒退出当前任务 | 到期即拒绝；取消未响应则回收 Worker，保存中断原因，重新握手后才接受新 run |
| SSE 重放 | 每个 run 至多 256 个近期事件且总计至多 1 MiB；完成后保留 5 分钟 | 淘汰前缀后从状态快照恢复；最多保留规定字节的回答，达到限制发出明确截断状态 |

提问文本按普通学习者输入传递，避免 SDK 将不受信输入解释成扩展命令或模板。握手时核对 session.getActiveToolNames()；若超出白名单则中止启动。服务端只接受内置模型与资源路径。会话级测试应断言恶意工作区中放置的 AGENTS.md、扩展和提示文件均未加载。对话记录由 Pi 管理，业务日志独立；模型缺价时不可把零成本默认值作为真实价格。[SDK 源码](https://github.com/earendil-works/pi/blob/v1.6.0/packages/coding-agent/src/core/sdk.ts) · [上游工具示例](https://github.com/earendil-works/pi/blob/v1.6.0/packages/coding-agent/examples/extensions/hello.ts) · [Pi 消息与 usage](https://github.com/earendil-works/pi/blob/v1.6.0/packages/coding-agent/docs/message-types.md)

## 前端可行性与布局

本轮完整读取 ~/.codex/skills/frontend-design/SKILL.md，并与两幅原图核对。graph.jpg 的虚线选中环、亮起的一跳边和下方详情给出“我选中了什么”的答案。workspace.jpg 同时呈现工具调用练习、关联文件和导师输入框。原图的导航按钮、示例课程数和窗口装饰仅用来理解交互；首屏优先留空间给图与练习。

```text
探索   领域和筛选 │ 可缩放的关系图            │ 节点详情 → 关联项目
学习   章节 / 文件 │ 目标、文档 / 编辑 / Diff │ 已关联步骤、导师记录
                 │ 测试反馈                 │ 工具确认、输入、取消
```

画布 #151922，侧栏 #1D222D，正文 #E7EAF0；选择环 #38BCAE，框架 #609BE8，项目 #E9A751。概念与基础分别用紫、灰并附类型文字，边以箭头和关系名表达方向。正文采用系统中文字体，代码用本机等宽字体。正文、树和聊天左对齐。三栏初始建议 220px / 弹性中栏 / 320px，可拖动、独立滚动，窄屏先折叠左树，再用明确切换入口保留导师和未提交输入。与参考图复核后将测试、Diff 放入中栏标签，避免压缩实际编辑空间。

- **图谱**　React ref 持有容器，effect 创建 Cytoscape 实例。元素具有稳定节点 ID 及边的 source/target/type；tap node 同步选择 ID，突出相邻元素，点击背景清选。方向布局只用于合适的有向子图，环和对等关系不得画成课程顺序。销毁时移除订阅和实例；返回时恢复选中、缩放和平移。提供键盘列表和类型图例。[Cytoscape API](https://js.cytoscape.org/) · [React effect](https://react.dev/reference/react/useEffect)
- **编辑器**　用受控 URI 标识 workspaceId + 文件，在 Monaco model 中保留缓冲。getSelection 与 model.getValueInRange 取得未保存选区，model.getVersionId 标识编辑快照；磁盘冲突另用后端哈希。createDiffEditor 配 original/modified 两个 model。采用 Vite 本地 ESM Worker，按语言引入并在工作区关闭时 dispose；首次验收 Python 文本编辑与着色，语言服务另定。[Monaco API](https://microsoft.github.io/monaco-editor/typedoc/) · [ESM 集成](https://github.com/microsoft/monaco-editor/blob/main/docs/integrate-esm.md)
- **导师**　小规模状态用 React reducer，按 runId 和 seq 归并文本、工具、授权与终态。先展示所属项目/步骤和正在接收的文本，按帧批量刷新。切页保留流归属和输入草稿。工具等待批准、正在取消、断线重连及失败各给出可操作的反馈。
- **交付**　Vite 的 /api 开发代理指向固定回环端口，显式允许受信开发 Origin；生产由 FastAPI 在 API 路由之后挂载构建资源。检查深链接、资源 404、Monaco Worker 路径、流式响应不缓冲。CSP 对本地脚本、Worker 和连接做最小放行，Markdown 禁用原始 HTML，过滤链接协议。[Vite 代理](https://vite.dev/config/server-options.html#server-proxy) · [FastAPI 静态文件](https://fastapi.tiangolo.com/tutorial/static-files/)

## 依赖建议与最小仓库

| 位置 | 实施候选与验证方法 |
|---|---|
| 本机 | 实测 Python 3.13.12（sqlite3 链接 SQLite 3.51.1）、Node 24.14.0、uv 0.11.28。pnpm 命令存在，Corepack 查询 registry 时 DNS 失败，未确定实际 pnpm 版本；实施时固定可用发行版到 packageManager 并记录实际版本 |
| 后端 | 首选 FastAPI 0.165.0、Uvicorn 0.54.0、符合 FastAPI 元数据的 Pydantic 2.x，pytest 作测试依赖；uv 解析后提交精确 uv.lock。SQLite 用 Python 标准库，无独立服务。[FastAPI](https://pypi.org/project/fastapi/0.165.0/) · [Uvicorn](https://pypi.org/project/uvicorn/0.54.0/) |
| 前端 | React 与 react-dom 同为 19.3.0，Vite 8.3.8，Cytoscape 3.34.3，Monaco 0.55.1。TypeScript、React 类型、Vite React 插件、Vitest 依 peerDependencies 配套锁定。Tailwind 4 系和 shadcn/ui 按组件取用；P0 不需要额外图谱包装、全局状态库或 UI 套件。组合兼容性由 typecheck、build 和浏览器验收判定。[React 版本](https://react.dev/versions) · [Vite 发布包](https://registry.npmjs.org/vite/latest) · [Cytoscape 发布](https://github.com/cytoscape/cytoscape.js/releases/tag/v3.34.3) · [Monaco 更新记录](https://github.com/microsoft/monaco-editor/blob/main/CHANGELOG.md) |
| Agent 与契约 | 固定 Pi 1.6.0，TypeScript 编译为 Node ESM；用 openapi-typescript 作开发依赖。pnpm 统一锁定 agent 和 frontend。P0 不引入 ORM、Redis 或单独 SSE 库 |

现有指导书与本轮三份文档保留；实施后仅需 frontend/（入口、图谱、编辑器、API）、backend/（入口、安全、run、bridge、storage）、agent/（入口、协议、Pi 会话、受控工具）及对应测试、根工作区与锁文件。P0 合成内容放测试夹具；正式 content/knowledge-packs 和 project-packs 到 P1/P2 再建。会话、数据库、日志和凭据放用户私有应用数据目录，练习目录独立。各子任务所需文件见 [实施任务书](P0_TASKS.md)。

## 模块、安全和分阶段门槛

| 对象 | 最小实现与风险控制 | 最早验收 |
|---|---|---|
| Knowledge Pack | 静态 JSON + Markdown 为权威内容。检查 ID、边端点和方向、来源、许可证及相对路径；SQLite 仅记安装状态 | P0 图谱夹具；P2 审核包 |
| Project Pack | manifest 明确顺序、步骤 ID、目标文件、受控测试入口和完成条件；模板复制前检查目标为空 | P1 三步；P3 真实模板 |
| Learning Context | 工作区、课程、步骤和文件版本随请求固定。限选区及错误摘要长度、标记来源和截断，预留模型输出预算；过期版本返回可理解提示 | P0 合成上下文；P1 真课程 |
| 进度、会话 | 后端以事务保存业务状态、Pi 会话引用和 schema 版本；恢复中断 run。学习者手动标记与测试结果分别保留 | P0 恢复；P1 学习进度。[SQLite 事务](https://www.sqlite.org/lang_transaction.html) |
| 本地工作区 | 显式绝对根授权，前端仅用绑定 ID 与相对路径。拒绝绝对/UNC/设备路径、父级逃逸、指向外部的符号链接和 junction；P0 验证拒绝路径，P3 再开放受限文件访问。写前重查父目录、目标和版本 | P0/P3 |
| 模型、工具 | 指定可信 Provider 与服务端环境变量白名单，凭据不进前端、argv 或日志。Guided 只读且限制可读对象；P0 只允许内置夹具工具，授权失败关闭。禁止自动发现用户项目扩展或执行包脚本 | P0；P4 设置 UI |
| 补丁与撤销 | 批准界面显示精确 Diff；应用时校验目标、授权及基准哈希。保留原内容和应用后哈希，撤销也检查当前哈希，有脏缓冲或外部改动则中止并展示冲突 | P3 |
| 测试与反馈 | 内置白名单测试 ID 映射固定可执行文件和 argv，限定 cwd、环境、超时、输出和进程树。运行可信练习代码也须展示目标并获得授权，路径验证不能隔离任意脚本 | P0 合成反馈；P3 可信测试 |
| 本地 Skills | 仅受信教学 SKILL.md 可启用，登记版本；内容包导入检验解压目标、体积和引用；可执行 Extension 只随应用发布 | P0 禁自动加载；P4 管理 |
| 日志与评测 | 仅记录脱敏 runId、模型、快照规模、首字延迟、总时长、usage 来源、工具结果码。最小样本覆盖步骤归属、选区、权限拒绝、模型错误。Pi 会话文件本身可能含提示和源码，单独限制访问 | P0 烟测；P4 可重复评测 |

Local Web 的信任边界在浏览器进入本机服务时就已存在。P0 同时要求回环监听、Host/端口白名单、严格校验修改类请求 Origin、短时一次性配对、HttpOnly SameSite=Strict 的 host-only Cookie 和绑定会话的 CSRF header。SSE GET 用同源会话鉴权并复核 run 所有者；状态变更均走 POST。禁开放 CORS、任意代理或任意目录浏览。日志与错误响应分别脱敏，安全凭据不进入 URL。测试包括恶意来源、错误工作区和过期批准的拒绝路径。P1 加课程数据来源标记，P2 审查外链与包引用，P3 验证文件冲突与进程控制，P4 完成导入限额、日志清理和构建 CSP，P5 重跑所有拒绝用例。[Starlette 中间件](https://www.starlette.io/middleware/) · [OWASP CSRF 防护](https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html)

## 已确认的实施决策（2026-11-22）

1. 采用 Pi 1.6.0 和单个常驻 JSONL SDK Worker，每次只接受一个任务。以实际安装及模型验证为准。
2. 首个验收环境为 Windows、单进程 FastAPI、一次性配对码及同源会话 Cookie；配对码限时、限尝试次数、使用即失效。
3. P0 仅允许无文件副作用的受控工具。P3 由 FastAPI 统一提交编辑和已批准补丁，同时防范 Pi 原生写工具及命令间接改写文件。
