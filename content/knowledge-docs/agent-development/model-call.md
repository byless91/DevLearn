<!-- devlearn-resources: [{"title": "Pi SDK 的 Prompting", "url": "https://github.com/earendil-works/pi/blob/v1.6.0/packages/coding-agent/docs/sdk.md#prompting", "kind": "github", "note": "向会话提交一次提示的方式"}, {"title": "Anthropic Python SDK", "url": "https://github.com/anthropics/anthropic-sdk-python", "kind": "github", "note": "一次真实模型调用的请求与响应结构"}] -->
## 一句话说人话

**模型调用就是“把消息列表寄给模型，等它寄回一个回复”**。回复要么是一段文字，要么是一张“请帮我调用某个工具”的调用单。

就像给顾问发邮件：你附上之前所有往来邮件，他回信要么直接给答案，要么说“请先帮我查一下 X”。

## 最小示例

```text
发出去：messages = [{"role": "user", "content": "Python 有几个字母？"}]

可能收回 A（文本）：{"text": "有 6 个字母。"}
可能收回 B（调用单）：{"tool": "length", "argument": "Python"}
```

程序拿到回复后，第一件事就是判断它属于哪一种，再决定下一步，这正是 Agent Loop 要做的。

## 在 Mini Agent 和 DevLearn 里

`Mini Agent` 不真的联网调用模型，而是把每次“模型的回复”提前写在 `responses` 列表里。`run_agent` 每轮用 `next(responses, None)` 取一条，相当于“收到一封回信”：

- 有 `tool` 键 → 是调用单；
- 没有 `tool` 键 → 是最终文本；
- 取到 `None` → 回信用完了。

DevLearn 的导师默认也是**离线模拟**。只有你在设置里明确选择“真实模型（DoCode）”时，后端才会通过 Pi SDK 发出真实调用，而且密钥只在服务端使用，不会进入浏览器。

## 最容易踩的坑

1. **默认模型一定回文本**。真实模型随时可能返回调用单，也可能两者都有。程序必须先判断类型，不能直接把回复当字符串用。
2. **忘了调用是要钱、要时间的**。每次调用都按 token 计费，也会有网络延迟。循环里无上限地调用模型，账单和等待时间都会失控。

## 自查问题

- 一次模型调用可能拿回哪两类结果？程序分别该怎么处理？
- 为什么 `Mini Agent` 选择用预置响应代替真实调用？
