<!-- devlearn-resources: [{"title": "Python asyncio 官方文档", "url": "https://docs.python.org/3/library/asyncio.html", "kind": "doc", "note": "Python 标准库异步协程与事件循环完整指南"}, {"title": "Python 语言参考：await 表达式", "url": "https://github.com/python/cpython/blob/v3.13.12/Doc/reference/expressions.rst#L1099-L1111", "kind": "github", "note": "查看 await 的官方语法与语义定义"}, {"title": "Mini Agent 原稿 loop.py", "url": "https://github.com/byless91/DevLearn/blob/main/content/project-packs/mini-agent/starter/loop.py", "kind": "github", "note": "第 3 章 execute_tool 中的 await tool(argument)"}] -->
## 一句话说人话

**`await` 就是“把耗时的活交出去等结果，等的过程中先别卡死整个程序”**。在 Python 里，带 `async def` 的函数调用后不会立刻算出答案，而是先给你一张“取餐号”（协程对象）；只有写上 `await`，程序才会真正等菜做好并把结果拿到手。

就像在咖啡店点单：同步代码是你死站在柜台前面发呆，后面排队的客人全被堵死；异步 `await` 是你拿了号先去旁边坐着，柜台可以继续接待别人，叫到你号时你再接着往下走。

## 最小示例

```python
async def length(value):
    return str(len(value))

# ❌ 忘了写 await：拿到的是 <coroutine object length ...>，不是 "6"
wrong = length("Python")

# ✅ 写上 await：等待协程执行完毕，拿到真正的返回值 "6"
right = await length("Python")
```

记住两条铁律：`await` 只能写在 `async def` 函数里面；最外层启动异步入口时使用 `asyncio.run(...)`。

## 在 Mini Agent / DevLearn 里

- `loop.py` 中，`length`、`to_int`、`execute_tool` 和 `run_agent` 都是 `async def` 异步函数；
- 第 3 章 `TODO 03` 最核心的一行就是 `return await tool(argument)`——少了 `await`，测试会立刻发现返回值是协程对象而不是字符串 `"6"`；
- 在 DevLearn 后端里，FastAPI 处理 HTTP 请求和 SSE 流式推送本身就跑在 `asyncio` 事件循环上：像 GitHub 抓取、本地文件读取这类同步阻塞 IO，都会放进 `asyncio.to_thread(...)` 再 `await`，避免把其他请求和心跳流卡住。

## 最容易踩的坑

1. **调用 `async def` 函数时忘了加 `await`**。程序不会立刻在调用处报错，而是把一个 `<coroutine object>` 塞进了消息列表，直到后面序列化或比对结果时才莫名其妙失败，并伴随 `RuntimeWarning: coroutine was never awaited`。
2. **在 `async def` 函数里直接跑长时间同步阻塞代码**。比如在异步路由里直接 `time.sleep(10)`，整个事件循环会被冻住 10 秒，连“取消任务”按钮都点不动。等待要用 `await asyncio.sleep(...)`，阻塞 IO 要放进线程池。

## 自查问题

- 如果你在 `execute_tool` 里只写 `return tool(argument)` 而漏掉 `await`，程序实际返回的是什么类型？
- 为什么 Agent 服务（要同时等模型流式输出、等工具返回、还要响应用户点击“取消”）特别适合用异步 `async / await`？
