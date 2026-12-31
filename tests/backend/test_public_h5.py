"""CL-RFC-15 阶段 D2：公开 H5 回流闭环与 PC 规划承接测试。

覆盖：
- ENABLE_PUBLIC_H5 开关（默认开启 / false 取值关闭公开路由 / 核心路由不受影响）；
- GCJ-02 → WGS84 坐标转换精度（与仓库既有转换基准比对并做往返校验）；
- qr_svg 长 URL 出码（版本 1-10 容量扩展后稳定输出 SVG）；
- 公开接口限流冷却窗口（同站同匿名设备 15 分钟内重复采样返回 429）；
- scan-context / entrance-meta / crowd-summary / site-suggestions / progress 接口与权限校验。
"""
from __future__ import annotations

from contextlib import contextmanager
from datetime import datetime, timezone
from importlib import import_module
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient

from backend import main as main_module
from backend.operations.qr_svg import make_qr_svg
from backend.routers.auth import require_auth
from backend.geodata.traffic_live import _wgs84_to_gcj02

PUBLIC_ROUTE_PATHS = (
    "/api/v1/public/stations/{station_id}/scan-context",
    "/api/v1/public/fault-reports",
    "/api/v1/public/crowd-samples",
    "/api/v1/public/site-suggestions",
)
CORE_ROUTE_PATHS = (
    "/api/regions",
    "/api/health",
    "/api/check-auth",
)
ADMIN_ROUTE_PATHS = (
    "/api/stations/{station_id}/crowd-summary",
    "/api/collab/stations/{station_id}/entrance-meta",
    "/api/collab/site-suggestions",
    "/api/collab/site-suggestions/{suggestion_id}/progress",
    "/api/collab/stations/{station_id}/qr-pack",
)

SNAPSHOT_FIXTURE = {
    "items": [
        {
            "id": 7,
            "name": "魏都测试小区",
            "lng": 113.84,
            "lat": 34.02,
            "wgs84_lng": 113.834516,
            "wgs84_lat": 34.017381,
            "radius": 200,
            "scene_tag": "old_community",
            "time_pref": "night_slow",
            "channel": "wechat_mp",
            "progress_stage": "collected",
            "public_reply": "",
            "mine": True,
            "source": 1,
            "created": "2026-12-20T10:00:00+08:00",
            "others": 2,
        },
    ],
    "coord_sys": "GCJ-02",
    "wgs84_converted": True,
    "scene_breakdown": {"old_community": 1},
    "time_pref_breakdown": {"night_slow": 1},
    "hot_clusters": [],
}


def registered_paths(app):
    """从 OpenAPI 路径表收集已注册路由，用于判断可选路由是否已挂载。"""
    return set(app.openapi()["paths"].keys())


# ---------------------------------------------------------------------------
# 假数据库：不依赖 PostgreSQL，按 SQL 形态返回最小可用结果
# ---------------------------------------------------------------------------

def _returning_columns(sql: str) -> list[str]:
    part = sql.lower().split("returning", 1)[1]
    part = part.split(" from ", 1)[0]
    return [chunk.strip() for chunk in part.split(",") if chunk.strip()]


def _column_name(column: str) -> str:
    lowered = column.strip().lower()
    if " as " in lowered:
        lowered = lowered.split(" as ")[-1]
    return lowered.split()[-1].strip('"')


def _param_values(params) -> list:
    if isinstance(params, dict):
        return list(params.values())
    if isinstance(params, (list, tuple)):
        return list(params)
    return [params]


class FakeCursor:
    def __init__(self, log: list, overrides: dict):
        self.log = log
        self.overrides = overrides
        self._sql = ""

    def __enter__(self):
        return self

    def __exit__(self, *_exc):
        return False

    def execute(self, sql, params=None):
        self._sql = " ".join(str(sql).split())
        self.log.append((self._sql, params))

    def executemany(self, sql, seq=None):
        self._sql = " ".join(str(sql).split())
        self.log.append((self._sql, seq))

    def fetchone(self):
        low = self._sql.lower()
        if "to_regclass" in low:
            return (True, True)
        if "returning" in low:
            return tuple(self._value(col) for col in _returning_columns(self._sql))
        if "count(" in low:
            return tuple(0 for _ in range(low.count("count(")))
        return None

    def fetchall(self):
        return []

    def _value(self, column: str):
        name = _column_name(column)
        if name in self.overrides:
            return self.overrides[name]
        if name == "id" or name.endswith("_id"):
            return self.overrides.get("id", 7)
        if "created" in name or "updated" in name or name.endswith("_at"):
            return datetime.now(timezone.utc)
        if "count" in name or name.startswith("total"):
            return 0
        return None


class FakeConnection:
    def __init__(self, log: list, overrides: dict):
        self.log = log
        self.overrides = overrides
        self._cursor = FakeCursor(log, overrides)

    def cursor(self):
        return self._cursor

    def commit(self):
        pass

    def rollback(self):
        pass

    def close(self):
        pass


def install_fake_db(monkeypatch, overrides: dict | None = None) -> list:
    """替换各候选模块中导入的 get_db_connection，返回 SQL 调用日志。"""
    log: list = []

    @contextmanager
    def fake_connection():
        yield FakeConnection(log, overrides or {})

    for module_name in (
        "backend.operations.public_h5",
        "backend.routers.public_h5",
        "backend.routers.site_suggestions",
        "backend.routers.error_reports",
    ):
        try:
            module = import_module(module_name)
        except ImportError:
            continue
        if hasattr(module, "get_db_connection"):
            monkeypatch.setattr(module, "get_db_connection", fake_connection)
    return log


def patch_snapshot_functions(monkeypatch, value: dict):
    """把建议快照函数替换为固定夹具，兼容快照位于业务层或路由层两种实现。"""
    patched = []
    for module_name in (
        "backend.operations.public_h5",
        "backend.routers.public_h5",
        "backend.routers.site_suggestions",
    ):
        try:
            module = import_module(module_name)
        except ImportError:
            continue
        for name in dir(module):
            lowered = name.lower()
            if ("snapshot" in lowered or "list_suggestions" in lowered) and callable(getattr(module, name)):
                monkeypatch.setattr(module, name, lambda *_args, **_kwargs: value)
                patched.append(f"{module_name}.{name}")
    return patched


# ---------------------------------------------------------------------------
# 1. ENABLE_PUBLIC_H5 开关
# ---------------------------------------------------------------------------

def test_public_h5_enabled_by_default(monkeypatch):
    """未配置 ENABLE_PUBLIC_H5 时默认开放 /api/v1/public/* 路由组。"""
    monkeypatch.delenv("ENABLE_PUBLIC_H5", raising=False)
    monkeypatch.delenv("ENABLE_OPS_COLLAB", raising=False)
    app = main_module.create_app()
    paths = registered_paths(app)
    for path in PUBLIC_ROUTE_PATHS:
        assert path in paths, f"默认应挂载公开路由 {path}"
    for path in CORE_ROUTE_PATHS:
        assert path in paths


@pytest.mark.parametrize("value", ["0", "false", "FALSE", "no", "off", " False "])
def test_public_h5_disabled_values_drop_public_routes(monkeypatch, value):
    """ENABLE_PUBLIC_H5 取 0/false/no/off（忽略大小写与空白）时跳过公开路由组。"""
    monkeypatch.setenv("ENABLE_PUBLIC_H5", value)
    app = main_module.create_app()
    paths = registered_paths(app)
    present = [path for path in PUBLIC_ROUTE_PATHS if path in paths]
    if present:
        # 若实现选择保留路由而由依赖拦截，也必须返回 404。
        with TestClient(app) as client:
            for path in present:
                res = client.get(path.replace("{station_id}", "st_01"))
                assert res.status_code == 404
    for path in CORE_ROUTE_PATHS:
        assert path in paths, f"关闭公开 H5 不应影响核心路由 {path}"


# ---------------------------------------------------------------------------
# 2. GCJ-02 → WGS84 精度转换
# ---------------------------------------------------------------------------

def _resolve_gcj_converter():
    module = import_module("backend.operations.public_h5")
    for name in (
        "gcj02_to_wgs84",
        "gcj_to_wgs84",
        "gcj02_to_wgs84_point",
        "convert_gcj02_to_wgs84",
        "to_wgs84",
        "gcj02_to_wgs",
    ):
        fn = getattr(module, name, None)
        if callable(fn):
            return fn
    raise AssertionError("backend.operations.public_h5 未提供 GCJ-02 → WGS84 转换函数")


def _normalize_lng_lat(result) -> tuple[float, float]:
    if isinstance(result, dict):
        lng = result.get("wgs84_lng", result.get("lng"))
        lat = result.get("wgs84_lat", result.get("lat"))
        return float(lng), float(lat)
    if isinstance(result, (tuple, list)) and len(result) >= 2:
        return float(result[0]), float(result[1])
    return float(result.lng), float(result.lat)


@pytest.mark.parametrize(
    "gcj_lng,gcj_lat",
    [
        (113.84, 34.02),   # 许昌魏都
        (113.6654, 34.7579),  # 郑州
        (116.4074, 39.9042),  # 北京
    ],
)
def test_gcj02_to_wgs84_precision(gcj_lng, gcj_lat):
    """转换结果应落在高德 GCJ-02 实际偏移范围并与标准反算一致。"""
    from backend.regions.region_collectors import gcj02_to_wgs84 as reference

    converter = _resolve_gcj_converter()
    wgs_lng, wgs_lat = _normalize_lng_lat(converter(gcj_lng, gcj_lat))
    ref_lng, ref_lat = reference(gcj_lng, gcj_lat)

    # 1e-5 度约 1 米，容许保留 6 位小数带来的舍入差。
    assert abs(wgs_lng - ref_lng) <= 1e-5
    assert abs(wgs_lat - ref_lat) <= 1e-5
    # 中国境内偏移应显著，确保确实执行了纠偏而非原样返回。
    assert abs(wgs_lng - gcj_lng) > 0.001
    assert abs(wgs_lat - gcj_lat) > 0.0005

    round_lng, round_lat = _wgs84_to_gcj02(wgs_lng, wgs_lat)
    assert abs(round_lng - gcj_lng) <= 1e-5
    assert abs(round_lat - gcj_lat) <= 1e-5


# ---------------------------------------------------------------------------
# 3. qr_svg 长 URL 出码
# ---------------------------------------------------------------------------

def test_qr_svg_supports_long_public_scan_url():
    """整站导视/枪位长 URL（约 180+ 字节）必须稳定输出 SVG，不再受版本 1-6 限制。"""
    long_url = (
        "https://chargelink-weidu-app.netlify.app/public/scan"
        "?station=amap:B0MBTCD0LN&bay=DC-01"
        "&utm_source=wechat_mp&utm_medium=qr_sticker&campaign=chargelink_d2_reflow&scene=entrance_guide"
    )
    assert 150 <= len(long_url.encode("utf-8")) <= 213  # 版本 10 M 纠错单块字节容量内
    svg = make_qr_svg(long_url)
    assert svg.startswith("<svg ")
    assert svg.endswith("</svg>")
    assert "<rect" in svg


# ---------------------------------------------------------------------------
# 4. 限流器与冷却窗口
# ---------------------------------------------------------------------------

def test_crowd_sample_same_device_within_cooldown_returns_429(monkeypatch):
    """同站同匿名哈希 15 分钟冷却：首次 201，短时间内重复提交返回 429。"""
    install_fake_db(monkeypatch, {"id": 1, "created": datetime.now(timezone.utc)})
    client = TestClient(main_module.app)
    payload = {
        "station_id": "st_d2_cooldown",
        "crowd_level": "none",
        "ice_occupied": False,
        "device_id": f"device-{uuid4().hex[:12]}",
    }
    first = client.post("/api/v1/public/crowd-samples", json=payload)
    assert first.status_code == 201, first.text
    second = client.post("/api/v1/public/crowd-samples", json=payload)
    assert second.status_code == 429, second.text


def test_crowd_sample_rejects_invalid_level(monkeypatch):
    """非法拥挤等级直接 422，不得进入数据库或冷却逻辑。"""
    log = install_fake_db(monkeypatch)
    client = TestClient(main_module.app)
    res = client.post(
        "/api/v1/public/crowd-samples",
        json={"station_id": "st_d2_invalid", "crowd_level": "huge", "ice_occupied": False},
    )
    assert res.status_code == 422
    assert not log


# ---------------------------------------------------------------------------
# 5. 公开接口：scan-context / site-suggestions
# ---------------------------------------------------------------------------

def test_scan_context_returns_404_for_unknown_station(monkeypatch):
    """站点不存在返回 404，且公开入口无需登录。"""
    install_fake_db(monkeypatch)
    client = TestClient(main_module.app)
    res = client.get("/api/v1/public/stations/not_exists_station/scan-context")
    assert res.status_code == 404


def test_public_site_suggestions_include_wgs84_and_profiles(monkeypatch):
    """公开建议列表返回 GCJ-02 原始坐标 + WGS84 转换坐标与画像统计。"""
    install_fake_db(monkeypatch)
    patched = patch_snapshot_functions(monkeypatch, SNAPSHOT_FIXTURE)
    assert patched, "未找到可替换的建议快照函数"
    client = TestClient(main_module.app)
    res = client.get("/api/v1/public/site-suggestions", params={"device": "device-test-0001"})
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["coord_sys"] == "GCJ-02"
    assert body["wgs84_converted"] is True
    assert "scene_breakdown" in body
    assert "time_pref_breakdown" in body
    assert "hot_clusters" in body
    item = body["items"][0]
    for field in ("id", "name", "lng", "lat", "wgs84_lng", "wgs84_lat", "scene_tag", "time_pref",
                  "channel", "progress_stage", "public_reply", "mine", "source", "created", "others"):
        assert field in item
    assert item["wgs84_lng"] != item["lng"] or item["wgs84_lat"] != item["lat"]


def test_public_site_suggestion_post_forces_channel_and_initial_stage(monkeypatch):
    """公开提交强制 channel=wechat_mp、progress_stage=collected，并保留场景/时段标签。"""
    log = install_fake_db(monkeypatch, {"id": 8, "created": datetime.now(timezone.utc)})
    patch_snapshot_functions(monkeypatch, SNAPSHOT_FIXTURE)
    client = TestClient(main_module.app)
    res = client.post(
        "/api/v1/public/site-suggestions",
        json={
            "device": "device-test-0002",
            "name": "魏都测试小区",
            "lng": 113.84,
            "lat": 34.02,
            "radius": 200,
            "scene_tag": "old_community",
            "time_pref": "night_slow",
        },
    )
    assert res.status_code in (200, 201), res.text
    inserts = [entry for entry in log if "insert into mobile_site_suggestions" in entry[0].lower()]
    assert inserts, "公开提交应写入 mobile_site_suggestions"
    sql, params = inserts[-1]
    serialized = f"{sql} {params}"
    assert "wechat_mp" in serialized
    assert "collected" in serialized
    assert "old_community" in serialized
    assert "night_slow" in serialized


def test_public_site_suggestion_rejects_invalid_radius(monkeypatch):
    log = install_fake_db(monkeypatch)
    client = TestClient(main_module.app)
    res = client.post(
        "/api/v1/public/site-suggestions",
        json={"device": "device-test-0003", "name": "测试", "lng": 113.84, "lat": 34.02, "radius": 1001},
    )
    assert res.status_code == 422
    assert not log


# ---------------------------------------------------------------------------
# 6. PC 管理员配套接口与权限校验
# ---------------------------------------------------------------------------

def test_admin_public_reflow_routes_require_auth():
    """管理员配套接口未登录时一律拒绝（401 或管理员账号未配置时的 503）。"""
    client = TestClient(main_module.app)
    station_id = "st_d2_auth"
    checks = (
        ("get", f"/api/stations/{station_id}/crowd-summary", None),
        ("get", f"/api/collab/stations/{station_id}/entrance-meta", None),
        ("patch", f"/api/collab/stations/{station_id}/entrance-meta", {"height_limit_m": 2.1}),
        ("get", "/api/collab/site-suggestions", None),
        ("patch", "/api/collab/site-suggestions/7/progress", {"progress_stage": "planned"}),
        ("get", f"/api/collab/stations/{station_id}/qr-pack", None),
    )
    for method, url, payload in checks:
        res = getattr(client, method)(url, json=payload) if payload is not None else getattr(client, method)(url)
        assert res.status_code in (401, 503), f"{method.upper()} {url} 未登录应被拦截，实际 {res.status_code}"


def test_crowd_summary_degrades_to_zero_counts_and_has_source_label(monkeypatch):
    """众包汇总无数据安全降级为 0，并明确标注扫码众包采样非真实订单。"""
    install_fake_db(monkeypatch)
    client = TestClient(main_module.app)
    app = main_module.app
    app.dependency_overrides[require_auth] = lambda: {"username": "tester"}
    try:
        res = client.get("/api/stations/st_d2_summary/crowd-summary")
    finally:
        app.dependency_overrides.pop(require_auth, None)
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["station_id"] == "st_d2_summary"
    assert body["source"] == "wechat_scan_crowd"
    assert "扫码众包采样" in body["source_label"]
    assert "非真实订单" in body["source_label"]
    assert body["total_7d"] == 0
    assert body["total_30d"] == 0
    assert body["last_sampled_at"] is None
    for key in ("none", "short_1_2", "long_3_plus", "ice_occupied"):
        assert body["counts_7d"][key] == 0
        assert body["counts_30d"][key] == 0


def test_entrance_meta_defaults_keep_null_distinct_from_zero(monkeypatch):
    """缺失限制值严格返回 null，不填 0；未配置短链时返回 PUBLIC_H5_BASE_URL 导视默认地址。"""
    monkeypatch.setenv("PUBLIC_H5_BASE_URL", "https://public.example.test")
    install_fake_db(monkeypatch)
    client = TestClient(main_module.app)
    app = main_module.app
    app.dependency_overrides[require_auth] = lambda: {"username": "tester"}
    try:
        res = client.get("/api/collab/stations/st_d2_meta/entrance-meta")
        assert res.status_code == 200, res.text
        body = res.json()
        for field in ("height_limit_m", "free_parking_min", "parking_fee_per_hour", "gate_note", "wechat_short_link"):
            assert field in body
        assert body["height_limit_m"] is None
        assert body["free_parking_min"] is None
        assert body["parking_fee_per_hour"] is None
        assert body["gate_note"] is None
        assert body["wechat_short_link"] is None
        assert body["default_guide_url"] == "https://public.example.test/public/scan?station=st_d2_meta&tab=guide"
    finally:
        app.dependency_overrides.pop(require_auth, None)


def test_entrance_meta_patch_preserves_zero_and_null_semantics(monkeypatch):
    """PATCH 落库参数中免费停车 0 分钟保留 0，缺失限高保留 null。"""
    monkeypatch.setenv("PUBLIC_H5_BASE_URL", "https://public.example.test")
    log = install_fake_db(
        monkeypatch,
        {
            "height_limit_m": None,
            "free_parking_min": 0,
            "parking_fee_per_hour": None,
            "gate_note": "东门夜间开放",
            "wechat_short_link": None,
        },
    )
    client = TestClient(main_module.app)
    app = main_module.app
    app.dependency_overrides[require_auth] = lambda: {"username": "tester"}
    try:
        res = client.patch(
            "/api/collab/stations/st_d2_patch/entrance-meta",
            json={
                "height_limit_m": None,
                "free_parking_min": 0,
                "parking_fee_per_hour": None,
                "gate_note": "东门夜间开放",
                "wechat_short_link": "",
            },
        )
    finally:
        app.dependency_overrides.pop(require_auth, None)
    assert res.status_code == 200, res.text
    writes = [
        entry for entry in log
        if entry[0].lstrip().lower().startswith(("insert", "update"))
    ]
    assert writes, "PATCH 应写入 entrance-meta"
    _sql, params = writes[-1]
    values = _param_values(params)
    assert 0 in values and None in values


def test_progress_patch_validates_stage_enum_and_updates(monkeypatch):
    """progress_stage 仅允许四阶段枚举；合法更新写入移动端建议表并保留 public_reply。"""
    log = install_fake_db(
        monkeypatch,
        {
            "id": 7,
            "progress_stage": "shortlisted",
            "public_reply": "已列入本周现场勘察计划",
            "created": datetime.now(timezone.utc),
        },
    )
    client = TestClient(main_module.app)
    app = main_module.app
    app.dependency_overrides[require_auth] = lambda: {"username": "tester"}
    try:
        bad = client.patch("/api/collab/site-suggestions/7/progress", json={"progress_stage": "unknown"})
        assert bad.status_code == 422
        assert not log

        ok = client.patch(
            "/api/collab/site-suggestions/7/progress",
            json={"progress_stage": "shortlisted", "public_reply": "已列入本周现场勘察计划"},
        )
        assert ok.status_code == 200, ok.text
    finally:
        app.dependency_overrides.pop(require_auth, None)
    updates = [
        entry for entry in log
        if entry[0].lstrip().lower().startswith("update") and "mobile_site_suggestions" in entry[0].lower()
    ]
    assert updates, "进度更新应写入 mobile_site_suggestions"
    _sql, params = updates[-1]
    values = [str(value) for value in _param_values(params)]
    assert "shortlisted" in values
    assert "已列入本周现场勘察计划" in values


def test_collab_site_suggestions_snapshot_requires_wgs84_fields(monkeypatch):
    """PC 管理员民意快照返回 WGS84 字段与画像统计，供图层与详情卡读取。"""
    install_fake_db(monkeypatch)
    patched = patch_snapshot_functions(monkeypatch, SNAPSHOT_FIXTURE)
    assert patched, "未找到可替换的建议快照函数"
    client = TestClient(main_module.app)
    app = main_module.app
    app.dependency_overrides[require_auth] = lambda: {"username": "tester"}
    try:
        res = client.get("/api/collab/site-suggestions")
    finally:
        app.dependency_overrides.pop(require_auth, None)
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["coord_sys"] == "GCJ-02"
    assert body["wgs84_converted"] is True
    item = body["items"][0]
    assert item["wgs84_lng"] == pytest.approx(113.834516)
    assert item["wgs84_lat"] == pytest.approx(34.017381)
    assert item["progress_stage"] == "collected"
    assert item["public_reply"] == ""


def test_qr_pack_endpoint_mounts_and_requires_auth_only():
    """qr-pack 路由已注册（未登录拦截；具体出码由 qr_svg 与接口实现单测覆盖）。"""
    paths = registered_paths(main_module.app)
    assert "/api/collab/stations/{station_id}/qr-pack" in paths
