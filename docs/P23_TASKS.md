# P23 项目读取保护与界面精修

**目标**　让学习者在读取前知道来源与影响，读到一半能取消，看过文件清单后再决定是否替换当前项目。保留暖纸白、深青绿和工作台结构，减少重复信息，突出下一步操作。

**状态**　2026-12-13 用户签核 [P22](P22_TASKS.md) 后批准启动本阶段。起始提交 `0cb69f8`（main）。独立交互草图（原 `design-preview/p23.html`，已于 P40 清理，可按提交 `d971e19` 追溯）复验后，用户已批准正式实施 A–D，移动端延期。正式实施基线 `1ff7024`，批准记录 `d971e19`。桌面 A–D 首版、用户选图后的工作台与项目读码精修（`df190bf`），以及并入的项目读码引导与一键 `@` 引用联动（`36b1af1`）均已交付、独立复验并获用户签核。2026-12-14 用户正式签核 P23，批准启动 [P24](P24_TASKS.md) 调研与方案细化。

## 调研和取舍

- 课程和知识点共用 `ResourceLinks.tsx` 的 `ProjectResourcesPanel`。预置 GitHub 项目和重新同步会直接调用 `runSync`。自定义来源可以取消填写，开始后取消按钮禁用。清除直接删除。成功提示、状态栏与详情重复报出相同数量。
- `project_sources.py` 与 `knowledge_notes.py` 读取完成即保存，同一范围只保留一份。仅关闭面板或中止浏览器请求无法保证旧缓存不变。GitHub 的展示名称未保留完整分支信息，不能据此猜测重读地址。`Workspace.tsx` 的完整源码附带选项按课程或知识点保存，直接换源可能沿用。
- 依据 [D-06、D-08](DECISIONS.md)，沿用 React、FastAPI、SQLite、Cytoscape 和现有样式。目标为零新增运行依赖、零新增持久化历史。参考 [Carbon 原位反馈](https://carbondesignsystem.com/components/inline-loading/usage/)、[Fluent 进度条](https://fluent2.microsoft.design/components/web/react/core/progressbar/usage)、[Primer 操作菜单](https://primer.style/product/components/action-menu/) 和 [W3C 对话框](https://www.w3.org/WAI/ARIA/apg/patterns/dialog-modal/)，不引入整套组件库。

## 首轮交付与确认点

执行者在 `design-preview/p23.html` 提供一份可离线打开的示意，保留原 `design-preview/index.html`。使用真实课程文案和示例文件，展示桌面与手机的工作台、读码和导师交互。测试确认、取消、失败重试、放弃、使用和清除，检查键盘焦点、窄屏、125% 缩放和减少动态效果。截图留在本机。草图不读取真实项目、不连接服务、不发送模型请求。此轮不改变正式页面和数据。

## A　项目读取与替换

1. 课程与知识点中的预置链接、本机目录、自定义链接、重新同步和切换来源，统一先展示来源、读取范围和替换影响。选择文件夹或填写地址不启动扫描。最多 12 个核心文件、合计 64 KiB，区分 GitHub 联网读取、本机只读、本机缓存和提问时的附带内容。取消确认应产生零次项目读取。
2. 读取中就地显示目标、真实状态和「取消读取」。无可靠进度时不展示百分比。收起不能等同取消。服务端在可中断处停止后续读取，在途请求可能等待结束，取消后的结果必须失效。失败、超时、切页或取消均不可覆盖旧内容，可立即重试。
3. 读取成功只展示候选清单、体积与目录树，明确当前项目未变。放弃后保留旧来源。只有「使用此项目」才更新正式缓存。优先复用现有读取与保存函数，在两者间短时、限量、按会话和课程或知识点暂存候选，浏览器只拿清单与一次性凭据。应用时核对目标和旧版本，拒绝跨范围、过期、重复或冲突应用。旧接口不能绕过确认直接覆盖。取消、放弃和过期释放候选。
4. 应用新来源后默认仅附带索引，移除失效的文件引用。重新同步必须核对准确来源，无法还原时请用户重选。清除缓存单独确认，清楚说明不会删除源文件或撤回历史对话。首版只在应用前提供放弃，应用后恢复旧来源需要重读。

**验收**　以来源甲已生效、乙读取中为主路径，分别验证取消后迟到、失败重试、预览放弃、并发冲突、使用后刷新和清除。对照数据库、页面和下一次导师请求，确认应用前仍是甲，应用后只有乙可用，旧的完整附带选择未继承。双击只应用一次。禁用真实模型，用临时目录和 GitHub 本机替身验证。

## B–D　界面精修

| 组别 | 方案与通过条件 |
|---|---|
| B 通用控件 | 保留输入框与主操作边界。次要操作降低视觉重量，低频项收进可用键盘操作的菜单。确认、取消、重试保持可见。状态在原位置切换，焦点返回触发位置，减少动效时不依赖动画传达结果。 |
| C 工作台与导师 | 保留首屏「打开 loop.py」。正文试用 16px、行高 1.75–1.85、约 38–44 个汉字宽，编辑器不受限。读码成功信息合并，文件清单按需展开。导师输入区合并附带项、引用与发送操作，真实调用标识、移除附带和确认仍清楚可用。 |
| D 图谱、课程与移动端 | 保持图谱拖动、选中、邻居及已学标记含义，减轻工具栏重量，保留可键盘访问的节点列表。课程页突出继续学习，收纳导出、复制等低频操作。手机保持章节、学习和导师切换，返回不丢草稿或滚动位置。 |

**视觉依据**　使用 `~/.codex/skills/frontend-design/SKILL.md`。结合工作台和图谱参考图，以 P22 本机 `test-results/p22/release-workbench-visual/` 为对照。暖纸白 `#faf9f7`、白色 `#ffffff`、浅灰 `#f3f2ee`、墨色 `#18181b`、深青 `#0f766e`、浅青 `#e6f4f1`。沿用中文无衬线和 JetBrains Mono。控件反馈约 80–180ms，成功提示约 220ms。避免提示叠加、遮挡和布局跳动。

## 正式实施候选文件与验证

- A 优先改动前述面板、工作台和两处后端读码接口，按需调整 `LessonPane.tsx`、`NodeStudy.tsx`、`Tutor.tsx` 与请求取消处理。共享逻辑只保留一份。同步 OpenAPI、RunEvent 与 `schema.d.ts`，核对会话、Host、Origin、CSRF、目录和文件限制不退化。
- B–D 在原 `style.css` 及相关导师、课程、图谱组件内按需调整，不重构整站，不改学习进度、导师教学策略或模型调用权限。重要依赖、架构调整或新增长期存储另行确认。
- 正式实施后运行 `pnpm.cmd build`，复用 `test/test_project_sources.py`、`test/test_knowledge_notes.py`、`test/test_runs.py` 和 `test/author_browser.mjs`。回归工作台、P21-C、P21-D、P22 及读码正常、拒绝、失败、恢复路径。检查 360、390、1280、1440 px 和桌面 125% 缩放，核对中文排版、长路径、触控目标、键盘及异常状态。
- 每组记录提交、远端、实际命令、结果与未验证项，独立复验后由用户签核。草图通过仅说明设计可以评审。

## 2026-12-13 草图交付与独立复验

- 任务书 `24a10c9` 和草图 `68a0568` 已推送并核对 `origin/main`。仅新增一份离线 HTML 草图，旧预览和正式代码保持原样。浏览器直接打开后，首章「打开 loop.py」旁可见「项目读码」。
- 执行者使用 Edge 159 验证桌面 1280、1440 px，模拟窄屏 360、390 px，原生 125% 缩放、键盘、减少动效和面板恢复。日志见本机 `test-results/p23/` 下的 `screens.log`、`narrow.log`、`actions-final.log`。
- 规划者通过 `node --input-type=module -` 在内存中运行 Playwright 检查，退出 0。确认前按 Esc 退出，收起后仍能取消，超过模拟完成时间未出现迟到预览。自定义 GitHub 来源重读保留分支及路径。切换本机来源时失败重试再放弃，原引用和完整附带选择仍在。确认换源后仅附带新项目索引，旧引用清除，未发问题保留。清除可返回或确认。未捕获 HTTP 请求或页面异常。
- 首测 360×800 选长目录后两按钮下移到视口外。修正后选取路径仅按需滚动，两按钮底边约 784 px。对照本机 `test-results/p23-review/mobile-local.png` 和 `test-results/p23-review/final/mobile-local.png`，另见同一 final 目录的 `replace.png`、`mobile-replace.png`、`mobile-clear.png`。
- 本次仅验证第一章工作台、项目读码与导师的示例交互。图谱和课程管理保留为 D 组候选。真实目录选择、GitHub 读取、服务端取消、缓存替换和手机真机均未验证。正式入口尚未改变，P23 未签核。

## 2026-12-13 正式实施批准与范围调整

用户批准以草图 `68a0568` 和上述方案实施 P23。按用户要求先完成整个项目，移动端设计、适配、专项测试和验收统一推迟至项目完成后再评估。此前草图的手机截图只作历史记录。原方案中涉及移动端的条目以本次决定为准。

- A 保留课程和知识点的完整项目读取保护。B、C 按草图精修桌面控件、工作台及导师，保留真实业务。D 保留桌面图谱与课程管理。
- 以 1280、1440 px 和桌面原生 125% 缩放检查，覆盖中文长路径、键盘、焦点、减少动效和异常恢复。保留已有回归，360、390 px 及手机专项验证不列为本次交付条件。
- 本次为实施批准。正式交付后再独立复验、提请用户签核。P24 仍暂缓。

## 2026-12-13 桌面正式交付与独立复验

四组提交均已推送到 `origin/main`。沿用现有技术栈，新增一个共享控件文件 `ActionMenu.tsx`，未新增运行依赖或持久化历史。

| 组别与提交 | 交付及复验结果 |
|---|---|
| A　`004d67f` | 课程和知识点共用 `ProjectResourcesPanel`。确认后请求 `preview`，后端用 `PendingRead` 暂存，前端收到 `DigestPreview` 清单和一次性凭据。取消、放弃或离开时请求 `cancel`。点击「使用此项目」才由 `apply` 核验会话、范围、版本及凭据并更新 SQLite。旧同步入口无法直接写入。清除另需确认。 |
| B　`7ce22e5` | 读码面板保留确认、取消和失败重试，次要动作收进可键盘操作的菜单。验证中文长路径、12 个文件、收起后取消、Esc 返回焦点和减少动效。 |
| C　`d249bfe` | 工作台并列展示「打开 loop.py」和「项目读码」，整理导师输入与附带项。保留真实章节、知识链接和可编辑代码，未引入草图中的模拟切换。双标签页复验曾发现旧页面可能附带新项目。修复后 `Tutor` 显式传递 `projectDigestVersion`，没有项目时传 `null`。服务端拒绝过期提问，页面更新索引并保留草稿，用户再次发送才使用新索引。 |
| D　`28774dc` | 课程页突出继续学习，专区操作收进菜单。图谱收简工具栏，保留键盘节点列表。复验发现导出弹窗关闭后焦点丢失，修复后从课程与图谱按 Esc 分别返回对应的「更多操作」和「专区操作」。节点选择、局部探索、标签及返回课程通过。 |

### 验证证据

- 执行者运行 `pnpm.cmd build` 通过。规划者核对 OpenAPI、RunEvent 和 `pnpm.cmd --filter devlearn-web exec openapi-typescript openapi.json -o src/schema.d.ts --check`，结果一致。双方运行 `backend/.venv/Scripts/python.exe -m pytest -p no:cacheprovider test/test_project_sources.py test/test_knowledge_notes.py test/test_runs.py -q -rs`，24 项通过，跳过 1 项真实模型检查。
- 执行者用 `node test/author_browser.mjs frontend/dist` 分别运行 `--p23`、`--workbench-visual`、`--p21-c --desktop`、`--p21-d`、`--p22`，通过。日志保存在本机 `test-results/p23/` 下的 `release-api.log`、`release-p23.log`、`final-workbench.log` 和 `final-regression.log`。
- 规划者用 `backend/.venv/Scripts/python.exe -` 和 `node --input-type=module -` 在临时库验证取消后迟到的响应失效、失败重试、预览放弃、换源移除旧引用、过期版本清除遭拒、重启后缓存保留。实际等待 122 秒后，过期预览应用返回 409，旧项目保留，再次读取成功。课程与知识点离开未应用的预览时均观察到取消成功。
- 规划者独立复跑 `node test/author_browser.mjs frontend/dist --p23` 通过。Edge 159 在 1280、1440 px 桌面与原生 125% 缩放下检查中文排版、横向溢出和键盘操作。截图保存在本机 `test-results/p23-accept/`，重点见 `C-switch.png`、`C-conflict.png`、`D-focus-after.png`、`D-graph.png`、`final/read-native-125.png` 和 `final/catalog-native-125.png`。

**边界与遗留**　最多同时暂存 4 个读取或预览，预览有效期 120 秒。取消时在途网络请求可能继续至结束，结果随即失效。已应用后要恢复旧来源需重读。本轮使用临时目录和 GitHub 本机替身，未实测公网项目和真实模型，未重启日常 8765 服务。构建仍有大分块提示，测试有 Starlette 客户端弃用警告。移动端按批准决定延期。

**签核建议**　桌面 A–D 达到本次通过条件。待用户签核，P24 未启动。

## 2026-12-13 用户选图后的桌面调整

基线 `f4cdc0b`。用户更喜欢原版工作台的宽度和分区，确认按原版精修稿保留整体，仅项目读码采用 C 图。此次决定更新首版 B、C 组的视觉要求。首版签核建议暂缓，保留 A 组读取保护与 D 组图谱、课程管理。两张本机参考图均在本会话的预览目录，按下列分工验收。

- `DevLearn-original-refined.png` 控制整体。1440 px 时保留 48 px 顶栏、约 216 px 导航、300 px 导师栏，暖白底、宽版白色正文卡片、上方知识链接与参考资源。沿用小型线性图标、清晰的代码示例和合并的导师输入区。保留真实课程、状态和交互。
- `C-project.png` 仅控制读码入口和面板。桌面指导页把「项目读码」放在「打开 loop.py」旁，展开后就在下方核对来源。圆角白底、浅青细边，标题「项目预览」与来源类型同排，展示真实项目名、路径、文件数量和体积、逐行文件及大小、浅青影响说明。底部左侧标明有效期，右侧「放弃预览」「使用此项目」。保留目录树入口，区分首次使用与替换，旧项目名、附带范围和缓存影响据实显示。其余区域不引入 C 图插画、头像或示例对话。
- 复用 `ResourceLinks.tsx` 的课程与知识点共用面板，按需在 `LessonPane.tsx`、`Workspace.tsx`、导师与现有样式、浏览器回归内调整。避免重写读取状态、增加依赖、修改后端或存储。重点防止面板换位丢失预览、引用失效、中文长路径挤掉按钮。检查真实构建、两种桌面宽度、125% 缩放、键盘、取消和重试、放弃保留旧项目、应用与冲突保护，留存正式截图。移动端专项、真实模型和 P24 均不在本次范围。

### 选图调整交付与独立复验

- **交付提交**：`df190bf`（`feat(P23): refine desktop workbench layout and project preview card`），仅改动 `frontend/src/ResourceLinks.tsx`、`frontend/src/Tutor.tsx`、`frontend/src/Workspace.tsx`、`frontend/src/style.css` 与 `test/author_browser.mjs`；未修改后端或 SQLite 存储，未新增运行依赖。
- **构建与契约校验**：`pnpm.cmd build` 退出 0；`pnpm.cmd --filter devlearn-web exec openapi-typescript openapi.json -o src/schema.d.ts --check` 退出 0。
- **单测与后端回归**：
  - `node --test test/hash-route.test.mjs test/session.test.mjs test/teaching-settings.test.mjs test/approval.test.mjs test/author-session.test.mjs test/dev-proxy.test.mjs`：37 项通过，0 项失败。
  - `backend/.venv/Scripts/python.exe -m pytest -p no:cacheprovider test/test_project_sources.py test/test_knowledge_notes.py test/test_runs.py -q -rs`：24 项通过，跳过 1 项真实模型检查。
- **顺序 Edge 浏览器端到端复验**（基于生产构建 `frontend/dist`）：
  - `node test/author_browser.mjs frontend/dist --p23` 退出 0：1440 px 三栏与正文实测 `[216, 300, 840, 840]`，导师底栏 3 个控件居中对齐且无溢出；首次预览、替换预览、收起重开不丢失预览、精简目录树键盘展开、1280 px 中文长路径、原生 125% 缩放、取消/失败重试/放弃/应用/双标签页冲突与清除均通过。
  - 顺序回归 `--workbench-visual`、`--p21-c --desktop`、`--p21-d`、`--p22` 全部退出 0（含 `#pair=` 自动配对、过长选区拦截、图谱可见性与 P22 教学引导）。
- **独立截图核对**：已审阅本机 `test-results/p23-accept/refined/` 下的 `first.png`、`desktop-1280.png`、`initial-preview.png`、`preview.png`、`preview-long-1280.png`、`preview-native-125.png`、`read-native-125.png`、`used.png`、`stale-tab.png`、`graph-keyboard.png`、`catalog.png`、`catalog-native-125.png` 及 `test-results/p23-accept/refined-regression/p11b-node-study.png`；原版精修工作台比例、C 图项目预览卡片、长路径换行、125% 缩放、键盘焦点及知识点微课共用读码面板均无遮挡或溢出。
- **未验证项与边界**：公网 GitHub 项目读取、真实付费/外网模型调用、本机 `127.0.0.1:8765` 日常服务重启，以及延期至全项目完成后的移动端专项验收均不在本次范围；构建大分块提示与 Starlette 测试客户端弃用警告与首版一致。

**签核建议**　桌面 A–D 及用户选图后的工作台与项目读码精修均已通过独立复验，达到 P23 验收条件，提请用户最终签核（尚未签核；P24 仍暂缓）。

## 2026-12-13 项目读码引导与导师联动精修（并入 P23）

基线 `159c4b7`。用户在审阅项目读码流程后，批准将「项目读码引导优化（第一层）+ 已读文件一键 `@` 引用联动」直接并入本次 P23 精修，复验完成后再统一签核 P23。不改后端接口与存储、不新增依赖，保留既有读码保护与 C 图预览风格。

- **范围与通过条件**：
  1. **选源首步补齐价值与线索**：标题下补一行简明用途说明（让右侧 AI 导师只读分析外部项目，配合本章对照架构与源码），顶部加轻量三步指示（`1 选择来源 → 2 预览文件 → 3 向导师提问`）；选「自带 GitHub」时在下拉框下方直接展示该资源的 `note` 学习看点；仅在「自带 GitHub」或「重新同步」时显示独立 `<code>{target}</code>`，消除本机/自定义输入框下方重复路径噪音。
  2. **读完后衔接导师提问**：点击「使用此项目」成功后展示可手动关闭的浅青引导条（说明已接入且默认仅传目录与文件索引，右侧输入 `@` 可点读单个文件源码），附「去向导师提问」按钮一键聚焦右侧导师输入框；给「每轮附带全部核心源码摘要」补浅灰副说明。
  3. **已读文件一键 `@引用`**：在「查看已读文件清单」的每个文件右侧提供轻量「引用提问」按钮（课程与知识点微课均支持），点击直接将该文件加入右侧导师当前场景的 `@` 引用并聚焦输入框；已达 3 项引用上限或已选中时有清晰状态反馈，不合并「项目读码」与「+ 引用」。
  4. **打磨三处边缘状态**：读取中将状态/路径与右侧「收起」「取消读取」对齐排列不掉行；点击「使用此项目」若遇预览过期/冲突错误，保留当前 `source` 与 `target` 退回确认表单并将主按钮显示为「重新读取」，避免重填路径；本机目录不可用时在读码面板显示贴合读码语境的排查提示（去掉误导的“练习文件”字样）。
- **涉及文件**：`frontend/src/ResourceLinks.tsx`、`frontend/src/Tutor.tsx`、`frontend/src/Workspace.tsx`、`frontend/src/LessonPane.tsx`、`frontend/src/NodeStudy.tsx`、`frontend/src/style.css` 及 `test/author_browser.mjs`。

### 读码引导与一键 `@` 引用交付与独立复验

- **交付提交**：`36b1af1`（`feat(P23): add project-reading guidance, preset notes, and one-click tutor @-reference`），改动上述 7 个前端与 E2E 文件；零后端/存储变更、零新增运行依赖，提交前已通过密钥与本机路径扫描。
- **构建、契约与单测**：
  - `pnpm.cmd build` 退出 0；`pnpm.cmd --filter devlearn-web exec openapi-typescript openapi.json -o src/schema.d.ts --check` 退出 0。
  - `node --test test/hash-route.test.mjs test/session.test.mjs test/teaching-settings.test.mjs test/approval.test.mjs test/author-session.test.mjs test/dev-proxy.test.mjs`：37 项通过，0 项失败。
- **顺序 Edge 浏览器端到端独立复验**（基于最新 `frontend/dist`）：
  - `node test/author_browser.mjs frontend/dist --p23` 退出 0：验证三步引导、课程/知识点用途说明、自带 GitHub「推荐看点」、输入框下无重复路径、本机不可用读码错误文案、预览过期（409）保留输入并通过「重新读取」恢复、应用后浅青引导条与「去向导师提问」聚焦/手动关闭、`查看已读文件清单` 一键「引用提问」加入右侧导师 `@` 引用并聚焦输入框（含新增与已存在反馈）、读取中右侧按钮对齐，以及原有 1440/1280/原生 125% 缩放与全部保护路径。
  - 顺序回归 `--workbench-visual`、`--p21-c --desktop`、`--p21-d`、`--p22` 全部退出 0。
- **独立截图核对**：已审阅本机 `test-results/p23/guidance-check/` 与 `test-results/p23-accept/guidance-final/` 下的 `confirm.png`、`reading.png`、`error.png`、`used.png`、`preview.png`、`read-native-125.png`、`preview-native-125.png` 及 `test-results/p23-accept/guidance-regression/p11b-node-study.png`；课程与知识点微课均排版紧凑、焦点清晰、无溢出或裁切，C 图预览卡未被污染。
- **未验证项与边界**：公网 GitHub 项目读取、真实模型调用、本机 `127.0.0.1:8765` 日常服务重启与延期移动端专项仍不在本次范围；本次未改动后端接口与数据库（后端 24 项回归见上节 `159c4b7` 记录）。

**最终签核建议**　P23 桌面 A–D、选图精修及项目读码引导与一键 `@` 引用联动已全部通过独立复验，达到 P23 验收条件，提请用户统一签核（尚未签核；P24 仍暂缓）。

**用户签核**　2026-12-14 用户正式签核 P23（覆盖桌面 A–D `004d67f`/`7ce22e5`/`d249bfe`/`28774dc`、选图工作台与预览卡精修 `df190bf` 及项目读码引导与一键 `@` 引用联动 `36b1af1`，最终复验记录 `618eb18`）。公网项目、真实模型及延期至全项目完成后的移动端专项边界继续有效。同时认可 P24 融合方向，进入 [P24](P24_TASKS.md) 方案审批。
