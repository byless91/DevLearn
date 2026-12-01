<!-- devlearn-resources: [{"title": "Python asyncio 官方文档", "url": "https://docs.python.org/3/library/asyncio.html", "kind": "doc", "note": "Mini Agent 第 2–4 章用到的协程与 asyncio.run"}, {"title": "Python 错误与异常教程", "url": "https://docs.python.org/3/tutorial/errors.html", "kind": "doc", "note": "Mini Agent 第 4 章用到的 try / except 异常捕获"}, {"title": "Python JSON 模块文档", "url": "https://docs.python.org/3/library/json.html", "kind": "doc", "note": "处理模型请求、工具参数与结构化响应的核心标准库"}] -->
## 一句话说人话

**Python 是目前写 Agent 原型、后端服务和评测脚本最顺手的胶水语言**。字典/列表天然长得像 JSON，标准库自带 `asyncio` 异步、`json` 解析和 `try / except` 异常处理，几十行就能把一个可运行的 Agent 闭环搭起来。

学 Agent 开发并不需要先把整本 Python 语法书背完，把下面 **5 个最常用的基本功**用熟，就能看懂并亲手改通 `Mini Agent` 的全部 5 章代码。

## 最小示例

```python
# 1. 字典与列表（消息结构）
msg = {"role": "user", "content": "你好"}
messages = [msg]

# 2. 字典安全查表（工具注册）
tool = TOOLS.get(name)

# 3. 异步函数与 await（工具调用）
result = await tool(argument)

# 4. 异常兜底（循环保险丝）
try:
    result = await tool(argument)
except Exception as error:
    result = f"tool_error:{name}:{type(error).__name__}"

# 5. 列表切片与浅拷贝（上下文裁剪）
keep = max(max_items - 1, 0)
trimmed = [messages[0], *messages[len(messages) - keep:]]
```

上面这短短 15 行，几乎囊括了 `Mini Agent` 全部 5 个章节的核心 Python 写法。

## 在 Mini Agent / DevLearn 里

- `content/project-packs/mini-agent/starter/loop.py` 全部用纯 Python 3 标准库写成，零第三方依赖，直接 `python loop.py` 就能跑；
- DevLearn 的后端（`backend/app/`）同样采用 Python + FastAPI + Pydantic，负责 HTTP/SSE 网关、SQLite 持久化、课程校验、GitHub/本机项目读码以及 Windows Job Object 沙盒跑测。

## 最容易踩的坑

1. **在函数里原地修改传入的列表，意外弄脏调用方数据**。比如做 `trim_messages` 时如果直接 `del messages[1:-2]`，调用方原本保存的完整历史也被删掉了。正确做法是像第 5 章那样返回新列表（`list(messages)` 或切片拼接），不改原列表。
2. **负索引切片边界坑 `messages[-0:]`**。在 Python 里 `-0 == 0`，所以当 `keep = 0`（即 `max_items = 1`）时，`messages[-keep:]` 其实是 `messages[0:]`——整张列表全拿回来了！改用 `messages[len(messages) - keep:]` 就能彻底避开这个经典陷阱。

## 自查问题

- 在 Python 里，为什么当 `keep == 0` 时，`messages[-keep:]` 和 `messages[len(messages) - keep:]` 得到的结果完全不一样？
- 写 `TOOLS.get(name)` 和直接写 `TOOLS[name]` 有什么区别？哪种更适合用来处理模型点名的工具？
