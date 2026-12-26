# P43 终期收尾与 v2.0.0 正式发布

- **阶段状态**　A–D `用户已签核`（v2.0.0 已正式发布）。2026-12-26 用户签核 [P42](P42_TASKS.md) 并启动规划。
- **起始提交**　`main` 的 `98e812d`。上次正式版为 [v1.3.0](P39_TASKS.md)（标签指向 `1213ed3`，SQLite v14），当前源码为 v15。
- **目标**　让旧用户能带着进度和个人内容安全升级，遇到问题能退回旧版。让新用户只用下载的便携包和独立创课 Skill 就能完成一次创课、导入、学习和恢复。
- **授权**　2026-12-26 用户签核 A，批准 B–C（含旧题参考答案排版改善），随后在 B4 补验通过后签核 B、C，明确批准 P43-D 正式发布 v2.0.0、同步 README。真实模型调用仍需另行授权。

## 1. 现场核对与取舍

| 核对结果 | 本期决定 |
|---|---|
| [现有迁移测试](../test/test_memory.py) 包含从 v15 测试库删表构造的 v14 样本。[旧草稿](../test/test_author.py)、[已安装课程](../test/test_page_exercises.py) 也有单项覆盖。 | 保留快速测试，增加一次由正式旧版实际生成数据的升级与回退演练。不把旧数据库、用户资料或大 ZIP 放进 Git。 |
| [发布流程](../.github/workflows/release.yml) 缺少 [日常 CI](../.github/workflows/ci.yml) 的 RAG 门禁、重试测试、MCP 静态检查和结构基线对比。多条外部命令串行时，较早的错误可能被最后的成功覆盖。 | 对齐两条流水线的必要检查，保证失败即停。保留现有手动候选和标签发布两条入口。 |
| 两个 ZIP 现有冒烟各自运行。P39 的 Python 自测题流程已被 P40 的轻量 Markdown 题卡替代。便携包脚本目前未带入 P42 的独立 MCP 入口。 | 用本次 Skill ZIP 生成内容，再交给同次便携 ZIP 验收。建议随便携包分发已有只读脚本与说明，复用内置 Python、后端查询模块和教材，不自动启用、不新增服务或第三个发行包。 |
| P42 已通过结构基线，仍有 Vite 大分块与 Starlette 测试客户端弃用提示。 | 遵循 [D-08](DECISIONS.md)。只处理已复现的加载、交互或维护问题。无证据时不拆文件、不全仓格式化、不升级依赖来消除提示。 |

## 2. 实施与可观察验收条件

### A　先验证旧库升级和恢复

1. **A1 真实旧版样本**。取 [v1.3.0 正式资产](https://github.com/byless91/DevLearn/releases/tag/v1.3.0)，按 P39 §8.1 核对两个 ZIP 的 SHA-256。用临时数据目录、随机回环端口、虚构教材和标记生成旧库。至少包含一次章节完成和独立知识点掌握、私人笔记与标签、已安装旧题课程、可继续编辑的 `python_code` 草稿及对应专区包。记录关键 ID、正文摘要、进度与库版本，生成独立 v14 备份。旧包不可得时可用标签源码预检，保留正式资产验证为未完成。
2. **A2 升级与重启**。只对隔离副本操作。分别从旧版正常关闭后的学习库和 v14 独立备份恢复到空目录，用候选版启动两次。确认首次升至 v15、再次启动无重复数据。按 A1 逐项比对，旧课程能读、草稿能改后发布、旧 ZIP 能预览导入。旧题按 P40 显示轻量题卡，保留有用题干和答案，不运行旧测试代码、不虚报通过。内置 Mini Agent 仍可运行练习。
3. **A3 备份恢复与退回**。在升级库新增记忆卡片和个人 Wiki。分别验证网页备份、离线备份和 `--restore --into` 空目录恢复。核对正文、关联和状态，重启后中文搜索能命中，恢复后的磁盘绑定只读、旧撤销记录已清除。仅在临时副本验证索引重建。损坏快照、运行库附带 WAL、非空目标均应拒绝且不覆盖已有文件。用旧版在另一空目录恢复升级前的 v14 快照并核对 A1，明确升级后的新增记录不会自动回到旧版。

### B　修正发布检查，完成桌面回归

1. **B1 发布流程**。两条流程均覆盖 Ruff（含 MCP）、ESLint、结构基线只降不升、生产构建、OpenAPI 与 TypeScript 契约、离线教学评测、RAG 六项门禁、Node 重试和后端测试。发布任务取足比较所需的 Git 历史，核验基准可用。逐步检查退出码，任一关键检查失败不得继续发布。手动输入通过环境变量读取，限制为安全版本标识，手动运行只出候选产物，即使选中标签也不得发布。
2. **B2 必要整理**。对照 `98e812d` 核查 `Workspace.tsx`、`Tutor.tsx` 及现有热点。记录冷启动、首次打开编辑器、长回答滚动或切章的实际表现。若确有阻塞，保留最短复现、同机同样本前后对比和回归证据，优先修复直接原因。只收紧已验证的基线，不新增豁免。若需要新增模块、依赖或改动数据库结构，先说明取舍并取得相应确认。
3. **B3 独立验证**。按 [架构文档 §6](ARCHITECTURE.md) 和 [README](../README.md) 运行完整离线清单。基线为 Python 197 项通过、2 项真实调用跳过，Node 81 项通过，教学 20/20，RAG 6/6。新增用例另列，减少或跳过必须逐项解释。用同一份隔离生产构建，串行跑 `pairing_browser.mjs`、`course_browser.mjs` 与 `author_browser.mjs` 桌面套件，不和重型 pytest 并行。覆盖配对、学习、编课、图谱、知识库、导师恢复及费用显示。复查 1280/1440、原生 125%、键盘焦点、中文换行、溢出和失败恢复。沿用已签核浅色界面，涉及 UI 时先按 AGENTS.md 读取并登记前端技能。
4. **B4 环境隔离**。本机保留 8765 和日常数据，按约定跳过 `test/test_launcher.py`、`test/browser.mjs`、`test/launcher_browser.mjs`。在独立 Windows 环境补验发行包真实启动入口、配对、重复启动提示和退出后重启。仅完成随机端口 API 验证时，启动入口仍记为未验。

### C　同一候选版本的双包验收

1. **C1 冻结候选**。从通过 CI 的指定提交构建，可在 `main` 手动触发现有发布工作流并核对实际 SHA。只生成候选 Artifact，禁止推送预发布或正式标签。记录提交、运行链接、两个 ZIP 的字节数及 SHA-256。检查包内无密钥、个人数据库、测试目录、私有路径或构建机依赖。候选修订后重建，旧报告只用于追溯。
2. **C2 独立使用**。在含中文与空格的新目录解压。Skill 脱离仓库，以独立 Python 标准库执行 `init → validate → build → check-upgrade`，覆盖有参考答案和开放题两类题卡。便携包在系统 PATH 无 Python/Node 时可正常学习、使用离线导师、完成内置练习。按建议随包提供的 MCP 仅由外部客户端显式启动，实测 stdio 握手、限定专区、默认拒绝私人内容，授权后能查到指定测试卡片，无库时不建库。
3. **C3 跨包闭环**。将 C2 生成的专区 ZIP 交给本次解压的便携版。首次预览后取消，验证未写入。再次预览确认，核对章节、图谱、微课与题卡。完成一章、写私人笔记，再用稳定 ID 制作升级包，验证取消、确认升级、重启后进度与私人笔记仍在。导出可分享内容不得含私人标记。沿用 P42 的 MCP 缺口查询，确认可回读新课程进度。至少将同次双包导入检查接入已有发布冒烟。
4. **C4 文档和交付**。核实 README、便携版说明、课程开发指南和 MCP 说明能让新用户完成安装、旧用户先备份再升级或退回。区分旧版、候选版和正式版，说明轻量题卡、备份边界及个人知识授权。正式发布成功前保持最新正式版为 v1.3.0。

### D　正式发行与维护交接（单独授权）

用户签核并明确批准发布后，核对已验提交、远端状态与标签空闲情况，仅对已验 SHA 创建 `v2.0.0`。发布 `DevLearn-v2.0.0-win-x64.zip`、`devlearn-creator-skill-v2.0.0.zip` 及各自的 `.sha256`。标签工作流会重新打包，重新下载两份正式资产，分别核对校验文件、发布摘要，复跑启动、跨包导入与升级关键路径，不假定候选包和正式包逐字节一致。

若发布或验证失败，先核实标签、Release 和实际资产状态，停止宣传与后续动作，报告影响和恢复建议。不得强推、移动旧标签或静默覆盖资产。验证通过后更新发布入口和本任务书，进入按真实使用反馈维护的阶段。

## 3. 文件、责任与签核条件

- **规划与独立复核**　按 [AGENTS.md 第 3 节](../AGENTS.md) 选择协作方式。规划者只维护本任务书、[协作入口](../AGENTS.md)、[阶段索引](PHASE_INDEX.md) 和[路线图](ROADMAP_P40_P43.md)，按需校对使用文档。复核者从实际候选 ZIP 重新验证，不能只复述执行报告。
- **执行范围**　批准后由执行者负责 `.github/workflows/release.yml`、`scripts/package_portable.ps1` 和现有相关测试。优先复用 `test_memory.py`、`test_history.py`、`test_zone_bundles.py`、`test_mcp_server.py` 等。仅针对复现问题定点修订相关实现。架构、决策、使用文档按实际变化同步。
- **增量控制**　唯一预定新增的仓库文件为本任务书，用于保存本阶段方案、证据和授权记录。沿用既有打包、CI、测试和创课工具，复用现有 MCP 文件。临时样本、截图、日志和 ZIP 留在隔离目录，不另建发布系统、同类报告或常驻进程。不做移动端专项、架构重写、新功能扩展或真实付费评测。
- **验收建议**　A–C 每项记录提交、环境、操作、预期与实际、失败恢复、证据位置及未测项。数据丢失、越权读取、无法启动、关键检查失败、双包不互通或核心验证缺失均暂缓签核。非阻断提示单列，不因警告盲目扩大范围。

## 4. 推进记录

- 2026-12-26　完成规划，等待用户批准 A–C。尚未实施、制作候选包或发布。
- 2026-12-26　用户调整协作方式。Codex 优先由独立执行会话承接，其他环境按会话通信能力选择执行者。P40–P42 的分工说明已改为历史记录，原签核结论不变。本次仅调整分工说明，未批准实施。
- 2026-12-26　用户限定本轮只完成 P43-A。实施起点 `860d436` 与 P42 验收版 `98e812d` 之间仅改动文档。A 用当前 v15 生产构建验证升级逻辑，正式候选 ZIP 的跨包验收留在 C，未授权 B–D。
- 2026-12-26　因前序会话额度耗尽，由主会话接手完成 P43-A 独立演练与复验（基线提交 `860d436`，零生产源码改动），A1–A3 全部通过，状态转为 A `已复验待用户签核`、B–C `方案待批准`。
- 2026-12-26　用户明确签核 P43-A（基线 `f35e575`），同时批准实施 P43-B 与 P43-C，并确认在 B2 一并修复旧 `python_code` 题多行参考答案代码块围栏排版。进入 B–C 实施阶段（严禁打任何发布标签）。
- 2026-12-26　完成 P43-B1/B2、便携包随附只读 MCP 与双包冒烟接线、C4 文档同步及 10 组桌面端 Edge 回归（提交 `3bd2ac9`，已推 `origin/main`，远程 GitHub Actions CI Run `51931591595` 通过），并基于 `3bd2ac9` 完成 `v2.0.0-rc1` 双候选包纯净度、独立使用、跨包导入升级与便携 MCP 全闭环验收（零标签创建）。状态转为 A `用户已签核`、B–C `已复验待用户签核`。
- 2026-12-26　用户签核 P43-B 与 P43-C，批准 P43-D 正式发布并修订 README。B4 补验记录为 `03e47c8`，其相对 `3bd2ac9` 的变动仅限文档。发布标签锁定 [已验提交 `3bd2ac9`](https://github.com/byless91/DevLearn/commit/3bd2ac9f238d3af3d0c21018e89cd34121202f15)。

## 6. P43-B 与 P43-C 独立验收记录（2026-12-26）

- **交付与验证提交**：`3bd2ac9`（`3bd2ac9f238d3af3d0c21018e89cd34121202f15`，`origin/main` 已同步，**未创建任何预发布或正式标签**）。
- **远程 CI 验证**：[GitHub Actions CI Run 51931591595](https://github.com/byless91/DevLearn/actions/runs/51931591595)（`windows-latest`，`head_sha = 3bd2ac9f...`）**completed / success**。

### 6.1 P43-B 交付与独立验证（B1–B4）

| 验收项 | 实际改动与验证命令 / 内容 | 结果 |
|---|---|---|
| **B1 发布流程对齐与安全加固** | 对齐 [.github/workflows/ci.yml](../.github/workflows/ci.yml) 与 [.github/workflows/release.yml](../.github/workflows/release.yml)：均配置 `fetch-depth: 0`、`$ErrorActionPreference = "Stop"` + `$PSNativeCommandUseErrorActionPreference = $true` 与逐条 `$LASTEXITCODE` 检查；`release.yml` 补齐 `ruff`（含 `mcp`）、ESLint、结构棘轮 `--check-ratchet HEAD~1`（核验基准存在不静默跳过）、OpenAPI/TS 契约、离线教学评测、RAG 6 项门禁与 `test/retry.test.mjs`；手动 `inputs.version` 改经 `env: INPUT_VERSION` 读取并严格校验 `^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$` 且禁 `..`；发布步骤改为 `github.event_name == 'push' && startsWith(github.ref, 'refs/tags/v')`，确保 `workflow_dispatch` 即使选标签也只产出候选 Artifact；全工作流 `run:` 块零 `${{ ... }}` 插值。校验全部 19 段 `pwsh` 与 `scripts/package_portable.ps1` PowerShell AST、3 段嵌入式 Python AST 零语法错误。 | **通过** |
| **B2 必要整理与旧题排版修复** | 1）按用户确认在 [backend/app/course.py](../backend/app/course.py) 与 [devlearn_pack.py](../skills/devlearn-creator/scripts/devlearn_pack.py) 同步实现旧 `python_code` 题多行纯代码 `answer` 自动套 Python 代码块围栏（保留超长截断保护与非 `python_code` 不包裹语义），在 [test_page_exercises.py](../test/test_page_exercises.py) 新增 6 场景单测并用 `v2.0.0-rc1` 候选便携包恢复旧 v14 备份截得 Edge 效果图 `test-results/p43c/b2-fenced-legacy-answer.png` 核实排版清晰；<br>2）收紧 [structure_baseline.json](../tooling/structure_baseline.json) 7 个热点阈值（零放宽、零新豁免），`scripts/check_structure.py --check-ratchet 98e812d` 通过（67 文件、26 热点全部达标）；修复 [test_structure_guard.py](../test/test_structure_guard.py) 提交前棘轮断言；<br>3）按 D-08 保留既有 Vite 大分块与 Starlette 弃用提示，无无证据重构。 | **通过** |
| **B3 全量离线后端、Node 与评测门禁** | 依次独立执行：`ruff`（含 `mcp`）、`pnpm run lint`、`check_structure.py --check-ratchet 98e812d`、`pnpm build`、`export_api.py` + `openapi-typescript --check`、`node test/eval/run_eval.mjs --json-out test-results/eval-offline.json`、`test/eval/run_rag_eval.py --check-gates --json-out test-results/rag-eval-offline.json`、Node 全部 10 组单测、`pytest -p no:cacheprovider test --ignore=test/test_launcher.py -q -rs`。 | **全部通过**：离线教学 **20/20**、RAG 门禁 **6/6**、Node **81/81**、Python **198 passed, 2 skipped（显式在线测试）, 0 failed**（较 197 基线 +1） |
| **B3 隔离构建串行 Edge 桌面回归** | 将 `frontend/dist` 复制至独立隔离目录 `test-results/p43b-web`，严格串行跑完 10 组桌面端 Edge 套件：`pairing_browser.mjs`、`course_browser.mjs`、`author_browser.mjs` 的 `--p40`、`--p41`、`--p42-b`、`--p42-c`、`--p34-a`、`--p34-b`、`--workbench-visual`、`--p23`。复验中捕获 `--workbench-visual` 4 处 P40/P41 演进未同步旧断言（如「结合我的知识库」复选框、轻量题卡文案与导出弹窗），已做精准对齐并复跑全通；覆盖配对、学习、编课、图谱、知识库、自检、读码、恢复、费用、1280/1440 px、原生 125% 与键盘焦点。 | **10/10 通过** |
| **B4 环境隔离边界** | 严格保留本机 `127.0.0.1:8765` 与日常用户目录，按约定跳过 `test/test_launcher.py`、`test/browser.mjs`、`test/launcher_browser.mjs`；便携包以随机回环端口与独立 `DEVLEARN_DATA_DIR` 完成完整服务/跨包/MCP 验收，**首轮未覆盖真实启动器**。用户退出日常实例后已补验，见 §6.4。 | 首轮未测，后续已按 §6.4 补验通过 |

### 6.2 P43-C 候选双包构建与独立验收（C1–C4）

- **C1 冻结候选（零标签，基于 CI 已通过提交 `3bd2ac9`）**：
  - `DevLearn-v2.0.0-rc1-win-x64.zip`：`86,286,571` 字节（82.29 MB，17,293 条目），SHA-256 `c5dfd37a92c496049c76fc6333900dda699fe6221987c814b236ca6b00d5b16d`（与 `.sha256` 一致）
  - `devlearn-creator-skill-v2.0.0-rc1.zip`：`35,490` 字节（4 条目），SHA-256 `c00307b25bd83e38f397007cf36bac1b78de995da68d0a7394e8996529f6bf5d`（与 `.sha256` 一致）
  - 包内纯净度全扫描（`test-results/p43c/verify_candidates.py`）：`C1_HYGIENE_PASS`——零密钥、零个人数据库、零 `test/` / `test-results/` / `.venv` / `__pycache__` / `pyvenv.cfg` / 构建机绝对路径或开发测试依赖。
- **C2 独立使用（含中文与空格的新目录 `test-results/p43c/测试 验收 目录`）**：
  - **独立 Skill**：清空 `PYTHONPATH`，脱离仓库以独立 `python -I -S` 完成 `init → 新增开放思考题（answer 留空）并保留原带答案题卡 → validate --json → build v1 → 稳定 ID 升版 1.1.0 → check-upgrade --json → build v2`（`C2_SKILL_PASS`）。
  - **便携包零系统 PATH**：将 `PATH` 收窄至 `C:\Windows\System32;C:\Windows`（确认 `which("python")` 与 `which("node")` 均为 `None`、`find_node()` 命中包内 `runtime/node/node.exe`），成功完成配对、`/api/health`、离线导师 `/api/runs` 与内置 `Mini Agent` `/api/exercises/run`（失败→通过）。
  - **便携包随附只读 MCP**：[scripts/package_portable.ps1](../scripts/package_portable.ps1) 已将 `mcp/devlearn_mcp.py` 与 `mcp/README.md` 纳入便携包（默认不启用、不增常驻进程）。在零系统 PATH 下以 `runtime/python/python.exe -I -B mcp/devlearn_mcp.py` 实测：① 空数据目录完成 `initialize` + `tools/list`（4 工具）且**不建库（空目录保持 0 文件）**；② `--zone http-workshop` 默认拒绝跨区访问、即使传 `includePersonal: true` 也拒绝暴露私人笔记与测试卡片（`personalDataAuthorized: false`）；③ 显式 `--zone http-workshop --allow-personal` 准确命中指定测试卡片、个人笔记与活跃误区（`C2_C3_MCP_PASS`）。
- **C3 跨包闭环与发布冒烟接线**：
  - 在 `v2.0.0-rc1` 便携包上将 C2 产出的 `v1` 专区包先 `preview/zip → cancel`（核验 404 未写入），再 `preview/zip → confirm` 导入并验证章节、图谱、微课及开放/有答案两类题卡；完成第 1 章、写私密笔记并创建测试卡片；导出可分享专区包核实零私人笔记/卡片/完成标记泄露；导入稳定 ID `v2` 升级包先取消（保持 `1.0.0`）再确认升级，重启便携服务后核实升级正文生效且原完成进度、私密笔记与记忆卡片全部保留；再用随包 MCP `get_progress` 回读新课已完成进度（`ALL_P43C_DUAL_BUNDLE_CHECKS_PASS`）。
  - 已将同次 Skill ZIP 跨包取消/导入验证与便携内置 MCP 冒烟接入 [.github/workflows/release.yml](../.github/workflows/release.yml)。
- **C4 文档口径与链接核验**：已同步 [README.md](../README.md)、[mcp/README.md](../mcp/README.md)、[docs/COURSE_DEVELOPER_GUIDE.md](../docs/COURSE_DEVELOPER_GUIDE.md) 及便携包内 `README-便携版说明.txt`，明确区分 `v1.3.0` 正式旧版与当前源码/候选版，说明备份再升级/退回、轻量题卡、个人知识授权边界，保持最新正式发行版仍指向 `v1.3.0`；35 处站内链接 0 断链，隐私扫描 0 命中。

### 6.3 非阻断提示、未测范围与签核建议

- **非阻断提示**：前端 Vite 构建仍有既有 >500 kB chunk 提示、`pytest` 仍有 `StarletteDeprecationWarning`（按 §1 不扩范围）。
- **未测范围**：
  1. 常规回归按约定跳过 `test/test_launcher.py`、`test/browser.mjs`、`test/launcher_browser.mjs`。另用实际候选 ZIP 完成 B4，范围见 §6.4。
  2. 本机未登录 GitHub CLI，本次 `v2.0.0-rc1` 候选双包在本地以与 `release.yml` 完全同口径的脚本在 `3bd2ac9`（已通过远程 CI `51931591595`）上构建并验完，未远程手动触发 `workflow_dispatch`；后续进入 D 推送 `v2.0.0` 标签时，GitHub Actions `release.yml` 将在干净 `windows-latest` runner 自动重跑全部门禁、打包双包与跨包/MCP 冒烟，并在发布后按 D 要求重新下载正式资产二次校验与复跑关键路径。
  3. 未执行移动端专项、真实外网模型调用或打任何发布标签。
- **验收建议**：P43-B（B1–B4）与 P43-C（C1–C4）全部已授权验收条件均已独立验证通过且无阻断缺陷，**建议签核 P43-B 与 P43-C**；签核后如决定正式发行，请单独明确授权执行 **P43-D（基于已验提交创建并推送 `v2.0.0` 标签、跟进 GitHub Actions 发布流水线、重新下载正式双包与 `.sha256` 做二次独立校验和关键路径复跑）**。

### 6.4 P43-B4 真实启动器补验（2026-12-26）

用户要求补齐 B4 并自行关闭日常实例。确认 8765 空闲后，在同一台 Windows 机器用新解压目录、独立 `DEVLEARN_DATA_DIR` 和两份全新的 Edge 配置完成专项复验。未使用日常学习库。验证时仓库为 `1034130`，相对交付提交 `3bd2ac9` 只有文档差异。重新核对 §6.2 便携 ZIP 的 SHA-256，并比对包内 `DevLearn.cmd`、`backend/serve.py`、`backend/app/main.py` 与交付源码，均一致。

| 检查 | 实际操作与结果 |
|---|---|
| 真实入口与自动配对 | 两轮均以 Windows Shell 的 Open 动作打开原包 `DevLearn.cmd`。确认监听 `127.0.0.1:8765` 的进程为该批处理启动的包内 Python。启动器经进程级 `BROWSER` 自动打开独立无头 Edge，均进入「消息与单次调用」，配对片段已从地址栏移除，HttpOnly 会话生效，健康检查返回 200 和 ready。 |
| 重复启动 | 首个服务仍在运行时再次执行相同批处理，第二个进程以 1 退出并提示「无法绑定 127.0.0.1:8765，请检查是否已经启动」，未生成新配对码。原监听进程保持不变，原页面仍能保存进度。 |
| 退出、重启与持久化 | 第一轮在页面点击「标记完成」，进度请求返回 200。向测试控制台发送 Ctrl+C，两轮服务均自行退出，随后仅清理等待输入的测试命令窗口，确认端口释放。第二轮以全新浏览器配置自动配对，显示 1/5 和「取消完成」。关停后只读核对独立 v15 库，完整性检查为 ok，只有一条完成记录 `messages`。 |

截图仅存本机 `test-results/p43b4/rc1/exam01/round1.png`、`round2.png`。这是 Windows 打开动作和真实浏览器的自动化验证，未人工鼠标双击或检查用户个人默认浏览器配置。B4 已通过，建议签核 B–C。D 仍须用户明确授权，未创建标签或发布。

## 5. P43-A 独立演练与验收记录（2026-12-26）

- **验证基线与隔离环境**：仓库 `main` 提交 `860d436`（与 P42 终版 `98e812d` 仅差文档），使用已验证的 P42 生产前端（`test-results/verify42final/web/index.html`，SHA-256 `227d1cab...`）与 Worker 入口（`agent/dist/index.js`，SHA-256 `e149c048...`）；全程在 `test-results/p43a/run04` 独立目录与随机回环端口（非 `8765`）100% 离线运行，未触碰本机 `8765` 服务与日常用户数据目录，未修改任何生产源码。
- **演练脚本说明**：接手排查并修正了隔离演练脚手架（`test-results/p43a/rehearse.py`，未入库）中两处测试脚本自身问题（`v1.3.0` FastAPI 路由表含无 `.name` 属性的 `_IncludedRouter`；先以 `?mode=ro` 打开 WAL 库后才断言 `-wal` 不存在导致的假阳），随后在全新目录 `run04` 一键跑通全程（耗时 `52.33s`，所有进程与 Worker 均干净退出并回收）。

| 验收项 | 实际操作与核验要点 | 结果与证据位置 |
|---|---|---|
| **A1 真实旧版样本** | 核对 GitHub Release `v1.3.0` 两份正式资产大小与 SHA-256：`DevLearn-v1.3.0-win-x64.zip`（`88,972,648` 字节，`501f4915...5a7fc`）与 `devlearn-creator-skill-v1.3.0.zip`（`41,666` 字节，`15b0346a...42b08`），与 [P39 §8.1](P39_TASKS.md) 完全一致；用正式旧 Skill 在独立 Python 下 `init --with-python → validate → build` 生成 `skill-course.zip`（`6,103` 字节）；启动正式 `v1.3.0` 便携包写入章节完成、知识点掌握、私人笔记、个人标签、已安装旧 Python 题课程、可编辑 `python_code` 草稿、导出专区包（含 `python_code` 且不含私人笔记）与可写目录绑定（含 1 条 `file_changes` 撤销记录）；正常关闭后零 `-wal`/`-shm` 残留，确认 `user_version = 14`，用旧版 `--backup` 生成独立 `old-v14.db`。 | **通过**（`test-results/p43a/run04/evidence.jsonl`） |
| **A2 升级与重启** | 分别对「正常关闭后的 v14 副本（`upgrade-direct`）」与「`--restore` 空目录恢复的 v14 备份（`upgrade-restored`）」用 v15 启动两次：首次自动迁至 `user_version = 15`，二次重启各表行数与摘要逐项一致无重复；旧题按 P40 降级为轻量 Markdown 题卡（`prompt`/`answer`），原测试代码不泄露，`/api/exercises/run` 对旧题返回拒绝；Edge 生产构建实测渲染旧题并展开参考答案，确认无运行测试按钮、无虚假通过提示、0 次 `/exercises/run` 请求；旧导出 ZIP 预览取消无写入、再导入副本一致；旧 `python_code` 草稿编辑并原地发布成功；内置 `Mini Agent` 页面检查初始失败、修正后 `2/2` 通过。 | **通过**（`test-results/p43a/run04/old-course-light-card.png` + `evidence.jsonl`） |
| **A3 备份恢复与退回** | 在升级库新增 `resolved` 记忆卡片（关联旧课与旧章）及个人 Wiki；分别生成网页备份（`POST /api/maintenance/backup`）与 CLI 离线备份（`--backup`，两份字节哈希完全一致）；拒绝正在运行的活库 WAL 恢复（空目录零写入）；对两份 v15 快照执行 `--restore --into` 空目录恢复并重启，核对卡片正文/关联/状态、Wiki 正文与中文搜索均命中，原磁盘绑定降为只读（保存与撤销预览均拒）、`file_changes = 0`、磁盘文件哈希不变；在隔离副本 `DROP TABLE knowledge_fts` 后重启，验证 FTS5 索引自动重建且中文检索恢复；拒绝损坏快照与非空目标且不覆盖哨兵文件；用正式 `v1.3.0` 便携包将 `old-v14.db` 恢复到另一空目录并启动，逐项核对 A1 原数据无损、`user_version = 14`，且 v15 新增 `memory_cards` 表与个人 Wiki 均不存在。 | **通过**（`test-results/p43a/run04/evidence.jsonl`） |
| **定向自动化回归** | `backend\.venv\Scripts\python.exe -m pytest -p no:cacheprovider test/test_memory.py test/test_history.py test/test_author.py test/test_page_exercises.py test/test_zone_bundles.py -k "v14 or migrate or migration or legacy or backup or restore or downgrade or python_code" -v` | **12 passed, 0 failed**（`10.87s`） |

- **非阻断观察项（记录供 B2 参考，不扩大 A 范围）**：
  1. 旧 `python_code` 题降级时，[backend/app/course.py](../backend/app/course.py) 将 `starterCode` 自动包进 Python 围栏代码块（超长带 `# ...` 标记截断），但多行纯代码 `answer` 未自动加代码块围栏，在 Markdown 渲染中会折成连续行（文字内容完整、无数据丢失，已在 `old-course-light-card.png` 观察到）；如需改善旧 Python 题参考答案排版，可在 B2 评估极小修补，或维持现状在升级说明中提示保留备份。
  2. `pytest` 仍带既有 `StarletteDeprecationWarning`（按 §1 约定不升级依赖消警）。
- **未测范围与边界**：本轮仅执行已获批的 P43-A（未修改发布流程与打包脚本、未构建 v2.0.0 候选便携包与独立 Skill ZIP、未跑 B3 全量离线与桌面多场景回归、未跑 B4 独立 Windows 启动器实测、未跑 C 双包闭环、未触发任何真实模型调用或打标签）。
- **验收建议**：P43-A（A1、A2、A3）全部验收条件已独立验证通过且无阻断项，**建议签核 P43-A**；签核后如确认同时启动 **P43-B 与 P43-C**（或先启动 P43-B），请明确批准范围即可推进实施。

## 7. P43-D 正式发行与复验（2026-12-26）

### 7.1 标签与首轮检查

- 签核 A–C 后，确认远端主分支为 `03e47c8`，本地与远端均无同名标签或 Release。执行 `git tag -a v2.0.0` 指向已验提交 `3bd2ac9`，仅推送该标签。标签对象为 `67c6ad1`。
- [首次标签构建 #8](https://github.com/byless91/DevLearn/actions/runs/51953563065) 完成离线测试和打包，便携包跨包检查因 `KeyError: 'zoneId'` 停止。上传和发布都未运行。复查 GitHub，原标签存在，Release 接口返回 404，最新版仍为 v1.3.0。
- 用户确认保留标签，仅修正工作流并全量重跑。按 [ZoneBundlePreview 与 ZoneBundleInstalled](../backend/app/zone_bundles.py) 区分预览的 `manifest.zoneId` 与确认后的 `zoneId`。用 RC1 在隔离目录复跑原检查，修正预览断言后跨包与只读 MCP 均通过。执行者仅修改 [工作流一行](https://github.com/byless91/DevLearn/commit/3b418525fbd77ebdca294965a95e01898b9051e8)。
- 独立核对 `git diff v2.0.0 3b41852`，差异仅为上述断言和未入包的 `AGENTS.md`、`docs/P43_TASKS.md`、`docs/PHASE_INDEX.md`。应用、课程、Skill、依赖锁与打包脚本完全一致。以 `main@3b41852` 和版本参数 `v2.0.0` 启动[手动发布检查 #9](https://github.com/byless91/DevLearn/actions/runs/51954785254)。手动触发只生成构建产物，不会自动发布。

### 7.2 发布产物与复验

[GitHub Release v2.0.0](https://github.com/byless91/DevLearn/releases/tag/v2.0.0) 于 2026-12-26 21:53（UTC+8）正式发布，Release ID `498465154`。GitHub 的 `latest` 返回 v2.0.0，非草稿、非预发布。原标签未移动。

- **发布检查**　#9 的 lint、结构、生产构建、OpenAPI、离线教学评测与 RAG 门禁通过。Node 测试 81 项通过，`python -m pytest test --ignore=test/test_launcher.py -q` 为 198 通过、2 跳过、1 警告。Skill 独立运行、便携包与 MCP 检查均通过。手动工作流按设计跳过自动发布。
- **发布前**　核对 Actions 归档 `17914073685` 的提交、字节数及总 SHA-256，校验四项文件名及内容。双包分别与 .sha256 和构建日志一致。隔离复跑通过后，使用 GitHub 发行页选择已有标签并上传四项原始文件。
- **发布后**　通过公开 Release 接口重新下载两份 ZIP 和对应校验文件，校验 GitHub 发布摘要、大小、ZIP 完整性及校验文件。四项与上传文件逐字节一致。

| 正式附件 | 字节 | SHA-256 |
|---|---:|---|
| [DevLearn-v2.0.0-win-x64.zip](https://github.com/byless91/DevLearn/releases/download/v2.0.0/DevLearn-v2.0.0-win-x64.zip) · [校验文件](https://github.com/byless91/DevLearn/releases/download/v2.0.0/DevLearn-v2.0.0-win-x64.zip.sha256) | 89,024,067 | `5a4f48bd320bde7b1034e0477ef29766c669e956714193e29e0fec431c4d4bcb` |
| [devlearn-creator-skill-v2.0.0.zip](https://github.com/byless91/DevLearn/releases/download/v2.0.0/devlearn-creator-skill-v2.0.0.zip) · [校验文件](https://github.com/byless91/DevLearn/releases/download/v2.0.0/devlearn-creator-skill-v2.0.0.zip.sha256) | 35,640 | `3c50e5352dd2adcab09bb9f5878f22f3567c3e51f56d09c824ba1a6e58913570` |

与 RC1 对照，正式包内 Python 由 3.13.14 变为 3.13.18，Node 由 24.14.0 变为 24.24.0。除运行时与 pnpm 生成的路径、时间元数据外，换行归一化后应用文件与独立 Skill 内容一致。验收以公开下载件为准。

### 7.3 公开下载件的独立实测

- **双包互通**　复用本机 `test-results/p43c/verify_candidates.py`，在内存中指定正式版本和全新工作目录。独立 Python 以 `-I -S` 运行 Skill 的 `init`、`validate`、`build`、`check-upgrade`，构建两个版本的专区包。便携包用随附 Python、Node 在中文与空格目录启动，系统 PATH 仅保留 Windows 系统路径。离线导师、内置练习、取消导入零写入、确认导入、取消升级、覆盖升级、重启持久化、导出隐私隔离和 MCP 授权边界均通过。证据为本机 `test-results/p43d/dual.log`。
- **旧库升级与退回**　复用本机 `test-results/p43a/rehearse.py` 的 A1–A3，将新版运行目录切换到正式下载件。用 v1.3.0 正式包生成 v14 库，直接升级与 `--restore --into` 恢复两条路径均迁移到 v15，各重启核对进度、标签、笔记、旧课程和草稿。Edge 检查旧题显示、参考答案代码排版和禁执行，内置练习修正后 2/2 通过。网页备份与 `--backup` 摘要一致，恢复后绑定只读、重建索引后中文检索正常。损坏快照、活库与非空目标均拒绝。用 v1.3.0 恢复升级前快照并启动，原数据一致。证据为本机 `test-results/p43d/upgrade01/evidence.jsonl` 和 `old-course-light-card.png`。
- **边界与建议**　正式包使用随机本机端口，未重复占用日常 8765。Windows Shell 打开与自动配对实测为 §6.4 的 RC1，两包启动脚本一致。未调用外部付费模型，未做移动端专项。工作流有上游 Action 运行时弃用提示，本次实际运行成功。建议签核 D，后续按真实使用反馈维护。

### 7.4 用户签核与维护交接

2026-12-26，用户签核 P43-D。P43 全部完成，集中开发阶段正式结束，DevLearn 进入稳定维护期。以 [v2.0.0](https://github.com/byless91/DevLearn/releases/tag/v2.0.0) 为发布基线，发布说明与验收记录已在 `a811982` 同步，[主分支 CI](https://github.com/byless91/DevLearn/actions/runs/51958048082) 通过。后续优先处理实际使用中可复现的缺陷、数据安全与兼容性问题，大型功能另行评估。
