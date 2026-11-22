"""Windows single-process entry point. Reserve the port before touching persistent state."""

import socket

import uvicorn


def main():
    address = ("127.0.0.1", 8765)
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as listener:
        if hasattr(socket, "SO_EXCLUSIVEADDRUSE"):
            listener.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        try:
            listener.bind(address)
        except OSError as error:
            raise SystemExit(
                "DevLearn 无法绑定 127.0.0.1:8765，请检查是否已经启动。"
            ) from error
        config = uvicorn.Config(
            "backend.app.main:app", loop="asyncio", workers=1, access_log=False
        )
        print("DevLearn  http://127.0.0.1:8765", flush=True)
        uvicorn.Server(config).run(sockets=[listener])


if __name__ == "__main__":
    main()
