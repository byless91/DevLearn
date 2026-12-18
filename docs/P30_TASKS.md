# P30 计划与验收：体验减法、界面收口与产品边界固化

- **状态**：`用户已签核`
- **起始提交**：`46ffef6`（P29 代码基线 `4c13418`，已补入 P32 体检记录）
- **前置参考**：[AGENTS.md](../AGENTS.md)、[DECISIONS.md](DECISIONS.md)（D-01–D-11）、[ARCHITECTURE.md](ARCHITECTURE.md)、[README.md](../README.md)
- **设计技能**：`frontend-design`（`~/.gemini/config/skills/frontend-design/SKILL.md`，已通读），严格遵循 [D-06](DECISIONS.md#d-06全站统一浅色暖纸白与桌面端优先覆盖总指导书-91-深色默认) 暖纸白浅色桌面优先体系与 [D-08](DECISIONS.md#d-08个人可维护单仓库克制增量与渐进式抽离) 克制增量原则。

---

## 1. 阶段目标与产品拍板前提

围绕 `v1.0.0`（P29）后的源码与视觉审查反馈，本阶段坚持**“只做减法与收口，不横向堆功能”**，集中消除界面冗余、路径裸露与交互噪音，同时固化两项已获用户拍板的产品取舍：

- **产品取舍 1（已拍板）**：完整保留图谱「我的标签（`knowledge_tags`）」，不冻结、不隐藏。
- **产品取舍 2（已拍板）**：保留本机 NTFS 目录绑定练习（`workspaces.py` / Diff / 撤销 / 中断恢复）的全部既有安全链路与回归测试，但在产品定位与界面文案中明确降级为**「进阶：本机目录练习」**并冻结新功能迭代，日常学习默认以页面内编辑器与自测为主。

---

## 2. 详细范围

### 2.1 导师输入区减重与离线示例清晰标注
- **涉及文件**：`frontend/src/Tutor.tsx`、`frontend/src/TutorThread.tsx`、`frontend/src/Workspace.tsx`、`frontend/src/style.css`
- **具体改动**：
  1. **输入区底栏减重**：已配置真实模型（`realAllowed`）时，将 `<select aria-label="调用方式">`（`离线演示` / `真实模型`）从 300px 窄输入区底栏 `.tutor-composer-foot` 移至导师栏顶部 `.tutor-header-actions`（紧凑宽度、不挤压「新对话」与上下文占比，未配置模型时仍不显示）；底栏只保留 `+ 引用` 与 `发送提问`（绑定本机目录时保留 Guided/Assist 模式选择），回复阅读区更舒展。
  2. **离线示例清晰定位（不粗暴禁用离线体验）**：
     - 对 `mode === "simulated"` 的导师回复，在回复气泡头部展示克制的「离线示例」小标，防止新用户把本地模板误当真实 AI 能力；
     - 保留离线演示模式下的「存为笔记 / 划词存摘记」可体验性（保住零 Key 完整闭环与离线回归），但在保存离线示例回复到笔记时在反馈或提示中明确注明“已保存（离线示例内容）”并在保存气泡内带温和提示；
     - 首次上手引导条（`.onboarding-banner`）文案优化为明确突出「默认离线演示体验 · 1 分钟可接入 Ollama 或自己的 API Key」。

### 2.2 项目读码面板瘦身与本机短路径统一
- **涉及文件**：`frontend/src/ResourceLinks.tsx`、`frontend/src/style.css`
- **具体改动**：
  1. **本机绝对路径全面短格式化**：预览卡 `.candidate-source`、读取中状态、重新同步与已读清单详情 4 处统一通过 `formatDisplaySourceRef(...)` 显示末尾两级短路径（完整路径仅置于 `title` tooltip 供悬停核对），彻底消除界面裸露本机完整临时目录路径（如 `%USERPROFILE%\AppData\Local\Temp\...`）。
  2. **接入引导条自动收起**：`appliedGuide` 在显示 5 秒后自动收起（鼠标悬停或键盘焦点位于条内时暂停计时，移出后恢复；保留 `×` 手动关闭按钮）。
  3. **已读面板首屏瘦身**：将「每轮附带全部核心源码摘要 / 每轮附带文档正文」复选框及提示收进 `<details className="project-digest-details">` 折叠区内，使已读态默认只占紧凑一行当前项目条 + 单行折叠标题，不再把章节正文与自测区顶出首屏。

### 2.3 知识点页去重、保存提示自动消失与破坏操作降权
- **涉及文件**：`frontend/src/NodeStudy.tsx`、`frontend/src/style.css`
- **具体改动**：
  1. **去除重复的「标记为已学」按钮**：仅保留顶部标题栏一处 `masteryControl`，移除底部页脚 `.node-study-footer-actions` 中完全重复的第二个按钮。
  2. **保存提示自动消失**：`notice`（「教材已保存。」「笔记已保存。」等状态横幅）在 3.5 秒后自动消失（切节点/重新编辑时清除定时器，仍保留 `×` 立即关闭）。
  3. **「恢复默认」收进更多操作菜单**：复用现有 `ActionMenu`（`label="教材更多操作"`），仅在 `node.hasOverride` 时将破坏性的「恢复默认」放入菜单中，不再与「编辑教材」平级并列；点击后仍触发原有内联二次确认条（`确认恢复默认`）。

### 2.4 代码编辑器关闭 `stickyScroll`
- **涉及文件**：`frontend/src/Editor.tsx`
- **具体改动**：Monaco 编辑器与 Diff 编辑器配置补充 `stickyScroll: { enabled: false }`，消除短练习文件顶部吸顶函数头与正文行号连排造成的阅读干扰。

### 2.5 「课程与内容」统一导入入口
- **涉及文件**：`frontend/src/LocalContent.tsx`、`frontend/src/style.css`
- **具体改动**：
  - 将页头「导入专区包」与「导入本机目录」两个平行按钮合并为统一的 **「导入内容」** 按钮（按钮旁仅剩「新建阅读课」与「导入内容」，页头更清爽）；
  - 展开统一导入面板后，顶部提供清晰的两项来源切换（`role="tablist"` 或 `aria-pressed` 按钮组）：**「专区包（ZIP / GitHub）」**（默认，复用 `ZoneBundleImportPanel`）与 **「本机目录」**（复用原有本机目录预览/确认表单）；
  - 后端 `/api/zones/bundles/*` 与 `/api/packs/*` 保持原协议零改动，风险最低。

### 2.6 图谱边标签可读性与「适应视图」边距优化
- **涉及文件**：`frontend/src/Graph.tsx`、`frontend/src/style.css`
- **具体改动**：
  - 适当提高边关系文字对比度（`--graph-edge` 边标签文字采用更清晰的深灰/深青色并微调半透明白底内边距），让关系名一目了然；
  - `autoFit` / 「适应视图」根据画布当前宽度与详情侧栏是否展开动态留出更充裕的内边距，减少边缘节点文字被画布边界裁切。

### 2.7 磁盘绑定练习降级文案与决策固化
- **涉及文件**：`frontend/src/LessonPane.tsx`、`frontend/src/BindingDialog.tsx`、`docs/DECISIONS.md`
- **具体改动**：
  - 在课程页绑定入口及 `BindingDialog.tsx` 明确标注「进阶：本机目录练习（默认使用页面内练习即可）」；
  - 在 `docs/DECISIONS.md` D-03 增补“已冻结新功能迭代，定位为进阶可选能力”记录，并按审查建议给 `contracts.py` 中的 `current_lesson` 兼容项补充明确退出/清理条件（`v15 迁移后或 2027-03 评估移除`）。

### 2.8 自动记住上次学习位置（轻量隔天续接，零新表）
- **涉及文件**：`frontend/src/Workspace.tsx`
- **具体改动**：
  - 扩展现有 `localStorage` 偏好，新增轻量键 `localStorage["devlearn.lastPosition"]`（JSON：`{ zoneId, project, step }`，读取时做结构校验与异常兜底）；
  - 每次用户进入或切换有效课程章节时更新该记录；
  - 当用户无 Hash URL 重新打开根路径（`http://127.0.0.1:8765/`）时，`initialFallback` 优先恢复上次学习的专区、课程与章节（不再硬编码回 `mini-agent / messages`）；若原课程或章节已被删除/卸载，静默安全回落至当前专区默认课程或空态，不抛错、不增设重型首页。

### 2.9 AI 思考等待计时反馈（降低真实模型首字等待焦虑）
- **涉及文件**：`frontend/src/Tutor.tsx`、`frontend/src/TutorThread.tsx`、`frontend/src/style.css`
- **具体改动**：
  - 当导师请求处于 `running` 且尚未收到首字输出超过 **3 秒** 时，在当前回复等待态动态展示温和的秒级反馈（例如 `正在思考与组织回复（已等待 Xs），可随时取消…`），收到首个流式片段、取消或终态后立即清除定时器，避免思考型模型（如 DeepSeek）首字较慢时让用户误以为卡死。

---

## 3. 取舍与新增项说明（D-08 约束审查）

- **新增运行依赖**：**0 个**。
- **SQLite 表结构变更**：**0 处**（维持 `user_version = 14`）。
- **新增代码文件**：**0 个**（全部在现有文件内做减法与精修，净代码行数预计持平或微降）。
- **明确不做（留待 [P31 终局收官初步说明](P31_TASKS.md) 或已拒绝）**：
  - **保留「我的标签」**（用户明确会用到）；
  - **不删除磁盘绑定代码**（仅降级定位与冻结迭代）；
  - **不合并 8 种 `coachAction`**（经源码核实全部处于活跃教学闭环中）；
  - **不新增全局搜索浮层、重型仪表盘首页、深浅双主题、跨平台、移动端或 i18n**；
  - **不在本阶段拆 `runs.py` / `session.ts` / `Workspace.tsx` / `author_browser.mjs` 或改动 Python 执行隔离**（统一收口至 P31，避免体验减法与结构整理混在同一批次）。

---

## 4. 涉及文件与风险清单

### 涉及文件
- 前端：`frontend/src/Tutor.tsx`、`frontend/src/TutorThread.tsx`、`frontend/src/Workspace.tsx`、`frontend/src/ResourceLinks.tsx`、`frontend/src/NodeStudy.tsx`、`frontend/src/Editor.tsx`、`frontend/src/LocalContent.tsx`、`frontend/src/Graph.tsx`、`frontend/src/LessonPane.tsx`、`frontend/src/BindingDialog.tsx`、`frontend/src/style.css`
- 测试：同步更新受 UI 减法影响的既有浏览器回归选择器（`test/author_browser.mjs`、`test/course_browser.mjs`），并在 `test/author_browser.mjs` 新增 `--p30` 专项回归验证上述全部可观察点
- 文档：`docs/DECISIONS.md`、`docs/ARCHITECTURE.md`、`README.md`（若截图或入口文案有变化则同步）

### 风险与缓解
1. **既有端到端回归选择器受 UI 精简影响**：调研已精准定位 `author_browser.mjs` / `course_browser.mjs` 中涉及 `.tutor-composer-foot` 控件数、`导入专区包` / `导入本机目录`、`恢复默认` 与底部第二处 `标记为已学` 的断言，实施时同步适配并全量串行跑通 `--p22`、`--p23`、`--p26`、`--p27`、`--p28`、`--p30`、`--workbench-visual` 与 `course_browser.mjs`。
2. **导师顶栏在 300px 宽度及 125% 缩放下拥挤**：将顶栏「调用方式」做成紧凑自适应 `<select>`（`max-width` + 省略号），在 1280/1440 与原生 125% 缩放下截图核验不换行、不溢出。
3. **`appliedGuide` 与 `notice` 自动消失干扰测试断言或屏幕阅读器**：合理设置定时（3.5s / 5s）并支持悬停/聚焦暂停，避免太短导致用户看不清或测试偶发抖动。

---

## 5. 可观察验收条件

1. **导师栏与离线标注**：1440px / 1280px / 125% 缩放下，导师底栏 `.tutor-composer-foot` 仅含 `+ 引用` 与 `发送提问`（无模型下拉框）；配置真实模型后顶栏可一键切换 `离线演示` / `真实模型` 且不溢出；离线回复带清晰「离线示例」标记，仍可正常体验保存笔记且带离线示例提示。
2. **项目读码瘦身与短路径**：预览卡、读取中、重同步与已读清单均不裸露完整本机绝对路径（仅显示短路径，完整路径在 `title`）；已读态默认仅展示紧凑一行 + 折叠详情（附带全文复选框收纳于折叠内）；接入引导条 5 秒后自动收起且支持手动关闭。
3. **知识点页精简**：页面中仅存在 **1 个** `标记为已学` 按钮；保存后提示条 3.5 秒自动消失；`恢复默认` 收纳于「教材更多操作」菜单中且保留二次确认。
4. **编辑器与图谱**：Monaco 编辑器禁用 `stickyScroll`；图谱边关系文字清晰易读，适应视图后边缘节点无异常裁切；「我的标签」保持完整可用。
5. **统一导入与磁盘降级**：课程与内容页顶栏仅含「新建阅读课」与「导入内容」两个按钮，点开「导入内容」可切换专区包（ZIP / GitHub）与本机目录完成预览与导入；本机目录绑定入口清晰标示“进阶”。
6. **隔天续接与思考等待反馈**：切换到非第 1 章（如 `Mini Agent` 第 2/3 章）后，清除地址栏 Hash 重新访问根路径 `http://127.0.0.1:8765/` 自动恢复到上次学习的课程与章节（若记录的课程已移除则平滑回落无报错）；流式回复首字等待超 3 秒时清晰展示已等待秒数，收到首字或取消后立刻清除。
7. **全套离线验证通过**：`pnpm.cmd build`、OpenAPI `--check`、16/16 离线评测、54/54 Node 单测、全量离线 `pytest` 及串行隔离端口 Edge 桌面回归（含 `--p30` 与 125% 缩放截图复核）全绿，隐私扫描 0 命中。

## 6. 实施批准与交接

用户已确认收尾顺序，当前执行第 2 节九项工作。规划复验使用 `frontend-design`（`~/.codex/skills/frontend-design/SKILL.md`）。复用现有知识点提示定时器，离线标记取每条消息自身模式，根路径续接不得覆盖显式深链。项目读码只调整显示和操作，收起后仍可辨认本轮附带范围。模型侧数据过滤按 [P32](P32_TASKS.md) 另验。

全程离线，使用临时数据和隔离端口。执行者交付后由规划者独立复验，再请用户签核。P31、P32 实施及正式发布仍需后续确认。

## 7. 交付与独立复验

批准登记 `13416d1`。执行者交付 `a3fbf73` 并推送至 `origin/main`，进入「已交付待复验」。规划者在该提交上独立重建、复跑并核对截图后，建议签核 P30。尚未收到用户签核。

| 验收范围 | 独立复验结果 |
|---|---|
| 导师与等待反馈 | 调用方式位于顶栏，离线标记取每条回复的模式，存笔记后显示来源。本机桩延迟首段时出现计时，收到首段、取消、失败及切章均清除。 |
| 读码与知识点 | 核对读取、预览、重同步和清单的短路径与悬停原路径，折叠仍显示附带状态。接入提示支持悬停和焦点暂停。已学操作仅保留一处。恢复教材须再次确认，焦点先落在取消，成功后返回编辑入口。 |
| 课程、编辑器和图谱 | 统一入口可切换来源并废弃旧目录预览。进阶绑定入口可用，编辑与 Diff 均无吸顶条。核对图谱标签、详情栏、适应视图及个人标签重启留存。 |
| 续学 | Workspace 校验 LastPosition 后交给 useHashRoute，明确章节链接优先。根地址恢复第 2 章，课程缺失、章节失效及损坏记录均可回落。 |

### 验证记录

- 执行者运行 `pnpm.cmd build`。独立复验用本地 `tsc -p agent --outDir test-results/p30-verify/worker`，在 frontend 下运行 `tsc --noEmit`、`vite build --outDir ../test-results/p30-verify/web` 和 `openapi-typescript openapi.json -o src/schema.d.ts --check`。内存比对 OpenAPI 导出相符，三个 Worker 产物及前端构建文件与正式目录哈希一致，入口为 `index-BAkuoh58.js`。
- 按 [架构现状第六节](ARCHITECTURE.md) 运行 8 套 Node 测试，54/54 通过。`node test/eval/run_eval.mjs --offline` 通过 16/16。`pytest -p no:cacheprovider test --ignore=test/test_launcher.py -q -rs --tb=short` 在短临时目录下通过 139 项，跳过 2 项真实调用。
- `node test/author_browser.mjs test-results/p30-verify/web` 依次带 `--p30`、`--p23`、`--p26`、`--workbench-visual`、`--p22`、`--p27`、`--p28`、`--p21-d`，随后运行 `node test/course_browser.mjs test-results/p30-verify/web`。九组独立回归均一次通过。覆盖 Edge 1440、1280、原生 125%、键盘、异常与恢复。日志及截图仅存本机 `test-results/p30-verify/`。
- 交付无新增业务文件、依赖或表。前端净增 125 行，超过原先持平预估，主要用于位置校验、计时清理和画布可用区域计算。测试净增 315 行，含本机桩控制与九项验收。复用现有组件和测试入口。另同步两套启动测试的旧界面选择器，未运行占用日常端口的三套启动测试。提交差异检查与隐私扫描通过。
- 执行者自测曾遇到临时目录权限、选择器和连接关闭日志问题，复跑通过。独立复验仍有 Vite 大包提示与 Starlette 测试客户端弃用警告。未调用外部模型，未验证移动端专项或发布新包。短路径仅改变界面显示，模型侧路径和未选文件名的过滤仍待 P32 验证。

## 8. 用户签核

用户明确回复“签核 P30，进入 P31”。签核对应实施提交 `a3fbf73` 与独立复验记录 `f822365`，第 2 节九项工作结项。转入 [P31 方案细化](P31_TASKS.md)，保留 [P32](P32_TASKS.md) 已登记的体检事项。
