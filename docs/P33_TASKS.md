# P33 阅读空间与课程管理

**已复验待用户签核**。基线为 main 的 `bb5a91c`。2026-12-19 用户反馈知识点侧栏收起后正文不变宽，课程与内容页操作指引不清、内容堆叠，随后明确回复“按照你建议的做”。批准桌面端 A–D，保留 [v1.1.0](P32_TASKS.md) 原发布，维护版本另行确认。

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
