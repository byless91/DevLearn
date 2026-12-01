## 给 Agent 接上外部工具

### 先看痛点：模型自己不会数数

问模型“Python 这个词有几个字母”，它可能答错。更可靠的做法是：让模型**点名**一个工具，由你的程序真正去算。

关键分工记住一句话：**模型只负责开“调用单”，你的程序负责照单办事。**

```text
模型：{"tool": "length", "argument": "Python"}   ← 调用单
程序：查表找到 length → 执行 → 得到 "6"
程序：把 "6" 记成 {"role": "tool", "content": "6"}
模型：下一轮读到 6，再组织回答
```

### 带读代码：工具表与 `execute_tool`

- `TOOLS = {"length": length, "to_int": to_int}` 是一张“工具登记表”，只有表里有的名字才能被调用；
- `execute_tool(name, argument)` 先用 `TOOLS.get(name)` 查表，查不到就返回 `unknown_tool:<名字>`；
- 工具都是 `async def` 定义的**异步函数**。调用它不会立刻得到结果，而是得到一个“协程”，要用 `await` 等它执行完。

`run_agent` 里已经写好：遇到调用单就追加一条带 `tool` 的助手消息，再调用 `execute_tool`，把结果追加成 `tool` 消息。

### 动手：补全 TODO 03

在 `try:` 里面，删掉 `raise NotImplementedError("练习 03：等待工具")`，换成：调用查到的 `tool`、传入 `argument`、等它返回，再把结果 `return` 回去。

改完后可以把参数从 `Python` 换成 `Agent`，再把工具名换成 `missing`，看看两条路径分别返回什么。想核对思路时，在导师栏勾选「获取本步反馈」并审阅授权。

### 分级提示

1. 变量 `tool` 已经是查到的函数，`argument` 是这次的输入，把两者组合起来调用即可。
2. `tool(argument)` 得到的是协程而不是字符串，需要在前面加 `await` 才能拿到真实结果。
3. 一行即可：`return await tool(argument)`。

### 运行自查与下章预告

- `execute_tool("length", "Python")` 返回 `"6"`，换成 `"Agent"` 返回 `"5"`；
- `execute_tool("missing", "Python")` 返回 `"unknown_tool:missing"`，不会调用任何函数；
- 两轮示例中，消息角色依次是 `user → assistant → tool → assistant`，最后返回 `"final"`。

想一想：如果工具自己出错了（比如让 `to_int` 转换 `"abc"`），现在会发生什么？下一章给循环装上“保险丝”。
