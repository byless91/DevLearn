<!-- devlearn-resources: [{"title": "Mini Agent 原稿 run_agent 轮次控制", "url": "https://github.com/byless91/DevLearn/blob/b8a1da61b2e85638b154904f8a7949fd6a420bd9/content/project-packs/mini-agent/starter/loop.py#L27-L46", "kind": "github", "note": "查看 limit 参数如何约束最大轮数"}, {"title": "Mini Agent 源码仓库", "url": "https://github.com/byless91/DevLearn/blob/main/content/project-packs/mini-agent/lessons/guardrails.md", "kind": "github", "note": "第 4 章：给循环装上刹车与保险丝"}] -->
## 一句话说人话

**轮次预算就是给 Agent 发的“最多跑几趟的次数券”**。每次请模型思考或调工具都会扣掉 1 张券；券花光了还没得出最终答案，程序就立刻踩刹车停下，防止它死循环烧光时间、算力和钱包。

就像给外包任务设“最多返工 3 次”的条款：不是不信任对方，而是必须把最坏情况的成本锁死在可承受范围内。

## 最小示例

```python
# limit=1：只发 1 张次数券
sample = [{"tool": "length", "argument": "Python"}, {"text": "有 6 个字符"}]
messages, reason = await run_agent("Python 有几个字符？", sample, limit=1)

# 第 1 轮调用了 length 工具并把 "6" 写回 messages，但券已花完：
# len(messages) == 3  (user, assistant[tool], tool)
# reason == "limit"   (不会再读取第 2 条响应)
```

把 `limit` 改成 `2`，第 2 轮就能读到 `{"text": "有 6 个字符"}`，顺利以 `"final"` 结束。

## 在 Mini Agent / DevLearn 里

- `loop.py` 中 `run_agent(question, responses, limit=2)` 的 `limit` 参数就是轮次预算，由 `for _ in range(limit):` 强制执行；
- 第 4 章 `guardrails` 的最后一条检查用例专门测试：当模型连续 3 次点名 `to_int("abc")`、而 `limit=2` 时，即便工具异常已经被捕获变成 `tool_error` 文本，循环依然会在第 2 轮后稳稳以 `"limit"` 刹车；
- 在 DevLearn 后端里，除了轮次限制，还叠加了时间预算（运行超时熔断 150 秒、代码测试 Job Object 5 秒硬超时）与体积预算（项目读码最多 12 个文件 / 64 KiB），共同构成工程护栏。

## 最容易踩的坑

1. **把预算设成 0 或忘了扣减**。如果用 `while count < limit:` 却忘了在工具报错分支里 `count += 1`，工具一旦持续失败，预算永远用不完，循环直接失控。
2. **只给轮次预算，不给耗时预算**。哪怕只跑 1 轮，如果某次网络请求或工具执行卡死 10 分钟，用户体验一样崩盘。工程实践里轮次预算和超时预算要配对使用。

## 自查问题

- 为什么 `limit=1` 时，`run_agent` 依然会把第一轮的工具结果写入 `messages` 之后才返回 `"limit"`，而不是直接拒绝执行工具？
- 如果一个复杂任务经常需要调 3～4 次工具，把 `limit` 设得太小（比如 2）和设得极大（比如 200）各自会带来什么问题？
