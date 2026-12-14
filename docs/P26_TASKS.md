# P26 任务书：导师回复划词存摘记与知识点「教材 / 我的笔记」直达视图

- **状态**：`用户已签核`（2026-12-14 用户正式签核 P26）
- **起始提交**：`e5dd22d`
- **视觉参考与技能**：已通读 `frontend-design` 技能（`~/.gemini/config/skills/frontend-design/SKILL.md`），对照 [工作台参考](DevLearn-guide-V1.2/assets/workspace.jpg) 与 [D-06](DECISIONS.md#d-06全站统一浅色暖纸白与桌面端优先覆盖总指导书-91-深色默认)、[D-08](DECISIONS.md#d-08个人可维护单仓库克制增量与渐进式抽离)、[D-09](DECISIONS.md#d-09可分享教材与私人笔记双表隔离及个人备份边界p19p20) 编制方案。

---

## 1. 目标

解决导师笔记沉淀与回顾链路中的两处高频不便，全程**纯前端增量、零后端改动、零 SQLite 迁移、零新增依赖**：

1. **支持只存导师回答中的选中片段**：在右侧导师已完成回复内划选任意文字时弹出极简浮层「存为笔记」，只将选中内容追加进目标知识点私人笔记，同时保留原有卡片底部的「存为笔记」用于一键存整条。
2. **知识点页内「教材 / 我的笔记」顶栏切换与存后直达**：将原先沉在长篇教材最底部的「我的笔记」提升为知识点正文顶部的两页签视图（`教材` | `我的笔记`），点一下零滚动直达首屏查看与编辑；无论在知识点页、课程页还是图谱页存完笔记后，都在提示旁提供一键「查看笔记」直达目标知识点的 `我的笔记` 视图并滚至最新条目。

---

## 2. 范围与实施拆分

### 2.1 P26-A：导师回复内划词存摘记（前端）

- **对称划词交互（复用现有选区定位思路）**：
  - 在 [TutorThread.tsx](../frontend/src/TutorThread.tsx) 中，为每条已完成且非空的导师回答正文容器（`.tutor-response`）支持划词检测（仅在存在可用 `saveTargets` 且非输入控件/按钮内触发，最小 2 字、最大遵循笔记单次追加安全长度，按 `Escape`、点击外部或滚动时收起）。
  - 划选文字后在选区上方显示紧凑浮层 `.tutor-save-selection-popover`（复用暖纸白 + `#0f766e` 深青视觉体系，`onMouseDown={e => e.preventDefault()}` 防失焦清选区）：
    - 单一目标知识点时：显示 `存选中片段`（或 `存为笔记`），点击一次直接调用 `onSaveToNote(singleTarget, selectedText)`，成功后清除选区并给出状态反馈 + `查看笔记` 快捷入口；
    - 多个关联知识点时：点击展开同款紧凑知识点选择列表，点选目标即只追加所选片段。
  - **保留整条兜底**：卡片底部 `TutorReplyActions` 的原有 `存为笔记` 按钮保持不变，仍用于一键保存整条回答，两套入口语义清晰不冲突。
  - **异常与恢复**：若追加接口返回失败（如超过 32 KiB 笔记上限或网络失败），在原位显示中文错误提示，不静默吞错。

### 2.2 P26-B：知识点页「教材 / 我的笔记」顶栏切换与存后直达（前端）

- **顶栏分段切换（[NodeStudy.tsx](../frontend/src/NodeStudy.tsx)）**：
  - 在知识点阅读视图（非编辑态）正文卡顶部增加紧凑的两页签分段条（`role="tablist"`，与全站浅色深青胶囊/底栏风格一致）：
    - **`教材`**（默认激活）：展示当前知识点的 `ProjectResourcesPanel` 与 `<LessonReading>{node.markdown}</LessonReading>`；
    - **`我的笔记`**（当 `node.personal.markdown.trim()` 或 `node.personal.resources.length > 0` 时带轻量深青状态点，如 `我的笔记` + `●`）：首屏直接展示 `.node-study-personal`（含 `编辑笔记` 按钮、旧库提示、个人笔记正文及个人链接，支持划词「问导师」）；无内容时展示清晰空态引导（「还没有个人笔记，可在右侧导师回答中划选片段点击「存为笔记」，或直接点击「编辑笔记」记录。」）。
  - 切换知识点时默认回到 `教材` 页签（除非经由「查看笔记」直达触发）。
  - 编辑笔记结束后自动停留在 `我的笔记` 页签，编辑教材结束后停留在 `教材` 页签。
- **存笔记后一键「查看笔记」直达联动（[Workspace.tsx](../frontend/src/Workspace.tsx)、[Tutor.tsx](../frontend/src/Tutor.tsx)、[TutorThread.tsx](../frontend/src/TutorThread.tsx)、[NodeStudy.tsx](../frontend/src/NodeStudy.tsx)）**：
  - `TutorProps` / `TutorThreadProps` / `TutorReplyActions` 新增可选回调 `onOpenNoteTarget?: (target: SaveNoteTarget) => void`；
  - 无论是划词存摘记还是整条存笔记，只要保存成功，在 `✓ 已存笔记` / `✓ 已存入「{title}」` 旁呈现轻量 `查看笔记` 按钮（同时保留清晰可访问名称）；
  - 点击 `查看笔记`：
    - 若当前已在目标知识点页：立即切至 `我的笔记` 页签，并将 `.node-study-personal` 最新内容区域滚动至可视区并施以克制的一次轻高亮（遵守 `prefers-reduced-motion`）；
    - 若当前在课程章节页或图谱页：经由 `Workspace` 打开目标知识点页并直接切至其 `我的笔记` 页签（无需改动 `hashRoute.ts` 路由结构）。

---

## 3. 取舍与可维护性说明（遵循 D-08）

| 项 | 决策 | 为何不新建/为何复用 |
|---|---|---|
| 运行依赖与后端/DB | **零新增、零后端改动、零迁移** | 复用既有 `POST /api/knowledge/nodes/{packId}/{nodeId}/append` 与 `knowledge_notes` 表（D-09），单条摘记与整条回答共用同一落盘接口。 |
| 源码文件 | **零新增源码文件** | 划词存摘记直接落在 [TutorThread.tsx](../frontend/src/TutorThread.tsx)，两页签视图落在 [NodeStudy.tsx](../frontend/src/NodeStudy.tsx)，跳转联动落在 [Workspace.tsx](../frontend/src/Workspace.tsx) / [Tutor.tsx](../frontend/src/Tutor.tsx)，样式落在 [style.css](../frontend/src/style.css)。 |
| 路由结构 | **不扩展 Hash 路由** | `教材 / 我的笔记` 是知识点页内局部查看状态，用 `NodeStudyMain` 本地状态 + 来自 `Workspace` 的一次性打开信号即可，不增加 `hashRoute.ts` 解析与回归复杂度。 |
| 交互克制 | **不做弹窗二次编辑** | 划词浮层与底部按钮均保持 1 次点击完成沉淀，避免把高频摘记拖慢成多步模态框。 |

---

## 4. 涉及文件

- 前端：`frontend/src/TutorThread.tsx`、`frontend/src/Tutor.tsx`、`frontend/src/NodeStudy.tsx`、`frontend/src/Workspace.tsx`、`frontend/src/style.css`
- 测试：`test/author_browser.mjs`

---

## 5. 风险与防护

1. **选区跨回复卡片与按钮误触发**：若用户在导师栏跨多条消息或选中按钮/代码复制按钮文字，不应弹出摘记浮层。防护：限定 `range.commonAncestorContainer` 必须位于单条已完成回复的 `.tutor-response` 内且排除 `button, summary, details.tutor-meta`。
2. **既有浏览器 E2E 同步**：`test/author_browser.mjs` 中既有 2 处（节点页存笔记后校验 `.node-study-personal` 与并发编辑笔记）原先假设笔记平铺在教材下方，需同步更新为通过 `我的笔记` 页签或 `查看笔记` 按钮进入，并补充 P26 划词摘记与跨页直达断言。
3. **125% 缩放与 300 px 导师栏边界**：浮层定位须按 `.tutor-thread` / 卡片容器做左右边界夹紧（clamp），防止贴边裁剪或遮挡代码复制按钮。

---

## 6. 可观察验收条件

1. **导师回复划词存摘记（正常 / 多目标 / 取消 / 失败）**：
   - 在导师已完成回答中划选部分正文，上方弹出「存选中片段」浮层，点击后**仅将所选片段**（而非整条回答）追加到目标知识点笔记；
   - 按 `Escape` 或点击空白处浮层收起；多关联知识点页面下支持在浮层内选择目标知识点；超限或接口报错时显示原位中文错误提示。
2. **知识点页「教材 / 我的笔记」顶栏切换与存后直达**：
   - 打开知识点页顶部可见 `教材` / `我的笔记` 切换条，点击 `我的笔记` 无需向下滚动即在首屏看到个人笔记与 `编辑笔记`；空笔记时显示清晰引导；
   - 在课程页与知识点页保存笔记（摘记或整条）后，均可见 `查看笔记` 快捷按钮，点击后直接到达对应知识点的 `我的笔记` 页签并看到刚保存的内容。
3. **全量离线回归与视觉核对**：
   - `pnpm.cmd build`、OpenAPI `--check`、离线评测与 Node 单测、离线 `pytest` 及串行 Edge 浏览器回归（1440 px / 1280 px / 原生 125% 缩放截图核对）全部通过。

---

## 7. 实施交付与独立复核验收记录（2026-12-14）

### 7.1 交付摘要与 D-08 克制核查

- **基线核查**：纯前端 6 个既有文件改动（`TutorThread.tsx`、`Tutor.tsx`、`NodeStudy.tsx`、`Workspace.tsx`、`style.css`、`test/author_browser.mjs`），零新增运行依赖、零后端改动、零 SQLite 迁移（`v14`）、零新增源码文件、未改动 `hashRoute.ts`。独立代码复核中检出并顺手清理了 `NodeStudy.tsx` 侧栏回调中一处残留未使用局部变量的误入编辑，清理后重编译通过。
- **关键 TypeScript 调用链与涉及类型**：
  - 导师回复划词存摘记（P26-A）：`TutorThread.tsx`（`ExcerptSaveFeedback`、`ReplySelectionPopoverState`、`isInsideIgnoredReplySelection`）→ 仅在单条已完成回复 `.tutor-response[data-saveable-reply]` 内合法划选（`2–8000` 字，排除按钮/元信息区，300 px 导师栏自动夹紧定位）→ `.tutor-save-selection-popover`（单目标一键 `存选中片段`，多目标展开 `role="menu"` 目标菜单）→ `handleSaveExcerpt(runId, target, snippet)` → `onSaveToNote(target, cleaned)` → `TutorReplyActions` 原位显示 `✓ 已存摘记` / `✓ 已存摘记至「{title}」`（或 `role="alert"` 中文报错）与 `查看笔记` 跳转按钮；底部原整条 `存为笔记` 按钮保持完好并同样提供 `查看笔记`。
  - 知识点「教材 / 我的笔记」直达视图（P26-B）：`NodeStudy.tsx` 导出 `FocusNotesRequest = { packId: string; nodeId: string; tick: number }`，在阅读态顶栏增加 `role="tablist"`（`教材` | `我的笔记`，有笔记时亮深青圆点，支持 `ArrowLeft`/`ArrowRight`/`Home`/`End` 键盘切换与空态引导）；`Workspace.tsx` 新增 `focusNotesRequest` + `handleOpenNoteTarget(target: SaveNoteTarget)`（经 `Tutor.tsx` 透传至 `TutorThread.tsx`），实现同节点直切 `我的笔记` + 滚至最新条目与 650 ms 轻高光（遵守 `prefers-reduced-motion`），跨页（课程/图谱）经 `requestLeave` 打开目标知识点并直接落在 `我的笔记` 首屏，消费后自动清除一次性信号，常规切换知识点仍默认回 `教材`。

### 7.2 独立复核实际命令与结果（100% 离线）

| 验证项 | 实际命令 | 结果 |
|---|---|---|
| 生产构建 | `pnpm.cmd build`（`devlearn-agent` `tsc` + `devlearn-web` `tsc --noEmit && vite build`） | 通过（Exit 0） |
| OpenAPI 契约检查 | `pnpm.cmd --filter devlearn-web exec openapi-typescript openapi.json -o src/schema.d.ts --check` | 通过（Exit 0） |
| 离线教学评测 | `node test/eval/run_eval.mjs` | **14/14 PASS** |
| 全量 Node 单元测试 | `node --test test/eval/eval.test.mjs test/hash-route.test.mjs test/session.test.mjs test/teaching-settings.test.mjs test/approval.test.mjs test/author-session.test.mjs test/dev-proxy.test.mjs` | **46/46 PASS**（0 fail） |
| 全量离线后端测试 | `backend\.venv\Scripts\python.exe -m pytest test --ignore=test/test_launcher.py -q` | **130 passed, 2 skipped** |
| Edge 串行回归 `--p26` | `DEVLEARN_BROWSER_RESULT_DIR=test-results/p26-verify node test/author_browser.mjs frontend/dist --p26` | 通过（划词摘记、多目标选择、错误恢复、跨页直达、键盘切换、空态、1280 px 与 Edge 原生 125% 缩放） |
| Edge 串行回归 `--p19-a` | `DEVLEARN_BROWSER_RESULT_DIR=test-results/p26-verify node test/author_browser.mjs frontend/dist --p19-a` | 通过（含切至 `我的笔记` 页签后的双窗口并发编辑与冲突恢复） |
| Edge 串行回归 `--p23` | `DEVLEARN_BROWSER_RESULT_DIR=test-results/p26-verify node test/author_browser.mjs frontend/dist --p23` | 通过（P23/P25 项目与文档读码及正文引用预览条无回归） |
| Edge 串行回归 `--workbench-visual` | `DEVLEARN_BROWSER_RESULT_DIR=test-results/p26-verify node test/author_browser.mjs frontend/dist --workbench-visual` | 通过（含节点页 `查看笔记` 跳转与全站视觉回归 + `#pair=` 自动配对） |
| 隐私扫描 | 扫描全部工作区 diff 与 `docs/P26_TASKS.md` | `PRIVACY_SCAN_CLEAN` |

### 7.3 截图核对与未验证项

- **已核对截图**（留存本机 `test-results/p26-verify/`，不入库）：
  - `p26-reply-excerpt.png`（1440 px）：300 px 导师栏内划选部分回复弹出深青 `存选中片段 ▾` 与多目标菜单，左右夹紧无溢出，底部 `复制回答` / `存为笔记 ▾` 保持完整；
  - `p26-node-notes-tab.png`（1440 px）：从课程页点击 `查看笔记` 直达 `消息` 知识点的 `我的笔记 ●` 首屏（零滚动），仅含选中片段且带柔和深青高光；
  - `p26-native-125.png`（Edge 原生 125% 缩放）与 `p11b-node-study.png`：中文排版清晰、零横向溢出（注：点击切换瞬间截屏命中全站按钮 120 ms `border-color` 过渡帧，属正常平滑过渡效果，实际 DOM `aria-selected` 与内容区均准确切换）。
- **未验证项说明**：按 Windows 本机约定跳过 `test/test_launcher.py`、`test/browser.mjs`、`test/launcher_browser.mjs`（保留 `127.0.0.1:8765` 日常运行实例）。

### 7.4 独立复核验收建议

- **验收建议**：**通过（建议用户签核 P26）**。签核后将同步更新状态为 `用户已签核`（如无需修改核心决策则仅更新任务书与索引），通过暂存隐私扫描后提交推送至 `origin/main`。
- **用户签核**：**2026-12-14 用户正式签核 P26**，批准提交推送至 `origin/main`。
