# P9 前端工程学习工作台重塑（设计审阅落地）

**目标**　将 DevLearn 从“排版整齐的文档站”升级为连贯、高密度、统一的**工程学习工作台**：打通“读任务 → 写代码/看差异 → 问导师 → 进下一章”的同屏学习闭环，理顺左栏全局导航与外壳结构，收敛全站字号字重与操作层级，并进一步深化知识图谱的画布内交互。

**状态**　**2026-11-29：P9-A（`aa3d3ea`）、P9-B（`384bbb8`）、P9-C（`65f817b`）与 P9-D（视觉体系收敛、图谱画布深化与 V4 本地离线 JetBrains Mono 等宽字体）已全部完成独立验收并获用户批准提交推送**（待用户重启本机服务体验后正式签核）。基于 2026-11-29 审阅报告 `frontend_design_review.md`、总指导书两张参考图（[工作台参考](DevLearn-guide-V1.2/assets/workspace.jpg)、[图谱参考](DevLearn-guide-V1.2/assets/graph.jpg)）、`frontend-design` 技能（`~/.gemini/config/skills/frontend-design/SKILL.md`）与 [有效决策](DECISIONS.md)（D-06、D-08）完成方案编制。阶段起始提交 `1482e42`。

> **与 P8 的边界**：本计划聚焦前端信息架构、交互闭环与视觉体系重塑，**不改变后端安全边界、SQLite 表结构或 Agent Harness 协议**，也不替代 P8 自编排阅读课的真人真实模型试用与最终签核。

---

## 一、现状基线与审阅对账（基于 `1482e42`）

审阅报告写于 UI-1 基线并结合 2026-11-29 15:42 回归截图。当前仓库（`1482e42`）已落地 UI-1（全站暖纸白 + 工程深青绿配色）、UI-2/2B（编课书稿工作室）、UI-3（图谱点阵图纸、右下角地图控件、可点击图例胶囊、右侧导师推荐关系卡、三栏拖拽分栏、导师 Markdown 渲染）及 P8-07（草稿/章节/本机课程受控删除）。

对账后，审阅指出的以下核心问题仍待解决，纳入 P9 分批治理：
1. **显性细节缺陷（B1–B5 + V5）**：返回按钮压住面包屑、阅读课页脚双句号（“本课约定。。版本”）、`分级提示` 未逐级展开、左栏冗余宽度滑块、代码顶栏长提示句、配对页等宽输入体验、Monaco 深色 Diff 默认橄榄绿高亮、移动端切换条缺少上下文与导师新回复红点。
2. **学习闭环割裂（P1 / P2）**：宽屏下指导/编辑/修改对比互斥切换，写代码看不见任务；导师栏只显示单条最近回复、无用户提问回显与选区上下文条；课程整体进度与“完成后进入下一章”引导弱。
3. **信息架构与外壳分裂（P1 / P2 / V1）**：全局导航排在章节列表下方随章数下漂；练习目录表单挤在 216px 左栏；学习工作台无顶栏而编课工作室有顶栏，观感像两个产品；「课程与内容」列表稀疏、层级平。
4. **视觉体系与图谱画布深化（P2 / V2 / V3 / 可选 V4）**：两份 CSS 存在 ~20 种字号与 8 档字重；次级按钮与输入框外观趋同；图谱顶部表单栏仍占画布高度、所有近邻边标签同时常驻、详情区需向下滚动查看。

---

## 二、分批实施路线（4 个可独立批准与验收的批次）

> 每批均可单独批准、实施、验收与提交；默认按 `P9-A → P9-B → P9-C → P9-D` 顺序推进，也可由用户指定只执行其中部分批次。

| 批次 | 对应审阅项 | 核心范围 | 依赖变更 | 风险等级 |
|---|---|---|---|---|
| **P9-A 缺陷修复与细节收口** | B1–B5、V5 | 修复面包屑重叠与双句号、`分级提示` 逐级展开、去除左栏冗余宽度滑块改“重置布局”、精简代码顶栏状态、优化配对页/深色 Diff 配色/移动端顶条提示 | 零新依赖 | 低 |
| **P9-B 学习闭环重构** | P1（导师/同屏）、P2（进度） | 抽离 `LessonPane` / `TutorThread`；导师线程对话 + 选区上下文条 + 空态快捷提问 + 紧凑工具条；宽屏（≥1280px）任务卡与代码同屏上下排布；左栏进度条 + 完成后主色“进入第 N 章” | 零新依赖 | 中 |
| **P9-C 信息架构与外壳统一** | P1（左栏）、P2（内容页）、V1 | 统一 48px 全站顶栏（工作台 / 图谱 / 内容 / 编课）；左栏固定“全局导航在上、章节在下 + 底部全局设置”；练习目录迁入代码顶栏 + 对话框绑定；重做「课程与内容」三组卡片与页头导入入口 | 零新依赖 | 中高（影响较多测试选择器） |
| **P9-D 视觉体系与图谱画布深化** | P2（图谱）、V2、V3（可选 V4） | 收敛 6 档字号与 3 档字重变量；建立主/描边/文字三级操作层级与带类型色点的知识标签；图谱搜索悬浮入画布左上角、去下拉框、悬停/选中才显边标签、画布内右侧详情抽屉、移动端全屏查看 | 零新依赖（**若另行批准 V4 字体则增约 100–300 KB 本地静态资源**） | 低到中 |

---

## 三、各批次详细方案、涉及文件与取舍理由

### 批次 P9-A：缺陷修复与细节收口（对应 Review UI-2a）

- **范围与改动**：
  1. **B1 面包屑与返回按钮同排**（[Workspace.tsx](../frontend/src/Workspace.tsx)、[style.css](../frontend/src/style.css)）：将「课程与内容」顶部面包屑与 `返回学习位置` 放进同一行 flex 头部，消除焦点框盖住 `Agent 开发 / Mini Agent`。
  2. **B2 消除页脚双句号**（[Workspace.tsx](../frontend/src/Workspace.tsx)）：格式化课程来源/版本/版权前去除末尾多余 `。`，改为结构化分项元信息行。
  3. **B3 `分级提示` 逐级展开**（[LessonReading.tsx](../frontend/src/LessonReading.tsx)、[style.css](../frontend/src/style.css)）：识别课程 Markdown 中的 `### 分级提示` 有序列表，改为“显示提示 1 / N → 显示下一级提示”逐级揭晓，按章记录已查看级数（纯前端会话态，不改后端 schema）；其余小节与编课 `editorial` 模式保持原样。
  4. **B4 去重左栏宽度滑块**（[Workspace.tsx](../frontend/src/Workspace.tsx)、[browser.mjs](../test/browser.mjs)）：删去左栏 `布局` 中与 UI-3 拖拽分栏重复的两个 `<input type="range">`，保留可键盘/双击操作的分栏手柄并提供一个简洁的 `重置布局` 按钮；同步更新 `test/browser.mjs` L97 原滑块断言为分隔条与重置校验。
  5. **B5 精简代码顶栏状态**（[Workspace.tsx](../frontend/src/Workspace.tsx)）：顶栏仅显示简短状态徽标（`页面暂存` / `未保存` / `已保存 · a1b2c3` / `只读 · a1b2c3`），长说明移入 `title` 提示。
  6. **V5 体验细节**：
     - [main.tsx](../frontend/src/main.tsx) / [style.css](../frontend/src/style.css)：配对码输入框改为等宽字体加宽字距、显示 `x / 16` 计数、粘贴自动去除空白，去掉顶部模板装饰彩条；
     - [Editor.tsx](../frontend/src/Editor.tsx)：在 `devlearn` 深色主题中显式配置协调的 `diffEditor.insertedTextBackground` / `insertedLineBackground` / `removedTextBackground` / `removedLineBackground`（柔和青绿/暗红透明叠层），消除默认刺眼橄榄绿；
     - [Workspace.tsx](../frontend/src/Workspace.tsx)：移动端顶部 `章节 / 学习 / 导师` 切换条补齐当前课程名，并在导师收到未读新回复时在 `导师` 按钮上展示微红点（切入导师栏即清除）。
- **取舍理由**：先清理高确定性的显性缺陷与视觉瑕疵，改动小、不触动主结构，能立刻改善日常使用观感。

### 批次 P9-B：学习闭环重构（对应 Review UI-2b）

- **模块边界（遵循 D-08）**：
  - 从 `Workspace.tsx` 抽离 **`frontend/src/LessonPane.tsx`**（负责宽屏同屏任务+代码排布、窄屏标签切换、进度推进与编辑器顶栏切换）；
  - 从 `Tutor.tsx` 抽离 **`frontend/src/TutorThread.tsx`**（负责线程对话渲染、选区上下文条、空态快捷提问与输入区微工具条）；
  - 后端零改动，继续复用既有 `/api/runs`、`/api/history`、`/api/progress` 与 SSE 事件协议。
- **范围与改动**：
  1. **导师线程对话与上下文条**：
     - 同一课程步骤内以“用户提问 + 导师回复”成对线程累积展示（历史轮次可折叠，首载仍衔接 `/api/history` 最近记录；切章/切课隔离线程）；
     - 输入框上方增加**上下文条**（展示当前关联文件、选区行数/字符数与章节，例如 `loop.py · 已选 3 行 · 第 1 章`，点 `×` 清除选区）；
     - 空状态提供 2–3 条快捷提问按钮（取自当前课程默认问题与本章目标提示，图谱页继续保留 UI-3 的推荐关系快捷卡）；
     - 将 `调用方式`、`教学模式`、`获取本步反馈` 收进输入框旁的紧凑工具条；审批卡片（`.tutor-approval`）保持高辨识纯白卡片不变。
  2. **宽屏（≥1280px）任务与代码同屏**：
     - 编码课在宽屏（≥1280px）默认上下排布：上方为可折叠的「本步任务」吸顶摘要卡（含章节目标、动手要点与 `分级提示` 开关，完整讲解可一键展开/收起），下方直接展示深色 Monaco 代码区；
     - `修改对比` 与 `测试` 集成到代码顶栏切换按钮，写代码时无需离开当前任务说明；
     - 阅读课（无代码编写）及窄屏（<1280px）保持阅读优先 / 标签切换布局。
  3. **进度条与“进入下一章”引导**：
     - 左栏课程标题下增加细进度条与计数（如 `1 / 3`），章节列表状态改用语义圆点/勾（保留无障碍 `aria-description`）；
     - 点击 `标记完成` 成功后，按钮位置呈现主色 **`进入第 N 章`** 引导按钮（末章显示“本章已完成 · 查看知识图谱”）。
- **取舍理由**：这是把“文档站”真正变成“工程学习工作台”的核心一跃；通过抽离 `LessonPane` 与 `TutorThread` 控制单文件复杂度，不引入额外后端存储迁移（历史线程以当前浏览器会话为主，重启恢复后端最近一条）。

### 批次 P9-C：信息架构与外壳统一（对应 Review UI-2c）

- **模块边界（遵循 D-08）**：
  - 新增 **`frontend/src/AppHeader.tsx`**（统一 48px 全站顶栏）与 **`frontend/src/BindingDialog.tsx`**（本机练习目录绑定对话框，承接原挤在左栏的绑定表单）。
- **范围与改动**：
  1. **统一全站 48px 顶栏**：学习工作台、知识图谱、课程与内容、编课工作室共用统一高度与节奏的顶部栏（左：品牌 + 上下文面包屑/返回；右：当前视图核心操作与状态），消除工作台与编课“像两个应用”的割裂感；编课仅把白色纸面卡片保留给正文编辑区。
  2. **左栏信息架构重排**：固定自上而下为 `全局导航（学习 / 知识关系图谱 / 课程与内容）` → `当前课程标题与进度条` → `章节列表` → 底部固定 `导师设置` 入口（点击打开设置对话框/抽屉，原「课程与内容」底部折叠移除或同步至该入口）。全局导航位置恒定，不再随章节增多下移。
  3. **练习目录移入代码顶栏**：在代码顶栏提供 `练习 A ▾` 紧凑工作区切换器与 `绑定本机目录` 触发按钮，绑定表单迁入独立对话框（支持文件夹选择、预览、确认、解绑），彻底解放 216px 窄左栏。
  4. **「课程与内容」页重做**（[LocalContent.tsx](../frontend/src/LocalContent.tsx)）：
     - 分区重构为「我的课程（卡片展示类型、章数、完成进度，主按钮 `继续学习`，保留 P8-07 `移除课程`）」「阅读课草稿（保留 `继续编课` / `另存为新课` / `删除草稿`）」「知识包」三组；
     - 「导入本机目录」改为页头次级按钮触发的抽屉/对话框，保持预览确认与安全校验不变。
- **取舍理由**：先稳定 P9-B 的单页学习闭环，再统一外壳和导航结构，能将浏览器测试选择器迁移集中控制在单一批次内完成，避免多轮反复改测试。

### 批次 P9-D：视觉体系收敛与图谱画布深化（对应 Review UI-2d）

- **范围与改动**：
  1. **字号与字重体系（V2）**（[style.css](../frontend/src/style.css)、[author.css](../frontend/src/author.css)）：
     - 在 `:root` 建立统一变量 `--fs-xs: 12px`、`--fs-sm: 13px`、`--fs-base: 15px`、`--fs-md: 17px`、`--fs-lg: 21px`、`--fs-xl: 28px`，字重严格收敛为 `400 / 600 / 700` 三档；
     - 章标题由 ~46px 收敛至 `28px`，正文小节标题统一 `17px / 600` 并拉开段前留白，清理两份 CSS 中零散的半档字号与字重。
  2. **三级操作层级与同源知识标签（V3）**：
     - 显式区分主按钮（实心深青绿）、次级按钮（纯白细边）、轻操作（无边框文字/幽灵按钮），与输入框边界形成清晰区分；
     - 学习页「知识：消息」按钮升级为带对应知识类型色点（如概念紫 `#6d28d9`、领域青绿 `#0f766e`、模式蓝 `#0284c7`）的知识胶囊，与图谱视觉打通。
  3. **知识图谱画布内深化（P2）**（[Graph.tsx](../frontend/src/Graph.tsx)、[style.css](../frontend/src/style.css)）：
     - 搜索框悬浮移入画布左上角（半透明纸面胶囊），撤掉顶部整条表单感控制栏；`局部探索`、`清除筛选与选择`、`我的标签` 精简为紧凑画布浮层/顶角按钮；
     - 直接用可点击图例筛选胶囊替代冗余的 `节点类型` 下拉框；
     - 边标签改为仅在悬停或选中相关节点/连线时显现，节点名称保底 ≥12px 且清晰深色；
     - 节点详情升级为画布内右侧滑出抽屉（与 `我的标签` 抽屉互斥切换），选中节点无需下滚即可看简介、标签、关联课程与关系依据；
     - 移动端收紧画布 `fit` 留白并新增全屏查看画布开关。
  4. **可选增强 V4（工程等宽字体，默认关闭，须单独确认）**：
     - 若用户明确希望提升工程识别度，可为章节编号、文件名、修订号、配对码引入本地离线打包的 `JetBrains Mono` 拉丁+数字子集（约 `100–300 KB`，纯静态 `.woff2` 随 `frontend/dist` 提供，零外网请求、符合 CSP `font-src 'self'`）；
     - **默认不启用 V4**，沿用 `Consolas, monospace`，不影响 P9-A~D 任何效果。

---

## 四、主要风险与约束守卫

1. **安全与协议零退化**：不放宽 `security.py` 的 `Host`、`Origin`、`Cookie`、`X-CSRF-Token`、CSP 策略；不新增外部网络字体 CDN；不修改 FastAPI 唯一落盘与 Pi Worker 单任务槽边界。
2. **既有回归选择器迁移风险（主要集中在 P9-B / P9-C / P9-D）**：
   - P9-A 移除左栏滑块会影响 `test/browser.mjs` L97；
   - P9-B 宽屏同屏与导师线程会影响 `test/author_browser.mjs`、`test/browser.mjs` 对标签切换与回复区的定位；
   - P9-C 移动练习目录与导师设置会影响 `test/browser.mjs`、`test/course_browser.mjs`、`test/author_browser.mjs` 的入口点击路径；
   - **缓解措施**：每个批次严格按“先更新该批次涉及的断言 → 隔离端口跑通全部受影响 Edge 回归 → 人工审计宽/窄屏与 125% 缩放截图”收口，禁止跳过旧回归。
3. **无障碍与缩放护栏**：所有新增对话框/抽屉支持 `Esc` 关闭与焦点回落；`prefers-reduced-motion` 下禁用过渡动画；宽屏 `1440×960` / `1280×720`、Edge 原生 `125%` 缩放与 `390×844` 移动端均保持零横向溢出。
4. **独立编辑保护**：全程不触碰用户本地未提交的 `docs/DevLearn-guide-V1.2/MASTER_GUIDE.md`。

---

## 五、可观察的通过条件（按批次验收）

1. **每批次通用硬门禁**：
   - `frontend/dist` 干净重建且 `index.html` 与产物 SHA-256 精确匹配；
   - `tsc -p frontend/tsconfig.json --noEmit`、`openapi-typescript --check` 与沙箱 Node 单测全通过；
   - 隔离端口 Edge 回归（`author_browser.mjs --workbench-visual`、`--assistant`、`--visual`、`course_browser.mjs`）及后端离线 `pytest`（非 8765 占用项；8765 空闲时补跑 `browser.mjs` 与 `test_launcher.py`）通过；
   - 人工逐张审计对应批次的桌面（1440/1280）与移动端（390×844）截图，核对中文排版、焦点环、溢出与异常状态。
2. **各批次专项可观察条件**：
   - **P9-A**：内容页焦点聚焦 `返回学习位置` 不再压住面包屑；阅读课页脚无双句号；`分级提示` 初载收起且可逐级展开并计数；左栏无冗余滑块且 `重置布局` 可恢复默认栏宽；深色 Diff 对比色柔和清晰；配对页展示 `x / 16` 等宽计数并去空白；移动端顶条显示课程名与导师新回复红点。
   - **P9-B**：宽屏（≥1280px）编码课可同时看到本步任务与 Monaco 编辑器，切 `修改对比`/`测试` 不丢失任务摘要；导师栏连续问 2 轮保留成对线程，选区上下文条可显示并点 `×` 清除，空态可一键点快捷提问；左栏显示 `已完成/总章数` 进度条，点击 `标记完成` 后出现主色 `进入第 N 章` 并可直达下一章。
   - **P9-C**：工作台、图谱、课程与内容、编课四视图共享一致的 48px 顶栏；左栏全局导航固定顶部不随章节增多下漂；练习目录在代码顶栏可切换且绑定对话框走通预览/确认/解绑；全局设置可保存导师偏好；课程与内容页清晰呈现三组卡片与导入抽屉，且保留 P8-07 全部受控删除能力。
   - **P9-D**：两份 CSS 字号/字重收敛至 6 档 / 3 档变量；学习页知识标签带与图谱一致的类型色点；图谱画布左上角悬浮搜索、去类型下拉框、边标签按悬停/选中显现、右侧抽屉展示节点详情免滚动，移动端支持全屏画布。

---

## 六、批准与执行记录

- **2026-11-29 · P9-A 实施与独立验收**：
  - 用户批准实施 P9-A，并确认 P9-D 纳入可选 V4（本地离线打包 JetBrains Mono 子集）。
  - 变更范围：`frontend/src/Editor.tsx`、`LessonReading.tsx`、`Tutor.tsx`、`Workspace.tsx`、`main.tsx`、`style.css` 及测试 `test/author_browser.mjs`、`browser.mjs`、`course_browser.mjs`、`launcher_browser.mjs`（零新依赖、零后端改动）。
  - 独立验证：`frontend/dist` 干净重建（`index-BSfb5zhw.js` / `index-xTMsVM5B.css` SHA-256 核对一致）、`tsc --noEmit` 与 `openapi-typescript --check` 退出 `0`、离线 Node 单测 `10/10` 通过；主会话隔离端口 Edge 回归 `author_browser.mjs --workbench-visual`、`--assistant`、`course_browser.mjs` 均退出 `0`；人工审计 6 张新版截图（`pairing.png`、`desktop-first-lesson.png`、`mobile-first-lesson.png`、`dark-diff.png`、`content.png`、`reading-lesson.png`）全部达标。未实跑占用固定 `8765` 端口的 `browser.mjs` 与 `launcher_browser.mjs`（断言已同步）。
  - 2026-11-29 用户批准提交 P9-A（提交 `aa3d3ea`），并批准实施 **P9-B（学习闭环重构）**。
- **2026-11-29 · P9-B 实施与独立验收**：
  - 变更范围：按 D-08 新增 `frontend/src/LessonPane.tsx`、`frontend/src/TutorThread.tsx`，同步改造 `frontend/src/Tutor.tsx`、`Workspace.tsx`、`style.css` 及测试 `test/author_browser.mjs`（零新依赖、零后端改动）。
  - 独立验证：`frontend/dist` 干净重建（`index-DaJmGQ-Y.js` / `index-BukvqfIz.css` SHA-256 核对一致）、`tsc --noEmit` 与 `openapi-typescript --check` 退出 `0`、离线 Node 单测 `10/10` 通过；主会话隔离端口 Edge 回归 `author_browser.mjs --workbench-visual`、`--visual`（滑块误差 `0–0.39 px`，P95 6.2 ms，0 长任务）、`course_browser.mjs` 均退出 `0`；人工审计 6 张新版截图（`desktop-first-lesson.png`、`desktop-tutor-feedback.png`、`dark-editor-find.png`、`dark-diff.png`、`mobile-first-lesson.png`、`mobile-tutor.png`）全部达标。
  - 2026-11-29 用户批准提交 P9-B（提交 `384bbb8`），并批准实施 **P9-C（信息架构与外壳统一）**。
- **2026-11-29 · P9-C 实施与独立验收**：
  - 变更范围：按 D-08 新增 `frontend/src/AppHeader.tsx`、`BindingDialog.tsx`、`TutorSettingsDialog.tsx`，改造 `LessonPane.tsx`、`LocalContent.tsx`、`Workspace.tsx`、`author.css`、`style.css` 及全部 4 份浏览器回归脚本（零新依赖、零后端改动）；经 1 轮返工补齐两处模态弹窗全局 `Escape` 监听。
  - 独立验证：`frontend/dist` 干净重建（`index-dtQ5w4Kx.js` / `index-ClAiao6A.css` SHA-256 核对一致）、`tsc --noEmit`、`openapi-typescript --check` 与离线 Node 单测 `10/10` 通过；主会话隔离端口 Edge 回归 `author_browser.mjs --workbench-visual`、`--visual`、`--assistant` 与 `course_browser.mjs` 全部退出 `0`；人工审计 9 张新版截图全部达标。
  - 2026-11-29 用户批准提交 P9-C（提交 `65f817b`），并批准实施 **P9-D（视觉体系收敛、图谱画布深化与 V4 本地离线 JetBrains Mono 等宽字体）**。
- **2026-11-29 · P9-D 实施与独立验收**：
  - 变更范围：安装 `@fontsource/jetbrains-mono`（`frontend/package.json`、`pnpm-lock.yaml`），在 `main.tsx` 仅按需引入 `latin-400.css` / `latin-600.css`（本地 `.woff2` 总计 `42.02 KB`，零外部 CDN）；同步更新 `Editor.tsx`、`LessonPane.tsx`（带图谱同色系圆点的 `.knowledge-pill-dot`）、`Graph.tsx`（左上画布内悬浮搜索/操作条、去类型下拉框改由图例 chip 筛选、按需悬停/选中边标签、右侧画布内详情抽屉、移动端 `14px` 紧凑 fit 与全屏 + `Esc`）、`style.css` / `author.css`（全量收敛至 6 档字号 / 3 档字重变量与三级操作层级）及 `test/author_browser.mjs`、`test/browser.mjs`。
  - 独立验证：`frontend/dist` 干净重建（`index-DYvhvMcm.js` / `index-2KBZq9_F.css` 与本地 `.woff2` 哈希核对一致）、CSS token 审计 0 处散落裸字号/裸字重/硬编码 `Consolas`、`tsc --noEmit` 与 `openapi-typescript --check` 退出 `0`、离线 Node 单测 `10/10` 通过；主会话隔离端口 Edge 回归 `author_browser.mjs --workbench-visual`、`--visual`（桌面 211/163 ms、移动 206/163 ms、P95 6.2–6.3 ms、`longTasksMs: []`）、`--assistant`、`course_browser.mjs` 全部退出 `0`；人工审计 8 张新版截图（`desktop-first-lesson.png`、`dark-diff.png`、`graph-desktop.png`、`graph-mobile.png`、`graph-empty.png`、`desktop.png`、`trial.png`、`pairing.png`）全部达标。未实跑占用固定 `8765` 端口的 `browser.mjs` 与 `launcher_browser.mjs`（断言已同步），未触发真实外部模型调用。
  - 2026-11-29 用户批准提交并推送 P9-D 锁定基线（待用户重启本机服务体验后正式签核 P9）。
