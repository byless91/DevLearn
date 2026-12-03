# P13 AI 学习导师体验重构、连续会话与自动上下文压缩

**目标**　以“真正助力工程学习 + 视觉精致克制 + 零冗余堆砌”为原则，分两批将 AI 学习导师从早期演示骨架升级为完整的工程学习搭档：
1. **P13-A（UI 点缀、代码/测试自动感知与统一多轮会话）**：用极克制的视觉层次点缀导师侧栏消除单调空白；让导师默认“看见”学习者正在写的代码与最近测试结果；统一前后端与 Pi 的多轮对话归属（同课程跨章共用会话并显式标注 `step`，知识点微课与专区图谱各自独立），补齐完整多轮历史恢复与一键「新对话」重置；默认启用引导式教学并提供「分级引导 / 直接讲解」切换；
2. **P13-B（75% 阈值自动压缩、源头减重与全场景真实模型）**：直接复用 Pi SDK 原生阈值压缩能力（在上下文达到 **75%** 后于该轮回复结束自动压缩，不打断当前回答），动态注入外部项目读码彻底解决磁盘与 Token 膨胀，放开图谱自由提问与本机绑定目录只读 `Guided` 问答使用真实模型，并配极简后台自动清理与单行一键清空入口。

**状态**　**2026-12-03：`P13-A`（提交 `561d980`）与 `P13-B` 全部已通过独立验收、用户签核并提交推送**。阶段起始提交 `dde6b16`。

> **克制与工程护栏（遵循 D-01–D-08）**：
> - **零新增运行依赖**：前后端不新增任何 npm/Python 运行库或图标库；全部图标使用极简内联几何 SVG；自动压缩直接复用已锁定的 `@earendil-works/pi-coding-agent@1.6.0` 原生 `compaction` 能力；
> - **零新增源码文件**：全部改动收敛在现有模块中（不新建平行的会话管理大页面或重型子组件）；
> - **最小平滑迁移**：仅新增 1 张 3 列轻量表 `tutor_sessions(scope TEXT PRIMARY KEY, epoch INTEGER NOT NULL, updated_at TEXT NOT NULL)`（`PRAGMA user_version = 11`，向后兼容 v0–v10 自动迁移，不改动既有 `runs` / `progress` / `knowledge_notes` 表结构）；
> - **设计规范来源**：基于实机截图审计与已安装技能 `frontend-design`（`~/.gemini/config/skills/frontend-design/SKILL.md`）、参考图 [工作台参考](DevLearn-guide-V1.2/assets/workspace.jpg) 与有效决策 [D-06](DECISIONS.md#d-06全站统一浅色暖纸白与工程深青绿主题覆盖总指导书-91-深色默认)。

---

## 一、分批实施路线（2 个可独立批准、验收与提交的批次）

| 批次 | 主题 | 核心交付 | 依赖 / DB 迁移 | 新增代码文件 | 风险等级 |
|---|---|---|---|---|---|
| **P13-A** | 导师 UI 点缀、代码/测试感知、统一多轮会话与引导教学 | 导师栏徽章顶栏 + 状态药丸直达设置 + 微青欢迎卡 + 意图快捷卡 + 流式脉冲 + 代码复制 + 追问胶囊；无选区自动附带本步 TODO 代码与最近测试摘要；`question` 放宽至 1500 字；同课程跨章共享会话并标 `step` 分隔；知识点/图谱独立隔离；完整多轮 `/api/history` 恢复 + 一键「新对话」（`epoch + 1`）；引导/直讲切换与离线回复升级 | 零新依赖 / `user_version = 11`（1 张轻量 `tutor_sessions` 表） | **0** | 中 |
| **P13-B** | 75% 阈值自动压缩、源头减重与全场景真实模型 | 复用 Pi SDK 原生 `compaction`（75% 阈值触发、保留最近 25%、回复后静默压缩并推送轻提示与上下文占用率）；`projectContext` 改动态注入 `systemPrompt` 消除磁盘/Token 膨胀；图谱页开放自由输入与真实模型；本机绑定目录开放只读 `Guided` 真实模型；启动自动清理孤儿与过期归档 + 设置弹窗单行「清空全部对话缓存」 | 零新依赖 / 零额外迁移 | **0** | 中 |

---

## 二、各批次详细方案、涉及文件与取舍理由

### 批次 P13-A：UI 精致点缀、代码/测试自动感知与统一多轮会话

#### 1. 导师侧栏视觉点缀（消除单调空白，保持 D-06 克制美学）
- **[frontend/src/Tutor.tsx](../frontend/src/Tutor.tsx)**、**[frontend/src/TutorThread.tsx](../frontend/src/TutorThread.tsx)**、**[frontend/src/style.css](../frontend/src/style.css)**：
  - **徽章顶栏与状态药丸**：`AI 学习导师` 左侧增加 `26×26px` 浅青圆角微徽章（细线内联几何星芒/指南针 SVG）；右侧增加紧凑状态药丸（真实态显示翡翠绿微光点 + 模型简称；离线态显示暖灰点 + 点击直接打开「导师设置」弹窗）与极简「新对话」按钮；
  - **微青渐变欢迎上下文卡**：首屏「快速开始」升级为带极淡青绿顶饰渐变（`#f0fdfa → #ffffff`）的欢迎卡，清晰展示当前感知状态（如 `第 1 章 · 消息与单次调用 · 已感知 loop.py`）；
  - **意图区分的快捷问题卡**：3 个快捷提问按钮各配 `13px` 细线内联微图标（思路拆解 / 易错排查 / 代码走读）与右侧悬停微移箭头 `→`，打破灰框同质化；
  - **对话流呼吸感与高频小交互**：导师卡片配微徽章头像，流式生成中显示柔和三点脉冲（遵守 `prefers-reduced-motion`）；回复内代码块右上角提供一键「复制」按钮；最新一轮完成后底部给出 2 个轻追问胶囊（如 `再给一点提示`、`举个具体例子`）；
  - **同课程跨章 `step` 标识**：每条对话气泡标注轻巧的 `第 N 章` 徽标；当切章后承接上一章对话时，流内自动渲染柔和章节分隔线（如 `── 切至第 2 章 · Agent Loop ──`）。

#### 2. 让导师真正“看见”代码与测试，并升级教学引导
- **[frontend/src/Workspace.tsx](../frontend/src/Workspace.tsx)**、**[frontend/src/LessonPane.tsx](../frontend/src/LessonPane.tsx)**、**[frontend/src/Tutor.tsx](../frontend/src/Tutor.tsx)**：
  - 编码课未手动框选代码时，自动从当前编辑区提取围绕当前章 `TODO` 的上下文代码片段（严格裁剪 `≤ 2048` 字），并在输入舱上下文条清晰显示 `loop.py · 已自动附带本步代码`（支持点击 `×` 临时取消附带，手动框选时优先用选区）；
  - 若当前章节刚刚跑过免绑定页面测试，将精炼的测试摘要（通过/失败用例数 + 首条失败用例及期望/实际摘要）一并作为上下文传给导师；
  - 放宽 `Start.question` 上限由 `500` 至 `1500` 字（[backend/app/runs.py](../backend/app/runs.py)），方便学习者直接粘贴报错栈或代码片段提问。
- **[backend/app/tutor_settings.py](../backend/app/tutor_settings.py)**、**[agent/src/session.ts](../agent/src/session.ts)**、**[agent/src/index.ts](../agent/src/index.ts)**：
  - 将 `Preferences.skillEnabled` 默认值调整为 `True`（默认启用分级引导教学），并在输入舱提供轻量的教学风格选择（`分级引导` / `直接讲解`，映射到当轮 `teachingStyle: "guided" | "direct"`，不破坏既有设置持久化）；
  - 在 `buildTeachingPrompt` 中显式注入 `[当前步骤: 第 N 章 · 标题 (step)]` 与章节目标，提示词明确“聚焦当前章节，仅在衔接前置概念或学习者主动追问时引用此前章节”；
  - 升级离线演示模板（`index.ts`），使其在未配密钥时能结合当前章节提示/选区/最近失败测试摘要给出真正可读的引导回复，而非千篇一律复读一句目标。

#### 3. 统一前后端与 Pi 的会话归属、完整多轮历史与「新对话」
- **[backend/app/storage.py](../backend/app/storage.py)**、**[backend/app/contracts.py](../backend/app/contracts.py)**、**[backend/app/runs.py](../backend/app/runs.py)**、**[backend/app/main.py](../backend/app/main.py)**：
  - 统一四类场景规范 `SessionScope`：
    - 课程学习：`course:{project}:{packVersion}:{workspace}`（同课程跨章共用，每轮带 `step` 标识）；
    - 知识点微课：`node:{packId}:{nodeId}`；
    - 专区图谱：`graph:{packId}`；
    - 编课助手：`author:{draftId}`（保持内存无状态）。
  - 新增轻量表 `tutor_sessions(scope TEXT PRIMARY KEY, epoch INTEGER NOT NULL, updated_at TEXT NOT NULL)`（`PRAGMA user_version = 11`），并为 `State` 增量添加可选 `question: str | None = None`、`sessionEpoch: int | None = None`（同步导出 `openapi.json` & `schema.d.ts`）；
  - 扩展 `GET /api/history`：兼容旧参数的同时支持按规范 `scope` 返回当前 `epoch` 下最近 20 轮完整问答列表（`turns: list[State]`，保留 `last` 与 `progress` 向后兼容旧测试），覆盖课程、知识点微课与图谱三大场景；
  - 新增 `POST /api/sessions/reset`：仅递增当前 `scope` 的 `epoch`（前端刷新为全新欢迎态，后端开启全新 Pi 会话目录，不影响其他场景）；前端输入框草稿同步按 `scope` 隔离，单会话前端内存封顶 40 轮。

---

### 批次 P13-B：75% 阈值自动压缩、源头减重与全场景真实模型

#### 1. 复用 Pi SDK 原生阈值自动压缩（75% 黄金阈值）
- **[agent/src/session.ts](../agent/src/session.ts)**、**[agent/src/index.ts](../agent/src/index.ts)**、**[backend/app/contracts.py](../backend/app/contracts.py)**、**[backend/app/runs.py](../backend/app/runs.py)**、**[frontend/src/Tutor.tsx](../frontend/src/Tutor.tsx)**：
  - 在 `createTeachingSession` 的 `SettingsManager.inMemory(...)` 中启用并校准 Pi 原生 `compaction`：
    - `enabled: true`
    - `reserveTokens: Math.round(contextWindow * 0.25)`（在 `32768` 窗口下为 `8192`，即**使用率超过 75%（24,576 tokens）后自动在当轮回复结束后触发压缩**，留足 8K 缓冲防止下一轮撞墙溢出并保持 Flash 模型注意力质量）
    - `keepRecentTokens: Math.round(contextWindow * 0.25)`（压缩时保留最近 ~25% 原始对话，早期轮次浓缩成结构化学习摘要）
  - 监听 Pi `auto_compaction_start` / `auto_compaction_end` 并读取 `session.getContextUsage()`，通过既有 SSE 事件流透出上下文占用百分比与轻提示（如 `已自动压缩早期对话，释放上下文空间`）；
  - 导师顶栏显示克制的上下文占用徽标（例如 `28%`，达到 `≥ 70%` 转为暖琥珀提示；悬停显示已用/总 tokens）。

#### 2. 源头减重与极简自动存储管理（不做重型后台页）
- **[agent/src/session.ts](../agent/src/session.ts)**：
  - 将外部仓库源码（`projectContext`）从每轮落盘的用户消息体移出，改为在 `before_agent_start` 钩子中**动态拼入当轮 `systemPrompt`**（保留 `<external_project_context>` XML 不可信数据边界）。既避免几十 KB 源码反复写入 `.jsonl`（磁盘与 Token 占用直降 ~80%–90%），又在用户切换/解绑外部仓库时瞬间消除旧源码残留。
- **[backend/app/storage.py](../backend/app/storage.py)**、**[backend/app/runs.py](../backend/app/runs.py)**、**[frontend/src/TutorSettingsDialog.tsx](../frontend/src/TutorSettingsDialog.tsx)**：
  - 服务启动与删除课程/专区时，静默清理已删除内容的孤儿 Pi 会话目录以及超过 30 天未活跃的已归档旧 `epoch` 文件；
  - 在现有 [TutorSettingsDialog.tsx](../frontend/src/TutorSettingsDialog.tsx) 底部仅增加一行紧凑的「清空全部导师对话缓存」按钮（配二次确认，明确说明不影响学习进度、代码草稿与个人笔记），不新建独立管理页面或复杂文件列表。

#### 3. 全场景真实模型打通与安全边界清晰化
- **[backend/app/runs.py](../backend/app/runs.py)**、**[frontend/src/Tutor.tsx](../frontend/src/Tutor.tsx)**、**[frontend/src/TutorThread.tsx](../frontend/src/TutorThread.tsx)**：
  - **知识图谱页开放自由问答 + 真实模型**：保留原有「点击关系一键解释」快捷按钮，同时放开底部输入舱与模式切换（只读零工具边界，会话按 `graph:{packId}` 隔离，附带当前选中节点与邻接关系上下文）；
  - **本机绑定目录开放只读 `Guided` 真实模型**（用户已确认允许）：在 `binding` 下选择 `Guided · 分级引导` 时允许切换 `DoCode` 真实模型（仅发送选区/本步代码片段，零写盘工具）；`Assist · 修改提案` 仍严格走本地 Diff 预览与显式确认提交，无密钥时一律安全回落离线演示；
  - 清理「获取本步反馈」复选框的心智歧义：保留协议字段兼容 P0/P1 工具审批测试，常规学习界面收敛文案为清晰的「测试审批工具（演练）」或收进次级选项，避免普通学习者误解。

---

## 三、主要风险与缓解措施

1. **Pi 自动压缩耗时与超时边界**：
   - *风险*：回复完成后自动压缩可能额外耗时 2–6 秒，若被前端卡在“执行中”会让用户觉得回复卡住。
   - *缓解*：先推完当轮文本流并显示轻状态「正在自动压缩早期上下文…」，压缩失败（如网络抖动）仅记录状态不让已完成的本轮回答失败；150s 总超时完全足够。
2. **既有测试向后兼容**：
   - *风险*：`test/test_runs.py`、`test/test_workspaces.py`、`test/author_browser.mjs`、`test/course_browser.mjs` 中存在对 `/api/history` 返回 `last`、本机工作区拒绝 `real`、图谱只允许 `simulated`、`skillEnabled` 默认值及「获取本步反馈」复选框的既有断言。
   - *缓解*：`/api/history` 保持返回 `{ last, progress, turns }` 向上兼容；对产品边界主动升级的项（本机只读 `Guided` 允许 `real`、图谱自由提问、默认启用引导）同步更新对应单测与 E2E，并明确区分“边界升级”与“回归保护”。
3. **本机目录代码外发透明性**：
   - *风险*：用户绑定本机目录后误以为所有内容都留在本地。
   - *缓解*：在输入舱上下文条清晰标明 `本机文件 · 将发送选区/当前片段至 DoCode`（离线模式标 `仅本机离线`），无密钥默认始终是 `simulated`（严守 D-05）。
4. **独立编辑保护**：全程不触碰用户本地未提交的 `docs/DevLearn-guide-V1.2/MASTER_GUIDE.md`。

---

## 四、可观察的验收条件（按批次独立验收）

### 通用硬门禁
- `scripts/export_api.py` + `openapi-typescript --check`、`tsc -p frontend/tsconfig.json --noEmit`、`pnpm --filter devlearn-web build` 与 `agent` TypeScript 编译均通过；
- P9-D CSS Token 审计 0 违规；全量离线 `pytest`、Node 单测（含 `session` / `teaching-settings` / `dev-proxy`）与隔离端口全套 Edge 回归退出 `0`；
- 人工审计桌面 `1440×900` 与移动 `390×844` 截图，确认导师侧栏视觉精致有层次、零溢出、中文排版清晰。

### 批次专项验收条件
- **P13-A**：
  1. 导师侧栏具备徽章顶栏、状态药丸（未配密钥时点击直达「导师设置」）、微青渐变欢迎上下文卡、带微图标与箭头的快捷提问卡、流式三点脉冲、代码块一键复制与追问胶囊；
  2. 编码课未手动框选时输入舱显示「已自动附带本步代码」（可点 `×` 取消），直接发问时后端确实收到当前 TODO 代码片段与最近测试摘要；`question` 支持最多 1500 字；
  3. 同课程第 1 章提问后切到第 2 章，连续聊天流保留并带 `第 1 章` / `第 2 章` 徽标与切章分隔线；刷新页面后课程、知识点微课与图谱页均完整恢复多轮问答（含用户问题与导师回复）；点击「新对话」仅清空当前场景，切回其他场景记录完好；
  4. `PRAGMA user_version == 11` 自动平滑升级，旧数据库启动零报错。
- **P13-B**：
  1. 单元测试实证 Pi `compaction` 配置在 `> 75%`（`reserveTokens = 8192` / `32768`）时于回复后自动触发压缩，保留最近 ~25% 对话并推送压缩状态与上下文占用百分比；
  2. `projectContext` 动态注入 `systemPrompt` 而不写入 `.jsonl` 会话记录（实测连续 3 轮对话 `.jsonl` 体积不含重复项目源码）；启动自动清理孤儿会话；设置弹窗支持一键「清空全部对话缓存」且不影响进度、代码与笔记；
  3. 图谱页可自由输入并切换真实模型提问；本机绑定目录在只读 `Guided` 模式下允许发起真实模型请求（`Assist` 修改仍严格经 Diff 预览与显式确认）。

---

## 五、P13-A 独立验收记录（待用户签核）

- **实施子代理**：`devlearn-p13-executor`（首轮改造 + 接力收尾），**验收官独立复核结论**：**建议签核通过 `P13-A`**（待用户最终签核并授权 `git commit` / `git push`）。
- **护栏核验**：0 新增运行依赖；0 新增源码文件；0 `P13-B` 越界改动；用户独立编辑 `docs/DevLearn-guide-V1.2/MASTER_GUIDE.md` 未触碰。
- **独立复核命令与结果**：
  - `backend\.venv\Scripts\python.exe scripts/export_api.py` + `pnpm --filter devlearn-web exec openapi-typescript openapi.json -o src/schema.d.ts --check`：退出 `0`；
  - `pnpm --filter devlearn-agent build` + `pnpm --filter devlearn-web exec tsc --noEmit` + `pnpm --filter devlearn-web build`：退出 `0`（`index-vyr8LwGW.js` / `index-DMFSXXhf.css` / `Editor-Blf36FGj.js`）；
  - P9-D CSS Token 审计（`frontend/src/style.css`、`frontend/src/author.css`）：`0` 违规；
  - `backend\.venv\Scripts\python.exe -m pytest test --ignore=test/test_launcher.py -q`：`82 passed, 2 skipped`；
  - `node --test test/session.test.mjs test/teaching-settings.test.mjs test/approval.test.mjs test/author-session.test.mjs`：`16/16 passed`；`node --test test/dev-proxy.test.mjs`：`1/1 passed`；
  - 隔离端口 Edge 回归（Edge `158.0.4370.45`）：`test/course_browser.mjs`、`test/author_browser.mjs --workbench-visual`（含 P13-A E2E 断言）、`--visual`、`--assistant` 全部退出 `0`；
  - 视觉实审：`test-results/p8/author/desktop-first-lesson.png`、`p13a-welcome-desktop.png`、`p13a-cross-chapter-desktop.png`、`p13a-tutor-mobile.png`（`1440×900` 与 `390×844` 零溢出、无截断）。
- **未验证项与说明**：
  - 因本机 `127.0.0.1:8765` 已被运行中服务占用，继续跳过固定 8765 端口测试（`test/test_launcher.py`、`test/browser.mjs`、`test/launcher_browser.mjs`）；
  - 全程未调用真实付费外网模型，真实模型链路经离线协议与单测覆盖；
  - **用户签核状态**：**2026-12-03 用户已签核通过 `P13-A`，批准提交推送并启动 `P13-B`**（交付提交 `561d980`，已推送至 `origin/main`）。

---

## 六、P13-B 独立验收与签核记录

- **实施子代理**：`devlearn-p13-executor`，**验收官独立复核结论**：**建议签核通过 `P13-B`**（待用户最终签核并授权 `git commit` / `git push`）。
- **护栏核验**：0 新增运行依赖；0 新增源码文件；0 额外数据库迁移（维持 `PRAGMA user_version = 11`）；用户独立编辑 `docs/DevLearn-guide-V1.2/MASTER_GUIDE.md` 未触碰。
- **Pi SDK 1.6.0 源码核验修正**：经实查 `@earendil-works/pi-coding-agent@1.6.0` 的 `agent-session.d.ts` 与 `agent-session.js`，1.6.0 实际发射的压缩事件名为 `compaction_start` / `compaction_end`（而非草稿估算的 `auto_compaction_start`），`agent/src/session.ts` 已按真实 SDK 事件名订阅，并在压缩完成后优先读取 `compaction_end.result.estimatedTokensAfter` 与 `session.getContextUsage()` 透出上下文占用率。
- **独立复核命令与结果**：
  - `backend\.venv\Scripts\python.exe scripts/export_api.py` + `pnpm --filter devlearn-web exec openapi-typescript openapi.json -o src/schema.d.ts --check`：退出 `0`；
  - `pnpm --filter devlearn-agent build` + `pnpm --filter devlearn-web exec tsc --noEmit` + `pnpm --filter devlearn-web build`：退出 `0`（最新产物 `index-D3Hh4XQL.js` / `index-oShRbi1z.css` / `Editor-CbA8oR4R.js`）；
  - P9-D CSS Token 审计（`frontend/src/style.css`、`frontend/src/author.css`）：`0` 违规；
  - `node --test test/session.test.mjs test/teaching-settings.test.mjs test/approval.test.mjs test/author-session.test.mjs test/dev-proxy.test.mjs`：`21/21 passed`（实证 75% 阈值 `shouldCompact`、压缩失败不毁已生成回答、`projectContext` 动态注入 `before_agent_start` 且连续 3 轮不写入 `.jsonl`）；
  - `backend\.venv\Scripts\python.exe -m pytest test --ignore=test/test_launcher.py -q`：`85 passed, 2 skipped`（含本机只读 `Guided` 真实模型、`Assist` 边界保护、图谱自由问答与真实模型、孤儿与 30 天过期旧 `epoch` 静默清理、`POST /api/sessions/clear` 与进度/笔记保留）；
  - 隔离端口 Edge 回归（Edge `158.0.4370.45`）：`test/course_browser.mjs`、`test/author_browser.mjs --workbench-visual`（含长代码块零外层横滚及导师侧栏可拖宽至 `>560px` 回归）、`--visual`、`--assistant` 全部退出 `0`；
  - 视觉实审：`test-results/p8/author/p13b-graph-tutor-desktop.png`、`p13b-graph-tutor-mobile.png`、`p13b-settings-clear-cache.png`、`desktop-first-lesson.png`（`1440×900` 与 `390×844` 零溢出）。
- **用户实机体验追加修复（2026-12-03）**：
  - 修复 `.tutor-thread` / `.tutor-turn` CSS Grid 缺少 `minmax(0, 1fr)` 导致长 `<pre>` 代码块撑宽整张卡片、引发外层横滚并裁切中文正文的问题（[style.css](../frontend/src/style.css)）；
  - 将右侧导师侧栏拖拽上限由固定 `440px` 升级为视口自适应 `rightMaxFor(viewportWidth, railWidth)`（`1440px` 屏可达 `748px`、`1920px` 屏可达 `760px`，同时保底留出中间内容区 `≥ 380px`，[Workspace.tsx](../frontend/src/Workspace.tsx)），并补齐 E2E 回归（[author_browser.mjs](../test/author_browser.mjs)）。
- **未验证项与说明**：
  - 因本机 `127.0.0.1:8765` 已被运行中服务占用，继续跳过固定 8765 端口测试（`test/test_launcher.py`、`test/browser.mjs`、`test/launcher_browser.mjs`）；
  - 全程未调用真实付费外网模型，75% 压缩与真实模型链路均经固定版本 Pi SDK 离线运行时与协议单测覆盖；
  - **用户签核状态**：**2026-12-03 用户已签核通过 `P13-B` 并批准提交推送**（`P13` 全部两批闭环完成）。
