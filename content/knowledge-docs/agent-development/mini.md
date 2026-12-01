<!-- devlearn-resources: [{"title": "Mini Agent 原稿 loop.py", "url": "https://github.com/byless91/DevLearn/blob/main/content/project-packs/mini-agent/starter/loop.py", "kind": "github", "note": "5 个 TODO 都在这一个文件里"}, {"title": "Python asyncio 官方文档", "url": "https://docs.python.org/3/library/asyncio.html", "kind": "doc", "note": "第 3 章工具使用 async / await"}] -->
## 一句话说人话

`Mini Agent` 是 DevLearn 内置的一门实战课：**用一个不到 80 行的 Python 文件，亲手搭出一个最小但五脏俱全的 Agent**。它不连接真实模型，而是用一串“预置响应”假装模型的输出，所以随时可跑、零费用、结果稳定。

就像学开车先在驾校场地练，而不是直接上高速：场地是假的，但方向盘、刹车、油门都是真的。

## 最小示例：预置响应长什么样

```python
responses = [
    {"tool": "length", "argument": "Python"},  # 模型：请帮我调用 length
    {"text": "输入有 6 个字符。"},               # 模型：最终回答
]
messages, reason = await run_agent("Python 有几个字符？", responses, limit=2)
# reason == "final"
```

真实模型每次的回答都可能不同，测试很难写。预置响应把“模型说了什么”固定下来，你就能专心看程序怎么处理每一种情况。

## 5 章分别练什么

1. **消息与单次调用**：补全 `build_messages`，按顺序记下 `user` 和 `assistant`；
2. **Agent Loop**：在 `run_agent` 里处理最终回答，分清 `final`、`responses_exhausted`、`limit`；
3. **实现工具调用**：在 `execute_tool` 里 `await` 已登记的工具，把结果回填成 `tool` 消息；
4. **工具出错与刹车**：工具抛异常时返回 `tool_error:<名字>:<类型>`，确认轮次上限依旧生效；
5. **裁剪上下文窗口**：实现 `trim_messages`，保留第一条任务和最近几条消息。

每章对应 `loop.py` 里的一个 `TODO 01` ~ `TODO 05`，每章都有内置检查，可以在页面上直接点「运行测试」看到每条用例是否通过。

## 最容易踩的坑

1. **跳章做**。后面的章节依赖前面的代码：第 3 章的循环测试会用到第 2 章的最终回答分支，第 4 章的 `try` 里包着第 3 章那行 `await`。
2. **改了函数名或返回格式**。检查器按函数名和返回值比对，例如 `run_agent` 必须返回 `(messages, reason)` 二元组。只改 TODO 处，其它结构保持不动最稳妥。

## 自查问题

- 为什么这门课用预置响应，而不是直接调用真实模型？这样做牺牲了什么？
- 打开 `loop.py`，你能指出 5 个 TODO 分别在哪个函数里吗？
