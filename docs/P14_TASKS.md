# P14 伴读上下文统一、@ 精准引用、一键沉淀笔记与界面再瘦身

**目标**　以“增 3 减 5、零新依赖、低维护成本”为原则，借鉴同屏伴读侧栏的核心体验优势并剔除项目内历史冗余，分两批完成学习伴读闭环升级：
1. **P14-A（全场景瞬态上下文统一动态注入、教材正文感知 + 划词即问与三处界面减法）**：把微课正文、图谱邻接、自动代码、测试摘要与新增的课程教材正文统一迁出 `.jsonl` 改为动态 `systemPrompt` 注入；让阅读课与编程课导师真正“看见”当前章教材并支持划选正文一键问导师；同步精简阅读课多余的「编辑」Tab、隐藏学习界面的「审批工具演练」复选框，并收起编课「共享阅读材料」低频项。
2. **P14-B（`@` 精准引用学习资产、项目读码按需减重与回复一键存为笔记）**：在导师输入舱支持 `@`（或 `+ 引用`）精准挂载本课其他章节、专区知识点微课或已读码项目的单个文件；将外部「项目读码」由全仓 64 KB 默认灌入升级为轻量目录索引 + 按需 `@文件` 点读；在导师回复底部提供「复制全文」与「一键存为知识点笔记」，彻底打通「问懂 → 沉淀」闭环。

> **明确范围边界**：网页 URL 自动抓取不纳入 `P14` 实现范围（文末附录给出轻量现成工具评估备忘，供后续按需单议）。

**状态**　**2026-12-06：`P14-A`（`0214e81`）与 `P14-B` 均已由用户签核通过并提交推送至 `origin/main`，`P14` 全阶段收官**。阶段起始提交 `7847c39`。

> **工程护栏（遵循 D-01–D-08 与公开仓库安全基线 `7847c39`）**：
> - **零新增运行依赖**：前后端不引入任何新 npm/Python 运行库或图标库；
> - **零新增源码文件**：全部改动收敛在现有模块中；
> - **零数据库迁移**：保持 `PRAGMA user_version = 11` 不变（复用既有 `knowledge_notes`、`project_digests` 与 `tutor_sessions`）；
> - **脱敏与公开仓库约束**：新增文档与验收记录引用本地 Skill 或文件时一律使用 `~/.gemini/...` 或仓库相对路径，不写入带用户名的本机绝对路径；`project_file` 读码与引用严格复用 `backend/app/project_sources.py` 的敏感文件跳过规则（`.env` / 密钥证书 / `credentials.json` / `.npmrc` / `models.json` 等）；
> - **设计规范来源**：遵循已安装技能 `frontend-design`（`~/.gemini/config/skills/frontend-design/SKILL.md`）与 [D-06](DECISIONS.md#d-06全站统一浅色暖纸白与工程深青绿主题覆盖总指导书-91-深色默认)，通过 P9-D CSS Token 审计（0 违规）。

---

## 一、分批实施路线（增 3 减 5）

| 批次 | 主题 | 核心加法 | 同步减法 | 依赖 / DB 迁移 | 新增源码文件 | 风险等级 |
|---|---|---|---|---|---|---|
| **P14-A** | 上下文统一动态化、教材感知 + 划词即问与界面瘦身 | 课程正文动态感知（`≤3000` 字、可 `×` 取消）；教材/微课正文划词浮出「问导师」 | 全部瞬态上下文迁出 `.jsonl`；普通阅读课去掉冗余「编辑」Tab；学习界面移除「审批工具演练」复选框；编课「共享阅读材料」收进高级折叠 | 零新依赖 / 零迁移 | **0** | 中 |
| **P14-B** | `@` 精准引用、读码减重与一键存为笔记 | 输入舱 `@` / `+ 引用` 挂载章节、知识点、读码单文件（单轮 ≤3 项）；回复底栏「复制全文」+「存为知识点笔记」（自动刷新微课与图谱笔记标） | 外部「项目读码」默认改为轻量目录树 + 文件索引，告别每轮 64 KB 无差别全仓灌入（保留一键全量开关）；精简回复底部操作区不堆双层按钮 | 零新依赖 / 零迁移 | **0** | 中 |

---

## 二、各批次详细方案、涉及文件与取舍理由

### 批次 P14-A：瞬态上下文统一动态注入、教材正文感知 + 划词即问与界面减法

#### 1. 瞬态上下文统一收拢到 `before_agent_start` 动态 `systemPrompt`（减重 + 去重）
- **[agent/src/session.ts](../agent/src/session.ts)**、**[agent/src/index.ts](../agent/src/index.ts)**、**[backend/app/runs.py](../backend/app/runs.py)**：
  - 将 `nodeContext`（微课正文）、`graphContext`（图谱邻接表）、`codeContext`（自动提取的代码片段）、`testSummary`（最近页面测试摘要）以及新增的 `lessonContext`（当前章教材 Markdown 裁剪版 `≤ 3000` 字）**统一从 `buildTeachingPrompt` 的持久化用户消息体中移出**，通过 Pi `before_agent_start` 动态注入当轮 `systemPrompt`（均包裹在明确不可信数据 XML 标签 `<lesson_markdown_context>` / `<knowledge_node_context>` / `<knowledge_graph_context>` / `<current_code_context>` / `<recent_test_summary>` 中）；
  - 持久化进 `.jsonl` 的用户消息仅保留简短步骤标识、用户问题与用户主动框选的短选区，彻底消除多轮问答的重复上下文膨胀与切章/切节点残留。

#### 2. 课程教材正文自动感知与正文划词即问
- **[backend/app/runs.py](../backend/app/runs.py)**、**[frontend/src/Tutor.tsx](../frontend/src/Tutor.tsx)**、**[frontend/src/TutorThread.tsx](../frontend/src/TutorThread.tsx)**：
  - `Start` 新增可选开关 `includeLessonContext: bool = True`（同步更新 `openapi.json` & `schema.d.ts`）；当为课程问答且 `includeLessonContext` 为真时，后端直接读取 `course.steps[body.step]` 对应 Markdown 正文（智能裁剪 `≤ 3000` 字，纯只读数据）下发给 Agent；
  - 导师输入舱上下文条清晰标出 `已感知本章正文 ×`（点击 `×` 可本步临时取消附带；编码课中与自动代码片段保持紧凑协调展示）。
- **[frontend/src/LessonPane.tsx](../frontend/src/LessonPane.tsx)**、**[frontend/src/NodeStudy.tsx](../frontend/src/NodeStudy.tsx)**、**[frontend/src/Workspace.tsx](../frontend/src/Workspace.tsx)**、**[frontend/src/style.css](../frontend/src/style.css)**：
  - 在课程教材正文区与知识点微课阅读区，当用户鼠标划选 `2–1200` 字非空文本时，在选区附近显示极简浮层按钮 `问导师`；
  - 点击后把划选片段作为本轮引用选区传入右侧导师并聚焦输入框（不遮挡原文、不拦截 `Ctrl+C` 复制，按 `Esc` 或取消选区自动隐藏）。

#### 3. 三处精准界面减法（去历史冗余）
- **普通阅读课移除冗余「编辑」Tab**（[frontend/src/Workspace.tsx](../frontend/src/Workspace.tsx)、[frontend/src/LessonPane.tsx](../frontend/src/LessonPane.tsx)）：
  - 对非内置编程课且没有独立原稿/轨迹文件（即仅含自动生成目录摘要的普通自编阅读课），隐藏 `指导 / 编辑` 标签切换（正文与内联「对照原稿」均已可直接划词问导师）；
  - 对含独立轨迹/原稿文件的课程（如 `agent-trace` 的 `trace.txt` 或显式填写了共享原稿的课程），保留原稿查看入口，兼容既有轨迹课体验与测试。
- **学习界面移除「审批工具演练」复选框**（[frontend/src/Tutor.tsx](../frontend/src/Tutor.tsx)）：
  - 后端 `Start.exercise` 协议、审批链与 `test/test_controls.py` 全量保留，但从普通学习者可见的导师输入舱底栏彻底移除该 P0 遗留演练勾选框，释放空间并消除心智干扰（同步更新 `test/author_browser.mjs` 与 `test/browser.mjs` 中对应勾选步骤）。
- **编课「课程设置」收起低频「共享阅读材料」**（[frontend/src/Author.tsx](../frontend/src/Author.tsx)、[frontend/src/author.css](../frontend/src/author.css)）：
  - 当草稿尚未填写 `document.material` 时，将其收进「课程设置」抽屉底部的 `<details>`「高级：共享阅读材料（多章共用原稿时使用）」；若已有内容则默认展开兼容旧草稿。

---

### 批次 P14-B：`@` 精准引用学习资产、项目读码按需减重与回复一键存为笔记

#### 1. 导师输入舱 `@` 精准引用（章节 / 知识点 / 读码单文件）
- **[backend/app/contracts.py](../backend/app/contracts.py)**、**[backend/app/runs.py](../backend/app/runs.py)**、**[backend/app/project_sources.py](../backend/app/project_sources.py)**、**[agent/src/session.ts](../agent/src/session.ts)**：
  - 在 `Start` 中新增 `references: list[TutorReference] = Field(default_factory=list, max_length=3)`（`kind: Literal["chapter", "node", "project_file"]`，由后端按当前课程/专区/已同步读码缓存白名单解析内容，严禁客户端直接传任意路径或伪造内容，且 `project_file` 严格复用 `backend/app/project_sources.py` 的敏感文件跳过规则，防止密钥/凭据文件外发；全部引用汇总裁剪上限 `6000` 字，并经 `before_agent_start` 动态注入 `<referenced_context>` 不可信边界，不写入 `.jsonl`）；
  - 同步补充/复用前端列表源（当前课程章节列表、当前专区知识图谱节点列表、当前已同步 `ProjectDigest.files` 文件列表）。
- **[frontend/src/Tutor.tsx](../frontend/src/Tutor.tsx)**、**[frontend/src/TutorThread.tsx](../frontend/src/TutorThread.tsx)**、**[frontend/src/Workspace.tsx](../frontend/src/Workspace.tsx)**、**[frontend/src/style.css](../frontend/src/style.css)**：
  - 输入舱底栏提供紧凑的 `+ 引用` 按钮，同时在输入框键入 `@` 时自动唤起轻量候选面板（按「章节 / 知识点 / 项目文件」分组，支持关键词过滤与 `↑/↓/Enter/Esc` 键盘导航）；
  - 已选引用以紧凑芯片显示在上下文条中（最多 3 项，支持点 `×` 逐个移除），发送后可选择保持或按轮清空（默认发送后自动清空一次性引用，避免忘删导致后续轮次跑偏）。

#### 2. 「项目读码」按需减重（告别默认 64 KB 全仓灌入）
- **[backend/app/runs.py](../backend/app/runs.py)**、**[agent/src/session.ts](../agent/src/session.ts)**、**[frontend/src/ResourceLinks.tsx](../frontend/src/ResourceLinks.tsx)**、**[frontend/src/Tutor.tsx](../frontend/src/Tutor.tsx)**：
  - 当项目已同步读码且本轮未指定 `@project_file` 时，默认仅动态注入**项目元信息 + 目录树 + 核心文件清单索引**（轻量 ~1–2 KB），在提示词中告知导师可指引用户用 `@文件名` 展开具体源码；
  - 当用户通过 `@` 挂载具体文件，或在「项目读码」面板主动勾选「每轮附带全部核心源码摘要」（默认关闭）时，才注入完整文件内容。大幅节省 token、降低噪声并提升长对话续航。

#### 3. 导师回复底栏「复制全文 + 一键存为知识点笔记」
- **[backend/app/knowledge_notes.py](../backend/app/knowledge_notes.py)**：
  - 新增受 CSRF/Host/Origin 保护的轻量接口 `POST /api/knowledge/nodes/{pack_id}/{node_id}/append`：将指定 Markdown 片段以标准分隔标题（如 `### 导师要点（MM-DD HH:MM）`）安全追加到该知识点当前正文末尾（受现有 `MAX_DOC_BYTES = 32 KiB` 与空字符校验保护，超限时返回清晰 422 提示而非静默截断），返回更新后的 `NodeStudyView`。
- **[frontend/src/TutorThread.tsx](../frontend/src/TutorThread.tsx)**、**[frontend/src/Tutor.tsx](../frontend/src/Tutor.tsx)**、**[frontend/src/Workspace.tsx](../frontend/src/Workspace.tsx)**、**[frontend/src/style.css](../frontend/src/style.css)**：
  - 每条已完成导师回复底栏增加紧凑轻操作条：**「复制回答」**（复制完整 Markdown，瞬时 `已复制` 反馈）与 **「存为笔记」**（微课页一键追加当前节点并实时刷新正文；课程页/图谱页按当前关联或选中节点一键保存，多关联节点时弹出轻选择列表，保存后同步点亮图谱 `notedNodeIds` 徽标）；
  - 与原有追问胶囊整合为简洁单一底栏层次，保持视觉克制、零移动端溢出。

---

## 三、主要风险与缓解措施

1. **动态 `systemPrompt` 总长与 32K 窗口平衡**：
   - *风险*：教材正文（≤3000 字）+ `@` 引用（≤6000 字）+ 自动代码（≤2048 字）叠加时可能挤占回复空间。
   - *缓解*：后端统一对当轮额外动态上下文设硬总量预算（≤ 8000 字）并按优先级裁剪（用户显式 `@` 引用 > 手动选区/代码 > 当前章正文 > 轻量项目目录树）；且全部走动态 `systemPrompt` 不落盘 `.jsonl`，天然不造成多轮累积膨胀。
2. **既有测试对移除 UI 控件的断言**：
   - *风险*：`test/author_browser.mjs` 与 `test/browser.mjs` 存在针对「获取本步反馈」复选框的 UI 测试，以及既有 `test/session.test.mjs` 对 `nodeContext` 位于 `buildTeachingPrompt` 的断言。
   - *缓解*：后端 `exercise` 审批协议与 `test/test_controls.py` 100% 保留不弱化；按用户批准同步更新前端/Agent 对应测试，并新增动态注入 `.jsonl` 零膨胀实证测试。
3. **划词浮层误触与文本复制冲突**：
   - *风险*：用户在正文里划选文字只想 `Ctrl+C` 复制时，如果浮层抢焦点或挡住选区会非常烦人。
   - *缓解*：浮层纯绝对定位在选区上方偏移处、`onMouseDown={(e) => e.preventDefault()}` 不夺取焦点、不干扰 `Ctrl+C`，点击空白或 `Esc` 立即消失。
4. **独立编辑保护**：全程不触碰用户本地未提交的 `docs/DevLearn-guide-V1.2/MASTER_GUIDE.md`。

---

## 四、可观察的验收条件（按批次独立验收）

### 通用硬门禁
- `scripts/export_api.py` + `openapi-typescript --check`、`pnpm --filter devlearn-agent build`、`tsc --noEmit`、`pnpm --filter devlearn-web build` 均退出 `0`；
- P9-D CSS Token 审计（`style.css` & `author.css`）`0` 违规；
- 全量离线 `pytest`、Node 单测（`session` / `teaching-settings` / `approval` / `author-session` / `dev-proxy`）与隔离端口全套 Edge 回归退出 `0`；
- 人工复核桌面 `1440×900` 与移动 `390×844` 实机截图，零横向溢出、中文排版清晰。

### 批次专项验收条件
- **P14-A**：
  1. Node 单测实证 `nodeContext`、`graphContext`、`codeContext`、`lessonContext` 均经 `before_agent_start` 动态注入 `systemPrompt`，连续多轮对话的 Pi `.jsonl` 文件中**不含**重复教材/微课/图谱/代码正文；
  2. 阅读课与编程课发问时输入舱显示 `已感知本章正文 ×`（可点击 `×` 取消），后端确实携带当前章教材正文；在教材与微课正文区划选一段文字浮出「问导师」，点击直接带入提问且不阻断 `Ctrl+C`；
  3. 普通自编阅读课不再出现冗余的「编辑」Tab（`agent-trace` 等带独立原稿课仍可查看原稿）；导师输入舱不再显示「审批工具演练」复选框；新建草稿「课程设置」中「共享阅读材料」默认折叠。
- **P14-B**：
  1. 导师输入框键入 `@` 或点击 `+ 引用` 可键盘选择本课其他章节、专区知识点或已同步项目的单个文件（最多 3 项，可逐个 `×` 移除），发送后后端经白名单校验解析内容动态注入，且非法 ID/路径被 `422` 拒绝；
  2. 同步外部项目后默认仅注入轻量目录索引；挂载 `@文件` 后精准注入该文件源码；
  3. 点击导师回复底栏「复制回答」可复制全文；点击「存为笔记」可在微课/课程/图谱页一键将导师回答追加进目标知识点个人笔记（遵守 32 KiB 上限与 CSRF 保护），刷新后笔记持久化且图谱高亮已记笔记状态。

---

## 附录：外部轻量网页转 Markdown 工具选型备忘（不纳入 P14 实现）

若后续确有需求把公开技术文档/小册直接转为 Markdown 进 DevLearn，以下 3 款成熟轻量工具可按取舍选用，无需自写复杂爬虫：
1. **`Defuddle`（Obsidian 团队开源，`kepano/defuddle`）**：面向技术文档与现代站点打造，正文去噪与代码块/公式/Callout 保留极佳，纯 JS/Node 轻量库（无需浏览器）；适合本仓库已有 Node 24 Worker 路线，缺点是仅处理静态/SSR HTML，无法突破登录墙或纯前端 SPA 渲染。
2. **`Trafilatura`（纯 Python 库）**：Python 生态轻量网页正文→Markdown 标杆，单库直连 FastAPI、毫秒级去噪，同样仅支持静态/SSR HTML，复杂技术代码块保真度略弱于 Defuddle。
3. **`Jina Reader`（`https://r.jina.ai/<url>` 托管服务）**：零本地依赖，单条 HTTPS GET 即可拿到已渲染后的干净 Markdown（支持 JS 动态站点），但依赖第三方外网服务与限频，且仅可用于公开页面（严禁传入内网/私密链接）。
4. **当前零代码最佳实践**：直接在 Chrome/Edge 安装官方 **Obsidian Web Clipper**（底层即 Defuddle）一键复制网页纯净 Markdown 粘贴至 DevLearn 编课正文，自带当前浏览器登录态与完整渲染结果，零维护成本。

---

## 五、P14-A 验收记录与签核状态（2026-12-06）

### 1. 工程护栏核验
- **零新增运行依赖**：`package.json`、`pyproject.toml`、`pnpm-lock.yaml` 未修改；
- **零新增源码文件**：全部逻辑收敛在既有模块（20 个代码/测试/契约文件）；
- **零数据库迁移**：`backend/app/storage.py` 未改动，`PRAGMA user_version = 11` 不变；
- **独立编辑保护**：用户未提交的 `docs/DevLearn-guide-V1.2/MASTER_GUIDE.md` 全程未触碰；
- **视觉与 Token 审计**：`frontend/src/style.css` 与 `frontend/src/author.css` 通过 P9-D CSS Token 审计（`0` 违规），未引入任何新色系。

### 2. 独立复跑命令与结果
| 检验项 | 实际命令 | 结果 |
|---|---|---|
| OpenAPI 类型契约检查 | `pnpm --filter devlearn-web exec openapi-typescript openapi.json -o src/schema.d.ts --check` | 退出 `0` |
| Agent 构建 | `pnpm --filter devlearn-agent build` | 退出 `0` |
| 前端类型检查与构建 | `pnpm --filter devlearn-web build`（`tsc --noEmit && vite build`） | 退出 `0`（`index-BbZ1JyBv.js` / `index-Cm2ezkke.css`） |
| CSS Token 审计 | `style.css` & `author.css` 正则审计 | 退出 `0`（`CSS token violations: 0`） |
| Node 单元测试 | `node --test test/session.test.mjs test/teaching-settings.test.mjs test/approval.test.mjs test/author-session.test.mjs test/dev-proxy.test.mjs` | 退出 `0`（`23 passed, 0 failed`） |
| 后端离线 `pytest` | `backend\.venv\Scripts\python.exe -m pytest test --ignore=test/test_launcher.py -q` | 退出 `0`（`87 passed, 2 skipped`） |
| Edge 视觉回归（工作台） | `node test/author_browser.mjs frontend/dist --workbench-visual` | 退出 `0` |
| Edge 编课与伴读回归 | `node test/author_browser.mjs frontend/dist --assistant` | 退出 `0` |
| Edge 动效与排版回归 | `node test/author_browser.mjs frontend/dist --visual` | 退出 `0` |
| Edge 正式课程回归 | `node test/course_browser.mjs frontend/dist` | 退出 `0` |

### 3. 未验证项与风险说明
- 因本机 `127.0.0.1:8765` 正由运行中的本地服务占用，未执行绑定 `8765` 端口的 `test/test_launcher.py`、`test/browser.mjs`、`test/launcher_browser.mjs`（其中 `test/browser.mjs` 已同步适配移除的「获取本步反馈」UI 复选框；后端 `Start.exercise` 协议与 `test/test_controls.py` 已随离线 `pytest` 完整通过）。
- 未设置 `DEVLEARN_TEST_REAL`，所有测试均离线运行，未触发任何真实外部付费模型调用。

### 4. 验收建议与用户签核
- **规划/验收官建议**：`P14-A` 全部功能、护栏、自动化测试与桌面（`1440×960`）/移动（`390×844`）实机截图核验均达标，**建议验收通过并提交推送后进入 `P14-B`**。
- **用户签核状态**：**2026-12-06 用户已明确签核通过 `P14-A`，已提交推送至 `origin/main`（提交 `0214e81`），并直接启动 `P14-B`**。

---

## 六、P14-B 验收记录与签核状态（2026-12-06）

### 1. 工程护栏与安全核验
- **零新增运行依赖**：`package.json`、`pyproject.toml`、`pnpm-lock.yaml` 未修改；
- **零新增源码文件**：全部改动收敛在既有模块（20 个代码/契约/测试文件）；
- **零数据库迁移**：`backend/app/storage.py` 未改动，`PRAGMA user_version = 11` 不变；
- **安全与敏感文件防线**：
  - `Manager._resolve_references` 对 `chapter` / `node` / `project_file` 实施严格服务端白名单解析，`project_file` 直接复用 `backend/app/project_sources.py` 的 `is_sensitive_project_path` / `is_skipped_project_path`，拒绝路径穿越、未同步路径及 `.env` / `credentials.json` 等敏感文件（`422`）；
  - `POST /api/knowledge/nodes/{pack_id}/{node_id}/append` 受全局 CSRF / Host / Origin 防护，保留既有 `resources`，超 `32 KiB`（`MAX_DOC_BYTES`）明确返回 `422` 拒绝而非静默截断；
  - `<referenced_context>` 经 `before_agent_start` 动态注入且排在 `8000` 字动态上下文预算最高优先级，不落盘 Pi `.jsonl`；
- **独立编辑保护**：用户未提交的 `docs/DevLearn-guide-V1.2/MASTER_GUIDE.md` 全程未触碰；
- **视觉与 Token 审计**：`frontend/src/style.css` 与 `frontend/src/author.css` 通过 P9-D CSS Token 审计（`0` 违规）。

### 2. 独立复跑命令与结果
| 检验项 | 实际命令 | 结果 |
|---|---|---|
| OpenAPI 类型契约检查 | `pnpm --filter devlearn-web exec openapi-typescript openapi.json -o src/schema.d.ts --check` | 退出 `0` |
| Agent 构建 | `pnpm --filter devlearn-agent build` | 退出 `0` |
| 前端类型检查与构建 | `pnpm --filter devlearn-web build`（`tsc --noEmit && vite build`） | 退出 `0`（`index-BMd9sKRU.js` / `index-BQYRmyWM.css`） |
| CSS Token 审计 | `style.css` & `author.css` 正则审计 | 退出 `0`（`CSS token violations: 0`） |
| Node 单元测试 | `node --test test/session.test.mjs test/teaching-settings.test.mjs test/approval.test.mjs test/author-session.test.mjs test/dev-proxy.test.mjs` | 退出 `0`（`24 passed, 0 failed`） |
| 后端离线 `pytest` | `backend\.venv\Scripts\python.exe -m pytest test --ignore=test/test_launcher.py -q` | 退出 `0`（`89 passed, 2 skipped`） |
| Edge 视觉回归（工作台） | `node test/author_browser.mjs frontend/dist --workbench-visual` | 退出 `0` |
| Edge 编课与伴读回归 | `node test/author_browser.mjs frontend/dist --assistant` | 退出 `0` |
| Edge 动效与排版回归 | `node test/author_browser.mjs frontend/dist --visual` | 退出 `0` |
| Edge 正式课程回归 | `node test/course_browser.mjs frontend/dist` | 退出 `0` |

### 3. 未验证项与风险说明
- 因本机 `127.0.0.1:8765` 正由运行中的本地服务占用，未执行绑定 `8765` 端口的 `test/test_launcher.py`、`test/browser.mjs`、`test/launcher_browser.mjs`。
- 未设置 `DEVLEARN_TEST_REAL`，所有测试均离线运行，未触发真实外部付费模型调用。

### 4. 验收建议与用户签核
- **规划/验收官建议**：`P14-B` 全部功能、安全护栏、自动化测试与桌面（`1440×960`）/移动（`390×844`）实机截图复核均达标，**建议验收通过并提交推送至 `origin/main`，至此 `P14` 全阶段收官**。
- **用户签核状态**：**2026-12-06 用户已明确签核通过 `P14-B`，批准提交推送至 `origin/main`，并批准进入 `P15` 正式调研**。
