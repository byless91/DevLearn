<!-- devlearn-resources: [{"title": "Pi 模型配置的 contextWindow 字段", "url": "https://github.com/earendil-works/pi/blob/v1.6.0/packages/coding-agent/docs/models-configuration.md#models", "kind": "github", "note": "窗口容量以 token 数配置"}, {"title": "Mini Agent 原稿 loop.py", "url": "https://github.com/byless91/DevLearn/blob/main/content/project-packs/mini-agent/starter/loop.py", "kind": "github", "note": "第 5 章 trim_messages 的位置"}] -->
## 一句话说人话

**上下文窗口就是模型一次最多能读多少内容的“容量上限”**，通常按 token（可以粗略理解为“字词碎片”）计算。超过上限，要么报错，要么最早的内容被挤掉。

就像一张固定大小的书桌：桌面再大也有边，材料越堆越多，总得收走一些。

## 最小示例：按条数裁剪

```python
history = ["任务", "2", "3", "4", "5", "6"]
trim_messages(history, 3)   # → ["任务", "5", "6"]
trim_messages(history, 1)   # → ["任务"]
trim_messages(history, 10)  # → 原样返回 6 条
```

策略很朴素：**第一条任务说明必须留，其余只留最近的**。最开始的“你要帮我做什么”最关键，最近几轮最贴近当前进度，中间的过程可以先舍弃。

## 在 Mini Agent 和 DevLearn 里

- `Mini Agent` 第 5 章，你会实现 `trim_messages(messages, max_items)`，用“条数”模拟窗口；
- 真实模型按 token 计算。DevLearn 使用的 Pi SDK 在模型配置里用 `contextWindow` 描述窗口大小，会话也可能自动压缩较早的历史；
- DevLearn 给导师附带材料时同样有预算：选中代码、知识点正文、项目摘要都有长度上限，超出部分会被截断。

## 最容易踩的坑

1. **把第一条也裁掉了**。只保留“最近 N 条”，模型就忘了最初的任务，开始答非所问。
2. **切片写错**。`messages[-0:]` 在 Python 里是整个列表，而不是空列表。`max_items=1` 时容易因此原样返回全部历史。先算出 `keep = max_items - 1`，再用 `messages[len(messages) - keep:]` 更稳妥。

## 自查问题

- 按条数裁剪和按 token 裁剪，哪种更接近真实模型？按条数有什么局限？
- 除了直接删除，你还能想到什么办法让长历史“占地方少一点”？（提示：摘要。）
