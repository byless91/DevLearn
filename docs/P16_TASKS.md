# P16 开放学习专区包导出与一键导入闭环

**目标**　在保持 **Local-First 形态 A（零中心服务器、零账号系统、零新增运行依赖、零数据库迁移）** 的前提下，打通 DevLearn 作为开放工程学习平台的核心生态闭环——**「人人皆可编排专区 → 一键导出标准专区包（`.zip` / 公开 GitHub 仓库）→ 他人一键安全导入学习并可复制二次编排」**，分两批逐批实施与独立验收：
1. **P16-A（标准专区包规范 `devlearn-zone-bundle` v1、隐私剥离与一键导出 `.zip`）**：定义人类可读、天然适配 GitHub 仓库浏览的标准专区包格式，支持在「课程与内容」和「知识图谱」一键预览摘要并导出任意专区的完整学习资产（图谱结构 + 知识点微课与参考资料 + 归属已发布课程），严格剥离一切本机路径、密钥与个人私有数据。
2. **P16-B（本地 `.zip` + 公开 GitHub URL 一键导入、反 Zip Bomb 安全防线、冲突升级与二次编排）**：提供统一的「只读预览 → 确认安装」双渠道导入链路（本地 `.zip` 直传 + 公开 GitHub 仓库 / 子目录链接拉取），支持新专区创建、同 ID 专区平滑升级（保留学习进度与个人标签）及另存副本，并增强「复制为我的专区」同步复制知识点微课正文，彻底闭环「编排 → 导出 → 导入 → 二次魔改」。

**状态**　**2026-12-07：`P16-A`（`b702a28`）与 `P16-B` 均已验收签核通过，`P16` 全阶段完成**。阶段起始提交 `769c11f`（`P15-A/B` 全部已验收签核并推送至 `origin/main`）。

> **工程护栏（遵循 D-01–D-08 与公开仓库安全基线）**：
> - **零新增运行依赖**：后端仅用 Python 3.13 标准库（`zipfile`、`io`、`hashlib`、`json`、`urllib`），通过原生 `application/zip` 原始字节流上传，**不引入 `python-multipart` 或任何第三方库**；前端零新增 npm 依赖；
> - **零数据库迁移**：保持 `PRAGMA user_version = 12` 不变，完全复用既有 `custom_zones`、`knowledge_notes` 与 `installed_packs(kind='project')` 单事务落库；
> - **遵循 D-08 模块解耦**：新增独立后端模块 `backend/app/zone_bundles.py` 承担专区包打包、校验与双渠道导入逻辑，不继续堆胖已超 470–510 行的 `zones.py` / `packs.py`；
> - **导出必脱敏、导入必沙箱**：严禁导出密钥、本机路径、学习进度、对话记录与未发布草稿；所有导入包均按不可信输入校验，严防 Zip Bomb、路径穿越、符号链接与 SSRF，导入后的 Python 代码自测题继续受现有显式点击信任提示与 Windows Job Object 5s 沙箱保护；
> - **设计规范来源**：遵循已安装技能 `frontend-design`（`~/.gemini/config/skills/frontend-design/SKILL.md`）与 [D-06](DECISIONS.md#d-06全站统一浅色暖纸白与工程深青绿主题覆盖总指导书-91-深色默认)，通过 P9-D CSS Token 审计（0 违规）。

---

## 一、正式调研关键发现（基于 `769c11f` 源码核实）

1. **零新增依赖即可实现 ZIP 上传与 GitHub 拉取**（[backend/pyproject.toml](../backend/pyproject.toml)、[backend/app/project_sources.py](../backend/app/project_sources.py)）：
   - 后端仅声明 `fastapi`、`uvicorn`、`pydantic` 三个运行依赖（不含 `python-multipart`）。使用原生 `Content-Type: application/zip` 原始请求体（带 `X-CSRF-Token` 与 `<= 2 MiB` 上限校验）即可零依赖完成浏览器文件上传；
   - GitHub 拉取可直接复用 `project_sources.py` 的 `parse_github_target` 与 SSRF 防护的 `github_fetch` 钩子（仅放行 `api.github.com` / `raw.githubusercontent.com`，测试可离线注入桩函数零外网调用）。
2. **自定义专区数据模型决定落库目标必须是 `custom_zones` 而非 `installed_packs(kind='knowledge')`**（[backend/app/knowledge.py](../backend/app/knowledge.py)、[backend/app/zones.py](../backend/app/zones.py)）：
   - `ImportedKnowledge`（旧版只读知识包）要求所有来源链接必须是 `github.com` 且每个节点至少 1 条引证；而用户在 DevLearn 自建的专区使用 `CustomZoneDocument`（`FlexibleSource` 支持任意 HTTPS 文档链接，允许初学者零引证建节点）；
   - 因此，导入的专区包统一落入 `custom_zones` + `knowledge_notes` + `installed_packs(kind='project')`，可实现 **100% 无损往返导出/导入**且**零数据库迁移**。
3. **微课正文格式天然兼容 GitHub 仓库阅读**（[backend/app/knowledge_notes.py](../backend/app/knowledge_notes.py#L89-L114)）：
   - 现有内置微课 `content/knowledge-docs/<pack>/<node>.md` 已采用「顶部可选 `<!-- devlearn-resources: [...] -->` 注释 + 纯净 Markdown 正文」格式；
   - 专区包复用同一格式输出 `zone/nodes/<nodeId>.md`，作者解压后直接推送到公开 GitHub 仓库即可获得美观可读的 Markdown 知识库，他人直接粘贴仓库链接即可一键导入。
4. **「复制为我的专区」联动补缺**（[backend/app/zones.py](../backend/app/zones.py#L194-L241)）：
   - 当前 `create_zone(cloneFrom=...)` 仅复制图谱 JSON，未同步复制 `knowledge_notes` 中的微课正文与参考链接；`P16-B` 顺手补齐复制微课正文，让导入他人专区后点击「复制为我的专区」真正获得完整的二次编排起点。

---

## 二、标准专区包格式规范（`devlearn-zone-bundle` v1）

压缩包（`<zoneId>-v<version>.devlearn-zone.zip`）与公开 GitHub 仓库目录采用**完全一致的目录结构**（解压即可直接推 GitHub，或放到仓库子目录通过 `/tree/<branch>/<subdir>` 导入）：

```text
bundle.json                          # 清单：schemaVersion=1, bundleId, zoneId, title, summary, version,
                                     #      author, license, homepage?, repository?, tags[], exportedAt,
                                     #      courses[{id, title, version}], filesSha256{relPath: sha256}
zone/
  graph.json                         # CustomZoneDocument（version, title, summary, sources, nodes, edges）
  nodes/
    <nodeId>.md                      # 可选顶部 <!-- devlearn-resources: [...] --> + 微课 Markdown 正文（≤ 32 KiB）
courses/
  <courseId>/
    manifest.json                    # 标准 DevLearn 课程 Manifest（knowledgePack 对齐 zoneId）
    starter/<name>.(txt|md|py)       # 课程原稿或初始文件（≤ 64 KiB）
    lessons/<stepId>.md              # 每章教材 Markdown（≤ 64 KiB）
```

**强制脱敏边界（绝不打入导出包）**：
- `provider-credentials.json` 与任何 API Key / 环境变量；
- `bindings` 本机 NTFS 目录绝对路径与 `file_changes` 写盘审计；
- `progress` 个人学习进度、`knowledge_tags` 个人标签、`tutor_sessions` / `runs` 对话历史、`project_digests` 临时读码缓存；
- 未发布的 `course_drafts` 草稿（仅导出归属该专区的已发布课程；可选勾选是否包含当前节点微课正文与资源链接）。

---

## 三、分批实施详细方案与涉及文件

### 批次 P16-A：专区包规范 v1、隐私剥离与一键导出 `.zip`

#### 1. 后端导出引擎与路由
- **新增 [backend/app/zone_bundles.py](../backend/app/zone_bundles.py)**、注册至 **[backend/app/main.py](../backend/app/main.py)**：
  - 定义 `ZoneBundleManifest`（`schemaVersion: Literal[1]`、`bundleId`、`zoneId`、`title`、`summary`、`version`、`author`、`license`、`homepage`、`repository`、`tags`、`exportedAt`、`courses`、`filesSha256`）、`ZoneBundleExportSummary` 与 `ZoneBundleExportRequest`（`author`、`license`、`version`、`homepage`、`repository`、`tags`、`includeNodeNotes: bool = True`、`courseIds: list[ContentId] | None = None`）；
  - `GET /api/zones/{zone_id}/bundle/summary`：返回该专区可导出的只读摘要（节点数、含微课正文节点数、归属已发布课程列表、默认版本、是否含 Python 自测题、脱敏声明）；
  - `POST /api/zones/{zone_id}/bundle/export`（受 CSRF / Host / Origin 防护）：
    - 校验专区存在，收集 `CustomZoneDocument`（内置专区经 `resolve_knowledge_pack` 转换为 `CustomZoneDocument` 快照，支持直接导出分享或作为模板）、按 `includeNodeNotes` 导出节点微课 `zone/nodes/<nodeId>.md`（仅导出已有默认文档或个人编辑过的节点，跳过空白占位模板，避免无意义膨胀）与归属该专区的已发布课程快照（内置/已安装课程统一序列化为 `manifest.json` + `starter/...` + `lessons/*.md`，重验全部 URL 合法 HTTPS 且无空字符）；
    - 计算所有内容文件 SHA-256 写入 `bundle.json` 的 `filesSha256`，在内存 `BytesIO` 中构建确定性排序的 `.zip` 字节流（强制 `ZIP_DEFLATED` 与固定时间戳/权限，拒绝任何超出单文件/总包上限的异常内容），以 `application/zip` + `Content-Disposition: attachment; filename="<zoneId>-v<version>.devlearn-zone.zip"` 返回。
- **前端二进制下载助手**（[frontend/src/api.ts](../frontend/src/api.ts)）：
  - 新增轻量 `apiBlob(path, data, options?)`（复用 `X-CSRF-Token`、超时与非预期错误 JSON 解析，返回 `{ blob, filename }`）。

#### 2. 前端导出弹窗与入口
- **[frontend/src/LocalContent.tsx](../frontend/src/LocalContent.tsx)**、**[frontend/src/Graph.tsx](../frontend/src/Graph.tsx)**、**[frontend/src/Workspace.tsx](../frontend/src/Workspace.tsx)**、**[frontend/src/style.css](../frontend/src/style.css)**：
  - 在「课程与内容」每个学习专区卡片操作栏与「知识图谱」顶栏提供清晰的 **「导出专区包」** 按钮；
  - 点击打开轻量导出确认弹窗：展示将打包的知识点数、微课正文数与归属课程勾选清单，提供可选填写的 `作者署名`、`协议（默认 CC-BY-4.0 / MIT）`、`版本号`、`仓库主页链接（可选）` 以及「包含知识点微课正文与参考资料」开关（附醒目脱敏说明：「自动剥离本机路径、API Key、学习进度与对话记录」）；
  - 点击「下载专区包（.zip）」触发真实浏览器文件下载并给出清晰状态提示。

---

### 批次 P16-B：本地 `.zip` / GitHub URL 一键导入、安全校验与二次编排

#### 1. 后端双渠道解析、安全防线与单事务安装
- **[backend/app/zone_bundles.py](../backend/app/zone_bundles.py)**、**[backend/app/zones.py](../backend/app/zones.py)**：
  - **严格包体安全限制**：
    - ZIP 压缩包上传上限 `2 MiB`（`2_097_152` B）；解压总上限 `4 MiB`（`4_194_304` B）；条目数上限 `160`；单文件上限 `64 KiB`（微课正文 `<= 32 KiB`）；单包最多 `8` 门课程；
    - 严禁符号链接（检查 Unix mode `0o120000`）、加密条目、路径穿越（`..`、盘符、反斜杠、前导 `/`）、空字符及白名单外的任何文件路径（支持剥离 GitHub 归档或手动打包常见的单一顶层目录前缀）；
    - 流式逐块读取并实时累加解压字节数，超 `4 MiB` 立即中止（防 Zip Bomb）；
    - 若 `bundle.json` 包含 `filesSha256`，强制逐文件核对 SHA-256 摘要，篡改或缺失一律返回 `422`；
    - 全量 Pydantic 校验（`ZoneBundleManifest`、`CustomZoneDocument`、`Manifest`、`CourseResource`、`SelfTest`），并交叉验证课程 `knowledgeIds` 均存在于图谱节点中、所有 `node.projectId` 指向有效课程。
  - **双渠道预览接口（统一生成一次性确认 Token，5 分钟有效，绑定会话 Owner）**：
    - `POST /api/zones/bundles/preview/zip`（CSRF 保护，接收原生 `application/zip` 字节体 `<= 2 MiB`）；
    - `POST /api/zones/bundles/preview/github`（CSRF 保护，接收 `{ url: str }`）：复用 `project_sources.parse_github_target` 与 `project_sources.github_fetch` 抓取 GitHub 仓库或 `/tree/<branch>/<subdir>` 内的白名单文件（`bundle.json` → `zone/graph.json` → `zone/nodes/*.md` → `courses/*/*`），同样受文件数与 `4 MiB` 总量上限约束，测试可离线 mock `github_fetch` 零外网依赖；
    - 两者统一返回 `ZoneBundlePreview`：`token`、`sourceKind`（`"zip" | "github"`）、`sourceRef`、`manifest`、节点数/微课数/课程列表、`pythonExerciseCount`（若 > 0 明确标示含外部 Python 代码自测题，默认须显式点击才运行）、`conflict`（`"none" | "builtin" | "existing_custom"`）以及已有本地版本对比信息。
  - **确认安装与取消接口**：
    - `POST /api/zones/bundles/confirm`（`{ token, mode: Literal["auto", "upgrade", "copy"] = "auto" }`）：
      - 冲突处理：
        - 无冲突（`conflict == "none"`）：直接按原 `zoneId` 与 `courseId` 安装；若某课程 ID 恰好与本地其他专区课程/内置课程重名，自动重映射该课程 ID 并同步改写 `node.projectId` 与 `manifest.id`；
        - 命中内置专区（`conflict == "builtin"`）：**绝不覆盖内置专区**，强制按 `"copy"` 分配全新 `zoneId` 与 `courseId` 完整重映射导入；
        - 命中已有自定义专区（`conflict == "existing_custom"`）：支持用户选择 **`"upgrade"`**（原地升级图谱、刷新微课与捆绑课程快照，**平滑保留既有 `progress` 学习进度与 `knowledge_tags` 个人标签**）或 **`"copy"`**（另存为新专区副本，完整重映射所有 `zoneId` / `courseId` / `knowledgePack` / `node.projectId`）；
      - 全部写入（`custom_zones`、`knowledge_notes`、`installed_packs(kind='project')`）在**单条 SQLite 事务**内原子提交，返回 `ZoneBundleInstalled`（最终 `zoneId`、`title`、`courseIds`、`upgraded`）。
    - `POST /api/zones/bundles/cancel`（`{ token }`）：主动释放预览缓存。
  - **增强 `zones.py:create_zone(cloneFrom=...)`**：复制专区时一并复制源专区的有效 `knowledge_notes` 到新专区，确保「导入专区 → 复制为我的专区」完整继承全部微课正文与参考资源。

#### 2. 前端一键导入界面
- **[frontend/src/api.ts](../frontend/src/api.ts)**、**[frontend/src/LocalContent.tsx](../frontend/src/LocalContent.tsx)**、**[frontend/src/Workspace.tsx](../frontend/src/Workspace.tsx)**、**[frontend/src/style.css](../frontend/src/style.css)**：
  - `api.ts` 新增轻量 `apiUploadBinary(path, blob, options?)`（`Content-Type: application/zip` + `X-CSRF-Token` + 35s 超时）；
  - 在「课程与内容」顶部新增醒目入口 **「导入专区包」**（与「新建阅读课」协调并列，旧版「导入本机目录」收纳为次级入口或清晰区分）：
    - 面板内提供两栏切换：**「上传 `.zip` 专区包」**（原生文件选择框 `.zip`）与 **「粘贴 GitHub 仓库链接」**（如 `https://github.com/owner/repo` 或 `/tree/main/zones/xxx`）；
    - 解析完成后呈现结构化**只读预览卡片**：专区名称/版本/作者/协议、知识点与微课数量、包含课程列表、Python 代码题安全提示（如有）、冲突处理单选（覆盖升级保留进度 vs 另存新专区副本）；
    - 确认导入后自动刷新专区列表与课程目录，提供「立即进入图谱学习」直达按钮并可随时「复制为我的专区」二次编排。

---

## 四、主要风险与缓解措施

1. **Zip Bomb、路径穿越与恶意篡改包风险**：
   - *缓解*：后端流式逐块解压计数（压缩 `<= 2 MiB`、解压 `<= 4 MiB`、条目 `<= 160`、单文件 `<= 64 KiB`），强制拒绝符号链接/加密包/非白名单路径/`..`，并校验 `filesSha256` 与全量 Pydantic Schema；所有 Markdown 渲染沿用 `react-markdown` `skipHtml` 白名单防 XSS。
2. **ID 冲突与覆盖内置内容风险**：
   - *缓解*：严禁覆写内置专区与内置课程；自定义专区冲突显式交由用户选择「升级（保进度/标签）」或「另存副本（全链路重映射 `zoneId`、`courseId`、`knowledgePack`、`node.projectId`）」，全部落库封装在单事务内失败即回滚。
3. **导出误带私有数据风险**：
   - *缓解*：导出白名单仅读取图谱、勾选的微课正文与已发布课程快照，彻底物理隔离 `provider-credentials.json`、`bindings`、`progress`、`tutor_sessions`、`runs`、`project_digests` 与 `course_drafts`，并在单元测试中断言导出的 `.zip` 字节流中绝不含任何私钥/本机路径/进度标记。
4. **独立编辑保护**：全程不触碰、不暂存用户本地未提交的 `docs/DevLearn-guide-V1.2/MASTER_GUIDE.md`。

---

## 五、可观察的验收条件（按批次独立验收）

### 通用硬门禁
- `scripts/export_api.py` + `openapi-typescript --check`、`pnpm --filter devlearn-agent build`、`tsc --noEmit`、`pnpm --filter devlearn-web build` 均退出 `0`；
- P9-D CSS Token 审计（`style.css` & `author.css`）`0` 违规；
- 全量离线 `pytest`、Node 单测与隔离端口 4 套 Edge 回归（`--workbench-visual`、`--assistant`、`--visual`、`course_browser.mjs`）均退出 `0`；
- 人工复核桌面 `1440×960` 与移动 `390×844` 实机截图，零横向溢出与视觉退化。

### 批次专项验收条件
- **P16-A**：
  1. 后端 `pytest` 实证：`GET /api/zones/{zone_id}/bundle/summary` 与 `POST /api/zones/{zone_id}/bundle/export` 可正确导出自定义专区与内置专区 `.zip`，包内完整包含 `bundle.json`（含准确 `filesSha256`）、`zone/graph.json`、`zone/nodes/*.md`（遵守 `includeNodeNotes` 开关）与归属已发布课程快照；断言导出包内**绝对不含** API Key、本机绑定路径、学习进度、对话记录与未发布草稿；CSRF 缺失返回 `403`；
  2. Edge E2E 实证：在「课程与内容」与「知识图谱」均可打开导出弹窗，查看摘要、填写作者/协议、切换「包含微课正文」并触发真实 `.zip` 下载，桌面与移动端零溢出。
- **P16-B**：
  1. 后端 `pytest` 实证：
     - 本地 `.zip` 与离线 mock `github_fetch` 的 GitHub 仓库/子目录 URL 均可完成 `preview → confirm` 完整往返导入（图谱、微课正文与资源、关联课程全部无损还原）；
     - 安全拒绝测试：超 2 MiB 压缩包、高压缩比 Zip Bomb（> 4 MiB 解压）、`../` 路径穿越、符号链接条目、非白名单扩展名、篡改 `filesSha256`、引用不存在节点的损坏课程、以及 SSRF 非 GitHub 链接均被 `422` 拒绝；
     - 冲突处理测试：同 ID 升级保留既有章节 `progress` 与 `knowledge_tags`；另存副本自动重映射 `zoneId`、`courseId`、`knowledgePack` 与 `node.projectId` 且不碰内置专区；`cloneFrom` 同步复制 `knowledge_notes`；
  2. Edge E2E 实证：完成完整端到端闭环——「创建/编辑自定义专区 + 写微课 + 发布课程 → 导出 `.zip` → 删除原专区或切换至新副本导入 `.zip` 与模拟 GitHub URL 预览确认 → 进入导入后的图谱/微课/课程学习 → 点击复制为我的专区并确认微课已继承」，桌面（`1440×960`）与移动（`390×844`）零溢出。

---

## 六、P16-A 验收记录与签核状态（2026-12-06）

### 1. 工程护栏与脱敏核验
- **零新增运行依赖**：`package.json`、`pyproject.toml`、`pnpm-lock.yaml` 未修改，导出引擎纯用 Python 标准库 `zipfile` / `io` / `hashlib` / `json`；
- **零数据库迁移**：`backend/app/storage.py` 未修改，`PRAGMA user_version = 12` 不变；
- **D-08 独立解耦**：新增 `backend/app/zone_bundles.py` 与 `frontend/src/ZoneBundleExportDialog.tsx`，保持 `zones.py`、`packs.py`、`Workspace.tsx` 克制；
- **脱敏与完整性防线**：
  - 导出引擎仅读取图谱、勾选的微课正文（跳过空白兜底模板，保留 `<!-- devlearn-resources: [...] -->`）与归属已发布课程快照；剥离内置特权 `checkId`、未选课程自动置空 `node.projectId`、确定性排序与固定时间戳打包并生成逐文件 `filesSha256`；
  - `test/test_zone_bundles.py` 实证导出 ZIP 原始字节与全部解压文件均**绝不含** API Key、本机绑定路径、学习进度、个人标签、对话记录与未发布草稿，缺失 CSRF 返回 `403`，跨区课程与非 HTTPS 链接返回 `422`；
- **独立编辑保护**：用户未提交的 `docs/DevLearn-guide-V1.2/MASTER_GUIDE.md` 全程未触碰；
- **视觉与 Token 审计**：`frontend/src/style.css` 与 `frontend/src/author.css` 通过 P9-D CSS Token 审计（`0` 违规），顺手修复了既有 `test/author_browser.mjs:586` 在 `reload` 后与 `contentBack.focus()` 的焦点竞态。

### 2. 独立复跑命令与结果
| 检验项 | 实际命令 | 结果 |
|---|---|---|
| OpenAPI 类型契约检查 | `pnpm --filter devlearn-web exec openapi-typescript openapi.json -o src/schema.d.ts --check` | 退出 `0` |
| Agent 构建 | `pnpm --filter devlearn-agent build` | 退出 `0` |
| 前端类型检查与构建 | `pnpm --filter devlearn-web build`（`tsc --noEmit && vite build`） | 退出 `0`（`index-C9cf_F5s.js` / `index-DQg6oNCf.css`） |
| CSS Token 审计 | `style.css` & `author.css` 正则审计 | 退出 `0`（`CSS token violations: 0`） |
| Node 单元测试 | `node --test test/session.test.mjs test/teaching-settings.test.mjs test/approval.test.mjs test/author-session.test.mjs test/dev-proxy.test.mjs` | 退出 `0`（`27 passed, 0 failed`，含 `apiBlob()` 实测） |
| 后端离线 `pytest` | `backend\.venv\Scripts\python.exe -m pytest test --ignore=test/test_launcher.py -q` | 退出 `0`（`95 passed, 2 skipped`，含完整 `test/test_zone_bundles.py`） |
| Edge 视觉回归（工作台） | `node test/author_browser.mjs frontend/dist --workbench-visual` | 退出 `0`（含图谱与内容页双入口导出弹窗与真实 `.devlearn-zone.zip` 下载验证） |
| Edge 编课与伴读回归 | `node test/author_browser.mjs frontend/dist --assistant` | 退出 `0` |
| Edge 动效与排版回归 | `node test/author_browser.mjs frontend/dist --visual` | 退出 `0`（修复 `reload` 焦点竞态后一次通过） |
| Edge 正式课程回归 | `node test/course_browser.mjs frontend/dist` | 退出 `0` |

### 3. 未验证项与风险说明
- 因本机 `127.0.0.1:8765` 正由运行中的本地服务占用，未运行绑定 `8765` 端口的 `test/test_launcher.py`、`test/browser.mjs`、`test/launcher_browser.mjs`。
- 导出 `.zip` 的反向导入闭环将在下一批 `P16-B` 中端到端实测验证。

### 4. 验收建议与用户签核
- **规划/验收官建议**：`P16-A` 所有导出规范、脱敏边界、自动化回归与桌面（`1440×960`）/移动（`390×844`）实机截图核验均达标，**建议验收通过并提交推送至 `origin/main` 后进入 `P16-B`**。
- **用户签核状态**：**2026-12-06 用户已明确签核通过 `P16-A`，已提交推送至 `origin/main`（提交 `b702a28`），并直接启动 `P16-B`**。

---

## 七、P16-B 验收记录与签核状态（2026-12-06）

### 1. 工程护栏与安全核验
- **零新增运行依赖**：`package.json`、`pyproject.toml`、`pnpm-lock.yaml` 未修改（原生 `application/zip` 二进制流上传，未引入 `python-multipart`）；
- **零数据库迁移**：`backend/app/storage.py` 未修改，`PRAGMA user_version = 12` 不变；
- **反 Zip Bomb、SSRF 与完整性防线**：
  - `POST /api/zones/bundles/preview/zip` 经 `request.stream()` 流式限流（压缩 ≤ 2 MiB）、逐块解压计数（总解压 ≤ 4 MiB、条目 ≤ 160、单文件 ≤ 64 KiB、微课 ≤ 32 KiB、课程 ≤ 8 门），拒绝加密条目、符号链接、路径穿越、Windows 保留名、大小写重复路径及非白名单文件；
  - `POST /api/zones/bundles/preview/github` 复用 `project_sources.parse_github_target` 与 SSRF 防护 `github_fetch`，支持仓库根与 `/tree/<branch>/<subdir>`，并与 ZIP 走同一套 `filesSha256` 与全量 Pydantic 校验（含清除特权 `checkId`、核对 `knowledgeIds` 与 `node.projectId`）；
  - `POST /api/zones/bundles/confirm` 校验会话 Owner 与 5 分钟单次 Token，在单事务内原子写入 `custom_zones`、`knowledge_notes`、`installed_packs(kind='project')`：严禁覆盖内置专区，自定义专区支持「覆盖升级（保留既有 `progress` 与 `knowledge_tags`）」或「另存副本（全链路重映射 `zoneId` / `courseId` / `knowledgePack` / `node.projectId`）」；
  - `zones.py:create_zone(cloneFrom=...)` 在同一事务内完整复制源专区微课正文与参考资源；
  - **实机测试体验补强**：`POST /api/zones/{zone_id}/remove` 新增可选 `cascade: bool = False`（默认 `False` 兼容 `409` 防护，内置专区与内置课程绝对不可删；`cascade=True` 单事务级联删除归属课程、草稿、微课、标签与缓存并返回 `removedCourseIds`/`removedDraftIds`）；前端专区卡片确认框跨专区直接列出归属课程与草稿名称并提供一键「一并删除专区及关联内容」与内联报错；副本导入遇重名自动补标 `（导入副本）` 避免视觉混淆；
- **独立编辑保护**：用户未提交的 `docs/DevLearn-guide-V1.2/MASTER_GUIDE.md` 全程未触碰；
- **视觉与 Token 审计**：`frontend/src/style.css` 与 `frontend/src/author.css` 通过 P9-D CSS Token 审计（`0` 违规）。

### 2. 独立复跑命令与结果
| 检验项 | 实际命令 | 结果 |
|---|---|---|
| OpenAPI 类型契约检查 | `pnpm --filter devlearn-web exec openapi-typescript openapi.json -o src/schema.d.ts --check` | 退出 `0` |
| Agent 构建 | `pnpm --filter devlearn-agent build` | 退出 `0` |
| 前端类型检查与构建 | `pnpm --filter devlearn-web build`（`tsc --noEmit && vite build`） | 退出 `0`（`index-CQcmeEDM.js` / `index-CIsFVHmr.css`） |
| CSS Token 审计 | `style.css` & `author.css` 正则审计 | 退出 `0`（`CSS token violations: 0`） |
| Node 单元测试 | `node --test test/session.test.mjs test/teaching-settings.test.mjs test/approval.test.mjs test/author-session.test.mjs test/dev-proxy.test.mjs` | 退出 `0`（`28 passed, 0 failed`，含 `apiUploadBinary()` 实测） |
| 后端离线 `pytest` | `backend\.venv\Scripts\python.exe -m pytest test --ignore=test/test_launcher.py -q` | 退出 `0`（`100 passed, 2 skipped`，含反 Zip Bomb、离线 GitHub 根/子目录导入、冲突升级/副本、`cloneFrom` 继承与级联删专区全套实测） |
| Edge 视觉回归（工作台） | `node test/author_browser.mjs frontend/dist --workbench-visual` | 退出 `0`（独占运行通过，含导出→上传导入副本→副本重名区分→跨专区一键级联删除→空专区删除自动回退完整闭环） |
| Edge 编课与伴读回归 | `node test/author_browser.mjs frontend/dist --assistant` | 退出 `0` |
| Edge 动效与排版回归 | `node test/author_browser.mjs frontend/dist --visual` | 退出 `0` |
| Edge 正式课程回归 | `node test/course_browser.mjs frontend/dist` | 退出 `0` |

### 3. 未验证项与风险说明
- 因本机 `127.0.0.1:8765` 正由运行中的本地服务占用，未运行绑定 `8765` 端口的 `test/test_launcher.py`、`test/browser.mjs`、`test/launcher_browser.mjs`。
- GitHub URL 专区包导入通过离线 monkeypatch `project_sources.github_fetch` 验证仓库根与子目录完整解析链路，未在测试中访问外网 GitHub API。

### 4. 验收建议与用户签核
- **规划/验收官建议**：`P16-B` 全部双渠道导入、安全防线、冲突升级与二次编排继承闭环均已通过独立全量验证与实机截图核验，**建议验收通过并提交推送至 `origin/main`，至此 `P16`（及 `P14 → P15 → P16` 全路线）正式收官**。
- **用户签核状态**：**2026-12-07 用户已明确签核通过 `P16-B` 并批准提交推送至 `origin/main`**。
