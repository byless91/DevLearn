# DevLearn 可教性写作指南与最小模板

通过 `devlearn_pack.py validate` 只能保证「能导入」。要让学习者在 DevLearn 里真正学得顺手，并让 AI 学习导师与知识点自检发挥最大价值，请遵循以下设计原则与轻量题卡模板。

---

## 1. 让内容与 DevLearn 教学机制形成合力

| 内容位置 | DevLearn 如何使用它 | 写作建议 |
|---|---|---|
| **章节正文 `lessons/*.md`** | 展示在阅读区，同时按预算注入 AI 导师伴读上下文，支持学习者划词引用 | 每章聚焦 **1 个可观察小任务**；标题用 `##` / `###`，代码放入带语言标记的围栏，避免整篇纯概念堆砌。 |
| **章节目标 `objective`** | 显示在章首，并作为导师判断卡点的锚点 | 写成可验证动作（如「从 HTTP 报文指出方法、目标与 Host」），避免「了解 XX」。 |
| **自查要点 `feedback`** | 提示学习者自检方向，并在阅读问答时辅助聚焦 | 给出具体可核对的 1–2 个检查项（如「先对比路径是否多了末尾字母，再判断缺哪些证据」）。 |
| **默认首问 `manifest.question`** | 作为课程默认引导问题 | 写学习者最容易卡住的切入问句，而非空泛的「这章讲什么？」。 |
| **学习资源 `resources`** | 显示在工作台「参考资源」，支持一键「读入」静态 HTTPS 文档或公开 GitHub 给导师分析 | 优先放官方规范、权威文档页或对应公开仓库，配简短 `note` 说明看点。 |
| **知识点微课 `zone/nodes/<id>.md`** | 知识点页默认教材，也是「**让导师考考我**」单题隔离自检的唯一依据（隔离私人笔记与源码） | **必须 ≥ 20 字且包含可判断的机制依据**，否则自检模型会判为「教材依据不足」。推荐四段式：**一句话讲清 → 最小示例 → 常见误区 → 自查问题**。 |
| **轻量 Markdown 题卡 `exercise`** | 仅含 `prompt`（必填 Markdown）与 `answer`（可选 Markdown）；学习者作答后可点击「请导师点评」获得静态纠偏（不要求配置测试脚本） | 用 Markdown 本身表达题型：代码块用于代码纠错/补全/读码预测，选项列表用于选择题，开放情境用于思考题；若填 `answer`，优先写清**核心结论 + 易漏边界**方便导师核对且不直接泄题。 |

---

## 2. 可直接套用的最小合法模板

### 2.1 `bundle.json`（源目录编写态，派生字段由 `build` 自动生成）

```json
{
  "schemaVersion": 1,
  "bundleId": "http-basics",
  "zoneId": "http-basics",
  "title": "HTTP 协议基础",
  "summary": "通过报文拆解与代码走查题卡掌握请求行、首部与状态码。",
  "version": "1.0.0",
  "author": "Your Name",
  "license": "MIT",
  "homepage": "https://example.com/http-basics",
  "tags": ["http", "web"]
}
```

### 2.2 `zone/graph.json`（含 `project` 节点绑定与合法关系 ID）

```json
{
  "version": "1.0.0",
  "title": "HTTP 协议基础",
  "summary": "通过报文拆解与代码走查题卡掌握请求行、首部与状态码。",
  "sources": {
    "rfc9112": {
      "title": "RFC 9112: HTTP/1.1",
      "url": "https://www.rfc-editor.org/rfc/rfc9112.html",
      "version": "2022",
      "verifiedAt": "2026-12-22",
      "rights": "协议事实参考，教程与练习均为原创"
    }
  },
  "nodes": [
    {
      "id": "request-line",
      "title": "请求行",
      "type": "concept",
      "summary": "HTTP 请求首行，依次包含方法、请求目标与协议版本。",
      "evidence": ["rfc9112"]
    },
    {
      "id": "status-code",
      "title": "响应状态码",
      "type": "concept",
      "summary": "三位数字代码，概括服务端对请求的处理结果。",
      "evidence": ["rfc9112"]
    },
    {
      "id": "http-lab",
      "title": "报文拆解与排错实战",
      "type": "project",
      "summary": "通过两章真实报文与代码走查巩固请求行与状态码排查。",
      "evidence": ["rfc9112"],
      "projectId": "parse-http-lab"
    }
  ],
  "edges": [
    {
      "id": "request-line.related_to.status-code",
      "source": "request-line",
      "target": "status-code",
      "kind": "related_to",
      "reason": "排查 404 等状态码时需回看原请求行中的方法与路径。",
      "evidence": ["rfc9112"]
    },
    {
      "id": "http-lab.teaches.request-line",
      "source": "http-lab",
      "target": "request-line",
      "kind": "teaches",
      "reason": "课程第 1–2 章通过报文阅读与代码纠错巩固请求行结构。",
      "evidence": ["rfc9112"]
    }
  ]
}
```

### 2.3 `zone/nodes/request-line.md`（带顶部资源注释、适合自检的微课）

```markdown
<!-- devlearn-resources: [{"title": "RFC 9112 请求行规范", "url": "https://www.rfc-editor.org/rfc/rfc9112.html#section-3", "kind": "doc", "note": "查阅 method、request-target 与 HTTP-version 的标准定义"}] -->
## 一句话讲清

**请求行**是 HTTP/1.1 请求报文的第一行，用单个空格依次分隔三部分：`方法`、`请求目标`、`协议版本`。

## 最小示例

```http
GET /guide?lang=zh HTTP/1.1
```

- `GET`：请求方法（表示获取资源，不修改服务端状态）；
- `/guide?lang=zh`：完整请求目标（`?` 前 `/guide` 是路径，`?` 后 `lang=zh` 是查询参数）；
- `HTTP/1.1`：协议版本。

## 常见误区

1. **把查询参数当成路径的一部分**：路由匹配通常看路径 `/guide`，查询参数 `lang=zh` 负责筛选或传参。
2. **忽略 `Host` 首部**：路径形式的请求目标不包含域名，必须配合下一行的 `Host` 首部才能确定访问哪台主机。

## 自查问题

- 请求行 `POST /items?draft=1 HTTP/1.1` 中，方法、路径与查询参数分别是什么？
```

### 2.4 `courses/parse-http-lab/manifest.json`（含简答题 + 代码纠错题 + 无答案开放题卡）

```json
{
  "id": "parse-http-lab",
  "title": "拆解与排查 HTTP 请求",
  "version": "1.0.0",
  "source": "原创教学示例，协议事实参考 RFC 9112",
  "rights": "MIT",
  "knowledgePack": "http-basics",
  "knowledgeVersion": "1.0.0",
  "starter": "starter/parser.py",
  "question": "请求行里哪一段决定服务端路由，解析时最容易漏掉哪种非法输入？",
  "lessons": [
    {
      "id": "read-line",
      "title": "辨认请求行三段结构",
      "objective": "从原始报文中准确区分方法、请求目标与协议版本",
      "document": "lessons/read-line.md",
      "knowledgeIds": ["request-line"],
      "feedback": "对照首行空格分隔的三项，并确认不要漏看问号后的查询参数。",
      "exercise": {
        "prompt": "在 `GET /docs?v=2 HTTP/1.1` 中，路径和查询参数分别是什么？为什么仅靠这一行还不知道目标主机？",
        "answer": "路径是 `/docs`，查询参数是 `v=2`；路径形式的请求目标不含域名，需要查看后续的 `Host` 请求首部。"
      }
    },
    {
      "id": "review-parser",
      "title": "走查请求行解析代码的边界缺陷",
      "objective": "识别解析代码对多余空白与畸形协议版本的边界漏洞并给出修改思路",
      "document": "lessons/review-parser.md",
      "knowledgeIds": ["request-line", "status-code"],
      "feedback": "检查空行、字段不足 3 段以及非 HTTP/ 前缀这三种畸形输入。",
      "exercise": {
        "prompt": "阅读下方解析代码，指出它在遇到 `\"GET /only-two\"` 或 `\"GET /guide FTP/1.0\"` 时会出现什么问题，并写出你的修复思路或关键代码片段：\n\n```python\ndef parse_request_line(line: str) -> tuple[str, str, str]:\n    method, target, version = line.split(\" \")\n    return method, target, version\n```",
        "answer": "1. 缺少首尾去空白（`strip()`），`\\r\\n` 会混入 `version`；\n2. 字段不足或多余 3 段时直接解包报错但语义不明确，应先判断 `len(parts) != 3` 并显式抛出 `ValueError`；\n3. 未校验 `version.startswith(\"HTTP/\")`，会误放行 `FTP/1.0`。"
      }
    },
    {
      "id": "design-error-policy",
      "title": "思考畸形请求的响应策略",
      "objective": "结合业务场景权衡 400 与 404 的返回边界",
      "document": "lessons/design-error-policy.md",
      "knowledgeIds": ["status-code"],
      "feedback": "区分语法不合法（400）与目标资源不存在（404）两类错误。",
      "exercise": {
        "prompt": "如果你的 API 网关收到一条请求路径合法但缺少 `Host` 首部的 HTTP/1.1 请求，你会返回 `400` 还是 `404`？请说明你的判断依据与在日志中准备记录哪些最小字段。"
      }
    }
  ]
}
```
