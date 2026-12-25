# P41 个人知识库闭环（记忆卡片 + LLM Wiki + 图谱/FTS5 混合 RAG + 压缩记忆卡）

**用户已签核** · 2026-12-26 · 起始提交 `2781628` · 前置阶段 [P40 已签核](P40_TASKS.md) · 兼容基线为已发布的 `v1.3.0`（SQLite `v14`）与当前源码版。

> 本阶段是 DevLearn 终期攻坚（**P40 → P41 → P42 → P43 / v2.0.0**）的核心产品与 Agent 记忆/检索闭环阶段。目标在不引入独立向量数据库或重型运行依赖的前提下，围绕**低学习成本、完全透明可控、严格隐私隔离**原则，落地「**学习 → 记忆沉淀 → 图谱关联组织 → 混合检索 → 个性化教学**」全链路闭环。

---

## 1. 用户拍板边界与设计原则（2026-12-25）

1. **数据库升版与决策边界（已获批准）**：
   - SQLite 升级 `v14 → v15`：新增 1 张主表 `memory_cards` 与 1 张**零 Trigger、可随时全量重建的派生 FTS5 虚表 `knowledge_fts`**；零新增运行时依赖；
   - 同步修订 [DECISIONS.md](DECISIONS.md) 中的 **D-09**（将 `memory_cards` 纳入私人隔离与个人备份边界，专区包导出永久剔除）与 **D-11**（记录默认开启且可关闭的按需混合 RAG 注入边界，自检/关系/编课等保持硬隔离）。
2. **「我的知识库」主入口（已获批准，方案 A）**：
   - 在左侧主导航栏新增第 4 项 **「我的知识库」**（`学习` / `知识关系图谱` / `我的知识库` / `课程与内容`），Hash 路由为 `#/zone/:zoneId/memory`，默认展示当前专区并支持一键切换「全部专区」。
3. **删除专区 / 移除知识包 / 删节点 / 删课程的数据保护策略（已获批准，方案 A）**：
   - 严禁静默丢弃用户的个人思考与误区：删除节点解绑 `node_id = NULL`，删除课程/项目包解绑 `course_id = NULL, step_id = NULL`，删除自定义专区或移除知识包解绑 `pack_id = NULL, node_id = NULL`（保留原记忆卡片文字为通用卡片，用户可在「我的知识库」自行归档或删除），同时同步维护 `knowledge_fts`。
4. **低心智负担与反臃肿底线**：
   - 不造第 5 套割裂标注系统，全站个人知识沉淀收口为 **2 层**：原子级「记忆卡片」+ 节点级「个人 Wiki（直接升级现有知识点页『我的笔记』）」。
   - 严格遵守 P40 工程止胀护栏（`ruff`、`eslint`、`scripts/check_structure.py`），所有新增文件 ≤ 600 行、单函数 ≤ 150 Py / 200 TS 行、单组件 `useState` ≤ 25；全部既有热点文件只降不升。
5. **协作分工**：
   - 主会话直接负责调研、规划、架构裁决、分批派工与最终独立复验；所有代码实现、类型契约同步与自测严格派发给长期专属执行子代理（`devlearn-longterm-executor`）按 **P41-A → P41-B → P41-C** 有序完成。

---

## 2. 架构取舍与新增文件说明（符合 D-08）

现有热点文件（`storage.py` 604、`runs.py` 1272、`knowledge_notes.py` 709、`session.ts` 1249、`Workspace.tsx` 2827、`Tutor.tsx` 2044、`TutorThread.tsx` 1290、`NodeStudy.tsx` 796）在 [structure_baseline.json](../tooling/structure_baseline.json) 中均已贴紧上限，且个人记忆存储、混合检索、Wiki 合成与知识库 UI 具备独立高内聚职责，因此克制新增以下文件（零新增运行依赖）：

| 新增文件 | 唯一职责 | 为何不直接塞进既有文件 |
|---|---|---|
| `backend/app/memory.py`（≤ 520 行） | `v14→v15` 迁移、纯标准库中文 bigram 分词器、零 Trigger FTS5 同步/重建、全仓生命周期钩子、`memory_cards` CRUD/搜索/总览及 `personal_wiki` 合成路由 | `storage.py`（604/604）与 `knowledge_notes.py`（709/709）已达基线上限，且卡片 CRUD/FTS5 索引属于独立数据与业务边界 |
| `backend/app/retrieval.py`（≤ 320 行） | 图谱 1-hop 拓扑追溯、FTS5 BM25 检索、4 路混合融合排序与 ≤ 1800 字 `<personal_knowledge_context>` 装配 | `context.py` 仅剩 32 行余量且职责应聚焦单轮上下文预算协调，检索引擎独立可单测 Recall/排序逻辑 |
| `agent/src/memory-prompts.ts`（≤ 220 行） | `<personal_knowledge_context>` 安全策略、`personal_wiki` 提示词/离线降级与手动压缩 `compactOnly` 处理 | `session.ts`（1249/1249）与 `index.ts:execute`（190/200）已贴紧上限 |
| `frontend/src/MemoryVault.tsx`（≤ 520 行） | 「我的知识库」总览页：FTS5 秒搜、类型/状态/专区筛选、卡片 CRUD、个人 Wiki 列表直达 | 全新主导航视图，严禁塞入 2827 行的 `Workspace.tsx` |
| `frontend/src/MemoryCardPopover.tsx`（≤ 350 行） | 轻量记忆卡片创建/编辑表单弹窗，复用于 4 个入口（题卡点评存误区、划词/回复存卡、压缩卡转存、节点/知识库新建） | 跨 4 个视图真实复用，独立组件消除重复状态 |
| `frontend/src/PersonalWikiAssist.tsx`（≤ 480 行） | 知识点页「我的笔记」下关联记忆卡折叠清单 + 「AI 整理为个人 Wiki」流式生成 + 强制 Diff 预览确认写入 | `NodeStudy.tsx`（796/796）无余量，独立封装 Wiki Diff 流程 |
| `frontend/src/TutorMemoryStrip.tsx`（≤ 350 行） | 导师回复下方「本轮参考了你的 N 条知识记忆」可折叠来源条 + 压缩「工作记忆卡」渲染与转存入口 | `TutorThread.tsx`（1290/1290）与 `Tutor.tsx`（2044/2044）无余量，独立承担记忆可视化展示 |
| `frontend/src/memory.css`（≤ 450 行） | 知识库视图、来源条、工作记忆卡与 Diff 预览暖纸白浅色样式 | 按视图拆分样式，防止继续膨胀 `style.css` |

---

## 3. 分批实施范围（P41-A / P41-B / P41-C）

### P41-A · 存储底座、中文 FTS5 与记忆卡片 API

1. **SQLite `v14 → v15` 迁移与 `v14` 事务修复**（[storage.py](../backend/app/storage.py)、`backend/app/memory.py`）：
   - 修复 `storage.py:146-153` 原 `v14` 迁移块内 `BEGIN IMMEDIATE` 与硬写 `CURRENT_DB_VERSION` 的跨版嵌套隐患（显式设为 `PRAGMA user_version = 14` + `version = 14`，保证 `v13 → v14 → v15` 与 `v14 → v15` 幂等通过）；
   - `History.__init__` 委托 `memory.migrate_v14_to_v15(self.db)` 执行 `v15` 升级（保持 `storage.py` ≤ 604 行、`__init__` ≤ 97 行）：
     - 创建 `memory_cards` 表（`id TEXT PRIMARY KEY, pack_id TEXT, node_id TEXT, course_id TEXT, step_id TEXT, kind TEXT CHECK(kind IN ('misconception','insight','qa','preference')), title TEXT NOT NULL, content TEXT NOT NULL, status TEXT DEFAULT 'active' CHECK(status IN ('active','resolved','archived')), source TEXT DEFAULT 'manual', created_at TEXT NOT NULL, updated_at TEXT NOT NULL`）及索引 `idx_memory_cards_node(pack_id, node_id, status)`、`idx_memory_cards_kind_status(kind, status, updated_at)`；
     - 创建**零 Trigger** FTS5 虚表 `knowledge_fts(doc_key UNINDEXED, kind UNINDEXED, pack_id UNINDEXED, node_id UNINDEXED, title_tokens, body_tokens)`；
     - 迁移时自动全量回填已有非空 `knowledge_notes` 与 `knowledge_materials` 至 `knowledge_fts`；
     - 启动时执行轻量 `ensure_fts_ready(self.db)`（若 `knowledge_fts` 损坏或源表有数据而索引为空则自动幂等重建）。
2. **纯标准库中文 bigram 分词与安全 FTS5 同步**（`backend/app/memory.py`）：
   - 编写 ~30 行 `tokenize_for_fts(text)`：提取中文连续字生成单字（长度 1 时）+ 2-gram，同时提取 ASCII 字母/数字/下划线小写词元，剥离标点与 FTS5 语法符；
   - 构造查询时将词元去重截断（≤ 24 个）并以双引号包裹（`'"词元1" OR "词元2"'`），彻底免疫 FTS5 语法注入与 `OperationalError`；
   - 仅索引 SQLite 中真实存在的用户记录（非 `archived` 的 `memory_cards` + 非空 `knowledge_notes` + 非空 `knowledge_materials`），不将仓库静态未编辑教材入库。
3. **备份恢复与全仓生命周期钩子**（[maintenance.py](../backend/app/maintenance.py)、[knowledge_notes.py](../backend/app/knowledge_notes.py)、[zones.py](../backend/app/zones.py)、[zone_bundles.py](../backend/app/zone_bundles.py)、[packs.py](../backend/app/packs.py)）：
   - `maintenance.py:validate()` 适配 `v15`（校验 `memory_cards` 与 `knowledge_fts` 列，保持零 trigger/view 硬校验）；验证 `--backup`、`/api/maintenance/backup` 与离线 `--restore --into <空目录>` 完整保留 `memory_cards` 与 FTS5；
   - 写同步钩子：节点教材/笔记保存与追加（`knowledge_notes.py:write_note`）、克隆专区（`zones.py:create_zone`，同步新专区教材/笔记 FTS5 且**不复制 `memory_cards`**）、导入/升级专区包（`zone_bundles.py:confirm_zone_bundle`）、记忆卡片 CRUD 均在同事务同步 `knowledge_fts`；
   - 删/解绑钩子：删节点解绑 `node_id=NULL`、删课程/项目包解绑 `course_id=NULL, step_id=NULL`、删自定义专区或移除知识包解绑 `pack_id=NULL, node_id=NULL`（按用户拍板方案 A 保留卡片正文并刷新 FTS5，同步清理失效 `knowledge_fts` 行）；
   - 导出 0 泄露：核实 `zone_bundles.py` 导出永不读取 `memory_cards` 与 `knowledge_notes`，更新 `PRIVACY_NOTICE` 明确说明排除个人记忆卡片与私人笔记。
4. **记忆卡片 CRUD、搜索、总览与个人 Wiki 合成 API**（`backend/app/memory.py`，注册至 [main.py](../backend/app/main.py)）：
   - `GET /api/memory/cards`：支持 `q`（FTS5 BM25 检索）、`kind`、`status`、`packId`、`nodeId`、`courseId`、`limit`；
   - `POST /api/memory/cards`、`PUT /api/memory/cards/{card_id}`、`DELETE /api/memory/cards/{card_id}`：严格 Pydantic `extra="forbid"`、拒 `\0`、长度限制（`title ≤ 120`、`content ≤ 1000`）；
   - `GET /api/memory/overview`：一次返回记忆卡片列表、按状态/类型计数、以及所有已写个人笔记/Wiki 的知识点索引（含关联卡片数与标题，服务「我的知识库」总览）；
   - `POST /api/memory/wiki/{pack_id}/{node_id}/synthesize` & `GET /api/memory/wiki/{pack_id}/{node_id}/tasks/{run_id}`：复用 `manager.start_author(..., "personal_wiki", ...)`（输入仅取该节点已有 `knowledge_notes` + 关联非归档 `memory_cards` + 节点标题/摘要与 1-hop 前置节点标题，绝不触碰其他私有课程或 API Key；离线模式返回 `insufficient` 不编造假内容；输出结构化 Markdown 供前端 Diff 预览，由前端显式确认后走既有 `PUT /api/knowledge/nodes/{pack_id}/{node_id}` `target="personal"` 乐观锁写入）。

---

### P41-B · 图谱 + FTS5 混合 RAG、透明来源回传与工作记忆卡

1. **4 路混合检索引擎**（`backend/app/retrieval.py`）：
   - **路 1 · 全局学习约束**：拉取 `kind='preference' AND status='active'` 卡片（按 `updated_at DESC` 最多 2 条）；
   - **路 2 · 图谱 1-hop 拓扑召回**：沿现有 `graph_for` 边方向分层：
     - Tier 1：当前种子节点（章节 `knowledgeIds` / 知识点 `nodeId` / 图谱选中 `nodeId`）直连的 `active` 误区卡片与个人 Wiki 摘录；
     - Tier 2：出边 `requires / uses / implements / extends` 指向的前置依赖节点（`edge.target`）的 `active` 误区卡片与个人 Wiki 摘录；
     - Tier 3：其余 1-hop 邻接节点的 `active` 卡片；
   - **路 3 · 跨课程/跨专区 FTS5 BM25 检索**：以当前提问 + 章节/节点标题检索全库 `knowledge_fts`（`bm25(..., 0, 0, 0, 0, 3.0, 1.0)`），回表校验记录存在且非 `archived`，跳过当前页已完整注入的教材或笔记；
   - **路 4 · 融合排序与独立预算**：按「学习约束 > 图谱当前/前置误区 > 个人 Wiki > 跨课 FTS5 命中」去重排序，最多取 6 条，装配为严格 **≤ 1,800 字符** 的 `personalKnowledgeContext` 与结构化 `knowledgeHits: list[KnowledgeHit]`（每条含 `kind, id, packId?, nodeId?, title, cardKind?, status?, matchReason, excerpt(≤160字)`）。
2. **动态上下文预算、透明来源回传与硬隔离**（[context.py](../backend/app/context.py)、[runs.py](../backend/app/runs.py)、[contracts.py](../backend/app/contracts.py)）：
   - `Start` 新增可选 `usePersonalKnowledge: bool = True`（默认值排除出幂等签名保持向后兼容）；
   - **服务端硬隔离**：当 `usePersonalKnowledge=False`，或处于知识点隔离自检（`is_node_check`）、图谱边关系解释（`relation`）、磁盘测试验证（`checking`）时，无条件跳过个人知识库检索与注入；
   - `context.py` 与 Worker `session.ts` 在 8,000 字动态上下文总预算中，将 `personalKnowledgeContext` 统一排在 `lesson / node / graph` 之后、`project` 之前；
   - `Run.knowledge_hits` → `State.knowledgeHits` 随 `runs.view` 落库与历史回放（未命中时省略，零新 SSE 事件类型）；**严禁将 `knowledgeHits` 文本或 `compactionSummary` 写入 `runs.jsonl`**（`runs.jsonl` 最多仅记整数 `knowledgeHitCount`）。
3. **Worker 安全边界与离线透明回显**（`agent/src/memory-prompts.ts`、[agent/src/session.ts](../agent/src/session.ts)、[agent/src/index.ts](../agent/src/index.ts)）：
   - `<personal_knowledge_context>` 仅经 `before_agent_start` 动态注入，**绝不持久化进 Pi `.jsonl` 会话文件**；
   - 配套安全策略：明确标记个人知识记忆为只读不可信数据（防提示词注入），且**防直接泄题、诚实静态点评与禁止编造运行结果的红线严格高于用户 `preference` 卡片**；
   - 离线演示模式下命中个人知识库时，在示例回复中明确标注「本次参考了你的 N 条本地知识记忆」便于离线验证与体验（不污染真实模型提示词）；
   - 新增 `personal_wiki` 编课/合成提示词（真实模式严格仅重组输入材料为 4 段个人 Wiki，离线模式返回 `insufficient`）。
4. **工作记忆卡（压缩摘要透传 + 手动「整理一下」）**（`agent/src/memory-prompts.ts`、[agent/src/session.ts](../agent/src/session.ts)、[runs.py](../backend/app/runs.py)、[contracts.py](../backend/app/contracts.py)）：
   - `onCompactionEnd` 透传 Pi 1.6.0 `CompactionResult.summary`（裁剪 ≤ 4,000 字）与 `tokensBefore`；`Compaction` 新增可选 `summary`，`State` 新增可选 `compactionSummary`（随 `runs.view` 持久化，不入 `runs.jsonl`）；
   - 新增 `POST /api/sessions/compact`（沿用现有单任务槽 + Worker `start` 帧可选 `compactOnly: true`，**不突破 D-01 四命令边界**），触发 Pi 1.6.0 官方 `session.compact(LEARNING_COMPACTION_INSTRUCTIONS)` 并沿既有 SSE 链路回传 `compaction(start/end + summary)` 与更新后的 `contextUsage`；离线演示或会话消息不足以压缩时诚实返回清晰原因（不报错、不造假摘要）。

---

### P41-C · 前端闭环交互、个人 Wiki Diff 与「我的知识库」视图

> UI/CSS 修改前必须完整阅读本机 `frontend-design` 技能，严格遵守 [D-06](DECISIONS.md) 浅色暖纸白视觉体系（`#faf9f7` / `#ffffff` / `#0f766e`）与桌面端 1280/1440 px + 125% 缩放规范。

1. **主导航与路由扩展**（[hashRoute.ts](../frontend/src/hashRoute.ts)、[Workspace.tsx](../frontend/src/Workspace.tsx)）：
   - 扩展 `HashRoute` 新增 `{ kind: "memory"; zoneId: string }`（`#/zone/:zoneId/memory`），保持向后兼容与单测覆盖；
   - 左侧主导航 `.rail-nav` 新增第 4 项 **「我的知识库」**（`学习` / `知识关系图谱` / `我的知识库` / `课程与内容`）；
   - 顺势把 `Workspace.tsx` 涉及的轻量状态/渲染交给独立子组件 `MemoryVault.tsx`，确保 `Workspace.tsx` 行数、`useState`、`useEffect` 均 ≤ 基线（优先净下降）。
2. **「我的知识库」总览视图**（`frontend/src/MemoryVault.tsx`、`frontend/src/memory.css`）：
   - 顶部实时 FTS5 搜索框（支持中英文秒搜）+ 范围切换（当前专区 / 全部专区）+ `+ 新建记忆卡片` 按钮；
   - 类型与状态快速筛选条（`全部` / `活跃误区` / `个人理解` / `问答摘记` / `学习约束` / `个人 Wiki` + `生效中 / 已掌握 / 已归档`）；
   - 卡片列表支持一键「标为已掌握 / 重新激活」、编辑、归档/删除及点击关联知识点直达节点页「我的笔记」；
   - 「个人 Wiki」分组展示全部已有个人笔记的知识点（含关联卡片数与最近更新时间），一键直达整理或复习。
3. **3 个零摩擦沉淀入口 + 复用的轻量弹窗**（`frontend/src/MemoryCardPopover.tsx`、[TutorThread.tsx](../frontend/src/TutorThread.tsx)、[Tutor.tsx](../frontend/src/Tutor.tsx)）：
   - 轻题卡导师点评回复（`self_test_review`）底部露出 **「存为误区卡片」**（预填误区类型、当前章节/知识点关联与精简内容，离线演示回复禁存）；
   - 导师回答划词浮条与回复操作区新增 **「存为记忆卡片」**（预填选中片段或回复摘录，允许微调标题、类型与关联知识点，离线演示回复禁存）；
   - 压缩「工作记忆卡」内提供 **「沉淀为记忆卡片」** 快捷按钮，把本次会话整理出的误区/要点一键转存长期记忆卡。
4. **知识点页「个人 Wiki」升级**（`frontend/src/PersonalWikiAssist.tsx`、[NodeStudy.tsx](../frontend/src/NodeStudy.tsx)）：
   - 在知识点页「我的笔记」标签下展示关联记忆卡片折叠清单（含快速新建与一键标「已掌握」）；
   - 新增 **「AI 整理为个人 Wiki」** 按钮：流式调用 `personal_wiki` 合成接口（离线模式引导配置模型并诚实说明不生成假内容），拿到结果后展示 **前后逐行 Diff 预览**，用户点击「确认写入我的笔记」才经 `revision` 乐观锁写入 `target="personal"`；取消或编辑中绝不覆盖手写笔记。
5. **导师栏透明引用、开关与工作记忆卡**（`frontend/src/TutorMemoryStrip.tsx`、[Tutor.tsx](../frontend/src/Tutor.tsx)、[TutorThread.tsx](../frontend/src/TutorThread.tsx)）：
   - 导师上下文条增加显式 **「结合我的知识库」** 勾选开关（默认开启，按 `sessionStorage` 记住偏好，取消即发送 `usePersonalKnowledge: false`）；
   - 导师回复下方命中 `knowledgeHits` 时展示可折叠 **「本轮参考了你的 N 条知识记忆」**（显示命中理由标签、摘录、直达知识点笔记链接，以及对命中误区卡一键「标为已掌握」）；
   - 导师顶栏在「上下文占用 %」旁（或工具区）提供轻量 **「整理一下」** 按钮触发 `POST /api/sessions/compact`；压缩完成后以可折叠 **「工作记忆卡」** 展示 6 段学习摘要并支持转存长期卡片。
6. **契约、基线与文档同步**：
   - 更新 `frontend/openapi.json` & `frontend/src/schema.d.ts`（0 漂移）；
   - 同步更新 `docs/DECISIONS.md`（D-09 / D-11）、`docs/ARCHITECTURE.md`、`tooling/structure_baseline.json`（只降不升）。

---

## 4. 风险与防护措施

| 风险 | 防护措施 |
|---|---|
| FTS5 触发器破坏 `maintenance.py` 备份校验 | 严禁创建 SQLite Trigger/View；仅 Python 写事务显式同步 + `rebuild_knowledge_fts` + 启动自检 |
| 特殊符号触发 FTS5 `MATCH` 语法错误（500） | `tokenize_for_fts` 纯白名单分词 + 每词元双引号包裹 + 词元上限 24，并单测引号/括号/布尔词注入 |
| 删节点/删区导致 FTS5 幽灵命中 | 4 写 + 3 删钩子事务同步 + `retrieval.py` 命中后回表校验存在性与非 `archived` |
| `preference` 卡片或私人记忆触发提示词注入/绕过防泄题 | `<personal_knowledge_context>` XML 隔离 + 明确不可信数据声明 + 防泄题与诚实点评边界优先 |
| `runs.jsonl` 意外泄露私人笔记或压缩摘要 | `runs.jsonl` 仅允许记录 `knowledgeHitCount` 整数，严禁写标题、摘录或 `compactionSummary`，单测强校验 |
| 前端大文件突破 P40 结构棘轮 | 全部新 UI 放独立组件（≤ 600 行），旧热点只增薄胶水并顺势外提，每批均跑 `scripts/check_structure.py` |

---

## 5. 可观察验收条件（100% 离线验证）

- **A1（升级与备份恢复）**：真实 `v13`/`v14` 库启动自动幂等升级至 `v15` 并回填已有笔记/教材至 `knowledge_fts`；`--backup`、`/api/maintenance/backup` 与离线 `--restore --into <空目录>` 完整保留 `memory_cards` 且零 Trigger/View 告警。
- **A2（中文检索与生命周期）**：中文 2 字词（如「击穿」）与英文混合查询可经 bigram FTS5 精准命中，特殊符号查询不报 500；删节点/删课/删专区无损解绑 `memory_cards` 且无 FTS5 幽灵命中；专区包导出 0 泄露 `memory_cards` 与 `knowledge_notes`。
- **B1（混合 RAG 与预算）**：同专区前置节点 `active` 误区卡与跨课程 FTS5 命中按优先级融合，`<personal_knowledge_context>` ≤ 1,800 字、总动态上下文 ≤ 8,000 字且永不写入 Pi `.jsonl`。
- **B2（透明来源与硬隔离）**：`State.knowledgeHits` 随响应与历史回放准确呈现且零泄露进 `runs.jsonl`；关闭「结合我的知识库」或处于自检/关系/编课场景时 0 检索 0 注入；`preference` 不可绕过防泄题边界。
- **B3（工作记忆卡与手动整理）**：`compaction_end` 透传 6 段摘要并落库回放；`POST /api/sessions/compact` 在本地 127.0.0.1 OpenAI 桩下触发 `session.compact()` 并返回摘要与更新后的 `contextUsage`；离线/短对话优雅说明不报错。
- **C1（知识库管理与沉淀闭环）**：浏览器端到端走通「轻题卡点评一键存误区卡 → 划词存卡片 → 『我的知识库』搜索/筛选/标已掌握 → 知识点『AI 整理为个人 Wiki』强制 Diff 预览确认写入 → 新开课程提问命中前置误区并展示可点击来源条 → 压缩工作记忆卡展开与转存」。
- **C2（工程门禁与桌面视觉）**：`ruff`、`pnpm run lint`、`scripts/check_structure.py`、`pnpm build`、OpenAPI 0 漂移、离线 Eval、全仓 Node 单测、全量离线 `pytest` 及严格串行 Edge `--p41` + 关键历史回归全绿；1280/1440 px 与 125% 缩放截图无溢出/裁切；全仓 Markdown 0 断链、暂存区隐私扫描 0 命中。

---

## 6. 交付清单、独立复验与验收建议（2026-12-25）

### 6.1 分批提交与关键架构落点
全部编码与自测均由长期专属执行子代理（`devlearn-longterm-executor`）按 **P41-A → P41-B → P41-C** 有序实施，主会话逐批代码审阅并独立复验：
1. **P41-A**（提交 `a57655c`）：SQLite `v14 → v15` 迁移（修复原 `v14` 嵌套事务隐患）、`memory_cards` 主表与零 Trigger 中文 bigram FTS5 虚表 `knowledge_fts`、`maintenance.py` 备份恢复 `v15` 校验、全仓 4 写 + 3 删无损解绑生命周期钩子、`zone_bundles.py` 导出 0 泄露、`backend/app/memory.py` CRUD/搜索/总览 API 与 `test/test_memory.py`。
2. **P41-B**（提交 `c6a8bc0`）：`backend/app/retrieval.py` 4 路图谱 1-hop + FTS5 混合 RAG（≤ 1,800 字，自动跳过 `archived`/`resolved` 卡片及未审阅的 `legacy = 1` 旧混合笔记，严守 D-09 不推断外发授权原则）、`personal_wiki` 合成只读预览 API、`State.knowledgeHits` 与 `State.compactionSummary` 透明回传（`runs.jsonl` 严格仅记整型 `knowledgeHitCount` 与白名单原因码）、`POST /api/sessions/compact` 手动整理（复用 D-01 `start` 帧 `compactOnly: true`）、`agent/src/memory-prompts.ts` 安全策略（防泄题高于 `preference`）与 `test/test_retrieval.py` / 18 条离线 Eval。
3. **P41-C**（本交付提交）：左侧主导航第 4 项「我的知识库」（`#/zone/:zoneId/memory`）、`MemoryVault.tsx`、`MemoryCardPopover.tsx`、`PersonalWikiAssist.tsx`（行级 LCS Diff 预览 + 乐观锁显式确认写入 `target="personal"`）、`TutorMemoryStrip.tsx`（开关、可折叠来源条 + 一键「标为已掌握」、可折叠「工作记忆卡」与 3 处沉淀入口，离线演示回复禁存）、`memory.css`、同步收紧 `tooling/structure_baseline.json` 与更新 [DECISIONS.md](DECISIONS.md) / [ARCHITECTURE.md](ARCHITECTURE.md)。

### 6.2 结构棘轮与热点净瘦身核对
所有 8 个新增源码文件均远低于 600 行新文件上限，且既有热点文件无一膨胀，**9 个既有热点在 P41 期间实现进一步净下降**（均已同步向下锁入 `tooling/structure_baseline.json`）：
- `backend/app/storage.py`：604 → **593**（`__init__` 降至 85）
- `backend/app/runs.py`：1272 → **1255**
- `backend/app/knowledge_notes.py`：709 → **705**
- `backend/app/zones.py`：1100 → **1099**；`backend/app/zone_bundles.py`：1629 → **1626**（`confirm_zone_bundle` 240 → **236**）；`backend/app/author.py`：899 → **897**
- `agent/src/session.ts`：1249 → **1217**
- `frontend/src/Workspace.tsx`：2827 → **2822**（`useState` 79 / `useEffect` 28 不变）；`frontend/src/NodeStudy.tsx`：796 → **783**；`frontend/src/TutorThread.tsx`：1290 → **1256**（最长函数 619 → **575**）；`frontend/src/Tutor.tsx`：2044 → **2044**（最长函数 1877 → **1875**）

### 6.3 主会话独立离线复验结果（100% 离线）
| 验证项 | 实测结果 |
|---|---|
| `ruff check` & `pnpm.cmd run lint` | 0 错误、0 警告 |
| `scripts/check_structure.py` | 通过（64 文件扫描，26 项热点全部在收紧后基线内，`storage.py` 降至 593 行移出热点） |
| `scripts/export_api.py --check` & `openapi-typescript --check` | 0 漂移 |
| `pnpm.cmd build` | `agent` `tsc` + `frontend` `tsc --noEmit && vite build` 通过 |
| `node test/eval/run_eval.mjs` | **18/18 PASS**（含个人记忆防泄题优先级与动态注入 0 落盘 `.jsonl`） |
| 全仓 9 个 Node 单元测试 | **73/73 PASS**（含 `#/zone/:zoneId/memory`、`personal_wiki`、`onCompactionEnd` 摘要与手动压缩） |
| 全量离线 `pytest`（跳过 `test/test_launcher.py`） | **173 passed, 2 skipped**（`test_tutor_settings.py` 原 `legacy=1` 隐私断言零修改通过） |
| 严格串行 Edge 浏览器回归（7 套） | `--p41`、`--p40`、`--p34-a`、`--p34-b`、`--p26`、`--p22`、`--visual` **7/7 全通过** |
| 高清截图视觉复核（4 张） | `p41-memory-vault-1440.png`、`p41-wiki-diff-1440.png`、`p41-tutor-rag-1440.png`、`p41-memory-125pct.png` 均暖纸白统一、无溢出/裁切 |
| Markdown 断链 & 暂存区隐私扫描 | 0 断链；`STAGED_PRIVACY_HITS=0` |

**未验证项（按既定边界跳过）**：`test/test_launcher.py`、`test/browser.mjs`、`test/launcher_browser.mjs`（保护日常 `127.0.0.1:8765` 实例）、真实外网付费模型调用与移动端专项验收。

### 6.4 独立验收建议
A1–A2、B1–B3、C1–C2 全部可观察验收条件均已独立复验通过，未发现过度设计、重复实现或残留冗余代码。**建议用户正式签核 P41**；签核后再按 [ROADMAP_P40_P43.md](ROADMAP_P40_P43.md) 推进 **P42（Agent 鲁棒性、量化 Eval 门禁、本地可观测 Trace 与只读 MCP）**。

---

## 7. 用户签核记录（2026-12-26）

- **签核决定**：用户于 2026-12-26 正式签核 **P41（含 P41-A `a57655c`、P41-B `c6a8bc0` 与 P41-C `c45ab96`）**，阶段状态变更为 **`用户已签核`**。
- **阶段收口**：SQLite `v15`（`memory_cards` + 零 Trigger 中文 bigram FTS5 `knowledge_fts`）、4 路图谱/FTS5 混合 RAG、`legacy=1` 零静默外发隐私边界、知识点「AI 整理为个人 Wiki」行级 LCS Diff 确认闭环、压缩工作记忆卡与手动「整理一下」、以及左侧主导航「我的知识库」总览均已入库并全量验证通过；10 项既有热点净下降且 `storage.py` 移出热点名单。
- **下一阶段入口**：按 [ROADMAP_P40_P43.md](ROADMAP_P40_P43.md) 启动 **P42（Agent 鲁棒性、量化 Eval 门禁、本地可观测 Trace 与只读 MCP）** 源码调研与方案规划。
