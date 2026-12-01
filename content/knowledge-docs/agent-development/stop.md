<!-- devlearn-resources: [{"title": "Mini Agent 原稿 run_agent 退出分支", "url": "https://github.com/byless91/DevLearn/blob/b8a1da61b2e85638b154904f8a7949fd6a420bd9/content/project-packs/mini-agent/starter/loop.py#L27-L46", "kind": "github", "note": "查看 final / responses_exhausted / limit 三种退出分支"}, {"title": "Mini Agent 第 2 章：分支与退出轨迹", "url": "https://github.com/byless91/DevLearn/blob/b8a1da61b2e85638b154904f8a7949fd6a420bd9/content/project-packs/mini-agent/lessons/loop.md#L1-L20", "kind": "github", "note": "理解为什么必须区分不同的停止原因"}] -->
## 一句话说人话

**停止条件就是告诉循环“到什么情况该收手，并且交代清楚为什么停的”**。一个靠谱的 Agent 绝不能只返回“结束了”，而要明确区分：是干完活正常收工，还是没拿到新回复，还是撞到安全上限被强制叫停。

就像快递派送状态：“已签收”“联系不上收件人”“超出派送次数退回”——结果都是不再继续派送，但下一步的处理完全不同。

## 最小示例

```python
# Mini Agent 的三种停止结果
return messages, "final"                # 1. 模型给出最终回答，正常收工
return messages, "responses_exhausted"  # 2. 预置响应提前读完，输入断供
return messages, "limit"                # 3. 跑满 limit 轮仍未结束，强制刹车
```

同样是停下来，调用方拿到 `"final"` 可以直接展示结果，拿到 `"limit"` 则要提醒用户“步骤太长已中止，需要缩小问题或提高上限”。

## 在 Mini Agent / DevLearn 里

- `loop.py` 的 `run_agent` 在每个出口都返回二元组 `(messages, reason)`：
  - `response is None` → `"responses_exhausted"`；
  - `"tool" not in response`（第 2 章 `TODO 02`）→ 记下最终回复后返回 `"final"`；
  - `for _ in range(limit)` 自然跑完 → 返回 `"limit"`；
- 第 4 章（`guardrails`）特别验证：即使工具连续报错，循环也不会崩溃，而是继续走到 `"final"` 或撞上 `"limit"` 优雅停下；
- 在 DevLearn 的真实运行态里，`agent/src/session.ts` 也会严格区分 `completed`、`cancelled`、`model_timeout`、`provider_auth` 等终态原因，绝不把报错伪装成成功。

## 最容易踩的坑

1. **把所有退出都揉成一个布尔值 `done = True`**。界面和日志分不清“正常答完”还是“中途超时”，排查线上问题时无从下手。
2. **达到 `limit` 时悄悄吞掉最后一轮工具结果**。正确做法是在 `for` 循环内先把最后一轮的工具结果写进 `messages`，等循环自然结束再返回 `"limit"`，保留完整现场方便复盘。

## 自查问题

- 当 `responses = []` 且 `limit = 2` 与 `responses = []` 且 `limit = 0` 时，返回的 `messages` 一模一样，为什么停止原因要分别记成 `"responses_exhausted"` 和 `"limit"`？
- 真实生产环境里，除了“正常回答”和“轮次上限”，你还能想到哪两种必须单独标记的停止条件？
