"""PostgreSQL 数据库连接与配置模块（B6）。

为什么单独拆出 db.py：
- 集中管理“读取 .env.local 环境变量 -> 打开连接 -> 自动提交/回滚 -> 自动关闭释放”；
- 路由和业务 SQL 代码不需要关心密码怎么读、连接忘了关怎么办，也不会把密钥写死在代码里。
"""
from contextlib import contextmanager
import os
from pathlib import Path

from dotenv import load_dotenv
import psycopg2

# 优先加载 backend/.env.local 中的本机配置（不覆盖系统已显式设置的环境变量）
_BACKEND_DIR = Path(__file__).resolve().parent
load_dotenv(_BACKEND_DIR / ".env.local", override=False)


class DatabaseUnavailableError(RuntimeError):
    """数据库未配置或无法连接时抛出的统一异常，供接口层转成清晰的 HTTP 503 响应。"""


def load_db_config() -> dict[str, str | int]:
    """从环境变量读取 PostgreSQL 连接参数；缺少密码或库名时提前报错提醒。"""
    host = os.environ.get("DB_HOST", "127.0.0.1").strip() or "127.0.0.1"
    raw_port = os.environ.get("DB_PORT", "5433").strip() or "5433"
    dbname = os.environ.get("DB_NAME", "").strip()
    user = os.environ.get("DB_USER", "postgres").strip() or "postgres"
    password = os.environ.get("DB_PASSWORD", "")

    try:
        port = int(raw_port)
    except ValueError as exc:
        raise DatabaseUnavailableError(f"DB_PORT 必须是整数，当前值为：{raw_port}") from exc

    if not dbname:
        raise DatabaseUnavailableError("未配置 DB_NAME，请先复制 backend/.env.example 为 backend/.env.local 并填写")
    if not password:
        raise DatabaseUnavailableError("未配置 DB_PASSWORD，请在 backend/.env.local 中填写本机 PostgreSQL 密码")

    return {
        "host": host,
        "port": port,
        "dbname": dbname,
        "user": user,
        "password": password,
    }


@contextmanager
def get_db_connection():
    """以 with 上下文方式获取 PostgreSQL 连接，确保异常自动回滚、结束必关连接。

    用法：
        with get_db_connection() as conn:
            ...
    """
    config = load_db_config()
    try:
        # connect_timeout=3 避免数据库未启动时请求卡死几十秒
        conn = psycopg2.connect(**config, connect_timeout=3)
    except psycopg2.Error as exc:
        raise DatabaseUnavailableError(f"无法连接 PostgreSQL（{config['host']}:{config['port']}/{config['dbname']}）：{exc}") from exc

    try:
        yield conn
        # 代码块顺利走完时统一提交事务（使 INSERT / DELETE 真正落盘）
        conn.commit()
    except Exception:
        # 只要中途出错就立刻回滚，防止数据库留下半截脏数据
        conn.rollback()
        raise
    finally:
        # 无论成功还是失败，最后一定关闭连接，防止连接数泄漏
        conn.close()
