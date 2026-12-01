<!-- devlearn-resources: [{"title": "Mini Agent 原稿工具参数传递", "url": "https://github.com/byless91/DevLearn/blob/b8a1da61b2e85638b154904f8a7949fd6a420bd9/content/project-packs/mini-agent/starter/loop.py#L27-L46", "kind": "github", "note": "看 run_agent 如何把 response['argument'] 传给 execute_tool"}, {"title": "Python JSON 模块文档", "url": "https://docs.python.org/3/library/json.html", "kind": "doc", "note": "生产环境中工具参数常以 JSON 序列化与校验"}, {"title": "Model Context Protocol 规范", "url": "https://github.com/modelcontextprotocol/specification", "kind": "github", "note": "了解基于 JSON Schema 的工具参数约束"}] -->
## 一句话说人话

**工具参数就是模型填在“调用单”上的具体输入值**。比如同一个“统计字数”工具，传 `"Python"` 得到 `"6"`，传 `"Agent"` 得到 `"5"`；参数不同，结果随之变化。

关键原则只有一条：**模型传进来的任何参数都属于“不可信用户输入”**，程序必须先校验类型、范围和路径边界，再真正去执行，绝不能闭着眼睛照单全收。

## 最小示例

```python
# 合法参数：按预期返回 "42"
await execute_tool("to_int", "42")     # -> "42"

# 非法参数：模型可能传错类型或无法解析的文本
await execute_tool("to_int", "abc")    # -> "tool_error:to_int:ValueError"
```

在生产系统里，工具参数往往是一个 JSON 对象（例如 `{"path": "src/main.py", "maxLines": 50}`），执行前会用 Schema（如 Pydantic 或 TypeBox）先过一遍校验。

## 在 Mini Agent / DevLearn 里

- `loop.py` 中，`run_agent` 从每条模型响应取出 `response["argument"]` 传给 `execute_tool(name, argument)`；第 3 章的测试会故意把参数从 `"Python"` 换成 `"Agent"`，检查你是不是写死了返回值；
- 第 4 章用 `to_int("abc")` 演示“参数不合工具预期”的典型场景；
- 在 DevLearn 后端里，哪怕是本地路径或 GitHub URL 这类参数，也会经过严格校验（如 `workspaces.py` 拦截 `..` 路径穿越与重解析点、`project_sources.py` 限制仅允许 `https://github.com/`），把坏参数挡在执行之前。

## 最容易踩的坑

1. **完全信任模型给出的参数，不做校验**。模型经常会出现幻觉：少传必填字段、把数字写成字符串、甚至在文件路径里拼出 `../../secret`。参数校验必须写在宿主代码里，不能只靠提示词口头叮嘱。
2. **参数设计得过于复杂嵌套**。如果一个工具要模型填 15 个深层嵌套字段，模型出错率会直线上升。把参数精简成平铺、命名直白、带清晰默认值的少量字段，成功率高得多。

## 自查问题

- 为什么不能假设“模型读过参数说明，就一定会传完全合法的参数”？
- 如果要给一个“读取项目文件”的工具设计参数，你会做哪两项最基本的安全校验？
