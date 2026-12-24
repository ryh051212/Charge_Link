"""B2–B3 只读数据接口测试。

测试策略：
- 全部使用 pytest 内置的 tmp_path（临时目录，测完自动删）与 monkeypatch（仅在当前用例临时改环境变量），
  做到“不依赖 D 盘真实大文件、随时随地可复现、可安全模拟文件丢失 404 与读盘异常 500”。
"""
import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from backend.main import app
from backend.paths import ASSET_FILES, resolve_asset_file, resolve_scenario_asset_key

client = TestClient(app)


@pytest.mark.parametrize("key,filename", [
    ("xcuCampus", "xcu.glb"), ("evKit", "ev-kit.glb"), ("streetKit", "streets.glb"),
])
def test_city_model_is_binary_and_missing_file_is_not_an_empty_layer(tmp_path, monkeypatch, key, filename):
    monkeypatch.setenv("CHARGELINK_ASSET_ROOT", str(tmp_path))
    url = f"/api/city3d/weidu/{filename}"
    assert client.get(url).status_code == 404
    path = tmp_path / ASSET_FILES[key]
    path.parent.mkdir(parents=True)
    path.write_bytes(b"glTF\x02\x00\xff")
    response = client.get(url)
    assert response.status_code == 200
    assert response.headers["content-type"] == "model/gltf-binary"
    assert response.content == path.read_bytes()


def _write_asset(root: Path, asset_key: str, payload: dict) -> None:
    """测试辅助函数：在临时资产目录中按白名单相对路径写入一份极简 JSON/GeoJSON 样本。"""
    target = root / ASSET_FILES[asset_key]
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")


def test_boundary_returns_geojson_when_file_exists(tmp_path, monkeypatch):
    """正常分支：边界文件存在时返回 200、application/geo+json 响应头及原样 GeoJSON。"""
    sample_geojson = {
        "type": "FeatureCollection",
        "features": [
            {
                "type": "Feature",
                "properties": {"name": "魏都区", "adcode": "411002"},
                "geometry": {
                    "type": "Polygon",
                    "coordinates": [[[113.8, 34.0], [113.9, 34.0], [113.85, 34.05], [113.8, 34.0]]],
                },
            }
        ],
    }
    _write_asset(tmp_path, "boundary", sample_geojson)
    monkeypatch.setenv("CHARGELINK_ASSET_ROOT", str(tmp_path))

    response = client.get("/api/boundary")

    assert response.status_code == 200
    assert response.headers["content-type"] == "application/geo+json; charset=utf-8"
    assert response.json() == sample_geojson


def test_boundary_returns_404_with_error_key_when_file_missing(tmp_path, monkeypatch):
    """缺失分支：指向空临时目录时必须返回 404，且错误体包含前端 mapData.js 约定的 error 键。"""
    monkeypatch.setenv("CHARGELINK_ASSET_ROOT", str(tmp_path))

    response = client.get("/api/boundary")

    assert response.status_code == 404
    assert response.headers["content-type"].startswith("application/json")
    payload = response.json()
    assert "error" in payload
    assert ASSET_FILES["boundary"] in payload["error"]


def test_boundary_returns_500_when_read_fails(tmp_path, monkeypatch):
    """异常分支：用 monkeypatch 模拟硬盘读文件抛 OSError，确认接口返回 500 而不直接崩掉。"""
    _write_asset(tmp_path, "boundary", {})
    monkeypatch.setenv("CHARGELINK_ASSET_ROOT", str(tmp_path))

    def fail_read_text(self, *args, **kwargs):
        raise OSError("模拟磁盘读取失败")

    monkeypatch.setattr(Path, "read_text", fail_read_text)

    response = client.get("/api/boundary")

    assert response.status_code == 500
    assert response.headers["content-type"].startswith("application/json")
    payload = response.json()
    assert "error" in payload
    assert "模拟磁盘读取失败" in payload["error"]


def test_resolve_asset_file_rejects_unregistered_key(tmp_path, monkeypatch):
    """安全边界：未登记在白名单里的键名（含路径穿越字符串）必须直接返回 None。"""
    monkeypatch.setenv("CHARGELINK_ASSET_ROOT", str(tmp_path))

    assert resolve_asset_file("not_in_whitelist") is None
    assert resolve_asset_file("../etc/passwd") is None


# 参数化测试：用一份测试代码批量验证 5 个固定只读接口的状态码、Content-Type 与返回体
@pytest.mark.parametrize(
    ("route", "asset_key", "expected_content_type"),
    [
        ("/api/pois", "pois", "application/geo+json; charset=utf-8"),
        ("/api/stations", "stations", "application/geo+json; charset=utf-8"),
        ("/api/stations-dedup", "stationsDedup", "application/geo+json; charset=utf-8"),
        ("/api/road-speeds", "roadSpeeds", "application/geo+json; charset=utf-8"),
        ("/api/station-service-annotations", "stationRoadAnnotations", "application/json; charset=utf-8"),
    ],
)
def test_fixed_readonly_routes_return_expected_media_type(
    route, asset_key, expected_content_type, tmp_path, monkeypatch
):
    """批量校验固定只读接口：GeoJSON 接口返 application/geo+json，纯 JSON 标注返 application/json。"""
    sample = {"type": "FeatureCollection", "features": []} if "geo+json" in expected_content_type else {"stations": {}}
    _write_asset(tmp_path, asset_key, sample)
    monkeypatch.setenv("CHARGELINK_ASSET_ROOT", str(tmp_path))

    response = client.get(route)

    assert response.status_code == 200
    assert response.headers["content-type"] == expected_content_type
    assert response.json() == sample


def test_service_voronoi_supports_valid_scenario_and_safe_fallback(tmp_path, monkeypatch):
    """查询参数测试：覆盖不传参（用默认）、传合法情景、传路径穿越字符串（安全兜底）三种情况。"""
    _write_asset(tmp_path, "serviceVoronoi_weekday_morning", {"scenario": "weekday_morning"})
    _write_asset(tmp_path, "serviceVoronoi_weekend_afternoon", {"scenario": "weekend_afternoon"})
    monkeypatch.setenv("CHARGELINK_ASSET_ROOT", str(tmp_path))

    # 1) 不传 scenario 参数 -> 自动采用默认情景 weekday_morning
    resp_default = client.get("/api/service-voronoi")
    assert resp_default.status_code == 200
    assert resp_default.headers["content-type"] == "application/json; charset=utf-8"
    assert resp_default.json()["scenario"] == "weekday_morning"

    # 2) 传合法情景参数 -> 精准命中周末下午数据
    resp_weekend = client.get("/api/service-voronoi", params={"scenario": "weekend_afternoon"})
    assert resp_weekend.status_code == 200
    assert resp_weekend.json()["scenario"] == "weekend_afternoon"

    # 3) 传非法路径穿越参数 -> 不报错也不越权，安全回退到默认情景
    resp_invalid = client.get("/api/service-voronoi", params={"scenario": "../../etc/passwd"})
    assert resp_invalid.status_code == 200
    assert resp_invalid.json()["scenario"] == "weekday_morning"


def test_site_selection_supports_default_night_and_missing_404(tmp_path, monkeypatch):
    """验证新增选址情景接口：默认回退 weekday_night，且目标文件缺失时返回 404 + error。"""
    monkeypatch.setenv("CHARGELINK_ASSET_ROOT", str(tmp_path))

    # 空目录下直接请求应报 404，并提示缺失的白名单文件相对路径
    resp_missing = client.get("/api/site-selection")
    assert resp_missing.status_code == 404
    assert "error" in resp_missing.json()
    assert ASSET_FILES["siteSelection_weekday_night"] in resp_missing.json()["error"]

    # 写入默认情景文件后，即使传未知情景名也能安全兜底返回 200
    _write_asset(tmp_path, "siteSelection_weekday_night", {"scenario": "weekday_night"})

    resp_ok = client.get("/api/site-selection", params={"scenario": "unknown_scenario"})
    assert resp_ok.status_code == 200
    assert resp_ok.headers["content-type"] == "application/json; charset=utf-8"
    assert resp_ok.json()["scenario"] == "weekday_night"


def test_resolve_scenario_asset_key_strips_whitespace_and_rejects_unknown():
    """直接单元测试路径映射辅助函数：前后去空格、None 兜底与越权字符串拦截。"""
    assert resolve_scenario_asset_key("serviceVoronoi", " weekend_night ", "weekday_morning") == (
        "serviceVoronoi_weekend_night"
    )
    assert resolve_scenario_asset_key("siteSelection", None, "weekday_night") == (
        "siteSelection_weekday_night"
    )
    assert resolve_scenario_asset_key("siteSelection", "../secret", "weekday_night") == (
        "siteSelection_weekday_night"
    )


def test_city3d_layer_whitelist_and_cache_header(tmp_path, monkeypatch):
    """B11：验证 /api/city3d/layer 白名单读取、1 小时缓存头与未知图层 404 拦截。"""
    monkeypatch.setenv("CHARGELINK_ASSET_ROOT", str(tmp_path))

    # 未知图层或路径穿越字符一律返回 404
    bad_resp = client.get("/api/city3d/layer", params={"name": "../../etc/passwd"})
    assert bad_resp.status_code == 404
    assert "未知的 3D 图层" in bad_resp.json()["error"]

    # 写入受控 buildings 图层后应返回 200 GeoJSON + 1 小时缓存头
    _write_asset(tmp_path, "city3dBuildings", {"type": "FeatureCollection", "features": []})
    ok_resp = client.get("/api/city3d/layer", params={"name": "buildings"})
    assert ok_resp.status_code == 200
    assert ok_resp.headers["content-type"] == "application/geo+json; charset=utf-8"
    assert ok_resp.headers.get("cache-control") == "public, max-age=3600"
    assert ok_resp.json()["type"] == "FeatureCollection"


def test_city3d_glyphs_returns_empty_pbf():
    """B11：验证 /api/city3d/glyphs/ 返回 200 空 PBF 与 24 小时缓存头。"""
    resp = client.get("/api/city3d/glyphs/Noto%20Sans%20Regular/0-255.pbf")
    assert resp.status_code == 200
    assert resp.headers["content-type"] == "application/x-protobuf"
    assert resp.headers.get("cache-control") == "public, max-age=86400"
    assert resp.content == b""
