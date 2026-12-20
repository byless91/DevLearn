# P33 阅读空间与课程管理

**用户已签核**（含第六节补充修订）。基线为 main 的 `bb5a91c`。2026-12-19 用户反馈知识点侧栏收起后正文不变宽，课程与内容页操作指引不清、内容堆叠，随后明确回复“按照你建议的做”。批准桌面端 A–D，保留 [v1.1.0](P32_TASKS.md) 原发布，维护版本另行确认。

## 一、依据与取舍

已按 `frontend-design`（`~/.codex/skills/frontend-design/SKILL.md`）、[D-06、D-08](DECISIONS.md) 及[工作台](DevLearn-guide-V1.2/assets/workspace.jpg)、[图谱](DevLearn-guide-V1.2/assets/graph.jpg) 核对现状。沿用暖纸白、石墨文字、深青绿操作色、现有字体和焦点样式。只借鉴历史图的布局关系。

- [样式](../frontend/src/style.css) 已释放折叠栏的网格列，但知识点教材、笔记和页签仍限 42em，简介限 39ic，工具在外层靠右。普通课程指导另有覆盖规则。目标是充分使用可用空间，同时控制长行。
- [课程与内容](../frontend/src/LocalContent.tsx) 纵向铺开四组任务，课程统一写“继续学习”，草稿和课程共用专区筛选。保留已有操作和筛选语义。用常驻页签定位任务，下拉菜单仅收纳筛选及次要操作。
- 复用 [工作台](../frontend/src/Workspace.tsx)、[知识点页](../frontend/src/NodeStudy.tsx)、[ActionMenu](../frontend/src/ActionMenu.tsx)、原生折叠和现有浏览器测试。仅新增本阶段任务书以独立追溯。无需新组件库、表、路由、通用框架、搜索或新布局设置。优先使用已加载的可靠进度，未知时允许中性入口，禁止逐门请求或混用不同练习目录的进度。若确需扩展现有课程列表契约，同步相关测试、生成文件和架构说明。

## 二、批准范围与可观察验收条件

**A 阅读空间。** 在当前主栏内居中，标题、简介、操作、教材与笔记、正文共用对齐边界。初始、收任一栏、收两栏的阅读区域上限建议分别为 760、920、1080 CSS 像素，随可用宽度收缩。宽屏收栏后正文和代码块实际增宽，控制中文行长。项目读码和参考资源尽量与教材标签同排，空间不足自然换行，保留展开预览与引用。核对普通课程指导和笔记，保留编辑器、Diff 可用宽度。折叠过渡不丢失阅读位置，遵循减少动效偏好。

**B 任务切换。** 默认展示“我的课程”，同级为“编课草稿”“学习专区”“数据备份”。展示适用数量，课程与草稿共用当前专区或全部专区的下拉筛选，草稿可按发布状态筛选。保留新建阅读课、导入内容、示例课预览和新建专区。空列表给出可操作指引，草稿保存返回、导入、重试及错误反馈可见。保留备份确认与复制恢复命令，按需展开说明。

**C 列表与行动。** 紧凑行和轻分隔线突出标题、类型与所属专区。按可信进度显示“开始学习”“继续学习”“复习课程”，未知时“进入课程”。复习不清进度。草稿突出“继续编课”，区分已发布课程与源草稿。版本、来源、另存、打开关联已发布课及移除等次要操作按适用性收进详情或更多菜单。保留内置课程保护和危险操作二次确认、取消与焦点返回。

**D 导航与回归。** 管理页左栏保留主导航、导师设置，提供精简的最近学习信息和返回入口，隐藏无关章节、项目选择和编辑提示。回到原学习位置恢复上下文及折叠状态，不丢失未保存内容。知识点、图谱、无课程等入口均有合理退路。

## 三、验证与交接

1. 以生产构建和隔离库记录桌面 1280、1440 及宽屏、Edge 原生 125% 下左右栏四种组合的实际正文宽度和截图。覆盖 Pi SDK 教材、笔记、普通课程、长代码表格、快捷键、焦点、减少动效、无页面横向溢出。
2. 验证四页签及键盘切换、筛选、空态、同名课程与草稿、已完成 5/5、未知进度、编课返回、导入、移除取消、失败重试、备份与学习位置往返。更新依赖旧文案或旧页面结构的现有回归，保留原业务断言。
3. 遵守 [AGENTS.md](../AGENTS.md) 离线与端口约定。构建、契约、Node、离线评测、pytest 后严格串行 Edge。交付提交、实际命令、截图、宽度对照、风险与未测项，独立复验后由用户签核。本阶段不打标签、不发布、不替换日常服务。

## 四、执行结果

执行使用 `frontend-design`（`~/.codex/skills/frontend-design/SKILL.md`），按 D-06 保留暖纸白、深青绿、现有字体和焦点样式。

- **A**：知识点标题、简介、教材与笔记和阅读正文共用居中边界。项目读码与参考资源在空间足够时紧随页签。普通课程指导保留 P23 既有的宽白卡，并在收栏时放宽。栏位切换只重排一次，阅读区用 120 ms 淡入反馈，减少动效模式下关闭该反馈。
- **B/C**：四个任务页签支持方向键、Home 和 End。课程与草稿共用当前／全部专区筛选，草稿另有发布状态筛选。课程从已有、版本吻合且与打开该课相同练习目录的快照计算状态，未知显示「进入课程」。保留草稿与发布课程的关联入口、更多菜单和危险操作确认。
- **D**：管理页侧栏保留主导航、导师设置和原收栏操作，按进入时的学习路由返回。收栏时从顶栏进入仍可返回。章节、知识点笔记页签和图谱选择随往返恢复。

类型与调用链为 `Workspace` 的 `PackInfo → CourseView`（课程/版本/练习目录匹配）→ `LocalContent.courseProgress` → 课程行动和进度文案。管理页签与筛选是本页状态。返回入口复用 `HashRoute` 与既有侧栏状态；没有新增 API、数据表或运行依赖。

### Pi SDK 教材宽度

同一 Pi SDK 内置教材，按「双栏展开 / 收目录 / 收导师 / 双栏收起」顺序记录 CSS 像素。原生缩放列用 Edge 真实 125%。代码块与正文同宽，阅读列居中，小窗按可用空间缩小。对照来自 P32 签核候选包内与 v1.1.0 同源的静态构建和 P33 生产构建，日志和截图留在 `test-results/p33/`。

| 桌面条件 | v1.1.0 | P33 |
|---|---|---|
| 1280px | 630 / 630 / 630 / 630 | 685 / 902 / 920 / 1080 |
| 1440px | 630 / 630 / 630 / 630 | 760 / 920 / 920 / 1080 |
| 1920px | 630 / 630 / 630 / 630 | 760 / 920 / 920 / 1080 |
| 1280px 窗口，原生 125% | 422 / 630 / 630 / 630 | 422 / 639 / 723 / 940 |

### 执行者验证与交接

阅读列提交 `d953fd9`、课程管理与剩余交互提交 `db3f9af` 均已推送 `origin/main`。最终构建入口脚本为 `index-Dw-51xaq.js`。暂存差异已扫查本机路径和凭据。测试使用隔离库、随机本机端口和本机模型桩，Edge 套件在 pytest 完成后串行运行。

| 验证 | 命令与结果 | 本机记录（`test-results/p33/`） |
|---|---|---|
| 构建与契约 | `pnpm.cmd build` 通过。运行 `backend/.venv/Scripts/python.exe scripts/export_api.py` 与 `pnpm.cmd --filter devlearn-web exec openapi-typescript openapi.json -o src/schema.d.ts --check`，契约无差异。 | `build.log`、`contract.log` |
| 单元与评测 | 按[标准矩阵](ARCHITECTURE.md#62-标准离线测试与评测矩阵)运行 `node --test` 的八个测试文件，55 通过。`node test/eval/run_eval.mjs --offline` 16/16 通过。 | `node.log`、`eval.log` |
| 后端 | `backend/.venv/Scripts/python.exe -m pytest -p no:cacheprovider test --ignore=test/test_launcher.py -q -rs`，142 通过，2 个显式真实模型用例跳过。 | `pytest.log` |
| P33 与受影响回归 | 最终生产构建运行 `node test/author_browser.mjs frontend/dist` 加 `--p33`、`--p23`、`--workbench-visual`、`--p28`，以及 `node test/course_browser.mjs frontend/dist`，均通过。普通课程在 1440px、双栏展开时，指导卡和读码操作卡内宽同为 838px。 | `p33-final.log`、`p23-final.log`、`workbench-visual-final.log`、`p28-final.log`、`course-final.log` |
| 已完成的关联回归 | 此阶段前一构建另外通过 `--p21-c --desktop`、`--p21-d`、`--p22`、`--p26`、`--p27`、`--p30`、`--p31`、`--p32`、`--assistant`、`--visual`。 | 同名日志 |

定向验收确认 Mini Agent 的 0/5、部分完成、5/5 和未缓存课程分别显示「开始学习」「继续学习」「复习课程」和「进入课程」。复习保持 5/5，切换列表筛选不会逐门请求进度。键盘切换页签、发布状态筛选、取消移除后焦点返回、草稿读取 503 后重试通过。管理页切换专区后可以返回原课程的未保存代码，收栏时可从顶栏进入并返回。知识点笔记页签和图谱路由也完成往返验证。

同一生产构建补跑 `node test/author_browser.mjs frontend/dist --p33`。长教材测试把长代码块置于正文中段，分别在减少动效及正常动效设置下收栏，同一代码块始终在视口内。实测减少动效时没有播放，正常时只对阅读区透明度做 120 ms 动画。浏览器原生横向滚动仍可查看长代码，页面无横向溢出。见 `reading-anchor.log` 和 `reading-anchor/reading-wide-content.png`。

截图包括 `before/1440-both-closed.png`、`p33-final/1440-both-closed.png`、`p33-final/native125-both-closed.png`、`p33-final/reading-notes-1920.png`、`p33-final/courses-1440.png`、`p33-final/drafts-1440.png`、`p33-final/catalog-recent-study.png`。前后测量原始数据为 `before/reading-widths.json` 和 `p33-final/reading-widths.json`。

课程列表使用当前窗口已加载的课内进度，其他窗口的进度更新须等相应课内快照刷新。常规回归跳过 `test/test_launcher.py`、`test/browser.mjs` 和 `test/launcher_browser.mjs`，未对日常 8765、移动端或真实外部模型做专项验证。v1.1.0 发布保持现状，等待独立复验与用户签核。

## 五、独立复验与签核建议（2026-12-20）

复核 `d953fd9`、`db3f9af` 至交付提交 `2974850`，对应 [GitHub CI](https://github.com/byless91/DevLearn/actions/runs/50578230887) 通过。建议签核 A–D。未发现阻塞问题，未新增运行依赖、后端接口或逐门进度请求。

- **独立构建与测试**。以 `test-results/p33-verify/` 为输出目录，分别运行 Worker 的 `tsc -p agent --outDir`、前端的 `tsc --noEmit` 和 `vite build --outDir`，3 个 Worker、12 个前端产物与交付构建逐字节相同。内存比对 `scripts/export_api.py` 输出及 `openapi-typescript --check` 通过。重跑第四节的 Node、离线评测、pytest 矩阵，分别通过 55、16、142 项，跳过 2 个真实模型用例。保留分包大小和 TestClient 弃用警告。
- **桌面回归**。使用独立构建、隔离库与随机端口，依次运行 `node test/author_browser.mjs test-results/p33-verify/web` 的 `--p33`、`--p23`、`--p28`、`--workbench-visual`、`--p26`、`--p30`、`--p32` 及 `node test/course_browser.mjs test-results/p33-verify/web`，八组均通过。核对课程与草稿分列、筛选、已完成复习、取消与焦点恢复、失败重试、草稿及学习位置往返。
- **实测对照**。16 组收栏测量与第四节一致，阅读区居中，页面无横向溢出。另用 1700 × 828 窗口打开两版 Pi SDK 教材，旧版始终宽 630 px，新版双栏展开、收一栏、收双栏、恢复分别为 760、920、1080、760 px。双栏收起时代码块宽 1080 px，普通段落限宽 975 px。四个管理页签切换后可返回原知识点。证据见独立输出目录中的 `screens/p33/reading-widths.json`、`comparison/observations.json` 及同目录截图。

跨窗口进度刷新限制与第四节所列未测项仍适用。未替换日常实例，未打标签或发布维护版本。

## 六、用户批准的补充修订（2026-12-20）

用户在第五节复验后反馈 Mini Agent 指导页两侧留白偏大、章节完成不能撤销、图谱自动计入已学，明确批准以下五项。以 `a338200` 为本次起点，原 A–D 保留，待合并复验后再签核。AI 知识点自检列为后续候选，本次不开发。继续使用第二节所述桌面风格与既有前端技能。

| 项目 | 可观察验收条件 |
|---|---|
| 1. 课程指导宽度 | 标题、操作、白卡对齐。可用空间允许时侧边留白约 24–32 px，双栏展开、收一栏、双收的宽度上限分别建议 1000–1040、1120、1200 px。长段落控制在约 60–65 个汉字，代码和表格可用全宽。保留知识点布局与编辑、对比能力。 |
| 2. 分级提示 | 初始为可用键盘展开的一行，显示查看数。展开不提前揭示答案，仍可逐级查看，折回保留本章已查看数。 |
| 3. 取消章节完成 | 章末可从已完成显式取消至学习中并再次完成。只改当前练习目录、课程版本及章节。进度条、课程入口和关联证据同步，刷新后保持。保留其他章节、练习代码、测试、笔记、导师会话和个人已学。 |
| 4. 个人已学 | 所有关联章节完成也可手动标记或取消。保留原有手动记录，既往课程达成仅作学习证据，不写为手动状态。旧版自动点亮的节点可能从已学转为已接触，需在使用说明中解释。 |
| 5. 三种图谱状态 | 手动标记优先计入已学。其余节点有至少一个已完成关联章节为已接触，以低饱和外环区分，剩余为尚未学习。三项不重叠，总数等于节点数。图例、画布、列表、详情和知识点页一致，保留标签、笔记与选中态。 |

**范围与取舍**。本次更新 [P18](P18_TASKS.md)、[P19](P19_TASKS.md) 的自动已学口径，不改变历史签核。优先在现有 `LessonPane`、`Workspace`、`style.css`、`Graph`、`NodeStudy` 内复用布局、折叠与聚合数据。沿用 `main.py`、`storage.py` 中的进度接口及存储，兼容旧请求，按需同步 `knowledge.py`、`knowledge_notes.py`、契约、文档及既有测试。不引入新表、运行依赖、额外布局开关或逐节点请求。

**复验重点**。沿用第三节离线矩阵，增加与反馈相近的宽屏三栏实测，检查中文、长代码、键盘与原生 125%。覆盖 5/5 → 4/5 → 5/5、同一节点关联多章和多个练习目录、无关联节点、全章完成后取消手动已学、版本冲突、保存失败重试与切换后迟到响应。另一有效目录仍有完成记录时保留相应接触证据。继续隔离日常服务，不发布。

## 七、补充修订交付

**状态为已交付待复验**。产品与回归提交 `d2d797f`。使用 `frontend-design`（`~/.codex/skills/frontend-design/SKILL.md`）沿用 D-06 的暖纸白、深青和键盘焦点。正式路径 `frontend/dist` 的入口脚本为 `index-_Ls0vBuw.js`。

- 课程指导白卡、标题和操作区沿同一外框对齐。1280 与 1440 px 桌面三栏的两侧留白实测约 26、29 px。1920 px 桌面依次得到 1040、1120、1200 px 的内容上限，文本限 65 字符宽，代码区域分别为 996、1076、1156 px。原生 125% 的有效视口宽 1000 CSS px，保留 24 px 两侧留白。知识点宽度、编辑与 Diff 走各自原有布局。
- 分级提示默认合起，显示本次查看数。Enter 或 Space 开合时保留已查看层级，编辑区快捷提示会定位到折叠标题，学习者逐级自行查看。
- `LessonPane → Workspace → POST /api/progress → History.set_progress` 按当前课程版本、练习目录和章节保存。OpenAPI `ProgressUpdate.completed` 省略时兼容旧调用，`ProgressResult.status` 返回实际状态。保存后刷新图谱和打开的知识点证据，迟到读取以同一范围的新写入为准，正在编辑的笔记不重新挂载。验证了 5/5 → 4/5 → 5/5、保存失败重试、旧版本拒绝、另一目录独立、课内和课程列表一致，以及已有导师历史保留。
- `GraphView.masteredNodeIds` 与 `NodeStudyView.mastered` 继续使用原有手动记录。两处复用 `LessonLink.completed`，按当前有效版本和目录汇总。任一关联章节完成即可计为已接触，手动已学优先，取消手动标记后即时回落。复验截图的 22 个节点分为已学 1、已接触 9、尚未学习 12。沿用 SQLite 与批量读取，无新表或运行依赖。

| 验证 | 实际命令和结果 |
|---|---|
| 构建与契约 | `pnpm.cmd build`、`backend/.venv/Scripts/python.exe scripts/export_api.py`、`pnpm.cmd --filter devlearn-web exec openapi-typescript openapi.json -o src/schema.d.ts --check` 通过。 |
| 离线单测 | 按[标准矩阵](ARCHITECTURE.md#62-标准离线测试与评测矩阵)运行 `node --test` 的八个文件，55 项通过。 `node test/eval/run_eval.mjs --offline` 16/16 通过。 |
| 后端 | `backend/.venv/Scripts/python.exe -m pytest -p no:cacheprovider test --ignore=test/test_launcher.py -q -rs`，142 通过，2 个显式在线测试跳过。 |
| 隔离 Edge | 串行运行 `node test/author_browser.mjs frontend/dist` 的 `--p33-supplement`、`--workbench-visual`、`--p19-d`、`--p28`、`--p33`、`--p23`、`--p26`、`--p30`、`--p22`、`--p27`、`--p21-d`、`--p21-c --desktop`、`--assistant`、`--visual`，及 `node test/course_browser.mjs frontend/dist`。15 组均有通过记录。编课助手首轮等待放弃对话框超时，补充未保存状态和键盘焦点的就绪检查后连续两次通过，保留原对话框与草稿清理断言。 |

原始日志位于 `test-results/p33-supplement/`。最终构建及浏览器日志位于其 `final/`，首轮退出状态见 `edge-status.log`，编课助手复跑见 `assistant-rerun.log` 与 `assistant-confirm.log`。 `final/p33-supplement/` 下包含 `guide-widths.json`、`guide-1440.png`、`guide-native-125.png`、`hints-one.png`、`graph-statuses.png` 和 `node-exposed.png`。测试进程已退出，暂存差异通过隐私扫描。

保留已知 Vite 分包大小与 TestClient 弃用警告。另一个浏览器窗口的课程进度在重新加载课程快照后可见。固定 8765 的启动器和两份浏览器脚本、移动端专项与真实模型连接未运行。日常实例和已发布的 v1.1.0 保持原状。

## 八、补充修订独立复验（2026-12-20）

已核对 `d2d797f` 和交付记录 `8ed5a68`，[交付 CI](https://github.com/byless91/DevLearn/actions/runs/50604894363) 通过。建议将原 A–D 与五项补充一并签核。未新增运行依赖、数据表或逐节点请求。AI 知识点自检仍是后续候选。

- **布局对照**。使用 1700 × 828 CSS 像素窗口、相同左右栏宽和 Mini Agent 5/5 数据，在独立测试库分别打开修订前与交付构建。中栏同为 1034 px，白卡从 840 增至 970 px，左右留白各从 97 减至 32 px，正文和代码从 796 增至 926 px，无页面横向溢出。另核对了 1280、1440、1920、Edge 原生 125% 及键盘展开、逐级查看、折回计数和编辑区提示焦点。
- **状态互不覆盖**。关联章节全部完成时，Agent Loop 先显示已接触。手动标记后撤销第一章，进度从 5/5 降到 4/5，刷新仍保留个人已学。取消个人标记后显示已接触。反向验证全章完成时也可取消个人标记。保存失败重试、迟到回写保留笔记草稿、多目录证据及重启恢复均通过。
- **独立矩阵**。复用第五节构建和契约命令，Worker 3 项与前端 12 项产物逐字节一致。Node 55 项、离线评测 16 项、pytest 142 项通过，2 项真实模型用例跳过。使用独立生产构建依次运行 `--p33-supplement`、`--p19-d`、`--p33`、`--workbench-visual`、`--p28`、`--p23`、`--p26`、`--p30`、`course_browser.mjs` 及 `--assistant`，10 组通过。编课助手保留未保存对话框及放弃后清理草稿断言。

本机证据在 `test-results/p33r-verify/`，其中 `final/` 存放 Node 与离线评测日志，`audit/` 存放独立构建、pytest、浏览器日志、`screens/p33-supplement/` 和 `same-window/` 对照截图。沿用第七节的限制与未测范围。未替换日常服务或发布新版本。

## 九、用户签核（2026-12-20）

用户明确签核 P33，覆盖 A–D 与第六节五项补充修订，复验归档于 `06e0795`。手动已学与章节进度继续独立。转入 [P34 方案规划](P34_TASKS.md)，本次签核不涉及维护版本发布。
