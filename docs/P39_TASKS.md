# P39 自包含外部 Agent 创课 Skill、零依赖白箱打包闭环与 v1.3.0 发布准备

**用户已签核** · 2026-12-22 · 起始提交 `6af3be6` · 批准方案 `4469d2e` · 前置阶段 [P38 已签核](P38_TASKS.md) · 兼容基线为已发布的 `v1.2.0` 与当前源码版。

> 本任务书替换原阶段索引中偏重的 P39 / P40 候选方向。核心目标：**不往 DevLearn 主应用堆砌复杂编排，而是让开发者在任意外部 Agent（Claude Code、Codex、Cursor、Antigravity 等）中仅安装一个自包含 `devlearn-creator` Skill，即可通过确定性白箱门禁持续、低报错地直接产出可导入、可安全升级的 `.devlearn-zone.zip` 专区包**；并在本阶段完成 `v1.3.0` 发布准备与 `README.md` 同步（正式打 `v1.3.0` tag 与触发 GitHub Release 须在本阶段独立复验并经用户签核后执行）。

---

## 1. 背景与要消除的四类黑箱

P36–P38 已补齐网页端创作者体验与仓库内 `scripts/zone_pack.py`，但若开发者在自己的笔记或代码仓库里用外部 Agent 生产 DevLearn 专区包，当前 `skills/devlearn-creator/` 仍存在四个显著黑箱：

1. **Skill 过薄且脱离主仓库即断链**：现有 `SKILL.md` 仅 12 行，依赖相对路径 `../../docs/CONTENT_AUTHORING.md`，复制到 `~/.claude/skills/` 或独立仓库即失效；`extra="forbid"`、ID 正则、8 种 `NodeType` / 8 种 `EdgeKind`、`<source>.<kind>.<target>` 关系 ID、微课顶部 `<!-- devlearn-resources: [...] -->` 语法、文件白名单与体积上限等隐性契约均未内置。
2. **校验与打包脚本强依赖主仓库 `.venv`**：`scripts/zone_pack.py` 直接 `import fastapi / pydantic / backend.app.zone_bundles`，外部 Agent 在非 DevLearn 仓库目录无法运行校验与打包，只能黑箱盲写 JSON 与 ZIP，直到拖进网页才逐个撞 422。
3. **Python 代码题执行语义与外部 Agent 习惯冲突**：DevLearn 自编 Python 题在 [exercise_checks.py](../backend/app/exercise_checks.py) 中以 `python -I -S -B`（仅标准库、无 `pytest`）运行，且自动将 `solution.py` 顶层非 `_` 符号注入 `test_exercise.py`（禁止 `import solution`），最多执行前 8 个 `test_*` 函数，限时 5 秒、输出 ≤ 4 KiB 并执行 AST 风险预检。缺少同款本地自测工具，外部 Agent 产出的 Python 题极易导入后跑挂或出现「初始代码全过」。
4. **多轮改稿缺乏升级兼容性检查**：外部 Agent 修订第二版时容易误改 `bundleId` / `zoneId` / `course.id` / `lesson.id` 或删除已有节点，导致接收方覆盖升级丢失学习进度或触发后端 `409` 拦截。

---

## 2. 实施范围（P39 A–D）

### A · 自包含 `devlearn-creator` Skill 与随包契约参考

将 `skills/devlearn-creator/` 升级为**零外部路径依赖、可整目录直接复制到任意外部 Agent 技能目录**的标准结构：

- `skills/devlearn-creator/SKILL.md`：精炼清晰的分阶段创课与改稿工作流：
  1. **定纲与边界确认**：确认受众、可观察学习成果、专区归属（新建或升级）、授权材料边界（严禁默认读取私人笔记、学习库或整库未授权代码）。
  2. **样章人工门禁**：先产出大纲与「1 章 + 1 题 + 1 微课」最小样章（或修改清单）供开发者确认，未获确认不批量铺开。
  3. **确定性白箱闸门**：每次改完源目录，必须运行随 Skill 附带的 `scripts/devlearn_pack.py validate --json` 并修清全部错误；含 Python 代码题时先跑只读 AST 预检，经作者明确授权再跑 `--run-code` 双向校验；升级旧包必须跑 `check-upgrade` 确认无意外 ID 变更或节点删除；全部通过后才执行 `build` 输出 `.devlearn-zone.zip`。
  4. **分发与验收提示**：明确说明如何将产出的 ZIP 或 GitHub 目录拖入 DevLearn 预览导入，以及分享前人工检查敏感信息与事实依据。
- `skills/devlearn-creator/references/schema-and-limits.md`：与后端 [zone_bundles.py](../backend/app/zone_bundles.py)、[course.py](../backend/app/course.py)、[knowledge.py](../backend/app/knowledge.py)、[knowledge_notes.py](../backend/app/knowledge_notes.py) 和 [exercise_checks.py](../backend/app/exercise_checks.py) 100% 对齐的单一契约速查（目录白名单、全部 JSON 字段与 `extra="forbid"`、正则、枚举、体积/数量上限、Python 题运行契约与 AST 分类、GitHub 直链导入差异、覆盖升级保护规则）。
- `skills/devlearn-creator/references/authoring-patterns.md`：面向 DevLearn AI 导师（`guided-hints 1.1.0`）与知识点隔离自检（要求正文 ≥ 20 字且具可判断机制依据）的写作规范，附可直接套用的最小 JSON 与 `short_answer` / `python_code`（含 `transferPrompt` / `transferPoints`）及微课资源头模板。

### B · 零依赖纯 Python 标准库离线工具（`skills/devlearn-creator/scripts/devlearn_pack.py`）

编写单个纯 Python 3.10+ 标准库脚本（**零第三方依赖、不导入 `backend/`、Windows/macOS/Linux 跨平台可运行**），提供 5 个子命令：

| 子命令 | 行为与确定性护栏 |
|---|---|
| `init <dir> [--with-python]` | 在新目录或空目录生成合法起步骨架。默认生成精简阅读课样章；传 `--with-python` 额外生成一道标准 `python_code` 练习（含 `starterCode`、`testCode`、参考 `answer`、`transferPrompt` / `transferPoints`）与带 `<!-- devlearn-resources: [...] -->` 头的微课，作为外部 Agent 参照模板。拒绝写入 `~/.devlearn` / `DEVLEARN_DATA_DIR` 或符号链接路径，不覆盖已有目录。 |
| `validate <dir> [--json]` | 只读扫描源目录，**一次性收集并输出全部错误**（而非遇到第一处即中断），每条错误包含 `code`、`path`、`field`、`message` 与 `hint`，便于外部 Agent 逐条定点修复。完整覆盖路径白名单、Windows 保留名、大小写冲突、符号链接/硬链接、UTF-8/空字符、体积与数量上限、`bundle.json` / `zone/graph.json` / `zone/nodes/*.md` / `courses/*/manifest.json` 全部字段与 `extra="forbid"`、枚举、正则、HTTPS URL、引证、关系 ID、节点/课程引用一致性与 `checkId` 禁止项。 |
| `test-exercises <dir> [--run-code] [--json]` | **安全优先**：默认仅做只读静态 AST 风险预检（与 [exercise_checks.py](../backend/app/exercise_checks.py) 同源分类：`dynamic` / `command` / `network` / `native` / `file` + 语法错误 + 误写 `import solution` / `import pytest` 提醒），**绝不自动执行代码**。仅在用户显式授权传入 `--run-code` 后，对每道 `python_code` 题用子进程 `python -I -S -B` 在临时目录执行与 DevLearn 一致的双向校验（5 秒超时、4 KiB 输出上限、顶层非 `_` 符号注入、最多前 8 个 `test_*` 函数、支持 `async def`）：断言 **参考实现（`answer`）全通过** 且 **初始代码（`starterCode`）至少一项未通过**（若未填 `answer` 则明确报告跳过参考验证并提示补充）。 |
| `check-upgrade <old> <new> [--json]` | 支持 `<old>` 和 `<new>` 各自为源目录或 `.zip` 包，离线只读比对：`zoneId`/`bundleId` 变更（将无法覆盖升级）、`version` 未递增提示、被删除的节点 ID（警告可能触发老用户 `409` 拦截）、课程与章节 ID 增删（明确指出哪些章节会保留/失去进度）、已修改的微课文件。 |
| `build <dir> <out.zip> [--json]` | 强制先通过全量 `validate`；在内存中同步 `zone/graph.json` 的 `title`/`summary`/`version` 与各课程 `knowledgeVersion`，重算 `courses` 摘要、`filesSha256` 与 `exportedAt`（**绝不修改源目录原文件**），以确定性排序与固定时间戳写入源目录外的新 `.zip`（目标已存在则拒绝覆盖），写出前再对内存 ZIP 做一次全量回读校验。 |

### C · 契约一致性测试、外部无仓库实测与 CI 补齐

- **Contract Parity Tests（`test/test_zone_bundles.py`）**：
  - 将同一组覆盖所有规则的合法包（阅读课 + Python 代码题 + 迁移支架 + 微课资源头 + 多课程）和 20+ 类非法变异样例（多余字段、非法 ID、错误关系 ID、非法枚举、悬空引用、非 `project` 节点挂 `projectId`、非 HTTPS 链接、超限文件、空章节、未声明文件、硬链接、错误资源头、非法 `checkId`、篡改哈希等）**同时输入 `devlearn_pack.py` 与后端 `_validate_bundle_files` / `confirm_zone_bundle`**，断言二者接受/拒绝结论 100% 一致。
  - 验证 `devlearn_pack.py test-exercises --run-code` 与后端 `execute_custom_check` / `inspect_sources` 对同一批 Python 题（正常通过、初始代码未实现、异步测试、语法错误、第三方库导入失败、死循环超时、AST 高危提示）结果语义一致。
  - 验证 `devlearn_pack.py build` 产出的阅读课包、含 Python 题包及升级包，均可经 `POST /api/zones/bundles/preview/zip → confirm` 真实导入 DevLearn，且导入后 Python 题可经 `POST /api/exercises/run` 正常运行、升级后首章进度与私人笔记完整保留。
- **零仓库环境隔离实测**：把 `skills/devlearn-creator/` 复制到仓库外的临时目录，在**不含 DevLearn 源码、不激活 `.venv`、仅使用纯系统 Python**的环境下跑通 `init --with-python → validate → test-exercises → test-exercises --run-code → 修改第二章与版本号 → check-upgrade → build`，再把生成的 ZIP 导入隔离端口 DevLearn 实例验证全闭环。
- **CI 矩阵补齐**：在 `.github/workflows/ci.yml` 与 `.github/workflows/release.yml` 的 `node --test` 命令中补入此前遗漏的 `test/markdown-split.test.mjs`，确保 P37/P39 测试均受 CI 守护。

### D · `v1.3.0` 发行准备与文档同步（不提前打 tag / 发布）

- **可独立下载分发的 Skill 发行物**：在 `.github/workflows/release.yml` 中增加独立归档步骤（同时支持本地验证脚本或等效 PowerShell 命令），产出 `dist/devlearn-creator-skill-<version>.zip` 及 `.sha256`（压缩包内为完整可解压即用的 `devlearn-creator/` 目录），并在 CI 冒烟步骤中于**零仓库源码、仅系统 Python**的隔离目录校验 SHA-256 并跑通 `init --with-python → validate → build`，最终随 `DevLearn-<version>-win-x64.zip` 一并附加至 GitHub Release。
- **文档全面同步至 P39 / v1.3.0 口径**：
  - [README.md](../README.md)：同步 P36–P39 完整能力（含「课程与内容」P38 新入口、外部 Agent 独立 `devlearn-creator` Skill 下载与安装使用说明、更新便携包示例版本与底部文档导航链接，移除停留在 P35 的旧表述）。
  - [docs/COURSE_DEVELOPER_GUIDE.md](COURSE_DEVELOPER_GUIDE.md) 与 [docs/CONTENT_AUTHORING.md](CONTENT_AUTHORING.md)：补充外部 Agent 独立 Skill 入口指引与版本说明，确保三处文档口径一致、互不重复拷贝大段规范。
  - [docs/DECISIONS.md](DECISIONS.md)：更新顶部覆盖范围标题与必要交叉引用（不改变既有决策边界）。

---

## 3. 涉及文件与克制取舍（D-08）

| 文件 | 变更性质 | 为何必须新增 / 无法直接复用现有结构 |
|---|---|---|
| `skills/devlearn-creator/SKILL.md` | 重写升级 | 原 12 行文档断链且缺少白箱门禁流程，需要升级为完整外部 Agent 指令入口。 |
| `skills/devlearn-creator/references/schema-and-limits.md` | 新增（Skill 随包参考） | 外部 Agent 复制 Skill 目录后无法读取仓库 `docs/`，必须随 Skill 自包含精确契约；放在 `references/` 按需加载，避免撑大 `SKILL.md` 首屏上下文。 |
| `skills/devlearn-creator/references/authoring-patterns.md` | 新增（Skill 随包参考） | 同上，独立承载可教性原则与可复制最小模板，与严格契约分层，便于 Agent 按阶段查阅。 |
| `skills/devlearn-creator/scripts/devlearn_pack.py` | 新增（单文件纯标准库 CLI） | 现有 `scripts/zone_pack.py` 依赖 `fastapi`、`pydantic` 与 `backend.app.*`，无法随 Skill 脱离 DevLearn 仓库分发；必须用零依赖单文件纯标准库脚本承载，同时通过 `test/test_zone_bundles.py` 的 Parity Tests 锁死与后端 100% 一致，防止漂移。保留既有 `scripts/zone_pack.py` 不破坏 P36 调用方与测试。 |
| `test/test_zone_bundles.py` | 扩展测试 | 复用既有专区包测试模块，新增 Parity Tests、Python 题语义对齐测试、升级对比测试与无仓库独立目录子进程测试，不另建碎片测试文件。 |
| `.github/workflows/ci.yml`、`.github/workflows/release.yml` | 增量修改 | 补全 `test/markdown-split.test.mjs`，并在 Release 流程同步打包、冒烟验证及上传 `devlearn-creator-skill-<version>.zip` + `.sha256`。 |
| `README.md`、`docs/COURSE_DEVELOPER_GUIDE.md`、`docs/CONTENT_AUTHORING.md`、`docs/DECISIONS.md`、`docs/PHASE_INDEX.md`、`AGENTS.md` | 文档同步 | 统一至 P39 与 `v1.3.0` 发行口径，清理历史停留在 P34/P35 的索引滞后。 |

**明确不做**：
- 不改动 DevLearn 前端界面、后端 HTTP API 路由、SQLite 表结构（保持 `v14`）或 Node Worker / Pi SDK 运行时；
- 不新增任何 Python / Node 运行时依赖；
- 不在本阶段内推进原 P39/P40 候选的「应用内多轮 AI 课程规划」「跨编辑器图谱↔草稿双向回写」或「AI 全课质量审校」；
- 不在用户签核 P39 前打 `v1.3.0` tag 或触发正式发布。

---

## 4. 风险与应对

| 风险 | 应对措施 |
|---|---|
| 零依赖校验器与后端 Pydantic 模型日后产生规则漂移 | 在 `test/test_zone_bundles.py` 建立双向 Parity Test，纳入每次 CI 必跑；同时在 `schema-and-limits.md` 标注校验基线对应 `schemaVersion: 1`。 |
| 外部 Agent 未经授权直接运行不可信课程 Python 代码 | `test-exercises` 默认仅做只读 AST 静态分析，必须显式传 `--run-code` 才启动 `-I -S -B` 隔离临时目录子进程，并在 `SKILL.md` 明确要求先征得作者授权。 |
| `devlearn_pack.py` 在 Windows / POSIX 行为差异 | 统一使用 `ntpath.isreserved`、POSIX 相对路径规范化、大小写折叠冲突检测与 `subprocess.run(..., timeout=5)`，不依赖 Windows 专属 API（Job Object 仍由 DevLearn 运行时执行）。 |
| Skill 独立归档包内路径层级不一致导致解压后无法识别 | `devlearn-creator-skill-<version>.zip` 固定以 `devlearn-creator/SKILL.md` 为顶层目录，并在 CI 冒烟步骤解压后验证目录结构与零依赖执行。 |

---

## 5. 独立验收条件

| 编号 | 可观察验收标准 |
|---|---|
| A1 | `skills/devlearn-creator/` 目录自包含（无任何指向 `../../docs/` 或仓库外部的断链），包含 `SKILL.md`、`references/schema-and-limits.md`、`references/authoring-patterns.md` 与 `scripts/devlearn_pack.py`；通过技能元信息结构检查（frontmatter `name`/`description` 完整清晰）。 |
| B1 | 将 `skills/devlearn-creator/` 复制到仓库外独立临时目录，仅用纯系统 Python（不带 `.venv`、清空 `PYTHONPATH`）执行 `init --with-python → validate --json → test-exercises --json → test-exercises --run-code --json → build`，全部返回退出码 `0` 且产出的 `.devlearn-zone.zip` 校验表完整、源目录零改动。 |
| B2 | 对同一份源目录人为同时注入 3 处以上不同错误（如多余 JSON 字段 + 错误关系 ID + 悬空 `knowledgeIds` + 未声明多余文件），`validate --json` 单次运行一次性报出全部错误且退出码非 `0`；`build` 拒绝产出文件且不覆盖已有目标 ZIP；`test-exercises` 默认不执行代码（即使代码含 `raise RuntimeError` 也不抛执行错），加 `--run-code` 后能准确拦截「初始代码全通过」「参考实现失败」「超时」「导入第三方库」四类缺陷。 |
| B3 | 修改第二章与版本号后运行 `check-upgrade <v1.zip> <v2-dir> --json` 准确识别安全升级（ID 保持稳定）；人为删除已有节点或改名 `lesson.id` 时，`check-upgrade` 明确标出破坏性风险（`removedNodes` / `removedLessons`）。 |
| C1 | `test/test_zone_bundles.py` 新增 Contract Parity Tests 全部通过：`devlearn_pack.py` 与后端 `_validate_bundle_files` / `execute_custom_check` 对全套合法/非法样本判定 100% 一致；且 `devlearn_pack.py build` 生成的含 Python 题包与升级包可在 DevLearn 真实完成 `preview/zip → confirm → exercises/run → upgrade`，升级后首章进度与私人笔记完整保留。 |
| C2 | 全套离线构建、OpenAPI 契约检查、全部 9 个 `node --test` 文件、离线教学评测（16/16）、后端离线 `pytest` 全部通过；仓库原有 `scripts/zone_pack.py` 用例零回归；暂存差异隐私扫描 0 命中。 |
| D1 | `.github/workflows/release.yml` 与 `.github/workflows/ci.yml` 语法及本地干跑打包验证通过：本地实际生成 `devlearn-creator-skill-preview.zip` + `.sha256`，校验哈希一致且在无仓库目录解压冒烟通过；`README.md`、`docs/COURSE_DEVELOPER_GUIDE.md`、`docs/CONTENT_AUTHORING.md`、`docs/DECISIONS.md` 同步完成且链接无断链。 |

---

## 6. 推进记录

- **2026-12-22** · 用户签核 P38，同意将原 P39 / P40 候选替换为本方案，并明确在 P39 完成独立复验与签核后一并发布 `v1.3.0`（含 Windows 绿色便携包 + 可独立下载分发的 `devlearn-creator` Skill + `README.md` 更新）。
- **2026-12-22** · 用户批准按 `4469d2e` 实施 P39 A–D。主代理按文件归属拆分派发执行子代理（A–C 归核心 Skill/CLI/测试执行者，D 归工作流与文档同步执行者），完成后由主代理独立复验 A1、B1–B3、C1–C2、D1 并提交签核建议。正式 `v1.3.0` 标签与发布在用户签核 P39 后执行。
- **2026-12-22** · 执行与独立复验完成，状态更新为 **`已复验待用户签核`**。其中 P39-D 由子代理完成并回报自测；P39-A/B/C 子代理遇临时云端 `EOF` 中断且未改文件，由主代理接续完成实现后，统一对全套 P39 A–D 交付物执行全量离线与零仓库独立复验。

---

## 7. 交付清单与独立复验记录（2026-12-22）

### 7.1 交付物与维护性核查

- **自包含 Skill（P39-A）**：重写 [SKILL.md](../skills/devlearn-creator/SKILL.md)，新增 [references/schema-and-limits.md](../skills/devlearn-creator/references/schema-and-limits.md) 与 [references/authoring-patterns.md](../skills/devlearn-creator/references/authoring-patterns.md)；208 处站内 Markdown 链接全检 0 断链，Skill 目录内 0 处越界相对链接。
- **零依赖标准库工具（P39-B）**：新增纯 Python 3.10+ 标准库单文件工具 [devlearn_pack.py](../skills/devlearn-creator/scripts/devlearn_pack.py)，实现 `init [--with-python]`、`validate [--json]`（一次性收集全部错误）、`test-exercises [--run-code] [--json]`（默认只读 AST 预检，显式 `--run-code` 以 `-I -S -B` 隔离执行双向校验）、`check-upgrade [--json]` 与 `build [--json]`。复验中捕获并修复 Windows 隔离模式 `python -I` 下中文标准输出回落 GBK 的缺陷（入口显式 `reconfigure(encoding="utf-8", errors="replace")`）与宿主路径保护逻辑。
- **契约一致性测试与 CI 补齐（P39-C）**：在 [test_zone_bundles.py](../test/test_zone_bundles.py) 新增 3 组 P39 测试（30+ 合法/非法样本与后端 `_validate_bundle_files` 双向一致、多错误一次性收集 + AST/异步执行与 `exercise_checks` 语义对齐、复制 Skill 至外部隔离目录以 `python -I -S` 跑通全流程并真实导入 DevLearn 运行自编 Python 题与升级保留进度/笔记）；同步在 [ci.yml](../.github/workflows/ci.yml) 与 [release.yml](../.github/workflows/release.yml) 的 `node --test` 中补回 `test/markdown-split.test.mjs`。
- **发行工作流与文档同步（P39-D）**：[release.yml](../.github/workflows/release.yml) 新增 `devlearn-creator-skill-<version>.zip` + `.sha256` 确定性归档、零仓库源码系统 Python 冒烟验证、Workflow Artifact 上传与 GitHub Release 同步附件；同步更新 [README.md](../README.md)、[COURSE_DEVELOPER_GUIDE.md](COURSE_DEVELOPER_GUIDE.md)、[CONTENT_AUTHORING.md](CONTENT_AUTHORING.md)（完整保留全部 6 处 `<!-- sample:... -->` 样章块）与 [DECISIONS.md](DECISIONS.md)。
- **架构克制核查（D-08）**：零前端界面改动、零后端业务接口/SQLite 迁移改动（保持 `user_version = 14`）、零新运行依赖、原有 `scripts/zone_pack.py` 全量用例零回归。

### 7.2 独立验证命令与结果

| 验收项 | 实际执行命令 / 核验内容 | 结果 |
|---|---|---|
| A1 | Node 脚本全检 11 份 Markdown 相对链接与 Skill 目录自包含边界 | `LINKS_CHECKED=208 BROKEN=0`，Skill 目录 0 越界链接 |
| B1–B3、C1 | `backend\.venv\Scripts\python.exe -m pytest -p no:cacheprovider test --ignore=test/test_launcher.py -q -rs`（含 `test/test_zone_bundles.py` 全部 11 项，覆盖 30+ 契约一致性样本、多错收集、AST/异步执行一致、零仓库 `python -I -S` 子进程与真实 DevLearn 导入/运行/升级） | **160 passed, 2 skipped（显式在线测试）, 0 failed** |
| C2 | `pnpm.cmd build`；`scripts/export_api.py` + `git diff --exit-code frontend/openapi.json`；`openapi-typescript --check`；`node test/eval/run_eval.mjs`；全部 9 个 `node --test` 文件（含 `test/markdown-split.test.mjs`） | 构建通过、OpenAPI 0 漂移、离线教学评测 **16/16**、Node 单测 **69/69** |
| D1 | 严格 YAML 解析 + PowerShell AST 解析 `.github/workflows/ci.yml` / `release.yml`；本地干跑打包 `test-results/p39/devlearn-creator-skill-preview.zip` + `.sha256`（4 文件），校验哈希后解压至外部临时目录清空 `PYTHONPATH` 用 `python -I -S` 依次执行 `init --with-python → validate → test-exercises → test-exercises --run-code → build` | **通过（`LOCAL_SKILL_SMOKE_PASS`）**，生成 6,103 字节合法 `.devlearn-zone.zip` |

**未测范围与残余风险**：未运行绑定用户日常 `8765` 端口的启动器套件（`test/test_launcher.py`、`test/browser.mjs`、`test/launcher_browser.mjs`），未运行浏览器端回归（本阶段零前端改动），未触发外网真实模型调用，未打 `v1.3.0` 标签或执行正式 Release。

**验收建议**：全部验收条件（A1、B1–B3、C1–C2、D1）均已满足且无阻断项，**建议签核 P39**；签核后即可按约定推进 `v1.3.0` 正式发布（推送 `v1.3.0` 标签、跟进 GitHub Actions、下载便携包与独立 Skill 归档包做独立校验并提交发布报告）。

### 7.3 第三方独立复核定点修订（2026-12-22）

针对第三方独立复核在 34 项额外边界探针中发现的 1 处轻微契约差异与 2 处代码整洁项完成定点修复：
- **`verifiedAt` 严格 `YYYY-MM-DD` 校验**：在 [devlearn_pack.py](../skills/devlearn-creator/scripts/devlearn_pack.py) 的 `date.fromisoformat()` 前增加 `^\d{4}-\d{2}-\d{2}$` 校验，拦截 Python 3.11+ 默认放行的紧凑日期（如 `"20261222"`），与后端 `FlexibleSource.verifiedAt: date` 及 `schema-and-limits.md` 完全一致，并在 [test_zone_bundles.py](../test/test_zone_bundles.py) 补录 `graph_compact_verified_at_date` 双向一致性用例。
- **代码整洁清理**：移除 `build_bundle_bytes` 中未使用的 `manifest_raw` 变量，并修正 `bundle.json` 序列化注释使其与实际行为一致。

---

## 8. 用户签核与正式发布授权（2026-12-22）

用户明确签核 P39 A–D（代码基线 `dc65829`，含主实现 `410e5a0` 与第三方独立复核定点修订 `dc65829`），并批准立即执行 `v1.3.0` 正式发布（含 Windows 绿色便携包 `DevLearn-v1.3.0-win-x64.zip`、可独立下载分发的 `devlearn-creator-skill-v1.3.0.zip` 及对应 `.sha256` 校验文件）。

### 8.1 `v1.3.0` 正式发布与下载独立校验记录（2026-12-22）

- **正式标签与提交**：`v1.3.0` 指向 `1213ed31b21833fdd57f143813b409c9ac19ac86`（`1213ed3`），历史标签 `v1.2.0`（`67e8b6b`）保持原样未动。
- **GitHub Release**：[v1.3.0](https://github.com/byless91/DevLearn/releases/tag/v1.3.0)（发布时间 `2026-12-22T06:30:19Z`）。
- **GitHub Actions 验证**：
  - `CI`（`main` / `1213ed3`，Run `50989450083`）：**completed / success**。
  - `Release Portable Windows Bundle`（tag `v1.3.0`，Run `50989992356`）：全部 16 步（含生产构建、契约核验、离线评测、9 组 Node 单测、全量离线 `pytest`、便携包打包、独立 Skill 归档、Skill 零仓库冒烟、便携包零系统 PATH 冒烟、Artifact 上传与 GitHub Release 创建）**completed / success**。
- **正式发行资产独立校验**（从 GitHub Release 下载至本机 `test-results/v1.3.0-release/`）：
  - `DevLearn-v1.3.0-win-x64.zip`：`88,972,648` 字节，SHA-256 `501f4915f0b94f732404e901053b0d64adc1fc765fba8ec43908efacdcd5a7fc`（与 `.sha256` 文件及 Release API 摘要完全一致）。
  - `devlearn-creator-skill-v1.3.0.zip`：`41,666` 字节，SHA-256 `15b0346a800cd66e1893ddc7e2a6b58ccb0db0bfb41c638ea92d9062f6142b08`（与 `.sha256` 文件及 Release API 摘要完全一致）。
- **跨产物端到端隔离实测（`OFFICIAL_PORTABLE_AND_SKILL_CROSS_E2E_PASS`）**：
  - 在含中文与空格的独立临时目录解压正式 `devlearn-creator-skill-v1.3.0.zip`，清空 `PYTHONPATH` 用纯系统 `python -I -S` 依次执行 `init --with-python → validate → test-exercises → test-exercises --run-code → build`，产出 6,103 字节合法 `.devlearn-zone.zip`。
  - 在含中文与空格的独立临时目录解压正式 `DevLearn-v1.3.0-win-x64.zip`，将 `PATH` 收窄至 `C:\Windows\System32;C:\Windows`（零系统 Python/Node）、使用独立 `DEVLEARN_DATA_DIR` 与随机回环端口启动（未触碰 `8765` 与用户日常数据），完成配对、`/api/health`、离线导师 `/api/runs`、Mini Agent `/api/exercises/run`，并**直接导入上述由正式 Skill 包构建的专区 ZIP，成功在便携包中验证导入 Python 题初始代码未通过、参考实现全部通过**。
