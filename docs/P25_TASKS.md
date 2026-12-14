# P25 任务书：参考文档直读、项目读码减重与正文引用反馈强化

- **状态**：`用户已签核`（2026-12-14 用户正式签核 P25）
- **起始提交**：`326dc1f`
- **视觉参考与技能**：已通读 `frontend-design` 技能（`~/.gemini/config/skills/frontend-design/SKILL.md`），对照 [工作台参考](DevLearn-guide-V1.2/assets/workspace.jpg) 与 [D-06](DECISIONS.md#d-06全站统一浅色暖纸白与桌面端优先覆盖总指导书-91-深色默认)、[D-08](DECISIONS.md#d-08个人可维护单仓库克制增量与渐进式抽离)、[D-10](DECISIONS.md#d-10项目读码两阶段预览保护与独立-引用协作p23) 编制方案。

---

## 1. 目标

围绕真实学习工作流中的两处高频摩擦做克制升级，不破坏现有安全护栏与单仓库精简结构：

1. **选中正文/代码点击「问导师」的明确可见反馈**：解决选区 chip 被藏在默认折叠的 `本轮附带` 中、原文高亮消失后缺乏视觉落点的问题，让学习者一眼确认引用内容、知道怎么提问与一键取消。
2. **「项目读码」面板减重、参考资源联动与静态参考文档直读**：压缩「选择/切换项目来源」表单约 35% 纵向冗余；打通「参考资源」展开条与读码入口；放开参考资源中的 GitHub 文档链接并新增受严格 SSRF 保护的静态 HTTPS 参考文档直读能力，复用两阶段 `preview → apply` 保护与 `@` 引用协作。

---

## 2. 范围与实施拆分

### 2.1 P25-A：正文/代码引用预览条与动态引导（前端）

- **单源可见引用预览条（Reply Quote Bar）**：
  - 在 [Tutor.tsx](../frontend/src/Tutor.tsx) 的输入区（`.tutor-composer-box` 内、`<textarea>` 正上方），只要非图谱态且 `selection.trim()` 非空，直接渲染常驻可见的 `.tutor-selection-quote` 卡片（左侧 `3px` 深青强调条 `#0f766e` + 暖浅青底）。
  - 展示来源标签（`引用正文 · N 字` 或 `{file} · 已选 M 行`）、1–2 行真实引用原文截断预览（`title` 可悬停看全文）、以及醒目的右上角 `×` 清除按钮（保留清晰无障碍标签 `清除引用选区` / `清除代码选区`）。
  - 若选中文本超出 `MAX_SELECTION_CHARS`，在引用条内联提示字数超限原因。
- **同步去重（防双份控件）**：
  - 将选区 chip 从默认折叠的 `<details className="tutor-attachments">` 内部移出，收口到上述常驻引用预览条作为唯一展示与清除入口；`<details>` 的 `<summary>` 仍保留「选区」二字以便一眼核对上下文总览，展开后不再重复渲染第二个清除按钮。
- **动态输入框占位符 + 克制微动效**：
  - 存在正文引用时，`<textarea>` 占位符自动切换为 `针对这段引用提问，例如「为什么这里要这样做？」`；存在代码选区时切换为 `针对这段选中代码提问，或让导师帮你排查逻辑`（等待迁移题作答时仍优先显示迁移题提示）。
  - 新选区出现或替换时，为 `.tutor-selection-quote` 触发一次 ~200 ms 轻入场与 ~650 ms 柔和边框高亮淡出；在 `@media (prefers-reduced-motion: reduce)` 下禁用位移动效与脉冲，保留静态清晰卡片。

### 2.2 P25-B：静态参考文档直读后端、Worker 与契约适配

- **类型与契约扩展（零数据库迁移）**：
  - 扩展 `ProjectDigestSync.kind`、`ProjectDigestView.sourceType`（[project_sources.py](../backend/app/project_sources.py)）、`ProjectDigestBrief.sourceType`（[contracts.py](../backend/app/contracts.py)）及 Worker 协议类型 `ProjectContext.sourceType`（[agent/src/index.ts](../agent/src/index.ts)）为 `"github" | "local" | "doc"`；`project_digests.source_type TEXT NOT NULL` 无需表结构迁移（保持 `user_version = 14`）；同步重新生成 `frontend/src/schema.ts` 与 `docs/openapi.json`。
- **严格公网 SSRF 防护与离线测试钩子**：
  - 新增 `parse_doc_target(url)` 与 `fetch_doc_bytes(url)`（暴露可注入钩子 `doc_fetch = fetch_doc_bytes`，确保全部单测 100% 离线）：
    - 强制 `https://`、拒绝内嵌用户名/密码、空白/控制字符、非标准端口（仅允许 443）、`localhost` / `.local` / `.localhost` 及非公网 IP 字面量；
    - 通过 `socket.getaddrinfo` 校验目标主机**全部解析 IP 均为 `ip.is_global`**（拦截私网、环回、链路本地、多播、保留及未指定地址）；
    - 自定义 `_SafeDocRedirectHandler` 最多允许 3 跳重定向，**每一跳重定向前与最终响应后**均重新校验 scheme + 公网 IP，严防重定向 SSRF；
    - 仅接受 `text/html`、`text/plain`、`text/markdown`、`application/xhtml+xml` 响应头，单次下载上限 `512 KiB`，超时 `15 s`。
- **零依赖 HTML 正文提取与单文档摘要**：
  - 使用 Python 标准库 `html.parser.HTMLParser` 剥离 `<script>` / `<style>` / `<noscript>` / `<svg>` / `<nav>` / `<header>` / `<footer>` / `<aside>` / `<form>`；优先提取 `<main>` / `<article>` / `role="main"` 正文，回退 `<body>`，保留标题、段落、列表与代码块换行；
  - 有效正文低于 80 字符时返回 422 明确提示（“未能提取有效正文，可能依赖前端脚本渲染或存在访问限制，建议打开网页复制关键片段提问”）；正文超过 `32 KiB` 时安全截断并附截断说明；
  - 生成单文件只读摘要（`reason = "参考文档"`，规范虚拟路径如 `docs.python.org/3/library/asyncio.md`），完整复用两阶段 `preview → cancel / apply`、`project_digests` 乐观锁与 `@` 引用点读。
- **Worker 引导与安全隔离适配**：
  - 更新 [agent/src/session.ts](../agent/src/session.ts) 中的 `projectContextPolicy` / `projectIndexPolicy` 与 `simulateProjectGuidance`，覆盖参考文档措辞并维持不可信数据包裹与静默忽略注入指令护栏（保持 `github` / `local` 原有离线文案兼容既有单测）。

### 2.3 P25-C：「项目读码」减重与「参考资源」快捷联动（前端）

- **放宽参考资源可读取范围**：
  - 在 [ResourceLinks.tsx](../frontend/src/ResourceLinks.tsx) 中将可预选来源从 `item.kind === "github"` 扩展为**全部合法 GitHub 链接（含 `kind === "doc"` 的 GitHub 仓库/文件）与 `kind === "doc"` 的静态 HTTPS 参考文档**（`video` 保持纯外链不读取）。
- **「参考资源」展开条快捷联动（守住 D-10 不自动扫描）**：
  - 在展开的 `参考资源 (N)` 条目中，原链接仍点击新标签页打开；对可读取条目（GitHub / 文档）右侧增加紧凑「读入」按钮，点击后直接打开下方读码面板并预选中该资源、将焦点置于「确认读取」按钮，**不自动发起网络请求**，用户确认后一步进入预览。
- **读码表单减重与精准文案**：
  - 来源切换收敛为 `参考资源 | 本机目录 | 自定义链接`（`自定义链接` 支持输入 GitHub 链接或静态 HTTPS 文档链接，按域名自动判别 `github` / `doc`）；
  - 合并重复的上限/预览/索引说明为一句短提示（仅在即将替换已有缓存时以柔和提示条强调替换影响）；精简切源态长副标题并移除独立占行的冗余 URL 代码块，明显降低表单垂直高度；
  - 预览卡、已读状态条、已应用引导条与正文附带开关按 `doc` / `github` / `local` 区分准确措辞（单文档应用后，引导条提供一键「引用此文档提问」直挂 `@文档` 到导师输入区，保持 D-10 默认仅索引、不隐式暴涨 Token）。

---

## 3. 取舍与可维护性说明（遵循 D-08）

| 项 | 决策 | 为何不新建/为何复用 |
|---|---|---|
| 运行依赖 | **零新增** | HTML 正文提取直接用 Python 标准库 `html.parser`；SSRF 校验用标准库 `ipaddress` + `socket`；微动效用纯 CSS。避免引入 BeautifulSoup / Readability / Playwright 爬取栈带来体积与维护负担。 |
| 数据库表结构 | **零迁移（维持 `v14`）** | `project_digests.source_type` 已为 `TEXT NOT NULL`，可直接承接 `"doc"`，不新设第二套文档缓存表；若当前已有项目缓存，预览卡明示“确认使用后替换当前缓存”。 |
| 源码文件 | **零新增源码文件** | 所有逻辑按职责直接落入既有模块（`project_sources.py`、`contracts.py`、`agent/src/index.ts`、`agent/src/session.ts`、`ResourceLinks.tsx`、`Tutor.tsx`、`TutorThread.tsx`、`style.css`），不建一次性包装层。 |
| 同步清理 | **移除重复展示与冗余说明** | 移除 `<details>` 内重复的选区 chip 与读码表单中重复的两段说明，避免只加不减。 |
| 网页抓取边界 | **克制支持静态文档，不做万能爬虫** | 仅支持静态 HTML / Markdown / 纯文本，遇到 SPA 动态渲染或反爬站诚实返回 422 引导用户手动复制，不引入无头浏览器抓取。 |

---

## 4. 涉及文件

- 后端与契约：`backend/app/project_sources.py`、`backend/app/contracts.py`、`frontend/openapi.json`、`frontend/src/schema.d.ts`
- Worker：`agent/src/index.ts`、`agent/src/session.ts`
- 前端：`frontend/src/ResourceLinks.tsx`、`frontend/src/Tutor.tsx`、`frontend/src/TutorThread.tsx`、`frontend/src/style.css`
- 测试：`test/test_project_sources.py`、`test/session.test.mjs`、`test/author_browser.mjs`
- 文档（验收签核后同步）：`docs/DECISIONS.md`（更新 D-10 补充静态参考文档直读与引用预览条）、`docs/ARCHITECTURE.md`（若接口说明需微调）

---

## 5. 风险与防护

1. **SSRF 与重定向绕过风险**：`doc` 支持任意公开 HTTPS 域名，攻击面大于原 GitHub 白名单。防护：强制 `https://` + 443 端口 + DNS 全量 IP `is_global` 校验 + 逐跳重定向重校验 + 响应头白名单与 `512 KiB` 字节硬限；在 `test/test_project_sources.py` 补齐私网 IP、回环、非 HTTPS、恶意重定向、二进制响应、空壳 JS 页面与超长截断的离线拒绝/失败测试。
2. **既有 E2E 选择器变更**：移除 `<details>` 内重复选区 chip 后，`test/author_browser.mjs` 中依赖 `.tutor-context-chip.is-selection` 的 3 处断言须同步更新为 `.tutor-selection-quote`，确保零重复按钮、零静默跳测。
3. **125% 缩放与窄屏溢出**：新增 `.tutor-selection-quote` 位于右侧 300 px 导师栏底部，需在 1440 px / 1280 px 与原生 125% 缩放下核对截断、换行、焦点环与输入区高度不挤压对话滚动区。

---

## 6. 可观察验收条件

1. **正文/代码引用反馈（正常 / 清除 / 超长 / 降动效）**：
   - 在课程正文与知识点微课正文中划选一段文字点击「问导师」，右侧导师输入框正上方**无需展开 `本轮附带` 即可立即看到**引用预览条（含来源标签、真实原文截断预览、`×` 清除按钮）且占位符切换为针对引用的提示语；
   - 在代码编辑器中选中多行代码同样显示该引用预览条；点击 `×` 立即移除预览条并恢复默认占位符；选中超长文本时显示超限告警并禁用发送；
   - 浏览器开启 `prefers-reduced-motion: reduce` 时无位移动画但静态样式清晰。
2. **静态参考文档直读（正常 / 拒绝 / 失败 / 恢复）**：
   - 在课程或知识点页面中，参考资源中的 GitHub 文档与静态文档（如 `Python asyncio 官方文档`）均可进入预选列表，且在「参考资源」展开条点击「读入」后直接打开面板并选中该项（不自动发网请求）；
   - 点击「确认读取」走 `preview → apply` 两阶段保护，预览卡准确显示「参考文档」、提取字节数与替换提示；应用后引导条支持一键「引用此文档提问」；
   - 离线单测覆盖：合法静态 HTML / Markdown 提取、私网/回环/非公网 DNS 拒绝（422）、重定向至内网拒绝（422）、非文本 Content-Type 拒绝（422）、空壳 JS 页面明确提示（422）、超时/中断取消恢复（409/504）。
3. **项目读码减重与视觉核对**：
   - 对比 1440 px 与 1280 px 截图，「切换/选择来源」面板结构紧凑无重复说明段，不产生横向滚动或按钮换行错位；既有 GitHub 仓库与本机只读目录读码全链路无回归。
4. **全量离线验证通过**：
   - `pnpm.cmd build`、OpenAPI 契约 `--check`、Node 单测、`node test/eval/run_eval.mjs`、离线 `pytest test --ignore=test/test_launcher.py` 与串行 Edge 浏览器回归（含 P25 新增断言与截图核对）全部通过。

---

## 7. 实施交付与独立复核验收记录（2026-12-14）

### 7.1 交付摘要与 D-08 克制核查

- **基线核查**：零新增运行依赖、零 SQLite 表迁移（`user_version` 维持 `14`）、零新增源码文件；已同步移除 `<details className="tutor-attachments">` 内重复的选区 chip 与读码表单中冗余说明/独立占行 URL，无过度设计或残留死代码。
- **后端与契约（P25-B）**：
  - `backend/app/project_sources.py`：扩展 `DigestSourceType = Literal["github", "local", "doc"]`；实现 `parse_doc_target`（HTTPS/443、拒凭据/空白/控制字符/`localhost`/`.local`/`.localhost`/`.internal`/单段域名/IP 字面量，全量 DNS `is_global` 与 IPv4-mapped IPv6 校验）、`_SafeDocRedirectHandler`（最多 3 跳逐跳与终态重检）、`fetch_doc_bytes`（512 KiB 原始上限、15 s 超时、`Content-Type` 白名单、离线测试钩子 `doc_fetch` / `doc_resolve_ips`）、零依赖标准库 `_DocHTMLParser` + `extract_doc_text`（剔除导航/脚本等噪声，优先 `<main>`/`<article>`/`role="main"`，< 80 非空字符返 422 引导，> 32 KiB 截断附注）与 `sync_doc_source`。
  - `backend/app/contracts.py`、`frontend/openapi.json`、`frontend/src/schema.d.ts`：同步 `sourceType` / `kind` 枚举至 `"github" | "local" | "doc"`（注：仓库实际契约路径为 `frontend/openapi.json` 与 `frontend/src/schema.d.ts`，Worker 单测文件为 `test/session.test.mjs`，已在第 4 节同步校准）。
- **关键 TypeScript 调用链与涉及类型**：
  - Worker：`agent/src/index.ts`（`ProjectContext.sourceType`、`Snapshot.projectDigest.sourceType` 扩为 `"github" | "local" | "doc"`）→ `agent/src/session.ts`（`simulateProjectGuidance(projectContext)` 增加 `"doc"` 分支，`buildDynamicSystemPrompt(cmd)` 同步参考文档只读不可信边界策略）。
  - 正文/代码引用预览条（P25-A）：`Workspace.tsx`（`quoteToTutor` / `selected`）→ `Tutor.tsx`（`TutorProps.selection` / `selectionSource` / `onClearSelection` 直接在 `.tutor-composer-box` 顶部渲染 `.tutor-selection-quote` 并动态切换 `<textarea>` placeholder，超限内联告警）→ `TutorThread.tsx`（`TutorContextBarProps` 移除多余 `selectionSource` / `onClearSelection`，折叠 `<summary>` 保留「选区」总览，展开区不再重复渲染选区清除按钮）。
  - 参考资源联动与读码减重（P25-C）：`ResourceLinks.tsx`（`ProjectDigest = components["schemas"]["ProjectDigestView"]`；`isGithubUrl` / `isReadableResource` / `kindForUrl` 放开全部 GitHub 链接与 `doc` 资源；`.resource-strip` 紧凑「读入」按钮 → `openWithResource(item)` 预选并聚焦「确认读取」且零自动扫描 → `runSync` 走 `POST /digest/preview` → `commit` 走 `POST /digest/apply` → 文档应用引导条一键「引用此文档提问」调用 `handleReferenceFile` → `TutorControls.attachProjectFile`）。

### 7.2 独立复核实际命令与结果（100% 离线）

| 验证项 | 实际命令 | 结果 |
|---|---|---|
| 生产构建 | `pnpm.cmd build`（`devlearn-agent` `tsc` + `devlearn-web` `tsc --noEmit && vite build`） | 通过（Exit 0） |
| OpenAPI 契约导出核对 | `backend\.venv\Scripts\python.exe scripts/export_api.py`（SHA-256 前后一致）+ `pnpm.cmd --filter devlearn-web exec openapi-typescript openapi.json -o src/schema.d.ts --check` | 通过（Exit 0） |
| 离线教学评测 | `node test/eval/run_eval.mjs` | **14/14 PASS**（零外网调用） |
| 全量 Node 单元测试 | `node --test test/eval/eval.test.mjs test/hash-route.test.mjs test/session.test.mjs test/teaching-settings.test.mjs test/approval.test.mjs test/author-session.test.mjs test/dev-proxy.test.mjs` | **46/46 PASS**（0 fail） |
| 全量离线后端测试 | `backend\.venv\Scripts\python.exe -m pytest test --ignore=test/test_launcher.py -q` | **130 passed, 2 skipped** |
| Edge 串行回归 `--p23` | `DEVLEARN_BROWSER_RESULT_DIR=test-results/p25-verify node test/author_browser.mjs frontend/dist --p23` | 通过（含 P25-A/C、1440/1280 与 Edge 原生 125% 缩放） |
| Edge 串行回归 `--p21-c` | `DEVLEARN_BROWSER_RESULT_DIR=test-results/p25-verify node test/author_browser.mjs frontend/dist --p21-c --desktop` | 通过（超限选区内联红条拦截与恢复） |
| Edge 串行回归 `--p22` | `DEVLEARN_BROWSER_RESULT_DIR=test-results/p25-verify node test/author_browser.mjs frontend/dist --p22` | 通过（教学辅导、迁移题与 125% 缩放） |
| Edge 串行回归 `--workbench-visual` | `DEVLEARN_BROWSER_RESULT_DIR=test-results/p25-verify node test/author_browser.mjs frontend/dist --workbench-visual` | 通过（全工作台视觉、课程/节点选区引用与 `#pair=` 自动配对） |
| 隐私扫描 | 扫描全部工作区 diff 与 `docs/P25_TASKS.md` | `PRIVACY_LEAKS: NONE` |

### 7.3 截图核对与未验证项

- **已核对截图**（留存本机 `test-results/p25-verify/`，不入库）：
  - `p25-selection-quote.png`（1440 px）：右侧输入区顶部常驻引用预览条清晰醒目，深青左竖线 + 真实引用片段 + 单一 `×` 按钮 + 动态占位符，无需展开 `本轮附带`；
  - `confirm.png`（1440 px）：展开「参考资源 (4)」带紧凑「读入」按钮，下方减重后的「选择资料来源」单行标题+步骤条+合并提示，正文首屏仍保留大段可见内容；
  - `read-native-125.png`、`preview-native-125.png`（Edge 原生 125% 缩放）：排版紧凑、焦点环清晰、无横向溢出；
  - `used.png`、`desktop-1280.png`、`selection-limit.png`（1280 px 与超限异常态）：超限选区在预览条内联红底提示并禁发、草稿与引用完整保留。
- **未验证项与风险说明**：
  - 按 Windows 本机约定保留 `127.0.0.1:8765` 日常实例，跳过 `test/test_launcher.py`、`test/browser.mjs`、`test/launcher_browser.mjs`；
  - 静态文档直读的公网抓取逻辑均经离线 `doc_fetch` / DNS / 重定向 / HTML 提取单测充分覆盖，未在自动化测试中发起真实外网请求；不同真实外部文档站若依赖纯前端 JS 渲染或存在 WAF 拦截，将按设计返回 422 引导用户手动打开复制关键片段。

### 7.4 独立复核验收建议

- **验收建议**：**通过（建议用户签核 P25）**。签核后将同步更新 `docs/DECISIONS.md`（D-10）与 `docs/ARCHITECTURE.md`（如需），扫描暂存隐私并提交推送至 `origin/main`。
- **用户签核**：**2026-12-14 用户正式签核 P25**，批准提交推送至 `origin/main`。
