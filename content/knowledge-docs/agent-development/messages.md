<!-- devlearn-resources: [{"title": "Pi Agent 的消息与内容块", "url": "https://github.com/earendil-works/pi/blob/v1.6.0/packages/coding-agent/docs/message-types.md#content-blocks", "kind": "github", "note": "生产级 SDK 如何组织一条消息"}, {"title": "Anthropic Python SDK", "url": "https://github.com/anthropics/anthropic-sdk-python", "kind": "github", "note": "messages 参数的真实写法"}, {"title": "Mini Agent 原稿 loop.py", "url": "https://github.com/byless91/DevLearn/blob/main/content/project-packs/mini-agent/starter/loop.py", "kind": "github", "note": "build_messages 与 run_agent"}] -->
## 一句话说人话

**消息就是对话里的一句话，外加一张“谁说的”标签**。把所有消息按时间顺序排成一个列表，就是 Agent 的短期记忆。

模型本身不记得上一次聊了什么，每次调用都要把这份列表整个交给它，就像每次开会前把会议纪要从头复印一份发给参会者。

## 最小示例

```python
messages = [
    {"role": "user", "content": "Python 有几个字母？"},
    {"role": "assistant", "tool": "length", "argument": "Python"},
    {"role": "tool", "content": "6"},
    {"role": "assistant", "content": "Python 有 6 个字母。"},
]
```

每条消息至少回答两个问题：**谁说的**（`role`）和**说了什么**（`content`）。工具调用那条比较特别，它记的是“想调用哪个工具、传什么参数”。

## 在 Mini Agent 里

- 第 1 章 `build_messages(question, reply)`：从只有一条用户消息，补成“用户 → 助手”两条；
- 第 2、3 章 `run_agent`：每读一条模型响应，就往 `messages` 末尾追加一条，工具结果也作为 `tool` 消息追加；
- 第 5 章 `trim_messages`：消息太多时，挑出最重要的几条交给模型。

在 DevLearn 里，右侧导师栏的对话线程也是一份消息列表，只不过存在后端，刷新后还能找回。

## 最容易踩的坑

1. **顺序乱了**。把助手回复插到用户问题前面，模型读到的就是“先回答、后提问”，推理会出错。永远用追加到末尾的方式记录。
2. **只记文本，丢了工具调用**。如果只保存最终回答，模型下一轮就不知道自己调用过什么工具、拿到了什么结果，可能重复调用，或者编造结果。

## 自查问题

- 为什么说“记忆”其实是程序的工作，而不是模型的能力？
- 上面的示例里，如果删掉第 3 条 `tool` 消息，模型下一轮会遇到什么问题？
