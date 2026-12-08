# P18 知识点已学标记与图谱徽章点亮

**目标**　补齐「知识图谱 ↔ 知识点微课」的学习正反馈闭环：允许学习者在知识点微课页一键标记/取消「已学」，并与既有「关联课程全部学完」自动推导自然融合，在知识图谱画布、图例、节点列表与详情抽屉中以克制美观的徽章体系即时点亮，重启持久保留且严格遵守 P16 隐私脱敏边界。

**状态**　**2026-12-08：`P18` 已验收签核通过并提交推送**。阶段起始提交 `abbf33f`（`P17-A/B` 全部已验收签核并推送至 `origin/main`）。

> **工程与设计护栏**：
> - **零新增运行依赖**：后端仅使用现有 FastAPI / Pydantic / Python 标准库 SQLite，前端仅使用既有 Cytoscape 原生 SVG `background-image` 能力；
> - **独立持久化、不污染个人标签**：新增 `node_mastery` 表（显式迁移 `v12 → v13`），不借用 `knowledge_tags`，确保「我的标签」统计纯净；
> - **严格遵守 P16 隐私与级联边界**：导出专区包绝不包含个人已学状态；覆盖升级同 ID 自定义专区时保留用户既有 `node_mastery`；删除自定义专区时单事务级联清理 `node_mastery`；
> - **设计规范来源**：遵循已安装技能 `frontend-design`（`~/.gemini/config/skills/frontend-design/SKILL.md`）与 [D-06](DECISIONS.md#d-06全站统一浅色暖纸白与工程深青绿主题覆盖总指导书-91-深色默认)，通过 P9-D CSS Token 审计（`0` 违规）。

---

## 一、实施范围与技术方案

### 1. 后端持久化与 API（[storage.py](../backend/app/storage.py)、[knowledge.py](../backend/app/knowledge.py)、[knowledge_notes.py](../backend/app/knowledge_notes.py)、[zones.py](../backend/app/zones.py)）
1. **SQLite 显式迁移 `v12 → v13`**（[storage.py](../backend/app/storage.py)）：
   - 在显式迁移链追加 `version < 13` 步骤，创建表：
     ```sql
     CREATE TABLE IF NOT EXISTS node_mastery (
       pack_id TEXT NOT NULL,
       node_id TEXT NOT NULL,
       mastered_at TEXT NOT NULL,
       PRIMARY KEY (pack_id, node_id)
     )
     ```
   - `History` 新增 `mastered_nodes(pack_id: str) -> list[str]`、`is_node_mastered(pack_id: str, node_id: str) -> bool` 与 `set_node_mastery(pack_id: str, node_id: str, *, mastered: bool) -> None`。
2. **契约与端点扩展**：
   - `GraphView`（[knowledge.py](../backend/app/knowledge.py)）新增 `masteredNodeIds: list[NodeId] = Field(default_factory=list)`，由 `graph_for()` 读取 `node_mastery` 并过滤为当前图谱有效节点；
   - `NodeStudyView`（[knowledge_notes.py](../backend/app/knowledge_notes.py)）新增 `mastered: bool = False`；
   - `knowledge_notes.py` 新增 `POST /api/knowledge/nodes/{pack_id}/{node_id}/mastery`（请求体 `NodeMasteryUpdate(mastered: bool)`，返回最新 `NodeStudyView`；校验专区与节点存在，受全局会话与 CSRF 中间件保护）；
   - `zones.py:remove_zone` 级联删除归属该专区的 `node_mastery` 记录；验证 `zone_bundles.py` 导出不含 `node_mastery`、升级保留 `node_mastery`；
   - 同步重新生成 `frontend/openapi.json` 与 `frontend/src/schema.d.ts`（`openapi-typescript --check` 零漂移）。

### 2. 前端微课标记与状态同步（[NodeStudy.tsx](../frontend/src/NodeStudy.tsx)、[Workspace.tsx](../frontend/src/Workspace.tsx)）
- 在知识点微课页（`NodeStudyMain`）提供清晰顺手的已学切换交互：
  - 右上角操作栏（`编辑内容` 左侧）与页底阅读结束区均提供一致的切换按钮：**`标记为已学`** ↔ **`✓ 已学`**（点击调用 `POST /api/knowledge/nodes/{packId}/{nodeId}/mastery`，支持取消标记，失败给出明确报错提示）；
  - 与「关联课程全部学完」融合：当关联课程章节全部完成（`courseMastered === true`）但尚未手动勾选时，清晰展示 `✓ 已学 · 课程达成`（仍可按需手动记录或取消手动标记，语义清晰不混淆）；
  - `Workspace.tsx` 在 `NodeStudyMain` 更新 `mastered` 后，同步即时更新内存中 `knowledge.masteredNodeIds`，切回图谱零延迟点亮。

### 3. 图谱美观徽章与联动展示（[Graph.tsx](../frontend/src/Graph.tsx)、[style.css](../frontend/src/style.css)）
- **节点圆心矢量对勾 + 柔和双环徽章**：
  - 融合 `masteredIds = new Set([...manualMasteredIds, ...courseMasteredIds])`；
  - 保留节点原有类型色彩（领域青绿、概念紫、框架蓝、项目橙等），为 `node.mastered` 叠加精致的**纯白细线矢量对勾 SVG**（Cytoscape 原生 inline SVG data-URI `background-image`，居中 `54%–58%` 尺寸，任意缩放均清晰锐利）+ 白色描边与柔和深青绿外环（`--graph-mastered`）；
  - 调优 `node.mastered.noted`（个人笔记金琥珀外环）与 `node.focus.mastered`（选中聚焦环）的叠加层次，确保三态共存不杂乱、高对比且不失克制；
- **全视图一致反馈**：
  - 图谱底部图例显示 `✓ 已学 (已学数 / 总节点数)`；
  - 节点列表（`.graph-list`）中已学节点显示轻巧青绿 `✓` 标记；
  - 节点详情抽屉状态区清晰展示 `✓ 已学`（或 `✓ 已学（关联课程达成）`）。

---

## 二、涉及文件与风险评估

- **涉及文件**：
  - 后端：`backend/app/storage.py`、`backend/app/knowledge.py`、`backend/app/knowledge_notes.py`、`backend/app/zones.py`
  - 契约与前端：`frontend/openapi.json`、`frontend/src/schema.d.ts`、`frontend/src/NodeStudy.tsx`、`frontend/src/Graph.tsx`、`frontend/src/Workspace.tsx`、`frontend/src/style.css`
  - 测试与文档：`test/test_knowledge_notes.py`（或对应后端单测）、`test/test_zone_bundles.py`、`test/test_zones.py`、`test/author_browser.mjs`、`docs/ARCHITECTURE.md`（更新迁移版本 `v13`）
- **主要风险与应对**：
  - **CSP 核实**：已核实 [security.py](../backend/app/security.py#L59) 现有 `Content-Security-Policy` 已声明 `img-src 'self' data:`，无需放宽任何安全策略即可直接渲染 Cytoscape 内联矢量 SVG 图标；
  - **小尺寸节点下对勾过粗或偏心**：通过桌面（`1440×960`）、`125%` 缩放与移动端（`390×844`）真实 Edge 截图逐项人工目检圆点、圆角矩形（`project` 节点）与领域大节点的对勾居中与锐利度。

---

## 三、可观察的验收通过条件

1. 后端迁移 `v12 → v13` 幂等通过；`POST /api/knowledge/nodes/{pack_id}/{node_id}/mastery` 正常切换、非法/不存在节点返回 `404`、缺 CSRF 拒绝返回 `403`；重启后 `GraphView.masteredNodeIds` 与 `NodeStudyView.mastered` 持久恢复；
2. 导出专区包不包含 `node_mastery`；覆盖升级自定义专区保留 `node_mastery`；删除自定义专区级联清理 `node_mastery`；
3. 在知识点微课页点击「标记为已学」后变为「✓ 已学」，返回知识图谱即刻在对应节点呈现清晰美观的纯白矢量 `✓` 与外环徽章，底部图例统计、节点列表与详情抽屉同步更新；再次点击可取消标记并实时熄灭；
4. OpenAPI 类型契约 `--check`、前端构建、CSS Token 审计（`0` 违规）、Node 单元测试、离线 `pytest` 与全套 Edge 端到端回归（含桌面/移动实机截图核验）全绿。

---

## 四、P18 验收记录与签核状态（2026-12-08）

### 1. 变更与护栏核验
- **零新增运行依赖 / 显式迁移 `v12 → v13`**（[storage.py](../backend/app/storage.py)、[knowledge.py](../backend/app/knowledge.py)、[knowledge_notes.py](../backend/app/knowledge_notes.py)、[zones.py](../backend/app/zones.py)）：
  - SQLite 显式升级至 `PRAGMA user_version = 13`，新增独立 `node_mastery(pack_id, node_id, mastered_at)` 表，不污染 `knowledge_tags`；
  - `GraphView` 新增 `masteredNodeIds`，`NodeStudyView` 新增 `mastered`，新增 `POST /api/knowledge/nodes/{pack_id}/{node_id}/mastery`（校验存在性 `404`、额外字段 `422`、缺 CSRF `403`）；
  - 删除自定义专区与编辑图谱删除节点均单事务级联清理 `node_mastery`；专区包导出零泄漏 `node_mastery`，覆盖升级保留 `node_mastery`，副本导入以全新状态起步；
  - 同步更新 `frontend/openapi.json`、`frontend/src/schema.d.ts` 与 `docs/ARCHITECTURE.md`（`v13` / 13 张表），并核对与实时 FastAPI `app.openapi()` 一致。
- **微课标记与图谱美观徽章**（[NodeStudy.tsx](../frontend/src/NodeStudy.tsx)、[Graph.tsx](../frontend/src/Graph.tsx)、[Workspace.tsx](../frontend/src/Workspace.tsx)、[style.css](../frontend/src/style.css)）：
  - 微课页右上角与页底提供一致的 `标记为已学` ↔ `✓ 已学` 切换（由关联课程全部学完自动达成的节点清晰显示 `✓ 已学 · 课程达成`），切换后零延迟同步图谱内存态；
  - 图谱节点保留原有类型色相，已学节点叠加居中纯白细线矢量 `✓` SVG（原生 `img-src 'self' data:`）+ 白边隔断与柔和深青绿外环（`project` 节点配圆角矩形外环、`noted` 节点配金琥珀外环不打架）；图例升级为 `✓ 已学 (N / 总数)`，节点列表与详情抽屉同步联动；
  - 独立复跑同时捕获并根除了两处图谱路由竞态：① `Workspace.tsx` 归一化 effect 增加实时 `parseHashRoute(window.location.hash)` 防护，消除 `reload → 立即 goBack()` 偶发覆盖历史记录的竞态（5/5 连续压力复测全绿）；② `Graph.tsx` 增加 `lastAppliedTargetRef`，防止 `保存图谱` / 切换已学原地更新 `data` 时重触发旧 `target` 抢走选中节点。
- **隐私与独立编辑保护**：P18 全量 diff 隐私与本机路径扫描 0 命中；用户未提交的 `docs/DevLearn-guide-V1.2/MASTER_GUIDE.md` 全程未触碰。

### 2. 独立复跑命令与结果
| 检验项 | 实际命令 | 结果 |
|---|---|---|
| OpenAPI 契约与类型检查 | `pnpm --filter devlearn-web exec openapi-typescript openapi.json -o src/schema.d.ts --check` + 对比实时 FastAPI `app.openapi()` | 退出 `0`（契约零漂移） |
| 前端类型检查与构建 | `pnpm --filter devlearn-web build` | 退出 `0`（`tsc --noEmit && vite build` 清洁通过） |
| CSS Token 审计 | `style.css` & `author.css` 正则审计 | 退出 `0`（`CSS token violations: 0`） |
| Node 单元测试 | `node --test test/hash-route.test.mjs test/session.test.mjs test/teaching-settings.test.mjs test/approval.test.mjs test/author-session.test.mjs test/dev-proxy.test.mjs` | 退出 `0`（`34 passed, 0 failed`） |
| 后端离线 `pytest` | `backend\.venv\Scripts\python.exe -m pytest test --ignore=test/test_launcher.py -q` | 退出 `0`（`114 passed, 2 skipped`，含 `v12→v13`、CSRF/404/重启、专区导出/升级/删专区清理全覆盖） |
| Edge 工作台与 P18 徽章回归 | `node test/author_browser.mjs frontend/dist --workbench-visual` | 退出 `0`（已目检 `p18-graph-mastered-desktop.png`、`p11b-node-study.png`、`graph-mobile.png`） |
| Edge 编课与伴读回归 | `node test/author_browser.mjs frontend/dist --assistant` | 退出 `0` |
| Edge 动效与排版回归 | `node test/author_browser.mjs frontend/dist --visual` | 退出 `0` |
| Edge 正式课程回归 | `node test/course_browser.mjs frontend/dist` | 退出 `0` |

### 3. 未验证项与风险说明
- 因本机 `127.0.0.1:8765` 保留给用户运行中的本地服务，未运行绑定 `8765` 的 `test/test_launcher.py`、`test/browser.mjs`、`test/launcher_browser.mjs`。

### 4. 验收建议与用户签核
- **规划/验收官建议**：`P18` 全部功能、安全边界、自动化回归与实机徽章视觉效果均已达标，**建议签核通过并提交推送至 `origin/main`**。
- **用户签核状态**：**2026-12-08 用户已明确签核通过 `P18` 并批准提交推送至 `origin/main`**。
