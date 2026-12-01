<!-- devlearn-resources: [{"title": "Pi Agent 的消息与内容块", "url": "https://github.com/earendil-works/pi/blob/v1.6.0/packages/coding-agent/docs/message-types.md#content-blocks", "kind": "github", "note": "不同角色消息携带的内容类型"}, {"title": "Anthropic Python SDK", "url": "https://github.com/anthropics/anthropic-sdk-python", "kind": "github", "note": "user / assistant 角色的真实用法"}] -->
## 一句话说人话

**角色（`role`）就是每条消息上的“发言人名牌”**。模型靠它分清哪句是用户问的、哪句是自己答的、哪句是工具返回的结果。

好比剧本里每句台词前都写着角色名。去掉名字，演员就分不清该谁说话了。

## 最小示例

本课程用到三种角色：

```text
user       → 人提的问题或任务       {"role": "user", "content": "你好"}
assistant  → 模型说的话或调用单     {"role": "assistant", "content": "收到"}
tool       → 程序执行工具后的结果   {"role": "tool", "content": "6"}
```

很多 SDK 还有 `system` 角色，用来写“你是谁、要遵守什么规则”这类全局说明。

## 在 Mini Agent 里

- 第 1 章：你会亲手把 `role` 设成 `"assistant"`，紧跟在 `"user"` 后面；
- 第 3 章：工具执行完，结果以 `"role": "tool"` 记回列表；
- 第 4 章：哪怕工具出错，也要老老实实记成一条 `tool` 消息，内容是 `tool_error:...`，而不是假装成助手的回答。

一轮带工具的对话，角色顺序通常是 `user → assistant → tool → assistant`。看到这个节奏，就能大致读懂一段 Agent 日志。

## 最容易踩的坑

1. **把工具结果标成 `assistant`**。模型会以为“这是我自己说的”，可能把它当成已经给出的结论，跳过真正的回答。
2. **把用户输入混进 `system`**。`system` 通常权重更高，把用户随手写的内容放进去，等于让用户改写规则，有安全隐患。

## 自查问题

- 一轮“调用一次工具再回答”的对话，应该出现哪几种角色？按什么顺序？
- 如果工具返回了错误，这条消息的角色应该是什么？为什么？
