"""CL-RFC-15 阶段 D3-B Lane B：外业 5 项硬核踏勘字段与轻量 RBAC 后端单测。

覆盖：
- mobile_collab 序列化：plot_survey / gps_offset_m（0 / 25.0 / 25.1 / None）与 geofence_exceeded 语义、
  reject_reason 读写；
- mobile_collab.create_field_survey：task_type（candidate_plot / epc_quick）、plot_survey_json 与 gps_offset_m 落库；
- mobile_collab.review_field_survey：驳回写入 reject_reason、审核通过清空 reject_reason；
- backend/auth.py 轻量 RBAC：默认管理员恒为 admin；RBAC_USERS_JSON 注入 planner/field/viewer；
- 角色权限校验：viewer 调用规划写接口返回 403 中文提示，admin/planner 不被角色门禁拦截。
"""
from __future__ import annotations

from contextlib import contextmanager
from datetime import datetime, timezone
import json

import pytest
from fastapi.testclient import TestClient

from backend import auth as auth_module
from backend import main as main_module
from backend.operations import mobile_collab


# ---------------------------------------------------------------------------
# 假数据库：只记录 SQL 与参数，并按 _SURVEY_COLUMNS 拼装 RETURNING 行
# ---------------------------------------------------------------------------

def _survey_row(overrides: dict | None = None) -> tuple:
    """按当前 _SURVEY_COLUMNS 动态拼装一行勘察记录，兼容 Lane A 新增列。"""
    created = datetime(2026, 12, 20, 10, 0, tzinfo=timezone.utc)
    values = {
        "id": 1,
        "survey_id": "SV-1220-001",
        "station_id": "st-d3b-001",
        "station_name": "D3-B 测试踏勘点",
        "lng": 113.85,
        "lat": 34.04,
        "dc_count": 0,
        "ac_count": 0,
        "s08_dc": 0,
        "s08_ac": 0,
        "tags_json": "[]",
        "note": "",
        "surveyor_id": "survey_d3b",
        "assignee_staff_id": "",
        "photo_urls_json": "[]",
        "status": "SUBMITTED",
        "review_note": "",
        "reviewed_by": "",
        "reviewed_at": None,
        "task_type": "FIELD_SUBMIT",
        "checklist_json": "[]",
        "pc_note": "",
        "linked_task_id": "",
        "spatial_snapshot_json": "{}",
        "plot_survey_json": "{}",
        "gps_offset_m": None,
        "reject_reason": "",
        "created_at": created,
        "updated_at": created,
    }
    values.update(overrides or {})
    return tuple(values.get(column) for column in mobile_collab._SURVEY_COLUMNS)


def _fake_params(params) -> list:
    if isinstance(params, dict):
        return list(params.values())
    if isinstance(params, (list, tuple)):
        return list(params)
    return [params] if params is not None else []


class _FakeCursor:
    def __init__(self, log: list, row_factory):
        self.log = log
        self.row_factory = row_factory
        self._rows: list = []
        self._sql = ""
        self.rowcount = 0

    def __enter__(self):
        return self

    def __exit__(self, *_exc):
        return False

    def execute(self, sql, params=None):
        self._sql = " ".join(str(sql).split())
        self.log.append((self._sql, params))
        self._rows = list(self.row_factory(self._sql, params) or [])
        self.rowcount = len(self._rows)

    def fetchone(self):
        return self._rows.pop(0) if self._rows else None

    def fetchall(self):
        rows, self._rows = self._rows, []
        return rows


class _FakeConnection:
    def __init__(self, log: list, row_factory):
        self.log = log
        self.row_factory = row_factory

    def cursor(self):
        return _FakeCursor(self.log, self.row_factory)

    def commit(self):
        pass

    def rollback(self):
        pass

    def close(self):
        pass


def _install_survey_db(monkeypatch, row_overrides: dict | None = None) -> tuple[list, _FakeConnection]:
    """安装假连接：仅对 mobile_field_surveys 的 INSERT/UPDATE ... RETURNING 返回预设行。"""
    log: list = []
    row = _survey_row(row_overrides)

    def row_factory(sql: str, _params):
        low = sql.lower()
        if "returning" in low and (
            "insert into mobile_field_surveys" in low or "update mobile_field_surveys" in low
        ):
            return [row]
        return []

    conn = _FakeConnection(log, row_factory)
    return log, conn


def _find_sql(entries: list, *keywords: str) -> tuple[str, object]:
    for sql, params in reversed(entries):
        low = sql.lower()
        if all(keyword in low for keyword in keywords):
            return sql, params
    raise AssertionError(f"未找到包含关键字 {keywords} 的 SQL")


# ---------------------------------------------------------------------------
# 1. 外业 5 项硬核踏勘字段与序列化
# ---------------------------------------------------------------------------

def test_valid_survey_task_types_cover_d3b_values():
    """统一任务类型集合覆盖 D3-B 的 5 类踏勘并兼容大小写。"""
    raw_values = {str(item).lower() for item in mobile_collab.VALID_SURVEY_TASK_TYPES}
    assert {"field_submit", "prospect_dispatch", "candidate_plot", "existing_station", "epc_quick"} <= raw_values


@pytest.mark.parametrize(
    ("gps_offset_m", "expected_exceeded"),
    [
        (0.0, False),
        (25.0, False),
        (25.1, True),
        (None, False),
    ],
)
def test_row_to_survey_dict_geofence_plot_survey_and_reject_reason(gps_offset_m, expected_exceeded):
    """0 为有效定位偏移、25m 不超围栏、25.1m 超围栏、None 不判定超限。"""
    plot_survey = {
        "transformer_dist_m": 35,
        "grid_upgrade_difficulty": "medium",
        "grid_upgrade_extra_wan": 0,
        "est_dc_bays": 6,
        "est_ac_bays": 4,
        "property_type": "commercial",
        "property_coop": "高",
        "site_risks": ["入口狭窄"],
    }
    row = _survey_row(
        {
            "task_type": "candidate_plot",
            "plot_survey_json": json.dumps(plot_survey, ensure_ascii=False),
            "gps_offset_m": gps_offset_m,
            "reject_reason": "GPS偏移超25m" if expected_exceeded else "",
        }
    )
    result = mobile_collab._row_to_survey_dict(row)

    assert result["gps_offset_m"] == gps_offset_m
    if gps_offset_m is None:
        assert result["gps_offset_m"] is None
    else:
        assert result["gps_offset_m"] is not None
    assert result["geofence_exceeded"] is expected_exceeded
    assert result["plot_survey"] == plot_survey
    assert result["plot_survey"]["grid_upgrade_extra_wan"] == 0
    assert result["task_type"].lower() == "candidate_plot"
    assert isinstance(result["reject_reason"], str)


def test_create_field_survey_writes_plot_survey_and_gps_offset(monkeypatch):
    """epc_quick 免派单直接进待审池；plot_survey_json 与 gps_offset_m 真正进入 INSERT 参数。"""
    plot_survey = {
        "transformer_dist_m": 18.5,
        "grid_upgrade_extra_wan": 0,
        "est_dc_bays": 6,
        "est_ac_bays": 0,
        "property_type": "industrial",
    }
    log, conn = _install_survey_db(
        monkeypatch,
        {
            "survey_id": "SV-1220-EPC",
            "task_type": "epc_quick",
            "plot_survey_json": json.dumps(plot_survey, ensure_ascii=False),
            "gps_offset_m": 0.0,
            "reject_reason": "",
        },
    )

    result = mobile_collab.create_field_survey(
        conn,
        survey_id="SV-1220-EPC",
        station_id="st-d3b-epc",
        station_name="EPC 速勘点",
        task_type="epc_quick",
        plot_survey=plot_survey,
        gps_offset_m=0.0,
        linked_task_id="",
        surveyor_id="survey_d3b",
    )

    assert result["status"] == "SUBMITTED"
    assert result["task_type"].lower() == "epc_quick"
    assert result["plot_survey"] == plot_survey
    assert result["gps_offset_m"] == 0.0
    assert result["geofence_exceeded"] is False
    assert result["reject_reason"] == ""

    sql, params = _find_sql(log, "insert into mobile_field_surveys")
    low_sql = sql.lower()
    values = _fake_params(params)
    assert "plot_survey_json" in low_sql
    assert "gps_offset_m" in low_sql
    assert "task_type" in low_sql
    assert any(isinstance(value, str) and "transformer_dist_m" in value for value in values)
    assert any(
        isinstance(value, (int, float)) and not isinstance(value, bool) and value == 0
        for value in values
    )
    assert any(isinstance(value, str) and value.lower() == "epc_quick" for value in values)


@pytest.mark.parametrize("task_type", ["candidate_plot", "EPC_QUICK"])
def test_create_field_survey_accepts_candidate_plot_and_case_insensitive_task_type(monkeypatch, task_type):
    """candidate_plot 与大小写混合的任务类型均可落库，缺失 gps_offset_m 保持 None。"""
    _, conn = _install_survey_db(
        monkeypatch,
        {
            "survey_id": "SV-1220-TASK",
            "task_type": task_type,
            "plot_survey_json": "{}",
            "gps_offset_m": None,
            "reject_reason": "",
        },
    )

    result = mobile_collab.create_field_survey(
        conn,
        survey_id="SV-1220-TASK",
        station_id="st-d3b-task",
        station_name="任务类型测试点",
        task_type=task_type,
        plot_survey={},
        gps_offset_m=None,
    )

    assert result["task_type"].lower() == task_type.lower()
    assert result["gps_offset_m"] is None
    assert result["geofence_exceeded"] is False


def test_create_field_survey_none_gps_offset_passes_null(monkeypatch):
    """gps_offset_m=None 落库参数保留 None，不写成 0。"""
    log, conn = _install_survey_db(
        monkeypatch,
        {
            "survey_id": "SV-1220-NULL",
            "task_type": "candidate_plot",
            "plot_survey_json": "{}",
            "gps_offset_m": None,
            "reject_reason": "",
        },
    )

    result = mobile_collab.create_field_survey(
        conn,
        survey_id="SV-1220-NULL",
        station_name="缺失定位偏移点",
        task_type="candidate_plot",
        plot_survey={},
        gps_offset_m=None,
    )

    assert result["gps_offset_m"] is None
    assert result["geofence_exceeded"] is False
    _sql, params = _find_sql(log, "insert into mobile_field_surveys")
    assert None in _fake_params(params)


def test_review_field_survey_persists_and_clears_reject_reason(monkeypatch):
    """驳回时写入结构化 reject_reason，审核通过时清空。"""
    reject_reason = "GPS偏移超25m"
    log, conn = _install_survey_db(
        monkeypatch,
        {
            "survey_id": "SV-1220-REV",
            "status": "REJECTED",
            "review_note": reject_reason,
            "reviewed_by": "admin",
            "reject_reason": reject_reason,
        },
    )

    rejected = mobile_collab.review_field_survey(
        conn,
        "SV-1220-REV",
        status="REJECTED",
        review_note=reject_reason,
        reject_reason=reject_reason,
        reviewed_by="admin",
    )
    assert rejected is not None
    assert rejected["status"] == "REJECTED"
    assert rejected["reject_reason"] == reject_reason

    sql, params = _find_sql(log, "update mobile_field_surveys")
    assert "reject_reason" in sql.lower()
    assert reject_reason in [str(value) for value in _fake_params(params)]

    log_ok, conn_ok = _install_survey_db(
        monkeypatch,
        {
            "survey_id": "SV-1220-REV",
            "status": "APPROVED",
            "review_note": "核验通过",
            "reviewed_by": "admin",
            "reject_reason": "",
        },
    )
    approved = mobile_collab.review_field_survey(
        conn_ok,
        "SV-1220-REV",
        status="APPROVED",
        review_note="核验通过",
        reviewed_by="admin",
    )
    assert approved is not None
    assert approved["status"] == "APPROVED"
    assert approved["reject_reason"] == ""
    sql_ok, _params_ok = _find_sql(log_ok, "update mobile_field_surveys")
    assert "reject_reason" in sql_ok.lower()


# ---------------------------------------------------------------------------
# 2. 轻量 RBAC（backend/auth.py + backend/routers/auth.py）
# ---------------------------------------------------------------------------

RBAC_USERS = [
    {"username": "planner_d3b", "password": "planner-pass-2026", "role": "planner"},
    {"username": "field_d3b", "password": "field-pass-2026", "role": "field"},
    {"username": "viewer_d3b", "password": "viewer-pass-2026", "role": "viewer"},
]


def _session_role(payload) -> str | None:
    """兼容 role 位于响应顶层或 user 对象内部两种返回结构。"""
    if not isinstance(payload, dict):
        return None
    if isinstance(payload.get("role"), str):
        return payload["role"]
    user = payload.get("user")
    if isinstance(user, dict) and isinstance(user.get("role"), str):
        return user["role"]
    return None


def _session_permissions(payload) -> dict:
    if not isinstance(payload, dict):
        return {}
    if isinstance(payload.get("permissions"), dict):
        return payload["permissions"]
    user = payload.get("user")
    if isinstance(user, dict) and isinstance(user.get("permissions"), dict):
        return user["permissions"]
    return {}


def _reset_auth_env(monkeypatch, *, admin_password: str | None = "charge2026", rbac_users=None):
    auth_module.clear_all_sessions_for_test()
    monkeypatch.setenv("ADMIN_USERNAME", "admin")
    if admin_password is None:
        monkeypatch.delenv("ADMIN_PASSWORD", raising=False)
    else:
        monkeypatch.setenv("ADMIN_PASSWORD", admin_password)
    if rbac_users is None:
        monkeypatch.delenv("RBAC_USERS_JSON", raising=False)
    else:
        monkeypatch.setenv("RBAC_USERS_JSON", json.dumps(rbac_users, ensure_ascii=False))


def test_valid_roles_constant():
    """角色集合固定为 admin / planner / field / viewer 四类。"""
    assert tuple(auth_module.VALID_ROLES) == ("admin", "planner", "field", "viewer")


def test_default_admin_session_and_http_login_return_admin_role(monkeypatch):
    """未设置 RBAC_USERS_JSON 时管理员账号保持 role=admin 与全部权限，响应不泄露密码。"""
    _reset_auth_env(monkeypatch)

    token, session = auth_module.verify_and_create_session("admin", "charge2026")
    assert session["username"] == "admin"
    assert _session_role(session) == "admin"
    permissions = _session_permissions(session)
    for key in ("can_write_planning", "can_write_ops", "can_manage_users"):
        assert permissions.get(key) is True, key

    loaded = auth_module.read_session_by_token(token)
    assert loaded is not None
    assert _session_role(loaded) == "admin"
    assert "charge2026" not in json.dumps(session, ensure_ascii=False)

    client = TestClient(main_module.app)
    resp = client.post("/api/login", json={"username": "admin", "password": "charge2026"})
    assert resp.status_code == 200
    body = resp.json()
    assert body["authenticated"] is True
    assert body["user"]["username"] == "admin"
    assert _session_role(body) == "admin"
    assert _session_permissions(body).get("can_manage_users") is True
    assert "charge2026" not in resp.text

    check = client.get("/api/check-auth")
    assert check.status_code == 200
    assert _session_role(check.json()) == "admin"
    assert "charge2026" not in check.text


def test_rbac_users_json_supports_planner_field_viewer_login(monkeypatch):
    """配置 RBAC_USERS_JSON 后各角色均可登录并携带角色与权限字段。"""
    _reset_auth_env(monkeypatch, rbac_users=RBAC_USERS)
    client = TestClient(main_module.app)

    expected_roles = {
        "planner_d3b": "planner",
        "field_d3b": "field",
        "viewer_d3b": "viewer",
    }
    for user in RBAC_USERS:
        token, session = auth_module.verify_and_create_session(user["username"], user["password"])
        assert _session_role(session) == expected_roles[user["username"]]
        permissions = _session_permissions(session)
        for key in ("can_write_planning", "can_write_ops", "can_manage_users"):
            assert isinstance(permissions.get(key), bool), key

        resp = client.post(
            "/api/login",
            json={"username": user["username"], "password": user["password"]},
        )
        assert resp.status_code == 200
        body = resp.json()
        assert _session_role(body) == expected_roles[user["username"]]
        assert isinstance(_session_permissions(body), dict)
        assert user["password"] not in resp.text
        assert token

    with pytest.raises(auth_module.AuthUnauthorizedError):
        auth_module.verify_and_create_session("planner_d3b", "wrong-password")
    with pytest.raises(auth_module.AuthUnauthorizedError):
        auth_module.verify_and_create_session("guest_d3b", "planner-pass-2026")


def test_rbac_role_permission_matrix(monkeypatch):
    """admin 全权限、planner 可写规划、field 不可写规划、viewer 全部只读。"""
    _reset_auth_env(monkeypatch, rbac_users=RBAC_USERS)

    def permissions_for(username, password):
        _, session = auth_module.verify_and_create_session(username, password)
        return _session_permissions(session)

    admin = permissions_for("admin", "charge2026")
    assert admin.get("can_write_planning") is True
    assert admin.get("can_write_ops") is True
    assert admin.get("can_manage_users") is True

    planner = permissions_for("planner_d3b", "planner-pass-2026")
    assert planner.get("can_write_planning") is True
    assert planner.get("can_manage_users") is False

    field = permissions_for("field_d3b", "field-pass-2026")
    assert field.get("can_write_planning") is False
    assert field.get("can_manage_users") is False

    viewer = permissions_for("viewer_d3b", "viewer-pass-2026")
    assert viewer.get("can_write_planning") is False
    assert viewer.get("can_write_ops") is False
    assert viewer.get("can_manage_users") is False


def test_unknown_username_session_never_escalates_to_admin(monkeypatch):
    """被移出 RBAC_USERS_JSON 的未知用户名旧会话只能降级为 viewer，不得提权为 admin。"""
    _reset_auth_env(monkeypatch, rbac_users=RBAC_USERS)
    assert auth_module._resolve_role_for_username("removed_staff") == "viewer"
    enriched = auth_module._with_role_permissions(
        {"username": "removed_staff", "expires": 0, "expires_at": ""},
    )
    assert enriched["role"] == "viewer"
    assert enriched["permissions"]["can_write_planning"] is False
    assert enriched["permissions"]["can_write_ops"] is False
    assert enriched["permissions"]["can_manage_users"] is False


def test_require_roles_blocks_viewer_with_403(monkeypatch):
    """viewer 调用规划写接口被 require_roles 拦截返回 403 中文提示，admin 不被角色门禁拦截。"""
    _reset_auth_env(monkeypatch, rbac_users=RBAC_USERS)

    # 如角色门禁未生效，假连接兜底避免访问真实 PostgreSQL。
    @contextmanager
    def _fake_db():
        yield _FakeConnection([], lambda _sql, _params: [])

    from backend.routers import plans as plans_router
    from backend.routers import public_h5 as public_h5_router

    monkeypatch.setattr(plans_router, "get_db_connection", _fake_db)
    if hasattr(public_h5_router, "get_db_connection"):
        monkeypatch.setattr(public_h5_router, "get_db_connection", _fake_db)

    client = TestClient(main_module.app, raise_server_exceptions=False)

    viewer_login = client.post(
        "/api/login",
        json={"username": "viewer_d3b", "password": "viewer-pass-2026"},
    )
    assert viewer_login.status_code == 200

    viewer_attempts = [
        client.post("/api/plans", json={"name": "viewer 不应写入的方案"}),
        client.delete("/api/plans/1"),
        client.patch(
            "/api/collab/site-suggestions/7/progress",
            json={"progress_stage": "planned"},
        ),
    ]
    blocked = [resp for resp in viewer_attempts if resp.status_code == 403]
    assert blocked, "viewer 调用规划写接口应至少有一组返回 403"
    assert any("当前角色无权执行此操作" in resp.text for resp in blocked)
    for resp in viewer_attempts:
        assert resp.status_code != 201, "viewer 不得写入方案"

    admin_login = client.post(
        "/api/login",
        json={"username": "admin", "password": "charge2026"},
    )
    assert admin_login.status_code == 200
    admin_attempt = client.post("/api/plans", json={"name": "管理员写入测试"})
    assert admin_attempt.status_code not in (401, 403), "admin 不应被角色门禁拦截"

    planner_login = client.post(
        "/api/login",
        json={"username": "planner_d3b", "password": "planner-pass-2026"},
    )
    assert planner_login.status_code == 200
    planner_attempt = client.post("/api/plans", json={"name": "规划员写入测试"})
    assert planner_attempt.status_code not in (401, 403), "planner 不应被角色门禁拦截"


@pytest.mark.parametrize(
    "session_payload",
    [
        {"username": "admin"},
        {"username": "admin", "role": None},
        {"username": "admin", "role": ""},
        {"username": "admin", "role": "   "},
        {"username": "admin", "role": "superman"},
        {"username": "admin", "role": 123},
    ],
)
def test_require_roles_rejects_missing_or_invalid_role(session_payload):
    """角色缺失、空白或非法时，即使白名单包含 viewer 也必须拒绝并返回 403。"""
    from fastapi import HTTPException
    from backend.routers import auth as auth_router

    checker = auth_router.require_roles("admin", "planner", "viewer")
    with pytest.raises(HTTPException) as exc_info:
        checker(None, None, session_payload)
    assert exc_info.value.status_code == 403
    assert "当前角色无权执行此操作" in str(exc_info.value.detail)


def test_require_roles_rejects_empty_allowed_roles():
    """require_roles 未传有效角色时必须在构建依赖阶段直接抛 ValueError，避免空规则放行。"""
    from backend.routers import auth as auth_router

    with pytest.raises(ValueError, match="require_roles"):
        auth_router.require_roles()
    with pytest.raises(ValueError, match="require_roles"):
        auth_router.require_roles("   ", "")


@pytest.mark.parametrize(
    "session_payload",
    [
        {"username": "ghost", "expires_at": "2099-01-01T00:00:00+00:00"},
        {"username": "ghost", "role": "", "expires_at": "2099-01-01T00:00:00+00:00"},
        {
            "username": "ghost",
            "role": "superman",
            "permissions": {"can_write_planning": True, "can_write_ops": True, "can_manage_users": True},
            "expires_at": "2099-01-01T00:00:00+00:00",
        },
    ],
)
def test_build_auth_status_defaults_missing_and_invalid_role_to_viewer(session_payload):
    """_build_auth_status 遇到缺失或非法角色时应降级为 viewer 并丢弃失真权限。"""
    from backend.routers import auth as auth_router

    status = auth_router._build_auth_status(session_payload)
    assert status.role == "viewer"
    assert status.user.role == "viewer"
    for perms in (status.permissions, status.user.permissions):
        assert perms == {
            "can_write_planning": False,
            "can_write_ops": False,
            "can_manage_users": False,
        }


def test_create_session_defaults_to_viewer(monkeypatch):
    """直接调用 create_session 省略 role 时应默认签发最小权限 viewer。"""
    _reset_auth_env(monkeypatch, rbac_users=RBAC_USERS)

    _token, session = auth_module.create_session("ordinary_user")
    assert session["role"] == "viewer"
    assert session["permissions"] == {
        "can_write_planning": False,
        "can_write_ops": False,
        "can_manage_users": False,
    }


def test_legacy_db_session_without_role_resolves_by_username(monkeypatch):
    """数据库读回不含 role 字段的历史会话时，按真实用户名补齐角色，未知用户降级为 viewer。"""
    _reset_auth_env(monkeypatch, rbac_users=RBAC_USERS)
    monkeypatch.setenv("AUTH_USE_DB_IN_TEST", "1")

    db_rows = {
        "tok_admin": ("admin", 4102444800.0, "2099-12-31T00:00:00+00:00"),
        "tok_planner": ("planner_d3b", 4102444800.0, "2099-12-31T00:00:00+00:00"),
        "tok_removed": ("removed_staff", 4102444800.0, "2099-12-31T00:00:00+00:00"),
    }
    hashed_rows = {auth_module._hash_token(k): v for k, v in db_rows.items()}

    class _Cur:
        def __init__(self):
            self._one = None

        def __enter__(self):
            return self

        def __exit__(self, exc_type, exc, tb):
            return False

        def execute(self, sql, params=None):
            text = " ".join(sql.split())
            if text.startswith("SELECT username, expires_epoch, expires_at FROM user_sessions"):
                self._one = hashed_rows.get(params[0])

        def fetchone(self):
            return self._one

    class _Conn:
        def cursor(self):
            return _Cur()

    @contextmanager
    def _fake_db():
        yield _Conn()

    monkeypatch.setattr(auth_module, "get_db_connection", _fake_db)

    assert auth_module.read_session_by_token("tok_admin")["role"] == "admin"
    assert auth_module.read_session_by_token("tok_planner")["role"] == "planner"
    removed = auth_module.read_session_by_token("tok_removed")
    assert removed["role"] == "viewer"
    assert removed["permissions"]["can_write_planning"] is False
