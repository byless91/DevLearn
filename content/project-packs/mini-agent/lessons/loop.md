## 让 Agent 自己多跑几步

### 先看痛点：一问一答不够用

真实的 Agent 很少一次就答完。它常常是：先想一想 → 决定调用某个工具 → 看工具结果 → 再想一想 → 最后才回答。这种“想 → 做 → 再想”的反复，就是 **Agent Loop**。

循环必须知道什么时候停下，否则会一直空转。本课把结束方式分成三种：

```text
读到最终回答         → 记下回答，返回 "final"
预置响应读完了       → 返回 "responses_exhausted"
跑满 limit 轮还没完  → 返回 "limit"
```

### 带读代码：`run_agent`

找到 `run_agent(question, responses, limit=2)`。`responses` 是一串预置的“模型输出”，用来代替真实模型：

- `{"text": "完成"}` 表示模型给出了最终回答；
- `{"tool": "length", "argument": "Python"}` 表示模型想调用工具。

循环每轮用 `next(responses, None)` 取一条。取不到（`None`）就是响应耗尽；`for _ in range(limit)` 跑满还没结束就是轮次上限。现在唯一没写的，是“读到最终回答”那条分支。

### 动手：补全 TODO 02

在 `if "tool" not in response:` 分支里，删掉 `raise NotImplementedError(...)`，改成两件事：

1. 把 `response["text"]` 作为助手消息追加到 `messages`；
2. 立刻返回 `messages` 和结束原因 `"final"`。

涉及工具的那条路径要到第 3 章才完整，现在先只关心直接回答和空列表。

### 分级提示

1. 这条分支说明模型没有点名工具，它给的就是最终答案，应该记下来并结束循环。
2. 回答文本在 `response["text"]`，记录方式和第 1 章追加助手消息一样。
3. 先 `messages.append({"role": "assistant", "content": response["text"]})`，下一行 `return messages, "final"`。

### 运行自查与下章预告

- 只有一条 `{"text": "完成"}`、`limit=2`：返回两条消息和 `"final"`。
- 响应列表为空、`limit=2`：只保留用户消息，返回 `"responses_exhausted"`。
- `limit=0`：一轮都不跑，返回 `"limit"`。

想一想：第二种和第三种结果的消息列表一模一样，为什么还要用不同的原因区分？（提示：一个是“模型没话说了”，一个是“我们主动叫停”。）

下一章，循环里那条“调用工具”的路径会真正跑起来。
