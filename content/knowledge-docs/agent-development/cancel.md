<!-- devlearn-resources: [{"title": "Pi SDK 的 Prompting 与 abort", "url": "https://github.com/earendil-works/pi/blob/v1.6.0/packages/coding-agent/docs/sdk.md#prompting", "kind": "github", "note": "了解 Pi 会话如何中止正在进行的模型请求并等待回到空闲"}, {"title": "DevLearn 一次性授权与取消释放", "url": "https://github.com/byless91/DevLearn/blob/b8a1da61b2e85638b154904f8a7949fd6a420bd9/agent/src/tools.ts#L10-L46", "kind": "github", "note": "查看取消信号如何立刻拒绝未决授权并释放等待"}] -->
## 一句话说人话

**取消任务就是给正在跑的 Agent 装一个“紧急停止按钮”**。模型卡住、问题问错了、或者工具跑太久时，用户点一下取消，系统要能立刻喊停，并把已经占用的连接、等待中的授权和子进程都收拾干净。

真正的难点不在“前端把转圈动画藏掉”，而在于**把取消信号一路传到最底层**：停掉模型流、拒绝悬而未决的工具授权、让会话干净回到空闲，并且把任务状态明确记成 `cancelled` 而不是假装失败或成功。

## 最小示例

```text
用户点「取消执行」
  ├─▶ FastAPI：POST /api/runs/{id}/cancel，把状态标为 cancelling
  ├─▶ Worker：触发 AbortController.abort()
  │     ├─ 若正在等模型流 → 调用 session.abort()，等待空闲
  │     └─ 若正在等工具授权 → 立刻拒绝授权并解除等待
  └─▶ 终态回报：发出 cancelled 事件（同时保留已产生的用量统计）
```

如果 5 秒内 Worker 依然卡死不回应，FastAPI 还有一道兜底超时强制回收子进程，绝不让单次卡死锁死整个工作台。

## 在 Mini Agent / DevLearn 里

- `Mini Agent` 的 `loop.py` 是本地离线快速示例，主要靠 `limit` 轮次预算控制停机；
- 在 DevLearn 的真实执行链路中（`backend/app/runs.py` + `agent/src/index.ts` + `agent/src/session.ts`），每一次运行都绑定独立的 `AbortController`：
  - 点击「取消执行」后，后端立即给 Worker 发送 `cancel` 帧；
  - `session.ts` 监听 `signal.addEventListener("abort", () => void session.abort())`，并在 `finally` 里保留已收到的 `usage` 统计；
  - 跑本地 Python 测试时，取消还会通过 Windows Job Object 立刻杀掉整个子进程树。

## 最容易踩的坑

1. **只在前端断掉 SSE 连接，后端还在偷偷跑**。用户以为停了，结果模型后台照样扣 token 费用，而且由于单任务锁没释放，下一条提问直接被 `409` 拦住。取消必须通知后端并穿透到执行层。
2. **把取消和异常混为一谈**。用户主动点取消是正常操作，应该记录 `cancelled` 并给温和提示，不要弹出吓人的“系统崩溃”报错，也不要在取消后触发自动重试。

## 自查问题

- 如果导师正在等待你点击「允许一次 / 拒绝」授权按钮时，你直接点了「取消执行」，受限工具应该被放行还是被拒绝？
- 为什么即使一次真实模型调用被中途取消了，后端依然要尽量保留它已经返回的 `usage`（token 用量）？
