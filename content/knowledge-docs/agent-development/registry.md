<!-- devlearn-resources: [{"title": "Mini Agent 原稿的工具表与查找函数", "url": "https://github.com/byless91/DevLearn/blob/3c01b5351c3b626fbae54ffb8693a6d6f6d3c38a/content/project-packs/mini-agent/starter/loop.py#L12-L24", "kind": "github", "note": "查看 TOOLS 字典与 execute_tool 的白名单查找"}, {"title": "Pi Extension 的工具登记", "url": "https://github.com/earendil-works/pi/blob/v1.6.0/packages/coding-agent/docs/extensions.md#piregistertooldefinition", "kind": "github", "note": "看扩展如何向宿主注册受控工具"}] -->
## 一句话说人话

**工具注册就是把允许模型使用的函数登记进一张“白名单花名册”**。程序收到模型发来的工具名后，只去这张花名册里查；在册的才放行执行，不在册的一律拒绝。

就像小区门禁白名单：访客报一个名字，保安只核对登记本，绝不会把任何陌生人直接放进门。用白名单查表，比用 `eval` 动态执行字符串安全一万倍。

## 最小示例

```python
TOOLS = {
    "length": length,
    "to_int": to_int,
}

tool = TOOLS.get(name)
if tool is None:
    return f"unknown_tool:{name}"
```

`TOOLS` 就是一个最朴素的注册表：`key` 是暴露给模型的名字，`value` 是真正可执行的函数引用。模型哪怕胡编一个 `"delete_all"`，`TOOLS.get` 也会返回 `None`，安全拦截。

## 在 Mini Agent / DevLearn 里

- 在 `loop.py` 中，`TOOLS = {"length": length, "to_int": to_int}` 登记了全部 2 个教学工具，第 3 章（`tools`）和第 4 章（`guardrails`）都依赖 `execute_tool` 先查表再执行；
- 在 DevLearn 的 `agent/src/session.ts` 里，启动 Pi 会话前不仅通过 `customTools` 显式注册白名单工具，还会在 `runPrompt` 里核验 `session.getActiveToolNames()`：一旦发现任何未授权的活跃工具，直接抛出 `tool_policy` 拒绝执行（fail-closed）。

## 最容易踩的坑

1. **直接用 `eval` / `globals()[name]` 按名字执行函数**。这等于把整份 Python 进程里的所有内置函数、文件操作都敞开给模型，只要提示词被注入，后果不堪设想。永远用显式白名单字典登记。
2. **模型看到的清单和代码里实际注册的不一致**。提示词里写了有 `search` 工具，但注册表里忘了加（或者拼错大小写），模型一调用就反复收到 `unknown_tool`，白白浪费轮次预算。

## 自查问题

- 如果模型请求调用 `"missing"`，为什么 `execute_tool` 返回 `"unknown_tool:missing"` 而不是直接抛 `KeyError` 崩溃？
- 在一个同时包含“只读问答”和“可写代码助手”的应用里，应该共用同一张工具注册表，还是按场景分别组装白名单？为什么？
