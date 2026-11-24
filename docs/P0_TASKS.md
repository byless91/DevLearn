# P0 实施任务书

**阶段状态：用户已于 2026-11-24 签核。** 起点为 `ef3c730`，首次交付为 `545c891`，签核版本为 `eda9bbf`。签核前补验发现开发代理接受错误的 Host 端口，以及 Worker 中断后工具仍显示执行中。两项均已修复并复验。实测结果及限制见 [P0 验收报告](P0_ACCEPTANCE.md)。用户随后批准 [P1 调研与方案设计](P1_TASKS.md)。

目标是在 Windows 本机浏览器观察一次真实导师回复，从请求建立、首个增量、结束到进程退出均可追踪。下面列出的文件是实施时的候选路径。2026-11-22 用户已授权七项任务，逐项执行和记录。所有步骤按编号串行推进；遇到协议或安全假设不成立时记录证据，提交最小调整并等待确认。

## 01 可启动的本地外壳

- **依赖与范围**　从现有资料仓库开始。固定 Python、Node、pnpm 和 uv，创建最小 React 页面、FastAPI lifespan、健康检查和同源开发代理，在 UI 展示后端可达状态。
- **文件与方案**　根目录 pnpm-workspace.yaml、package.json、pnpm-lock.yaml；frontend/package.json、src/App.tsx、vite.config.ts；backend/pyproject.toml、uv.lock、app/main.py、app/security.py。仅监听 127.0.0.1，固定开发端口，启动时在本机终端显示短时一次性配对码，用户在页面提交后由后端建会话，所有业务 API 验证 Cookie。
- **验证与通过条件**　记录版本、启动/停止命令。测试配对码重复和过期、错误 Host/端口、错误 Origin、无会话 SSE、无 CSRF 的 POST。合法浏览器能访问受保护 health，拒绝请求不创建任务。风险是开发代理改写头，须通过真实开发端口重复测试。

## 02 Worker 及结构化协议

- **依赖与范围**　接续 01。构建 agent/src/index.ts，FastAPI 直接启动 Node 与构建后的绝对入口。只允许一个进程、一个活动任务；引入版本 1 握手、ready 和关闭。
- **文件与方案**　agent/package.json、tsconfig.json、src/protocol.ts；backend/app/agent_bridge.py、app/models.py。异步独立读 stdout/stderr，单写入队列，限制帧长与缓冲；run 的执行协程和读控制消息的循环分开。测试模式明确标记 simulated，输出确定性文本和工具事件。
- **验证与通过条件**　pytest 启动真实 Node 子进程、读握手并关闭；检验中文、跨块 UTF-8、截断帧、版本不匹配、stderr 高频输出和并发 start。违规记录触发可诊断失败；拒绝第二个任务，读控制消息不被第一个任务占用。风险为 Windows 事件循环策略、阻塞 IO 和孤儿进程。

## 03 贯通浏览器至真实模型

- **依赖与范围**　接续 02。FastAPI 接受问题，原子占用任务槽，返回 runId；浏览器立即订阅 SSE。先用同一 API 验证模拟流，再接 Pi 1.6.0 与一个 DoCode 文本模型。
- **文件与方案**　agent/src/session.ts、agent/src/index.ts；backend/app/runs.py；frontend/src/api.ts、src/App.tsx。固定合成课程及选区，构造独立运行目录、显式 Provider、默认禁用通用工具；subscribe 后调用 prompt；统一分配 seq。以 Pydantic 模型导出 OpenAPI，构建时生成 TS REST 类型，显式登记 SSE payload 联合类型，并用实际流样本检查。
- **验证与通过条件**　记录一次无密钥模拟和一次真实调用，各有独立 runId、模式、模型、时间、首个增量及唯一终态；核对请求只含批准的合成材料。模拟用分段延迟能观察至少两次渲染；真实调用记录网关实际分块、usage 可用性或缺失原因。首选 do-code/deepseek-v4.1-flash 的纯文本输入，若不可用记录原因，切换模型前确认。缺凭据、401、模型不存在或流不兼容均需显示可诊断失败。

## 04 工具授权、取消和故障恢复

- **依赖与范围**　接续 03。加入一个只读课程工具与一个无磁盘副作用的受控演示动作（经同意才返回合成练习反馈）。保持项目写入和命令执行关闭。
- **文件与方案**　agent/src/tools.ts、session.ts、protocol.ts；backend/app/runs.py、agent_bridge.py；frontend/src/App.tsx。按调用 ID 唤醒授权等待者，取消同步作废授权。待批、断线、失败均可查询状态。Worker 崩溃后生成新实例标识，旧帧不得影响新 run。
- **验证与通过条件**　用确定性夹具覆盖允许、拒绝、超时、重复批准、错误会话及取消和批准竞态，检查工具执行次数；单测加一次 Pi 会话级受控工具调用以检验真实扩展路径。分别在流式输出和等待批准时取消；模拟进程崩溃、连续重连、缓存过期、模型失败、关闭服务。每次只有一个终态，旧 run 不重放，恢复后可发新任务。硬退出后用 Windows 进程列表核对原 PID 已消失。重点风险是误把重试边界认作任务完成。

## 05 SQLite 与会话归属

- **依赖与范围**　接续 04。通过标准库 sqlite3 建立一版 schema，用合成项目、工作区和步骤记录状态、run 归属及 Pi session 引用。练习语义不扩展为课程平台。
- **文件与方案**　backend/app/storage.py、runs.py；agent/src/session.ts。使用事务、唯一键和 schema 版本；相同变更重试幂等。Pi 历史由 Pi 存储。后端重启把尚无终态的旧任务标记中断并释放活动槽。
- **验证与通过条件**　写入后关闭并重启，读取仍一致；同一课程两个绑定不串历史。第 3 步提问后切第 4 步，流仍归原任务，返回第 3 步可看结果。磁盘错误或事务回滚时不得显示保存成功。用 pytest 的临时目录和独立数据库重复验证。

## 06 图谱与编辑器验证

- **依赖与范围**　接续 05。一个小图包含三类节点和两种关系，直接点选关联步骤。中栏采用一个内存 Python 文件和一份原稿验证编辑、选区和 Diff，右栏仍可向导师提问。
- **文件与方案**　frontend/src/Graph.tsx、Editor.tsx、App.tsx；vite.config.ts。按调研中的技能及两张 JPG 定结构。生命周期内管理 Cytoscape 实例、Monaco model、订阅及 Web Worker。快照固定文件标识、版本和选区，只传必要文本。
- **验证与通过条件**　手检选择/清除、方向和关系标签、缩放、切换文档与 Diff、脏选区与返回原步骤；React 开发模式反复挂载后一次点击只触发一次选择。浏览器记录窄窗口、中文、键盘操作和失败态截图；合成文件原稿不受修改。风险是容器尺寸为零、重复订阅及 Monaco 资源在 build 后断链。

## 07 同源交付与整体验收

- **依赖与范围**　接续 06。只在这一步补充可复现入口和验收记录，构建前端并在 FastAPI 提供静态资源。验证开发与构建两种模式。
- **文件与方案**　backend/app/main.py、README.md、确有必要时 scripts/ 下的启动/停止脚本。API 路由优先，前端资源与用户目录隔离。单实例启动，二次启动端口冲突须显示明确原因。
- **验证与通过条件**　新终端依据 README 用锁文件恢复依赖，运行前后端相关测试、类型检查和构建，停止 Vite 仍可完成一轮提问并加载编辑器；退出后端时无残留 Worker。记录 OS、锁文件、命令、真实输出及失败项。风险是开发代理掩盖真实同源、静态路由或 CSP 问题。

## 交付签核清单

以下勾选对应本机 P0 验证结果。逐任务证据、运行命令、成功与超时记录见 [P0 验收报告](P0_ACCEPTANCE.md)。产品阶段签核由用户决定。

- [x] Windows 启动、配对、访问、关闭，生产构建和编辑器 Worker 同源可用。见 test_launcher.py 与浏览器验收。
- [x] React → FastAPI → Node/Pi → DoCode → SSE → React 的真实样例与离线模拟分别验证。见报告中的生产 Edge runId。
- [x] 文本、工具、授权、取消、错误、重连和唯一终态通过 test_runs.py、test_controls.py 与浏览器验收。重试提交使用原任务，重复批准被拒绝。供应商扣费须以账单为准。
- [x] 非法 Host/Origin、缺少会话或 CSRF、越权路径、错误工作区、过期授权与写入请求均被拒绝。见 test_security.py、test_acceptance.py、approval.test.mjs。
- [x] SQLite 重启恢复、原生 Pi 会话隔离及旧回答的步骤归属通过 test_history.py、session.test.mjs 与浏览器验收。
- [x] 图谱直接选点、语义边、编辑、选区、Diff、窄屏导师输入通过 Edge 验收。
- [x] Worker 崩溃、模型超时、页面断开和服务退出已有覆盖。见 test_controls.py、test_acceptance.py 和指标日志脱敏测试。
- [x] 关键 TypeScript 调用链、测试结果及残余限制已写入交付报告。最终签核版本见本页开头。
