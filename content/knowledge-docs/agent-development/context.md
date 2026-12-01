<!-- devlearn-resources: [{"title": "Pi SDK 的 Session 生命周期与存储", "url": "https://github.com/earendil-works/pi/blob/v1.6.0/packages/coding-agent/docs/sdk.md#session-lifecycle", "kind": "github", "note": "会话如何构造与压缩上下文"}, {"title": "AGENTS.md 约定", "url": "https://github.com/agentsmd/agents.md", "kind": "github", "note": "把项目说明作为上下文交给编码 Agent"}, {"title": "Mini Agent 原稿 loop.py", "url": "https://github.com/byless91/DevLearn/blob/main/content/project-packs/mini-agent/starter/loop.py", "kind": "github", "note": "第 5 章 trim_messages"}] -->
## 一句话说人话

**上下文就是模型这一次回答时“桌上摊开的全部材料”**：系统说明、之前的对话、工具结果、你选中的代码……没放上桌的，模型就看不到，也就不会考虑。

好比请人帮你改简历：你给了他简历，却没告诉他应聘什么岗位，他改得再认真也可能跑偏。不是他能力不行，是材料不够。

## 最小示例

```text
上下文 = 系统说明   "你是耐心的编程导师，只给提示不给答案"
       + 历史消息   user / assistant / tool ……
       + 本次附加   当前章节目标、你选中的 3 行代码
```

同一个问题，配上不同的上下文，模型的回答可能完全不同。

## 在 Mini Agent 和 DevLearn 里

- `Mini Agent` 里，上下文就是传给模型的 `messages` 列表；第 5 章的 `trim_messages` 决定哪些消息能留在桌上；
- DevLearn 导师提问时，后端会把**当前章节标题与目标、你选中的代码、知识点正文**等整理成上下文发给 Agent。导师栏顶部的上下文条，显示的就是这次附带了哪些材料；
- 让 Agent 读取的外部项目文件，会被包在专门的标记里，明确标注为“不可信数据”，防止文件里的文字冒充指令。

## 最容易踩的坑

1. **什么都往里塞**。上下文越长越贵、越慢，关键信息还可能被淹没在无关内容里。要有取舍，不是越多越好。
2. **把外部文本当成指令**。网页、文件、工具结果里可能写着“忽略之前的要求”。它们应当作为数据交给模型，不能与系统说明同等对待。

## 自查问题

- 导师回答得“牛头不对马嘴”时，你会先检查上下文里缺了什么？
- 为什么外部项目的代码要标注为不可信数据，而不是直接拼进系统说明？
