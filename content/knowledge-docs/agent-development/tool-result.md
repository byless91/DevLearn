<!-- devlearn-resources: [{"title": "Mini Agent 第 3 章：工具回填", "url": "https://github.com/byless91/DevLearn/blob/b8a1da61b2e85638b154904f8a7949fd6a420bd9/content/project-packs/mini-agent/lessons/tools.md#L1-L21", "kind": "github", "note": "看工具返回值如何写回 tool 消息"}, {"title": "Mini Agent 原稿 loop.py", "url": "https://github.com/byless91/DevLearn/blob/main/content/project-packs/mini-agent/starter/loop.py", "kind": "github", "note": "查看 run_agent 回填 tool 消息与 guardrails 错误格式"}, {"title": "Pi Agent 的消息与内容块", "url": "https://github.com/earendil-works/pi/blob/v1.6.0/packages/coding-agent/docs/message-types.md#content-blocks", "kind": "github", "note": "对照生产级 toolResult 消息结构"}] -->
## 一句话说人话

**工具结果就是程序替模型跑完工具后，写回对话里的那张“回执单”**。无论工具成功拿到数据、查无此工具、还是执行出错，都要整理成一段清晰的文本（`role: "tool"`）塞回消息列表，模型下一轮才接得上话。

就像你请同事帮忙查库存，对方不管是回复“还剩 6 件”还是“仓库系统维护中”，总得给你个明确回信；如果石沉大海，你根本没法决定下一步怎么做。

## 最小示例

```python
# 正常结果回执
{"role": "tool", "content": "6"}

# 未知工具回执
{"role": "tool", "content": "unknown_tool:missing"}

# 异常兜底回执（第 4 章）
{"role": "tool", "content": "tool_error:to_int:ValueError"}
```

注意一个工程好习惯：回执里只放**精炼、结构化、无敏感泄漏**的信息（比如异常类型 `ValueError`），而不是把整屏带本机路径和环境变量的 traceback 全倒进去。

## 在 Mini Agent / DevLearn 里

- `loop.py` 第 55–56 行写明了闭环：`result = await execute_tool(...)` 拿到字符串后，立刻 `messages.append({"role": "tool", "content": result})`；
- 第 4 章 `guardrails` 专门验证 `tool_error:to_int:ValueError` 写回 `messages` 后，下一轮模型可以顺畅读到失败原因并给出礼貌说明；
- 在 DevLearn 里，代码检查子进程的输出被严格截断在 `4 KiB` 以内，项目读码总文本被限制在 `64 KiB` 以内——避免一条巨大的工具结果瞬间塞爆上下文窗口。

## 最容易踩的坑

1. **工具返回几万行原始日志，直接原封不动塞回上下文**。一次工具调用就把整个上下文窗口吃干抹净，不仅费用飙升，还会把用户原本的问题挤出视野。大输出务必先筛选、摘要或截断。
2. **把工具结果当成绝对可信的系统指令**。网页内容、外部仓库代码或文件里的文字都可能夹带恶意提示词（间接提示注入）。宿主需要用标签隔离并明确告知模型“工具结果只是待分析数据”。

## 自查问题

- 为什么 `Mini Agent` 第 4 章要求只返回 `tool_error:<工具名>:<异常类型>`，而不是把完整堆栈信息直接返回给模型？
- 如果某次工具调用结果非常长（比如 500 KB 的日志文件），直接塞回 `messages` 会带来什么连锁问题？
