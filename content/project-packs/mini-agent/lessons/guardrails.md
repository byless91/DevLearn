## 给循环装上“刹车与保险丝”

### 先看痛点：一个工具报错，整个 Agent 崩了

让 `to_int` 把 `"abc"` 转成数字，Python 会抛出 `ValueError`。如果没人接住，这个异常会一路冲出 `execute_tool`、冲出 `run_agent`，整轮对话直接中断：前面记下的消息全丢了，模型也没机会说一句“这个参数不对”。

家里电路过载时，保险丝熔断的是一条线路，不会把整栋楼烧掉。Agent 也一样：**单个工具出错，应该变成一条看得懂的错误消息交还给模型**，由模型决定是换个参数重试，还是如实告诉用户。

```text
没有保险丝：to_int("abc") → ValueError → 整轮崩溃
装上保险丝：to_int("abc") → "tool_error:to_int:ValueError" → 记成 tool 消息 → 循环继续
```

刹车你其实已经有了：第 2 章的 `limit` 保证循环最多跑几轮，哪怕模型一直点名工具，也不会无限转下去。

### 带读代码：`execute_tool` 里的 `try / except`

```python
try:
    return await tool(argument)      # 第 3 章写好的这一行
except Exception as error:
    raise  # 练习 04 ……            # 现在只是原样往外抛
```

- `except Exception as error:` 会接住工具抛出的任何普通异常，`error` 就是那个异常对象；
- `type(error).__name__` 能拿到异常类型的名字，比如 `"ValueError"`；
- 现在这里只是 `raise` 原样抛出，等于没装保险丝。

### 动手：补全 TODO 04

把 `raise  # 练习 04：把异常改写成错误文本` 这一行换成返回一段**固定格式**的错误文本：`tool_error:<工具名>:<异常类型>`。格式固定，模型和程序才都能稳定地认出“这是工具出错了”。

### 分级提示

1. 不要再 `raise`，改成 `return` 一个字符串；工具名就在参数 `name` 里。
2. 用 f-string 拼出三段：固定前缀 `tool_error`、工具名 `name`、异常类型 `type(error).__name__`，中间用冒号隔开。
3. 一行即可：`return f"tool_error:{name}:{type(error).__name__}"`。

### 运行自查与下章预告

- `execute_tool("to_int", "abc")` 返回 `"tool_error:to_int:ValueError"`；
- `execute_tool("to_int", "42")` 仍然返回 `"42"`，正常工具不受影响；
- 预置响应是“调用 `to_int("abc")` → 文本回答”时，`run_agent` 记下错误消息后继续，最后返回 `"final"`；
- 模型连续三次点名工具、`limit=2` 时，仍在第 2 轮后以 `"limit"` 停下。

想一想：错误文本里为什么只放异常**类型**，而不放完整的报错信息和文件路径？（提示：这段文字会交给模型，也可能出现在界面上。）

下一章解决另一个现实问题：对话越来越长，模型装不下了怎么办。
