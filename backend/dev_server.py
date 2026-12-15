"""后端开发服务器启动入口：启动前校验 8000 端口未被旧进程占坑，并设置优雅退出超时。"""
import os
import socket
import sys

import uvicorn

DEFAULT_HOST = "0.0.0.0"
DEFAULT_PORT = 8000


def ensure_port_available(port: int = DEFAULT_PORT, hosts: tuple[str, ...] = ("127.0.0.1", "0.0.0.0")) -> None:
    """在 Windows 上启用 SO_EXCLUSIVEADDRUSE 探测端口独占性，避免新进程静默启动在僵死旧进程之后。"""
    for host in hosts:
        sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        try:
            if os.name == "nt" and hasattr(socket, "SO_EXCLUSIVEADDRUSE"):
                sock.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
            sock.bind((host, port))
        except OSError as exc:
            raise RuntimeError(
                f"端口 {port} 已被现有或僵死的后端进程占用（检测地址 {host}:{port}：{exc}）。\n"
                f"请先关闭残留的 python / uvicorn 终端或进程，再重新运行 npm run dev:backend。"
            ) from exc
        finally:
            sock.close()


def main() -> int:
    """校验端口后以热重载和 3 秒优雅退出上限启动 FastAPI 开发服务。"""
    try:
        ensure_port_available(DEFAULT_PORT)
    except RuntimeError as exc:
        print(f"[ChargeLink dev:backend] {exc}", file=sys.stderr)
        return 1

    uvicorn.run(
        "backend.main:app",
        host=DEFAULT_HOST,
        port=DEFAULT_PORT,
        reload=True,
        reload_dirs=["backend"],
        timeout_graceful_shutdown=3,
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
