# P12 学习体验闭环重构、界面减法瘦身与宽屏知识蓝图

**目标**　围绕“顺滑沉浸的工程学习体验 + 克制高级的视觉聚焦”分三批完成体验与前端设计升级：
1. **P12-A（高频减法与体验修复）**：瘦身中栏 5 层头部杂物释放 ~180px 首屏，消除重复入口与显性视觉/交互瑕疵（Monaco 中文黄框、编课隐形按钮、图谱右下孤线、移动顶栏悬空竖线、无障碍重名），升级页面草稿本地持久化、切章自动定位 `TODO`、导师自然对话流、浏览器记住模式偏好与一体式现代输入舱；
2. **P12-B（打通「写代码 → 看差异 → 问导师」核心闭环）**：内置检查失败返回结构化 `期望 / 实际` 对比，页面测试下沉为代码舱底部内联抽屉并支持 `Ctrl+Enter` 原地跑测，失败用例支持一键带入代码与报错向导师排查；课程内点击知识胶囊改为原地「概念速览浮卡」；阅读课支持同屏展开原稿对照；
3. **P12-C（宽屏“活的知识蓝图”与创作手感打磨）**：图谱页默认隐藏最右导师栏释放近 70% 宽画布、点击「解释关系 / 问导师」按需滑出；左上工具条收束为单行不遮节点；图谱节点随课程完成度与个人笔记“点亮”；优化内置图谱语义排布；补齐编课 `Ctrl+S` 保存与代码框 `Tab` 缩进，并顺手清理 `style.css` 历史废弃规则。

**状态**　**2026-12-02：`P12-A`（提交 `36bff97`）、`P12-B`（提交 `caf3f6d`）与 `P12-C`（含三项审阅收口）均已完成独立验收并获用户正式签核提交，`P12` 阶段全部收官**。阶段起始提交 `f7952d3`（已推送至 `origin/main`）。

> **设计克制与工程护栏（遵循 D-01–D-08）**：
> - **零新增运行依赖**：前后端不引入任何新第三方 npm/Python 运行库、UI 组件库、图标库或动效库；
> - **零数据库迁移**：保持 `PRAGMA user_version = 10` 不变，不新增 SQLite 表；非敏感界面偏好与页面代码草稿存浏览器 `localStorage`；
> - **减法优先、零多余文件**：全阶段不堆砌平行大组件（`P12-A` 与 `P12-C` 均 **0 新增文件**，`P12-B` 复用现有 `NodeStudy.tsx` / `ExercisePanel.tsx`，最多 0 新增文件），并主动删除重复 CTA 与废弃样式；
> - **设计规范来源**：基于实机审阅报告与已安装技能 `frontend-design`（`~/.gemini/config/skills/frontend-design/SKILL.md`）、参考图 [工作台参考](DevLearn-guide-V1.2/assets/workspace.jpg) / [图谱参考](DevLearn-guide-V1.2/assets/graph.jpg) 与有效决策 [D-06](DECISIONS.md#d-06全站统一浅色暖纸白与工程深青绿主题覆盖总指导书-91-深色默认)。

---

## 一、分批实施路线（3 个可独立批准、验收与提交的批次）

| 批次 | 主题 | 核心交付 | 依赖 / DB 迁移 | 新增代码文件 | 风险等级 |
|---|---|---|---|---|---|
| **P12-A** | 界面减法、显性缺陷修复与现代导师输入舱 | 中栏 5 层头部收束为单行 Meta Strip；修复 Monaco 中文黄框、`Author` 隐形按钮、图谱孤线、移动顶栏竖线、重复 CTA、`aria-label` 重名与配对自动聚焦；页面草稿 `localStorage` 持久化 + 切章聚焦 `TODO`；导师自然对话流 + 记住模式偏好 + 一体式输入舱；左栏「重置布局」按需显示 | 零新依赖 / 零迁移 | **0** | 低 |
| **P12-B** | 代码内联测试舱、一键排错与原地概念速览 | `CheckCase` 新增可选有界 `expected` / `actual` 对比；页面跑测下沉为深色代码框底部内联抽屉 + `Ctrl+Enter` 原地跑测；失败用例旁增「问导师排查」一键带代码+报错提问；课程内点知识胶囊原地弹出「概念速览浮卡」；阅读课同屏展开原稿并修正 `spec-first.md` | 零新依赖 / 零迁移（仅增量扩展 `CheckCase` OpenAPI 契约） | **0**（复用现有模块） | 中 |
| **P12-C** | 宽屏“活的知识蓝图”与创作手感精修 | 图谱页默认隐藏最右导师栏释放近 70% 大画布，点「解释关系 / 问导师」滑出；左上悬浮条单行不遮节点；图谱节点按完成进度与个人笔记“点亮” + 语义分区默认排布；编课 `Ctrl+S` 保存与代码框 `Tab` 缩进；清理 `style.css` 冗余旧样式 | 零新依赖 / 零迁移 | **0** | 中 |

---

## 二、各批次详细方案、涉及文件与取舍理由

### 批次 P12-A：高频减法、显性缺陷修复与现代导师输入舱

#### 1. 中栏首屏大瘦身与重复入口去重
- **[frontend/src/LessonPane.tsx](../frontend/src/LessonPane.tsx)** & **[frontend/src/ResourceLinks.tsx](../frontend/src/ResourceLinks.tsx)**：
  - 将章节标题下方原本垂直堆叠的“知识胶囊行 + 两行外链胶囊 + 64px 常驻 `让 Agent 读取项目` 卡片”收束为紧凑的 **单行元信息带（Meta Strip）**：
    - 左侧展示带类型色点的知识胶囊；
    - 右侧收束为两个按需展开的轻胶囊触发器：`参考资源 (N) ▾`（无资源时隐藏）与 `项目读码`（已同步时亮出 `已读 N 文件` 青绿状态徽标）；点击后才在其下方柔和展开外链清单或项目读码配置条（`NodeStudy` 同样复用这一紧凑形态，同时保持已同步清单可展开查看）。
  - 宽屏（≥1280px）编码课切到「编辑」时，折叠任务条**不再重复打印**顶部已经显示的 `chapter.objective`，改为一行极简条（左侧「本步讲解与分级提示」，右侧提供 `提示 (x/N)` 快捷揭晓与 `展开完整讲解`），彻底消除上下两行字完全重复的视觉噪音。
  - 删除正文顶部重复的「配置练习目录」按钮（统一由代码顶栏的「绑定本机目录」进入同一弹窗）。
- **[frontend/src/NodeStudy.tsx](../frontend/src/NodeStudy.tsx)**：删除左栏内与 48px 顶栏右上角完全重复的 `← 返回知识图谱` 按钮，保持全局单一返回出口。
- **[frontend/src/LocalContent.tsx](../frontend/src/LocalContent.tsx)**：
  - 将页面内容区 `.local-content` 在宽屏下优雅居中（`margin-inline: auto`）；
  - 将重复的 `+ 新建专区` 从页头移至「学习专区」分组标题右侧（页头专注 `新建阅读课` 与 `导入本机目录`）；
  - 修正 `<section aria-label="学习专区">` 与顶栏 `<select aria-label="学习专区">` 无障碍名称碰撞，分别明确为 `学习专区列表` 与 `切换学习专区`。

#### 2. 编辑器手感与高确定性视觉缺陷修复
- **[frontend/src/Editor.tsx](../frontend/src/Editor.tsx)**：
  - 显式配置 `unicodeHighlight: { ambiguousCharacters: false }`，彻底消除 Python 中文 docstring/注释中全角标点 `：`、`，` 的刺眼黄色警告方框；
  - 新增可选 `focusPattern?: string`：编码课切换章节时自动定位匹配行（如 `TODO 01`–`TODO 05`）并调用 `revealLineInCenter`，配合短暂柔和的行背景提示让学习者一秒看到本步动手位置；
  - 页面暂存草稿增加轻量 `localStorage` 自动保存（按 `devlearn.scratch.<scope>` 键值保存，捕获 Quota/隐私模式异常），并在代码顶栏（未绑定且有修改时）提供「重置代码」轻按钮，消除刷新丢稿焦虑。
- **[frontend/src/Workspace.tsx](../frontend/src/Workspace.tsx)** & **[frontend/src/main.tsx](../frontend/src/main.tsx)**：
  - 左栏底部「重置布局」按钮改为**仅在 `rail !== RAIL_DEFAULT || right !== RIGHT_DEFAULT` 时渲染**（默认未改栏宽时不占一整行灰掉的按钮位）；
  - 配对页 `pair-code-input` 增加 `autoFocus`，打开即支持直接粘贴 16 位配对码回车连接；
  - 统一使用极简内联几何 SVG 微图标替换左栏孤立的 `⚙` 系统字符（零第三方图标依赖）。
- **[frontend/src/style.css](../frontend/src/style.css)** & **[frontend/src/author.css](../frontend/src/author.css)**：
  - 修复移动端 `<560px` 隐藏面包屑后右侧悬空的一根 `.app-header-divider` 竖线；
  - 修复图谱页导师栏无表单输入时仍渲染带 `border-top` 的空 `<form>` 孤线；
  - 修复编课工作室「本章自测」中 `添加自测题` 与 `添加 Python 代码题` 被 `.author button` 去边框样式吞成纯文本的缺陷，恢复清晰的次级按钮边框与悬停态。

#### 3. AI 导师对话流与一体式现代输入舱
- **[frontend/src/Tutor.tsx](../frontend/src/Tutor.tsx)** & **[frontend/src/TutorThread.tsx](../frontend/src/TutorThread.tsx)**：
  - **模式记忆（用户已确认）**：首次打开默认 `simulated`（严守 D-05）；当用户手动在下拉中切换模式后，写入 `localStorage`（`devlearn.tutorMode`）；下次打开若服务端凭据 `credentialConfigured === true` 则沿用用户偏好，若凭据未配置或清除缓存则自动安全回落离线模拟；
  - 离线模拟态明确标注为 `离线演示`（选项文案「离线演示（模板）」），避免首次使用者误解为故障；
  - **自然对话流**：将 [TutorThread.tsx](../frontend/src/TutorThread.tsx) 中 `earlierTurns` 折叠阈值从“超过 1 轮即折”放宽到 **超过 6 轮才折叠较早对话**，保证连续多轮问答一目了然；
  - **一体式现代输入舱**：将 `调用方式` / `教学模式` 选择器与 `发送提问` 收纳进输入框底栏左右两端，上下文胶囊置顶，整体统一在一个圆角焦点容器内，减少纵向占位约 44px；保留 `获取本步反馈`（收进紧凑行内开关，不破坏既有 P0/P1 工具审批回归）。

- **取舍理由**：先用零后端改动、零新文件的轻量手术把所有“第一眼劝退”的视觉噪音、高度挤压和重复入口一次扫干净，回归可控、体验跃升立竿见影。

---

### 批次 P12-B：打通「写代码 → 看差异 → 问导师」核心闭环与概念速览

#### 1. 测试失败给出可读的「期望 / 实际」对比
- **[backend/app/contracts.py](../backend/app/contracts.py)** & **[backend/app/exercise_checks.py](../backend/app/exercise_checks.py)**：
  - 在 `CheckCase` 模型增量增加 2 个可选有界字段：`expected: str | None = Field(default=None, max_length=200)`、`actual: str | None = Field(default=None, max_length=200)`（完全向后兼容，保持原有 `detail` ≤100 约束与旧断言不破坏）；
  - `evaluate()` 在结果不等时，用安全的单行 `repr` 截断格式化输出 `expected` 与 `actual`（不含任意大对象或敏感环境信息），并同步导出 `frontend/openapi.json` 与 `frontend/src/schema.d.ts`。

#### 2. 页面测试下沉为深色代码舱底部内联抽屉 + 一键「问导师排查」
- **[frontend/src/LessonPane.tsx](../frontend/src/LessonPane.tsx)** & **[frontend/src/ExercisePanel.tsx](../frontend/src/ExercisePanel.tsx)**：
  - 免绑定页面跑测（`Mini Agent` 与自编 Python 代码题）点击「运行测试」或编辑器内按 **`Ctrl+Enter`** 时，**不再强制切走隐藏代码编辑器**，而是在深色 `.code-surface` 底部平滑展开可收起的 **内联测试抽屉（`aria-label="本步测试"`）**，上方改代码、下方即时对照逐条断言的 `期望` / `实际` 等宽值；
  - 保留「测试」页签用于本机绑定目录的「预览 → 确认运行」安全链路，且不再在白底卡片上方渲染孤立突兀的黑色 `.lesson-compact-bar`；
  - 全部用例通过时，抽屉顶部呈现克制的翡翠绿状态条，并提供一键 `标记本章完成` / `进入第 N 章` 闭环入口；
  - **打通失败排错 → 导师问答**：在每条失败用例旁提供轻操作 **`问导师排查`**，点击后将当前章节代码片段（优先当前 TODO 附近函数，严格裁剪在现有 ≤2048 字选区预算内）+ 该条失败用例名称与期望/实际摘要直接发起一轮右侧导师提问（不新增任何后端写权或高风险字段，完全复用既有 `/api/runs` 协议）。

#### 3. 课程内「原地概念速览浮卡」与阅读课原稿同屏对照
- **[frontend/src/LessonPane.tsx](../frontend/src/LessonPane.tsx)** & **[frontend/src/NodeStudy.tsx](../frontend/src/NodeStudy.tsx)**：
  - 在课程页点击 `• 知识：xxx` 胶囊时，不再直接整页跳走打断编码，而是原地弹出轻量 **「知识点速览卡」**（调用现成 `GET /api/knowledge/nodes/{packId}/{nodeId}`，展示类型色点、核心简介与正文首段精华，支持 `Esc` 关闭），卡片右上角提供两个直达入口：**「打开完整微课」** 与 **「在图谱中定位」**。
- **[frontend/src/LessonPane.tsx](../frontend/src/LessonPane.tsx)** & **[content/project-packs/vibe-coding-starter/lessons/spec-first.md](../content/project-packs/vibe-coding-starter/lessons/spec-first.md)**：
  - 非内置阅读课（如 `Vibe Coding 实战入门`、`agent-trace`）在 `指导` 视图提供原地折叠展开的「对照原稿」阅读面板（仍保留 `原稿` 完整页签供精细划词），并把 `spec-first.md` 中误导性的“对照右侧原稿”修正为“对照下方原稿”。

- **取舍理由**：不修改后端安全模型和数据库表，仅靠 `CheckCase` 增量两字段 + 前端内联抽屉与概念速览浮卡，就彻底消除“盲猜报错、乒乓跳页、查概念跳出代码”三大核心学习断点。

---

### 批次 P12-C：宽屏“活的知识蓝图”、创作手感打磨与样式清理

#### 1. 宽屏两栏知识图谱（默认隐藏最右导师栏，按需滑出）
- **[frontend/src/Workspace.tsx](../frontend/src/Workspace.tsx)** & **[frontend/src/Graph.tsx](../frontend/src/Graph.tsx)**：
  - 复用 `Workspace` 已有的两栏视图机制（如 `data-view="graph-wide"`）：桌面端进入「知识关系图谱」时**默认隐藏最右侧导师栏**，使图谱画布 + 可拖拽详情抽屉独占主舞台，画布可视宽度从 ~36% 提升至 **~68%**；
  - 当用户在图谱详情中点击 **`解释这条关系`** 或顶栏/详情的 **`打开图谱导师`** 按钮时，平滑滑出右侧导师栏（顶部提供「收起导师」一键恢复宽画布），彻底消除四栏挤压与左右两栏内容重复；
  - 将画布左上悬浮条（`.graph-canvas-top`）精简收束为**单行不折行浮岛**（搜索框 + `局部探索` + `我的标签` + 次级动作如 `清除` / `编辑图谱` / `复制专区` 保持紧凑不遮挡顶部节点）。

#### 2. 点亮你的知识蓝图 + 拓扑更清晰的默认排布
- **[frontend/src/Graph.tsx](../frontend/src/Graph.tsx)** & **[frontend/src/Workspace.tsx](../frontend/src/Workspace.tsx)**：
  - **零后端迁移点亮进度**：利用前端已加载的当前专区课程进度（并按需读取本专区节点关联状态），在图谱节点上呈现克制的成长视觉状态：
    - 关联课程章节已全部完成的节点：叠加精细青绿完成外环（在节点详情头部同步显示 `已学完关联章节` 徽章）；
    - 已选中或悬停节点时，非相邻元素更柔和退隐，聚焦直接脉络；
  - **更易读的内置默认坐标**：改进 `defaultPositions()`——优先以 `domain` 为中心、按直接连接分组和节点类型做扇区聚类排布并留足标签安全边距，减少连线横穿圆心和边缘标签贴边（不覆盖用户已手工拖拽保存的 `localStorage` 坐标）。

#### 3. 编课工作室创作手感与 CSS 瘦身收尾
- **[frontend/src/Author.tsx](../frontend/src/Author.tsx)**：
  - 全局监听 `Ctrl+S` / `Cmd+S` 在有未保存修改时一键触发 `persist()` 保存草稿；
  - 为 Python 代码题的初始代码 / 测试脚本 / 参考实现 `<textarea>` 支持 `Tab` 键插入 4 个空格（`Shift+Tab` 减少缩进），解决浏览器按 `Tab` 跳焦点的痛点。
- **[frontend/src/style.css](../frontend/src/style.css)**：清理前序重构残留的已废弃选择器与冗余覆盖规则，控制单文件体积不再继续膨胀。

- **取舍理由**：把“宽屏大画布 + 进度点亮”这一最具产品辨识度的设计亮点独立收口在 `P12-C`，既能与 `P12-A/B` 解耦验证，又能借最终轮次对全站 CSS 做一次干净的健康体检。

---

## 三、主要风险与缓解措施

1. **既有端到端测试选择器与断言同步风险**：
   - *P12-A 涉及*：`test/browser.mjs` L101–109（`重置布局` 初始隐藏 → 拖拽后显现）、`test/author_browser.mjs` L857（导师 2 轮对话不再强制折叠，可连问或直接断言两轮均可见）与 L1181（节点页改用顶栏 `返回知识图谱`）。
   - *P12-B 涉及*：`test/author_browser.mjs` L1209–1215（页面跑测后断言内联抽屉与编辑器**同时可见**）、L1455 与 `test/browser.mjs` L420（点击知识胶囊先展开速览浮卡 → 点 `在图谱中定位` 进入图谱）、`test/test_exercise_runner.py`（核对 `expected`/`actual` 字段不破坏既有 `detail` 断言）。
   - *P12-C 涉及*：`test/author_browser.mjs` L904–906（图谱页默认隐藏右导师栏 → 点击 `解释这条关系` / `打开图谱导师` 后滑出并验证推荐关系）。
   - *缓解*：每批严格先同步受影响断言，再跑通全量离线 `pytest`、OpenAPI 类型核对、Node 单测与隔离端口全套 Edge 回归，并逐张目视审计宽屏（1440 / 1280）与移动端（390×844）截图。
2. **页面草稿持久化与版本更新冲突（P12-A）**：
   - *风险*：课程内容更新后，旧缓存代码覆盖了新版 `starter`。
   - *缓解*：`localStorage` 键名包含 `project + version + workspace`（及自编题 `chapter.id`），版本变化自动隔离；同时提供显式「重置代码」按钮一键恢复原稿。
3. **导师模式偏好与 D-05 安全边界（P12-A）**：
   - *风险*：无密钥环境或测试环境误切真实模式。
   - *缓解*：初始无偏好固定为 `simulated`；读取偏好时强制与 `credentialConfigured === true` 联动，未配置密钥或本机绑定目录场景始终安全回落 `simulated`。
4. **独立编辑保护**：全程不触碰用户本地未提交的 `docs/DevLearn-guide-V1.2/MASTER_GUIDE.md`。

---

## 四、可观察的验收条件（按批次独立验收）

### 每批次通用硬门禁
- `tsc -p frontend/tsconfig.json --noEmit` 与 `frontend/dist` 干净重建通过（若改后端契约则 `scripts/export_api.py` + `openapi-typescript --check` 通过）；
- 后端离线 `pytest`（`test/`）与 Node 单测全通过；
- 隔离端口 Edge 回归（`author_browser.mjs --workbench-visual`、`--assistant`、`--visual`、`course_browser.mjs`，8765 空闲时补跑 `browser.mjs`）退出 `0`；
- 人工审计桌面 `1440×900`、`1280×760` 与移动 `390×844` 截图，确认零横向溢出、中文排版清晰、键盘焦点与 `Esc` 闭环正常、遵守 `prefers-reduced-motion`。

### 各批次专项可观察条件
- **P12-A**：
  1. 编码课首屏不再堆叠两行外链与 64px 读码框，中栏头部高度较基线缩减 ≥140px，且切「编辑」不再重复显示 `本章目标` 或出现重复的「配置练习目录」；
  2. Monaco 编辑器中文注释标点无黄色警告方框；切到第 5 章自动滚到 `TODO 05` 附近；页面修改代码刷新页面后保留，点「重置代码」可恢复原稿；
  3. 导师连续对话 2 轮直接展开显示；底栏输入舱合一紧凑；手动切模式后在浏览器记住（无密钥时安全回落离线演示）；
  4. 左栏默认不显示灰态「重置布局」，拖拽分栏后显现且点击可恢复；节点页无双份「返回知识图谱」；移动端 `<560px` 顶栏无悬空竖线；编课 `添加自测题 / 添加 Python 代码题` 具备清晰按钮边框；配对页打开自动聚焦输入框。
- **P12-B**：
  1. `Mini Agent` 内置检查未通过时返回结构化 `expected` / `actual` 对比且 `detail` 仍满足既有长度限制；
  2. 页面代码按 `Ctrl+Enter` 或点「运行测试」后，编辑器留在原位不跳页，底部内联抽屉展示逐条用例与期望/实际对比；
  3. 点击失败用例旁的「问导师排查」，右侧导师立即带着代码片段与报错摘要发出提问；
  4. 课程内点击 `• 知识：xxx` 原地弹出「概念速览浮卡」，按 `Esc` 关闭回原位，点「打开完整微课」或「在图谱中定位」可直达目标页；
  5. 阅读课可在 `指导` 内原地展开原稿对照答题，且 `spec-first.md` 不再出现“右侧原稿”误导文案。
- **P12-C**：
  1. 1440×900 进入图谱页默认隐藏最右导师栏，画布宽度占比显著放大（≥60% 视口宽或画布可用区显著拓宽），左上工具条单行不压节点；
  2. 点击「解释这条关系」或「打开图谱导师」后右侧导师栏滑出并正常返回关系解释，且可一键收起回到宽画布；
  3. 标记完成关联课程章节后，图谱对应节点可见清晰的完成环高亮状态，默认布局中心交叉显著减少；
  4. 编课工作室支持 `Ctrl+S` 保存草稿与代码题输入框 `Tab` / `Shift+Tab` 缩进；`style.css` 清理废弃旧规则。

---

## 五、批准与执行记录

- **2026-12-02 · 方案审阅、细则确认与 P12-A 批准启动**：
  - 主会话对照源码、[DECISIONS.md](DECISIONS.md) 与测试集完成全量审阅，确认三项补充细则并获用户批准：
    1. **执行节奏**：严格按 `P12-A → P12-B → P12-C` 分三批实施与独立验收签核，本轮启动 **`P12-A`**；
    2. **P12-B 细则**：未绑定本机目录时隐藏顶栏独立「测试」Tab（页面跑测统一收进代码舱底部内联抽屉），仅在绑定本机可写目录时显示「测试」Tab；
    3. **P12-C 细则**：零 DB 迁移，后端 `GET /api/knowledge/{pack_id}` 顺带返回 `notedNodeIds: list[str]`（查 `knowledge_notes` 表），图谱同时点亮「已学完关联章节」与「写过个人笔记」两类节点。
  - **P12-A 实施护栏**：`Tutor.tsx` 仅在 `credentialConfigured === true` 时生效持久化的 `"real"` 偏好（加载中或未配密钥一律回落 `"simulated"`）；页面草稿 `localStorage` 与 `Workspace.tsx` 的 `buffers` / `hasDraft` /「重置代码」保持单一数据源且仅覆盖未绑定可编辑草稿；分级提示已揭晓级数提升至 `LessonPane.tsx` 按 `lessonKey` 受控管理，确保折叠条与展开正文同步。
- **2026-12-02 · `P12-A` 独立验证、用户签核与 `P12-B` 批准启动**：
  - **交付范围**：零后端改动、零 DB 迁移、零新增依赖、零新增源码文件；变更 12 个前端文件（`Editor.tsx`、`LessonPane.tsx`、`LessonReading.tsx`、`LocalContent.tsx`、`NodeStudy.tsx`、`ResourceLinks.tsx`、`Tutor.tsx`、`TutorThread.tsx`、`Workspace.tsx`、`main.tsx`、`style.css`、`author.css`）及 3 个端到端回归脚本（`test/author_browser.mjs`、`test/browser.mjs`、`test/course_browser.mjs`）。
  - **独立验证证据**（产物 `index-q1Dzo1az.js` / `index-DCAvQ8Ne.css` / `Editor-BURXi5iE.js`）：
    - `tsc -p frontend/tsconfig.json --noEmit`：通过（`exit 0`）；
    - P9-D CSS Token 审计（`style.css`、`author.css`）：0 违规；
    - `pnpm --filter devlearn-web build`：干净重建通过（`exit 0`）；
    - Node 离线单测（`approval`、`author-session`、`session`、`teaching-settings`、`dev-proxy`）：14 / 14 通过；
    - 后端离线 `pytest test --ignore=test/test_launcher.py -q`：78 passed, 2 skipped（`exit 0`）；
    - 隔离端口 Edge 回归：`author_browser.mjs --workbench-visual`、`--visual`、`--assistant` 与 `course_browser.mjs` 全部退出 `0`；
    - 视觉截图审计 6 张最新截图（桌面 `1440×900` 编码课、Monaco 全屏、移动 `390×844`、图谱页、节点微课页、本地内容目录），修复底栏三行堆叠后复检全数通过。
  - **未验证项与遗留说明**：本地 `127.0.0.1:8765` 由用户自启服务占用，故跳过依赖固定 8765 端口的 `test_launcher.py`、`test/browser.mjs`、`test/launcher_browser.mjs`（`test/browser.mjs` 已同步更新选择器）；未运行真实外部收费模型调用。
  - **用户签核与下一步批准**：用户正式签核 `P12-A` 并批准提交推送至 `origin/main`（交付提交 `36bff97`），同时批准启动 **`P12-B`**。
- **2026-12-02 · `P12-B` 独立验证、用户签核与 `P12-C` 批准启动**：
  - **交付范围**：零新增运行依赖、零 DB 迁移、0 新增源码文件；修改 16 个文件（`backend/app/contracts.py`、`backend/app/exercise_checks.py`、`scripts/export_api.py`、`frontend/openapi.json`、`frontend/src/schema.d.ts`、`frontend/src/Workspace.tsx`、`frontend/src/Editor.tsx`、`frontend/src/Tutor.tsx`、`frontend/src/ExercisePanel.tsx`、`frontend/src/LessonPane.tsx`、`frontend/src/style.css`、`content/project-packs/vibe-coding-starter/lessons/spec-first.md`、`test/test_exercise_runner.py`、`test/test_page_exercises.py`、`test/author_browser.mjs`、`test/browser.mjs`）。
  - **独立验证证据**（产物 `index-DNKKgU72.js` / `index-CFSj2fPj.css` / `Editor-DAZP1C6s.js`）：
    - `scripts/export_api.py` + `openapi-typescript --check`：通过（`exit 0`）；
    - `tsc -p frontend/tsconfig.json --noEmit` & `pnpm --filter devlearn-web build`：通过（`exit 0`）；
    - Node 离线单测（含 `dev-proxy`）：14 / 14 通过；
    - 后端离线 `pytest test --ignore=test/test_launcher.py -q`：79 passed, 2 skipped（`exit 0`）；
    - 隔离端口 Edge 回归：`author_browser.mjs --workbench-visual`、`--visual`、`--assistant` 与 `course_browser.mjs` 全部退出 `0`；
    - 视觉截图审计 7 张截图（`p12b-concept-quick-card.png`、`p12b-inline-test-fail.png`、`p11d-page-test.png`、`p11d-custom-python.png`、`zone-vibe.png`、`desktop-first-lesson.png`、`mobile-first-lesson.png`），移除 `.lesson-task-card.is-collapsed` 的 `sticky` 遮挡并补齐抽屉自动滚入可视区后复检通过。
  - **未验证项与遗留说明**：本地 `127.0.0.1:8765` 由用户自启服务占用，故跳过依赖固定 8765 端口的 `test_launcher.py`、`test/browser.mjs`、`test/launcher_browser.mjs`（`test/browser.mjs` 已同步更新）；未调用真实收费外部模型 API。
  - **用户签核与下一步批准**：用户正式签核 `P12-B` 并批准提交推送至 `origin/main`（交付提交 `caf3f6d`），同时批准启动收官批次 **`P12-C`**。
- **2026-12-02 · `P12-C` 审阅反馈与三项收口补充（零新依赖、零 DB 迁移）**：
  - **原因**：用户审阅 `P12-C` 截图与功能后，确认主体已达预期，并提出三项体验精修需求：
    1. 去除知识图谱退隐节点背后的浅灰小正方形阴影（根因：`node.dim, node.hover-dim` 设置了 `underlay-opacity: 0.05`，触发了 Cytoscape 默认圆角矩形 underlay）；
    2. 提升课程顶部 Meta Strip 右侧 `参考资源 (N)` 与 `项目读码` 两个功能入口的视觉辨识度（克制 13px 极细几何内联 SVG 微图标 + 协调浅青/描边层次，避免被忽视且图标不大）；
    3. 开放两个内置专区（`Agent 开发`、`Vibe Coding`）的增量「编辑图谱」能力，允许用户在现有专区自由添加个人节点并与已有节点/新节点建立关联，同时前后端双重锁定内置节点与原有内置关系不可被删除或修改（也不允许在两个内置节点之间篡改/新增关系）。
  - **决定**：保留原 `P12-C` 全部批准内容，纳入上述三项补充并在复验与截图复审通过后再请用户最终签核 `P12-C`（复用既有 `custom_zones` 表存储内置专区增量覆盖，保持 `PRAGMA user_version = 10` 零迁移；`GraphView` 增量返回 `lockedNodeIds` / `lockedEdgeIds`）。
- **2026-12-02 · `P12-C` 最终独立验证、用户签核与阶段收官**：
  - **交付范围**：零新增运行依赖、零 DB 迁移（`PRAGMA user_version = 10`）、0 新增源码文件；修改 16 个文件（`backend/app/knowledge.py`、`backend/app/storage.py`、`backend/app/zones.py`、`frontend/openapi.json`、`frontend/src/Author.tsx`、`frontend/src/Graph.tsx`、`frontend/src/GraphEditor.tsx`、`frontend/src/ResourceLinks.tsx`、`frontend/src/Tutor.tsx`、`frontend/src/Workspace.tsx`、`frontend/src/schema.d.ts`、`frontend/src/style.css`、`test/author_browser.mjs`、`test/browser.mjs`、`test/test_knowledge_notes.py`、`test/test_zones.py`）。
  - **独立验证证据**（产物 `index-DKQ0tmQV.js` / `index-B3gZ9BBu.css` / `Editor-CqU-gcIK.js`）：
    - `scripts/export_api.py` + `openapi-typescript --check`：通过（`exit 0`）；
    - `tsc -p frontend/tsconfig.json --noEmit` & `pnpm --filter devlearn-web build`：通过（`exit 0`）；
    - P9-D CSS Token 审计（`style.css` + `author.css`）：0 违规，并清理 8 组零引用废弃规则；
    - Node 离线单测（含 `dev-proxy`）：14 / 14 通过；
    - 后端离线 `pytest test --ignore=test/test_launcher.py -q`：81 passed, 2 skipped（`exit 0`，含 `notedNodeIds` 与 7 类内置专区锁定 `409` 拒绝/重启持久化验证）；
    - 隔离端口 Edge 回归：`author_browser.mjs --workbench-visual`、`--visual`、`--assistant` 与 `course_browser.mjs` 全部退出 `0`；
    - 视觉截图复审 6 张截图（`graph-desktop.png`、`p12c-graph-mentor-open.png`、`desktop-first-lesson.png`、`zone-vibe.png`、`zone-graph-edit.png`、`mobile-first-lesson.png`），确认退隐节点正方形阴影彻底消失、`参考资源`/`项目读码` 入口微图标与浅青配色清晰协调、内置专区增量编辑与锁定保护正常、三栏/两栏及移动端零裁切溢出。
  - **未验证项与遗留说明**：本地 `127.0.0.1:8765` 由用户自启服务占用，故跳过依赖固定 8765 端口的 `test_launcher.py`、`test/browser.mjs`、`test/launcher_browser.mjs`（`test/browser.mjs` 已同步更新）；未调用真实收费外部模型 API。
  - **用户签核决定**：用户正式签核 **`P12-C` 暨整个 `P12` 阶段** 并批准提交推送至 `origin/main`。
