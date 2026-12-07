"""PostgreSQL 数据库连接池与配置模块（B6 / 工程化加固）。

为什么单独拆出 db.py：
- 集中管理“读取 .env.local 环境变量 -> 线程安全连接池复用 -> 自动提交/回滚 -> 归还连接”；
- 路由和业务 SQL 代码不需要关心连接池生命周期、密码读取或连接泄漏问题。
"""
import atexit
from contextlib import contextmanager
import os
from pathlib import Path
import threading

from dotenv import load_dotenv
import psycopg2
from psycopg2 import pool as pg_pool

# 优先加载 backend/.env.local 中的本机配置（不覆盖系统已显式设置的环境变量）
_BACKEND_DIR = Path(__file__).resolve().parent
load_dotenv(_BACKEND_DIR / ".env.local", override=False)

_pool_lock = threading.Lock()
_connection_pool: pg_pool.ThreadedConnectionPool | None = None
_pool_signature: tuple[str, int, str, str, str] | None = None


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


def close_db_pool() -> None:
    """关闭并清空当前连接池（进程退出或测试重置时调用）。"""
    global _connection_pool, _pool_signature
    with _pool_lock:
        if _connection_pool is not None:
            try:
                _connection_pool.closeall()
            except Exception:
                pass
            _connection_pool = None
            _pool_signature = None


atexit.register(close_db_pool)


def _get_or_create_pool(config: dict[str, str | int]) -> pg_pool.ThreadedConnectionPool:
    """按当前配置签名获取线程安全连接池；配置变化时自动重建新池。"""
    global _connection_pool, _pool_signature
    sig = (
        str(config["host"]),
        int(config["port"]),
        str(config["dbname"]),
        str(config["user"]),
        str(config["password"]),
    )
    with _pool_lock:
        if _connection_pool is not None and _pool_signature == sig:
            return _connection_pool

        if _connection_pool is not None:
            try:
                _connection_pool.closeall()
            except Exception:
                pass
            _connection_pool = None
            _pool_signature = None

        try:
            _connection_pool = pg_pool.ThreadedConnectionPool(
                minconn=1,
                maxconn=10,
                **config,
                connect_timeout=3,
            )
            _pool_signature = sig
            return _connection_pool
        except psycopg2.Error as exc:
            raise DatabaseUnavailableError(
                f"无法连接 PostgreSQL（{config['host']}:{config['port']}/{config['dbname']}）：{exc}"
            ) from exc


@contextmanager
def get_db_connection():
    """以 with 上下文方式从连接池借用 PostgreSQL 连接，确保异常回滚、结束必归还。

    用法：
        with get_db_connection() as conn:
            ...
    """
    config = load_db_config()
    active_pool = _get_or_create_pool(config)
    try:
        conn = active_pool.getconn()
    except psycopg2.Error as exc:
        raise DatabaseUnavailableError(
            f"无法从连接池获取 PostgreSQL 连接（{config['host']}:{config['port']}/{config['dbname']}）：{exc}"
        ) from exc

    should_close_conn = False
    try:
        yield conn
        # 代码块顺利走完时统一提交事务（使 INSERT / DELETE 真正落盘）
        conn.commit()
    except (psycopg2.OperationalError, psycopg2.InterfaceError) as exc:
        # 查询或提交阶段遭遇断链/重启时，强制销毁死连接并统一转为 503
        should_close_conn = True
        try:
            conn.rollback()
        except Exception:
            pass
        raise DatabaseUnavailableError(
            f"PostgreSQL 连接中断或不可用（{config['host']}:{config['port']}/{config['dbname']}）：{exc}"
        ) from exc
    except Exception:
        # 只要中途出错就立刻回滚，防止连接带着未决事务还回池子
        try:
            conn.rollback()
        except Exception:
            should_close_conn = True
        raise
    finally:
        # 归还连接给连接池；若连接已意外断开或发生协议异常则通知池子销毁它
        is_closed = should_close_conn or bool(getattr(conn, "closed", 0))
        try:
            active_pool.putconn(conn, close=is_closed)
        except Exception:
            try:
                conn.close()
            except Exception:
                pass


def probe_database_health() -> dict[str, object]:
    """只读探测 PostgreSQL / PostGIS 连通性与核心业务表行数，绝不建表或改写数据。"""
    try:
        with get_db_connection() as conn:
            with conn.cursor() as cur:
                cur.execute("SELECT 1;")
                cur.execute("SELECT to_regclass('public.charging_stations'), to_regclass('public.siting_plans');")
                stations_reg, plans_reg = cur.fetchone()

                postgis_ready = False
                postgis_version = None
                try:
                    cur.execute("SELECT PostGIS_Version();")
                    row = cur.fetchone()
                    if row and row[0]:
                        postgis_ready = True
                        postgis_version = str(row[0])
                except psycopg2.Error:
                    conn.rollback()

                stations_count = 0
                if stations_reg is not None:
                    cur.execute("SELECT COUNT(*) FROM charging_stations;")
                    stations_count = int(cur.fetchone()[0])

                plans_count = 0
                if plans_reg is not None:
                    cur.execute("SELECT COUNT(*) FROM siting_plans;")
                    plans_count = int(cur.fetchone()[0])

        return {
            "connected": True,
            "postgis_ready": postgis_ready,
            "postgis_version": postgis_version,
            "stations_count": stations_count,
            "plans_count": plans_count,
        }
    except DatabaseUnavailableError as exc:
        return {
            "connected": False,
            "postgis_ready": False,
            "postgis_version": None,
            "stations_count": 0,
            "plans_count": 0,
            "error": str(exc),
        }
    except psycopg2.Error as exc:
        return {
            "connected": False,
            "postgis_ready": False,
            "postgis_version": None,
            "stations_count": 0,
            "plans_count": 0,
            "error": f"数据库探活查询失败：{exc}",
        }
