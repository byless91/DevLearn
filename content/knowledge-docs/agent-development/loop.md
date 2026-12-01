<!-- devlearn-resources: [{"title": "Mini Agent 第 2 章：分支与退出轨迹", "url": "https://github.com/byless91/DevLearn/blob/b8a1da61b2e85638b154904f8a7949fd6a420bd9/content/project-packs/mini-agent/lessons/loop.md#L1-L20", "kind": "github", "note": "对照第 2 章动手完成 Agent Loop"}, {"title": "Mini Agent 原稿 loop.py", "url": "https://github.com/byless91/DevLearn/blob/main/content/project-packs/mini-agent/starter/loop.py", "kind": "github", "note": "查看 run_agent 主循环结构"}, {"title": "Anthropic Python SDK", "url": "https://github.com/anthropics/anthropic-sdk-python", "kind": "github", "note": "对比生产环境中多轮工具循环的写法"}] -->
## 一句话说人话

**Agent Loop 就是让模型“想一步 → 做一步 → 看结果再想一步”的 while/for 循环**。普通聊天是一问一答就结束，Agent Loop 则允许模型在答不出全貌时先调工具拿线索，拿到线索后再继续推理，直到给出最终答案。

就像厨师做菜：尝一口汤（模型推理）→ 觉得淡了加勺盐（调用工具）→ 再尝一口（读取工具结果继续推理）→ 味道对了端上桌（返回最终回答）。

## 最小示例

```text
用户提问 ──▶ ┌─→ 调用模型（带上当前 messages）
             │        │
             │   ┌────┴──────────────┐
             │   ▼                   ▼
             │ 要调工具            直接给答案
             │   │                   │
             │ 执行工具并回填      记下最终回答
             │ tool 消息             │
             └───┘（未超 limit）     ▼
                                 退出循环 ("final")
```

核心只有三步：读响应、按分支处理（工具或最终回答）、检查是否还能继续下一轮。

## 在 Mini Agent / DevLearn 里

- 打开 `loop.py` 的 `run_agent(question, responses, limit=2)`：外层 `for _ in range(limit):` 就是最精简的 Agent Loop；
- 第 2 章（`TODO 02`）补上 `"tool" not in response` 的最终回答分支；
- 第 3 章（`TODO 03`）接通 `await execute_tool(...)` 并把结果作为 `{"role": "tool", "content": result}` 追加回 `messages`，让下一轮能看见；
- 第 4 章（`TODO 04`）给循环装上异常兜底，单个工具报错不再打断整条循环；
- 在 DevLearn 里，Pi SDK 内部运行着同样的循环，只是每轮把事件实时流式推给前端。

## 最容易踩的坑

1. **写成死循环，没有硬上限**。如果模型一直反复调用同一个出错工具，而代码用的是 `while True:`，程序就会无限烧钱卡死。任何 Agent Loop 都必须配明确的轮次上限和退出原因。
2. **调完工具忘了把结果放回 `messages`**。如果执行了工具却没把 `assistant` 的调用请求和 `tool` 的返回结果都记进列表，下一轮模型完全不知道工具已经跑过了，会陷入原地打转。

## 自查问题

- 普通大模型 API 调用和 Agent Loop 之间，最核心的差别是什么？
- 在 `run_agent` 里，为什么每一轮工具调用需要连续往 `messages` 里追加 **两条** 消息（一条 `assistant`，一条 `tool`）？
