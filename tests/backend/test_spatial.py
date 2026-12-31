"""B8 PostGIS 空间入库与“附近充电站”查询测试。

测试策略：
- 用内存 Fake PostGIS 游标（配合球面 Haversine 距离公式）模拟 ST_DWithin / ST_Distance / Upsert，
  做到无需本机数据库密码即可全面验证空间 SQL 语法、幂等入库、按距排序、422 校验与 503 降级。
"""
from contextlib import contextmanager
import json
import math

import pytest
from fastapi.testclient import TestClient

from backend import main as main_module
from backend.routers import spatial as spatial_router
from backend.paths import resolve_asset_file
from backend.geodata.spatial import import_stations_from_geojson, parse_station_features

client = TestClient(main_module.app)


def _haversine_meters(lng1: float, lat1: float, lng2: float, lat2: float) -> float:
    """用球面 Haversine 公式计算两点间直线距离（米），供内存 Fake PostGIS 游标使用。"""
    r = 6_371_008.8
    phi1, phi2 = math.radians(lat1), math.radians(lat2)
    dphi = math.radians(lat2 - lat1)
    dlambda = math.radians(lng2 - lng1)
    a = math.sin(dphi / 2) ** 2 + math.cos(phi1) * math.cos(phi2) * math.sin(dlambda / 2) ** 2
    return 2 * r * math.asin(math.sqrt(a))


class _FakeSpatialCursor:
    """轻量模拟支持 PostGIS Upsert 与 ST_DWithin/ST_Distance 查询的游标。"""

    def __init__(self, store: dict):
        self._store = store
        self._many = []

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc, tb):
        return False

    def execute(self, sql: str, params=None):
        normalized = " ".join(sql.split())
        self._store["executed"].append((normalized, params))
        self._many = []

        if "CREATE EXTENSION IF NOT EXISTS postgis" in normalized:
            self._store["postgis_ready"] = True
            self._store["gist_indexed"] = "USING GIST (geom)" in normalized
            return

        if normalized.startswith("INSERT INTO charging_stations"):
            (
                station_id,
                region_id,
                name,
                address,
                charge_type,
                gun_count,
                max_kw,
                public_access,
                inside_boundary,
                lng,
                lat,
            ) = params
            # ON CONFLICT (region_id, station_id) DO UPDATE：按研究区与站点复合主键幂等更新，跨区同 ID 不互相覆盖
            self._store["stations"][(region_id, station_id)] = {
                "station_id": station_id,
                "region_id": region_id,
                "name": name,
                "address": address,
                "charge_type": charge_type,
                "gun_count": gun_count,
                "max_gun_power_kw": max_kw,
                "public_access": public_access,
                "inside_boundary": inside_boundary,
                "lng": lng,
                "lat": lat,
            }
            return

        if "ST_DWithin(" in normalized and "ST_Distance(" in normalized:
            has_region_filter = "AND region_id = %s" in normalized
            if has_region_filter:
                q_lng, q_lat, _, _, radius_m, region_filter, limit = params
            else:
                q_lng, q_lat, _, _, radius_m, limit = params
                region_filter = None
            public_only = "public_access IS TRUE" in normalized
            hits = []
            for st in self._store["stations"].values():
                if region_filter and st.get("region_id") != region_filter:
                    continue
                if public_only and st["public_access"] is not True:
                    continue
                dist = _haversine_meters(q_lng, q_lat, st["lng"], st["lat"])
                if dist <= radius_m:
                    hits.append(
                        (
                            st["station_id"],
                            st["name"],
                            st["address"],
                            st["charge_type"],
                            st["gun_count"],
                            st["max_gun_power_kw"],
                            st["public_access"],
                            st["inside_boundary"],
                            st["lng"],
                            st["lat"],
                            dist,
                        )
                    )
            hits.sort(key=lambda row: (row[10], row[0]))
            self._many = hits[:limit]
            return

        raise AssertionError(f"未识别的空间测试 SQL：{normalized}")

    def fetchall(self):
        return self._many


class _FakeSpatialConnection:
    """轻量模拟 PostgreSQL 连接对象。"""

    def __init__(self, store: dict):
        self._store = store

    def cursor(self):
        return _FakeSpatialCursor(self._store)


def _install_fake_spatial_db(monkeypatch) -> dict:
    """将 main.py 的数据库连接替换为内存空间库，返回仓库供测试预置数据与断言。"""
    store = {"stations": {}, "executed": [], "postgis_ready": False, "gist_indexed": False}

    @contextmanager
    def _fake_connect():
        yield _FakeSpatialConnection(store)

    monkeypatch.setattr(spatial_router, "get_db_connection", _fake_connect)
    return store


def test_parse_station_features_cleans_invalid_and_keeps_null_vs_zero():
    """验证清洗逻辑：过滤坏坐标与缺名记录，并严格保留 gun_count=0 与 None 的区别。"""
    sample = {
        "type": "FeatureCollection",
        "features": [
            {
                "type": "Feature",
                "geometry": {"type": "Point", "coordinates": [113.826, 34.028]},
                "properties": {"id": "S1", "name": "已知0枪站", "gun_count": 0, "public_access": True},
            },
            {
                "type": "Feature",
                "geometry": {"type": "Point", "coordinates": [113.830, 34.028]},
                "properties": {"id": "S2", "name": "缺失枪数站", "gun_count": None, "public_access": None},
            },
            # 无效要素（坐标越界 & 缺少 id）应被安静跳过
            {
                "type": "Feature",
                "geometry": {"type": "Point", "coordinates": [200.0, 34.0]},
                "properties": {"id": "BAD_COORD", "name": "越界站"},
            },
            {
                "type": "Feature",
                "geometry": {"type": "Point", "coordinates": [113.82, 34.02]},
                "properties": {"name": "缺ID站"},
            },
        ],
    }

    records = parse_station_features(sample)
    assert len(records) == 2
    assert records[0]["station_id"] == "S1"
    assert records[0]["gun_count"] == 0
    assert records[1]["station_id"] == "S2"
    assert records[1]["gun_count"] is None

    # 若本机存在真实 247 站 S04 资产文件，顺带核对可全部干净解析出 247 条记录
    real_file = resolve_asset_file("stations")
    if real_file is not None and real_file.is_file():
        real_geojson = json.loads(real_file.read_text(encoding="utf-8"))
        assert len(parse_station_features(real_geojson)) == 247


def test_import_stations_is_idempotent_upsert_with_gist_index():
    """验证幂等导入：重复导两次不会产生重复行，且初始化 SQL 开启 PostGIS 与 GIST 索引。"""
    store = {"stations": {}, "executed": [], "postgis_ready": False, "gist_indexed": False}
    conn = _FakeSpatialConnection(store)
    geojson = {
        "type": "FeatureCollection",
        "features": [
            {
                "type": "Feature",
                "geometry": {"type": "Point", "coordinates": [113.826, 34.028]},
                "properties": {"id": "S1", "name": "测试站1", "gun_count": 10, "public_access": True},
            },
            {
                "type": "Feature",
                "geometry": {"type": "Point", "coordinates": [113.831, 34.028]},
                "properties": {"id": "S2", "name": "测试站2", "gun_count": 6, "public_access": False},
            },
        ],
    }

    count1 = import_stations_from_geojson(conn, geojson)
    count2 = import_stations_from_geojson(conn, geojson)

    assert count1 == 2
    assert count2 == 2
    assert len(store["stations"]) == 2
    assert store["postgis_ready"] is True
    assert store["gist_indexed"] is True


def test_nearby_stations_api_filters_radius_sorts_by_distance_and_public_only(monkeypatch):
    """验证 GET /api/stations/nearby：按半径筛选、由近到远排序、支持 public_only 过滤。"""
    store = _install_fake_spatial_db(monkeypatch)
    conn = _FakeSpatialConnection(store)

    # 预置 3 座站：
    # - NEAR_PRIVATE：就在中心点东侧约 180m（非公开）
    # - MID_PUBLIC：约 460m（公开）
    # - FAR_PUBLIC：约 2800m（超出 1000m 半径，不应出现）
    import_stations_from_geojson(
        conn,
        {
            "type": "FeatureCollection",
            "features": [
                {
                    "type": "Feature",
                    "geometry": {"type": "Point", "coordinates": [113.828, 34.028]},
                    "properties": {"id": "NEAR_PRIVATE", "name": "近处专用站", "gun_count": 4, "public_access": False},
                },
                {
                    "type": "Feature",
                    "geometry": {"type": "Point", "coordinates": [113.831, 34.028]},
                    "properties": {"id": "MID_PUBLIC", "name": "中距公开站", "gun_count": 12, "public_access": True},
                },
                {
                    "type": "Feature",
                    "geometry": {"type": "Point", "coordinates": [113.856, 34.028]},
                    "properties": {"id": "FAR_PUBLIC", "name": "远处公开站", "gun_count": 20, "public_access": True},
                },
            ],
        },
    )

    # 1) 查 1000m 内全部站点：应只命中 NEAR_PRIVATE 与 MID_PUBLIC，且近的排前面
    resp = client.get("/api/stations/nearby", params={"lng": 113.826, "lat": 34.028, "radius_m": 1000})
    assert resp.status_code == 200
    data = resp.json()
    assert data["total"] == 2
    assert [item["station_id"] for item in data["items"]] == ["NEAR_PRIVATE", "MID_PUBLIC"]
    assert data["items"][0]["distance_m"] < data["items"][1]["distance_m"] < 1000

    # 2) 开启 public_only=true：自动过滤掉非公开的 NEAR_PRIVATE，只剩 MID_PUBLIC
    resp_pub = client.get(
        "/api/stations/nearby",
        params={"lng": 113.826, "lat": 34.028, "radius_m": 1000, "public_only": "true"},
    )
    assert resp_pub.status_code == 200
    assert [item["station_id"] for item in resp_pub.json()["items"]] == ["MID_PUBLIC"]


@pytest.mark.parametrize(
    "bad_params",
    [
        {"lat": 34.028},  # 缺经度
        {"lng": 113.826},  # 缺纬度
        {"lng": 200.0, "lat": 34.028},  # 经度越界
        {"lng": 113.826, "lat": -95.0},  # 纬度越界
        {"lng": 113.826, "lat": 34.028, "radius_m": 10},  # 半径小于下限 50m
        {"lng": 113.826, "lat": 34.028, "radius_m": 50000},  # 半径超过上限 20000m
    ],
)
def test_nearby_stations_api_rejects_invalid_query_params_with_422(bad_params, monkeypatch):
    """入口校验：非法经纬度或越界半径由 FastAPI 自动拦下返 422。"""
    _install_fake_spatial_db(monkeypatch)
    response = client.get("/api/stations/nearby", params=bad_params)
    assert response.status_code == 422


def test_nearby_stations_api_returns_503_when_database_unavailable(monkeypatch):
    """降级保护：数据库未配置密码时返回统一 HTTP 503 与中文 error。"""
    monkeypatch.delenv("DB_PASSWORD", raising=False)
    monkeypatch.setenv("DB_NAME", "chargelink_learning")

    response = client.get("/api/stations/nearby", params={"lng": 113.826, "lat": 34.028})
    assert response.status_code == 503
    assert "error" in response.json()


def test_import_stations_isolates_duplicate_station_ids_across_regions(monkeypatch):
    """回归：多研究区导入相同 station_id 时互不覆盖，且默认区查询按 region_id 严格隔离。"""
    store = _install_fake_spatial_db(monkeypatch)
    conn = _FakeSpatialConnection(store)

    geojson = {
        "type": "FeatureCollection",
        "features": [
            {
                "type": "Feature",
                "geometry": {"type": "Point", "coordinates": [113.827, 34.028]},
                "properties": {"id": "S1", "name": "魏都测试站", "gun_count": 8, "public_access": True},
            },
        ],
    }
    other_geojson = {
        "type": "FeatureCollection",
        "features": [
            {
                "type": "Feature",
                "geometry": {"type": "Point", "coordinates": [113.827, 34.028]},
                "properties": {"id": "S1", "name": "外区同名站", "gun_count": 12, "public_access": True},
            },
        ],
    }

    assert import_stations_from_geojson(conn, geojson, region_id="weidu") == 1
    assert import_stations_from_geojson(conn, other_geojson, region_id="other_city") == 1
    assert len(store["stations"]) == 2
    assert store["stations"][("weidu", "S1")]["name"] == "魏都测试站"
    assert store["stations"][("other_city", "S1")]["name"] == "外区同名站"

    resp = client.get("/api/stations/nearby", params={"lng": 113.826, "lat": 34.028, "radius_m": 1000})
    assert resp.status_code == 200
    items = resp.json()["items"]
    assert len(items) == 1
    assert items[0]["name"] == "魏都测试站"
