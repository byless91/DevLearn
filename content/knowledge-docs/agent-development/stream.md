<!-- devlearn-resources: [{"title": "Pi SDK 的事件订阅", "url": "https://github.com/earendil-works/pi/blob/v1.6.0/packages/coding-agent/docs/sdk.md#subscribing-to-events", "kind": "github", "note": "查看 text_delta、tool_execution_start 与 agent_settled 事件"}, {"title": "DevLearn 的会话事件订阅实现", "url": "https://github.com/byless91/DevLearn/blob/b8a1da61b2e85638b154904f8a7949fd6a420bd9/agent/src/session.ts#L109-L205", "kind": "github", "note": "对照 DevLearn 如何把 Pi 事件转成增量 delta 推给前端"}] -->
## 一句话说人话

**流式输出就是“模型每想出几个字就立刻吐给你看”，而不是闷头写完一整篇再一次性甩出来**。对用户来说，等 1 秒就看到字往外冒，比对着白屏干等 20 秒舒服得多。

但工程上要记住另一半真相：**流式输出不只推文字增量，还会穿插工具开始、工具结束、等待授权、用量统计和最终完结等结构化事件**。前端靠这些带序号的事件把整个过程实时拼出来。

## 最小示例

```text
seq=1  type="started"   {}
seq=2  type="delta"     {"text": "先看 "}
seq=3  type="delta"     {"text": "messages 列表的顺序。"}
seq=4  type="tool"      {"name": "exercise_feedback", "stage": "tool_execution_start"}
seq=5  type="tool"      {"name": "exercise_feedback", "stage": "tool_execution_end"}
seq=6  type="usage"     {"usage": {"input": 120, "output": 45}}
seq=7  type="completed" {}
```

每条事件带递增序号 `seq`。如果浏览器网络闪断重连，只要把最后收到的 `Last-Event-ID` 带给服务端，就能精准从断点续传，不会丢字也不会重复拼接。

## 在 Mini Agent / DevLearn 里

- `Mini Agent` 的 `loop.py` 为了让初学聚焦循环逻辑，每次只读取完整的字典响应；
- 在 DevLearn 完整架构里，流式链路穿过三层：
  1. **Pi SDK**（`agent/src/session.ts`）：通过 `session.subscribe(...)` 捕获 `text_delta`、`tool_execution_start/end`、`agent_settled`；
  2. **FastAPI SSE**（`backend/app/runs.py`）：按 `seq` 缓冲事件，通过 `GET /api/runs/{run_id}/events` 以 Server-Sent Events 持续推送；
  3. **React 导师栏**（`frontend/src/Tutor.tsx`）：用 `EventSource` 逐条拼接 `delta.text`，检测到断线或乱序时自动拉取快照重同步。

## 最容易踩的坑

1. **把流式块当成独立段落渲染，或者丢掉序号防重**。模型吐出的单个 `delta` 可能只有半个词甚至半个 Markdown 标记，必须累加到完整缓冲文本再渲染；重连时不按 `seq` 去重会导致同一句话被拼两遍。
2. **只看流式文字，忽略终态事件**。文字停下来了不代表任务成功——可能是中途网络断了或者供应商返回了 429 限流。必须以明确的 `completed` / `failed` / `cancelled` 终态事件为准。

## 自查问题

- 如果网络在 `seq=3` 之后断开了 2 秒又恢复，给每条流式事件编号 `seq` 能帮前端解决什么问题？
- 为什么 DevLearn 约定“必须收到 `agent_settled` 才能把任务标成完成”，而不能只凭最后一段文字吐完就当成成功？
