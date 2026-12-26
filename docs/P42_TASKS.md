# P42 阶段任务书：Agent 教学质量、运行可靠性与知识协作闭环

- **阶段状态**：`已批准实施`
- **起始提交**：`7834f38`（`main`，P41 用户签核完成）
- **批准日期**：2026-12-26（采纳独立复核建议并收紧 P42 范围后由用户批准）
- **协作分工**：规划、独立复核、文档登记与提交流水由主会话负责；全部业务源码、测试与契约生成统一派发给长期执行子代理 `DevLearn Persistent Executor` 实施。

---

## 1. 阶段目标

在保持 **P40、P41 已签核成果完整、零新增运行依赖、零 SQLite 表结构升级（维持 v15）** 的前提下，围绕「真实学习效果、执行可靠性与可控知识协作」分 5 批推进：

1. **P42-0（P40/P41 补充修订，最高优先）**：关闭独立复核证实的 6 项数据安全、上下文一致性与交互语义缺陷（Wiki 版本强绑定、专区升级节点解绑、题卡长作答禁静默截断、知识引用与实际注入 1:1 一致、卡片动作语义与附带提示、结构基线防放宽校验）。
2. **P42-A（量化 Eval 门禁与知识召回升级）**：先建立固定评测语料与三层门禁（确定性红线 100% + RAG Recall@6 / MRR / 前置误区召回率 / 无关误注入率 / 来源一致率 100% + 手动真实教学抽检模板），先测基线再把 `retrieval.py` 升级为「分通道有限候选 + 统一打分去重 Top-6」，纳入离线 CI。
3. **P42-B（Agent 运行鲁棒性与交互恢复）**：显式收口 Pi SDK 1.6.0 与 Provider 重试预算（防双重重试、401/403/404 快速失败、已输出部分内容后断流保留残片交由用户手动重试、取消立刻中止退避），补齐可操作错误卡片、终态等待防 `409` 的「打断改问」与作用域守卫的「单条排队下一问」。
4. **P42-C（轻量本地可观测与上手体验）**：复用既有 `runId` 扩展运行指标与脱敏 `runs.jsonl`（上下文准备/知识检索/首字/总耗时、检索命中 vs 实际附带条数、重试次数、可选单价费用估算），提供默认折叠的「调用详情」；精简离线首屏导览与显式点击触发的 Ollama 本机探测。
5. **P42-D（零依赖只读 MCP 与外部创课闭环）**：在独立 `mcp/` 目录交付纯标准库只读 stdio MCP Server（4 个白名单工具，复用后端只读检索，默认仅公开教材与进度，个人 Wiki/卡片须显式 `--allow-personal` 放开），并以联合 P39 `devlearn-creator` Skill 完成「按学习进度生成可导入课程包 → DevLearn 预览导入」闭环验收。

---

## 2. 范围、取舍与新增文件理由（对齐 [D-08](DECISIONS.md)）

### 2.1 明确纳入与不纳入边界

- **维持零新运行依赖**：[backend/pyproject.toml](../backend/pyproject.toml) 保持 3 个运行依赖（`fastapi`、`uvicorn`、`pydantic`）；`agent/package.json` 锁定 Pi SDK `1.6.0` 不变；`frontend/package.json` 不增新包。
- **维持 SQLite `v15` 不变**：可选模型单价（`inputPricePer1M`、`outputPricePer1M`、`priceCurrency`）存入既有 `Preferences` JSON（`tutor_preferences` 表）；调用阶段耗时与 RAG 计数写入既有 `State.metrics` 与脱敏 `runs.jsonl`。
- **明确暂缓（不纳入 P42）**：
  - OTLP 远程导出（对个人本机学习工具收益偏低，避免新增网络配置与后台发送链路）；
  - 独立 `request_id` 与第二套 `traces.jsonl`（复用既有 `runId` 与 `runs.jsonl` 即可打通全链路排错）；
  - Agent 自主多轮只读检索工具（避免破坏 D-01 单向 JSONL 或推高首字延迟）；
  - 独立向量数据库、PostgreSQL、多任务并发 Worker。

### 2.2 计划新增文件说明（每个新文件对应独立职责或避免推高 26 个结构热点）

| 计划新增路径 | 唯一职责与为何不能塞入现有文件 | 结构护栏约束 |
|---|---|---|
| `frontend/src/TutorResilience.tsx` | 承接错误恢复卡片、排队下一问条、默认折叠的「调用详情」展示（P42-B/C），避免 `Tutor.tsx`（2044 行）与 `TutorThread.tsx`（1256 行）突破结构基线 | ≤ 600 行、≤ 200 行/函数、≤ 25 `useState` |
| `test/eval/run_rag_eval.py` 与 `test/eval/rag_corpus.json` | 确定性个人知识库 RAG 离线量化评测脚本与固定语料（直接测 Python `retrieval.py` + SQLite FTS5，无法与纯 Node 的 `run_eval.mjs` 混写） | 测试资产，100% 离线 |
| `mcp/devlearn_mcp.py` 与 `mcp/README.md` | 独立进程运行的只读 stdio MCP Server 与配置说明；需零依赖脱离 FastAPI 常驻进程按需拉起，必须独立入口 | ≤ 450 行、≤ 150 行/函数 |
| `test/test_mcp_server.py` | MCP 协议 JSON-RPC、只读授权边界与联合 `devlearn-creator` 闭环测试 | 100% 离线 |

---

## 3. 分批实施计划与验收标准

### P42-0：P40 / P41 补充修订（最高优先）

| 编号 | 修订内容 | 涉及文件 | 可观察验收条件 |
|---|---|---|---|
| **R1** | Wiki 确认写入改传 `result.currentRevision`；当页面 `node.personal.revision !== result.currentRevision` 时即时标注旧预览已失效并禁用覆盖，提示重新整理 | `frontend/src/PersonalWikiAssist.tsx`、`test/author_browser.mjs` | 生成 Wiki 预览后追加导师摘记，旧预览显示失效提示且不可写入；绕过前端直接传旧 `revision` 调用 `PUT` 返回 `409` 且不覆盖新摘记 |
| **R2** | 专区包覆盖升级事务中，计算旧图谱与新图谱移除节点差集，调用 `unbind_nodes_memory(db, target_zone_id, removed_ids)` 解绑关联 `memory_cards` 并同步清理对应 FTS5 索引 | `backend/app/zone_bundles.py`、`test/test_memory.py` | 节点仅有记忆卡片无教材/笔记时覆盖升级移除该节点：卡片正文保留、`node_id` 置空、`knowledge_fts` 同步刷新且不再出现孤立节点指向 |
| **R3** | 题卡作答（`self_test_review`）上限放宽至 **3,000 字**（普通提问维持 1,500 字），作答框实时显示字数；超限时保留完整输入、禁用发送并给出明确提示，**移除 `.slice(0, MAX_QUESTION_CHARS)` 静默截断** | `backend/app/runs.py`、`frontend/src/LessonReading.tsx`、`frontend/src/Tutor.tsx`、`test/test_runs.py` | 输入 2,000 字题卡作答完整送达导师点评不截断；输入 3,100 字保留文本并拦截提示；普通自由提问仍严格执行 1,500 字上限 |
| **R4** | 个人知识注入改为**按条目**受动态上下文预算约束（同时预留 Worker XML 标签与 JSON 序列化余量），保证最终写入 `run.knowledge_hits` 与模型实收 `<personal_knowledge_context>` 条目 1:1 一致；前端文案改为「本轮已附带 N 条个人知识」 | `backend/app/retrieval.py`、`backend/app/context.py`、`backend/app/runs.py`、`agent/src/session.ts`、`frontend/src/TutorMemoryStrip.tsx`、`test/test_retrieval.py` | 在极紧凑预算下裁剪个人知识时，`len(run.knowledge_hits)` 严格等于实际注入给模型的条目数；若整块被预算舍弃，`knowledgeHits` 为空 |
| **R5** | 按卡片类型区分动作语义：`misconception` 显示「标为已掌握 / 重新激活」；`preference` 显示「停用 / 启用」（复用 `archived`/`active` 状态，不出现「标为已掌握」）；`insight` / `qa` 显示「编辑 / 归档（恢复）」；折叠态「本轮附带」在开启知识库且非隔离场景时明示「个人知识库」 | `frontend/src/MemoryVault.tsx`、`frontend/src/TutorMemoryStrip.tsx`、`frontend/src/TutorThread.tsx`、`frontend/src/Tutor.tsx` | 核对「我的知识库」与导师引用条按钮文案符合 4 类语义；折叠态「本轮附带」明确列出「个人知识库」，关闭开关后即时消失 |
| **R6** | `scripts/check_structure.py` 增加 `--check-ratchet <base_baseline_or_git_ref>` 校验，防止新增非核心超限文件进入 `trackedHotspots` 或放宽既有热点阈值，并接入 CI | `scripts/check_structure.py`、`.github/workflows/ci.yml`、`test/test_structure_guard.py`（或已有结构测试） | 构造「新增超限热点」与「热点行数上调」两个反例均返回非零退出码；当前基线通过检查 |

### P42-A：量化 Eval 门禁与知识召回升级

1. **三层评测体系**：
   - **第一层（确定性红线 = 100%）**：关闭知识库 0 检索 0 注入、自检/编课/关系解释严格隔离、已归档/已掌握/历史 `legacy=1` 卡片笔记不参与自动召回、Wiki 旧版本 409 防覆盖、引用来源与实发内容 100% 一致。
   - **第二层（RAG 离线检索质量）**：在 `test/eval/rag_corpus.json` 构建固定语料（涵盖密集当前节点心得、高优前置误区、跨课同名节点、错误术语、长问题、无命中干扰项、大量历史记忆），由 `test/eval/run_rag_eval.py` 测量并输出 JSON/Markdown 报告：
     - 先测量当前 `retrieval.py` 基线，再升级召回策略后记录前后对比；
     - 门禁指标：`Recall@6 ≥ 0.90`、`MRR ≥ 0.80`、前置误区召回率 `≥ 0.90`、无关知识误注入率 `≤ 0.10`、来源一致率 `= 100%`。
   - **第三层（手动真实教学抽检模板）**：在 `test/eval/cases.json` 补充跨课误区纠偏与已掌握不啰嗦样本，继续受 `--live --confirm-live` 双锁保护，不进离线 CI。
2. **召回策略升级（`backend/app/retrieval.py`）**：
   - 从「顺序填满 6 条截断」改为「分通道收集有限候选（全局约束 ≤ 2、本节/前置误区与 Wiki、1-hop 邻接、跨课 FTS5 Top-K）→ 结合问题相关度、误区优先级与图谱距离统一打分去重 → 截取 Top-6（同时保底全局生效约束与高相关相关性门槛，防无关问题硬塞记忆）」。
3. **CI 门禁接入**：
   - 升级 `test/eval/run_eval.mjs` 支持 `--json-out`，并将 `run_eval.mjs` 与 `run_rag_eval.py` 全部接入 `.github/workflows/ci.yml`。

### P42-B：Agent 运行鲁棒性与交互恢复

1. **统一收口 Pi SDK 1.6.0 与 Provider 重试预算**：
   - 在 `agent/src/session-runtime.ts` 显式构造 `SettingsManager.inMemory({ retry: { enabled: true, maxRetries: 2, baseDelayMs: 800, maxAgentDelayMs: 4000, provider: { maxRetryDelayMs: 4000 } } })`，消除应用层与 SDK/Provider 双重重试。
   - **严格语义边界**：
     - `401/403`（`provider_auth`）与 `404`/模型不存在（`provider_model`）零重试快速失败；
     - **一旦已经输出任何 `text_delta` 后发生断流，不再自动重试**（保留已生成残片并提示用户手动重试，杜绝文本拼接污染）；
     - 用户点击取消时立即中止退避等待并进入终态；
     - 在 `observeRun()` 订阅 `auto_retry_start` / `auto_retry_end`，透传 `retry` 事件到前端展示「响应繁忙，正在重试（1/2）」，并计入单轮总超时与重试计数。
   - 验收时必须用本机模拟模型统计 **真实 HTTP 请求次数**（429/503 首次失败第 2 次成功 = 2 次；401 = 1 次；流式半途断开 = 1 次；取消中退避不再发出下一次请求）。
2. **错误恢复卡片 + 打断改问 + 单条排队下一问**：
   - 独立封装于 `frontend/src/TutorResilience.tsx`：
     - 失败回复下提供按错误码分化的恢复动作（「重试」/「打开导师设置」/「切回离线演示」）；
     - 流式输出期间允许继续编辑输入框，提供「打断改问」与「排队下一问」（最多 1 条待发）；
     - **防 `409` 状态机**：点击「打断改问」后先保存待发文本与作用域快照（`canonicalScope` + `mode` + `provider`），调用 `/cancel` 并等待当前 run 抵达终态（SSE / 状态轮询），校验作用域与模型服务商未变化后才自动发起新 run；
     - 排队下一问在切换课程/知识点、切换服务商或当前轮失败时**绝不误发**（保留内容供用户修改、发送或清空）。

### P42-C：轻量本地可观测与上手体验

1. **复用 `runId` 扩展运行指标与脱敏 `runs.jsonl`**：
   - 在 `State.metrics` 与 `runs.jsonl` 扩展轻量字段：`contextMs`、`retrievalMs`、`retryCount`、`ragRetrievedCount`、`ragInjectedCount`、`contextTrimmed`（布尔），并补齐真实 `cost` 估算（仍严格禁止写入任何提问、回复、笔记、源码或密钥）。
   - 在 `TutorSettingsDialog` 与 `Preferences` 增加可选单价配置（`inputPricePer1M`、`outputPricePer1M`、`priceCurrency: "CNY" | "USD"`），未填写时 `cost` 为 `null` 且前端显示 `—`（绝不虚报 `0`）。
   - 在导师回复下提供**默认折叠**的「调用详情」抽屉（耗时分解、检索/实际附带数、重试次数、Token 与预计费用），不增加日常视觉噪音。
2. **离线首屏导览与按需 Ollama 探测**：
   - 离线无配置状态下提供更克制的首屏导览与可点示例问题，明确区分示例演示与真实模型；
   - 新增 `POST /api/settings/tutor/ollama-probe`（**仅由用户在导师设置页显式点击触发**，严格限定 `http://127.0.0.1:11434/api/tags`、超时 ≤ 800 ms、绝不在页面加载或 CI 自动探测），探测到本机模型后一键填入配置。

### P42-D：零依赖只读 MCP 与外部创课闭环

1. **独立只读 stdio MCP Server（`mcp/devlearn_mcp.py`）**：
   - 纯 Python 标准库实现 JSON-RPC 2.0 over stdio（`initialize`、`tools/list`、`tools/call`），直接以只读方式（`?mode=ro`）读取 `learning.db`（不存在时降级读取内置专区/课程），直接复用后端检索与图谱辅助函数，不重复维护检索逻辑、不启后台常驻服务。
   - 暴露 4 个白名单只读工具：`search_knowledge`、`read_topic`、`get_progress`、`trace_prerequisites`。
   - **安全与隐私红线**：默认**仅开放公开教材与学习进度**，个人 Wiki 与记忆卡片默认关闭，仅在显式传入 `--allow-personal`（或 `DEVLEARN_MCP_ALLOW_PERSONAL=1`）时开放；支持 `--zone <zoneId>` 限定专区范围；永久禁止任意 SQL、文件写入、读取密钥文件或返回绝对盘符路径。
2. **联合 `devlearn-creator` Skill 闭环验收**：
   - 编写 `mcp/README.md`（外部 Agent 配置示例与授权边界说明）；
   - 在 `test/test_mcp_server.py` 端到端验证：通过 MCP 读取进度与前置缺口 → 依据输出调用 `skills/devlearn-creator/scripts/devlearn_pack.py` 生成合规课程包 ZIP → 通过 DevLearn 专区包导入预览与确认导入接口成功落库。

---

## 4. 风险与防护

1. **结构基线回弹风险**：当前 26 个热点均处于 P41 零余量下限；新增 UI、Eval 与 MCP 逻辑优先落入独立小文件，触碰旧热点时先抽轻再加逻辑，每批提交前必跑 `scripts/check_structure.py`。
2. **流式重试与取消竞态**：Pi SDK 内部重试定时器与后端 150 s 超时 / 5 s 取消宽限叠加易引发状态不一致；必须在 Node 单测与后端 `test_runs.py` 中用本机 stub 覆盖「429 重试成功」「401 快速失败」「流式半途断流不重试」「退避中途取消立刻终止」与「打断改问等待终态不撞 409」。
3. **离线与隐私底线**：自动化测试与 CI 严格 100% 离线，绝不接触 `127.0.0.1:8765`；Playwright Edge 套件严格串行执行；每批提交前强制跑暂存差异隐私扫描与 Markdown 断链检查。

---

## 5. 交付与验收追踪

- **P42-0**：已独立复验通过（`d703b40`；R1–R6 全部闭合；`ruff` / `pnpm lint` / `check_structure.py --check-ratchet HEAD` / OpenAPI 0 漂移 / `pnpm build` / Eval 18/18 / Node 70/70 / `pytest` 183 passed, 2 skipped / 串行 Edge `--p41` & `--p40` 及 3 张高清截图复核通过）
- **P42-A**：已独立复验通过（`7b8161a`；固定语料 3 专区 40 卡片 18 用例先测基线再升召回：`Recall@6` 0.6923→1.0000、`MRR` 0.7692→1.0000、前置误区召回 0.3750→1.0000、无关误注入 1.0000→0.0000、红线与来源一致率 100%；离线教学 Eval 20/20 + `--json-out` 与 `run_rag_eval.py --check-gates` 均接入 CI；Node 74/74 / `pytest` 186 passed, 2 skipped）
- **P42-B**：已独立复验通过（`fbe7655`；Pi SDK 1.6.0 单层重试收口 + 关闭 Provider 隐藏重试 + 半途断流 0 重试保残片 + 27ms 即时退避取消 + `TutorResilience.tsx` 恢复卡片/终态防 `409` 打断改问/单条排队下一问；`Tutor.tsx` 净减 58 行；`test/retry.test.mjs` 真实 HTTP 计数 7/7、Node 81/81、`pytest` 188 passed/2 skipped、串行 Edge `--p42-b` 及 5 张高清截图复核通过）
- **P42-C**：已独立复验通过（复用 `runId` 扩展 `State.metrics` 与脱敏 `runs.jsonl` 阶段耗时/RAG 附带/重试次数 + `Preferences` 可选单价与 `estimate_run_cost` + `TutorRunDetails` 默认折叠调用详情 + `TutorOfflineGuide` + 防 SSRF 按需 `POST /api/settings/tutor/ollama-probe`；`tutor_settings.py` -10、`runs.py` -12、`TutorSettingsDialog.tsx` -33、`TutorThread.tsx` -34；Eval 20/20、RAG Eval 6/6、Node 81/81、`pytest` 190 passed/2 skipped、串行 Edge `--p42-c` 及 3 张高清截图复核通过）
- **P42-D**：进行中（已派发）
