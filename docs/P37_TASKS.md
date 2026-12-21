# P37 升级同步修复、Markdown 拆章建课与 AI 创作闭环

**用户已签核** · 2026-12-22 · 起始提交 `4185636` · 规划基线 `9810402` · 签核提交基线 `a69d3ee` · 兼容基线为已发布的 v1.2.0（SQLite `v14`，`guided-hints 1.1.0`）。

本阶段沿用 [P36 规划交接书](P36_HANDOFF.md) 的问题线索并结合最新源码独立评估，采用 **选项 A（全闭环分批交付）**：先独立修复 P36 遗留的专区包升级缓存缺陷（`P37-0`），再按「本地确定性拆章（`P37-A`）→ AI 辅助建专区图谱（`P37-B`）→ AI 补章节目标/关联与起草节点微课（`P37-C`）」三批依次交付与独立复验。

> **授权边界**：用户已于 2026-12-21 批准按选项 A 分批实施 `P37-0 → P37-A → P37-B → P37-C`。自动化验证全程 100% 离线；如后续进行真实模型创作质量抽检（`L1`）或正式发版，须另行获得用户单独授权。

---

## 一、目标与核心设计原则

在 P36 打通本地开发工具（`scripts/zone_pack.py`）与双路径样章的基础上，进一步减轻**网页端课程与专区创作者**的核心负担，并让 AI 在真正高杠杆的创作环节发挥价值：

1. **先还清已知体验债（P37-0）**：修复同 ID 覆盖升级专区包后，原窗口无需手动刷新即可看到最新课程正文与（勾选替换后的）最新微课教材。
2. **机械搬运交给本地确定性规则（P37-A）**：把已有 Markdown 教程拆章转为可编辑课程草稿，零等待、零幻觉、不丢原文、完全离线可用。
3. **结构提炼与初稿起草交给 AI（P37-B / P37-C）**：聚焦创作者最耗时的三件事——从材料提炼专区图谱骨架（节点 + 关系）、为章节补全学习目标与知识点关联、基于关联章节/材料起草精炼可复用微课教材（同步为 P34 知识点自检提供高质量教材）。
4. **守住克制与安全底线**：
   - 沿用 [D-05](DECISIONS.md#d-05默认离线演示可插拔-openai-兼容端点与双锁真实评测边界)、[D-07](DECISIONS.md#d-07自编排阅读课的草稿修订锁与只读快照发布)、[D-08](DECISIONS.md#d-08个人可维护单仓库克制增量与渐进式抽离)、[D-09](DECISIONS.md#d-09可分享教材与私人笔记双表隔离及个人备份边界p19p20)；
   - **零新 SQLite 表、零新运行依赖、零新常驻进程**；全部 AI 创作请求复用现有单任务槽（`runs.py`）与空工具集作者会话（`agent/src/session.ts` `createAuthorSession`）；
   - **绝不自动落盘、绝不自动发布、绝不读取私人笔记（`knowledge_notes`）或凭据**；所有 AI 建议必须先结构化校验、展示原文依据与预览，由作者逐项勾选/编辑后写入编辑器草稿态或经现有乐观锁保存；
   - **离线演示模式边界（D-05）**：离线演示下严禁生成可采纳的假节点、假关系、假关联或假微课，仅做材料检查/状态说明并引导「配置模型」；手工建课、Markdown 拆章建课与手工建图 100% 离线可用。

---

## 二、分批范围与接口设计

### P37-0 · 前置独立小修：专区包升级后课程正文与微课教材即时同步

**已核实双根因**：
1. `ZoneBundleImportPanel.tsx` 导入确认后调用的 `refreshPacks()`（`Workspace.tsx`）只更新 `packs`、`zones` 和 `graphRetry`，未清理前端 `views` 缓存中受影响的课程快照，也未递增当前课程的 `retry`，导致同一窗口切回升级后的课程仍渲染旧正文。
2. `Workspace.tsx` 中 `nodeStudy` 虽监听 `graphRetry`，但当 `nodeStudyRetry` 未递增时会进入 `refreshEvidence` 分支，只替换 `lessons` 而丢弃最新 `material`，导致勾选「替换已有微课教材」升级后，已打开过的知识点微课页也仍显示旧教材。

**实施要点**：
- `ZoneBundleImportPanel` 成功确认后，将 `BundleInstalled`（含 `zoneId`、`courseIds`、`upgraded`）回传给 `LocalContent` → `Workspace`。
- `Workspace` 新增精准缓存失效回调：
  - 仅删除 `views` 中属于被更新 `courseIds`（及本机目录包覆盖安装时对应 `pack.id`）的条目，不清空无关课程或编辑器草稿；
  - 若当前正在查看的 `project` 命中更新集合，递增 `retry` 重拉课程（并用单调请求序号拦截迟到的旧响应）；
  - 若当前已打开的 `nodeStudyPackId === result.zoneId`，递增 `nodeStudyRetry` 完整重载微课教材。
- 取消或失败路径零副作用；修复后同步清理 [CONTENT_AUTHORING.md](CONTENT_AUTHORING.md) 中“升级后请手动刷新页面”的临时绕行提示。
- **交付纪律**：P37-0 单独提交并独立验证，不与新功能混在同一提交。

---

### P37-A · 从 Markdown 创建课程草稿（纯本地拆章 + 原子建稿）

**交互流程**：
- 在「课程与内容 → 编课草稿 / 顶栏操作」原有「新建阅读课」旁新增「从 Markdown 创建」入口，显式标明目标专区，保留原空白建课行为。
- 弹窗/面板支持两种零后端扫描的纯前端输入方式：
  1. 直接粘贴 Markdown 文本；
  2. 选择本地单个 `.md` / `.txt` 文件（浏览器 `File.text()` 本地读取，单文件限制 ≤ 192 KiB，与总草稿容量匹配）。
- **确定性拆章规则**（抽为独立纯函数模块 `frontend/src/markdownSplit.ts`）：
  - 严格识别 `` ``` `` / `~~~` 代码围栏，绝不把代码块内的 `#` 注释误拆为章节；
  - 首个 `# ` 一级标题作建议课程名称（可手改）；每个 `## ` 二级标题拆为一章，`###` 及以下保留在章节正文；
  - 首个 `## ` 之前的导语提供显式处理选项（默认并入「导语 / 第 1 章」或填入课程简介/学习目标，绝不静默丢弃）；
  - 全文无 `## ` 时默认预览为 1 章（允许作者手填课名与章名）；
  - 预览区明确展示：目标专区、课名、章数、每章标题、字符数与正文节选，允许删章、将相邻两章合并、改标题或返回修改原文；
  - 对空文、空章、> 12 章、课名/章名 > 80 字符、单章 > 16,000 字符或总包超限给出逐章定位提示，未解决前禁止创建；预览阶段零网络请求、零落库、零代码执行。
- **后端原子写入**：
  - 扩展 `POST /api/author/drafts`（`DraftCreate` 模型兼容可选 `title`、`objective`、`chapters: list[DraftChapterInit]`，保持空体或仅传 `knowledgePack` 的原有空白建课 100% 兼容）。
  - 后端校验目标专区存在性、取当前知识包版本、自动分配唯一 `chapter-<uuid>` 稳定 ID、复用 `DraftDocument` 校验与 `insert_draft` 单事务写入；前端防双击重复提交，失败保留输入草稿。
  - 同步刷新 `frontend/openapi.json` 与 `frontend/src/schema.d.ts`。

---

### P37-B · AI 辅助提取专区图谱骨架（节点 + 关系）

**交互与业务闭环**：
- 在 `GraphEditor.tsx` 顶栏提供「AI 提取节点与关系」开关，展开独立高内聚子组件 `frontend/src/GraphAiAssist.tsx`。
- **透明可控的材料输入**（作者显式选择，总预算 ≤ 6,000 字符，超限明确提示裁剪或选少章节，**严禁读取 `knowledge_notes` 私人笔记**）：
  1. 勾选当前专区已发布课程或编课草稿的指定章节；
  2. 或粘贴一段教程、大纲或笔记文本；
  3. 可选填写简短聚焦提示（如“侧重核心概念与依赖顺序”，≤ 300 字）。
- **复用作者通道与硬校验**：
  - 后端在 `backend/app/zones.py` 复用 `manager.start_author` 新增 2 个端点：
    - `POST /api/zones/{zone_id}/ai/extract`（接收 `revision`、`mode`、`material`、`courseIds` / `draftIds`、`intent`；核对 `zone_id` 可编辑、`revision` 一致、所有选定课程/草稿均归属当前专区）；
    - `GET /api/zones/{zone_id}/ai/tasks/{run_id}`（返回校验后的 `ZoneGraphAssistRunView`）。
  - Worker 在 `agent/src/index.ts` 与 `agent/src/session.ts` 扩展 `AuthorPrompt` 的 `kind: "graph_extract"`，继续运行于空工具集 `createAuthorSession`（离线模式下按 D-05 仅返回 `kind: "insufficient"` 引导配置模型，不产出可采纳假节点/假边）。
  - 后端结构化结果校验（`GraphExtractResult`）：
    - `kind: "suggestion" | "insufficient"`、`feedback`、`nodes`（≤ 12 个，含 `title`、`type`、`summary`、`quote`）、`edges`（≤ 20 条，含 `sourceTitle`、`targetTitle`、`kind`、`reason`、`quote`）、`gaps: list[str]`；
    - 校验每条节点/边的 `quote` 为所提供材料中的连续原文子串（统一换行比较）；过滤重复/非法类型/悬空或自环边；自动标注与当前图谱已有节点同名的项（不可修改内置锁定节点）。
- **人工审阅与非破坏式填入**：
  - 预览卡中每个候选节点与关系均带复选框、可原地编辑标题/类型/简介/关系理由，并显示原文依据与材料缺口。
  - 取消勾选某个新节点时，自动灰显并取消依赖该节点的候选边。
  - 点击「填入图谱编辑器」**只合并进 `GraphEditor` 的未保存前端状态**（不直接写库），并标明“已新增 X 个节点、Y 条关系，请核对后点击「保存图谱」”；关闭/放弃不污染数据库，且若期间图谱 `revision` 变化或切换专区，迟到响应自动作废不覆盖编辑。

---

### P37-C · 编课「AI 补目标与关联」+ 节点「AI 起草微课教材」

两项能力共用现有空工具集 `createAuthorSession`、统一模式开关与原文依据校验，分别精准补齐课程与微课的最后两处高频手填负担：

1. **编课页「AI 补目标与知识点关联」（`kind: "chapter_assist"`）**
   - **入口与复用**：直接在 `Author.tsx` 章节编辑区提供轻量「AI 补目标与关联」面板（抽至 `frontend/src/ChapterAiAssist.tsx`），**直接复用现有 `POST /api/author/drafts/{draft_id}/tasks` 与 `GET /api/author/drafts/{draft_id}/tasks/{run_id}`**，零新增草稿路由。
   - **输入**：当前章节已保存正文（≤ 4,000 字，或作者选区）+ 当前目标专区已有节点摘要列表（`id`、`title`、`type`、`summary`）。
   - **输出与校验（`ChapterAssistResult`）**：
     - `kind: "suggestion" | "insufficient"`、`feedback`、`objective`（可为空，≤ 200 字）、`knowledgeLinks: [{ nodeId, reason, quote }]`（严格校验 `nodeId` 必须属于目标专区当前版本且 `quote` 命中当前章正文）、`missingConcepts: [{ title, reason }]`（纯提示，不越权写图谱）。
   - **采纳保护**：作者可分别勾选「采纳学习目标」与逐项勾选要关联的知识点，点击「填入本章草稿」写入前端编辑态（再经原有保存与 `revision` 锁落库）；严格绑定 `(draftId, revision, chapterId)`，切章、改动正文或迟到结果绝不覆盖手写内容。

2. **知识点页「AI 起草微课教材」（`kind: "node_material"`）**
   - **入口与解耦**：在 `NodeStudy.tsx` 教材编辑态提供「AI 起草微课」折叠面板（抽至 `frontend/src/NodeMaterialAiAssist.tsx`）。
   - **素材来源（显式选择，总预算 ≤ 6,000 字，绝不读取 `knowledge_notes` 私人笔记）**：
     - 勾选本节点在当前专区已关联的课程章节正文（后端从已发布/内置课程读取）；
     - 或粘贴一段参考材料；
     - 可选填写简短编写侧重（≤ 300 字）。
   - **后端复用**：在 `backend/app/knowledge_notes.py` 复用 `manager.start_author` 新增 2 个端点：
     - `POST /api/knowledge/nodes/{pack_id}/{node_id}/ai/draft-material`
     - `GET /api/knowledge/nodes/{pack_id}/{node_id}/ai/tasks/{run_id}`
   - **输出与校验（`NodeMaterialDraftResult`）**：
     - `kind: "suggestion" | "insufficient"`、`feedback`、`quote`（命中提供材料原文）、`markdown`（面向学习者与 P34 自检友好的精炼概念微课，控制篇幅且不超过上限）、`gaps: list[str]`。
   - **采纳保护**：先用现有安全 Markdown 组件预览；若教材编辑框当前为空，点击「填入编辑框」直接填入；若已有手写内容，明确提供「追加到末尾」与「替换当前内容（需二次确认）」两项选择，绝不静默清空手写教材；切换节点或退出编辑态时自动作废迟到响应。

---

## 三、涉及文件与克制取舍说明（D-08）

| 涉及文件 | 变更性质 | 复用或新增理由（为何不直接塞进旧文件） |
|---|---|---|
| `frontend/src/Workspace.tsx`、`LocalContent.tsx`、`ZoneBundleImportPanel.tsx` | 修改 | 修复 P37-0 升级缓存同步；在内容管理接入 Markdown 创建入口 |
| `frontend/src/markdownSplit.ts` | **新增（纯 TS）** | 纯函数 Markdown 围栏感知拆章与限额预检，独立于 React 状态，便于直接用 `node --test` 覆盖所有边界用例 |
| `frontend/src/MarkdownImportDialog.tsx` | **新增（高内聚组件）** | 封装粘贴/选文件、预览、合并/改名与提交确认状态；避免向已有 866 行的 `LocalContent.tsx` 或 1817 行的 `Author.tsx` 堆砌弹窗状态 |
| `frontend/src/GraphAiAssist.tsx` | **新增（高内聚组件）** | 封装图谱材料选择、SSE 流与节点/边复选审阅 UI；避免把 578 行的 `GraphEditor.tsx` 膨胀成混合编辑与流式任务的大组件 |
| `frontend/src/ChapterAiAssist.tsx` | **新增（高内聚组件）** | 封装编课页目标/关联建议的预览与逐项勾选填入；避免继续向 1817 行的 `Author.tsx` 堆积状态 |
| `frontend/src/NodeMaterialAiAssist.tsx` | **新增（高内聚组件）** | 封装节点页教材起草的素材选择、预览与追加/替换确认；避免把 747 行的 `NodeStudy.tsx` 与流式任务耦合 |
| `frontend/src/AuthorAssistant.tsx` | 修改 | 抽出可复用的 `useAuthorStream` / 通用错误文案映射，供编课、图谱与微课三处共用，避免重复写 3 份 SSE 与取消逻辑 |
| `frontend/src/Author.tsx`、`GraphEditor.tsx`、`NodeStudy.tsx`、`style.css`、`author.css` | 修改 | 轻量挂载新入口与状态衔接，沿用暖纸白 Token 与现有面板风格 |
| `backend/app/author.py`、`zones.py`、`knowledge_notes.py`、`runs.py` | 修改 | 扩展 `DraftCreate` 支持初始章节；复用 `manager.start_author` 与共享 JSON 提取/引文校验逻辑，零新表、零新并发槽 |
| `agent/src/index.ts`、`agent/src/session.ts` | 修改 | 扩展 `AuthorPrompt` 联合类型（`graph_extract`、`chapter_assist`、`node_material`）与对应提示词/离线降级分支，复用 `createAuthorSession` |
| `frontend/openapi.json`、`frontend/src/schema.d.ts`、`docs/ARCHITECTURE.md`、`docs/CONTENT_AUTHORING.md`、`README.md` | 同步 | 保持 API 契约、架构文档与创作指南同步 |
| `test/`（新增或扩充单测、后端 `pytest` 与串行 Edge E2E） | 同步 | 覆盖正常、拒绝、失败、取消、超时与迟到响应保护 |

**明确不做**：
- 不引入任何新 npm / Python 运行依赖；
- 不新增 SQLite 表或升级 `user_version`（保持 `v14`）；
- 不做“一键生成整套专区 + 整门课 + 全套微课并自动发布”的黑箱流水线；
- 不做外部磁盘自动扫描、双向草稿/ZIP 同步或重型可视化拖拽画布。

---

## 四、风险与缓解措施

| 风险 | 缓解措施 |
|---|---|
| 模型返回 JSON 被截断、含非法节点 ID、伪造原文引文或自环边 | 沿用 `checked_review` 的严格 Pydantic 校验 + 连续原文子串核对 + 过滤重复/非法/锁定节点；失败清晰提示 `invalid_author_result` 并保留用户当前输入与草稿 |
| 图谱/章节/微课异步 AI 请求迟到返回，覆盖用户期间的手工编辑 | 所有任务绑定目标 ID 与 `revision`（或快照签名）；切页、切章、切节点或修改基准内容后，迟到结果自动作废且绝不自动写入表单 |
| 离线模式下误导用户或生成假内容污染专区 | 严守 D-05：三项 AI 创作在离线演示模式仅做材料校验并返回 `insufficient` + 配置引导，绝不提供可采纳假节点/假关联/假微课 |
| 误读私人笔记或跨专区材料泄露 | 后端强制按 `zoneId`/`packId` 白名单校验所选课程/草稿归属，全链路零查询 `knowledge_notes` 与 `provider-credentials.json`，仅接受用户显式选择或粘贴的材料 |
| 前端样式或大文件回归（125% 缩放、键盘焦点、暖纸白一致性） | 执行者须先读取 `frontend-design` 技能与视觉规范，独立组件复用既有 CSS Token，并经 1280/1440 px 与 125% 缩放串行 Edge 截图复验 |

---

## 五、独立验收条件

自动化验证严格 100% 离线（本机回环 OpenAI 兼容桩验证真实协议与结构化校验，不触碰日常 `127.0.0.1:8765` 实例，Edge 回归严格串行）：

| 编号 | 对应批次 | 可观察验收条件 |
|---|---|---|
| **R1** | P37-0 | 同一窗口打开旧版 HTTP 课程并完成第 1 章、在知识点写私人笔记；覆盖升级同 ID 专区包（覆盖课程版本同步提升与版本不变两种情况）并勾选替换微课教材后，**无需 F5** 切回第 2 章与该知识点微课即可看到新正文与新教材，且第 1 章已完成状态与私人笔记完整保留。 |
| **R2** | P37-0 | 升级预览点击取消或导入失败时，原课程正文、微课教材、图谱与笔记均保持不变；模拟旧课程请求迟到返回不会把已升级的新正文盖回旧版。 |
| **M1** | P37-A | 用 P36 原创 HTTP 教材粘贴（及选择 `.md` 文件）一次拆出 2 章，围栏代码块中的 `#` 不误拆，导语不静默丢失，无 `##` 文本默认单章并允许补填标题，原空白建课保持不变。 |
| **M2** | P37-A | 取消、空文、13 章、单章超 16,000 字、标题超 80 字、目标专区失效均不产生残稿；修正后可重试，双击「创建草稿」不会生成两份重复草稿。 |
| **M3** | P37-A | 从 Markdown 创建的草稿可重开、试学、触发双标签 `revision` 冲突保护、原地编辑第 2 章再发布并导出含/不含教材 ZIP，原进度与私人笔记不受影响且导出包零私密数据。 |
| **G1** | P37-B | 离线桩下在图谱编辑器选择本专区课程或粘贴材料运行「AI 提取节点与关系」：返回有效候选节点、关系与原文依据，支持勾选/取消（取消节点联动取消依赖边）与原地修改；点「填入图谱编辑器」仅更新未保存编辑态，放弃不落库，点「保存图谱」后图谱生效。 |
| **G2** | P37-B | 离线演示模式不产出可采纳假节点/假边；桩返回无效引文、悬空边、内置锁定节点改动或超限时被后端拦截或过滤；取消、超时、切专区或 `revision` 变更后迟到响应不覆盖当前编辑。 |
| **G3** | P37-B | 后端拒绝跨专区课程/草稿 ID 读取，且请求日志与发往本机模型桩的 payload 中零私人笔记、零凭据。 |
| **C1** | P37-C | 编课页「AI 补目标与关联」经本机桩返回目标、已存在节点关联（附理由与引文）与缺失概念提醒；过滤不存在节点 ID；作者勾选填入后不破坏手写正文，切章或迟到响应不覆盖编辑；离线模式不产出假建议。 |
| **C2** | P37-C | 知识点页「AI 起草微课」可选关联章节或粘贴材料，经本机桩返回预览稿与引文；空框直接填入、非空框提供「追加」与「替换（二次确认）」；绝不读取或向模型发送 `knowledge_notes` 私人笔记；切换节点/取消/超时安全恢复。 |
| **C3** | P37-C | 全套标准离线回归通过（生产构建、OpenAPI 契约、Node 单测含 `markdownSplit` 与 `author-session`、离线评测 16/16、`pytest` 全量离线、串行 Edge 桌面 1280/1440 px + 125% 缩放 + 键盘焦点截图核验）且暂存隐私扫描清零。 |
| **L1（可选，须另行授权）** | 抽检 | 经用户单独明确授权后，对真实模型执行小规模创作质量抽检（图谱提取、章节目标/关联、微课起草），脱敏报告留本机 `test-results/p37/` 不入库。 |

---

## 六、推进记录

- `2026-12-21` · 主代理完成冷启动源码核查（确认 `Workspace.tsx` 课程缓存与微课教材双根因），用户选定选项 A，起草本任务书（状态：`方案待批准`）。待用户审阅确认具体方案后，按 `P37-0 → P37-A → P37-B → P37-C` 分批派发子代理实施并逐批独立复验。
- `2026-12-21` · 用户明确批准 P37 实施（`已批准实施`）。按规划先独立实施并复验 `P37-0`，再依次推进 `P37-A`、`P37-B`、`P37-C`。
- `2026-12-21` · **P37-0 独立复验通过（`R1`–`R2`）**：主代理独立审查 `ZoneBundleImportPanel.tsx` / `LocalContent.tsx` / `Workspace.tsx` / `CONTENT_AUTHORING.md` / `author_browser.mjs`，确认已根治 `views` 缓存失效、旧 `linkVersion` 残留、`nodeStudy` 刷新分支丢弃新 `material` 与迟到请求覆盖；独立运行 `pnpm.cmd build`、`openapi-typescript --check`、60/60 Node 单测及串行 Edge `--p37-0` 全部通过（同版本/升版本升级、取消、500 失败、迟到旧请求拦截、微课教材更新与第 1 章进度/私人笔记保留均核对通过），独立提交后进入 `P37-A`。
- `2026-12-21` · **P37-A 独立复验通过（`M1`–`M3`）**：主代理独立审查 `backend/app/author.py`、`frontend/src/markdownSplit.ts`、`frontend/src/MarkdownImportDialog.tsx`、`frontend/src/LocalContent.tsx`、`frontend/src/style.css` 及测试，确认零新依赖、零新表、围栏代码块/导语 3 策略/逐章与容量拦截/防双击与原子创建完整；独立实测 `pnpm.cmd build`、`openapi-typescript --check`、66/66 Node 单测（含 `test/markdown-split.test.mjs`）、`pytest test/test_author.py`（9/9）及串行 Edge `--p37-a`（含原生 125% 缩放、双标签冲突、原地再发布与含/不含教材双 ZIP 隐私核对）全部通过，目视核验 1440px/125% 缩放截图无溢出无裁切，提交后进入 `P37-B`。
- `2026-12-21` · **P37-B 独立复验通过（`G1`–`G3`）**：主代理独立审查 `agent/src/{index,session}.ts`、`backend/app/{author,zones}.py`、`frontend/src/{AuthorAssistant,GraphAiAssist,GraphEditor,Graph,Workspace}.tsx`、`style.css` 及测试，确认复用 `start_author`/`createAuthorSession`/`useAuthorStream` 零新表零新依赖，白名单防跨专区读取、零读取 `knowledge_notes`、逐条 `quote` 子串校验、过滤自环/悬空/锁定冲突、取消节点联动灰显依赖边与非破坏式填入编辑态均达标；独立实测 `pnpm.cmd build`、`openapi-typescript --check`、67/67 Node 单测、`pytest test/test_zones.py test/test_author.py`（15/15）及串行 Edge `--p37-b`（含原生 125% 缩放）全部通过，目视核验 4 张截图无溢出与高对比正常，提交后进入 `P37-C`。
- `2026-12-21` · **P37-C 与全量独立复验通过（`C1`–`C3`）**：主代理完成源码审查、截图核验与全量离线回归（提交 `7170062`），状态更新为 `已复验待用户签核`。

---

## 七、独立复验与验收建议（2026-12-21）

### 7.1 交付提交清单（基于 `4185636`）

| 批次 | 提交号 | 交付摘要 |
|---|---|---|
| 规划基线 | `9810402` | 落盘已批准 P37 方案并登记索引 |
| **P37-0**（独立小修） | `f4c4cba` | 专区包/本机包升级后精准失效课程 `views` 缓存、清理旧 `linkVersion`、完整重载 `nodeStudy` 教材并防迟到请求覆盖；清理 `CONTENT_AUTHORING.md` 临时刷新提示（`R1`–`R2`） |
| **P37-A** | `44b24b7` | 纯 TS 围栏感知 Markdown 拆章（`markdownSplit.ts`）、两步预览弹窗（`MarkdownImportDialog.tsx`）与 `POST /api/author/drafts` 多章原子建稿（`M1`–`M3`） |
| **P37-B** | `6d51535` | 专区图谱「AI 提取节点与关系」（`GraphAiAssist.tsx`、`POST/GET /api/zones/{zone_id}/ai/...`、共享 `useAuthorStream` 与 `extract_json_object`，`G1`–`G3`） |
| **P37-C** | `7170062` | 编课「AI 补目标与知识点关联」（`ChapterAiAssist.tsx`，零新增草稿路由复用 `/author/drafts/{id}/tasks`）+ 知识点页「AI 起草微课教材」（`NodeMaterialAiAssist.tsx`、`POST/GET /api/knowledge/nodes/{pack_id}/{node_id}/ai/...`）+ 同步更新 `ARCHITECTURE.md`、`CONTENT_AUTHORING.md`、`README.md`（`C1`–`C3`） |

### 7.2 架构克制与安全核查结果

- **零依赖、零新表实锤**：`git diff 4185636 -- package.json agent/package.json frontend/package.json pyproject.toml backend/app/storage.py` 输出为空（SQLite 保持 `user_version = 14`，`guided-hints 1.1.0` 与 Pi 会话键未改动）。
- **无过度设计与重复造轮子**：三项 AI 创作全部复用既有 `manager.start_author` 单任务槽、空工具集 `createAuthorSession`、共享 `extract_json_object` 与前端共享 `useAuthorStream` / `AuthorModeControl`；新增 UI 全部下沉至高内聚独立组件，未向 `Author.tsx` / `GraphEditor.tsx` / `NodeStudy.tsx` 硬塞大段流式逻辑。
- **隐私与安全底线**：跨专区课程/草稿/章节均做严格白名单归属校验；全链路零读取 `knowledge_notes` 私人笔记与凭据（均已由本机回环桩载荷断言验证）；离线演示模式严守 D-05 零假节点/假关联/假微课；暂存隐私扫描 0 命中。

### 7.3 主代理独立实测命令与结果（100% 离线，零触碰 8765）

| 验证项 | 独立实测命令 | 结果 |
|---|---|---|
| 生产构建与契约 | `pnpm.cmd build`；`backend\.venv\Scripts\python.exe scripts/export_api.py`；`pnpm.cmd --filter devlearn-web exec openapi-typescript openapi.json -o src/schema.d.ts --check` | **通过**（Worker `tsc` + 前端 `tsc --noEmit && vite build` 通过，OpenAPI 零漂移） |
| Node 单元与协议（9 文件） | `node --test test/markdown.test.mjs test/markdown-split.test.mjs test/eval/eval.test.mjs test/hash-route.test.mjs test/session.test.mjs test/teaching-settings.test.mjs test/approval.test.mjs test/author-session.test.mjs test/dev-proxy.test.mjs` | **68/68 通过** |
| 离线教学质量契约评测 | `node test/eval/run_eval.mjs` | **16/16 通过**（100% 离线） |
| 后端全量离线 `pytest` | `backend\.venv\Scripts\python.exe -m pytest -p no:cacheprovider test --ignore=test/test_launcher.py -q -rs` | **155 passed, 2 skipped (explicit live), 0 failed** |
| 串行隔离端口 Edge 回归（7 套件） | 严格依次执行 `node test/author_browser.mjs frontend/dist` 加 `--p37-c`、`--p37-b`、`--p37-a`、`--p37-0`、`--p34-a`、`--p33`、`--p27` | **7/7 全部通过**（含 1440px / 1280px / Edge 原生 125% 缩放、迟到请求竞态与键盘焦点核对，零 `pageerror`，零横向溢出） |
| 视觉截图独立目视核对 | 人工逐张核验 `test-results/p37-0/`（3 张）、`test-results/p37-a/`（4 张）、`test-results/p37-b/`（4 张）、`test-results/p37-c/`（4 张）共 15 张截图 | **全部通过**（暖纸白配色统一、中文排版与高对比控件清晰、无裁切溢出） |

### 7.4 未测项与残余风险

- 按本机验证约定跳过 `test/test_launcher.py`、`test/browser.mjs`、`test/launcher_browser.mjs`（保留日常 `127.0.0.1:8765` 实例）；未运行其余早期历史 Edge 套件及移动端专项（沿用桌面端优先决策 D-06）。
- 本轮验证严格 100% 离线，通过本机 `127.0.0.1` OpenAI 兼容桩验证真实协议链路与结构化/引文/隐私校验，**尚未执行外网真实模型创作质量抽检（`L1`）**，真实模型在长教程下的图谱提炼、目标关联与微课中文质量仍有待单独授权抽检或真人实操观察。
- 未重新构建 Windows 便携发行包或发布新版本标签（仍保留 `v1.2.0`）。

### 7.5 验收建议

- **结论**：`P37-0`、`P37-A`、`P37-B`、`P37-C` 全部满足验收条件 `R1`–`R2`、`M1`–`M3`、`G1`–`G3`、`C1`–`C3`，**建议用户签核 P37**；如希望实测真实模型的图谱提取、章节关联与微课起草质量，可另行单独授权执行 `L1` 小规模真实模型抽检后再签核。

---

## 八、授权真实模型创作质量抽检（`L1`，2026-12-21）

经用户单独明确授权，使用当前环境已配置的真实模型服务商（`do-code · deepseek-v4.1-flash`，`contextWindow = 32768`），在独立隔离临时数据目录中走完整 FastAPI + Node Pi Worker 真实链路，完成 5 项小规模抽检（未触碰 `127.0.0.1:8765` 与用户日常学习库；脱敏完整 JSON 报告仅留本机 `test-results/p37/l1-live-report.json`，不入库）：

| 用例编号 | 测试场景 | 状态与耗时（首字 / 总计） | Token（入 / 出） | 真实输出质量与边界核验 |
|---|---|---|---|---|
| **L1-B1** | P37-B 图谱 AI 提取（两章 HTTP 排错草稿） | `completed` · 11.6 s / 34.3 s | 1,118 / 926 | 一次通过严格 JSON 与逐字 `quote` 校验（`filteredCount = 0`）；提炼 6 个核心节点、7 条有向关系与 2 条缺口，未重复已有根节点；仅 1 条关系类型（`404 响应 → 502 响应` 选为 `alternative_to`）需作者在预览卡下拉微调为 `related_to`。 |
| **L1-B2** | P37-B 图谱 AI 提取（1 句空泛意向） | `completed` · 7.4 s / 9.6 s | 785 / 143 | 诚实返回 `kind: "insufficient"`，0 编造节点/边，并指出应补充的报文与排错证据。 |
| **L1-C1** | P37-C1 编课章节 AI 补目标与知识点关联 | `completed` · 18.1 s / 25.2 s | 968 / 1,508 | 一次通过校验（`filteredCount = 0`）；提炼出具体可观察的一句话学习目标；精准关联 `status-code` / `request-line` / `request-headers` 并准确排除无关节点 `gateway-timeout`（504）；`missingConcepts` 主动提醒补充 `502 Bad Gateway` 与 `反向代理/网关`。 |
| **L1-C2** | P37-C2 知识点 AI 起草微课（关联章节 + 私人笔记隔离） | `completed` · 24.1 s / 34.8 s | 730 / 1,027 | 一次通过校验；产出 442 字清晰三段式微课（「核心含义」「关键机制与适用边界」「简短实例与常见误区」），零编造材料外事实、适合 P34 知识点自检；预设私人笔记标记零泄漏（`leaked = False`），另附 3 条诚实缺口提示。 |
| **L1-C3** | P37-C2 知识点 AI 起草微课（无关章节边界） | `completed` · 7.5 s / 11.1 s | 742 / 303 | 对「网关超时 504」仅提供请求行章节时，诚实返回 `kind: "insufficient"` 并列出 5 条缺失事实，未借预训练知识编造。 |

**真实运行观察**：
- 上游接口在首次尝试 `L1-B1` 时出现 1 次超 120 s 无响应的偶发网络/服务商抖动，重跑后 5/5 全部一次通过；复杂结构化输出在带隐式推理的模型上首字约 12–24 s、总计 25–35 s，界面现有等待提示与随时「取消」机制匹配真实体验。
- **范围说明**：以上结果仅表明**重跑后五个抽检场景符合预期**（含结构化校验、原文依据核对、材料不足判定与私人笔记隔离；其中 `L1-B1` 曾出现 1 次关系类型需人工调整），不外推为首次成功率 100%、全部事实绝对正确或后端链路从不查询 `knowledge_notes` 表（后者已于下方 P37 补充修订 `P37-R4` 中彻底整改）。

---

## 九、P37 补充修订（2026-12-21，签核前复核整改）

基于 2026-12-21 另一位独立复核者在 `ac7369b` 上提交的补充审查（本地记录于 `test-results/p37-check-221427/P37_REVIEW.md`），主代理已逐条对照真实源码与复现截图完成独立核实，确认全部 4 项规格/边界缺陷与 2 项静态风险均真实存在。按用户指令纳入原 P37 补充修订（不另开新阶段，不新增运行依赖、不新增 SQLite 表、不新增源码文件，遵循 [D-08](DECISIONS.md#d-08个人可维护单仓库克制增量与渐进式抽离) 最小有效修复，且无需额外调用真实模型）：

| 编号 | 对应复核项 | 独立核实根因 | 最小有效修复与回归验收要点 |
|---|---|---|---|
| **P37-R1** | `C1` 手写目标被替换 + 29 条上限计数偏差 + 保存期填入竞态 | `ChapterAiAssist.tsx` 在异步返回回调中读取了过期闭包 `currentObjective`、`useEffect` 未监听 `currentObjective` 变更、`handleApply` 未阻止 `saving` 中填入；`Author.tsx` `slice(0, 30)` 截断后提示数量仍按未截断勾选数展示 | 1. 维护最新 `currentObjectiveRef`、`lastObjectiveRef` 与勾选快照 `objectiveCheckedAtRef`：结果返回按最新值决定是否默认勾选；`currentObjective` 任意变更立即取消默认勾选；填入时再次核对最新值（仅当作者未在勾选后改写目标时才替换），允许只采纳知识点；支持作者重新显式勾选后替换；保存中禁用填入。2. 按剩余名额（`30 - existingKnowledgeIds.length`）限制可勾选数，并由 `onApply` 返回真实新增数，保证提示数量与实际新增一致。补测等待期手写、返回后手写、作者重新显式勾选、保存期保护与 29+2 上限。 |
| **P37-R2** | `M1` 切换导语处理丢失手工修订 | `MarkdownImportDialog.tsx:158` 直接调用 `buildSplitDraft(parsed, nextMode, draft.title)` 全量重建章节并清空 `expandedKeys`，导致无关章节改名、改正文、删章与合并全部丢失 | 在既有 `frontend/src/markdownSplit.ts` 新增纯函数 `planPreambleModeSwitch(parsed, current, nextMode)`：优先就地剥离/切换未改动的导语相关项并完整保留所有无关章节编辑、删除、合并与展开态；仅当旧模式导语受影响项（已编辑/合并的「导语」章、已改动的第 1 章导语段或已手改的课程目标）确需重置时，在弹窗内联告知具体影响并允许「确认切换 / 取消」。补测 `markdown-split.test.mjs` 与 Edge 回归（覆盖编辑、删除、合并后切换与取消）。 |
| **P37-R3** | `P37-B §二` / `G1` 缺少按章选择与超限提示、共享裁剪静默丢弃来源 | `GraphAiAssist.tsx` 仅支持选整课/整稿；`zones.py:_assemble_extract_material` 水位裁剪未限制步长至次长项，输入 `5000 / 4800 / 4700` 会将首来源裁为 `0`（静默丢弃），微课复用同一函数同样受影响 | 1. 修复 `zones.py:_assemble_extract_material` 为精确升序水位分配，确保任一非空来源绝不被裁为 0。2. `ZoneGraphExtractRequest` 兼容保留 `courseIds`/`draftIds`，新增 `courseChapters`、`draftChapters`（后端严格校验归属当前专区与章节存在）与 `confirmTrim: bool = False`；`NodeMaterialDraftRequest` 同步增加 `confirmTrim: bool = False`。3. 两处后端总字数超过 6,000 且未显式确认 `confirmTrim=True` 时返回 422 拒绝静默裁剪；前端 `GraphAiAssist.tsx` 支持按课程/草稿展开按章勾选（复用既有 `GET /api/projects/{id}?workspace=practice-a` 与 `GET /api/author/drafts`，零新路由），`GraphAiAssist.tsx` 与 `NodeMaterialAiAssist.tsx` 均实时展示字数并在超 6,000 字时先提示缩减或显式确认均衡截取。补测单元、后端 422/确认截取、未选章节不入桩载荷与 Edge 回归。 |
| **P37-R4** | `G3` / `C2` 发送提示不符、微课输入校验缺口与 `knowledge_notes` 零查询约定 | `knowledge_notes.py:518` 调用 `_require_node → graph_for → noted_nodes` 触发 `SELECT node_id FROM knowledge_notes`；`node_material_draft_input` 未核对所选章节是否实际关联当前节点及版本一致；前端发送提示未列明随附的图谱/节点上下文 | 1. `node_material_draft_input` 改用 `knowledge_pack_for`（零查询 `knowledge_notes` / `node_mastery` / `progress`），并严格核验每条 `lessonRef` 满足当前节点 `projectId == course.manifest.id` 或 `knowledgePack == pack_id && knowledgeVersion == pack.version && node_id in lesson.knowledgeIds`，否则 422 拒绝。2. 最小化 `GraphExtractInput.existingNodes`（去除无用内部 `id` 字段），同步修正 `GraphAiAssist.tsx`、`NodeMaterialAiAssist.tsx`、`ChapterAiAssist.tsx` 与 `AuthorModeControl` 的发送范围提示与实际载荷完全一致。补测解除关联、同区无关章节、版本不匹配、SQL 追踪（零 `knowledge_notes` 查询）与本地桩载荷断言。 |
| **P37-R5** | 静态风险：`useAuthorStream` 首次 POST 返回前卸载未发取消 | `AuthorAssistant.tsx:73` 在收到 `runId` 后先因 `!mounted.current` 抛错而跳过 `/runs/{runId}/cancel`，导致单任务槽遗留未取消运行 | `useAuthorStream` 在 POST 返回 `runId` 后，只要 `!mounted.current \|\| cancelRequested.current` 且任务未终态，先尽力 `await api('/runs/{runId}/cancel', {})` 再按卸载状态抛错；去重取消请求并在卸载时清理。补测延迟 POST 响应下关闭面板后取消请求发出、任务终态与下一任务可立即启动。 |
| **P37-R6** | 静态风险：图谱同名已有节点歧义关系静默映射 | `GraphAiAssist.tsx:264` 与 `GraphEditor.tsx:271` 用单值 `Map` 按标题映射已有节点，同名节点存在时静默绑定到最后一个 | `GraphAiAssist.tsx` 按规范标题分组计数，命中多个同名已有节点的候选关系自动跳过并在预览区明确提示作者手动连线；`GraphEditor.tsx` 仅在同名已有节点唯一时复用，多同名时分配新 ID。补测同名已有节点场景。 |

- `2026-12-21` · 主代理独立核实 `P37_REVIEW.md` 全部问题，登记 `P37-R1`–`P37-R6` 补充修订方案并派发子代理实施。
- `2026-12-21` · **P37 补充修订（`P37-R1`–`P37-R6`）独立复验通过**：
  - **实施范围与克制核查**：零新增源码文件、零新增运行依赖、零新增 SQLite 表（保持 `v14`）、零新增后端 GET 路由；涉及 `agent/src/index.ts`、`backend/app/{zones,knowledge_notes}.py`、`frontend/src/{Author,AuthorAssistant,ChapterAiAssist,markdownSplit,MarkdownImportDialog,GraphAiAssist,GraphEditor,NodeMaterialAiAssist,style.css,schema.d.ts}`、`frontend/openapi.json` 及对应测试（前端设计沿用 `~/.gemini/config/skills/frontend-design/SKILL.md` 与暖纸白 D-06 规范）。
  - **独立离线实测证据（100% 离线，未触碰 8765，无需额外真实模型调用）**：
    - 生产构建与 OpenAPI 契约：`pnpm.cmd build` + `scripts/export_api.py` + `openapi-typescript --check` 通过（零漂移）；
    - Node 单元测试（9 文件）：**69/69 通过**（含 `planPreambleModeSwitch` 编辑/合并/删除/确认分支）；
    - 离线教学评测：`node test/eval/run_eval.mjs` **16/16 通过**；
    - 后端全量离线 `pytest`（`--ignore=test/test_launcher.py`）：**157 passed, 2 skipped (explicit live), 0 failed**（含 `_assemble_extract_material` `5000/4800/4700` 均衡水位分配、按章选择归属与桩载荷不含未选章节、超 6,000 字 422 与 `confirmTrim=True`、微课未关联/解除关联/版本不匹配 422、`set_trace_callback` 零查询 `knowledge_notes`/`node_mastery`/`progress`、`existingNodes` 去除内部 `id`）；
    - 串行隔离端口 Playwright Edge 回归（5 套件）：`--p37-a`、`--p37-b`、`--p37-c`、`--p37-0`、`--p27` **5/5 全部通过**（覆盖等待期与返回后手写目标保护、保存期禁用填入、作者显式重勾生效、29+2 上限精确计数 1 条、Markdown 编辑后切换导语保留与内联确认/取消、图谱按章选择与超限确认、同名已有节点跳过歧义关系提示、延迟 POST 卸载自动取消并释放单任务槽、微课超限确认与准确隐私披露、1440px/1280px/125% 缩放零横向溢出），并完成 5 张更新截图目视核对。
  - **更新验收建议**：原 `P37-0`、`P37-A`、`P37-B`、`P37-C` 与本次补充修订 `P37-R1`–`P37-R6` 均已独立复验通过，**建议用户签核 P37**（状态维持 `已复验待用户签核`，等待用户正式签核）。
- `2026-12-22` · **P37 复验定点收口修复与针对性回归（基于 `330498f` 复验报告 `test-results/p37-recheck-330498f/P37_RECHECK.md`）**：
  - 按用户「定点修复 + 针对性回归、控制修订规模」要求，零新增文件/依赖/路由/表结构，精准收口 5 处边界细节：
    1. **R2**：`markdownSplit.ts` 新增 `preambleHostKey` 追踪实际承载导语的章节，解决删除原第 1 章后往返切换导语导致导语重复的问题；`MarkdownImportDialog.tsx` 在确认切换时保留最新 `title`，避免确认期间编辑的课程名被旧计划回退。
    2. **R3**：`GraphAiAssist.tsx` 与 `NodeMaterialAiAssist.tsx` 移除单段文本框 `maxLength=6000` 静默截断，超 6,000 字时保留完整粘贴内容、展示明确提示并禁用提交直至用户精简；保留多来源均衡截取确认机制。
    3. **R5**：`AuthorAssistant.tsx` 将取消去重改为仅对在途/已成功取消去重，失败时清除占用状态并向 `ChapterAiAssist` / `GraphAiAssist` / `NodeMaterialAiAssist` 抛出提示，支持 503 失败后再次点击「取消」重试成功并释放单任务槽。
    4. **R6**：`GraphAiAssist.tsx` 在延迟响应返回时改为基于实时 `currentNodesRef.current` 构建候选并校验同名歧义边，且填入前再次核对最新节点同名状态。
    5. **R4**：更新三处 AI 面板与 `AuthorModeControl` 的发送范围文案，明确列出随附的课程/草稿标题、章节名与章节目标，并将表述收紧为「不会向模型发送私人笔记与学习进度」，准确区分本机视图读取与模型外发。
  - **针对性离线复验结果**：`pnpm.cmd build` + `openapi-typescript --check` 通过；`node --test test/markdown-split.test.mjs` **7/7 通过**；串行 Edge `--p37-a`、`--p37-b`、`--p37-c` **3/3 全部通过**（覆盖删首章两次往返无重复导语、确认期改课名保留、图谱与微课单段 >6,000 字保尾阻断、取消 503 后二次重试到 `cancelled` 并续启下一任务、等待期新增未保存同名节点实时跳过歧义边与更新后隐私文案校验）；暂存隐私扫描 0 命中。**维持「建议用户签核 P37」结论**（状态 `已复验待用户签核`）。
- `2026-12-22` · **用户正式签核 P37**（终态代码提交 `a69d3ee`，状态更新为 `用户已签核`，同步更新 `AGENTS.md` 与 `docs/PHASE_INDEX.md`）。
