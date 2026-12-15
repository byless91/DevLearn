# P28 计划与验收：工作台效率收敛、读码按需选文件与上手/备份发行体验

- **状态**：`用户已签核`（P28-A / P28-B 均已独立复验并获用户签核）
- **起始提交**：`c2c5de2`（`main` / `origin/main`）
- **前置参考**：[AGENTS.md](../AGENTS.md)、[DECISIONS.md](DECISIONS.md)（D-01–D-11）、[ARCHITECTURE.md](ARCHITECTURE.md)、[README.md](../README.md)
- **设计技能**：`frontend-design`（`~/.gemini/config/skills/frontend-design/SKILL.md`，已通读），严格遵循 [D-06](DECISIONS.md#d-06全站统一浅色暖纸白与桌面端优先覆盖总指导书-91-深色默认) 暖纸白浅色桌面优先体系与 [D-08](DECISIONS.md#d-08个人可维护单仓库克制增量与渐进式抽离) 克制增量原则。

---

## 1. 阶段目标与分批节奏

结合 P27 后的外部综合审查意见与个人单仓库长期可维护性原则，本阶段聚焦两个高 ROI 的收敛主题，按先改工作台交互与数据展示、再收口上手引导/备份/启动器与 README 实机图文的顺序拆分为 **P28-A** 与 **P28-B** 两批（逐批实施、独立复验与签核，确保最终截出的 README 实机图与发行脚本覆盖全部最新体验）：

- **P28-A：工作台专注效率、读码按需选文件与节点真实学习证据**
  1. 左右分栏一键折叠、栏宽/折叠状态本地记忆与 3 个安全桌面快捷键；
  2. 项目读码两阶段预览支持按需勾选/取消候选文件（零额外网络请求、零新表）；
  3. 知识点微课与图谱详情直接呈现已有真实学习证据（关联章节完成度、私人笔记与已学标记，零新表、零额外 SQL）。
- **P28-B：首次上手轻量引导、页面内个人备份导出、Windows 一键诊断/启动与 README 实机图文**
  1. 页面内一键导出独立个人 `.db` 学习库备份（复用现有 `maintenance.snapshot`，严守只导出不热覆盖的安全边界）；
  2. 首次进入工作台的极简可关闭上手引导条（不新增重型仪表盘首页与多余左侧导航）；
  3. 增强 `scripts/start.ps1` 支持 `-CheckOnly` 环境体检与 `-Setup` 一键环境准备/构建；
  4. 基于最新生产构建截取 3–4 张脱敏 1440px 高清实机截图存入 `docs/assets/`，升级 `README.md` 展示与上手步骤。

---

## 2. 详细范围与取舍（遵循 D-08）

### P28-A 范围

#### A1. 工作台左右栏一键折叠、布局持久化与桌面快捷键
- **交互与视觉（对齐 `frontend-design` 与 D-06）**：
  - 复用 `AppHeader.tsx` 已预留的 `rightSlot`（不新增顶栏外悬浮条、不造四套模式切换器），在课程学习与知识点学习视图（含导师栏的桌面视图）放置两个 28px 克制图标按钮：「收起/展开目录栏」与「收起/展开导师栏」，带 `aria-pressed` / `aria-label` 与快捷键提示；在「课程与内容」或「知识关系图谱」视图仅展示适用的目录栏折叠按钮（不干扰图谱自有的「打开图谱导师」抽屉）。
  - 折叠状态与用户拖动的左右栏宽度统一持久化至 `localStorage["devlearn.layout"]`（读取时做安全范围 `clamp` 与异常兜底）；左栏底部「恢复默认栏宽」按钮及折叠后的恢复入口均支持一键恢复默认展开与默认栏宽（216px / 300px）。
  - 仅支持 **3 个低冲突桌面快捷键**（使用 `Alt` 组合避免劫持 Edge 的 `Ctrl+B/K/L/T/W`，并在中文输入法 `isComposing` 时跳过；在 `input`/`textarea`/Monaco 编辑器内仅放行不影响文本输入的明确动作）：
    - `Alt+[`：折叠 / 展开左侧导航栏
    - `Alt+]`：折叠 / 展开右侧导师栏（仅学习/知识点视图）
    - `Alt+/`：聚焦右侧导师输入框（若导师栏已折叠则自动展开后再聚焦）
  - 折叠导师栏后若正有流式回答完成，顶栏导师切换按钮显示低调青绿提示点，展开即消。

#### A2. 项目读码预览按需勾选文件
- **后端（`backend/app/project_sources.py`）**：
  - `ApplyRead` 新增可选字段 `selectedPaths: list[str] | None = Field(default=None, max_length=12)`（默认 `None` 保持 100% 向后兼容）。
  - `apply_read` 收到 `selectedPaths` 时：规范化并去重，校验至少包含 1 个文件且每个路径必须属于当前暂存 `PendingRead.result` 的文件列表（否则返回 `422`，且**不销毁**暂存预览以便用户更正重提交）；筛选后重算 `totalBytes` 并落盘；当选中子集少于预览全集时置 `target = None`，防止后续一键「重新同步」静默带回用户取消的文件。
- **前端（`frontend/src/ResourceLinks.tsx`）**：
  - 仅在多文件项目预览（`kind !== "doc"` 且 `files.length > 1`）中，为预览清单每一行增加复选框（默认全选），并在预览头部实时显示 `已选 X / Y 个文件 · Z KiB` 及「全选 / 仅留核心入口」或一键全选复位；当勾选数为 0 时禁用「使用此项目」并提示「请至少保留 1 个文件」。
  - 单文件项目或静态参考文档预览保持简洁，不显示多余复选框。

#### A3. 知识点真实学习证据展示（零新表）
- **后端（`backend/app/knowledge.py`）**：
  - `LessonLink` 新增字段 `completed: bool = False`，在 `graph_view` 构筑 `LessonLink` 时直接复用已查询的 `completed: set[tuple[str, str]]` 填充，零额外数据库查询、零新表。
- **前端（`frontend/src/NodeStudy.tsx`、`frontend/src/Graph.tsx`、`frontend/src/style.css`）**：
  - 知识点学习页（`NodeStudy.tsx`）标题区下方增加一行紧凑的「学习记录」证据胶囊（仅在有真实证据或关联课程时显示，绝不编造百分比、不增加 6 态复杂度）：
    - 关联章节完成度：`关联章节 X / Y 已完成`（如有课程关联）
    - 笔记状态：`已记个人笔记`（仅 `personal.markdown.trim()` 或 `personal.resources.length > 0` 时显示）
    - 掌握状态：`已标记已学` / `关联课程已学完`（分别对应 `mastered` / `courseMastered`）
  - 左栏「关联课程」列表与图谱右侧节点详情卡（`Graph.tsx`）同步对已完成关联章节显示低调的「已完成」标记与汇总计数，帮助用户一眼判断哪里已验证、哪里待补。

---

### P28-B 范围

#### B1. 页面内一键导出个人学习库备份
- **后端（`backend/app/main.py` 复用 `backend/app/maintenance.py`）**：
  - 新增 `POST /api/maintenance/backup`（强制走现有 `Cookie + X-CSRF-Token + Host/Origin` 鉴权）。
  - 在服务端临时目录调用现有 `maintenance.snapshot(manager.history.db_path, stage_path)` 生成经过完整性与 schema 校验的独立 rollback-mode `.db` 文件，通过 `FileResponse` 返回 `application/octet-stream` 下载（文件名 `devlearn-backup-YYYYMMDD-HHMMSS.db`），并在 `BackgroundTask` 中清理临时目录。
  - **安全红线**：不提供浏览器内直接上传覆盖运行中 `learning.db` 的“热恢复”接口（防止破坏 WAL 或覆盖当前库），恢复仍须离线运行 `python -m backend.serve --restore <快照> --into <空目录>`。
- **前端（`frontend/src/LocalContent.tsx`、`frontend/src/api.ts`、`frontend/src/style.css`）**：
  - 在「课程与内容」页面底部新增紧凑的「本机数据备份」区（与现有学习专区/草稿卡片风格一致）：点击「导出学习库备份」后展开内联确认条，清晰告知「备份包含私人笔记、进度、自编课与自定义图谱，不含 API 密钥；快照未加密，请妥善保管、切勿当作专区包分享」，确认后调用 `POST /api/maintenance/backup` 下载 `.db` 并提示成功；同区提供折叠的「恢复方法」一行离线命令与一键复制按钮。

#### B2. 首次使用轻量上手引导条
- **前端（`frontend/src/Workspace.tsx`、`frontend/src/style.css`）**：
  - 不新建独立重型首页，不增加左侧导航项（保持「学习 / 知识关系图谱 / 课程与内容」3 项极简结构）。
  - 仅在同时满足以下条件时，在学习主区顶部渲染一条紧凑可关闭的暖白上手引导条：
    1. 未关闭过（`localStorage["devlearn.onboardingDismissed"] !== "1"`）；
    2. 当前课程无任何 `completed` 章节进度且本地无自编草稿（真正的新手现场，老用户升级后不打扰）。
  - 引导条只包含一句人话定位 + 3 个直接行动按钮：「从第 1 章开始」（关闭提示并聚焦本章阅读/练习）、「浏览知识图谱」（跳转图谱）、「配置 AI 模型」（打开导师设置）以及右侧「不再提示」关闭按钮。

#### B3. Windows 一键体检与启动收敛
- **脚本（`scripts/start.ps1`）**：
  - 在现有脚本上增量扩展两个开关参数，不新增冗余脚本文件：
    - `-CheckOnly`：逐项检查 Windows PowerShell、Node 24、Python 3.13、`uv`、Corepack、`backend/.venv`、`frontend/dist`、`agent/dist`，以清晰中文表格/状态输出，缺失时打印精确单行安装或修复指令并返回非零退出码；
    - `-Setup`：先检查基础运行时（Node 24 / uv / Python 3.13），确认齐全后自动串行执行 `uv sync --project backend --locked --python 3.13` → 临时目录启用 `corepack pnpm` → `pnpm.cmd install --frozen-lockfile` → `pnpm.cmd build`，失败即停并给出明确排查指引，绝不静默下载未知安装器。
  - 默认无参 `.\scripts\start.ps1` 在检测到 `.venv` 或 `dist` 缺失时，错误提示直接指引运行 `.\scripts\start.ps1 -Setup`。

#### B4. README 实机图文与上手文档收敛
- 在 P28-A 与 P28-B 代码全部复验通过后，通过隔离端口 Edge 剧本在最新生产构建下生成 3–4 张 1440px 脱敏高清实机截图（放入 `docs/assets/`，人工逐张审图并做隐私扫描，确保无本机用户名、路径、密钥或测试脏数据）：
  1. `docs/assets/workbench-study.png`（课程学习 + 代码练习 + 导师问答）
  2. `docs/assets/knowledge-graph.png`（宽屏知识图谱 + 节点学习证据）
  3. `docs/assets/node-study-notes.png`（知识点微课「教材 / 我的笔记」与项目读码）
  4. `docs/assets/author-ai-exercise.png`（自编课 AI 辅助编题与双向试跑校验）
- 同步精简 `README.md` 的顶部展示与 3 步快速上手（推荐 `.\scripts\start.ps1 -Setup` → `.\scripts\start.ps1`，保留手动步骤折叠/备选说明）。

---

## 3. 取舍与新增项说明（D-08 约束审查）

- **新增外部依赖**：**0 个**（前端、后端、Agent 均零新依赖，不引入 Electron/Tauri、UI 组件库或状态管理库）。
- **SQLite 表结构变更**：**0 处**（`user_version` 维持 `14`，共 14 张表）。
- **新增代码文件**：**0 个**（全部复用现有模块：`Workspace.tsx`、`AppHeader.tsx`、`ResourceLinks.tsx`、`NodeStudy.tsx`、`Graph.tsx`、`LocalContent.tsx`、`style.css`、`project_sources.py`、`knowledge.py`、`main.py`、`scripts/start.ps1`；仅在 P28-B 末尾新增 `docs/assets/*.png` 3–4 张脱敏文档截图供 `README.md` 引用）。
- **明确不做（防臃肿）**：
  - 不扩充左栏导航（拒绝 7 入口重首页）；
  - 不做阅读/练习/读码/专注四模式硬切换器；
  - 不引入 6 态节点状态机或主观掌握百分比；
  - 不做全站深浅双主题；
  - 不提供浏览器内热覆盖恢复 `learning.db`；
  - 不在当前阶段重写 Python OS 沙箱（高危 AST 提示与进程隔离留作后续独立小阶段评估）。

---

## 4. 涉及文件与风险清单

### 涉及文件
- **P28-A**：
  - 后端：`backend/app/project_sources.py`、`backend/app/knowledge.py`
  - 契约：`frontend/openapi.json`、`frontend/src/schema.d.ts`
  - 前端：`frontend/src/Workspace.tsx`、`frontend/src/AppHeader.tsx`、`frontend/src/ResourceLinks.tsx`、`frontend/src/NodeStudy.tsx`、`frontend/src/Graph.tsx`、`frontend/src/style.css`
  - 测试：`test/test_project_sources.py`（或现有读码测试）、`test/test_knowledge.py`（或现有知识图谱测试）、`test/author_browser.mjs`（新增 `--p28` 离线桌面回归用例）
- **P28-B**：
  - 后端：`backend/app/main.py`（复用 `backend/app/maintenance.py`）
  - 契约：`frontend/openapi.json`、`frontend/src/schema.d.ts`
  - 前端：`frontend/src/api.ts`、`frontend/src/LocalContent.tsx`、`frontend/src/Workspace.tsx`、`frontend/src/style.css`
  - 脚本与文档：`scripts/start.ps1`、`docs/assets/*.png`、`README.md`、`docs/ARCHITECTURE.md`、`docs/DECISIONS.md`（若需补充备份导出入口说明）
  - 测试：`test/test_maintenance.py`（增加 `POST /api/maintenance/backup` 正常/未鉴权拒绝/损坏恢复保护测试）、`test/author_browser.mjs`（扩展 `--p28` 覆盖引导条、备份导出与截图）

### 风险与缓解
1. **快捷键与编辑器/浏览器冲突**：仅使用 `Alt+[`、`Alt+]`、`Alt+/`，在 `event.isComposing` 时直接忽略，且不拦截常规打字；在 Edge 回归中实测快捷键展开/折叠与焦点跳转。
2. **折叠后布局宽度异常或小屏错位**：桌面端 `> 850px` 时通过 `data-rail-collapsed` / `data-right-collapsed` 控制网格列为 `0` 并隐藏对应拖拽手柄；移动端（`<= 850px`）自动忽略桌面折叠态，避免空白屏。
3. **备份接口泄漏或残留临时文件**：`POST /api/maintenance/backup` 强制经由现有 Session Cookie + `X-CSRF-Token` + `Host`/`Origin` 中间件，且使用 `TemporaryDirectory` + `BackgroundTask` 清理，响应头设 `Cache-Control: no-store`。
4. **读码部分勾选后重同步语义混乱**：发生子集筛选时 `target` 显式置 `None`，与既有 `excludePaths` 语义保持一致；若 `selectedPaths` 含非预览路径或为空，返回 `422` 且保留暂存预览让用户重新勾选。
5. **README 截图泄密风险**：截图脚本在隔离空 `DEVLEARN_DATA_DIR` 下使用纯内置脱敏内容生成，提交前人工逐张查看并执行暂存隐私扫描。

---

## 5. 可观察验收条件

### P28-A 验收条件
1. **折叠与持久化**：1440px 与 1280px 及 125% 缩放下，点击顶栏目录/导师折叠按钮或按 `Alt+[` / `Alt+]` 可平滑收起与展开对应栏，刷新页面后栏宽与折叠态保持；点「恢复默认栏宽」恢复展开与默认宽度；按 `Alt+/` 在导师栏收起时自动展开并聚焦输入框。
2. **读码勾选**：多文件项目预览卡默认全选并实时显示 `已选 X / Y 个文件 · Z KiB`；取消部分文件后点「使用此项目」，保存的摘要仅含选中文件；全部取消时按钮禁用且后端对空列表/越界路径返回 `422` 且保留预览。
3. **学习证据**：完成某关联章节或记录私人笔记后，对应知识点微课顶部与图谱右侧详情卡正确呈现 `关联章节 X / Y 已完成`、`已记个人笔记` 等真实证据（无进度/笔记时不展示多余空徽章）；全套构建、契约 `--check`、Node 单测、离线 `pytest` 与串行 Edge 回归通过。

### P28-B 验收条件
1. **页面内备份导出**：未配对或缺少 `X-CSRF-Token` 调用 `POST /api/maintenance/backup` 返回 `403`；正常确认点击后浏览器下载合法 `.db` 文件（可通过 `maintenance.validate` 校验且不含 WAL 边车），服务端无临时文件残留。
2. **首次上手引导**：全新空进度数据目录打开工作台显示紧凑引导条，3 个快捷动作均可用，点击「不再提示」后刷新不再出现；存在任意已完成章节时默认不显示。
3. **启动脚本体检**：`.\scripts\start.ps1 -CheckOnly` 正确输出各项环境状态，缺失构建产物时返回非零并提示 `-Setup`。
4. **README 图文与隐私**：`README.md` 展示最新清晰实机截图与简化启动命令，全部文档链接有效，暂存隐私扫描 0 风险。

---

## 6. P28-A 交付与独立复验记录（2026-12-15）

### 6.1 实际改动范围与 D-08 复核结论
- **新增外部依赖 / 数据库迁移 / 新增代码文件**：均为 **0**（`AppHeader.tsx` 原已提供 `rightSlot`，未产生多余改动）。
- **后端**：
  - `backend/app/project_sources.py`：`ApplyRead` 新增可选 `selectedPaths`（≤12）；`apply_read` 在释放暂存预览前校验非空与预览集合归属，异常返 `422` 且保留预览支持重试，子集裁剪时重算 `totalBytes` 并置 `target = None` 守住重同步语义。
  - `backend/app/knowledge.py`：`LessonLink` 新增 `completed: bool = False`，复用 `graph_view` 既有 `completed` 集合填充，零额外 SQL。
- **契约**：`frontend/openapi.json`、`frontend/src/schema.d.ts` 已同步更新并通过 `--check`。
- **前端**：
  - `frontend/src/Workspace.tsx`、`frontend/src/style.css`：持久化 `localStorage["devlearn.layout"]`（`rail` / `right` / `railCollapsed` / `rightCollapsed`），顶栏 `rightSlot` 提供目录栏与导师栏（仅课程/知识点视图）折叠图标按钮、折叠态未读提示点、单处「重置布局」入口及 `Alt+[` / `Alt+]` / `Alt+/` 快捷键（避开 IME 与模态框，移动端自动忽略桌面折叠态）。
  - `frontend/src/ResourceLinks.tsx`：多文件项目预览卡支持逐文件复选框、实时显示 `已选 X / Y 个文件 · Z KiB` 与「全选」恢复、0 选禁用提交并提示、`422` 保留预览重试；单文件与静态参考文档预览保持简洁无复选框。
  - `frontend/src/NodeStudy.tsx`、`frontend/src/Graph.tsx`：基于真实已有数据展示 `关联章节 X / Y 已完成`、`已记个人笔记`、`已标记已学 / 关联课程已学完` 及已完成章节标记；无记录时不堆砌空占位标签。
- **测试**：新增 `test/test_project_sources.py` 选文件校验/恢复/重同步测试、`test/test_knowledge.py` 章节完成态透出测试与 `test/author_browser.mjs --p28` 全流程桌面回归（含原生 125% 缩放）。

### 6.2 独立复验命令与结果（100% 离线）
| 检查项 | 命令 | 结果 |
|---|---|---|
| 生产构建 | `pnpm.cmd build` | **通过**（Exit 0，Worker `tsc` + 前端 `tsc --noEmit` + Vite 构建） |
| 契约校验 | `pnpm.cmd --filter devlearn-web exec openapi-typescript openapi.json -o src/schema.d.ts --check` | **通过**（Exit 0） |
| 离线教学评测 | `node test/eval/run_eval.mjs` | **通过**（16/16 PASS） |
| Node 单测 | `node --test test/markdown.test.mjs test/eval/eval.test.mjs test/hash-route.test.mjs test/session.test.mjs test/teaching-settings.test.mjs test/approval.test.mjs test/author-session.test.mjs test/dev-proxy.test.mjs` | **通过**（54/54 PASS） |
| 后端离线 `pytest` | `backend\.venv\Scripts\python.exe -m pytest -p no:cacheprovider test --ignore=test/test_launcher.py -q` | **通过**（136 passed, 2 skipped） |
| Edge `--p28` | `node test/author_browser.mjs frontend/dist --p28` | **通过**（含原生 125% 缩放、快捷键、折叠记忆、勾选文件与节点证据） |
| Edge `--p23` | `node test/author_browser.mjs frontend/dist --p23` | **通过**（项目读码两阶段协议与 125% 缩放无回归） |
| Edge `--p26` | `node test/author_browser.mjs frontend/dist --p26` | **通过**（划词存摘记与知识点视图无回归） |
| Edge `--workbench-visual` | `node test/author_browser.mjs frontend/dist --workbench-visual` | **通过**（全站视觉、深色 Diff、图谱与 `#pair=` 无回归） |
| 截图与隐私复核 | 人工核看 `test-results/p28-exec/` 6 张截图 + `git diff` 隐私扫描 | **通过**（1440/1280/125% 排版对齐零溢出，隐私扫描 0 命中） |

- **未验证项（按 Windows 8765 护栏跳过）**：`test/test_launcher.py`、`test/browser.mjs`、`test/launcher_browser.mjs`（避免干扰本机 `127.0.0.1:8765` 日常实例）。
- **独立复核验收建议**：**建议签核 P28-A**（所有验收条件满足，符合 D-06 与 D-08 克制增量标准，无遗留缺陷）。
- **用户签核**：2026-12-15 用户已签核 P28-A，批准提交推送至 `origin/main`（提交 `39d671d`），并批准启动 P28-B。

---

## 7. P28-B 交付与独立复验记录（2026-12-15）

### 7.1 实际改动范围与 D-08 复核结论
- **新增外部依赖 / 数据库迁移 / 新增代码文件**：均为 **0**（仅新增 4 张脱敏 1440px 实机截图 `docs/assets/*.png` 供 `README.md` 展示）。
- **后端**：
  - `backend/app/storage.py`：`History` 显式保存权威路径 `self.db_path`。
  - `backend/app/main.py`：新增受现有 Session Cookie + `X-CSRF-Token` + `Host`/`Origin` 中间件保护的 `POST /api/maintenance/backup`，在临时目录调用 `maintenance.snapshot()` 生成经完整性和 schema 校验的独立 rollback-mode `.db` 快照并以 `FileResponse`（`application/octet-stream`、`Cache-Control: no-store`）返回下载，`BackgroundTask` 清理临时目录，异常即时清理并返 `503`；严守 D-09 红线不提供浏览器热覆盖恢复入口。
- **契约**：`frontend/openapi.json`、`frontend/src/schema.d.ts` 已同步更新并通过 `--check`。
- **前端**：
  - `frontend/src/api.ts`：`apiBlob` 支持省略请求体发起带 `X-CSRF-Token` 的 `POST` 下载请求，兼容全部已有调用方。
  - `frontend/src/LocalContent.tsx`、`frontend/src/style.css`：底部新增紧凑「本机数据备份」卡片，提供「导出学习库备份」→ 暖琥珀色隐私确认条 → 真实 `.db` 下载与状态反馈，并附折叠「如何恢复备份？」离线命令及一键复制。
  - `frontend/src/Workspace.tsx`、`frontend/src/style.css`：在不扩左栏、不造重首页的前提下，仅在「未关闭（`localStorage["devlearn.onboardingDismissed"]`）且无已完成章节、无非内置课程、无自定义专区」的新手现场顶部展示紧凑上手引导条（从第 1 章开始 / 浏览知识图谱 / 配置 AI 模型 / 不再提示）。
- **脚本与文档**：
  - `scripts/start.ps1`：保留 UTF-8 BOM 兼容 Windows PowerShell 5.1，新增 `-CheckOnly`（6 项中文体检与单行修复指引）与 `-Setup`（先校验运行时、绝不静默下载未知安装器，再串行 `uv sync` + Corepack `pnpm install --frozen-lockfile` + `pnpm build`）。
  - `docs/assets/*.png`（4 张 1440×900 脱敏实机图：`workbench-study.png`、`knowledge-graph.png`、`node-study-notes.png`、`author-ai-exercise.png`）已嵌入 `README.md`，并同步更新 `docs/ARCHITECTURE.md` 与 `docs/DECISIONS.md`（D-09 / D-10）。
- **测试**：`test/test_history.py` 新增 Web 备份鉴权/下载/密钥排除/临时目录清理/完整还原测试；`test/author_browser.mjs --p28` 扩展覆盖新手引导显示/持久化/有进度自动隐藏、页面 `.db` 真实下载与 SQLite 头校验及 125% 缩放检查（另增 `--p28-assets` 隔离生成文档截图）。

### 7.2 独立复验命令与结果（100% 离线）
| 检查项 | 命令 | 结果 |
|---|---|---|
| 启动脚本体检 | `powershell -ExecutionPolicy Bypass -File scripts/start.ps1 -CheckOnly` | **通过**（Exit 0，6/6 `[OK]`） |
| 生产构建 | `pnpm.cmd build` | **通过**（Exit 0） |
| 契约校验 | `pnpm.cmd --filter devlearn-web exec openapi-typescript openapi.json -o src/schema.d.ts --check` | **通过**（Exit 0） |
| 离线教学评测 | `node test/eval/run_eval.mjs` | **通过**（16/16 PASS） |
| Node 单测 | `node --test test/markdown.test.mjs test/eval/eval.test.mjs test/hash-route.test.mjs test/session.test.mjs test/teaching-settings.test.mjs test/approval.test.mjs test/author-session.test.mjs test/dev-proxy.test.mjs` | **通过**（54/54 PASS） |
| 后端离线 `pytest` | `backend\.venv\Scripts\python.exe -m pytest -p no:cacheprovider test --ignore=test/test_launcher.py -q` | **通过**（137 passed, 2 skipped） |
| Edge `--p28` | `node test/author_browser.mjs frontend/dist --p28` | **通过**（P28-A/B 全流程与原生 125% 缩放通过） |
| Edge `--p23` | `node test/author_browser.mjs frontend/dist --p23` | **通过**（项目读码两阶段协议与 125% 缩放无回归） |
| Edge `--workbench-visual` | `node test/author_browser.mjs frontend/dist --workbench-visual` | **通过**（全站视觉、深色 Diff、图谱与 `#pair=` 无回归） |
| 文档链接、截图与隐私复核 | 194 处文档链接/锚点/图片路径校验 + 人工核看 4 张 `docs/assets/*.png` 与 3 张交互截图 + `git diff` 隐私扫描 | **通过**（链接 0 错误，截图无本机路径/用户名/错位，隐私扫描 0 命中） |

- **未验证项（按 Windows 8765 护栏跳过）**：`test/test_launcher.py`、`test/browser.mjs`、`test/launcher_browser.mjs`（保护本机 `127.0.0.1:8765` 日常实例）；`scripts/start.ps1 -Setup` 未在已有完整依赖目录上重复跑联网安装（已静态逐行核对 PowerShell 5.1 语法与退出码检查，并在本机实测 `-CheckOnly` 通过）。
- **独立复核验收建议**：**建议签核 P28-B（全阶段 P28 收官）**。
- **用户签核**：2026-12-15 用户已签核 P28-B 并批准提交推送至 `origin/main`，P28 全阶段正式收官。
