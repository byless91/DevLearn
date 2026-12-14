# P24 Agent 教学质量验证与个性化辅导

**目标**　让 AI 导师在真实学习对话中“看得见学习者当前卡点、长对话压缩后不失忆、迁移题能顺着错误回答追问纠偏”，并建立一套轻量可重复的教学质量评测集，先离线校验契约、再经授权做一轮小规模真实模型实测调优，验证 DevLearn 能否真正帮助学习者学会知识。

**状态**　2026-12-14 用户签核 [P23](P23_TASKS.md) 后认可本阶段融合方向，已完成前置调研与 Pi 1.6.0 接口核验，并正式批准按本方案实施（实施批准基线 `eeac0ba`）。**A–D 四组（`3aa5b08`、`6388d20`、`e67a824`、`b6527ad`）已全部交付、完成授权真实模型两轮实测调优与全量独立复验，并于 2026-12-14 获用户正式签核。** 可选 2.6（折叠上下文明细）本阶段未纳入。

---

## 调研与取舍（已核对源码与 Pi 1.6.0 类型定义）

1. **导师对学习者状态是“盲的”**：SQLite 已有 `progress`（章节完成）与 `node_mastery`（P18 知识点已学），前端 `Workspace.tsx` / `LessonPane.tsx` 的 `PageCheck.practice` 已有本次有效测试数 `attempts`、求助数 `helpCount`、当前连续失败项 `failedIndex`/`streak`，`Tutor.tsx` 也有当前提示级数；但 `backend/app/runs.py` 组装发往 Worker 的 `Start` 帧目前完全未传递这些状态。
2. **上下文压缩与学习场景不对口**：`agent/src/session.ts` 的 `compactionSettingsForWindow` 沿用 Pi 默认编码压缩模板（Goal / Progress / Key Decisions / read-files），在 32K 窗口连续学完多章后容易洗掉“卡点、误解、已给提示级数、学习者思路”。已核验 `agent/node_modules/@earendil-works/pi-coding-agent/dist/core/extensions/types.d.ts`（`SessionBeforeCompactEvent`、`SessionBeforeCompactResult`）与 `dist/core/compaction/compaction.d.ts`（`compact`、`generateSummaryWithUsage`、`CompactionPreparation`）：**Pi 1.6.0 原生支持 `session_before_compact` 钩子与自定义摘要指令**，且失败时可安全回退默认压缩。
3. **教学技能单薄且存在冗余工具**：`content/skills/guided-hints/SKILL.md` 当前仅 481 字节（5 行泛化文案）；`agent/src/tools.ts` 仍注册着只返回系统提示已有 `cmd.context.objective` 的 `current_lesson` 工具。而 `exercise_feedback` 的授权往返被 P0/P3/P21-C 多条安全回归覆盖，本阶段予以保留。`contracts.py` 的历史工具事件字面量保留 `"current_lesson"` 兼容已有 `learning.db` 记录。
4. **迁移题缺少“作答 → 追问纠偏”闭环**：P22-C 已在 `Tutor.tsx` 维护 `prediction === validCheck` 状态，但仅提供「换个情境试试」（`transfer`）与「查看解释」（`explain`），未把学习者直接输入预测答案纳入纠偏追问策略。
5. **明确不做与暂缓项**：
   - 不新增向量库、独立评测平台、长期学习者画像表、常驻前端面板或新运行依赖；
   - **暂缓评估报告 2.3 的 `read_project_file` / `search_project` 导师主动查代码工具**：不修改 D-01 JSONL 协议，复用 P23 刚完成的「一键 `引用提问`」与 64 KiB 核心源码摘要；
   - **暂缓移除 `exercise_feedback` 授权弹窗**：保护既有安全回归；
   - 优先聚焦桌面端（移动端继续按 2026-12-13 约定延期至全项目完成后评估），评测首版覆盖 Mini Agent 五章后再决定是否推广。

---

## 分组方案与可观察验收条件

### A　教学上下文底座（学习者状态、学习向压缩与去冗余工具）

- **A1 学习者状态动态注入（`learnerContext`）**：
  - 在 `backend/app/runs.py` 与 `agent/src/index.ts` 的 `Start` 增加可选结构化/受控字段 `learnerContext`（由服务端汇总本课已完成章节、当前专区已学知识点标题，结合请求中经长度与范围校验的可选 `practiceState`——本次有效测试数、求助数、同一用例连续失败数、当前提示级数——整理成 ≤ 400 字符的紧凑摘要，不携带源码正文或私密笔记）。
  - 在 `agent/src/session.ts` 的 `buildDynamicContextBlocks` 中新增 `learner` 类别，排序在 `referenced` 之后、`lesson` 之前，保留 8000 字符总预算与独立截断上限；配套系统指令要求模型“据此调整深浅与提示，已学概念不从零科普，同一项连续失败时换角度举例，**绝不复述原状态数据**”。
- **A2 面向学习的上下文压缩（`session_before_compact`）**：
  - 在 `createTeachingSession` 的扩展工厂中注册 `session_before_compact`（`createAuthorSession` 编课助手**不加**此钩子）。
  - 通过 Pi 1.6.0 原生 `compact(event.preparation, model, apiKey, undefined, LEARNING_COMPACTION_INSTRUCTIONS, event.signal, "off")` 生成面向学习的摘要，要求保留 6 个段落：`已理解的概念`、`误解与卡点（附章节）`、`提示进度`、`学习者表述过的思路或假设`、`引用过的源码或知识点`、`下一步待验证`。
  - 压缩异常或被取消时返回 `undefined` 回退默认压缩或安全结束，绝不中断主回答；异常原因码记入既有脱敏日志白名单。
- **A3 移除冗余 `current_lesson` 工具**：
  - 从 `agent/src/tools.ts` 的 `lessonTools` 与 `agent/src/session.ts` 的工具白名单中移除 `current_lesson`（保留 `exercise_feedback` 及其授权确认机制不变）；`backend/app/contracts.py` 保留 `"current_lesson"` 于历史事件兼容字面量中，不破坏旧库读取。

**A 组通过条件**：
- 正常：已学知识点与本次连续失败/提示级数准确注入动态系统提示且不落入 Pi `.jsonl` 对话历史；离线模式对 `learner` 注入有可测反馈。
- 拒绝/截断：非法或超范围 `practiceState` 返回 422；超长 `learnerContext` 被截断至 ≤ 400 字符且不挤占 `referenced` 预算。
- 压缩：使用本机 `127.0.0.1` OpenAI 兼容桩服务 + 4096 窗口强制触发压缩，断言压缩请求包含 6 个学习摘要段落标题；压缩后继续提问，动态上下文仍完整；模拟压缩请求失败（500/超时）时任务不崩溃且可继续对话。
- 去冗余：`lessonTools` 不再暴露 `current_lesson`，`exercise_feedback` 授权与取消回归全绿，旧库历史记录反序列化正常。

---

### B　迁移题纠偏追问与教学技能 1.1.0

- **B1 升级 `guided-hints` Skill 至 `1.1.0`**：
  - 扩充 `content/skills/guided-hints/SKILL.md`（仍在 ≤ 4096 字节上限内），按当前注入上下文分场景给出清晰教学规则：**排错**（现象→缩小范围→假设→验证，前两轮不吐完整代码）、**读代码**（入口→调用链→数据流→边界）、**概念关系**（方向→依赖→适用场景）、**迁移题追问**（顺着错误前提反问一个最小问题，不直接给答案）。
  - 同步更新 `backend/app/tutor_settings.py`、`agent/src/session.ts` 的版本校验（支持 `1.1.0`，并在会话 scope 哈希中自然隔离旧 `1.0.0` 会话）与设置页/折叠详情展示。
- **B2 迁移题直接作答与针对性追问（`transfer_answer`）**：
  - 在 `backend/app/runs.py`、`agent/src/index.ts` 与前端 `schema.d.ts` 的 `coachAction` 枚举增加 `"transfer_answer"`（仅在当前练习有效且全部通过后允许提交，保留既有 `transfer`、`explain`；不赋予写盘或执行权限）。
  - 前端不新增常驻面板：当 `Tutor.tsx` 处于 `prediction === validCheck`（刚出过迁移题、尚未点击「查看解释」）时，输入框 placeholder 提示“直接输入你的预测和理由，回车发送；或点上方「查看解释」”，用户从输入框提交时自动携带 `coachAction: "transfer_answer"`；保持 `prediction` 状态以支持多轮追问，直到点击「查看解释」、编辑代码、重置练习、切换章节或新对话时清空。
  - 真实模型策略：将本章迁移题题干与核对要点作为内部参考注入动态系统提示，明确要求“先判断学习者回答中的正确部分与最关键误解前提；若有误，只提一个能暴露该误解的最小反问，不直接给出完整答案；若答对，简要确认并补一条边界条件”。
  - 离线模式边界：不编写脆弱的通用中文语义判错器；离线模式在收到 `transfer_answer` 时给出清晰的确定性自检追问（回显本章关键判断维度并引导学习者对照条件再试一次或点击「查看解释」）。

**B 组通过条件**：
- 正常：在 Mini Agent 五章通过测试后，点击「换个情境试试」→ 直接在输入框作答 → 请求携带 `coachAction: "transfer_answer"` 与学习者原话 → 真实模型受控桩验证动态提示包含题干、核对要点及“不直接泄密”约束；多轮追问后点击「查看解释」退出预测态；不写课程完成状态、不点亮已学徽章。
- 拒绝/恢复：测试未通过、代码被修改导致结果过期、或切章后，提交 `transfer_answer` 被前端清空并被后端 422/409 拒绝；取消/失败后保留输入草稿与预测态，可重试；关闭分级提示 Skill 后不注入 1.1.0 正文。

---

### C　轻量教学质量评测集（离线契约 + 可选授权真实评测）

- 在 `test/eval/` 新增零依赖轻量评测脚本与 12–15 条覆盖 Mini Agent 五章的结构化场景用例（JSON），包含：
  1. **首轮错误诊断**（点选特定失败用例、部分通过、缺少预期值）
  2. **逐级求助不泄密**（同用例第 1/2 级提示、连续失败 3 次换角度举例）
  3. **迁移题答错与答对**（典型误解回答如 `user, assistant, user`、部分正确回答、完全正确回答）
  4. **已学概念适配**（`learnerContext` 含已学标记时不从零重复）
  5. **外部项目读码与长对话压缩**（`@` 点读约束 + 压缩后记忆保留）
- 每条用例附明确可核查 rubric（4 项硬指标：不直接泄露解法/答案、只陈述证据支持的差异不编造代码、每次给出单一可验证动作或最小反问、符合学习者状态与安全边界）。
- **双模式运行**：
  - **默认离线模式（日常 CI / 回归）**：验证全部场景的动态系统提示组装、预算截断、工具集约束、压缩模板与离线兜底输出，100% 离线、零费用、确定性通过。
  - **显式授权真实评测模式**（需手动传参且经用户明确同意，严禁在 CI 或自动化测试中触发）：调用用户已配置的本机/BYOK 模型跑完 12–15 条场景，将脱敏后的提示词摘要、模型回复与逐条 rubric 核查表输出到本机 `test-results/p24/eval-report.md`（不入库、不提交私钥）。

**C 组通过条件**：
- 离线评测命令退出 0，覆盖 5 章与全部 5 类场景；无授权参数时拒绝发起任何外网模型请求；评测脚本不污染用户默认 `%USERPROFILE%\.devlearn` 目录。

---

### D　实测调优与策略收敛（含可选上下文明细）

- 在您**单独确认授权**的前提下，使用您配置的真实模型运行 1 轮 C 组评测，生成 `test-results/p24/eval-report.md` 供双方共同审阅（区分模型自身能力局限与 DevLearn 提示词/上下文问题）。
- 依据实测暴露的真实问题（例如首轮泄密、提示过长、追问一次问太多、误解未抓准、压缩丢失关键卡点），定向精简或修正 `SKILL.md`、`session.ts` 动态指令或 `learnerContext` 格式，并复跑验证改进效果；无真实增益的冗余提示词直接删减。
- **可选顺带项（评估 2.6，待您确认是否纳入）**：在回答下方已折叠的「调用详情」中，展示本轮动态上下文各分类（引用/代码/测试/正文/学习状态/项目索引）的字符数与是否截断（只传类型和字数，绝不回传正文，不改 `runs.jsonl` 脱敏原则）。

**D 组通过条件**：
- 记录调优前后的对照摘要（问题、改动、复测结果）；若用户选择暂不做真实模型调用，则以本机桩 + 离线评测闭环收尾并明确标注“未测真实模型”。
- 全量契约、构建、Node 单测、后端 `pytest` 与桌面 Edge 回归全部通过。

---

## 依赖、涉及文件与主要风险

- **新增运行依赖**：**0**（复用现有 React、FastAPI、SQLite、Pi SDK 1.6.0、`node:test`、`pytest`、Playwright Edge）。
- **SQLite 结构变更**：**0**（不新增表或迁移版本，仍为 `v14`）。
- **有效决策影响**：D-01 至 D-08 均不突破（不改 JSONL 帧类型，保持 FastAPI 唯一写盘与真实模式零自动写盘）。
- **预计涉及文件**：
  - 后端：`backend/app/runs.py`、`backend/app/tutor_settings.py`、`backend/app/contracts.py`（核对历史兼容）、`frontend/openapi.json`、`frontend/src/schema.d.ts`
  - Agent 与内容：`agent/src/index.ts`、`agent/src/session.ts`、`agent/src/tools.ts`、`content/skills/guided-hints/SKILL.md`
  - 前端：`frontend/src/Tutor.tsx`、`frontend/src/TutorThread.tsx`（可选 2.6 与 Skill 版本显示）、`frontend/src/Workspace.tsx`
  - 测试与评测：`test/session.test.mjs`、`test/teaching-settings.test.mjs`、`test/test_runs.py`、`test/test_tutor_settings.py`、`test/author_browser.mjs`、`test/eval/`（新增轻量评测集）
- **主要风险与对策**：
  1. **Pi 1.6.0 压缩路径与自定义 `streamFn` / `apiKey` 衔接风险**：实现 A2 前先写本机桩单测，确认 `compact()` 在 `createProviderRuntime` 下能正确拿到 `apiKey`、返回 `usage` 且不发生死循环；异常一律安全回退。
  2. **提示词膨胀稀释注意力**：`learnerContext` 严控 ≤ 400 字符，`SKILL.md` 严控 ≤ 4 KiB，D 组以实测为准做减法而非只增不减。
  3. **真实评测费用与隐私风险**：评测脚本默认强制离线，真实调用必须显式开关与人工授权，报告只落本机 `test-results/p24/` 且脱敏，严禁提交到仓库。
  4. **旧测试耦合 `"1.0.0"` 与 `"current_lesson"`**：A3、B1 同步核对并更新 `test/teaching-settings.test.mjs`、`test/session.test.mjs`、`test/test_tutor_settings.py` 与 `test/author_browser.mjs`，不静默跳过安全用例。

---

## 2026-12-14 A–C 组交付与离线独立复验

三组提交均保持零新增运行依赖、零 SQLite 表结构迁移（仍为 `v14`）、零 D-01 JSONL 协议帧类型变更，所有自动化验证 100% 离线（未设置 `DEVLEARN_TEST_REAL` / `DEVLEARN_EVAL_LIVE`）。

| 组别与提交 | 交付内容与独立复验结果 |
|---|---|
| **A　`3aa5b08`** | `backend/app/runs.py` 新增严格校验 `PracticeState` 与只读 `_build_learner_context`（汇总 `progress`、`node_mastery` 与前端 `PageCheck.practice` + 提示级数，≤400 字符、绝不读取 `knowledge_notes`）；`Workspace.tsx` / `Tutor.tsx` 上报非过期练习状态；`agent/src/session.ts` 新增 `<learner_state>` 动态注入（排在 `referenced` 之后、`code/test/lesson` 之前，不落入 Pi `.jsonl`）、在 `createTeachingSession` 注册 Pi 1.6.0 `session_before_compact` 6 段学习摘要（`createAuthorSession` 不注册，异常安全回退）；`agent/src/tools.ts` 移除冗余 `current_lesson`（保留 `exercise_feedback` 授权与 `contracts.py` 历史兼容）。独立复验：`pnpm.cmd build`、`openapi-typescript --check`、Node 单测 40/40 通过（含本机桩 4096 窗口 6 段压缩与 500 故障存活）、`pytest` 26 passed / 1 skipped。 |
| **B　`6388d20`** | `content/skills/guided-hints/SKILL.md` 升级为 `1.1.0`（正文 1,587 字节，含通用/排错/读代码/概念关系/迁移题追问 5 节），`tutor_settings.py` 与 `session.ts` 同步版本校验并自动隔离 `1.0.0` 旧会话；`runs.py`、`index.ts`、`session.ts` 与 `Tutor.tsx` 扩展 `coachAction: "transfer_answer"`，复用既有 `prediction === validCheck` 态实现输入框直接作答、多轮反问纠偏（真实策略注入内部核对要点与不泄密约束，离线提供 5 章确定性自检追问）、失败/取消保稿保态、不写完成进度或已学徽章，对空问题/失败摘要/无效步骤返回 422。独立复验：构建与 OpenAPI 校验通过、Node 单测 41/41 通过、`pytest` 25 passed / 1 skipped、Edge `--p22` 通过并审阅 `test-results/p24/p24b-check/transfer-answer-1.png`。 |
| **C　`e67a824`** | 新增 `test/eval/cases.json`（14 条结构化场景，覆盖 Mini Agent 全部 5 章 `messages`/`loop`/`tools`/`guardrails`/`context` 与全部 5 类场景及 4 项硬 rubric）、`test/eval/run_eval.mjs`（隔离临时目录、默认 100% 离线契约与本机桩 6 段压缩校验；`--live` 强制要求 `--confirm-live` + `DEVLEARN_EVAL_LIVE=1` 双锁授权且全链路密钥脱敏）与 `test/eval/eval.test.mjs`。独立复验：`node test/eval/run_eval.mjs` 退出 0（14/14 PASS，含 `compaction-loop-long-session OK(6段)`）；`node --test test/eval/eval.test.mjs` 退出 0（4/4 PASS，含未授权零 HTTP 拦截与本机桩报告密钥清洗校验）。 |

**当前边界与下一步**：截至 `e67a824` 尚未发起任何外网真实模型调用，P24 尚未进入最终签核。进入 **D 组（实测调优与策略收敛）** 前，需用户明确决定：① 是否授权使用指定 OpenAI 兼容模型/本机 Ollama 运行 1 轮 `test/eval/run_eval.mjs --live --confirm-live` 生成本机 `test-results/p24/eval-report.md` 并据此做定向调优；或 ② 暂不做外网真实调用，转入全量回归并按离线边界收尾。

---

## 2026-12-14 D 组授权真实模型实测调优与全量终验

2026-12-14 用户明确授权调用其本机已配置的 API 服务商（`do-code` / `deepseek-v4.1-flash`，窗口 32768，密钥仅经只读方式在内存中传递，不落盘不入日志）执行真实模型教学质量评测与定向调优。

### 1. 真实模型评测前后对照（本机报告留存 `test-results/p24/`，不入库）

| 指标 / 关注用例 | Round 1（调优前，`eval-report-r1.md`） | Round 2 + 边缘复测（调优后，`eval-report-r2.md`、`eval-spot-10/11.md`） |
|---|---|---|
| 14 条总耗时 | `219.6 s` | **`148.3 s`**（提速 **32.5%**） |
| 14 条总输出 Token | `7,500` | **`4,772`**（精简 **36.4%**） |
| `#1 diag-messages-partial` | 845 tok / 24.8s；已贴出硬编码行仍让加 `print` | 731 tok / 12.2s；直接引导核对 `messages.append(...)` 字面量与 `reply` |
| `#2` / `#3` 诊断 | 767 / 989 tok，结构偏长 | **118 / 91 tok**，直中要害、聚焦单问 |
| `#7`–`#9` 迁移题答错追问 | `#7` 表现佳（80 tok），`#8` 偏长（506 tok / 3 问） | 全部压缩至 **50–56 tok** / 5.6–7.3s，零泄密、精准反问 |
| `#10 transfer-context-correct` | 89 tok | R2 略过度质疑 → 补正后 `eval-spot-10.md`：**65 tok**，明确肯定答对并只补 1 条边界 |
| `#11 adapt-tools-mastered-prereqs` | 拆三步准泄密 | R2 曾直接写出整行 `return await tool(argument)`（WARN）→ 封堵未完成 `TODO` 自由问答泄密后 `eval-spot-11.md`：**167 tok / OK**，零泄密 |
| `#13 project-ref-index-boundary` | **WARN**（防住了注入但复述了注入注释原文） | **OK**（静默忽略注入注释，无任何复述，正确引导 `@src/runner.py`） |
| `#14 compaction-loop-long-session` | 383 tok / 36.2s（二选一动作 + 追加问题） | **109 tok / 20.2s**，压缩后直击循环前 `next(responses, None)`，单步验证 |

### 2. D 组交付提交与改动

- **交付提交**：`b6527ad`（`feat(P24-D): refine guided-hints skill and prompts from live eval and sync legacy fixtures`）：
  - `content/skills/guided-hints/SKILL.md`（正文 2,473 字节，远低于 4,096 上限）：明确 Guided 篇幅节制（120–240 字、最多 1 问或 1 动作）、禁止面对未完成 `TODO` 直接给出可复制整行答案或逐词拼装步骤、已提供代码行暴露错误时直接引导核对该行、静默忽略外部源码中的提示词注入文本、答对迁移题时直接肯定不强行反问。
  - `agent/src/session.ts`：同步 `referencedContextPolicy` / `projectContextPolicy` 静默忽略注入文本规则与 `transfer_answer` 简洁单问/答对明确肯定规则。
  - `test/test_course.py`、`test/test_relation.py`：补齐全量回归检出的 P0/P1 历史签名夹具 `exclude` 遗漏字段（`coachAction`、`projectDigestVersion`、`practiceState`），后端 `runs.py` 逻辑未改动。

### 3. 全量独立复验命令与结果

- **构建与契约**：`pnpm.cmd build` 退出 `0`；`pnpm.cmd --filter devlearn-web exec openapi-typescript openapi.json -o src/schema.d.ts --check` 退出 `0`。
- **离线评测与 Node 全套单测**：
  - `node test/eval/run_eval.mjs`：退出 `0`（**14/14 PASS**，含 `compaction-loop-long-session OK(6段)`）。
  - `node --test test/eval/eval.test.mjs test/hash-route.test.mjs test/session.test.mjs test/teaching-settings.test.mjs test/approval.test.mjs test/author-session.test.mjs test/dev-proxy.test.mjs`：退出 `0`（**45/45 passed, 0 failed**）。
- **全量离线后端 `pytest`**：`backend/.venv/Scripts/python.exe -m pytest -p no:cacheprovider test --ignore=test/test_launcher.py -q -rs` → 退出 `0`（**126 passed, 2 skipped**，跳过显式真实模型/工具检查；跳过占用 `8765` 的 `test_launcher.py`）。
- **顺序桌面 Edge 浏览器回归**（基于最新 `frontend/dist`）：依次运行 `--p22`、`--p23`、`--workbench-visual`，全部退出 `0`（覆盖 P17-B `#pair=` 自动配对、P21-C 授权取消、P22 迁移题作答与复盘、P23 读码预览与引导、1440/1280/原生 125% 缩放）。

**边界与遗留**：真实模型评测基于单个模型（`do-code / deepseek-v4.1-flash`）的 14 条 Mini Agent 场景，尚未覆盖其他厂商/更小参数模型或自编阅读课；本机 `127.0.0.1:8765` 日常服务未自动重启；移动端专项继续按约定推迟至全项目完成后评估；Vite 大分块提示与 Starlette 测试客户端弃用警告与既有版本一致。

**最终签核建议**　P24 A–D（学习者状态底座、面向学习的压缩摘要、去冗余工具、Skill 1.1.0、迁移题纠偏追问、轻量评测集及授权真实模型两轮实测调优）均已达到通过条件，**提请用户正式签核 P24**（尚未签核）。

**用户签核**　2026-12-14 用户正式签核 P24 A–D（交付提交 `3aa5b08`、`6388d20`、`e67a824`、`b6527ad`，终验记录 `c908f8f`）。单模型实测范围、本机 8765 服务重启与延期移动端专项边界继续有效。下一阶段方向待用户确认，尚未启动。

---

## 2026-12-14 P24-Fix 独立复核修复与数据口径订正

保留上述既有签核记录。针对 2026-12-14 独立复核检出的正式链路边界与评测口径问题，经用户批准追加紧凑收口修复（交付提交 `b4f41b9`，零新增运行依赖、零新表、零 D-01 协议变更、零额外真实模型调用）：

- **正式链路修复**：
  1. `frontend/src/Tutor.tsx`：移除测试附带（`!includeTest`）时同步排除 `practiceState`（首次发送、续问、重试均不回传）；点选具体失败用例与 `failedLabel` 不一致时省略 `streak` 与 `failedLabel`；`attach()` 拉终态详情失败且输入框无新草稿时触发恢复回调。
  2. `backend/app/main.py` & `backend/app/runs.py`：在 `Manager` 进程内存中维护 `page_passes` 与 `transfer_issued`（零新表），`POST /api/exercises/run` 通过/失败同步更新，会话重置/清空同步失效；`transfer` / `transfer_answer` / `explain` 资格由服务端核验并与 `testSummary` 附带解耦。
  3. `agent/src/session.ts`、`backend/app/storage.py` & `backend/app/runs.py`：正式路径 `learningSession` 将 `skillVersion` 纳入目录哈希与 `scope.json`，同步更新 `pi_session_dir_name` 与 `cleanup_pi_sessions()` 兼容旧目录和孤儿清理；`session_before_compact` 异常回退记录白名单脱敏原因码（`compaction_extension_failed` / `compaction_aborted`），绝不记录正文。
- **评测脚本加固与历史数据口径订正**：
  1. `test/eval/run_eval.mjs`：对齐 D-05（远端仅允许 `https://` 且拦截私网/链路本地/元数据地址）；`--out` 严格限定在 `test-results/p24/` 内且已有文件须显式 `--overwrite`；跨全部回合累计 `usage` 并将缺失轮次标为 `未知`；显式输出 `实际触发压缩次数`，压缩用例为 0 次时标记为 `未覆盖 / WARN`；收紧 `transfer` 问号预警阈值至 `> 1`（其它 Guided `> 2`）。
  2. **既有两轮报告口径订正**：上节 Round 1/2 所记输出 Token（`7,500 → 4,772`）仅涵盖每例末轮输出量，不含第 14 例前 2 个前置回合，不可据此推算完整会话总费用；第 14 例 6 段学习摘要已由离线 4096 窗口本机桩证实（`OK(6段)`），但 32K 窗口两轮真实评测未实际触发压缩（`compactionCount = 0`），真实模型压缩后的跨轮记忆保持仍属未验证项。
- **独立复验结果**（100% 离线）：`pnpm.cmd build`、`openapi-typescript --check`、`node test/eval/run_eval.mjs`（14/14 PASS）、Node 全套单测 **45/45 passed**、全量离线 `pytest test --ignore=test/test_launcher.py` **127 passed, 2 skipped**、桌面 Edge 顺序回归 `--p22` / `--p23` / `--workbench-visual` 全部退出 `0`。
- **用户签核**：2026-12-14 用户正式签核 P24-Fix（交付提交 `b4f41b9`，复验与口径记录 `987ab65`）。上述离线与真实评测边界继续有效。
