# P17 界面减法打磨、前端状态单源化与免复制配对体验

**目标**　消化基线 `a52c7c6` 独立设计与体验审查中经源码与实机截图核实的真实痛点，在**零新增运行依赖、零数据库迁移、严格守住既有安全边界**的前提下，分两批完成一轮克制而高收益的体验瘦身与工程收口：
1. **P17-A（界面减法、视觉层级提纯与交互细节打磨）**：聚焦导师栏去重瘦身、中栏单主按钮与路径脱敏、宽屏图谱真正释放画布、微课交互补齐，以及全站用户语言文案与胶囊/字号克制，让「每屏只有一件主要的事」重新成立。
2. **P17-B（`Workspace.tsx` 视图状态单源化、`#pair=` 免复制配对与工程收口）**：抽出零依赖 `useHashRoute()` 消除双轨视图状态同步竞态并补齐纯函数 `node --test`；在保持 D-04 全部安全不变量的前提下支持交互启动自动打开浏览器并经 URL `#pair=` 片段完成一次性免复制配对；补齐 Windows 一键启动脚本、锁死依赖精确版本并同步 `docs/ARCHITECTURE.md` / `docs/DECISIONS.md`。

**状态**　**2026-12-08：`P17-A`（`a9f68d7`）与 `P17-B` 均已验收签核通过，`P17` 全阶段完成**。阶段起始提交 `a52c7c6`（`P16-A/B` 及项目读码反馈增强已签核推送至 `origin/main`）。

> **工程与设计护栏**：
> - **零新增运行依赖 / 零数据库迁移**：不引入前端路由库、UI 框架或 Vitest，保持 `PRAGMA user_version = 12` 不变；
> - **保留真实使用偏好**：保留右下角 `+ 引用` 按钮（中文输入法下鼠标友好）、保留左栏多课程快速切换器、保留「项目读码」明确可见的完成提示（仅压缩冗余路径显示并优化展开态按钮权重）；
> - **遵守 D-08 克制原则**：不做无业务驱动的 `style.css` 机械大拆；
> - **设计规范来源**：遵循已安装技能 `frontend-design`（`~/.gemini/config/skills/frontend-design/SKILL.md`）与 [D-06](DECISIONS.md#d-06全站统一浅色暖纸白与工程深青绿主题覆盖总指导书-91-深色默认)，严格通过 P9-D CSS Token 审计（`0` 违规），并对照 `MASTER_GUIDE.md` 两张参考图的青绿品牌基因与空间留白检查桌面（`1440×960`）、`125%` 缩放与窄屏（`390×844`）实机截图。

---

## 一、正式调研核实与取舍说明（基于 `a52c7c6`）

1. **导师栏重复元素核实**（[Tutor.tsx](../frontend/src/Tutor.tsx)、[TutorThread.tsx](../frontend/src/TutorThread.tsx)）：
   - 未配置模型凭据时，「离线演示」同时出现在顶部状态胶囊、黄色常驻横幅和输入区禁用的 `调用方式` 下拉框 3 处；每条回复下方均常驻显示 `分级提示 Skill 1.0.0`（可收进已有的折叠「调用详情」）。
   - 取舍：顶部状态胶囊升级为可点击的设置快捷入口；黄色离线说明横幅改为**仅空对话欢迎态出现一次**；未配置真实模型凭据时隐藏输入区冗余的 `调用方式` 下拉框（已配置真实模型凭据或绑定本机目录时仍保留一键切换，确保隐私可控）；**保留 `+ 引用` 按钮**。
2. **中栏按钮权重、原稿去重与路径展示核实**（[LessonPane.tsx](../frontend/src/LessonPane.tsx)、[ResourceLinks.tsx](../frontend/src/ResourceLinks.tsx)、[agent/src/session.ts](../agent/src/session.ts)）：
   - `参考资源 (N)` 与 `项目读码 / 已读 N 文件` 展开态（`aria-expanded="true"`）当前采用实心深绿底，展开时会与正文中唯一的深绿主按钮（如 `打开 loop.py`）抢视觉焦点；改为浅青绿激活态（`--selection` + `--accent` 边框）即可守住每屏单一主按钮原则。
   - 阅读课原稿同时存在「`原稿` 页签」「正文顶部 `打开 xxx` 主按钮」「底部 `对照原稿` 折叠」3 处入口；保留「`指导 / 原稿` 页签」与顶部快捷按钮（代码练习课保持不变），移除阅读课底部冗余的 `对照原稿` 折叠条（或保留顶部页签 + 单一快捷打开，避免三处重复）。
   - 本机绝对路径在读码成功横幅、同步状态栏与离线导师模拟回复（`agent/src/session.ts:98`）中完整露出（如 `C:\Users\...\AppData\Local\Temp\...`）；统一改为仅展示目录名或末尾两级（完整路径放 `title` 悬停提示），离线模板回复同样只使用紧凑项目名。
3. **图谱宽屏与微课左栏核实**（[Graph.tsx](../frontend/src/Graph.tsx)、[Workspace.tsx](../frontend/src/Workspace.tsx)、[NodeStudy.tsx](../frontend/src/NodeStudy.tsx)）：
   - `graphTutorOpen` 默认本已为 `false`（进入图谱默认宽屏），但存在 3 个真实问题：进入图谱时左栏仍显示无关的课程章节列表；打开节点详情（尤其叠加图谱导师）时详情面板挤压画布至约 `500px` 宽导致节点文字过小；图谱顶栏 6 个平级按钮偏密。
   - 取舍：图谱视图下左栏隐藏课程章节列表（只保留主导航与底部设置）；节点详情改悬浮于画布右侧边缘（不再挤压画布宽），并设置 Cytoscape 节点标签可读最小字号；将低频管理项（`编辑图谱` / `复制为我的专区`、`导出专区包`）收纳到紧凑「管理 ▾」菜单。
   - 微课页 [NodeStudy.tsx](../frontend/src/NodeStudy.tsx)：左栏关联知识点改为紧凑单行；`知识点内容已保存。` 支持 5 秒自动收起与手动关闭；`恢复默认` 弱化权重并增加内联二次确认（`确认恢复默认` / `取消`），防止误删个人笔记。
4. **顶栏重复入口、用户语言文案与胶囊克制**（[AppHeader.tsx](../frontend/src/AppHeader.tsx)、[LocalContent.tsx](../frontend/src/LocalContent.tsx)、[TutorSettingsDialog.tsx](../frontend/src/TutorSettingsDialog.tsx)）：
   - 移除顶栏重复的 `+ 新建专区`（统一归口「课程与内容」页），保留左栏「当前项目」切换器。
   - 文案去内部术语：`已感知本章正文` → `附带本章内容`、`项目索引 · N 文件` → `已索引 N 个项目文件`、`环境变量已配置（••••XXXX）` → `已从环境变量读取密钥`、`检查本地配置` → `重新检测配置`、`内置体验阅读课` → `示例阅读课`。
   - 胶囊（`border-radius: 999px`）仅保留给可点击/可移除芯片与核心状态点，纯静态元数据改用普通次要文字。
5. **视图状态单源化与 `#pair=` 免复制配对核实**（[Workspace.tsx](../frontend/src/Workspace.tsx)、[serve.py](../backend/serve.py)、[main.py](../backend/app/main.py)、[main.tsx](../frontend/src/main.tsx)、[test_launcher.py](../test/test_launcher.py)）：
   - `Workspace.tsx`（1995 行）当前以 `contentVisible`、`graphVisible`、`nodeStudyTarget`、`author` 与 `HashRoute` 双轨互相同步（靠 4 个 ref 防循环），导致浏览器前进/后退与刷新偶发竞态；抽离零依赖 `useHashRoute.ts` 作为唯一视图真相并补充 `node --test` 纯函数单测可根治此类问题。
   - `test/test_launcher.py` 依赖 `python -m backend.serve` 标准输出前两行（含 `8765` 与 `有效` 及末尾 16 位配对码），且测试环境以 `stdout=PIPE`（非 TTY）运行。因此自动打开浏览器仅在**交互终端且未设置 `DEVLEARN_NO_BROWSER=1` / `--no-browser`** 时触发，既保持测试零弹窗、100% 兼容旧输出格式，又让真实用户启动即免复制自动完成配对。

---

## 二、P17-A 实施范围：界面减法、视觉层级提纯与交互细节打磨

### 1. 具体改动项
1. **导师栏瘦身（[Tutor.tsx](../frontend/src/Tutor.tsx)、[TutorThread.tsx](../frontend/src/TutorThread.tsx)、[style.css](../frontend/src/style.css)）**：
   - 顶部状态胶囊（`● 离线演示` / `● <模型名>`）改为可点击按钮，点击直接打开「导师设置」（同时保留左栏底部「导师设置」）；
   - 黄色 `.tutor-offline-banner` 仅在空对话态（`turns.length === 0`）显示，产生首轮对话后自动退场，不再常驻挤占对话流；
   - 未配置真实模型凭据且非本机绑定时，隐藏输入区禁用的 `调用方式` 下拉框，让输入区底栏仅留 `+ 引用`、`分级引导 / 直接讲解`、`发送提问`；已配置凭据或绑定本机目录时保留紧凑 `调用方式` 切换；
   - 将每条回复底部的 `分级提示 Skill 1.0.0` 移入可折叠的 `调用详情` 内部，主回复操作区只留「复制回答」「存为笔记」；
   - 上下文标签栏保持清爽紧凑并更换为用户语言（`附带本章内容`、`已索引 N 个项目文件`）。
2. **中栏单主按钮、原稿入口去重与本机路径脱敏（[LessonPane.tsx](../frontend/src/LessonPane.tsx)、[ResourceLinks.tsx](../frontend/src/ResourceLinks.tsx)、[agent/src/session.ts](../agent/src/session.ts)）**：
   - `.meta-strip-trigger[aria-expanded="true"]` 改为浅青绿激活态（`--selection` 底 + `--accent` 边框 + `--accent-strong` 字），不再使用深绿实心填充；
   - 阅读课保留 `指导 / 原稿` 页签与顶部 `打开 <file>` 快捷操作，移除底部重复的 `对照原稿` 折叠面板（纯阅读自编课继续按 P14-A 隐藏多余 `编辑` Tab）；
   - 新增共享路径紧凑格式化逻辑：本机目录路径在读码完成横幅、同步栏和离线导师回复（`agent/src/session.ts`）中仅展示末尾两级目录（完整路径保留在元素 `title` 悬停提示）；GitHub 来源仍显示 `owner/repo`。
3. **宽屏图谱真正释放画布（[Graph.tsx](../frontend/src/Graph.tsx)、[Workspace.tsx](../frontend/src/Workspace.tsx)、[style.css](../frontend/src/style.css)）**：
   - 进入知识图谱视图时，左栏隐藏无关的课程章节列表，只保留主导航（学习 / 知识关系图谱 / 课程与内容）与底部「导师设置」；
   - 节点详情侧板改为画布右侧悬浮抽屉（定位在 `.graph-stage` 内右侧，带轻阴影、仍可拖拽调宽与关闭），不再压缩 Cytoscape 画布宽度；
   - Cytoscape 样式与默认缩放确保节点标签清晰可读（提升可读字号下限与防过度缩小）；
   - 精简图谱顶栏：保留 `搜索知识…`、`局部探索`、`我的标签` 及有筛选/选中时可用的 `清除`，将低频管理操作（`编辑图谱` / `复制为我的专区`、`导出专区包`）收拢进紧凑「专区操作 ▾」下拉菜单（支持键盘 `Escape` 关闭与点击外部关闭）。
4. **顶栏去重、微课细节与全站文案/胶囊克制（[AppHeader.tsx](../frontend/src/AppHeader.tsx)、[NodeStudy.tsx](../frontend/src/NodeStudy.tsx)、[LocalContent.tsx](../frontend/src/LocalContent.tsx)、[TutorSettingsDialog.tsx](../frontend/src/TutorSettingsDialog.tsx)）**：
   - 移除顶栏重复的 `+ 新建专区` 按钮（保留「课程与内容」页的 `+ 新建专区`）；
   - 微课左栏 `NodeStudyRail` 关联知识点列表改为紧凑单行项（彩色圆点 + 标题 + 轻关系标签）；
   - 微课保存提示 `知识点内容已保存。` 增加手动关闭按钮并 5 秒自动消隐；`恢复默认` 弱化样式并增加内联二次确认（`确认恢复默认` / `取消`）；
   - 统一更新用户语言文案：`已感知本章正文` → `附带本章内容`、`项目索引 · N 文件` → `已索引 N 个项目文件`、`环境变量已配置（••••XXXX）` → `已从环境变量读取密钥`、`检查本地配置` → `重新检测配置`、`内置体验阅读课` → `示例阅读课`；
   - 收敛静态元数据的 999px 胶囊样式为常规次要文本。

### 2. P17-A 涉及文件
- 前端：`frontend/src/Tutor.tsx`、`frontend/src/TutorThread.tsx`、`frontend/src/LessonPane.tsx`、`frontend/src/ResourceLinks.tsx`、`frontend/src/Graph.tsx`、`frontend/src/NodeStudy.tsx`、`frontend/src/Workspace.tsx`、`frontend/src/LocalContent.tsx`、`frontend/src/TutorSettingsDialog.tsx`、`frontend/src/style.css`
- Agent：`agent/src/session.ts`
- 测试：`test/author_browser.mjs`、`test/course_browser.mjs`、`test/session.test.mjs`（同步更新变更文案/交互断言并新增校验）

### 3. P17-A 可观察的验收通过条件
- 未配置模型凭据且进入对话后，导师栏内「离线演示」同时最多出现 1 处（顶部可点击状态点），输入区不再出现禁用的模型下拉框，保留 `+ 引用`、`分级引导 / 直接讲解`、`发送提问`，回复主区不再露出 `Skill 1.0.0`；
- 展开「参考资源」或「项目读码」后，页面实心深绿主按钮不超过 1 个；本机目录读码横幅、同步栏与离线导师回复均不直接露出冗长的 Windows 盘符绝对路径（悬停可见完整路径）；
- 1440×960 下进入图谱视图时左栏不显示课程章节，节点详情打开时作为浮层不挤压画布，画布宽度保持 ≥ 视口 65%（导师收起时）且节点文字默认缩放清晰可读；
- 微课页点「恢复默认」须二次确认才生效，保存提示可关闭且自动收起，顶栏不再出现重复的 `+ 新建专区`；
- 构建、CSS Token 审计（`0` 违规）、Node 单元测试、`pytest`、以及 Edge 视觉回归（含桌面 `1440×960`、125% 缩放与 `390×844` 窄屏截图核验）全绿。

---

## 三、P17-B 实施范围：视图状态单源化、`#pair=` 免复制配对与工程收口

### 1. 具体改动项
1. **`Workspace.tsx` 视图状态单源化（零依赖 `frontend/src/useHashRoute.ts`）**：
   - 将 `HashRoute` 类型、`parseHashRoute`、`formatHashRoute` 与新封装的 `useHashRoute()` hook 抽离到独立模块 `frontend/src/useHashRoute.ts`；
   - `Workspace.tsx` 直接以 `route`（`course` / `graph` / `node` / `content` / `author`）作为唯一视图真相推导当前视图，移除双轨布尔状态（`contentVisible`、`graphVisible`、`nodeStudyTarget`）与脆弱的同步 ref 链（`applyingHashRef`、`pendingReplaceHashRef`、`lastHashRef`、`lastRouteRef`）；移动端 `panel`（章节 / 学习 / 导师）保持独立布局 state；
   - 新增 `test/hash-route.test.mjs`（基于原生 `node --test`），覆盖全部 5 种路由的解析/格式化往返、非法 hash 降级、`?tab=` / `?node=` 查询参数与 URL 编解码边界。
2. **`#pair=<16-char>` 免复制自动配对（遵循并更新 D-04 安全边界）**：
   - **安全不变量完全保持**：`#pair=<code>` 位于 URL fragment，浏览器**绝不**随 HTTP 请求发送，也不进入 `Referer` 或服务端访问日志；配对码仍为 16 字符高熵一次性随机串、5 分钟过期、最多 5 次尝试、兑换即作废；鉴权仍为 `HttpOnly; SameSite=Strict; Path=/api` Cookie + 写请求 `X-CSRF-Token` + `Host`/`Origin` 白名单；
   - **后端启动器（[backend/serve.py](../backend/serve.py)、[backend/app/main.py](../backend/app/main.py)）**：
     - 在 `lifespan` 启动时保留现有两行标准输出（`DevLearn  http://127.0.0.1:8765` 与 `DevLearn 一次性配对码（5 分钟内有效） <code>`）100% 兼容既有测试与手动兜底；
     - 当以交互终端启动 `python -m backend.serve`（`sys.stdout.isatty()` 且未传 `--no-browser` 且环境变量 `DEVLEARN_NO_BROWSER != "1"`）时，在监听端口就绪后通过标准库 `webbrowser.open(f"http://127.0.0.1:8765/#pair={code}")` 自动打开默认浏览器；支持显式 `--open` 强制打开（供 `scripts/start.ps1` 使用）与 `--no-browser` / `DEVLEARN_NO_BROWSER=1` 禁用；
   - **前端自动兑换（[frontend/src/main.tsx](../frontend/src/main.tsx)）**：
     - 页面初始化时若检测到 `window.location.hash` 匹配 `/^#pair=([A-Za-z0-9_-]{16})$/`，**立即先执行 `window.history.replaceState(null, "", pathname + search)` 擦除地址栏片段**，再检测 `/api/health`；
     - 若尚未鉴权（`403`），自动执行**单次** `pair(code)` → `/api/health` → 直接进入工作台；若兑换失败（过期/已用/错误），绝不循环重试，平滑回落到手动配对表单并给出明确错误提示（不干扰正常业务 Hash 路由 `#/zone/...`）；
   - 新增自动化测试覆盖 `#pair=` 成功自动配对、擦除 URL 片段、无效/已用码安全回落至手动表单、正常 `#/zone/...` 路由不被误伤，以及 `serve.py` 浏览器启动开关判定单测。
3. **工程与文档收口**：
   - 新增 Windows 一键启动脚本 `scripts/start.ps1`（自动检查虚拟环境与构建产物，缺项给出清晰提示或按需构建，随后启动 `python -m backend.serve --open`），并精简更新 [README.md](../README.md) 快速启动说明；
   - 锁定 [frontend/package.json](../frontend/package.json) 中 `"@fontsource/jetbrains-mono": "5.3.0"`（去掉 `^` 浮动前缀，同步核对 lockfile）；
   - 同步更新 [docs/ARCHITECTURE.md](../docs/ARCHITECTURE.md) 第 6 节大文件清单（补入 `backend/app/zone_bundles.py` 与最新实测行数）与 [docs/DECISIONS.md](../docs/DECISIONS.md)（更新 D-04 补充 `#pair=` 自动配对边界、更新 D-08 现状数据）。

### 2. P17-B 涉及文件
- 后端：`backend/serve.py`、`backend/app/main.py`
- 前端：`frontend/src/useHashRoute.ts`（新增）、`frontend/src/Workspace.tsx`、`frontend/src/main.tsx`、`frontend/package.json`
- 脚本与文档：`scripts/start.ps1`（新增）、`README.md`、`docs/ARCHITECTURE.md`、`docs/DECISIONS.md`
- 测试：`test/hash-route.test.mjs`（新增）、`test/test_security.py`（或新增 `test/test_autopair.py`）、`test/author_browser.mjs`、`test/course_browser.mjs`

### 3. P17-B 可观察的验收通过条件
- `Workspace.tsx` 移除 `contentVisible` / `graphVisible` / `nodeStudyTarget` 双轨状态与同步 ref，刷新、浏览器前进/后退、切专区、进微课、进图谱、「返回学习位置」全部稳定通过且无焦点抢占回归；
- `node --test test/hash-route.test.mjs` 与既有 Node 单元测试全绿；
- 浏览器打开 `http://127.0.0.1:<port>/#pair=<code>` 时自动擦除 URL `#pair=...` 片段并一次直达工作台；重复打开同一链接或使用无效码时立即擦除片段并安全回落到手动配对界面（不循环消耗重试次数）；非交互运行 `python -m backend.serve`（如 `test_launcher.py`）不弹浏览器且标准输出兼容；
- `scripts/start.ps1` 语法检查通过且缺失构建产物时提示清晰；`frontend/package.json` 零 `^` 生产依赖浮动版本；`ARCHITECTURE.md` 与 `DECISIONS.md` 同步更新；全量构建、离线 `pytest` 与 Edge E2E 回归全绿。

---

## 四、主要风险与应对

| 风险 | 应对措施 |
|---|---|
| `Workspace.tsx` 改 `useHashRoute` 单源化时，切专区默认选课、`author` 草稿异步加载、以及「返回学习位置」可能出现时序差异 | 保留纯数据加载 effect（按 `route` 驱动加载），用 `hash-route.test.mjs` 锁死纯逻辑，再跑全套 Edge E2E（含 reload / `goBack` / `goForward` / 专区切换 / 删专区回退） |
| `#pair=` 自动打开浏览器若误在 CI 或 `test_launcher.py` 中触发会卡住或弹窗口 | 仅当 `sys.stdout.isatty()` 且未禁用（或显式 `--open`）时调用 `webbrowser.open`，并且放入 daemon 线程轮询端口就绪后再触发，绝不阻塞服务启动与 `Ctrl+C` 退出 |
| P17-A 文案与控件精简影响既有 E2E 选择器 | 同步审计并更新 `test/author_browser.mjs`、`test/course_browser.mjs`，确保所有正常、拒绝、失败与恢复路径均有断言覆盖 |
| 用户本地未提交的 `docs/DevLearn-guide-V1.2/MASTER_GUIDE.md` 被误改或误提交 | 全程不触碰、不暂存 `MASTER_GUIDE.md` |

---

## 五、P17-A 验收记录与签核状态（2026-12-08）

### 1. 变更与护栏核验
- **零新增运行依赖 / 零数据库迁移**：`package.json`、`pyproject.toml`、`pnpm-lock.yaml` 与 `backend/app/storage.py` 均未修改；
- **导师栏瘦身**（[Tutor.tsx](../frontend/src/Tutor.tsx)、[TutorThread.tsx](../frontend/src/TutorThread.tsx)）：顶部状态胶囊升级为可点击设置入口；黄色离线提示条仅在空对话欢迎态出现，产生首轮对话后自动退场；未配置凭据且非本机绑定时隐藏禁用的 `调用方式` 下拉框与冗余底部提示，保留 `+ 引用`、`分级引导 / 直接讲解`、`发送提问`（已配置真实模型或绑定本机目录时保留 1-click 模式切换）；`分级提示 Skill <version>` 移入折叠「调用详情」内部；
- **中栏单主按钮、原稿去重与路径脱敏**（[LessonPane.tsx](../frontend/src/LessonPane.tsx)、[ResourceLinks.tsx](../frontend/src/ResourceLinks.tsx)、[agent/src/session.ts](../agent/src/session.ts)）：`参考资源` / `项目读码` 展开态统一为浅青绿激活态（`--selection`），不再与主按钮争抢视觉焦点；移除阅读课底部冗余 `对照原稿` 折叠；新增 `formatDisplaySourceRef` 将本机绝对路径在读码横幅、状态栏与离线导师回复中压缩为末尾两级目录（完整路径放 `title` 悬停）；
- **宽屏图谱画布释放**（[Graph.tsx](../frontend/src/Graph.tsx)、[Workspace.tsx](../frontend/src/Workspace.tsx)）：图谱视图下左栏隐藏无关课程章节列表；节点详情面板改画布右侧浮层抽屉（不再挤压画布，桌面导师收起时画布宽度 ≥ 视口 65%）；提高节点标签默认缩放可读性；低频管理操作（`编辑图谱` / `复制为我的专区`、`导出专区包`）收拢进键盘友好的 `专区操作 ▾` 菜单；
- **顶栏去重、微课细节与用户语言文案**（[NodeStudy.tsx](../frontend/src/NodeStudy.tsx)、[LocalContent.tsx](../frontend/src/LocalContent.tsx)、[TutorSettingsDialog.tsx](../frontend/src/TutorSettingsDialog.tsx)、[style.css](../frontend/src/style.css)）：移除顶栏重复 `+ 新建专区`；微课左栏关联知识点改紧凑单行；保存提示可关闭且 5 秒自动消隐；`恢复默认` 弱化权重并加内联二次确认（`确认恢复默认` / `取消`）；全站文案切换为 `附带本章内容`、`已索引 N 个项目文件`、`已从环境变量读取密钥`、`重新检测配置`、`示例阅读课`；静态元数据收敛为非胶囊文本；
- **独立编辑保护**：用户未提交的 `docs/DevLearn-guide-V1.2/MASTER_GUIDE.md` 全程未触碰；
- **CSS Token 审计**：`frontend/src/style.css` 与 `frontend/src/author.css` 通过 P9-D 正则审计（`0` 违规）。

### 2. 独立复跑命令与结果
| 检验项 | 实际命令 | 结果 |
|---|---|---|
| Agent 与前端构建 | `pnpm --filter devlearn-agent build` + `pnpm --filter devlearn-web build` | 退出 `0`（`index-ocGTt8CD.js` / `index-C1OHWteZ.css`） |
| CSS Token 审计 | `style.css` & `author.css` 正则审计 | 退出 `0`（`CSS token violations: 0`） |
| Node 单元测试 | `node --test test/session.test.mjs test/teaching-settings.test.mjs test/approval.test.mjs test/author-session.test.mjs test/dev-proxy.test.mjs` | 退出 `0`（`29 passed, 0 failed`，含路径压缩单测） |
| 后端离线 `pytest` | `backend\.venv\Scripts\python.exe -m pytest test --ignore=test/test_launcher.py -q` | 退出 `0`（`100 passed, 2 skipped`） |
| Edge 视觉回归（工作台） | `node test/author_browser.mjs frontend/dist --workbench-visual` | 退出 `0`（人工核验 `zone-vibe.png`、`p14b-tutor-actions-desktop.png`、`p14b-tutor-mobile.png`、`p11b-node-study.png`、`graph-desktop.png`、`graph-mobile.png`、`p13b-graph-tutor-desktop.png`） |
| Edge 编课与伴读回归 | `node test/author_browser.mjs frontend/dist --assistant` | 退出 `0` |
| Edge 动效与排版回归 | `node test/author_browser.mjs frontend/dist --visual` | 退出 `0` |
| Edge 正式课程回归 | `node test/course_browser.mjs frontend/dist` | 退出 `0` |

### 3. 未验证项与风险说明
- 因本机 `127.0.0.1:8765` 仍保留给用户运行服务，未运行绑定 `8765` 端口的 `test/test_launcher.py`、`test/browser.mjs`、`test/launcher_browser.mjs`。

### 4. 验收建议与用户签核
- **规划/验收官建议**：`P17-A` 全部界面减法、视觉层级提纯、宽屏图谱画布释放、微课交互补强与用户语言文案更新均已通过独立全量回归与桌面/移动实机截图核验，**建议签核通过并提交推送至 `origin/main`，随后启动 `P17-B`（`useHashRoute` 单源化、`#pair=` 免复制配对与工程收口）**。
- **用户签核状态**：**2026-12-08 用户已明确签核通过 `P17-A`，批准提交推送至 `origin/main`（提交 `a9f68d7`）并直接启动 `P17-B`**。

---

## 六、P17-B 验收记录与签核状态（2026-12-08）

### 1. 变更与护栏核验
- **零新增运行依赖 / 零数据库迁移**：无新增第三方库，`PRAGMA user_version = 12` 不变；[frontend/package.json](../frontend/package.json) 中 `@fontsource/jetbrains-mono` 已从 `^5.3.0` 锁定为精确版本 `5.3.0`（同步 `pnpm-lock.yaml`）；
- **前端视图状态单源化**（[hashRoute.ts](../frontend/src/hashRoute.ts)、[useHashRoute.ts](../frontend/src/useHashRoute.ts)、[Workspace.tsx](../frontend/src/Workspace.tsx)、[Graph.tsx](../frontend/src/Graph.tsx)）：
  - 抽出零 React 依赖的纯路由模块 `hashRoute.ts`（`parseHashRoute`、`formatHashRoute`、`sameHashRoute`、`extractAutoPairCode`）与 `useHashRoute()` hook，直接作为 `Workspace.tsx` 唯一视图真相；
  - 彻底移除旧双轨状态（`contentVisible` / `graphVisible` / `nodeStudyTarget` `useState`）与 4 个同步 ref（`applyingHashRef`、`pendingReplaceHashRef`、`lastHashRef`、`lastRouteRef`）及 `hashBootstrapped`（静态扫描 0 残留）；
  - 验收与实机测试阶段捕获并修复了三处真实竞态：① 拆分即时 `[route]` 同步与加载后归一化，消除刷新图谱后立即 `goBack()` 卡在旧 `step` 的竞态；② `Graph.tsx` 按 `target.id` 初始化 `selected`，消除跨图谱标签跳转首帧回写覆盖目标节点的竞态；③ `Workspace.tsx` 增加 `graphSelfSyncedRef` 区分图内自选与外部跳转，切断「点选图谱节点 → 同步 `?node=` → 回写 `graphTarget` → 触发 `cy.center()` 导致整张图跳动」的回流（同时保留课程知识胶囊、我的标签、刷新与浏览器前进/后退时的定位居中）；
- **`#pair=<16-char>` 免复制自动配对（遵循并更新 D-04）**（[serve.py](../backend/serve.py)、[main.py](../backend/app/main.py)、[main.tsx](../frontend/src/main.tsx)）：
  - `serve.py` 新增 `should_open_browser(argv, env, stdout_isatty)`（交互终端或 `--open` 启用，`--no-browser` / `DEVLEARN_NO_BROWSER=1` / 非 TTY 管道禁用），保持标准输出前两行与既有 `test_launcher.py` 100% 兼容；
  - `main.py` 在 `DEVLEARN_AUTO_OPEN_BROWSER=1` 时通过守护线程轮询监听就绪后打开 `http://127.0.0.1:8765/#pair=<code>`（停服时经 `stop_event` 立即中止，绝不阻塞启动与 `Ctrl+C`）；
  - `main.tsx` 挂载时提取 `#pair=` 令牌并**在任何网络请求前**以 `history.replaceState` 立即擦除地址栏片段，未鉴权（`403`）时仅做单次自动兑换，失败零重试并清晰回落至手动配对表单，绝不干扰正常 `#/zone/...` 业务路由；
- **一键启动脚本与文档同步**（[scripts/start.ps1](../scripts/start.ps1)、[README.md](../README.md)、[docs/ARCHITECTURE.md](../docs/ARCHITECTURE.md)、[docs/DECISIONS.md](../docs/DECISIONS.md)）：
  - 新增兼容 Windows PowerShell 5.1 的 `scripts/start.ps1`（支持 `-NoBrowser`，检查 `.venv` / `node` / `dist` 产物完整性）；
  - 同步更新 `ARCHITECTURE.md`（补入 `zone_bundles.py`、`hashRoute.ts` / `useHashRoute.ts` 与实测大文件行数）与 `DECISIONS.md`（D-04 与 D-08）；
- **隐私与独立编辑保护**：P17-B 全部变更文件扫描 0 密钥 / 0 本机绝对路径；用户未提交的 `docs/DevLearn-guide-V1.2/MASTER_GUIDE.md` 全程未触碰。

### 2. 独立复跑命令与结果
| 检验项 | 实际命令 | 结果 |
|---|---|---|
| Agent 与前端构建 | `pnpm --filter devlearn-agent build` + `pnpm --filter devlearn-web build` | 退出 `0`（`index-ETVTTB00.js` / `index-C1OHWteZ.css`） |
| PowerShell 启动脚本语法校验 | PowerShell AST `Parser::ParseFile('scripts/start.ps1')` | 退出 `0`（`START_PS1_AST_OK`，0 语法错误） |
| Node 单元测试 | `node --test test/hash-route.test.mjs test/session.test.mjs test/teaching-settings.test.mjs test/approval.test.mjs test/author-session.test.mjs test/dev-proxy.test.mjs` | 退出 `0`（`34 passed, 0 failed`，含 5 项路由与 `#pair=` 单测） |
| 后端离线 `pytest` | `backend\.venv\Scripts\python.exe -m pytest test --ignore=test/test_launcher.py -q` | 退出 `0`（`113 passed, 2 skipped`，含 `test_autopair.py` 13 项自动配对单测） |
| Edge 工作台与 `#pair=` 回归 | `node test/author_browser.mjs frontend/dist --workbench-visual` | 退出 `0`（含 `reload` / `goBack` / `goForward`、偏心图谱节点点击防跳动断言与 `#pair=` 有效自动直达 / 无效擦除回落实测） |
| Edge 编课与伴读回归 | `node test/author_browser.mjs frontend/dist --assistant` | 退出 `0` |
| Edge 动效与排版回归 | `node test/author_browser.mjs frontend/dist --visual` | 退出 `0` |
| Edge 正式课程与跨图谱标签回归 | `node test/course_browser.mjs frontend/dist` | 退出 `0` |

### 3. 未验证项与风险说明
- 因本机 `127.0.0.1:8765` 保留给用户运行中的本地服务，未运行绑定 `8765` 端口的 `test/test_launcher.py`、`test/browser.mjs`、`test/launcher_browser.mjs`；自动打开浏览器行为通过 `test/test_autopair.py`（mock `opener` 与真实回环端口）和 `author_browser.mjs`（真实 Edge 打开 `/#pair=<code>`）完成端到端覆盖，未在自动化测试中向宿主桌面弹真实窗口。

### 4. 验收建议与用户签核
- **规划/验收官建议**：`P17-B` 视图状态单源化、`#pair=` 免复制自动配对、Windows 一键启动脚本、依赖锁版本与文档同步均已通过独立全量验证，**建议签核通过并提交推送至 `origin/main`，至此 `P17` 全阶段正式收官**。
- **用户签核状态**：**2026-12-08 用户已明确签核通过 `P17-B` 并批准提交推送至 `origin/main`**。
