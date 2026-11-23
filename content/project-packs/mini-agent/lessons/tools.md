## 等待工具并回填

在 `loop.py` 找到 `execute_tool` 及其调用方。工具名来自预置的模型响应，只有 `TOOLS` 中登记的函数可以调用。返回结果会作为 `tool` 角色的消息追加。

### 动手

补全 TODO 03，让查到的异步工具实际返回结果。再把输入 `Python` 改成 `Agent`。最后把工具名改成 `missing`，追踪查找失败分支。需要进一步核对时，勾选「获取本步反馈」并审阅授权。

### 分级提示

1. 使用已查到的 `tool` 和现有的 `argument`。
2. 调用异步工具会得到协程。用 `await` 获取其返回值，再把值交还给调用者。

### 自查

- `length("Python")` 回填 `6`，改成 `Agent` 后回填 `5`。
- 工具名 `missing` 回填 `unknown_tool:missing`，不会调用其他函数。
- 两轮字数示例中，消息角色依次是 `user → assistant → tool → assistant`，最后返回 `final`。

确认能指出两种路径的工具消息及其位置，再标记完成。
