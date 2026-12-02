"""工程化加固测试：PostgreSQL 连接池复用/异常回滚归还 + user_sessions 持久化与无库降级。"""
from contextlib import contextmanager

from fastapi.testclient import TestClient

from backend import auth as auth_module
from backend import db as db_module
from backend import main as main_module

client = TestClient(main_module.app)


def test_db_pool_reuses_connections_and_rolls_back_on_error(monkeypatch):
    """验证 ThreadedConnectionPool 连接借用、提交、异常回滚与配置变更重建。"""
    created_pools = []

    class _FakeConn:
        def __init__(self):
            self.closed = 0
            self.committed = 0
            self.rolled_back = 0

        def commit(self):
            self.committed += 1

        def rollback(self):
            self.rolled_back += 1

        def close(self):
            self.closed = 1

    class _FakePool:
        def __init__(self, minconn, maxconn, **kwargs):
            self.minconn = minconn
            self.maxconn = maxconn
            self.kwargs = kwargs
            self.conn = _FakeConn()
            self.get_calls = 0
            self.put_calls = []
            self.closed_all = False
            created_pools.append(self)

        def getconn(self):
            self.get_calls += 1
            return self.conn

        def putconn(self, conn, close=False):
            self.put_calls.append((conn, close))

        def closeall(self):
            self.closed_all = True

    monkeypatch.setenv("DB_NAME", "chargelink_test")
    monkeypatch.setenv("DB_PASSWORD", "secret_123")
    monkeypatch.setattr(db_module.pg_pool, "ThreadedConnectionPool", _FakePool)
    db_module.close_db_pool()

    # 1. 连续两次借用应复用同一个连接池，且正常退出时 commit + putconn(close=False)
    with db_module.get_db_connection() as conn1:
        assert conn1 is created_pools[0].conn
    with db_module.get_db_connection() as conn2:
        assert conn2 is created_pools[0].conn
    assert len(created_pools) == 1
    assert created_pools[0].conn.committed == 2
    assert len(created_pools[0].put_calls) == 2

    # 2. 中途抛异常时应回滚并依然归还连接
    try:
        with db_module.get_db_connection():
            raise RuntimeError("模拟业务 SQL 失败")
    except RuntimeError:
        pass
    assert created_pools[0].conn.rolled_back == 1
    assert len(created_pools[0].put_calls) == 3

    # 3. 切换密码后应自动关闭旧池并新建池
    monkeypatch.setenv("DB_PASSWORD", "new_secret_456")
    with db_module.get_db_connection():
        pass
    assert len(created_pools) == 2
    assert created_pools[0].closed_all is True

    db_module.close_db_pool()


def test_auth_persists_sessions_to_db_and_survives_memory_clear(monkeypatch):
    """验证开启数据库会话持久化时：登录落库、清空内存仍有效、退出从库删除。"""
    session_rows: dict[str, tuple[str, float, str]] = {}

    class _Cur:
        def __init__(self):
            self._one = None

        def __enter__(self):
            return self

        def __exit__(self, exc_type, exc, tb):
            return False

        def execute(self, sql, params=None):
            text = " ".join(sql.split())
            self._one = None
            if text.startswith("CREATE TABLE IF NOT EXISTS user_sessions"):
                return
            if text.startswith("DELETE FROM user_sessions WHERE expires_epoch <= %s"):
                cutoff = params[0]
                for k in [k for k, v in session_rows.items() if v[1] <= cutoff]:
                    del session_rows[k]
                return
            if text.startswith("INSERT INTO user_sessions"):
                token_hash, username, expires_epoch, expires_at = params
                session_rows[token_hash] = (username, expires_epoch, expires_at)
                return
            if text.startswith("SELECT username, expires_epoch, expires_at FROM user_sessions"):
                self._one = session_rows.get(params[0])
                return
            if text.startswith("DELETE FROM user_sessions WHERE token_hash = %s"):
                session_rows.pop(params[0], None)
                return

        def fetchone(self):
            return self._one

    class _Conn:
        def cursor(self):
            return _Cur()

    @contextmanager
    def _fake_db():
        yield _Conn()

    monkeypatch.setenv("ADMIN_USERNAME", "admin")
    monkeypatch.setenv("ADMIN_PASSWORD", "charge2026")
    monkeypatch.setenv("AUTH_USE_DB_IN_TEST", "1")
    monkeypatch.setattr(auth_module, "get_db_connection", _fake_db)
    auth_module.clear_all_sessions_for_test()

    # 1. 登录并确认已写入数据库表
    login_res = client.post("/api/login", json={"username": "admin", "password": "charge2026"})
    assert login_res.status_code == 200
    assert len(session_rows) == 1

    # 2. 模拟进程重启（清空内存 _sessions），再查 /api/check-auth 仍应通过
    auth_module.clear_all_sessions_for_test()
    check_res = client.get("/api/check-auth")
    assert check_res.status_code == 200
    assert check_res.json()["authenticated"] is True

    # 3. 退出登录后数据库会话记录被删除
    logout_res = client.post("/api/logout")
    assert logout_res.status_code == 200
    assert len(session_rows) == 0
    assert client.get("/api/check-auth").status_code == 401
