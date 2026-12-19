# P31 Python 执行安全、必要整理与候选包

**用户已签核**。起始提交 `0ec365d`（main，[P30 用户已签核](P30_TASKS.md#8-用户签核)）。本阶段交付可独立复验的本地 Windows 候选包。待 [P32](P32_TASKS.md) 签核后再确认正式发布。

## 1. 目标与现场

用户点运行时，能看见哪些课程代码将以当前账户权限执行，取消就不执行，换了脚本不能沿用旧确认。日常阅读、内置练习、简答题和同一脚本下修改自己的答案不增加操作。

- [检查器](../backend/app/exercise_runner.py) 已限制继承的环境变量，使用临时目录、隔离解释器参数和 Windows Job，限时 5 秒、输出上限 4 KiB。先验证这些保护，避免重复实现。进程管理无法保证隔绝文件和网络访问，参见 [Microsoft Job Objects](https://learn.microsoft.com/en-us/windows/win32/procthread/job-objects)。
- [学习页](../frontend/src/LessonPane.tsx) 与 [运行接口](../backend/app/main.py) 已按课程、版本、章节和测试脚本摘要检查确认。[编课页](../frontend/src/Author.tsx) 的单跑、双跑和建议题共享整页信任，[试跑接口](../backend/app/author.py) 只要求布尔标记。若只加警示，换题后可能直接跳过提示。建议把 P32-B 的作者确认绑定提前到本阶段，P32 复验并处理过时结果、报错与 AI 引用。

## 2. 实施顺序与验收条件

### A. 核验运行环境，补充本机只读预检

1. 在现有检查器测试中设置虚构密钥、代理和用户目录标记，验证子进程不继承这些值，工作目录及 TEMP、TMP 指向本次临时目录。核对超时、超量、子进程异常和清理后下一次可正常运行。仅修复实测缺口，不主动传入 HOME 或 USERPROFILE。
2. 仅在自编或导入 Python 题需确认时调用一次本机预检。学习页检查课程给出的测试脚本与初始代码，标清初始代码和当前答案的区别。编课页检查本次实际要跑的代码与测试，双跑合并预检。打开课程、输入和普通复跑不触发扫描。
3. 建议新增一个无持久状态的 `POST /api/exercises/inspect`。现有运行接口会执行代码并可能记录进度，预检必须与执行分离。沿用会话、Host、Origin、CSRF、题目长度和并发限制。复用 [现有子进程入口](../backend/app/exercise_checks.py)，仅用标准库 ast 解析，禁止导入或执行提交内容。复杂输入可耗尽解析器栈，故不在服务主进程解析，见 [Python AST 文档](https://docs.python.org/3.13/library/ast.html#ast.parse)。
4. 提示直接可见的文件读写或删除、系统命令、网络、动态执行及原生调用，如 open、shutil.rmtree、os.system、subprocess、socket、urllib、http.client、eval、exec、__import__、ctypes。返回摘要、来源、类别和有限行号，过多时注明省略。注释与字符串不误报。别名和动态调用可能漏检，零命中仍须确认。语法错误指出位置，预检失败或超时保留输入、允许重试，均不得自动执行。预检不写进度、不保存或记录源码、不发给模型。

### B. 让确认对应本次实际内容

- 沿用 [D-06、D-07](DECISIONS.md) 和原确认条。命中时使用暖琥珀色和明确文字，默认展开对应代码，保留取消和确认。说明当前账户权限及文件、网络风险。按 P30 现有视觉基调，使用 `frontend-design`（`~/.codex/skills/frontend-design/SKILL.md`），不加弹窗或额外确认步骤。
- 学习页保留现有 SHA-256 校验与刷新重认。作者页以草稿、章节、动作、候选标识及本次代码和测试摘要替代整页布尔信任。双跑一次展示两份代码、一次确认，两次提交分别校验对应快照。后端重算摘要，缺失或不匹配均拒绝。摘要只检查内容一致性，身份仍由现有会话校验。
- 同内容连续复跑免重复询问。换章、换候选、切换动作或改动待执行内容后重新核对。预检中防连点，取消、切换及迟到响应不得触发执行。拒绝后保留草稿及答案，可重新预检。核对双跑中途失败不会误报全部通过。

### C. 形成可复验的本地候选包

- 在 [README](../README.md) 和 [便携包说明](../scripts/package_portable.ps1) 交代默认数据目录、DEVLEARN_DATA_DIR 覆盖、先备份、解压到新目录及用独立数据目录试开。恢复命令和完整演练归 P32-C。
- 最新生产构建通过后，沿用打包脚本生成 `v1.1.0-rc.1` 和 SHA-256，使用新输出目录。参照 [发行冒烟流程](../.github/workflows/release.yml) 在中文带空格路径、隔离数据目录、系统 Python 和 Node 不可用的 PATH 下验证启动预检、认证、课程、图谱、离线导师及 Python 预检与运行。记录提交、包名、校验值和未测条件。仅本机留存，不打标签、不上传、不触发发布。

## 3. 取舍与独立复验

- 复用上述模块、已有请求封装和确认样式。契约同步 `frontend/openapi.json`、`frontend/src/schema.d.ts` 和 [架构现状](ARCHITECTURE.md)。不新增业务页面、源文件、运行依赖或表，库版本维持 14。暂缓拆分 runs.py、session.ts、Workspace.tsx、author_browser.mjs 及样式重排，这些移动无法直接消除本次风险。搜索、跨平台、移动端和大规模归档均不在本期。
- 复用 `test_exercise_runner.py`、`test_page_exercises.py`、`test_author.py` 覆盖 A、B。用无副作用样例和调用计数确认预检零执行、拒绝零执行、双跑恰好两次。通过现有 Edge 用例核对确认前后、失败重试、取消和重认，记录首次预检耗时与复跑请求数。
- 执行者和独立复核者分别按 [架构现状第六节](ARCHITECTURE.md) 核对生产构建、OpenAPI 导出和类型一致性、八套 Node 测试、离线评测及 pytest。重型测试结束后串行运行 author_browser 的 --p27、--p30、--workbench-visual、--p22 及 course_browser，核对 1280/1440、原生 125%、中文溢出、键盘焦点和异常恢复截图。独立核对候选包哈希和解压后运行结果。
- 遵循 [协作规范](../AGENTS.md) 避让用户库和 8765，列明跳过的三套启动测试。全程离线，真实模型调用需另行授权。实施获批后在此追加交付、独立复验和用户签核记录。

## 4. 实施批准

用户明确回复“批准P31实施”。批准版本为 `2e8eaeb` 的 A、B、C 三项，含提前处理作者试跑确认。其余 P32 工作、真实模型评测及正式发布均未启动。执行者完成自测后交独立复验。

## 5. 执行交付记录

**已交付待复验**。实现提交 `64015f065d89b81f5d88a9c447577cb6d59fc975`，打包和回归收口提交 `58bf8afe0d420095d91a92c5eb984f32981d6478`。

- **A · 本机预检**。`POST /api/exercises/inspect` 在会话校验后复用 Windows Job 和受限子进程。通过管道传入内容，仅解析语法树，返回有限的来源、行号、类别及语法错误。回归覆盖环境变量继承限制、超时、输出超量、进程异常和恢复，预检与拒绝路径的执行调用计数均为零。
- **B · 绑定确认**。学习端 `LessonPane` 调用共享 `usePythonInspection`／`PythonTrustPanel`，按课程版本及脚本摘要复用本页确认。作者端 `Author` 将单跑、双跑和建议题预检提交给 `inspect_draft_python`，由 `test_draft_python` 按草稿、章节、动作、候选、代码角色及实际源码摘要重算会话绑定凭据。双跑用一次预检、两次执行。未保存新章可试跑，预检取消和过期响应不会触发执行。
- **C · 本机候选包**。首包归档包含旧 `.agent-deploy-*` 和 `.deploy-*` 目录。打包脚本在复制 Agent 产物时过滤这两类残留，保留用户本地文件。最终包列出 17,672 条目录项，旧打包目录及敏感文件名规则命中均为 0，`agent/dist` 仅有 `index.js`、`session.js` 和 `tools.js`。README 与便携包说明同步独立目录、备份与解压步骤。

### 自测

| 核对项 | 结果 | 本地证据（仓库相对路径） |
|---|---|---|
| `pnpm.cmd build`、OpenAPI 导出及 `openapi-typescript --check` | 通过 | `test-results/p31/final-build.log`、`build.log` |
| `node test/eval/run_eval.mjs` 与八套 `node --test` | 离线评测 16/16，Node 54/54 | `test-results/p31/node-eval.log` |
| `pytest -p no:cacheprovider test --ignore=test/test_launcher.py -q -rs --show-capture=no` | 141 通过，2 项真实调用用例跳过。执行端重型测试结束于 2026-12-18 22:31:53（北京时间） | `test-results/p31/pytest.log` |
| `node test/author_browser.mjs frontend/dist` 串行运行 `--p31`、`--p27`、`--p30`、`--workbench-visual`、`--p22`，另运行 `node test/course_browser.mjs frontend/dist` | 均通过。P30 首轮功能断言通过，服务退出超时。测试服务对齐正式启动器的 3 秒优雅退出设置后复跑通过。执行端 Edge 结束于 2026-12-18 22:42:23（北京时间） | `test-results/p31/browser-final.log`、`browser-retry.log` |

独立端补验发现恢复内置教材时先显示通知，下一动画帧才将焦点交给「编辑教材」。现有回归增加最多 2 秒的实际焦点等待，保留原断言。独立端确认此版 P30（含原生 125% 和退出）及 P31、P27、工作台视觉、P22、课程用例通过。

Edge 专项首轮建议题从点击到出现确认按钮为 221 ms。已确认的同内容双跑复跑增加 0 条预检请求，每轮发起两次执行请求。截图在 `test-results/p31/p31/`，包括 `p31-author-findings.png`、`p31-learning-1440.png`、`p31-learning-1280.png`、`p31-native-125.png` 和 `p31-native-125-actions.png`。

### 便携包与验证边界

- 本地候选 `test-results/p31/verified-candidate/DevLearn-v1.1.0-rc.1-win-x64.zip`，同目录有 `.sha256` 文件。大小 91,326,136 字节，SHA-256 为 `a34838eb104a942352adc594bbce7a42701032221ec811ea325561adfc5ca3d3`。打包和冒烟日志见 `test-results/p31/package-verified.log` 与 `portable-verified.log`。
- 解压到中文带空格的新目录。PATH 仅含 Windows 系统目录，使用包内 Python 3.13.14 和 Node 24.14.0。隔离回环端口 `60991` 与临时学习库上，启动预检、未授权拒绝、配对与健康检查、五章节课程、图谱、离线导师、编课与学习端 Python 预检和运行均通过。服务和 Worker 已退出。
- 此次新解压环境从启动到服务就绪为 **3.021 秒**，离线导师首问从请求到完成为 **41.467 秒**，作者首次预检为 **457 ms**。前一次短窗口冒烟未观察到离线回复完成。首问可能受首次模块加载、文件系统缓存或实时扫描影响，尚无证据确认原因。保留首问延迟风险，等待独立冷热对照。
- 避让日常 `8765` 和用户库。未运行 `test/test_launcher.py`、`test/browser.mjs` 和 `test/launcher_browser.mjs`，双击与系统浏览器自动打开未纳入本次便携冒烟。真实模型、移动端专项和正式发布不在本轮验证范围。

## 6. 便携候选清理复核

**最终交付以本节的候选包为准。** §5 的候选保留作对照。

- 独立扫描发现上一候选的 369 个 `.pyc` 含构建工作区路径。原因是 Python 导入自检在清理缓存后重新写入字节码。打包脚本为该自检增加 `-B`，并在归档前拒绝字节码和缓存目录。第一次重新扫描另发现 `agent/node_modules/.modules.yaml` 中的本机路径。该文件属于 pnpm 的本地构建元数据，现已在复制时过滤并在归档前拒绝。
- 复用已验证的生产构建和缓存，沿用 `scripts/package_portable.ps1 -Version v1.1.0-rc.1 -SkipBuild` 及独立运行时目录生成新包。最终文件为 `test-results/p31/final-candidate/DevLearn-v1.1.0-rc.1-win-x64.zip`，大小 88,049,625 字节，SHA-256 为 `eb542b3a525be5e7042aecb3d7bf166c9dade8e47269693f0dbad68c9a43f283`，与同目录 `.sha256` 一致。扫描全部 17,305 条目录项，旧部署目录、字节码和缓存、敏感文件名和构建工作区路径均为 0，Agent 产物 3 个。核对解压后的网页入口、Worker 和 Python 检查文件与本地已验证构建相符。
- 沿用现有便携冒烟脚本验证中文空格解压路径、无系统 Python 和 Node 的 PATH 及新临时学习库。隔离端口 `51989` 上，启动预检、静态页面、鉴权、课程、图谱、离线导师和两端 Python 预检及运行均通过，服务和 Worker 已退出。最终包服务就绪 **2.510 秒**，离线首问 **21.456 秒**，作者预检 **144 ms**。打包、扫描和冒烟分别见 `test-results/p31/package-final-clean.log`、`archive-final-clean.log`、`portable-final-clean.log`。
- 首问延迟仍作为风险保留。§5 的首次测量为 **41.467 秒**，另一次独立对照在中间包测得新目录 **36.948 秒**及原目录换空库重启 **0.903 秒**。单独导入 `session.js` 也复现首次较慢，提示模块加载与缓存可能有影响，具体原因仍待定位。P31 范围只包含本机候选和现有功能的验证。

## 7. 独立复验与签核建议（2026-12-19）

**已复验待用户签核**。建议签核 P31 的本地候选包范围。交付记录为 `54b5c27`。以 `b4dff52` 对应的 `final-candidate` 包为准。更早的同名包仅供对照。正式发布前须复验 [P32](P32_TASKS.md) 隐私、恢复及性能修复。

- 独立运行 Worker 的 `tsc -p agent`、前端 `tsc --noEmit` 和 `vite build`，输出到 `test-results/p31-verify/`。内存比对 `scripts/export_api.py` 导出与 `openapi-typescript --check` 均通过。按 [架构现状第六节](ARCHITECTURE.md) 运行 8 套 Node 测试 54/54、`node test/eval/run_eval.mjs --offline` 16/16、`pytest -p no:cacheprovider test --ignore=test/test_launcher.py -q -rs --tb=short` 141 通过，2 项真实调用跳过。
- 以独立构建串行运行 `test/author_browser.mjs` 的 --p31、--p27、--p30、--workbench-visual、--p22 和 `test/course_browser.mjs`。P30 首轮焦点检查过早，保留实际焦点断言、等待浏览器渲染后复跑通过。六组最终通过。核对 1280/1440、原生 125%、中文、键盘取消和重试。长脚本需在测试栏内滚动核对。首次编课预检 222 毫秒，重复双跑零新增预检、两次执行。复用现有子进程、确认面板及测试入口，无新运行依赖、表或业务源文件。
- 独立校验 SHA-256，逐项检查 ZIP 的 17,305 个条目。未发现旧部署目录、Python 缓存、pnpm 本地元数据或本机工作区和用户目录路径。包内 3 个 Worker、12 个前端产物、20 个后端模块与本次构建或源码逐字节一致。
- 在中文带空格的新目录解压，PATH 仅留系统目录。用包内运行时、随机端口及两套空库独立运行便携冒烟并补测未保存章节、内容不符拒绝、双跑一正一反、语法错误无确认凭据及草稿未变。认证、课程、图谱、离线导师、编课发布、学习端预检运行和退出均通过。
- 新解压到服务就绪 2.713 秒。离线首问在轮询中约 34.440 秒才看到正文，34.557 秒完成，追问 0.252 秒。同目录换空库重启后服务就绪 0.303 秒，首问约 0.853 秒看到正文，0.974 秒完成，追问 0.166 秒。首问性能未达现有发行冒烟的约 10 秒等待窗口。已列入 P32-C 待批准方案，不能据本次功能通过推断发行流水线能通过。
- 静态提示不能隔离文件或网络访问。仍有 Vite 大包提示和 Starlette 测试客户端弃用警告。沿用上文验证边界，本次未用日常端口、个人数据或真实模型，未发布。

## 8. 用户签核

用户明确回复“签核 P31，进入 P32”。签核对应第 6 节最终本地候选包（SHA-256 前缀 `eb542b3a`）、交付记录 `54b5c27` 和独立复验 `7f626b5`。新解压后的离线首问延迟转入 [P32-C](P32_TASKS.md#c-便携恢复与卡顿验证)。本次签核不含正式发布。
