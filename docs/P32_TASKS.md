# P32 读码隐私、试跑结果、便携恢复与首问性能

**已交付待复验**。起始提交 `1e662d3`（main，[P31 用户已签核](P31_TASKS.md#8-用户签核)）。调研基线为 P29 的 `4c13418`。P31 已交付本地候选包，已解决的确认问题仅做回归。正式发布仍需另行确认。

目标是让实际发送、执行和恢复的内容与用户看到的一致，缩短便携包首次离线回答的等待。保持桌面工作台、默认离线、单一 HTTP 入口和现有学习路径。依据 [有效决策](DECISIONS.md) D-03、D-05、D-07 至 D-11 和 [架构现状](ARCHITECTURE.md)。

建议先处理 A 的读码隐私和 C 的首问延迟，再完成 B 的结果与连接核验以及 C 的恢复演练。大库导出和长回复仅在稳定复现卡顿后改动。每项沿用现有测试入口，交付一份本地候选包。

## 一、P29 体检结果

下表保留当时证据，行号以调研基线为准。当前待办以第二节为准。

| 优先级与证据 | 影响与定位 |
|---|---|
| 高，已复现索引不一致 | [读码子集测试](../test/test_project_sources.py#L884) 中只选两项，返回的 files 是 README.md 和 src/main.py，tree 仍含 package.json，sourceRef 仍等于完整本机目录。[应用预览](../backend/app/project_sources.py#L1084) 只过滤 files。[默认索引](../backend/app/project_sources.py#L680)、[提问组装](../backend/app/runs.py#L1373) 和 [导师提示](../agent/src/session.ts#L643) 会沿用这些元数据。上下文预算充足时可能把路径和未选文件名发给模型。未发现未选文件正文随之发送，未实测外发。 |
| 高，确认范围可从源码与现有用例核实 | [作者页](../frontend/src/Author.tsx#L318) 的 pythonTestTrusted 由单跑、双跑和建议题共享。换章仅清待确认动作，编辑未清整页信任，后端 [试跑接口](../backend/app/author.py#L643) 只要求布尔标记。[现有用例](../test/author_browser.mjs#L4271) 验证一次确认后可换动作。仍要点试跑。按章节保存的旧校验结果也可能继续显示在新内容上。学习页已有脚本摘要校验。 |
| 中高，静态防护缺口 | [自编题迁移辅导](../agent/src/session.ts#L716) 将课程提供的题干、要点或解析从数据区再次拼入指令。可能干扰导师遵守教学规则，未观察到模型越权。[模型地址](../backend/app/tutor_settings.py#L137) 与 [评测入口](../test/eval/run_eval.mjs#L304) 侧重地址字面值。[文档直读](../backend/app/project_sources.py#L332) 已检查解析结果，但实际请求另按域名连接。未验证连接地址始终与允许地址一致，未发现实际内网访问或泄密证据。 |
| 中高，已核实便携恢复指引失配 | [复制命令](../frontend/src/LocalContent.tsx#L13) 与 [README](../README.md#L123) 使用源码版虚拟环境。本地 P29 测试压缩包只含 runtime/python/python.exe。[启动器](../DevLearn.cmd#L13) 固定附加 --open，不能直接用它代替维护命令。源码版备份恢复测试已通过，未发现快照损坏。 |
| 中，性能风险待测 | [异步导出路由](../backend/app/main.py#L307) 同步执行 [复制和全库检查](../backend/app/maintenance.py#L62)，耗时期间同一事件循环上的健康检查和回复推送要等。尚无大库实测时延。[流式回复](../frontend/src/Tutor.tsx#L506) 更新会重走 [Markdown 渲染](../frontend/src/TutorThread.tsx#L720)，仅列观察项。 |

## 二、最小实施与验收

### A. 读码范围与模型输入

- 保留本地预览与重同步所需路径。部分勾选后按已选清单重建目录树。模型侧始终按已确认文件生成索引，本机来源只用中性名称。覆盖既存缓存、课程与知识点、默认索引、全文和单文件引用。检查传往 Worker 的上下文字段及本机桩最终请求，避免第二处元数据继续携带原路径。无需重写用户旧库。
- 复用现有提示模板，教学指令仅指向预算内的练习数据，缺字段时按现有逻辑回退。用唯一标识检查题干、解析与要点仅在数据内出现，保留迁移题、引导及答案保护。
- 覆盖全选、空选纠正、过期和换源。拒绝和取消均保留原项目。默认索引没有文件正文，显式引用只含指定范围。保留 P30 折叠栏可见的“仅索引 / 附带源码”状态。
- 在旧缓存和新读取各做一次“三选二”。用可识别的测试文件名及虚构目录核对本机桩收到的完整请求。即使旧缓存的树仍含未选文件，自动生成的元数据也不能带出该名称或本机根路径。不得擅改用户主动引用的正文。复用 project_sources.py、runs.py、session.ts 和现有 test_project_sources.py、test_runs.py、session.test.mjs。

### B. 作者试跑与对外连接

- **只复验 P31 已完成的保护**。沿用预检、内容凭据和子进程环境限制。回归未保存章节、单跑、双跑、建议题、相同内容复跑、换候选重认及取消不执行。检查器仍以当前账户权限运行，静态提示不能隔离文件和网络访问。
- **补齐旧结果失效**。[编课页](../frontend/src/Author.tsx#L829) 已在双跑中途检查内容变化，结果和修复摘要仍按章节或候选保存。复用现有试跑范围及请求标识。编辑代码或测试、切章、采纳新候选后，旧结果不得冒充当前结果，迟到的成功或失败不得覆盖新状态。旧报错不得进入“请 AI 修复”的请求。用本机延迟桩分别验收执行中修改、完成后修改、切走再返回和失败重试，核对界面及发出的修复内容。当前版本重跑可正常显示和求助。
- 模型探测、实际调用、评测与文档直读按各自现有允许范围核对最终连接地址，保留 TLS 主机校验与明确支持的本机模型。模型禁止重定向，文档逐跳验证。用离线解析替身和本机桩检查全公网、混合结果、解析失败、重定向拒绝及恢复。不得发出真实探测。若 SDK 需要新增依赖或改变有效边界，先单列成本报批。参考 [OWASP 出站请求防护](https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html) 和 [指令与数据分离](https://cheatsheetseries.owasp.org/cheatsheets/LLM_Prompt_Injection_Prevention_Cheat_Sheet.html)。
- 涉及 Author.tsx、author.py、tutor_settings.py、project_sources.py、agent/src/index.ts、session.ts、test/eval/run_eval.mjs 与对应现有测试。契约发生变化时同步生成与检查。

### C. 便携恢复与卡顿验证

- **发布前优先解决新解压后的离线首问延迟**。2026-12-19 在 P31 最终候选包 `eb542b3a` 上，首次提问后约 34.44 秒才观察到正文，同目录换空库重启后为 0.85 秒。另在中间包 `a34838eb` 的新解压目录仅导入 Worker 的 session.js，两次独立进程分别为 23.15 秒和 0.73 秒。首次加载成本可复现，尚不能确定各项环境因素的占比。
- 核对 [离线分支](../agent/src/index.ts) 与 [导师模块](../agent/src/session.ts) 顶层 Pi SDK 导入，优先在原模块内将仅真实调用需要的运行时依赖推迟至使用时加载。保持 Worker 版本握手、离线教学内容、取消和真实协议本机桩回归。不新增依赖或常驻服务。用两次全新中文路径解压、同目录换空库重启和连续追问分别测服务就绪、首段可见和完成时间。建议同机两次首问均在现有[发行冒烟](../.github/workflows/release.yml)约 10 秒轮询窗口内完成，同时检查启动耗时，避免把等待转移到服务启动。验证取消后重试，不得仅放宽超时。
- 在现有恢复说明和复制按钮提供适用源码与便携环境的 PowerShell 命令，优先复用启动器的解释器选择顺序。明确替换参数、关闭服务、恢复到新空目录、临时指定数据目录试开、回到旧库。同步 README，注明快照可能含读码缓存与历史代码。保留离线恢复限制。
- 用最终候选包在中文和空格路径、PATH 不含系统 Python / Node 的环境下，按页面复制内容从备份恢复，核对笔记、进度、草稿、只读绑定和原库不变。新目录及已存在的空目录应成功，非空目标及损坏文件须拒绝，用户可更正重试。全程只用隔离测试库。
- 先在隔离库记录普通和大库的大小、导出耗时、同时发起的健康请求等待和流式间隔。用可控慢快照验证导出尚未结束时健康请求可返回，SSE 仍有进展。若阻塞，复用现有线程卸载方式，仅传路径，在线程中独立连接。覆盖失败、取消、重复点击及临时文件清理。不得仅延长客户端超时。
- 入口脚本约 1.17 MB、独立编辑器约 3.63 MB，均为构建原始体积。暂不据此拆包。用本机桩对比长回复和普通回复中的输入、取消与滚动，只有稳定复现卡顿才优化，并保留复制与划词摘记。
- 涉及 LocalContent.tsx、main.py、maintenance.py、README、test_history.py、现有 Edge 回归和便携冒烟。不会引入热恢复。

## 三、取舍、验证和交接

- 复用现有模块、测试、打包脚本和本任务书。计划不新增源文件、运行依赖、数据表、常驻服务、业务入口或通用框架。不重做界面，不搬迁旧档案，不拆分无关模块。凡涉及新增依赖或改变有效决策的方案，先说明成本并另行确认。
- **交付条件**。以 [P31 独立复验](P31_TASKS.md#7-独立复验与签核建议2026-12-19) 为对照，重新构建并校验契约、Node 单测、离线教学评测和 pytest。重型测试结束后串行运行 Edge 的读码、编课、学习、备份和工作台回归，覆盖 1280/1440、原生 125%、键盘、取消与恢复。避让日常端口和用户库，列明跳过的三套启动用例。全程禁用真实模型。
- 用新目录生成本机 `v1.1.0-rc.2`，保留 P31 包。复查包内路径、缓存、运行时和 SHA-256，独立重做冷启动和恢复演练。记录提交、实测耗时、失败与恢复及未验证项。隐私、过期结果、连接边界、离线首问或恢复仍有阻断项时，不建议正式发布。

### P29 历史验证记录
- 本次体检使用 `code-review`、`frontend-design`，来源为 `~/.codex/skills/<技能名>/SKILL.md`。通过本地已安装的 tsc、Vite 输出到隔离目录，Worker 三个产物哈希均与测试使用的构建一致。内存比对 OpenAPI 导出及 openapi-typescript --check 均通过。Node 8 套 54/54，离线评测 16/16。pytest 首轮 8 项失败，出现 Windows 路径长度和硬链接限制，改用短临时目录并允许 NTFS 测试后 139 通过、2 项真实模型跳过。Starlette 测试客户端有弃用警告。
- 基于该构建串行跑完 author_browser.mjs 的 --p22、--p23、--p26、--p27、--p28、--workbench-visual 和 course_browser.mjs。覆盖 1280/1440、原生 125%、键盘、取消、重启、进度与标签。工作台回归出现一次 Windows 连接重置日志，断言通过。常规避让日常端口的三套启动测试未跑，未做外部模型调用、线上连接测试、大库压测、公开发行包重打或移动端专项。
- 这些结果属于 P29 基线。P32 实施后须按 [架构现状第六节](ARCHITECTURE.md) 重新运行离线矩阵，独立核对新增用例、截图和最终候选包。记录提交、远端状态、未验证项与用户签核后才可结项。

## 四、实施批准（2026-12-19）

用户明确回复“批准 P32 实施”。按 `fd665ba` 版方案执行 A、B、C，导出与长回复仅在复现阻塞后优化。保留 P31 包，交付本地 `v1.1.0-rc.2` 供独立复验。真实模型评测、新增依赖、变更有效决策及正式发布仍需另行确认。

## 五、执行者验证

产品提交 `c982580` 和 `f1015d2` 已推送至 `origin/main`。未新增运行依赖、业务入口或数据库表。桌面在现有排版和交互中调整，使用 `~/.codex/skills/frontend-design/SKILL.md`，对照指导书的工作台和图谱参考与 D-06。

| 组别 | 实际覆盖 | 本机证据 |
|---|---|---|
| A 读码与提示词 | 课程和知识点各用三选二验证正常读取及旧缓存。逐项核对 Worker 消息与 Pi 发到本机桩的请求。默认索引无正文，显式全文仅含确认的两份文件，单项引用仅含指定正文。旧目录树中被取消的文件名及本机根路径均未出现在外发字段。覆盖项目清除、过期、取消、换源、空选纠正、折叠状态。迁移题及解析在预算内各出现一次，预算不足时按现有指引回退。 | `pytest.log`、`node-final.log`、`browser-p23.log`、`browser-workbench-visual-final.log` |
| B 编课试跑 | 实际运行双向校验及建议题。通过延迟响应检查编辑后迟到成功、切章后返回时迟到失败、已完成后再编辑、同内容重跑和失败恢复。本机桩只收到当前测试报错，未收到上一轮失败标记。P31 预检、内容凭据、取消及学习页入口已回归。 | `browser-p32-final.log`、`browser-p32/p32-current-failure-1280.png`、`browser-p32/p32-retry-1440.png`、`browser-p32/p32-native-125.png` |
| B 连接边界 | Python / Node 校验公网、混合与无法解析的地址。探测用标准 HTTPS 保留原 Host 和证书主机校验，Pi 实际流式调用与评测复用 SDK 已锁定的 HTTP 客户端。模型重定向在本机桩中被拒绝，改回有效地址后恢复。文档逐跳校验。 | `pytest.log`、`node-final.log`、`eval-final.log` |
| C 备份与恢复 | 将 SQLite 快照移出事件循环，用独立连接复制。快照期间重复请求 409；失败、等待时取消和下载完成后清理暂存并可重试。实际 Edge 拿到与页面一致的 PowerShell 剪贴板指令，同一指令选择便携或源码解释器。 | `backup-after.log`、`pytest.log`、`browser-p28/restore-command.ps1`、`browser-p28/p32-restore-command.png`、`browser-p28/p28-backup-native-125.png` |

类型和主要调用链为 `ProjectDigestView` → `build_project_context` → Worker `Start.projectContext` → `before_agent_start`；编课 `Trial` → 相应章节、输入和候选的预检及 `CheckResult` → 当前界面或 `ReviewRequest.testError`。模型 `ProviderConfig` → Pi `ModelRuntime.streamSimple` → 该 Runtime 的定向 fetch；离线 Worker 只从包元数据读 SDK 版本，只有模型路径加载 SDK。恢复命令进入 `backend.serve --restore`，校验快照后写入另一个空目录。

所有下列证据均在本机 `test-results/p32/`。执行回归用短的 `TEMP` / `TMP` 和临时库，Edge 按套件串行，避让日常 8765。

- `pnpm.cmd build`、`scripts/export_api.py` 与 `openapi-typescript --check` 通过。初次 Corepack 未命中缓存，显式选用已安装的 Corepack 缓存并关闭 Corepack 下载后构建成功。Vite 保留现有大体积警告。
- `node --test` 运行 Markdown、教学评测、Hash 路由、Session、导师设置、批准、作者会话和 Vite 代理 8 份回归，55 项通过。`node test/eval/run_eval.mjs --offline` 16 项通过。
- `backend/.venv/Scripts/python.exe -m pytest -p no:cacheprovider test --ignore=test/test_launcher.py -q -rs` 142 通过，2 项显式真实模型跳过。短临时目录和 NTFS 硬链接权限解决了初轮的 Windows 环境限制。
- 对正式 `frontend/dist` 使用 `node test/author_browser.mjs frontend/dist` 串行执行 `--p23`、`--p27`、`--p28`、`--p31`、`--p32` 和 `--workbench-visual`，另运行 `node test/course_browser.mjs frontend/dist`。覆盖桌面 1280/1440、原生 125% 和键盘取消。未运行会占用日常端口的 `test/test_launcher.py`、`test/browser.mjs`、`test/launcher_browser.mjs`。

### C 并发和长回复测量

在真实 FastAPI 随机回环端口，用 `test-results/p32/backup_probe.py` 的临时 SQLite 库和模拟导师测量。导出耗时从发出请求到收完 .db，健康请求在快照开始后并行发送。首轮测量结束后测试脚本持有种子连接，Windows 拒绝清理。复测显式关闭种子连接，退出及清理通过。

| 导出场景 | 导出前后耗时 | 健康请求前后等待 | 修复后 SSE 正文增量到达 |
|---|---:|---:|---|
| 139,264 字节 | 30.2 → 45.3 ms | 26.4 → 4.4 ms | 53.8、99.3、147.4 ms |
| 67,342,336 字节 | 481.1 → 655.5 ms | 176.4 → 4.4 ms | 39.4、83.4、127.4 ms，均早于快照完成 |
| 约 64 MiB，额外暂停快照 400 ms | 867.3 → 857.2 ms | 584.6 → 12.4 ms | 40.9、85.5、134.6 ms，均早于快照完成 |

Edge 在两轮普通与两轮长回复间交替，使用本机桩每 40 ms 发一个 Markdown 增量。按 500 ms 的动画帧及浏览器长任务记录比对。普通样本已渲染 422–476 字符，取消 66–68 ms；长样本已渲染 7,494–8,432 字符，取消 72–112 ms。四轮均可输入并滚动，最大帧间隔 7–36 ms，未观察到超过 50 ms 的长任务。保持原有渲染、复制与划词行为。样本只代表本次合成负载。原始值见 `browser-p32/p32-stream-comparison.json`。

### C 最终便携候选

本机候选 `test-results/p32/final-candidate/DevLearn-v1.1.0-rc.2-win-x64.zip`，88,047,667 字节，SHA-256 `1b90a7c203de5cd64458be9dc34387b35f130256181f38f23fc8fc511f1dc59d`。对应产品版本 `f1015d28cbd1c65c8a94143f7dc7c97232904a71`。逐项扫描 17,302 个条目，无构建机路径、凭据内容匹配、Python 字节码、pnpm 本机元数据和临时部署目录。20 个后端模块、12 个前端产物及 3 个 Worker 产物与工作树逐字节一致。保留 P31 的 ZIP，重新计算的 SHA-256 为 `eb542b3a525be5e7042aecb3d7bf166c9dade8e47269693f0dbad68c9a43f283`。

使用本机缓存、已有 Python 3.13.14 便携运行时和 Node 24.14.0。先生产构建，再执行 `scripts/package_portable.ps1 -Version v1.1.0-rc.2 -OutputDir test-results/p32/final-candidate -PythonDir <便携Python目录> -SkipBuild`。最后执行 `backend/.venv/Scripts/python.exe test-results/p32/portable_probe.py test-results/p32/final-candidate/DevLearn-v1.1.0-rc.2-win-x64.zip`。原始记录见 `package-final.log` 和 `portable-final.log`。

| 条件 | 进程到已配对的健康接口 / 其中服务线程启动后 | 离线首问首段 / 完成 | 连续追问首段 / 完成 | 取消后重试首段 / 完成 |
|---|---:|---:|---:|---:|
| 中文空格目录 1 首次解压 | 12,035 / 2,609 ms | 120 / 206 ms | 90 / 179 ms | 76 / 156 ms |
| 目录 1 换空库热重启 | 1,592 / 350 ms | 120 / 193 ms | 73 / 180 ms | 59 / 162 ms |
| 中文空格目录 2 首次解压 | 10,599 / 2,535 ms | 162 / 244 ms | 60 / 160 ms | 74 / 165 ms |
| 目录 2 换空库热重启 | 1,748 / 354 ms | 78 / 170 ms | 59 / 133 ms | 59 / 151 ms |

首段使用约 14 ms 的轮询间隔，计时从发送请求前开始。两个新目录的首问都在 10 秒窗口内完成。P31 同机旧证据中的服务线程冷启动是 2,510 ms，旧首问有约 21.5 和 34.6 秒两次记录。本次完整冷启动包含 Python 及应用导入，且同机可能有独立复验负载。未清理系统文件缓存。目录 1 首次加载 Pi 走本机桩的协议链路通过，包括连通性探测、分级提示和流式完成，耗时 33,864 ms。Pi 的首次加载仍可能慢，外部模型延迟与公网直连未测。

两个解压目录的 PATH 都无系统 Python 或 Node。通过真实页面复制的 PowerShell 命令恢复到新建和预先存在的空目录。损坏快照与非空目标拒绝，原库和快照哈希保持一致。恢复副本中的笔记、课程进度和草稿一致，绑定只读且原文件可读；重新打开原库时绑定仍可写。FastAPI 临时实例和对应 Worker 正常退出。

交付留待独立复验与用户签核。只交付本机候选，无发布、标签、外部模型调用或日常数据操作。固定 8765 双击启动和移动端专项沿用本阶段的避让约定；实际验证用正式静态产物、内置便携运行时和随机本机端口。受控样本之外的极长流式回复和代理网络环境未测。
