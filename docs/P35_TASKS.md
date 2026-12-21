# P35 全项目健康检查、体验收尾与 v1.2.0 发布准备

> [Windows x64 便携版 v1.2.0](https://github.com/byless91/DevLearn/releases/tag/v1.2.0) 已正式发布。第九节记录正式包校验与下载启动复验结果，前八节保留体检、修复、候选包复验与签核证据。

**状态**：`用户已签核`（2026-12-21 用户签核 P35 与本地 `v1.2.0-rc.1` 候选包，并明确批准正式发布 `v1.2.0`；正式发布与公开下载复验已完成）
**起始提交**：`0929fee`（`main` 与 `origin/main` 同步，工作区干净；相对已发布的 [v1.1.0](https://github.com/byless91/DevLearn/releases/tag/v1.1.0) 新增 16 个提交、涉及 42 个文件，覆盖 P33 与 P34）
**依据约束**：[有效决策](DECISIONS.md) D-01–D-11、[架构现状](ARCHITECTURE.md)、[协作规范](../AGENTS.md)

---

## 一、阶段目标与原则

1. **只修真问题，不新增业务功能**：经过 P0–P34，DevLearn 已具备完整桌面端工程学习闭环。本阶段聚焦「只读体检 → 必要修复 → `v1.2.0-rc.1` 便携候选包与升级演练 → 独立复验」，将 P33（阅读空间、课程管理、可逆进度与已接触/已学区分）与 P34（知识点隔离自检与三档表达偏好）稳定合入正式发行版本。
2. **严守克制边界（D-08）**：不新增运行依赖、不改 SQLite 表结构（保持 `v14`）、不增业务路由、不做无证据的机械文件拆分或大规模视觉重做。
3. **发布分两步授权**：本阶段交付本地 `v1.2.0-rc.1` 候选包并完成独立复验；正式推送 `v1.2.0` 标签触发 GitHub Release 仍须在签核后由用户单独确认。

---

## 二、只读体检基线证据（2026-12-21，100% 离线）

全部检查在隔离临时库与随机回环端口执行，避让本机日常 `127.0.0.1:8765` 实例，零外网付费模型调用。

| 检查层级 | 实际命令 / 范围 | 结果与关键数据 |
|---|---|---|
| 构建与契约 | `pnpm.cmd build`；`scripts/export_api.py` + `git diff --exit-code frontend/openapi.json`；`openapi-typescript --check` | **全部通过**（Worker `tsc`、前端 `tsc --noEmit` + Vite 生产构建、OpenAPI 与 TS 契约一致；Vite 维持既有大体积提示） |
| Node 单元与离线评测 | 8 套 `node --test`；`node test/eval/run_eval.mjs` | **60/60 通过**；离线教学评测 **16/16 通过** |
| 后端离线 `pytest` | `pytest -p no:cacheprovider test --ignore=test/test_launcher.py -q -rs` | **146 通过，2 项显式真实模型跳过，0 失败**（保留既有 Starlette httpx 弃用提示） |
| 隔离端口 Edge 串行回归 | `author_browser.mjs` 的 `--p33`、`--p34-b`、`--workbench-visual`、`--p28`、`--p26`、`--p23`、`--p27` 与 `course_browser.mjs` | **8/8 全部通过**（含 1280/1440、原生 125% 缩放、键盘焦点、重启恢复） |
| 隔离端口 Edge `--p34-a` | `node test/author_browser.mjs frontend/dist --p34-a`（连续 2 次独立复跑） | **2/2 确定性超时失败**（`test/author_browser.mjs:5924` 等待 `.node-selfcheck-btn` 超时，根因见 H4） |
| 文档链接与依赖纯净度 | 全仓 42 份 `.md` 相对链接扫描；`package.json`（根 / `frontend` / `agent`）、`backend/pyproject.toml`、CI/Release 工作流与 `scripts/package_portable.ps1` | **0 个断链**；**0 个冗余依赖**；CI 与 Release 覆盖全部 8 套 Node 单测、评测与 `pytest`；`docs/assets/*.png` 零隐私泄露 |
| `v1.1.0 → 当前` 升级兼容实测 | 隔离 SQLite `v14` 模拟 `v1.1.0` 库（`tutor_preferences` 无 `expressionStyle`、含旧 `progress`/`node_mastery`/`knowledge_notes`/`knowledge_materials`/`knowledge_tags`/无 `selfCheck` 的 `runs`） | **全部通过**：偏好自动回退 `"plain"`；图谱正确区分「已学」与「已接触」（`mini`/`messages`/`loop`）；旧笔记/教材/历史完整保留；P33 取消完成不伤笔记历史；P34 自检正常；在线备份（139,264 字节）与 CLI `--restore` 到新空目录全部通过 |
| 轻量规模抽检 | 隔离库构造 60 节点 / 90 边（自定义专区上限）、约 30 KiB UTF-8 教材与约 30 KiB 私人笔记、60 条历史记录 | 60 节点专区写入 **9.3 ms**、图谱读取 **4.5 ms**、大教材+大笔记节点读取 **5.0 ms**、60 轮历史查询（截断返回 20 轮）**6.5 ms**、备份 **26.8 ms**（331,776 字节）。**未复现性能瓶颈** |

> 未运行项：按本机约定跳过占用日常 `8765` 端口的 `test/test_launcher.py`、`test/browser.mjs`、`test/launcher_browser.mjs`；未触发外网真实模型；未做移动端专项。

---

## 三、体检问题清单与拟修范围

### 3.1 高优先级（4 项，建议 v1.2.0 前必修）

| 编号 | 问题与实测/源码证据 | 拟采用的最小修复方案 |
|---|---|---|
| **H1** | **P33 UI 样式回归（专区包导入切换栏）**：P33 从 `frontend/src/style.css` 删除了 `.content-scope-toggle` 及其按钮样式，但 [ZoneBundleImportPanel.tsx](../frontend/src/ZoneBundleImportPanel.tsx#L236) 仍使用 `className="content-scope-toggle bundle-import-tabs"`，而 [style.css](../frontend/src/style.css#L6396-L6398) 仅保留 `justify-self: start;`（且 6636 行仍假定 flex 布局），导致「上传 .zip 专区包 / 粘贴 GitHub 链接」失去 flex 排布与切换按钮样式。 | 在 `frontend/src/style.css` 将所需的 `inline-flex`、间距与按钮样式收口到 `.bundle-import-tabs` / `.bundle-import-tabs button`，并移除 `ZoneBundleImportPanel.tsx` 中已失效的 `content-scope-toggle` 类名；回归截图核验。 |
| **H2** | **P34 自检流式执行期间的异步竞态**：[Tutor.tsx](../frontend/src/Tutor.tsx#L1309-L1324) 顶部调用方式 `<select>` 未设 `disabled={busy}`，且 `sendSelfCheck` 完成回调（[Tutor.tsx](../frontend/src/Tutor.tsx#L1109-L1153)）写入 `phase: "answering" / "feedback"` 时未比对最新的 `currentProviderKeyRef.current` 与 `nodeDigestRef.current`。若请求飞行中用户切换调用方式或在左侧保存教材，过期检查 `useEffect` 已先触发完毕，回调随后覆盖为正常作答态，导致用户写完提交才被后端 `409` 拒收。 | 1. 给顶部调用方式 `<select>` 增加 `disabled={busy}`（与其它运行态保护一致）；<br>2. 在 `sendSelfCheck` 完成回调写入 `answering` / `feedback` 前核对当前 `nodeDigestRef.current` 与 `currentProviderKeyRef.current`，若已漂移则直接落入对应的 `expired` 态（`material` 或 `mode`）。补充回归覆盖。 |
| **H3** | **P34 自检态 × P23/P25「引用提问」缝隙**：自检激活期间，在知识点页点击已读文件的「引用提问」（[Tutor.tsx](../frontend/src/Tutor.tsx#L1203-L1247)）或正文划词「引用提问」（[Workspace.tsx](../frontend/src/Workspace.tsx#L1847-L1859)），仍会写入普通提问的引用/选区并提示「已附带到导师输入框」，同时把焦点错放到**自检作答框**（`prep`/`expired`/`explained` 阶段无框可聚），而自检明确隔离引用与选区。 | 在 `selfCheckActive` 为真时，`attachProjectFile` 返回受控提示态、`quoteToTutor` 给出温和提示「当前处于知识点自检，请先退出自检后再引用资料或正文提问」，不改动普通提问草稿、不破坏正在进行的自检状态。 |
| **H4** | **`--p34-a` 确定性超时与跨标签未知专区 Hash 竞态**：`test/author_browser.mjs:5910-5924` 通过原始接口新建专区后，直接在同源页面用 `page.goto(#/zone/<new>/node/...)` 改 Hash 再 `page.reload()`。在 `reload` 启动前，[Workspace.tsx](../frontend/src/Workspace.tsx#L662-L669) 对旧 `zones` 缓存判定 `!validPack` 并同步调用 `fallbackToDefaultCourse()` 把 Hash 重写回默认课程，导致 2/2 复现超时。现实中跨标签页粘贴刚建好专区的链接也会被立即弹回默认课。 | 1. 在 `Workspace.tsx` 路由校对遇到缓存中未知的 `route.zoneId`/`route.packId`（`node`/`graph`/`content`）时，允许单次 `refreshPacks()` 刷新后再决定是否回退，避免误弹跨标签新建内容；<br>2. 同步修正 `test/author_browser.mjs:5922-5924` 的刷新顺序，确保 `--p34-a` 稳定通过并覆盖未知专区 Hash 直达。 |

### 3.2 中优先级（3 项，低成本高收益，建议一并修）

| 编号 | 问题与证据 | 拟采用的最小修复方案 |
|---|---|---|
| **M1** | **P34 `expired` 态二次确认按钮文案失真**：[Tutor.tsx](../frontend/src/Tutor.tsx#L1602-L1630) 在 `expired` 阶段带未提交草稿点「重新出题」时，确认条取消按钮写死为「继续编辑」，但 `expired` 阶段不渲染 `<textarea>`。 | 当 `!selfCheckAnswerPhase` 时将取消按钮文案改为「暂不换题」，`selfCheckAnswerPhase` 保持「继续编辑」。 |
| **M2** | **文档、便携版说明与截图同步**：<br>• [README.md](../README.md#L109) 写「下方『我的笔记』」（与顶部 Tab 矛盾）；[README.md](../README.md#L126) 写已不存在的「配置练习目录」按钮；[README.md](../README.md#L75) 示例版本号为 `v1.0.0`；[README.md](../README.md#L195-L207) 与 [ARCHITECTURE.md](../docs/ARCHITECTURE.md#L138) 回归清单缺 `--p33`、`--p33-supplement`；[README.md](../README.md#L216) 阶段索引仍写 `P0–P29` / P28–P29；<br>• [DECISIONS.md](../docs/DECISIONS.md#L1-L3) 标题仍写 `P0–P29`，`D-11` 未补记 P33（可逆进度、手动「已学」/ 自动「已接触」）与 P34（隔离自检、三档表达偏好）；<br>• [package_portable.ps1](../scripts/package_portable.ps1#L191) 生成的 `README-便携版说明.txt` 写「右上角『导师设置』」，实际「导师设置」按钮在左下角，右上角为模型状态/设置入口；<br>• `docs/assets/*.png` 4 张截图生成于 2026-12-15，尚未反映 P30/P33/P34 界面（仍显示旧模型下拉框，缺「让导师考考我」与「已接触」状态）。 | 一次性核对并同步更新 `README.md`、`docs/DECISIONS.md`、`docs/ARCHITECTURE.md`、`scripts/package_portable.ps1` 文案，并在干净离线数据目录重拍 `docs/assets/*.png`（复查零隐私信息）。 |
| **M3** | **`test/browser.mjs` 遗留的 P33 选择器失配**：[test/browser.mjs](../test/browser.mjs#L97) 仍等待 `heading("分级提示")`（P33 已改为 `<details><summary>`），[137/141/146 行](../test/browser.mjs#L137-L146) 仍等待 `button("已完成")`（P33 已改为 `.lesson-completed` + `取消完成` 按钮，同文件后半段已改但前 3 处遗漏）。 | 同步修复这 4 处 P33 引入的选择器失配（不顺带大改早年更早失修的 8765 历史脚本，避免发散）。 |

### 3.3 需用户单独拍板的特例项（1 项）

| 编号 | 事项 | 说明与决策点 |
|---|---|---|
| **S1** | **历史已签核文档（P19–P23）路径脱敏** | 静态扫描发现 `docs/P19_TASKS.md:13`、`P20_TASKS.md:61`、`P21_TASKS.md:13`、`P22_TASKS.md:55`、`P23_TASKS.md:34` 共 5 处残留早期会话写入的本机用户绝对路径（P33/P34 零泄露）。因上述 5 份为历史已签核档案，按规范默认不回改；**如你批准作为隐私脱敏特例，将统一替换为 `~/.codex/skills/frontend-design/SKILL.md`**，不改动任何历史结论。 |

### 3.4 低优先级 / 观察项（记录不改）

- **L1**：自检流式运行中强刷页面经 `sessionStorage` 续接后，当前周期内不自动恢复自检态（`Tutor.tsx:689-708`，需再刷新一次，窗口极窄，暂不增复杂回调）。
- **L2**：`Workspace.tsx` 中 `returnNotesNode` ref 消费后未清空（极少数后退重进路径才会触发）。
- **L3**：`test/author_browser.mjs` 残留 P33 开发期前置抓拍分支 `--p33-before`；`test/browser.mjs` 与 `test/launcher_browser.mjs` 历史早年断言失修。
- **L4**：前端/后端大文件体量、Vite chunk 体积警告、Starlette `httpx` 测试客户端弃用提示、`backend/pyproject.toml` 内部版本号 `0.1.0`（修改会扰动 `uv.lock` 且不被运行时或发布脚本使用）——按 D-08 均维持现状。

---

## 四、取舍、涉及文件与风险

- **零新增边界**：不新增业务源文件、不新增运行依赖、不新增 SQLite 表、不新增 HTTP 路由、不改 `guided-hints 1.1.0` 或 Pi 会话哈希键。
- **拟改动文件**：
  - 前端：`frontend/src/style.css`、`frontend/src/ZoneBundleImportPanel.tsx`、`frontend/src/Tutor.tsx`、`frontend/src/Workspace.tsx`
  - 测试：`test/author_browser.mjs`、`test/browser.mjs`（以及视 H2/H3/H4 补充的最小单测/E2E 断言）
  - 发行脚本与文档：`scripts/package_portable.ps1`、`README.md`、`docs/DECISIONS.md`、`docs/ARCHITECTURE.md`、`docs/assets/*.png`、`docs/P35_TASKS.md`、`AGENTS.md`、`docs/PHASE_INDEX.md`（若批准 S1，另含 `docs/P19_TASKS.md`–`P23_TASKS.md` 5 处脱敏）
- **主要风险与防线**：
  - `Workspace.tsx` 路由刷新补查（H4）须防无限循环（对同一未知 `zoneId/packId` 仅尝试刷新 1 次，失败立即回退，且不影响已有路由单测与 `#pair=` 自动配对）；
  - 自检态拦截引用（H3）不得影响普通问答时的划词引用、`@` 触发与已读文件「引用提问」；
  - 便携候选包须确保不覆盖旧候选包、不触碰用户日常 `%USERPROFILE%\.devlearn` 与 `8765` 端口。

---

## 五、P35 实施与 `v1.2.0-rc.1` 验收条件

1. **修复项全部通过**：H1–H4、M1–M3（及若批准的 S1）均有对应验证与截图/日志证据：
   - 专区包导入切换栏样式恢复并在 1280/1440/125% 缩放下无溢出；
   - 自检流式运行中禁用调用方式切换，且流式期间保存教材或切换后不会进入有效作答框；
   - 自检态点击「引用提问」或正文划词引用给出清晰提示且不破坏自检态；
   - `node test/author_browser.mjs frontend/dist --p34-a` 连续稳定通过，跨标签未知专区 Hash 正常打开不误弹回默认课；
   - 文档、便携版说明与 4 张 `docs/assets/*.png` 截图一致且零隐私泄露。
2. **全量离线回归通过**：重新构建、OpenAPI 契约核对、Node 8 套单测、16 条离线教学评测、后端离线 `pytest`（忽略 `test_launcher.py`），以及串行隔离端口 Edge 回归（`--p33`、`--p34-a`、`--p34-b`、`--p28`、`--p26`、`--p23`、`--p27`、`--workbench-visual`、`course_browser.mjs`）。
3. **本地 `v1.2.0-rc.1` 便携候选包演练通过**：
   - 使用 `scripts/package_portable.ps1 -Version v1.2.0-rc.1 -OutputDir test-results/p35/candidate` 生成 ZIP 与 `.sha256`；
   - 扫描全部 ZIP 条目确认零构建机路径、零凭据、零 `__pycache__`、产物与工作树逐字节一致；
   - 在无系统 Python/Node PATH 的中文空格目录独立演练：① **全新安装**（校验 `release.yml` 冒烟 + 冷启动与首问耗时对比 P32 基线）；② **从模拟 `v1.1.0` 数据目录升级**（核对偏好回退、已学/已接触、旧笔记/历史、P33 取消完成、P34 自检与离线备份恢复）。
4. **独立复验与签核**：主会话独立复核代码改动、回归结果、截图与候选包，给出验收建议；用户签核后再单独确认是否推送 `v1.2.0` 标签发布。

---

## 六、实施交付记录（2026-12-21）

- **约束遵守**：零新增业务源文件、零新增运行依赖、零 SQLite 表结构变更（保持 `v14`）、零新增业务路由、`guided-hints 1.1.0` 与 Pi 会话哈希键保持不变。界面样式按 `frontend-design`（`~/.gemini/config/skills/frontend-design/SKILL.md`）与 D-06 暖纸白/深青绿体系收口。
- **批准范围实施汇总**：
  - **H1（专区包导入切换栏样式恢复）**：移除 [ZoneBundleImportPanel.tsx](../frontend/src/ZoneBundleImportPanel.tsx#L236) 已失效的 `content-scope-toggle` 类，在 [style.css](../frontend/src/style.css#L6396-L6411) 将 `inline-flex`、间距及选中态样式收口至 `.bundle-import-tabs` / `.bundle-import-tabs button`。
  - **H2（自检流式飞行竞态）**：[Tutor.tsx](../frontend/src/Tutor.tsx) 顶部调用方式 `<select>` 增加 `disabled={busy}`；`sendSelfCheck` 完成回调在进入 `answering` / `feedback` 前核对 `nodeDigestRef.current` 与 `currentProviderKeyRef.current`，若流式期间教材或模式已变化则直接落入对应的 `expired` 态（`material` / `mode`），不再误入正常作答框。
  - **H3（自检态引用保护）**：扩展 `ProjectFileAttachResult`（新增 `"self_check"`）与 `TutorControls`（新增 `isSelfCheckActive` / `notifySelfCheckNotice`）；自检激活时点击已读文件「引用提问」（[ResourceLinks.tsx](../frontend/src/ResourceLinks.tsx) → [Workspace.tsx](../frontend/src/Workspace.tsx) → [Tutor.tsx](../frontend/src/Tutor.tsx)）或正文划词「引用提问」（`Workspace.quoteToTutor`），均不改动普通提问引用/选区、不聚焦自检输入框、不破坏自检草稿，改为就地温和提示先退出自检。
  - **H4（未知专区 Hash 单次补查与 `--p34-a` 稳定化）**：[Workspace.tsx](../frontend/src/Workspace.tsx) 路由校对对未命中缓存的 `node`/`graph`/`content` 专区/知识包增加 `unknownRouteRefreshedRef` 单次防循环 `refreshPacks()` 保护后再决定是否回退；[test/author_browser.mjs](../test/author_browser.mjs) 同步补齐 H1–H4 与 M1 回归断言。
  - **M1（过期确认取消文案）**：[Tutor.tsx](../frontend/src/Tutor.tsx) 过期态二次确认取消按钮改为 `!selfCheckAnswerPhase` 时显示「暂不换题」。
  - **M2（文档、便携说明与截图对齐）**：更新 [README.md](../README.md)、[DECISIONS.md](../docs/DECISIONS.md)（标题升级至 P0–P34，`D-11` 补记 P33/P34）、[ARCHITECTURE.md](../docs/ARCHITECTURE.md)（补齐 Edge 回归命令）、[scripts/package_portable.ps1](../scripts/package_portable.ps1)（便携说明纠偏为左下角「导师设置」/ 导师栏顶部入口），并在干净离线库重拍 `docs/assets/*.png` 4 张 1440px 截图。
  - **M3（`test/browser.mjs` P33 选择器修复）**：更新 [test/browser.mjs](../test/browser.mjs) 第 97、137、141、146 行至 P33 `<details>` 与 `.lesson-completed` / `取消完成` 选择器。
  - **S1（用户授权的历史档案隐私脱敏特例）**：仅替换 `docs/P19_TASKS.md:13`、`P20_TASKS.md:61`、`P21_TASKS.md:13`、`P22_TASKS.md:55`、`P23_TASKS.md:34` 共 5 处本机绝对路径为 `~/.codex/skills/frontend-design/SKILL.md`，未改动任何历史结论。
  - **打包期顺手修复（范围留痕）**：执行 `v1.2.0-rc.1` 本地打包时发现 [scripts/package_portable.ps1](../scripts/package_portable.ps1#L320) 原 `pnpm deploy --legacy` 会禁用 `pnpm-lock.yaml` 并实时访问外网仓库解析传递依赖，遇镜像延迟即导致打包失败且破坏锁版本确定性。已改为 `--config.inject-workspace-packages=true --config.node-linker=hoisted --prefer-offline`，严格按 `pnpm-lock.yaml` 与本地缓存完成 123/123 零下载部署。
- **关键 TypeScript 调用链与涉及类型**：
  - `ProjectResourcesPanel.handleReferenceFile` → `Workspace.referenceProjectFile` → `TutorControls.attachProjectFile(filePath): ProjectFileAttachResult`（`"added" | "exists" | "full" | "self_check" | "unavailable"`）。
  - `ReadingSelectionPopover.onAsk` → `Workspace.quoteToTutor(snippet)` → `TutorControls.isSelfCheckActive()` / `TutorControls.notifySelfCheckNotice(message)`。
  - `Tutor.sendSelfCheck` → `attach(..., onDone)` → 校验 `nodeDigestRef.current` 与 `currentProviderKeyRef.current` → `setSelfCheckByScope`（`"expired"` / `"answering"` / `"feedback"` / `"prep"`）。
  - `Workspace` 路由校对 `useEffect` → `unknownRouteRefreshedRef` 单次锁 → `refreshPacks()` → `unknownRouteCheckTick` 重评。

---

## 七、独立复验与签核建议（2026-12-21）

**验收建议：建议签核 P35 与本地 `v1.2.0-rc.1` 候选包**（正式推送 `v1.2.0` 标签发布仍须用户签核后单独批准）。

### 7.1 全量离线自动化验证（100% 离线，避让日常 8765 端口）

| 验证项 | 实际命令 | 结果 |
|---|---|---|
| 生产构建与 TS 契约 | `pnpm.cmd build`；`backend\.venv\Scripts\python.exe scripts/export_api.py` + `git diff --exit-code frontend/openapi.json`；`pnpm.cmd --filter devlearn-web exec openapi-typescript openapi.json -o src/schema.d.ts --check` | **全部通过** |
| Node 单元与离线教学评测 | 8 套 `node --test`；`node test/eval/run_eval.mjs` | **60/60 通过**；**16/16 通过** |
| 后端离线 `pytest` | `backend\.venv\Scripts\python.exe -m pytest -p no:cacheprovider test --ignore=test/test_launcher.py -q -rs` | **146 通过，2 项显式真实模型跳过，0 失败** |
| 隔离端口 Edge 串行回归 | 依次串行运行 `author_browser.mjs` 的 `--p34-a`（连续 2 次）、`--p28`、`--p28-assets`、`--p33`、`--p34-b`、`--p26`、`--p23`、`--p27`、`--workbench-visual` 及 `course_browser.mjs` | **11/11 全部通过**（`--p34-a` 2/2 稳定通过，含 H1–H4、M1、1280/1440 与原生 125% 缩放；`--p33` 关闭阶段出现一次既有 Windows Proactor `WinError 10054` 日志，全部断言通过） |
| 截图与隐私复查 | 人工逐张核对重拍后的 4 张 `docs/assets/*.png` 及 H1 `p35-bundle-import-tabs-1440.png` / `1280.png`；扫描全部改动差异与 43 份文档链接 | 4 张官网截图清晰反映 P30/P33/P34 最新界面（含「让导师考考我」「已接触」状态、收敛后导师输入栏），H1 按钮组排布与选中态正常，**0 溢出、0 隐私泄露、0 断链** |

### 7.2 本地 `v1.2.0-rc.1` 便携候选包独立演练

- **候选产物**：`test-results/p35/candidate/DevLearn-v1.2.0-rc.1-win-x64.zip`（本机保留，不入库）
  - 体积：**86,198,692 字节**（82.21 MB）
  - SHA-256：`fd461978e60ade610842939b14f299bcbe078b7ab83886360f5182d42412b53a`（与 `.sha256` 文件一致）
  - 纯净度与一致性：逐项扫描 **17,283 个条目**，零 `__pycache__`/`.pyc`/`.venv`/构建机路径/凭据残留；20 个后端应用模块、12 个前端静态产物、3 个 Worker 产物与工作树逐字节一致；`README-便携版说明.txt` 已验证包含纠偏文案。
- **零系统 Python/Node PATH 的中文空格目录演练**（仅保留 `System32`/`Windows`，隔离 `USERPROFILE` 与 `DEVLEARN_DATA_DIR`）：

| 演练场景 | 启动至配对健康就绪（含服务线程） | 离线首问首段 / 完成 | 关键功能校验 |
|---|---:|---:|---|
| 全新安装冷启动 | **4,000.4 ms**（线程 1,238.7 ms） | **95.2 / 170.0 ms** | `serve.preflight`、内置 `runtime/node/node.exe`、配对、内置 Python 练习检查、`expressionStyle == "plain"` 全过（优于 P32 8.8–12.0 s 基线） |
| 同目录换空库热重启 | **1,240.9 ms**（线程 637.6 ms） | **104.6 / 192.3 ms** | 全部通过 |
| `v1.1.0 → v1.2.0-rc.1` 升级与恢复 | — | — | 旧偏好无缝回退 `"plain"`、保留 `deepseek` 配置；图谱区分 `mastered`（`agent`）与 `contacted`（`mini`/`messages`/`loop`）；P33 取消完成不伤旧笔记与历史；P34 自检通过；在线备份（139,264 字节）+ 便携 Python CLI `--restore` 拒绝非空目录并成功恢复至中文空格新空目录，原库哈希未变 |

### 7.3 未验证项与已知限制

- 按 Windows 本机约定避让日常 `127.0.0.1:8765` 实例，未运行 `test/test_launcher.py`、`test/browser.mjs`、`test/launcher_browser.mjs`（`test/browser.mjs` 已完成静态选择器修复）。
- 本次复验 100% 离线，未触发外网真实模型调用（真实模型对照抽检已于 P34 独立完成）；未做移动端专项与代理网络专项；尚未创建或推送 `v1.2.0` 标签。

---

## 八、用户签核与发布前核对（2026-12-21）

- **用户签核**：2026-12-21 用户明确回复「签核 P35，批准正式发布 v1.2.0」。签核对象为产品提交 `55dcc2e`（含 H1–H4、M1–M3、S1 及锁文件部署修复）与本地候选包 `DevLearn-v1.2.0-rc.1-win-x64.zip`（SHA-256 `fd461978e60ade610842939b14f299bcbe078b7ab83886360f5182d42412b53a`）。
- **发布范围与约束**：本次签核归档仅更新协作与任务文档，不修改任何产品源码或追加新功能。推送 `main` 并确认 Windows CI 通过且远端 `v1.2.0` 标签未占用后，于本签核提交创建并推送附注标签 `v1.2.0` 触发 [Windows 发布工作流](../.github/workflows/release.yml)，随后下载公开正式包完成独立校验与启动/升级演练并补充归档记录（归档提交不移动已发布标签）。

---

## 九、正式发布与下载复验（2026-12-21）

- **发布触发与标签核对**：
  - 签核提交 `67e8b6ba8b2325cd313caea1548f557bd5b1de52` 推送至 `origin/main` 后，[Windows CI（#50758955282）](https://github.com/byless91/DevLearn/actions/runs/50758955282) 全部通过（相对已复验产品提交 `55dcc2e` 仅含协作/签核文档更新，无任何产品源码变动）。
  - 核实远端 `v1.2.0` 未占用后，创建并仅推送附注标签 `v1.2.0`（tag 对象 `17feab4e82a4f18b406ea1c5df3b2cc3f9878070`，远端解引用 `refs/tags/v1.2.0^{}` 为 `67e8b6ba8b2325cd313caea1548f557bd5b1de52`，与签核提交完全一致）。
- **发布工作流与公开页面核对**：
  - [Windows 发布工作流（#50760312564）](https://github.com/byless91/DevLearn/actions/runs/50760312564) 19/19 步全部成功（`conclusion: success`，0 失败）。
  - [v1.2.0 正式发布页](https://github.com/byless91/DevLearn/releases/tag/v1.2.0) 公开时间为 `2026-12-21T08:33:43Z`，确认 `draft: false`、`prerelease: false`。
- **公开产物独立下载与完整性校验**（下载至本地忽略目录 `test-results/release-v1.2.0/`）：
  - [DevLearn-v1.2.0-win-x64.zip](https://github.com/byless91/DevLearn/releases/download/v1.2.0/DevLearn-v1.2.0-win-x64.zip)：**88,934,581 字节**（84.81 MiB），实测 SHA-256 为 `9f99a53a4947805f1d29b0f636a36275f698e8bf71eeaa7de557911943ef18d0`，与 `.sha256` 文件及 GitHub Release API 记录完全一致。
  - [DevLearn-v1.2.0-win-x64.zip.sha256](https://github.com/byless91/DevLearn/releases/download/v1.2.0/DevLearn-v1.2.0-win-x64.zip.sha256)：**94 字节**，实测 SHA-256 为 `a714e0b6461cc2f19d34bd0ec349f37dbc82b13edc1aa768932461f8a4c69d19`，与 GitHub Release API 记录完全一致。
  - 逐项扫描正式 ZIP 全部 **17,284 个条目**，零 `__pycache__`/`.pyc`/`.venv`/构建机路径/凭据残留；统一换行符比对 21 个后端文件（`serve.py` 与 20 个 `backend/app/*.py`）、12 个前端静态产物、3 个 Worker 产物、41 个内容文件及启动脚本 `DevLearn.cmd`，全部与工作树一致；`README-便携版说明.txt` 包含纠偏后的「左下角『导师设置』」说明。
- **零系统 Python/Node PATH 中文空格目录启动与升级演练**：
  - **全新安装冷启动**：`serve.preflight`、内置 `runtime/node/node.exe`、配对、`/api/health` 就绪总耗时 **2,469.6 ms**（服务线程 **672.0 ms**）；内置 Python 练习检查通过；离线首问 **78.3 ms** 首段可见、**171.6 ms** 完成；`expressionStyle == "plain"` 默认生效。
  - **同目录换空库热重启**：配对就绪 **1,073.8 ms**（服务线程 **629.2 ms**）；离线首问 **95.3 ms** 首段、**186.5 ms** 完成。
  - **`v1.1.0 → v1.2.0` 升级与恢复**：旧 `tutor_preferences` 无缝回退 `"plain"` 并保留原服务商配置；图谱正确区分 `mastered`（`agent`）与 `contacted`（`mini`、`messages`、`loop`）；P33 取消完成保留旧笔记与历史；P34 知识点自检正常；在线备份（139,264 字节）+ 便携 CLI `--restore` 拒绝非空目录并成功恢复至中文空格新空目录，原库哈希未变。
- **已知边界与归档原则**：未调用外部真实模型，未占用本机日常 `8765` 端口或个人数据目录，未做移动端与代理网络专项。本归档提交不移动已发布的 `v1.2.0` 标签。



