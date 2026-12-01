<!-- devlearn-resources: [{"title": "Pi Extension 的工具定义与登记", "url": "https://github.com/earendil-works/pi/blob/v1.6.0/packages/coding-agent/docs/extensions.md#piregistertooldefinition", "kind": "github", "note": "看生产级 SDK 如何声明工具名称、说明、参数 schema 与 execute 函数"}, {"title": "Model Context Protocol 规范", "url": "https://github.com/modelcontextprotocol/specification", "kind": "github", "note": "了解跨框架通用的工具定义协议"}, {"title": "Python JSON 模块文档", "url": "https://docs.python.org/3/library/json.html", "kind": "doc", "note": "工具参数 Schema 与调用载荷通常以 JSON 表示"}] -->
## 一句话说人话

**工具定义就是写给模型和程序两头看的“工具说明书”**。它至少写清楚四件事：这个工具叫什么（名称）、干什么用（描述）、需要填哪些字段（参数格式）、以及真被点名时该运行哪段代码（执行函数）。

就像餐厅点菜单上的一道菜：菜名（`name`）、简介（`description`）、可选忌口/辣度（`parameters`）给顾客看；后厨对应的做法（`execute`）给厨师执行。缺了说明书，模型根本不知道手边有哪些能力可用。

## 最小示例

```json
{
  "name": "length",
  "description": "计算输入字符串的字符个数",
  "parameters": {
    "type": "object",
    "properties": {
      "value": { "type": "string", "description": "要统计长度的文本" }
    },
    "required": ["value"]
  }
}
```

模型只看上面的名称、描述和参数结构来决定什么时候点名调用；真正的 Python 或 TypeScript 函数留在宿主程序里，模型永远碰不到源码。

## 在 Mini Agent / DevLearn 里

- 在 `Mini Agent` 的 `loop.py` 中，为了聚焦主流程，工具定义简化成了带明确函数名的异步函数 `async def length(value)` 和 `async def to_int(value)`，直接按名字登记在 `TOOLS` 里；
- 在 DevLearn 的 `agent/src/tools.ts` 中，使用 Pi SDK 的 `ToolDefinition` 定义了 `exercise_feedback` 等受控工具，包含 `name`、`description`、`parameters` 与异步 `execute` 回调，并且只读课程和知识点学习页会故意传入空工具定义列表 `[]`，从源头关闭工具能力。

## 最容易踩的坑

1. **工具描述含糊不清**。只写“处理数据”四个字，模型完全不知道什么时候该用它，要么该调时不调，要么乱调一通。好的描述要写清**适用场景**和**返回什么**。
2. **把太多不相关的事塞进一个万能工具**。一个工具既能读文件、又能删文件、还能发请求，不仅参数难填，而且无法做精细的只读/写盘权限隔离。保持每个工具职责单一，最安全也最稳定。

## 自查问题

- 工具定义的四个部分里，哪三部分要发给模型看？哪一部分只留在你自己的程序里？
- 为什么把“读文件”和“改文件”拆成两个独立工具，比合成一个带 `mode="read"|"write"` 的工具更安全？
