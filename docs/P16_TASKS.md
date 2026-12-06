# P16 开放学习专区包导出与一键导入闭环（初步草案）

> [!NOTE]
> **文档状态：初步草案** — 本文件用于锁定 `P16` 的阶段边界与分批方向（形态 A：Local-First 去中心化专区包）。须待 [P15](P15_TASKS.md) 全部验收签核后，再结合最新代码基线开展正式调研，补充精确包规范、安全校验与可观察验收条件，提交用户批准后方可实施。

**目标**　实现 DevLearn 面向开放生态的核心愿景——**「每个人既是学习者，也能成为专区编排者，把自己的学习专区一键打包分享给他人学习与二次编排」**，全程坚持 **Local-First（零中心服务器、零账号系统、低维护成本）**：
1. **P16-A（标准专区包规范、隐私剥离与一键导出）**：定义可移植的「DevLearn 专区包（Zone Bundle）」标准格式，把一个完整学习专区（图谱结构、全部知识点微课与推荐资料、关联课程内容、关联项目链接）一键导出为可分发的 `.zip` 包，并自动剥离一切本机路径与个人私有数据。
2. **P16-B（本地 ZIP / GitHub URL 一键导入、安全校验与二次编排）**：让其他学习者通过上传 `.zip` 或粘贴公开 GitHub 仓库链接，一键将他人编排的专区导入自己的 DevLearn 立即学习，或通过「复制为我的专区」进行二次魔改与再发布。

**前置依赖**　[P15](P15_TASKS.md) 全部批次验收签核并推送至 `origin/main`（起始提交待 P15 完成后填入）。

**核心边界（形态 A · Local-First）**
- **不自建中心社区服务器或账号体系**：分发媒介复用 GitHub 仓库、Release 附件、网盘或博客链接（类似 Anki 牌组 / Obsidian Vault 生态）；
- **导出必脱敏**：严禁将本机目录绑定路径、API Key、个人学习进度、个人对话记录或未勾选的私有笔记打进公开专区包；
- **导入必校验**：一切外部专区包均为**不可信输入**，执行严格的体积/文件数/路径穿越/Schema 校验，且所有内容在导入后仍受不可信数据边界约束，不执行包内任何脚本。

---

## 一、初步分批规划

### 批次 P16-A：标准专区包规范（v1）与一键导出

1. **标准专区包格式（`devlearn-zone-bundle` v1）**
   - **初步包结构设想**：
     - `bundle.json`：清单与元信息（`schemaVersion`、`bundleId`、`name`、`summary`、`version`、`author`、`license`、`exportedAt`、所含知识包与课程索引及 SHA-256 校验和）；
     - `zone/graph.json`：专区知识图谱结构（领域分层、节点、关系边、推荐入口与关联项目链接）；
     - `zone/nodes/<nodeId>.md`：各知识点微课正文与参考资料链接；
     - `courses/<courseId>/...`：该专区关联的自编/已发布课程只读快照（章节 Markdown、可选自测题、项目链接元信息）。
   - **隐私剥离与内容选择**：
     - 默认导出作者编排的图谱、知识点微课与关联课程；
     - 强制剔除本机绝对路径、磁盘绑定、API Key、`progress` 学习进度、`tutor_sessions` 对话历史与 `project_digests` 临时读码缓存；
     - 明确区分「面向他人分享的公开专区包导出」与「个人数据备份」（正式调研时评估是否顺带提供轻量个人备份导出）。
2. **导出接口与前端入口**
   - **涉及方向**：[backend/app/zones.py](../backend/app/zones.py)、[backend/app/packs.py](../backend/app/packs.py)、[backend/app/knowledge_notes.py](../backend/app/knowledge_notes.py)、[frontend/src/LocalContent.tsx](../frontend/src/LocalContent.tsx)、[frontend/src/Graph.tsx](../frontend/src/Graph.tsx)
   - **初步范围**：
     - 后端提供受 CSRF/Host/Origin 保护的专区导出端点（导出前校验可发布完整性，内存/临时目录生成标准 `.zip` 流返回）；
     - 在「课程与内容」的「学习专区」卡片与图谱页提供清晰的「导出专区包（.zip）」入口，并展示打包摘要（包含 N 个知识点、M 门课程、作者/版本与脱敏声明）。

---

### 批次 P16-B：本地 ZIP / GitHub URL 一键导入与二次编排

1. **双渠道导入（本地 `.zip` + 公开 GitHub 仓库链接）**
   - **涉及方向**：[backend/app/zones.py](../backend/app/zones.py)、[backend/app/packs.py](../backend/app/packs.py)、[backend/app/project_sources.py](../backend/app/project_sources.py)、[frontend/src/LocalContent.tsx](../frontend/src/LocalContent.tsx)
   - **初步范围**：
     - 支持直接选择本地 `.zip` 专区包导入，或输入公开 GitHub 仓库 URL（复用并加固现有 GitHub 只读拉取链路）在线获取专区包；
     - 导入前先返回**只读预览摘要**（专区名、作者、版本、知识点数、课程数、来源及冲突状态），经用户确认后单事务落库。
2. **导入安全防线与版本/冲突处理**
   - **安全防线**：
     - 严格限制压缩包体积、解压后总大小、文件条目数与单文件上限（防 Zip Bomb）；
     - 拒绝一切路径穿越（`..`、盘符绝对路径）、符号链接与非白名单扩展名文件；
     - 全量 Pydantic Schema 校验与内部引用一致性校验（课程引用的知识点必须存在等）；
     - 导入后的所有文本与课程代码均标记为外部不可信内容（复用既有沙箱与提示词隔离，不自动执行任何外部代码）。
   - **冲突与生态闭环**：
     - 若本地已存在同 `bundleId` 专区：支持「按版本号平滑升级（保留已有章节学习进度与个人标签）」或「另存为新专区副本」；
     - 导入的专区直接出现在顶部专区切换器中，支持立刻进入图谱/课程/伴读学习，并可点击「复制为我的专区」在其基础上增删节点、改写微课、补充课程后再导出分享。

---

## 二、进入正式调研时的重点核实项

1. **知识点正文归属边界**：核查当前 `knowledge_notes` 表中「作者为专区编写的公共微课正文」与「学习者自己记的个人笔记」如何区分或合并导出，避免导出专区时漏掉作者刚写的微课或误导出私人笔记；
2. **与既有 `packs.py` 清单导入的关系**：盘点现有 `installed_packs` / `custom_zones` 表结构与 P6/P10 导入逻辑，决定专区包导入是扩展现有 `custom_zones + installed_packs` 协同落库还是增加独立 `source_bundle` 元数据；
3. **内置只读包与导入包的代码自测安全边界**：确认他人分享的专区包若包含 `python_code` 自测题，导入后是否默认保持「须用户显式点击运行且受当前 Windows Job Object / 5s 超时保护」，并提示「来自外部专区包的代码」；
4. **后续轻社区发现能力预留**：评估 `bundle.json` 中是否预留 `homepage` / `repository` / `tags` 字段，以便未来若想维护一个公开 GitHub 专区目录索引（Awesome DevLearn Zones）时零破坏兼容。
