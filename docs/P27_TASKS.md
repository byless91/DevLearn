# P27 任务书：全站 Markdown 渲染修复、建课 AI 辅助编题升级与跨专区教学能力泛化

- **状态**：`用户已签核`（2026-12-15 用户正式签核 P27）
- **起始提交**：`042075b`
- **视觉参考与技能**：已通读 `frontend-design` 技能（`~/.gemini/config/skills/frontend-design/SKILL.md`），对照 [工作台参考](DevLearn-guide-V1.2/assets/workspace.jpg) 与 [D-05](DECISIONS.md#d-05默认离线演示可插拔-openai-兼容端点与双锁真实评测边界)、[D-06](DECISIONS.md#d-06全站统一浅色暖纸白与桌面端优先覆盖总指导书-91-深色默认)、[D-07](DECISIONS.md#d-07自编排阅读课的草稿修订锁与只读快照发布)、[D-08](DECISIONS.md#d-08个人可维护单仓库克制增量与渐进式抽离)、[D-11](DECISIONS.md#d-11轻量教学辅导跨专区泛化与无画像评测边界p22p24p27) 编制方案。

---

## 1. 目标

围绕用户实测暴露的三类核心短板，分 **A → B → C** 三组顺序交付、独立复验，形成“清晰呈现 → 高价值 AI 编题 → 全专区教学闭环”的完整升级：

1. **P27-A（全站 Markdown 渲染修复）**：彻底解决导师回复与阅读区中 Markdown 表格被拍扁成满屏 `|`、中文标点紧贴 `**加粗**` 失效原样露星号、`h1/h2` 标题被剥离黏连正文以及窄栏溢出问题。
2. **P27-B（建课 AI 辅助编题升级）**：打破 AI 编题仅支持简单简答题的局限，全面支持 **Python 代码题 5 件套生成、已有代码题 AI 审题/补边界用例、一键「双向试跑校验」（参考实现全过 + 初始代码未通过）与报错一键回传 AI 修复**；重做建议预览卡片（告别字段拼接纯文本）、补齐快捷出题意图标签、自动感知已配置的真实模型，并支持顺带生成可选的「迁移情境思考题」教学支架。
3. **P27-C（跨专区与跨课程教学能力泛化）**：解除 P22/P24 四级渐进求助与迁移题仅锁死在内置 `Mini Agent` 五章的硬限制，让**任意专区的自编 Python 代码题**自动享有四级排错求助与通过后迁移题追问纠偏；同时在**所有阅读课（含 Vibe Coding 实战入门与自编阅读课）**的「本章自测」中新增「请导师点评」，补齐阅读课的主动练习追问闭环。

---

## 2. 分组范围与实施细则

### 2.1 P27-A：全站 Markdown 渲染修复（前端 + 轻量提示词排版约束）

- **统一安全 Markdown 渲染模块（`frontend/src/markdown.tsx`）**：
  - 引入轻量官方插件 **`remark-gfm`**（配合现有 `react-markdown@10.1.0`），统一启用 GFM 表格与删除线解析；仍严格保持 `skipHtml` + 显式 `allowedElements` 白名单（禁止原始 HTML、脚本、图片与非白名单标签）。
  - 实现纯函数 **`normalizeMarkdownEmphasis(source)`**：跳过围栏代码块（`` ``` `` / `~~~`）与行内代码（`` `...` ``），仅修复 CommonMark 下 CJK 字符与中文/全角标点紧贴 `**...**` 导致的定界失效（如 `是**“看起来正常”式的模糊表述**；`、`在**（可选）**中`），确保加粗稳定生效且不误伤代码片段或乘方表达式；原始文本复制与 P26 划词摘记不受影响。
  - 在 `TutorThread.tsx`、`LessonReading.tsx`、`AuthorAssistant.tsx` 三处统一接入该共享配置：
    - 白名单增补 `table`、`thead`、`tbody`、`tr`、`th`、`td`、`del`；
    - 导师栏与编课问答允许 `h1`/`h2`/`h3`/`h4`，并通过 `components` 将 `h1`/`h2` 安全渲染为紧凑小标题（避免与页面主标题层级冲突或被 `unwrapDisallowed` 剥离黏连）；
    - 通过自定义 `table` 组件包裹 `<div className="md-table-wrap">` 实现水平平滑滚动，配合暖纸白浅灰表头（`#f3f2ee`）、`1px` 细边框与紧凑内边距，确保 300 px 导师栏、1280 px 桌面与原生 125% 缩放下不撑破容器。
- **导师窄栏排版微调（`agent/src/session.ts`）**：
  - 在基础教学系统指令中补充简明约束：在窄侧栏内优先用简短分点列表清晰分段，仅在确需对比时使用不超过 3 列的紧凑表格。

### 2.2 P27-B：建课 AI 辅助编题升级（后端 + Worker + 前端）

- **向后兼容的数据模型扩展（零 SQLite 迁移，维持 `user_version = 14`）**：
  - 在 `backend/app/course.py` 的 `SelfTest` 与 `backend/app/author.py` 的 `DraftQuestion` 中仅追加 2 个可选教学支架字段（默认空串，序列化为空时自动省略，旧草稿、已发布课程与专区包 v1 100% 兼容）：
    - `transferPrompt: str = Field(default="", max_length=600)`（可选：通过本题后的迁移情境思考题）
    - `transferPoints: str = Field(default="", max_length=1200)`（可选：迁移题核对要点，供学习侧导师追问纠偏）
  - 扩展 `AuthorReview`、`ReviewInput`（`backend/app/author.py`）与 `AuthorPrompt`（`agent/src/index.ts`）：
    - `AuthorReview.kind` 扩展为 `Literal["draft", "review", "add_tests", "fix_code"]`（保留原 `"draft"` / `"review"` 完全兼容）；
    - 新增 `exerciseKind: Literal["short_answer", "python_code"] = "short_answer"`（默认简答兼容旧请求）；
    - 新增可选 `testError: str = Field(default="", max_length=1500)`（仅 `fix_code` 携带最近一次试跑报错摘要，拒绝空字符）；
    - `ReviewInput.original` 完整透传 `DraftQuestion`（含代码题字段）；`ReviewResult.exercise` 复用 `SelfTest`（天然校验 `short_answer` 必填 `prompt/answer`、`python_code` 必填 `prompt/starterCode/testCode`）；`checked_review` 继续强校验 `quote in data.material` 防编造脱离正文的题目。
- **Worker 分型出题与审题策略（`agent/src/session.ts` & `agent/src/index.ts`）**：
  - 针对 `python_code` 新增专用提示策略：
    - `draft`：产出完整 5 件套（`prompt` 函数契约说明、`starterCode` 含清晰签名与 `# TODO`、`testCode` 含至少 3 条覆盖正常/边界/异常的 `def test_*()`、`answer` 参考实现、`rationale` 易错点与思路）及可选 `transferPrompt/transferPoints`；
    - `review`：审查已有代码题（签名一致性、初始代码是否泄密、测试是否缺边界/异常、参考实现与测试是否匹配）并给改进版；
    - `add_tests`：保留作者已有题目说明与初始代码，重点补强边界/异常 `test_*` 用例；
    - `fix_code`：依据真实试跑报错 `testError` 定点修复测试脚本或参考实现；
  - 针对 `short_answer` 升级策略：拒绝纯背诵定义题，鼓励结合工程挑错、权衡取舍与边界判断出题，并可选附带 `transferPrompt/transferPoints`。
  - **严格维持 D-05 离线边界**：离线演示模式仍不生成或采纳示例假题，明确引导配置真实模型。
- **建课前端交互与预览重构（`frontend/src/Author.tsx` & `frontend/src/author.css`）**：
  - **自动默认真实模型**：读取 `/settings/tutor` 后，若 `credentialConfigured === true` 且用户未手动切换过模式，自动默认选中 `"real"`；未配置时保持 `"simulated"`。
  - **一键出题方向快捷标签**：在“出题意图”旁按当前题型提供 3 个紧凑胶囊按钮（简答：`挑错排坑` / `工程权衡` / `边界判断`；代码：`核心函数实现` / `补边界用例` / `改错修复题`），点击即填入意图，支持继续编辑。
  - **Python 代码题全链路闭环**：
    - 切至 Python 代码题时开放「按目标生成代码题」「请 AI 审题优化」「AI 补边界测试」；
    - 新增一键**「双向试跑校验」**（复用 `/api/author/drafts/{id}/test-python` 与现有用户可信确认流程，不自动执行未确认脚本）：顺序验证 ① `参考实现` 全部通过、② `初始代码` 至少 1 项未通过（证明非白给题），并清晰展示双状态核验条；若校验未通过，提供**「把报错发给 AI 修复」**快捷入口（走 `fix_code` 预览后确认发送）。
    - 在 AI 返回的 Python 建议卡上，支持**采纳前直接「试跑这份建议题」**（同样走本页可信确认与 `/test-python`），确认测试通过再一键采纳或**仅采纳测试脚本**（`add_tests` 场景）。
  - **结构化建议预览卡片**：彻底替换 `Object.values(...).join("\n")`，按区块清晰展示：原文依据引用 + 「回到材料」、题目说明、初始代码（等宽代码块）、测试脚本（等宽代码块）、参考实现/参考答案、解题思路/判断依据，以及可选的迁移情境题。
  - **草稿表单可选教学支架折叠区**：在自测表单底部增加默认折叠的 `<details>`「进阶：通过后迁移情境题（可选，供 AI 导师追问）」，避免日常编课视觉负担。

### 2.3 P27-C：跨专区、跨课程教学能力泛化（后端 + Worker + 前端）

- **C1 解锁任意专区自编 Python 代码题的 P22/P24 深度教学**：
  - **`backend/app/main.py`**：`/api/exercises/run` 执行自编 `python_code` 测试完成后，同样调用 `manager.record_page_check(owner, course.manifest.id, course.manifest.version, body.step, result.passed, hashlib.sha256(raw).hexdigest())`，复用既有进程内存 `page_passes` / `transfer_issued` 核验，零新表。
  - **`backend/app/runs.py`**：
    - 放宽 `coachAction` 准入范围：允许（a）内置代码课页面练习、（b）任意专区配置了 `python_code` 自测题的章节（含 `diagnose/locate/example/suggest/transfer/transfer_answer/explain`）、（c）配置了 `short_answer` 自测题的章节（仅允许新增枚举 `self_test_review`）；继续严格拒绝绑定磁盘写盘态、图谱/节点态、未通过测试发起 `transfer` 等非法请求（422）。
    - 新增受控只读 `exerciseContext` 随 `Start` 帧传给 Worker（当且仅当当前章节存在 `exercise` 且处于对应教学/问答路径时附带：`kind`、`prompt`、`rationale`、`answer` 仅内部核对、`transferPrompt`、`transferPoints`，严格纳入既有 8000 字符动态上下文预算，绝不写入公开响应或脱敏日志）。
  - **`frontend/src/Tutor.tsx` & `frontend/src/LessonPane.tsx` & `frontend/src/Workspace.tsx`**：
    - 将 `Tutor.tsx` 中 `practice` 判定从写死 `props.project === "mini-agent"` 泛化为 `Boolean(!props.disk && !isNode && !props.showingGraph && props.hasPagePractice)`（覆盖内置 Mini Agent 及所有自编 `python_code` 章节）；
    - 将 `LessonPane.tsx` 中 `onTransfer` 从 `mode === "builtin"` 泛化为 `mode === "builtin" || mode === "custom"`，自编 Python 题全通过后同样展示「换个情境试试」。
  - **`agent/src/session.ts`**：
    - 保留 Mini Agent 五章既有离线线索与题库（零回归）；
    - 对任意自编 Python 题：真实模式下结合 `<exercise_context>`（题目说明/思路/可选迁移题）+ `<recent_test_summary>` + `<current_code_context>` 动态执行四级渐进排错（前两轮不吐完整代码）与迁移题出题/反问纠偏（课程自带 `transferPrompt` 时优先使用，未自带时依据本章目标与题目说明现场出 1 道单变量预测题）；离线模式下返回清晰确定性的通用逐级引导与自检提示（不返回空白或报错）。
- **C2 阅读课（含 `Vibe Coding 实战入门` 及所有自编阅读课）自测题「请导师点评」闭环**：
  - **`frontend/src/LessonReading.tsx`、`LessonPane.tsx`、`Workspace.tsx`、`Tutor.tsx`**：
    - 在 `SelfTest`（`short_answer` 简答自测区）的「查看参考答案」旁增加轻量按钮 **「请导师点评」**（学习者在「我的作答」输入非空文本后可用，空时保持禁用并给出简明提示；试学预览态 `editorial` 下不展示跨栏点评按钮）。
    - 点击后直接向右侧导师发送学习者作答，携带 `coachAction: "self_test_review"`；后端从当前课程快照安全注入该题 `prompt / answer / rationale` 作为内部核对要点（前端无法伪造参考答案），真实模式下导师按统一教学策略执行：**先肯定答对的要点 → 指出漏掉的最关键一处前提或边界并严格只提 1 个最小反问引导补充（绝不直接背诵参考答案）**；若核心要点已答全则直接肯定并补 1 条工程实践边界。
    - 离线模式下给出确定性的分点自查引导（不直接泄密参考答案，提示切换真实模型获得逐点点评）。
    - 点评结果**不自动标记章节完成、不点亮已学徽章**（严格遵守 D-11）。

---

## 3. 取舍与可维护性说明（遵循 D-08，含新增依赖与文件确认项）

| 项 | 决策 | 为何不能直接复用现有结构 / 成本说明 |
|---|---|---|
| **新增运行依赖（需用户确认）** | **`frontend/package.json` 新增 1 个轻量官方依赖 `remark-gfm`** | `react-markdown@10.1.0` 底层已使用 `unified/remark-parse/micromark`，`remark-gfm` 是其官方配套 GFM 插件（处理表格列对齐、单元格内转义 `\|` 与行内代码、删除线最可靠，避免自写脆弱正则解析器）；保持 `skipHtml` + 显式白名单安全边界不变。（若你希望零新增依赖，也可退回自写极简表格插件，但边缘语法兼容度较低。） |
| **新增源码文件（1 个）** | **`frontend/src/markdown.tsx`** | 导师回复（`TutorThread.tsx`）、课程/微课阅读（`LessonReading.tsx`）、编课助手（`AuthorAssistant.tsx`）**3 处真实复用**同一套安全白名单、表格横向滚动包装与中文标点加粗边界预处理；抽成 1 个 ~90 行共享模块可避免 3 处复制分叉，同时不把渲染工具塞进 1200+ 行的 `TutorThread.tsx`。 |
| **SQLite 表结构** | **零迁移（维持 `user_version = 14`）** | `transferPrompt`/`transferPoints` 作为 `SelfTest` / `DraftQuestion` 的可选 JSON 字段存入既有 `course_drafts.document` 与课程包 `manifest.json`，为空时不序列化；自编 Python 题通过态复用现有进程内存 `Manager.page_passes`。 |
| **D-01 协议** | **零新帧类型** | 仅在既有 `Start` 帧扩展可选只读字段 `exerciseContext` 与 `coachAction` 枚举值 `"self_test_review"`，并扩展既有 `AuthorPrompt` 的 `exerciseKind`/`testError`。 |
| **同步清理** | **移除粗糙拼接渲染与冗余硬编码** | 删除 `Author.tsx` 中 `Object.values(...).join("\n")` 拼接展示；解除 `Tutor.tsx` / `LessonPane.tsx` / `runs.py` 中对 `mini-agent` 与 `course.built_in` 的过度硬编码限制。 |

---

## 4. 预计涉及文件

- **P27-A**：`frontend/package.json`、`pnpm-lock.yaml`、`frontend/src/markdown.tsx`（新增）、`frontend/src/TutorThread.tsx`、`frontend/src/LessonReading.tsx`、`frontend/src/AuthorAssistant.tsx`、`frontend/src/style.css`、`agent/src/session.ts`、`test/markdown.test.mjs`（新增单测，覆盖中文标点加粗、表格、代码块保护与 HTML 注入拦截）
- **P27-B**：`backend/app/course.py`、`backend/app/author.py`、`backend/app/runs.py`（核对作者运行校验）、`agent/src/index.ts`、`agent/src/session.ts`、`frontend/src/Author.tsx`、`frontend/src/author.css`、`frontend/openapi.json`、`frontend/src/schema.d.ts`、`test/test_author.py`、`test/author-session.test.mjs`、`test/author_browser.mjs`
- **P27-C**：`backend/app/main.py`、`backend/app/runs.py`、`agent/src/index.ts`、`agent/src/session.ts`、`frontend/src/LessonReading.tsx`、`frontend/src/LessonPane.tsx`、`frontend/src/Workspace.tsx`、`frontend/src/Tutor.tsx`、`frontend/src/style.css`、`frontend/openapi.json`、`frontend/src/schema.d.ts`、`test/test_runs.py`、`test/test_page_exercises.py`、`test/session.test.mjs`、`test/eval/cases.json`、`test/eval/run_eval.mjs`、`test/author_browser.mjs`
- **文档（验收签核后同步）**：`docs/DECISIONS.md`（同步 D-07 / D-11）、`docs/ARCHITECTURE.md`、`README.md`

---

## 5. 主要风险与防护

1. **Markdown 预处理误改代码块或数学/星号文本**：`normalizeMarkdownEmphasis` 必须严格词法跳过围栏代码块与行内反引号代码，仅处理明确的中文/标点定界边界，并用专项单测覆盖 `**` 在代码块、公式、多对加粗、嵌套引号下的行为；安全上维持 `skipHtml` + 白名单，不引入 XSS。
2. **建课双向试跑与采纳前试跑的代码执行安全**：自编 Python 测试脚本以当前 Windows 用户权限运行（D-03 / P20-A）。双向试跑与建议题试跑**必须**经同一页面显式信任确认后才允许调用 `/api/author/drafts/{id}/test-python`，严禁 AI 生成完成后自动静默执行脚本；拒绝未确认请求（422）。
3. **旧草稿、旧课程包与既有 P0/P1 幂等签名兼容**：`SelfTest`/`DraftQuestion` 新增字段均为可选空默认且空值省略；`runs.py` 的 `signature_fields` 与历史回归夹具同步排除新可选默认字段，确保既有测试与历史学习库平滑兼容。
4. **阅读课 `self_test_review` 泄露参考答案或绕过校验**：参考答案只由后端从课程快照直接注入 Worker 动态系统提示，不信任前端传入的答案文本；未配置简答题或作答为空时返回 422；不自动写课程进度或已学标记。

---

## 6. 可观察验收条件

1. **P27-A（Markdown 渲染）**：
   - 复现用户截图同款文本（含 `**“看起来正常”式的模糊表述**；` + GFM 3 列表格 + `##` 标题 + 代码块）：表格清晰渲染为可横向滚动的暖灰表头表格，中文引号加粗正确生效不再露星号，标题层级自然不黏连，300 px 导师栏、1280 px 桌面与 Edge 原生 125% 缩放均无横向页面溢出；原始 HTML 标签仍被拦截。
2. **P27-B（建课 AI 辅助编题）**：
   - 使用本机 `127.0.0.1` OpenAI 兼容桩（100% 离线）验证：① Python 代码题 `draft` 生成 5 件套 + 迁移题并结构化分栏展示；② 采纳前试跑建议题与草稿「双向试跑校验」（参考实现全过 + 初始代码未通过，均需显式信任确认）；③ 试跑失败时一键「把报错发给 AI 修复」（`fix_code`）闭环；④ 已有代码题 `review` 与 `add_tests` 补边界用例；⑤ 简答题快捷意图标签、原文引用核验与离线模式不可采纳护栏无退化；⑥ 已有草稿发布与专区包导入导出向后兼容。
3. **P27-C（跨专区教学能力泛化）**：
   - **自编 Python 代码题**：在非 `mini-agent` 专区发布一道自编 Python 题，走通「运行测试失败 → 点失败用例问导师排查 → 出现四级递进求助（排查/再给提示/看小例子/看局部建议）→ 修复后全部通过 → 出现并点击「换个情境试试」→ 输入预测回答触发 `transfer_answer` 反问纠偏 → 点击「查看解释」」完整闭环；验证未通过时请求 `transfer` 返回 422、改代码后旧通过态失效。
   - **阅读课自测点评**：在 `Vibe Coding 实战入门` 第 1 章的「本章自测」输入学习者作答，点击「请导师点评」发送 `coachAction: "self_test_review"`，验证离线确定性自查引导与本机桩下后端注入内部核对要点 + 不直接背诵答案约束，且章节进度与已学徽章保持不变；空作答禁用且非法请求返回 422。
4. **全量离线回归**：
   - `pnpm.cmd build`、OpenAPI 契约导出与 `--check`、`node test/eval/run_eval.mjs`、全量 Node 单元测试（含新增 `markdown.test.mjs`）、全量离线 `pytest test --ignore=test/test_launcher.py`、串行桌面 Edge 浏览器回归（1440 px / 1280 px / 原生 125% 缩放 + 截图核对）与入库隐私扫描全部通过。

---

## 7. 实施交付与独立复核验收记录（2026-12-15）

### 7.1 交付摘要、D-08 克制核查与复核修补

- **基线核查**：仅引入经批准的 1 个轻量官方前端依赖 `remark-gfm@^4.0.1` 与 1 个 3 处复用的共享模块 `frontend/src/markdown.tsx`；**零 SQLite 表迁移（`user_version` 维持 `14`）、零新数据表、零 D-01 JSONL 帧类型新增**；已彻底清理 `Author.tsx` 中旧的 `Object.values(...).join("\n")` 粗糙拼接并解除 `Tutor.tsx` / `LessonPane.tsx` / `runs.py` 中对内置 `mini-agent` 的过度硬编码。
- **独立复核与实测检出并当场修复的 3 处真实问题**：
  1. **自定义课程章节 ID 碰撞守卫（`agent/src/session.ts`）**：初版以 `clues[cmd.context.step]` / `transfer[cmd.context.step]` 按章节 ID 匹配，若自定义 Python 课程恰好包含名为 `tools` / `loop` 等章节 ID 会误命中内置 Mini Agent 题库。复核后新增 `isBuiltinMiniAgent(cmd)` 显式守卫并补齐碰撞回归单测。
  2. **建课助手模式与 D-05 离线默认对齐（`frontend/src/Author.tsx`）**：初版在检测到本机旧凭据时会将全新浏览器会话自动切入 `"real"`，导致 `--assistant` 回归失败并违背 D-05 首次离线默认护栏。复核后改为与导师栏共享 `localStorage["devlearn.tutorMode"]`：全新会话默认 `"simulated"`（离线演示），一旦用户在导师或建课中启用真实模型且凭据就绪，再进入建课页即自动延续真实模型，无需每次重选。
  3. **用户实测真实模型建课稳健性补丁（`agent/src/session.ts`、`backend/app/author.py`、`frontend/src/AuthorAssistant.tsx`、`frontend/src/Author.tsx`）**：实测 `DoCode / deepseek-v4.1-flash` 生成 Python 代码题时曾因输出上限 `maxTokens: 4096` 被截断（`invalid_author_result`）、上游中断缺专门文案（`provider_error`）以及空占位题渲染空白「当前题目」卡片。已将 `createProviderRuntime` 输出上限按窗口动态提升至 `Math.min(8192, Math.max(4096, Math.floor(contextWindow / 4)))`（32K 窗口为 `8192`）并精简提示词；`checked_review` 支持提取带说明文字的 JSON 围栏并统一 `\r\n` 换行校验；`review_input` 与前端预览自动过滤全空占位题；`authorErrorLabels` 补齐 `provider_error` / `model_unavailable` / `worker_exited` 与截断说明。
- **关键 TypeScript 调用链与涉及类型**：
  - **P27-A 全站 Markdown**：`Markdown` → `markdownRemarkPlugins` (`[remarkGfm, remarkCjkStrong]`) → `chatMarkdownElements` / `readingMarkdownElements` / `editorialReadingMarkdownElements` + `MarkdownTable` / `CompactH1` / `CompactH2`（零 `\u200B` 污染，严格保留 `skipHtml` 与 `unwrapDisallowed`，统一接入 `TutorThread.tsx`、`LessonReading.tsx`、`AuthorAssistant.tsx`）。
  - **P27-B 建课 AI 编题**：`AuthorReview` (`kind: "draft" | "review" | "add_tests" | "fix_code"`, `exerciseKind`, `testError`) → `POST /api/author/drafts/{id}/prepare-review` → `ReviewInput` → `POST /api/author/drafts/{id}/tasks` → `Start.author: AuthorReviewPrompt` → `authorReviewPolicyFor(author)` → `checked_review(text, data)` → `ReviewResult` (`SelfTest` 含可选 `transferPrompt` / `transferPoints`) → `ExercisePreviewCard` + `PendingPythonAction`（单跑 / `runDualPythonCheck` 双向校验 / `runSuggestionPythonTest` 采纳前试跑均走显式 `pythonTestTrusted` 门控）→ `POST /api/author/drafts/{id}/adopt`（支持 `testsOnly`）。
  - **P27-C 跨专区教学泛化**：
    - 自编 Python 题：`POST /api/exercises/run`（`manager.record_page_check`）→ `Workspace` (`hasPagePractice`) → `Tutor` (`practice`) & `LessonPane` (`mode === "custom"` 开放 `onTransfer`) → `POST /api/runs`（服务端构造只读 `exerciseContext`，绝不下发 `python_code.answer`）→ `Start.exerciseContext: ExerciseContext` → `buildDynamicContextBlocks` (`<exercise_context>`) → `buildDynamicSystemPrompt` / `simulateCourseGuidance`。
    - 阅读课自测点评：`LessonReading` (`SelfTest`「请导师点评」) → `LessonPane.onReviewSelfTest` → `Workspace` → `TutorControls.reviewSelfTest(attempt)` → `POST /api/runs` (`coachAction: "self_test_review"`，服务端内部注入 `short_answer.answer`，拒绝空输入/测试参数，不改进度) → 非剧透单问反问点评。

### 7.2 独立复核实际命令与结果（100% 离线）

| 验证项 | 实际命令 | 结果 |
|---|---|---|
| 生产构建 | `pnpm.cmd build`（`devlearn-agent` `tsc` + `devlearn-web` `tsc --noEmit && vite build`） | 通过（Exit 0） |
| OpenAPI 契约检查 | `pnpm.cmd --filter devlearn-web exec openapi-typescript openapi.json -o src/schema.d.ts --check` | 通过（Exit 0） |
| 离线教学评测 | `node test/eval/run_eval.mjs` | **16/16 PASS**（含 2 条跨专区新用例） |
| 全量 Node 单元测试 | `node --test test/markdown.test.mjs test/eval/eval.test.mjs test/hash-route.test.mjs test/session.test.mjs test/teaching-settings.test.mjs test/approval.test.mjs test/author-session.test.mjs test/dev-proxy.test.mjs` | **53/53 PASS**（0 fail） |
| 全量离线后端测试 | `backend\.venv\Scripts\python.exe -m pytest test --ignore=test/test_launcher.py -q` | **134 passed, 2 skipped** |
| Edge 串行回归 `--p27` | `DEVLEARN_BROWSER_RESULT_DIR=test-results/p27-verify node test/author_browser.mjs frontend/dist --p27` | 通过（A/B/C 全链路 + 1440/1280/原生 125% 缩放） |
| Edge 串行回归 `--assistant` | `DEVLEARN_BROWSER_RESULT_DIR=test-results/p27-verify node test/author_browser.mjs frontend/dist --assistant` | 通过（既有建课、发布、离线演示护栏与本机桩审题采纳全绿） |
| Edge 串行回归 `--p22` | `DEVLEARN_BROWSER_RESULT_DIR=test-results/p27-verify node test/author_browser.mjs frontend/dist --p22` | 通过（Mini Agent 五章教学与迁移题零回归） |
| Edge 串行回归 `--p26` | `DEVLEARN_BROWSER_RESULT_DIR=test-results/p27-verify node test/author_browser.mjs frontend/dist --p26` | 通过（划词摘记与知识点教材/笔记页签零回归） |
| Edge 串行回归 `--workbench-visual` | `DEVLEARN_BROWSER_RESULT_DIR=test-results/p27-verify node test/author_browser.mjs frontend/dist --workbench-visual` | 通过（全站视觉、P21-C 授权取消与 `#pair=` 自动配对零回归） |
| 入库隐私扫描 | 扫描全部工作区 diff 与新增文件 | `PRIVACY_SCAN_CLEAN` |

### 7.3 截图核对与未验证项

- **已逐张审阅截图**（留存本机 `test-results/p27-verify/`，不入库）：
  - `p27a-markdown-1440.png` / `p27a-markdown-1280.png` / `p27-native-125.png`：300 px 导师栏 3 列 GFM 表格表头与细边清晰、中文引号加粗无裸露星号、删除线与代码块完整受保护、零横向溢出；
  - `p27b-author-dual-check.png`：建课 Python 代码题双向试跑校验双绿卡、可选迁移情境题折叠条（`已填`）、快捷意图胶囊与 3 项 AI 代码题入口布局紧凑清晰；
  - `p27c-reading-selftest-review.png`：`Vibe Coding 实战入门` 第 1 章自测区「请导师点评」与「查看参考答案」并列，右侧导师分步自查不泄答案且进度保持 `0 / 3`；
  - `p27c-custom-python-transfer.png`：非 Mini Agent 专区的自编 Python 题 3/3 通过后展示「换个情境试试」，右侧完整走通迁移题提问、预测作答与核对思路。
- **未验证项说明**：按 Windows 本机约定跳过 `test/test_launcher.py`、`test/browser.mjs`、`test/launcher_browser.mjs`（保留 `127.0.0.1:8765` 日常运行实例）；未触发任何外网付费真实模型调用（真实协议链路经本机 `127.0.0.1` OpenAI 兼容桩验证）。

### 7.4 独立复核验收建议与用户签核

- **验收建议**：**通过（建议用户签核 P27）**。
- **用户签核**：2026-12-15 用户完成本机实测与稳健性补丁复验后，明确回复「签核」。已同步更新 `docs/DECISIONS.md`、`docs/ARCHITECTURE.md`、`README.md`、`AGENTS.md` 与 `docs/PHASE_INDEX.md`，通过暂存隐私扫描后提交并推送至 `origin/main`。P27 正式结项。
