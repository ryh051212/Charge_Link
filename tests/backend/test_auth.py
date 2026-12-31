"""B10 Cookie Session 登录与鉴权门禁测试。"""
from contextlib import contextmanager
from datetime import datetime, timezone
import json

from fastapi.testclient import TestClient

from backend import main as main_module
from backend.routers import plans as plans_router
from backend.auth import (
    COOKIE_NAME,
    clear_all_sessions_for_test,
    read_session_by_token,
    revoke_session_by_token,
    verify_and_create_session,
)


def test_login_returns_503_when_admin_password_not_configured(monkeypatch):
    """未配置 ADMIN_PASSWORD 时应明确返 503，绝不用弱口令兜底放行。"""
    clear_all_sessions_for_test()
    monkeypatch.setenv("ADMIN_USERNAME", "admin")
    monkeypatch.delenv("ADMIN_PASSWORD", raising=False)

    client = TestClient(main_module.app)
    resp = client.post("/api/login", json={"username": "admin", "password": "any-password"})

    assert resp.status_code == 503
    assert "error" in resp.json()
    assert "ADMIN_PASSWORD" in resp.json()["error"]


def test_auth_full_lifecycle_cookie_check_and_logout(monkeypatch):
    """完整跑通：未登录 401 -> 错密码 401 -> 登录下发 HttpOnly Cookie -> check-auth 200 -> 退出失效 401。"""
    clear_all_sessions_for_test()
    monkeypatch.setenv("ADMIN_USERNAME", "admin")
    monkeypatch.setenv("ADMIN_PASSWORD", "charge2026")

    client = TestClient(main_module.app)

    # 1) 未登录时 check-auth 返 401 且带 no-store
    r_unauth = client.get("/api/check-auth")
    assert r_unauth.status_code == 401
    assert "error" in r_unauth.json()
    assert r_unauth.headers.get("cache-control") == "no-store"

    # 2) 错误密码返 401
    r_bad = client.post("/api/login", json={"username": "admin", "password": "wrong-password"})
    assert r_bad.status_code == 401
    assert "用户名或密码错误" in r_bad.json()["error"]

    # 3) 正确账号密码登录成功并下发 HttpOnly Cookie
    r_login = client.post("/api/login", json={"username": "admin", "password": "charge2026"})
    assert r_login.status_code == 200
    assert r_login.json()["authenticated"] is True
    assert r_login.json()["user"]["username"] == "admin"
    set_cookie_header = r_login.headers.get("set-cookie", "")
    assert COOKIE_NAME in set_cookie_header
    assert "httponly" in set_cookie_header.lower()

    # 4) TestClient 会自动带回同源 Cookie，再次 check-auth 必须返回已登录
    r_check = client.get("/api/check-auth")
    assert r_check.status_code == 200
    assert r_check.json()["authenticated"] is True
    assert r_check.json()["user"]["username"] == "admin"

    # 5) 退出登录后服务端删除会话，再次 check-auth 立即失效返 401
    r_logout = client.post("/api/logout")
    assert r_logout.status_code == 200
    assert r_logout.json() == {"logged_out": True}

    r_after_logout = client.get("/api/check-auth")
    assert r_after_logout.status_code == 401


def test_plans_write_endpoints_require_valid_session_cookie(monkeypatch):
    """验证后端写接口门禁：未登录直接调 POST/PATCH/DELETE /api/plans 返 401，登录后带 Cookie 正常放行。"""
    clear_all_sessions_for_test()
    monkeypatch.setenv("ADMIN_USERNAME", "admin")
    monkeypatch.setenv("ADMIN_PASSWORD", "charge2026")

    # 安装极简内存假数据库连接
    rows = {}

    class _Cur:
        def __init__(self):
            self._one = None

        def __enter__(self):
            return self

        def __exit__(self, exc_type, exc, tb):
            return False

        def execute(self, sql, params=None):
            text = " ".join(sql.split())
            if text.startswith("CREATE TABLE"):
                return
            if text.startswith("INSERT INTO siting_plans"):
                row = (
                    1,
                    params[0],
                    params[1],
                    params[2],
                    params[3],
                    params[4],
                    json.loads(params[5]),
                    params[6],
                    params[7],
                    json.loads(params[8]),
                    datetime.now(timezone.utc),
                )
                rows[1] = row
                self._one = row

        def fetchone(self):
            return self._one

    class _Conn:
        def cursor(self):
            return _Cur()

    @contextmanager
    def _fake_db():
        yield _Conn()

    monkeypatch.setattr(plans_router, "get_db_connection", _fake_db)

    client = TestClient(main_module.app)

    # 1) 未登录直接绕过前端调用写接口 -> 全部拦截返回 401
    assert client.post("/api/plans", json={"name": "未授权方案"}).status_code == 401
    assert client.patch("/api/plans/1", json={"note": "篡改"}).status_code == 401
    assert client.delete("/api/plans/1").status_code == 401

    # 2) 登录拿到 Cookie 后再次保存方案 -> 放行返回 201
    assert client.post("/api/login", json={"username": "admin", "password": "charge2026"}).status_code == 200
    created = client.post("/api/plans", json={"name": "登录后合法方案"})
    assert created.status_code == 201
    assert created.json()["name"] == "登录后合法方案"


def test_auth_service_functions_work_without_http_request(monkeypatch):
    """验证业务层脱离 FastAPI Request/Response 后仍可独立签发、校验与吊销会话。"""
    clear_all_sessions_for_test()
    monkeypatch.setenv("ADMIN_USERNAME", "admin")
    monkeypatch.setenv("ADMIN_PASSWORD", "charge2026")

    token, created_session = verify_and_create_session("admin", "charge2026")
    assert created_session["username"] == "admin"

    loaded = read_session_by_token(token)
    assert loaded is not None
    assert loaded["username"] == "admin"

    revoke_session_by_token(token)
    assert read_session_by_token(token) is None
    assert read_session_by_token("") is None


def test_ensure_sessions_table_runs_ddl_once_per_dsn():
    """验证真实 DSN 仅执行一次建表 DDL，避免每次鉴权在 PostgreSQL 申请表级锁。"""
    from backend import auth as auth_module

    ddl_count = 0

    class _Cur:
        def __enter__(self):
            return self

        def __exit__(self, exc_type, exc, tb):
            return False

        def execute(self, _sql):
            nonlocal ddl_count
            ddl_count += 1

    class _Conn:
        dsn = "dbname=chargelink_once_test host=127.0.0.1"

        def cursor(self):
            return _Cur()

    auth_module._sessions_schema_dsns.discard(_Conn.dsn)
    conn = _Conn()
    auth_module.ensure_sessions_table(conn)
    auth_module.ensure_sessions_table(conn)
    assert ddl_count == 1
    auth_module._sessions_schema_dsns.discard(_Conn.dsn)


def test_shutdown_sse_subscribers_wakes_active_streams():
    """验证关闭或重载时能立即唤醒挂起的 SSE 队列，不阻塞 uvicorn 退出。"""
    import asyncio
    from backend.operations.error_reports_bridge import (
        clear_sse_state_for_test,
        is_sse_shutting_down,
        reset_sse_shutdown,
        shutdown_sse_subscribers,
        subscribe_sse,
        unsubscribe_sse,
    )

    clear_sse_state_for_test()

    async def _run():
        loop = asyncio.get_running_loop()
        q, _ = subscribe_sse(loop)
        shutdown_sse_subscribers()
        assert is_sse_shutting_down() is True
        sentinel = await asyncio.wait_for(q.get(), timeout=1.0)
        assert sentinel is None
        unsubscribe_sse(loop, q)
        reset_sse_shutdown()
        assert is_sse_shutting_down() is False

    asyncio.run(_run())
    clear_sse_state_for_test()
