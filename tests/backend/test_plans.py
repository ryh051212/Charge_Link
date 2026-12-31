"""B6–B7 选址方案 PostgreSQL 完整 CRUD（含 PATCH 局部更新、筛选、分页与防注入）测试。

测试策略：
- 单元测试通过轻量内存 Fake 连接模拟 PostgreSQL 游标，做到“不依赖本机密码、不污染真实表，随时可跑”；
- 覆盖完整增删改查（201/200/404）、scenario 精确筛选、keyword 模糊搜索、LIMIT/OFFSET 分页与 COUNT(*) 总数、
  PATCH 区分“未传字段”与“显式传 null”、SQL 参数化与列白名单防注入、422 校验以及 503 降级保护。
"""
from contextlib import contextmanager
from datetime import datetime, timezone
import json

import pytest
from fastapi.testclient import TestClient

from backend import main as main_module
from backend.db import DatabaseUnavailableError, load_db_config
from backend.planning.plans import update_plan
from backend.routers import plans as plans_router
from backend.routers.auth import require_auth

client = TestClient(main_module.app)

# 列名到行元组下标的映射，供 Fake 游标执行 UPDATE 时按列修改
_COL_INDEX = {
    "id": 0,
    "region": 1,
    "name": 2,
    "scenario": 3,
    "threshold_minutes": 4,
    "max_stations": 5,
    "selected_candidate_ids": 6,
    "coverage_rate": 7,
    "note": 8,
    "snapshot": 9,
    "created_at": 10,
}


class _FakeCursor:
    """轻量模拟 psycopg2 Cursor，记录每条 SQL 与参数，核对参数化查询与 CRUD 行为。"""

    def __init__(self, store: dict):
        self._store = store
        self._one = None
        self._many = []

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc, tb):
        return False

    def _filter_rows(self, normalized_sql: str, filter_params: tuple) -> list[tuple]:
        rows = list(self._store["rows"].values())
        idx = 0
        if "region = %s" in normalized_sql:
            target_region = filter_params[idx]
            idx += 1
            rows = [r for r in rows if r[1] == target_region]
        if "scenario = %s" in normalized_sql:
            target_scenario = filter_params[idx]
            idx += 1
            rows = [r for r in rows if r[3] == target_scenario]
        if "(name ILIKE %s OR note ILIKE %s)" in normalized_sql:
            # 去掉模糊查询两端的 %，做不区分大小写的包含匹配，模拟 PostgreSQL ILIKE
            needle = filter_params[idx].strip("%").lower()
            idx += 2
            rows = [r for r in rows if needle in r[2].lower() or needle in r[8].lower()]
        return rows

    def execute(self, sql: str, params=None):
        normalized = " ".join(sql.split())
        self._store["executed"].append((normalized, params))
        self._one = None
        self._many = []

        if normalized.startswith("CREATE TABLE IF NOT EXISTS siting_plans"):
            self._store["table_initialized"] = True
            return

        if normalized.startswith("INSERT INTO siting_plans"):
            region, name, scenario, threshold_min, max_stations, selected_json, coverage_rate, note, snapshot_json = params
            self._store["next_id"] += 1
            new_id = self._store["next_id"]
            row = (
                new_id,
                region,
                name,
                scenario,
                threshold_min,
                max_stations,
                json.loads(selected_json),
                coverage_rate,
                note,
                json.loads(snapshot_json),
                datetime(2026, 11, 29, 12, 0, new_id, tzinfo=timezone.utc),
            )
            self._store["rows"][new_id] = row
            self._one = row
            return

        if normalized.startswith("SELECT COUNT(*) FROM siting_plans"):
            matched = self._filter_rows(normalized, params or ())
            self._one = (len(matched),)
            return

        if normalized.startswith("SELECT") and "WHERE id = %s" in normalized:
            plan_id = params[0]
            self._one = self._store["rows"].get(plan_id)
            return

        if normalized.startswith("SELECT") and "ORDER BY" in normalized:
            # 最后两个参数固定为 LIMIT 和 OFFSET，前面的参数属于 WHERE 条件
            filter_params = params[:-2]
            limit, offset = params[-2], params[-1]
            matched = self._filter_rows(normalized, filter_params)
            ordered = sorted(matched, key=lambda r: (r[10], r[0]), reverse=True)
            self._many = ordered[offset : offset + limit]
            return

        if normalized.startswith("UPDATE siting_plans SET"):
            set_part = normalized.split("SET ", 1)[1].split(" WHERE id = %s", 1)[0]
            assignments = [part.strip() for part in set_part.split(",")]
            plan_id = params[-1]
            existing = self._store["rows"].get(plan_id)
            if existing is None:
                self._one = None
                return
            mutable = list(existing)
            for idx, expr in enumerate(assignments):
                col = expr.split("=", 1)[0].strip()
                val = params[idx]
                if col in ("selected_candidate_ids", "snapshot"):
                    val = json.loads(val)
                mutable[_COL_INDEX[col]] = val
            updated_row = tuple(mutable)
            self._store["rows"][plan_id] = updated_row
            self._one = updated_row
            return

        if normalized.startswith("DELETE FROM siting_plans WHERE id = %s"):
            plan_id = params[0]
            removed = self._store["rows"].pop(plan_id, None)
            self._one = (plan_id,) if removed is not None else None
            return

        raise AssertionError(f"未识别的测试 SQL：{normalized}")

    def fetchone(self):
        return self._one

    def fetchall(self):
        return self._many


class _FakeConnection:
    """轻量模拟 psycopg2 Connection，支持 cursor/commit/rollback。"""

    def __init__(self, store: dict):
        self._store = store
        self.committed = False

    def cursor(self):
        return _FakeCursor(self._store)

    def commit(self):
        self.committed = True

    def rollback(self):
        pass


def _install_fake_db(monkeypatch) -> dict:
    """把 main.py 中的 get_db_connection 替换成内存 Fake 连接，并默认绕过登录依赖专注测 CRUD。"""
    store = {"next_id": 0, "rows": {}, "executed": [], "table_initialized": False}

    @contextmanager
    def _fake_connect():
        conn = _FakeConnection(store)
        yield conn
        conn.commit()

    monkeypatch.setattr(plans_router, "get_db_connection", _fake_connect)
    monkeypatch.setitem(
        main_module.app.dependency_overrides,
        require_auth,
        lambda: {"username": "admin", "role": "admin"},
    )
    return store


def test_plans_crud_full_lifecycle(monkeypatch):
    """完整跑通 Create(201) -> Read列表(200) -> Read详情(200) -> Delete(200) -> 再查(404)。"""
    store = _install_fake_db(monkeypatch)

    # 1) Create：保存第 1 套方案
    res1 = client.post(
        "/api/plans",
        json={
            "name": "工作日夜间3站补盲方案",
            "scenario": "weekday_night",
            "threshold_minutes": 10.0,
            "max_stations": 3,
            "selected_candidate_ids": ["C1", "C2"],
            "coverage_rate": 0.915,
            "note": "优先覆盖西区盲区",
        },
    )
    assert res1.status_code == 201
    plan1 = res1.json()
    assert plan1["id"] == 1
    assert plan1["selected_candidate_ids"] == ["C1", "C2"]
    assert plan1["coverage_rate"] == 0.915
    assert store["table_initialized"] is True

    # 2) Create：保存第 2 套方案（覆盖率留空 null，验证 NULL 语义保留）
    res2 = client.post(
        "/api/plans",
        json={"name": "草稿方案", "selected_candidate_ids": [], "coverage_rate": None},
    )
    assert res2.status_code == 201
    assert res2.json()["id"] == 2
    assert res2.json()["coverage_rate"] is None

    # 3) Read 列表：验证按最新倒序返回（id=2 排在 id=1 前面）
    res_list = client.get("/api/plans")
    assert res_list.status_code == 200
    body_list = res_list.json()
    assert body_list["total"] == 2
    assert [item["id"] for item in body_list["items"]] == [2, 1]

    # 4) Read 详情：存在的返回 200，不存在的返回 404 + error
    res_detail = client.get("/api/plans/1")
    assert res_detail.status_code == 200
    assert res_detail.json()["name"] == "工作日夜间3站补盲方案"

    res_missing = client.get("/api/plans/999")
    assert res_missing.status_code == 404
    assert "error" in res_missing.json()

    # 5) Delete：先删成功返回 200，再删同一 ID 返回 404
    res_del = client.delete("/api/plans/1")
    assert res_del.status_code == 200
    assert res_del.json() == {"deleted": True, "id": 1}

    res_del_again = client.delete("/api/plans/1")
    assert res_del_again.status_code == 404
    assert "error" in res_del_again.json()


def test_plans_filter_by_scenario_keyword_and_pagination(monkeypatch):
    """验证 B7 列表筛选与分页：scenario 精确筛选、keyword 模糊匹配、LIMIT/OFFSET 分页与真实 total。"""
    _install_fake_db(monkeypatch)

    client.post("/api/plans", json={"name": "早高峰东区方案", "scenario": "weekday_morning", "note": "靠近学校"})
    client.post("/api/plans", json={"name": "夜间西区补盲", "scenario": "weekday_night", "note": "居民区刚需"})
    client.post("/api/plans", json={"name": "周末午后商圈", "scenario": "weekend_afternoon", "note": "覆盖西区万达"})

    # 1) 按情景精确筛选：仅命中 id=2
    res_sc = client.get("/api/plans", params={"scenario": "weekday_night"})
    assert res_sc.status_code == 200
    assert res_sc.json()["total"] == 1
    assert [item["id"] for item in res_sc.json()["items"]] == [2]

    # 2) 按关键词模糊搜索：id=2 命中 name，id=3 命中 note，共 2 条（倒序 [3, 2]）
    res_kw = client.get("/api/plans", params={"keyword": "西区"})
    assert res_kw.status_code == 200
    assert res_kw.json()["total"] == 2
    assert [item["id"] for item in res_kw.json()["items"]] == [3, 2]

    # 3) 分页查询：每页 1 条、跳过第 1 条（offset=1）-> 当前页返回 [2]，但 total 必须仍是全部 3 条
    res_page = client.get("/api/plans", params={"limit": 1, "offset": 1})
    assert res_page.status_code == 200
    page_data = res_page.json()
    assert page_data["total"] == 3
    assert page_data["limit"] == 1
    assert page_data["offset"] == 1
    assert [item["id"] for item in page_data["items"]] == [2]


def test_patch_plan_partial_update_and_clear_coverage_rate(monkeypatch):
    """验证 B7 PATCH 局部更新：只改传入字段、允许显式传 null 清空覆盖率、拒绝把非空列改为 null。"""
    _install_fake_db(monkeypatch)

    created = client.post(
        "/api/plans",
        json={
            "name": "初始方案",
            "scenario": "weekday_night",
            "max_stations": 3,
            "selected_candidate_ids": ["C1"],
            "coverage_rate": 0.85,
            "note": "初稿",
        },
    ).json()
    plan_id = created["id"]

    # 1) 只改 note：其余字段（name / max_stations / selected_candidate_ids / coverage_rate）保持原样
    res_patch = client.patch(f"/api/plans/{plan_id}", json={"note": "已人工核验"})
    assert res_patch.status_code == 200
    updated = res_patch.json()
    assert updated["note"] == "已人工核验"
    assert updated["name"] == "初始方案"
    assert updated["selected_candidate_ids"] == ["C1"]
    assert updated["coverage_rate"] == 0.85

    # 2) 显式传 coverage_rate: null -> 清空为 None，验证 exclude_unset=True 准确区分“未传”与“传 null”
    res_clear = client.patch(f"/api/plans/{plan_id}", json={"coverage_rate": None})
    assert res_clear.status_code == 200
    assert res_clear.json()["coverage_rate"] is None
    assert res_clear.json()["note"] == "已人工核验"

    # 3) 试图把 NOT NULL 字段 name 显式传成 null -> 返回 422 拦截
    res_bad_null = client.patch(f"/api/plans/{plan_id}", json={"name": None})
    assert res_bad_null.status_code == 422

    # 4) 更新不存在的方案 ID -> 返回 404
    res_missing = client.patch("/api/plans/999", json={"note": "不存在"})
    assert res_missing.status_code == 404


def test_update_plan_rejects_non_whitelist_column():
    """安全验证：数据层 update_plan 必须拒绝更新不在白名单里的字段名（如 id 或注入列名）。"""
    store = {"next_id": 0, "rows": {}, "executed": [], "table_initialized": False}
    conn = _FakeConnection(store)
    with pytest.raises(ValueError, match="不允许更新的字段"):
        update_plan(conn, 1, {"id": 999})


def test_sql_uses_parameterized_placeholders_not_string_concat(monkeypatch):
    """安全验证：即使方案名里带经典 SQL 注入语句，也必须通过 %s 参数化传递，绝不拼进 SQL 原文。"""
    store = _install_fake_db(monkeypatch)
    evil_name = "测试'; DROP TABLE siting_plans; --"

    response = client.post("/api/plans", json={"name": evil_name})

    assert response.status_code == 201
    assert response.json()["name"] == evil_name

    # 检查发给数据库的 INSERT 语句：SQL 文本里不能出现用户输入，必须全部走 params 元组
    insert_calls = [item for item in store["executed"] if item[0].startswith("INSERT INTO siting_plans")]
    assert len(insert_calls) == 1
    sql_text, params = insert_calls[0]
    assert "DROP TABLE" not in sql_text
    assert "%s" in sql_text
    assert params[1] == evil_name


def test_plans_api_rejects_invalid_payload_with_422(monkeypatch):
    """入口校验：空名称、覆盖率超过 1、站数 <= 0 均由 Pydantic 自动拦下返回 422。"""
    _install_fake_db(monkeypatch)

    for bad in [
        {"name": ""},
        {"name": "合法名", "coverage_rate": 1.5},
        {"name": "合法名", "max_stations": 0},
        {"name": "合法名", "threshold_minutes": -1},
    ]:
        assert client.post("/api/plans", json=bad).status_code == 422


def test_plans_api_returns_503_when_database_unavailable(monkeypatch):
    """降级保护：数据库未配置密码或连不上时，统一返回 HTTP 503 与中文 error，不崩成 500。"""
    monkeypatch.delenv("DB_PASSWORD", raising=False)
    monkeypatch.setenv("DB_NAME", "chargelink_learning")

    # 确认配置检查明确抛出 DatabaseUnavailableError
    try:
        load_db_config()
        raise AssertionError("缺少 DB_PASSWORD 时应抛出 DatabaseUnavailableError")
    except DatabaseUnavailableError as exc:
        assert "DB_PASSWORD" in str(exc)

    # 通过 HTTP 访问 /api/plans 时，由全局异常处理器转成 503 + {"error": "..."}
    response = client.get("/api/plans")
    assert response.status_code == 503
    assert "error" in response.json()
    assert "DB_PASSWORD" in response.json()["error"]


def test_plans_api_persists_and_returns_snapshot(monkeypatch):
    """A1：保存与读取包含自定义站点坐标、站型配置的 snapshot JSONB，且缺省兼容 {}。"""
    _install_fake_db(monkeypatch)

    # 1. 不传 snapshot 时默认返回空字典 {}（向后兼容旧前端）
    minimal_res = client.post("/api/plans", json={"name": "旧版轻量方案"})
    assert minimal_res.status_code == 201
    assert minimal_res.json()["snapshot"] == {}

    # 2. 传入完整 snapshot 时，经由 POST 写入再经由 GET 读回，坐标与站型配置应完整保留
    snapshot_payload = {
        "stationConfig": {"tier": "fast", "gunCount": 12, "gunPowerKw": 180},
        "candidates": [
            {
                "id": "custom_1",
                "name": "自定义点位 #1",
                "coordinates": [113.8123, 34.0312],
                "isCustom": True,
                "searchRadiusM": 1000,
            }
        ],
    }
    full_res = client.post(
        "/api/plans",
        json={
            "name": "含快照方案",
            "scenario": "weekday_night",
            "selected_candidate_ids": ["custom_1"],
            "coverage_rate": 0.842,
            "snapshot": snapshot_payload,
        },
    )
    assert full_res.status_code == 201
    created = full_res.json()
    assert created["snapshot"] == snapshot_payload

    detail_res = client.get(f"/api/plans/{created['id']}")
    assert detail_res.status_code == 200
    assert detail_res.json()["snapshot"]["candidates"][0]["coordinates"] == [113.8123, 34.0312]
    assert detail_res.json()["snapshot"]["stationConfig"]["gunCount"] == 12


def test_plans_region_default_filter_and_validation(monkeypatch):
    """方案按研究区隔离：缺省归入默认研究区、可按 region 精确筛选、非法研究区 ID 返回 422。"""
    _install_fake_db(monkeypatch)

    # 1) 不传 region 时默认写入 weidu，并在响应里回显
    default_res = client.post("/api/plans", json={"name": "魏都区旧版方案"})
    assert default_res.status_code == 201
    assert default_res.json()["region"] == "weidu"

    # 2) 显式指定新研究区
    other_res = client.post(
        "/api/plans",
        json={"name": "龙子湖补盲方案", "region": "zhengzhou_longzihu"},
    )
    assert other_res.status_code == 201
    assert other_res.json()["region"] == "zhengzhou_longzihu"

    # 3) 按研究区筛选：只返回该地区方案，不传则返回全部
    only_new = client.get("/api/plans", params={"region": "zhengzhou_longzihu"})
    assert only_new.status_code == 200
    assert only_new.json()["total"] == 1
    assert [item["name"] for item in only_new.json()["items"]] == ["龙子湖补盲方案"]

    assert client.get("/api/plans").json()["total"] == 2

    # 4) 非法研究区 ID（路径穿越、大写、空格）一律 422 拦截
    for bad_region in ["../etc", "WeiDu", "wei du"]:
        assert client.post("/api/plans", json={"name": "非法地区方案", "region": bad_region}).status_code == 422
