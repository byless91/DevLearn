# DevLearn P0 实施与验收报告

实施及复验时间为 2026-11-22 至 2026-11-23，环境为 Windows NT 10.0.26300 和本机 Microsoft Edge。启动、开发模式、真实模型开关和复现命令见 [README](../README.md)。

## 交付结果

学习者可在浏览器配对，点选图谱节点并进入对应步骤，在 Monaco 内存缓冲中编辑、选择代码及查看差异，在右栏执行离线或真实导师任务。任务固定在发起时的课程、工作区和步骤，切页后仍能回到原步骤批准、取消或查看结果。真实调用使用内置合成问题与原稿选区。A/B 是独立的示范工作区，未绑定用户项目目录。

| 子任务 | 交付行为 | 实测证据 |
|---|---|---|
| 01 本机入口 | 回环监听、配对限时 5 分钟、最多尝试 5 次、兑换一次、HttpOnly Strict Cookie、每次修改校验 Origin 和 CSRF。开发来源须显式打开 | test_security.py 两项通过；Vite 生产构建通过。测试校验重复使用、到期、错误 Host/Origin、未认证和缺 CSRF |
| 02 常驻 Worker | FastAPI lifespan 通过绝对 Node 入口拉起一个 Worker，核对 SDK/协议版本，分别读取 stdout/stderr。UTF-8 按 LF 解帧，stdin 等待背压，关闭有超时 | test_worker.py 的握手、忙时拒绝、取消关闭、错误版本、超长和截断帧均通过。ESM 包使用 import.meta.resolve |
| 03 真实导师链路 | POST 创建任务，GET SSE 接收文本、工具和终态。会话历史由 Pi 原生保存；TypeScript 类型由 FastAPI 契约生成 | test_runs.py 覆盖模拟、多段真实回复、拒绝非内置内容及 Last-Event-ID。生产 Edge 的真实调用编号见下表 |
| 04 工具与故障 | current_lesson 读取合成目标，exercise_feedback 等待绑定 run 和调用 ID 的一次性审批，超时 60 秒。模型任务上限 150 秒；主动取消、超时和 Worker 退出分别处理 | test_controls.py、approval.test.mjs、session.test.mjs 验证允许/拒绝、过期/重复批准、取消竞争、Worker 崩溃后新任务、SDK 自动重试边界。真实模型主动调用了反馈工具 |
| 05 SQLite | schema v1、事务、历史状态、最近学习步骤、Pi 会话 ID 与幂等提交键。重启将遗留活动记录标为中断。Pi 以课程+工作区映射独立会话目录 | test_history.py 三项通过；实际 SessionManager 测试验证 A 可恢复而 B 无 A 消息。只读数据库在开始模型任务前拒绝提交 |
| 06 图谱和编辑器 | 四节点、三类型、两种关系，支持直接点选、邻边高亮、缩放与项目跳转。编辑、Diff 和选区真实使用 Monaco。三栏独立滚动，可调侧栏宽度，窄屏切换章节、学习和导师 | test/browser.mjs 在 1440×900、430×840 的 Edge 中验证画布直接点击、选区 POST、编辑后差异行、编辑器 Worker、跨步骤授权归属及页面无横向溢出 |
| 07 同源交付 | 生产只有 FastAPI 与一个 Node Worker。启动器先独占端口，再开启 SQLite 和 Pi。FastAPI 托管 dist、静态字体及编辑器 Worker；CSP 限制连接和脚本来源 | 冻结锁文件离线同步、生产构建、Vite 代理和无 Vite 的生产浏览器均实测。test_launcher.py 使用正式入口复验重复启动；test_acceptance.py 检查父进程消失后子 PID 退出 |

界面依据为指导书两张 JPG 及本机 ~/.codex/skills/frontend-design/SKILL.md。桌面保留章节、练习和导师并列，窄屏保留当前步骤与输入状态。图谱用箭头和文字补充类型色。验收截图在 test-results/dev 和 test-results/production 的 graph.png、workspace.png、narrow.png。已目视检查中文、层级与窄屏布局。

### P0-签核定向补验与修复

补验基线为 `545c891`。实际开发入口 `127.0.0.1:5173` 曾受理携带合法 Cookie、Origin 和 CSRF 的错误端口 Host 请求，返回 200 并创建一条模拟任务。Vite 在代理前增加原始 Host 校验，要求唯一 Host 为 `127.0.0.1:5173`。验收把代理的 TCP 连接导向临时 FastAPI，沿用开发入口和原有转发行为。现有 `8765` 服务与构建产物保留。

- **开发入口授权。** `node --test test/dev-proxy.test.mjs` 在实际 5173 拒绝错误域名、错误或缺失端口和重复 Host，上游计数为 0；缺少整个 Host 头由 HTTP 层返回 400。合法 Host 的请求转发一次。使用独立 FastAPI 的补验再验证配对过期及重用、错误 Origin、未认证 SSE、缺少或错误 CSRF。拒绝矩阵前后 SQLite 行数为 `0 → 0`，合法提交后为 1。单独复验 `Host: 127.0.0.1:9000` 收到 403，行数保持 `1 → 1`。
- **流与工具中断。** 收到第一段正文后取消，观察到 `started → delta → cancelled`，终态仅一次，下一次提问完成。`node test/browser.mjs --dev` 验证正常授权后显示「已结束」，等待批准时取消和 Worker 退出均显示「已中断」。替换 Worker 后授权与回复再次完成，工具显示「已结束」。回归截图在本地 `test-results/dev/tool-cancelled.png`、`tool-interrupted.png` 和 `tool-recovered.png`。
- **协议与界面。** 独立协议驱动以拆分写入验证中文和补充平面字符。Python bridge 的测试子进程累计写出 8 MiB stderr 时仍能响应取消，记录约 0.79 ms。Edge 实测 Tab 焦点及 Enter 导航，CSS 模拟 125% 时桌面与 430 px 窄屏未出现横向溢出，窄屏可将发送按钮滚入视野。隔离的无头 Edge 未能打开原生缩放设置页，原生缩放待验。
- **回归及退出。** 前端 TypeScript 检查和临时目录生产构建通过。Python 聚焦回归 13 项通过，2 项付费模型用例按开关跳过。Edge 验收会话已关闭，临时 FastAPI、Vite 和测试 Worker 均退出。本轮的生产证据为构建与后端回归，生产浏览器闭环沿用此前实测。临时矩阵和进程回收证据在本地 `test-results/p0-signoff-fix/dev-and-browser.json`。

## Agent 调用链与边界

1. React 提交一次性提交键、步骤、工作区、选区和编辑版本。FastAPI 依据内置课程补全学习目标并冻结快照。同键同参数返回原 run，不同参数返回冲突。
2. FastAPI 的 Manager 为唯一执行槽登记 run。Worker 的输入循环只分派控制消息，执行 Promise 独立运行，所以模型正在生成时仍能接收 cancel 和 approval。
3. teach 构建受信模型配置和资源加载器，按课程和工作区恢复原生 SessionManager。createAgentSession 只启用具名教学工具，调用前核对实际活动工具名。
4. runPrompt 先订阅，再执行 session.prompt。TypeScript 根据 event.type 收窄联合类型；文本读取内层 text_delta，usage 只按已结束的 assistant 消息累计。prompt 与 waitForIdle 结束后结合 agent_settled、stopReason 和取消信号选定终态。中间的 agent_end 可以来自即将重试的轮次。
5. FastAPI 为业务事件编 seq，最多保留 256 条、1 MiB；单次回复上限 512 KiB。SSE 支持断线游标和缺口快照。终态落库，脱敏指标写 runs.jsonl，单文件约 1 MiB 后轮转一次。浏览器按任务所属步骤更新界面。

## 真实模型观察

端点来自指导书，模型为 do-code/deepseek-v4.1-flash。首段与总耗时从后端创建任务开始计算，包含 Worker、SDK、网络、Provider 等待，工具任务还包含授权与后续轮次。原始 token 分项按 Pi 返回抄录，缓存列单列。价格不可核实，金额记录为 null。下表是有记录的调用，不能用于推算月度账单或延迟分位数。

| 样例 / runId | 首段 | 总耗时 | 输入 | 输出 | 缓存读 / 写 |
|---|---:|---:|---:|---:|---:|
| 普通问题 · 617d35fe7b9b4af1988ef69fa523c89c | 4.762 s | 5.297 s | 168 | 250 | 0 / 0 |
| 授权反馈 · 5ccf1f82e25d4a8e80a08bae3515766c | 12.005 s | 13.211 s | 721 | 321 | 256 / 0 |
| 生产 Edge · 3c2ec64b49914d0faa93a2dcc23d3164 | 9.366 s | 11.510 s | 471 | 211 | 384 / 0 |
| 普通问题复验 · 0c43ded60e874286ac90998d16e900e7 | 138.099 s | 140.882 s | 509 | 205 | 384 / 0 |
| 工具调用超时 · 41809ceeb80145daa5cc735b650c6589 | 未收到 | 150.052 s | 未返回 | 未返回 | 未返回 |
| 最终工具复验 · 0d88cd7c7664427eba6b686fd5b9edf2 | 50.576 s | 53.602 s | 1038 | 303 | 0 / 0 |

工具测试最初在 25 秒尚未收到批准请求时中止。将测试等待时间对齐服务的 150 秒任务上限后，一次请求触发 model_timeout；下一次独立复验成功，实际收到工具事件、批准请求和唯一完成状态。两次使用不同 runId。超时记录没有用量回执，不能据此判断供应商是否计费。

首次普通提问产生 15 个文本增量，慢速复验产生 51 个。生产浏览器收到的两句回复正确引用 tools 步骤、loop.py 和 await 返回值。教学上仍应更精确地区分“事件循环能够调度其他就绪任务”和“当前 Agent 调用链继续执行”。未做多模型教学质量评估。

## 最终回归

### DeepSeek 官方直连对照（2026-11-23）

同一台 Windows 主机向每条线路各发三次 HTTPS 流式请求，每次新建客户端，轮次内交替先后顺序。同一合成代码问题、相同生成上限（256 tokens）、请求关闭思考模式。首段按首个非空可见正文计时，总耗时截至 SSE 完成。每条线路只使用该线路的凭据。官网使用公开别名 deepseek-flash，DoCode 使用其已配置的 deepseek-v4.1-flash。网关内部版本与参数转换无法独立核验。[官方调用说明](https://api-docs.deepseek.com/)

| 轮次 | 官方首段 / 总耗时 | DoCode 首段 / 总耗时 | 官方输入 / 输出 tokens | DoCode 输入 / 输出 tokens |
|---|---|---|---|---|
| 1 | 1.813 / 2.555 秒 | 6.236 / 7.036 秒 | 28 / 64 | 54 / 156 |
| 2 | 1.956 / 2.790 秒 | 15.626 / 16.896 秒 | 28 / 69 | 54 / 164 |
| 3 | 1.683 / 2.301 秒 | 8.541 / 10.232 秒 | 28 / 70 | 54 / 109 |

首段中位数从 8.541 秒降至 1.813 秒，约缩短 79%。每轮均观察到改善；仅三个配对样本，无法估算高峰期的尾部延迟。两端返回的输出长度不同，总耗时差异包括生成长度的影响。此项直接测量 Provider API，开发工作台当前仍使用原 DoCode 配置。复验运行项目虚拟环境的 `python test/compare_latency.py`，会发送付费测试请求；官方凭据可从 DEEPSEEK_API_KEY 或终端隐藏输入取得。

最终命令和退出结果如下。完整复现参数见 README。

| 命令 | 结果 |
|---|---|
| pnpm install --frozen-lockfile --offline；uv sync --project backend --locked --offline | 两份锁文件离线恢复通过 |
| pnpm build | Agent 和前端 TypeScript 编译及生产打包通过 |
| python -m pytest -q test --tb=short（项目虚拟环境） | 19 项通过；2 项真实调用按开关跳过，另行执行。1 条 TestClient 弃用提示 |
| node --test test/approval.test.mjs test/session.test.mjs | 6 项通过，覆盖授权过期、模型终态、自动重试和真实 Pi 会话目录隔离 |
| python scripts/export_api.py；openapi-typescript --check | OpenAPI 重新导出，生成的 TypeScript 与当前契约一致 |
| node test/browser.mjs --dev；node test/browser.mjs | Vite 开发代理及 FastAPI 同源生产页面在 Edge 上通过，结束后确认 Worker 退出 |
| node test/browser.mjs --real；pytest 单独启用真实模型测试 | 生产浏览器闭环成功，普通回复和真实工具调用分别取得成功记录；超时记录见上表 |

## 实际文件清单

| 位置 | 文件及责任 |
|---|---|
| 根目录 | README.md 启动与验收；AGENTS.md 协作规范；.gitignore；package.json、pnpm-workspace.yaml、pnpm-lock.yaml 管理普通工作区 |
| backend/ | pyproject.toml、uv.lock；serve.py 独占回环端口；app/main.py 生命周期、配对和静态托管；security.py 来源与会话；bridge.py 子进程；runs.py 任务及 SSE；contracts.py 事件模型；storage.py SQLite 和指标 |
| agent/ | package.json、tsconfig.json；src/index.ts JSONL 控制循环，session.ts 情境与 Pi，tools.ts 受控反馈工具 |
| frontend/ | index.html、package.json、tsconfig.json、vite.config.ts；openapi.json；src/schema.d.ts、api.ts；main.tsx、Workspace.tsx、Graph.tsx、Editor.tsx、Tutor.tsx、style.css |
| scripts/ 和 test/ | export_api.py 导出 OpenAPI；test_security.py、test_worker.py、test_runs.py、test_controls.py、test_history.py、test_acceptance.py、test_launcher.py；approval.test.mjs、session.test.mjs；browser.mjs 与 browser_server.py 为 Edge 验收 |
| docs/ | P0_RESEARCH.md、P0_TASKS.md 已同步批准决策；本报告记录实测结果。指导书原有未提交修改由工作区保留 |

## 限制与 P1 建议

- Pi SDK 1.6.0、FastAPI 0.165.0、Uvicorn 0.54.0、Pydantic 2.14.4、React 19.3.0、Vite 8.3.8、Cytoscape 3.34.3、Monaco 0.55.1 实际安装并运行。Corepack 默认注册表连接曾失败，使用本机 npm 镜像恢复。Pi 的随包示例与发布类型在 Type 导出上存在差异，工具参数直接引用其已锁定的 TypeBox 1.3.27。
- 生产构建提示部分 chunk 超过 500 kB。Monaco 已延迟加载，桌面实测可用；首次打开编辑器仍需加载较大的本地资源。当前使用 Tailwind 和原生控件，尚无需要复制引入的 shadcn/ui 复杂组件。
- 操作指标不保存问题、密钥或完整源码；Pi 会话和业务历史包含本地学习内容。P0 依赖当前 Windows 用户目录的访问权限，单机应用数据目前由用户管理。SQLite 同步短事务只为单任务设计。
- pytest 的 FastAPI TestClient 通过 httpx 0.28.1 运行，Starlette 输出迁移到 httpx2 的弃用提示。启动后 Vite 热更新不影响 Python 或 SDK；改动 Worker 源码须重新构建并重启服务。
- 对模型接口的 SSE 重连采用只读订阅和任务状态恢复，测试验证不重复创建任务。网关实际计费由服务商账单确认。P0 的网络权限覆盖 DoCode 请求，文件练习只保存在内存；P3 需要统一处理编辑器保存、Pi 原生写入和命令间接修改。
- **建议 P1 从一个 Mini Agent 项目包和三个可审核步骤开始。** 保留当前任务快照与授权链路，把合成目标替换为真实 Project Pack 的稳定步骤 ID、学习目标和关联知识；用“切步骤后导师能正确引用新目标、重启能恢复进度”验收。P1 需另行确认。
