"""Opt-in, paid comparison of the two streaming endpoints using synthetic text."""
import getpass
import json
import os
from pathlib import Path
import time

import httpx


def sample(client, endpoint, model, key):
    content = "当前步骤：工具调用。代码：return await tool(**args)。请用两句话解释当前步骤中的 await。"
    request = {
        "model": model,
        "messages": [{"role": "user", "content": content}],
        "stream": True,
        "stream_options": {"include_usage": True},
        "thinking": {"type": "disabled"},
        "max_tokens": 256,
    }
    started = time.perf_counter()
    result = {"model": model, "first_ms": None, "usage": None, "status": "incomplete"}
    try:
        with client.stream("POST", endpoint, json=request, headers={"Authorization": "Bearer " + key}) as response:
            if response.status_code != 200:
                result["status"] = f"http_{response.status_code}"
                return result
            for line in response.iter_lines():
                if time.perf_counter() - started > 60:
                    result["status"] = "deadline"
                    break
                if not line.startswith("data:"):
                    continue
                data = line[5:].strip()
                if data == "[DONE]":
                    if result["first_ms"] is not None:
                        result["status"] = "completed"
                    break
                event = json.loads(data)
                for choice in event.get("choices", []):
                    if choice.get("delta", {}).get("content") and result["first_ms"] is None:
                        result["first_ms"] = round((time.perf_counter() - started) * 1000)
                if event.get("usage"):
                    result["usage"] = {k: event["usage"].get(k) for k in ("prompt_tokens", "completion_tokens")}
    except (httpx.HTTPError, ValueError) as error:
        result["status"] = type(error).__name__
    finally:
        result["total_ms"] = round((time.perf_counter() - started) * 1000)
    return result


def main():
    official = os.environ.get("DEEPSEEK_API_KEY") or getpass.getpass("DeepSeek API key: ")
    gateway = os.environ.get("DOCODE_API_KEY")
    if not gateway:
        config = json.loads((Path.home()/".pi/agent/models.json").read_text("utf-8-sig"))
        provider = config["providers"]["do-code"]
        if provider["baseUrl"] == "https://docode.cc/v1" and not provider["apiKey"].startswith(("$", "!")):
            gateway = provider["apiKey"]
    if not gateway:
        raise SystemExit("DoCode credential missing")
    routes = [
        ("official", "https://api.deepseek.com/chat/completions", "deepseek-flash", official),
        ("gateway", "https://docode.cc/v1/chat/completions", "deepseek-v4.1-flash", gateway),
    ]
    for round_id in range(1, 4):
        for name, endpoint, model, key in routes[::1 if round_id % 2 else -1]:
            with httpx.Client(follow_redirects=False, timeout=60) as client:
                result = sample(client, endpoint, model, key)
            print(json.dumps({"round": round_id, "route": name, **result}), flush=True)
            if result["status"] in {"http_401", "http_402", "http_403"}:
                return


if __name__ == "__main__":
    main()
