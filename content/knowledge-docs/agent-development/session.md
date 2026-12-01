<!-- devlearn-resources: [{"title": "Pi SDK 的 Session 生命周期与存储", "url": "https://github.com/earendil-works/pi/blob/v1.6.0/packages/coding-agent/docs/sdk.md#session-lifecycle", "kind": "github", "note": "了解 AgentSession 如何创建、续接与持久化会话"}, {"title": "DevLearn 的 Pi 会话管理", "url": "https://github.com/byless91/DevLearn/blob/b8a1da61b2e85638b154904f8a7949fd6a420bd9/agent/src/session.ts#L109-L205", "kind": "github", "note": "看 DevLearn 如何按项目与工作区隔离会话"}] -->
## 一句话说人话

**会话就是“这一轮长期对话的专属档案袋”**。它把当前用的模型、允许调用的工具、一路聊下来的消息历史打包在一起，并且负责在下次打开时原样续上。

如果把单条消息比作一张便签，把上下文比作桌面上摊开的几张纸，那**会话**就是整个档案袋：不同项目、不同工作区各装各的，互不串味。

## 最小示例

```text
档案袋 A（mini-agent / 练习目录 A）
├── 模型：deepseek-v4.1-flash
├── 工具：[exercise_feedback]
└── 消息历史：user → assistant → tool → assistant

档案袋 B（node / agent-development / tools）
├── 模型：deepseek-v4.1-flash
├── 工具：[]（只读零工具）
└── 消息历史：user → assistant
```

在 Pi SDK 里，每次发起对话不是凭空创建一个匿名请求，而是通过 `SessionManager` 拿到对应目录里的会话，把新问题追加进去再交给模型。

## 在 Mini Agent / DevLearn 里

- 在 `Mini Agent` 的 `loop.py` 里，一次 `run_agent(question, responses)` 就像一个极简的内存会话：`messages` 列表从开头创建，一路记到循环结束；
- 在 DevLearn 的 `agent/src/session.ts` 里，`learningSession(root, project, workspace, packVersion)` 会把项目名、工作区和版本号做哈希，生成独立文件夹保存会话历史——切到另一门课或打开某个知识点学习页时，对话完全隔离、不会混在一起。

## 最容易踩的坑

1. **多个任务共用一个会话**。把课程 A 和课程 B 的对话塞进同一个 `SessionManager`，模型会突然冒出另一门课的代码变量名，越聊越乱。务必按业务范围（项目/工作区/知识点）切分会话。
2. **只存内存，忘记续接边界**。重启服务后如果直接重建空会话，用户上一轮的上下文会全部归零；反过来，如果不做隔离或压缩，长期会话会越滚越大，拖慢响应并触发窗口超限。

## 自查问题

- “消息列表”和“会话”有什么区别？为什么除了消息之外，会话还要绑定工具清单和模型配置？
- 在 DevLearn 里，为什么切换工作区或打开知识点学习页时，右侧导师的对话记录会跟着切换？
