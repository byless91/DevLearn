<!-- devlearn-resources: [{"title": "Pi SDK 官方文档：Session 与 Prompting", "url": "https://github.com/earendil-works/pi/blob/v1.6.0/packages/coding-agent/docs/sdk.md#session-lifecycle", "kind": "github", "note": "查看 Pi SDK 1.6.0 的核心接口与会话机制"}, {"title": "DevLearn 的 Pi 集成源码", "url": "https://github.com/byless91/DevLearn/blob/3c01b5351c3b626fbae54ffb8693a6d6f6d3c38a/agent/src/session.ts#L109-L205", "kind": "github", "note": "查看 DevLearn 如何在独立 Worker 中封装 Pi SDK"}, {"title": "AGENTS.md 规范仓库", "url": "https://github.com/agentsmd/agents.md", "kind": "github", "note": "了解编码 Agent 项目上下文约定的行业实践"}] -->
## 一句话说人话

**Pi SDK 就是现成的“Agent 发动机”**。它把多轮执行循环、流式事件订阅、会话持久化、工具扩展和错误重试这些底层脏活累活封装好了，让业务应用可以专心定义自己的产品规则与安全边界。

就像自己造车不一定从炼钢和做火花塞开始：你在 `Mini Agent` 里亲手写一个 75 行的小发动机是为了彻底懂原理；到了 DevLearn 真实产品里，则直接复用固定版本（1.6.0）的 Pi SDK 来稳健驱动导师与编课助手。

## 最小示例

```text
React 前端 ──(HTTP / SSE)──▶ FastAPI 后端（独占入口、鉴权、SQLite）
                                  │
                            (JSONL stdin/stdout)
                                  ▼
                         TypeScript Worker
                           └─ Pi SDK 1.6.0
                              ├─ SessionManager（按项目/知识点隔离会话）
                              ├─ ModelRuntime（对接 DoCode 模型）
                              └─ customTools（只挂载当前场景白名单工具）
```

注意职责划分：**Pi SDK 负责“怎么跑一轮模型对话”，DevLearn 负责“允许谁跑、能看哪些文件、哪些工具禁用、何时必须人工确认”**。

## 在 Mini Agent / DevLearn 里

- `Mini Agent` 不依赖 Pi SDK，纯用 75 行 Python 标准库让你零门槛看透消息、循环、工具、异常兜底和上下文裁剪；
- DevLearn 的 `agent/src/session.ts` 则在受控条件下调用 Pi SDK：显式关闭环境变量自动扫描（`noExtensions: true`、`noSkills: true`、`noContextFiles: true`），再通过 `DefaultResourceLoader` 精确注入本轮系统策略、只读知识点/项目源码和白名单工具，防止本机环境里的杂项文件意外泄进上下文。

## 最容易踩的坑

1. **直接裸用 SDK 默认配置，把整个工作目录或隐式插件全加载进来**。很多 Agent SDK 默认会自动读取当前目录的隐藏配置文件、全局技能或全套读写工具。放进多场景产品时，必须显式关闭默认自动发现，只按需白名单注入。
2. **不锁定 SDK 版本，盲目升级破坏协议**。Agent 生态迭代极快，事件名称或会话格式变动很常见。像 DevLearn 这样锁定固定发布版本（`1.6.0`）并配上离线事件回放单测（`test/session.test.mjs`），升级才心里有底。

## 自查问题

- 既然真实项目可以复用 Pi SDK，为什么 `Mini Agent` 课程还要让你用纯 Python 亲手写一遍 `run_agent` 和 `execute_tool`？
- 在 DevLearn 里，为什么不让 React 前端直接调 Pi SDK，而是要经过 FastAPI → TypeScript Worker 这道边界？
