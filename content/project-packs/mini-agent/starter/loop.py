"""Mini Agent 教学原稿，模型响应全部由示例提供。"""

import asyncio


def build_messages(question, reply):
    messages = [{"role": "user", "content": question}]
    # TODO 01：把助手回复追加到消息列表。
    return messages


async def length(value):
    return str(len(value))


TOOLS = {"length": length}


async def execute_tool(name, argument):
    tool = TOOLS.get(name)
    if tool is None:
        return f"unknown_tool:{name}"
    # TODO 03：传入 argument，等待已经查到的工具，并返回结果。
    raise NotImplementedError("练习 03：等待工具")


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


if __name__ == "__main__":
    print(build_messages("你好", "收到"))
    sample = [{"tool": "length", "argument": "Python"}, {"text": "输入有 6 个字符。"}]
    print(asyncio.run(run_agent("Python 有几个字符？", sample, limit=2)))
