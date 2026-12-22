# DevLearn 专区包契约与硬限制（schemaVersion: 1）

本文档与 DevLearn 后端校验器（`zone_bundles.py`、`course.py`、`knowledge.py`、`knowledge_notes.py`、`exercise_checks.py`、`packs.py`）保持 100% 契约对齐，供外部 Agent 与开发者精确核对。

---

## 1. 目录结构与文件白名单

源目录（以及 ZIP 根目录）**仅允许出现下列路径**，任何额外文件（如 `README.md`、图片、`.gitignore`、`.DS_Store`、旧备份）都会导致本地校验与 ZIP 导入直接失败（422）：

```text
<zone-source>/
├── bundle.json
├── zone/
│   ├── graph.json
│   └── nodes/
│       └── <node-id>.md              # 可选；<node-id> 必须存在于 graph.json
└── courses/
    └── <course-id>/                  # 最多 8 门课程；目录名必须等于 manifest.json 的 id
        ├── manifest.json
        ├── starter/
        │   └── <starter-file>        # 仅 1 份，须在 manifest.starter 声明，后缀 .py/.txt/.md
        └── lessons/
            └── <lesson-file>.md      # 每章 1 份，须与 manifest.lessons[].document 一一对应
```

### 路径与文件安全规则
- **编码与内容**：所有文件必须为合法 UTF-8（允许 UTF-8 BOM），严禁包含空字符 `\0`；`starter/*` 与 `lessons/*.md` 去空白后不得为空。
- **文件名正则**：
  - `starter`：`^starter/[a-zA-Z0-9_-]{1,48}\.(py|txt|md)$`（**不能含中文或空格**）
  - `lessons`：`^lessons/[a-zA-Z0-9_-]{1,48}\.md$`（**不能含中文或空格**）
  - `zone/nodes/<node-id>.md`：`<node-id>` 必须匹配 `^[a-z][a-z0-9-]{0,39}$`
- **跨平台禁止项**：
  - 严禁符号链接、Windows 重解析点或硬链接（`st_nlink != 1`）；
  - 严禁 Windows 保留设备名（`CON`、`PRN`、`AUX`、`NUL`、`COM1–9`、`LPT1–9`，忽略后缀）；
  - 严禁仅大小写不同的重复路径（如 `lessons/a.md` 与 `lessons/A.md`）；
  - 严禁路径穿越（`..`）、反斜杠 `\`、绝对路径或控制字符。

---

## 2. 体积与数量硬上限

| 项目 | 上限 / 范围 | 说明 |
|---|---|---|
| 标识 ID（`bundleId`/`zoneId`/`course.id`/`node.id`/`lesson.id`） | `^[a-z][a-z0-9-]{0,39}$` | 小写字母开头，仅小写字母、数字、短横线，最长 40 字符 |
| 版本号（`version`/`knowledgeVersion`） | `^\d{1,6}\.\d{1,6}\.\d{1,6}$` | 三段数字语义化版本（如 `1.0.0`） |
| 压缩 ZIP 上传体积 | ≤ 2 MiB（2,097,152 B） | 含所有压缩条目 |
| 解压总体积 | ≤ 4 MiB（4,194,304 B） | 所有文件字节之和 |
| 专区包总文件条目数 | ≤ 160 | 含 `bundle.json` 及全部子文件 |
| 单个微课文件 `zone/nodes/*.md` | ≤ 32 KiB（32,768 B） | 含顶部资源注释与 Markdown 正文 |
| 其他单个文件（JSON、原稿、章节） | ≤ 64 KiB（65,536 B） | 注：网页草稿单章上限 16,000 字符，建议章节正文控制在 16,000 字符内 |
| 单专区包含课程数 | 0–8 门 | 可先只做图谱不含课程，最多 8 门 |
| 单课程章节数 | 1–12 章 | 每章最多 1 道自测题 |
| 图谱节点 / 关系 / 引证来源 | 节点 1–60 / 关系 0–200 / 来源 0–60 | 每节点或关系最多引用 4 条来源（不可重复） |
| 每处学习资源链接 `resources` | 0–8 条 | 课程级、章节级、微课顶部各独立计数 |
| `bundle.json` 标签 `tags` | 0–12 个 | 每个 1–32 字符，去重、无控制字符 |
| DevLearn 接收端全局上限 | 自定义专区 ≤ 24 / 已安装课程包 ≤ 16 | 导入前注意接收端容量 |

---

## 3. 完整 JSON Schema（全部模型均为 `extra="forbid"`）

**关键提醒**：下列所有 JSON 对象均禁止出现未声明的额外字段（`extra="forbid"`），多写一个键（例如 `"description"`、`"language"`、`"notes"`）就会校验失败。

### 3.1 `bundle.json`（专区包总清单）

| 字段 | 类型 | 必填 | 约束 | 作者填写还是工具生成 |
|---|---|---|---|---|
| `schemaVersion` | integer | 是 | 固定为整数 `1` | 作者填写 |
| `bundleId` | ContentId | 是 | `^[a-z][a-z0-9-]{0,39}$` | 作者填写（升级保留不变） |
| `zoneId` | ContentId | 是 | `^[a-z][a-z0-9-]{0,39}$` | 作者填写（升级保留不变） |
| `title` | string | 是 | 1–64 字符（NFC 去首尾空白，无控制字符） | 作者填写 |
| `summary` | string | 否 | 0–240 字符（默认 `""`） | 作者填写 |
| `version` | string | 是 | `^\d{1,6}\.\d{1,6}\.\d{1,6}$` | 作者填写（升级递增） |
| `author` | string | 是 | 1–80 字符 | 作者填写 |
| `license` | string | 是 | 1–64 字符（如 `MIT`、`CC-BY-4.0`） | 作者填写 |
| `homepage` | string \| null | 否 | 合法 `https://` URL，≤ 512 字符，无空白/反斜杠/凭据 | 作者填写 |
| `repository` | string \| null | 否 | 同 `homepage` | 作者填写 |
| `tags` | list[string] | 否 | 0–12 项，每项 1–32 字符，去重 | 作者填写 |
| `exportedAt` | string | 成品必填 | 1–64 字符（UTC ISO 8601） | **`build` 自动重算** |
| `courses` | list[object] | 成品必填 | `[{id, title, version, lessonCount, hasPythonExercise}]` | **`build` 自动重算** |
| `filesSha256` | dict[str,str] | 成品必填 | 全部非 `bundle.json` 文件的 64 位小写 SHA-256 | **`build` 自动重算** |

> 源目录校验（`validate <dir>`）会忽略派生字段 `exportedAt`/`courses`/`filesSha256` 的旧值，方便把导出的 ZIP 解压修改后直接重建；成品 ZIP 校验（`validate <file.zip>`）则严格核验所有派生字段与 SHA-256。

### 3.2 `zone/graph.json`（学习专区图谱）

顶层字段（`extra="forbid"`）：
- `version`（可选，默认 `"1.0.0"`，匹配 `^\d+\.\d+\.\d+$`；`build` 时会同步为 `bundle.json` 的 `version`）
- `title`（必填，1–64 字符；`build` 时同步为 `bundle.json` 的 `title`）
- `summary`（可选，0–240 字符；`build` 时同步为 `bundle.json` 的 `summary`）
- `sources`（可选，默认 `{}`，最多 60 项，键为字符串引证 ID，值为 `FlexibleSource`）
- `nodes`（必填，1–60 项，元素为 `FlexibleNode`，节点 `id` 不可重复）
- `edges`（可选，默认 `[]`，0–200 项，元素为 `FlexibleEdge`，关系 `id` 不可重复）

**`FlexibleSource`**（`extra="forbid"`）：
- `title`（必填，1–160 字符）
- `url`（必填，合法 `https://` URL，≤ 512 字符）
- `version`（可选，默认 `"自定义"`，1–100 字符）
- `verifiedAt`（可选，默认当天日期，格式 `YYYY-MM-DD` 的合法公历日期）
- `rights`（可选，默认 `"用户自建引证"`，1–160 字符）

**`FlexibleNode`**（`extra="forbid"`）：
- `id`（必填，ContentId）
- `title`（必填，1–64 字符）
- `type`（必填，8 种合法枚举）：
  - `domain`（领域）、`concept`（概念）、`framework`（框架）、`library`（库）、`architecture`（架构）、`pattern`（模式）、`tool`（工具与语言）、`project`（项目）
- `summary`（必填，1–200 字符）
- `evidence`（可选，默认 `[]`，最多 4 个不重复键，且每个键必须在 `sources` 中存在）
- `projectId`（可选，ContentId 或 `null`）：**仅当 `type == "project"` 时允许非空**，且该 ID **必须存在于当前专区包的 `courses/` 中**。

**`FlexibleEdge`**（`extra="forbid"`）：
- `id`（必填，≤ 100 字符）：**必须严格等于 `"{source}.{kind}.{target}"`**！
- `source`（必填，存在于 `nodes` 的节点 ID）
- `target`（必填，存在于 `nodes` 的节点 ID，且 `source != target`）
- `kind`（必填，8 种合法枚举）：
  - `contains`（包含）、`requires`（依赖）、`uses`（使用）、`implements`（实现）、`extends`（扩展）、`alternative_to`（可替代）、`teaches`（教授）、`related_to`（关联）
- `reason`（必填，1–200 字符）
- `evidence`（可选，默认 `[]`，最多 4 个不重复键，均须存在于 `sources` 中）

### 3.3 `zone/nodes/<node-id>.md`（知识点微课教材）

- 文件名 `<node-id>` 必须在 `zone/graph.json` 的 `nodes` 中存在，单文件 ≤ 32 KiB。
- 可选首行学习资源注释（必须是文件第一段非空内容，单行或多行均可，内部 JSON 必须是数组，最多 8 条）：
  ```markdown
  <!-- devlearn-resources: [{"title": "RFC 9112 请求行", "url": "https://www.rfc-editor.org/rfc/rfc9112.html#section-3", "kind": "doc", "note": "核对请求行语法"}] -->
  ## 核心机制
  ...
  ```
- **`CourseResource`**（用于微课顶部注释、课程 `resources` 与章节 `resources`，`extra="forbid"`）：
  - `title`（必填，1–80 字符）
  - `url`（必填，合法 `https://` URL，≤ 512 字符）
  - `kind`（必填，3 种合法枚举）：`doc`、`github`、`video`
  - `note`（可选，默认 `""`，≤ 240 字符）

### 3.4 `courses/<course-id>/manifest.json`（课程清单）

顶层字段（`extra="forbid"`）：
- `id`（必填，ContentId，**必须与目录名 `<course-id>` 完全一致**）
- `title`（必填，1–80 字符）
- `version`（必填，`^\d{1,6}\.\d{1,6}\.\d{1,6}$`，由作者按课程修订独立维护）
- `source`（必填，1–300 字符，注明原创或授权来源）
- `rights`（必填，1–300 字符，注明许可与版权说明）
- `starter`（必填，如 `"starter/sample.py"`，后缀 `.py`/`.txt`/`.md`，文件必须存在且非空）
- `question`（必填，1–500 字符，工作台默认引导首问）
- `knowledgePack`（可选默认 `"agent-development"`，但在专区包内**必须等于 `bundle.json` 的 `zoneId`**）
- `knowledgeVersion`（可选默认 `"1.0.0"`，`build` 会自动同步为 `bundle.json` 的 `version`）
- `resources`（可选，0–8 条 `CourseResource`）
- `lessons`（必填，1–12 项 `LessonSpec`，`id` 不可重复，`document` 忽略大小写不可重复）

**`LessonSpec`**（`extra="forbid"`）：
- `id`（必填，ContentId，升级时保持稳定以迁移学习进度）
- `title`（必填，1–80 字符）
- `objective`（可选，默认 `""`，≤ 200 字符）
- `document`（必填，如 `"lessons/ch1.md"`，文件必须存在且非空）
- `knowledgeIds`（可选，默认 `[]`，每一项必须存在于 `zone/graph.json` 的 `nodes` 中）
- `feedback`（必填，1–400 字符，自查核对要点）
- `checkId`（禁止手动使用；仅内置特权课程使用，`build` 与导入端会强制置为 `null`）
- `exercise`（可选，`SelfTest` 对象或 `null`）
- `resources`（可选，0–8 条 `CourseResource`）

**`SelfTest`**（`extra="forbid"`，所有字段禁止含 `\0`）：
- `kind`（可选，默认 `"short_answer"`，枚举 `"short_answer"` 或 `"python_code"`）
- `prompt`（必填，1–1200 字符，去空白非空）
- `answer`（`short_answer` 必填 1–2000 字符；`python_code` 强烈建议填参考实现，≤ 2000 字符，**Guided 模式下不会泄露给学习者**）
- `rationale`（可选，≤ 2000 字符，判断依据/讲解要点）
- `starterCode`（`python_code` 必填，1–16,000 字符，去空白非空）
- `testCode`（`python_code` 必填，1–16,000 字符，去空白非空）
- `transferPrompt`（可选，≤ 600 字符，做对后「换个情境试试」的迁移追问题干）
- `transferPoints`（可选，≤ 1200 字符，AI 导师在迁移追问时的核对要点）

---

## 4. Python 代码题运行契约（极易踩坑）

DevLearn 执行自编 Python 题（`exercise_checks.py`）与 `devlearn_pack.py test-exercises --run-code` 严格共享以下语义：

1. **隔离解释器**：以 `python -I -S -B` 在临时目录运行，**禁用 site-packages（只能使用 Python 标准库，严禁 `import pytest`、`numpy`、`requests` 等第三方包）**。
2. **命名空间注入（勿 `import solution`）**：
   - 先执行 `starterCode` / 学员代码（文件名 `solution.py`，`__name__ == "__exercise__"`）。
   - 将 `solution.py` 中所有**不以 `_` 开头的顶层符号**自动复制到 `test_exercise.py` 的全局命名空间。
   - 因此 `testCode` 中**直接调用被测函数或类**（如 `assert parse_line(...) == ...`），**严禁写 `import solution` 或 `from solution import ...`**！
3. **测试用例收集**：
   - 收集 `testCode` 中新定义的前 **8 个**以 `test_` 开头的函数依次执行；
   - 支持 `async def test_...()`（自动调用 `asyncio.run(...)`）；
   - 若未定义任何 `test_*` 函数，则仅在加载 `test_exercise.py` 时执行顶层断言，返回单条「自编测试校验」。
4. **资源与静默输出限制**：单次总超时 **5 秒**，结构化 JSON 结果输出上限 **4 KiB**；运行期间用户代码的 `stdout` / `stderr` 重定向到空设备（不要靠 `print` 验证结果，用 `assert`）。
5. **双向有效标准**：
   - 参考实现（`answer`）必须 **100% 通过全部测试**；
   - 初始代码（`starterCode`）必须 **至少有一项测试失败**（常见写法为函数体写 `raise NotImplementedError("TODO")`）。
6. **AST 风险预检分类**：DevLearn 在运行前会对代码做静态 AST 扫描并标出 5 类敏感调用——`dynamic`（`eval`/`exec`/`compile`/`__import__`/`importlib.import_module`）、`command`（`os.system`/`os.popen`/`os.exec*`/`os.spawn*`/`subprocess.*`）、`network`（`socket.*`/`urllib.*`/`http.client.*`/`requests.*`/`httpx.*`）、`native`（`ctypes.*`）、`file`（`open`/`io.open`/`shutil.*`/`os.open`/`os.remove` 等及 `*.read_text`/`write_text` 等）。优质练习题应保持纯内存计算，避免触发无谓的安全告警。

---

## 5. GitHub URL 分发与安全升级规则

- **GitHub 直链导入**：用户可在 DevLearn 粘贴公开仓库根链接或 `/tree/<branch>/<subdir>` 链接导入。
  - GitHub 导入只拉取白名单内的文件（仓库根目录允许保留 `README.md`、`.github/` 等，不同于本地 `devlearn_pack.py` 要求源目录干净）；
  - 若 `bundle.json` 中的 `filesSha256` 非空，必须与仓库中对应文件完全一致，否则校验失败（建议把 `devlearn_pack.py build` 产出的 `bundle.json` 或将 `filesSha256` 置为 `{}` 与源目录同步；推荐使用 GitHub Releases 附 `.devlearn-zone.zip` 保证强哈希校验）。
- **覆盖升级保护**：
  - 内置专区（`agent-development`、`vibe-coding`）**不可覆盖升级**，导入时只能另存副本。
  - 保留 `bundleId`/`zoneId`、`course.id` 与未改章节的 `lesson.id`，提高 `bundle.json` 与修改课程的 `version`：接收方选「覆盖升级」后，已完成章节进度与私人笔记全部保留。
  - **严禁在升级包中删除旧节点**：只要接收方在该节点下存有教材或私人笔记，后端会返回 `409` 拒绝覆盖升级，强制改用另存副本。
  - 节点教材冲突时，接收方默认保留本地已改教材，勾选替换才用新版覆盖；私人笔记与学习进度永远不被覆盖。
