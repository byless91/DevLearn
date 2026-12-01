"""Mini Agent 教学原稿：5 章逐步补全一个最小 Agent，模型响应全部由示例提供。"""

import asyncio


# 第 1 章：模型本身不记事，程序要把每条消息按顺序记下来。
def build_messages(question, reply):
    messages = [{"role": "user", "content": question}]
    # TODO 01：把助手回复追加到消息列表。
    return messages


# 第 3 章：登记可以被模型点名调用的工具（名字 → 异步函数）。
async def length(value):
    return str(len(value))


async def to_int(value):
    return str(int(value))


TOOLS = {"length": length, "to_int": to_int}


async def execute_tool(name, argument):
    tool = TOOLS.get(name)
    if tool is None:
        return f"unknown_tool:{name}"
    try:
        # TODO 03：传入 argument，等待已经查到的工具，并返回结果。
        raise NotImplementedError("练习 03：等待工具")
    except Exception as error:
        # TODO 04：工具出错时不要让整轮循环崩溃，改为返回 tool_error:<工具名>:<异常类型>。
        raise  # 练习 04：把异常改写成错误文本


# 第 2 章：循环读取模型响应，决定结束、调用工具，还是因轮次上限停下。
async def run_agent(question, responses, limit=2):
    messages = [{"role": "user", "content": question}]
    responses = iter(responses)
    for _ in range(limit):
        response = next(responses, None)
        if response is None:
            return messages, "responses_exhausted"
        if "tool" not in response:
            # TODO 02：记录最终助手消息并结束本轮代理调用。
            raise NotImplementedError("练习 02：处理最终回答")
        messages.append(
            {
                "role": "assistant",
                "tool": response["tool"],
                "argument": response["argument"],
            }
        )
        result = await execute_tool(response["tool"], response["argument"])
        messages.append({"role": "tool", "content": result})
    return messages, "limit"


# 第 5 章：历史太长时，只把“第一条任务 + 最近几条”交给模型。
def trim_messages(messages, max_items):
    if len(messages) <= max_items:
        return list(messages)
    # TODO 05：保留第一条原始任务，再接上最近的 max_items - 1 条消息。
    raise NotImplementedError("练习 05：裁剪上下文")


if __name__ == "__main__":
    print(build_messages("你好", "收到"))
    sample = [{"tool": "length", "argument": "Python"}, {"text": "输入有 6 个字符。"}]
    print(asyncio.run(run_agent("Python 有几个字符？", sample, limit=2)))
    broken = [{"tool": "to_int", "argument": "abc"}, {"text": "abc 不是数字。"}]
    print(asyncio.run(run_agent("把 abc 转成数字", broken, limit=3)))
    history = [{"role": "user", "content": f"第 {index} 条"} for index in range(1, 7)]
    print(trim_messages(history, 3))
