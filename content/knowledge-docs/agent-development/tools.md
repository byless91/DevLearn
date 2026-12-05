<!-- devlearn-resources: [{"title": "Mini Agent 第 3 章：实现工具调用", "url": "https://github.com/byless91/DevLearn/blob/3c01b5351c3b626fbae54ffb8693a6d6f6d3c38a/content/project-packs/mini-agent/lessons/tools.md#L1-L21", "kind": "github", "note": "对照第 3 章动手实现 execute_tool"}, {"title": "Anthropic Python SDK", "url": "https://github.com/anthropics/anthropic-sdk-python", "kind": "github", "note": "查看真实 API 的 tool_use 与 tool_result 交互流程"}, {"title": "Python 错误与异常教程", "url": "https://docs.python.org/3/tutorial/errors.html", "kind": "doc", "note": "工具调用失败时如何用 try/except 安全兜底"}] -->
## 一句话说人话

**工具调用不是“模型自己去跑代码”，而是“模型开一张调用单，你的程序照单去跑，再把结果递回去”**。模型永远只输出文字和结构化 JSON，真正查文件、算字数、调接口的始终是你的宿主程序。

打个比方：模型就像坐在指挥室里的顾问，不能直接碰生产设备；它写一张纸条“请帮我量一下 Python 这个词多长”，你的程序拿到纸条去量完，再递回一张写着 `6` 的回执。

## 最小示例

```text
第 1 步（模型开单）  {"tool": "length", "argument": "Python"}
第 2 步（程序查表）  tool = TOOLS.get("length")
第 3 步（程序执行）  result = await tool("Python")   # 得到 "6"
第 4 步（程序回填）  messages.append({"role": "tool", "content": "6"})
第 5 步（模型续答）  下一轮读到 "6"，输出最终回答："输入有 6 个字符。"
```

这 5 步首尾相接，就是所有 Agent 工具调用的共同骨架。

## 在 Mini Agent / DevLearn 里

- `loop.py` 里把“开单 → 执行 → 回填”拆得很清楚：
  - 第 3 章 `TODO 03` 在 `execute_tool` 里补上 `return await tool(argument)`，让查到的工具真正运行起来；
  - 第 4 章 `TODO 04` 在 `except Exception as error:` 里补上 `return f"tool_error:{name}:{type(error).__name__}"`，防止 `to_int("abc")` 这类异常把整轮循环炸断；
- 在 DevLearn 的内置体验阅读课《读懂一次 Agent 调用轨迹》里，还可以看到多条工具调用并发/乱序返回时，如何靠 `call_id` 把请求和结果一一配对。

## 最容易踩的坑

1. **以为模型真的执行了工具，忘了处理工具报错**。外部工具随时会因为参数非法、文件不存在或网络超时而抛异常。必须像第 4 章那样在执行层捕获异常并转成可读错误文本回填给模型。
2. **只回填结果，不保留调用记录**。如果 `messages` 里只放了 `{"role": "tool", "content": "6"}` 却没有前面那条 `assistant` 工具请求，真实模型 API 会直接报 400 格式错误（孤立的工具结果）。

## 自查问题

- 为什么说“工具调用的安全性最终由宿主程序决定，而不是靠模型自觉”？
- 在 `Mini Agent` 的第 4 章里，当 `to_int("abc")` 报错时，把错误文本回填给模型相比直接崩溃有什么好处？
