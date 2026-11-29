"""数据接口测试：覆盖魏都区边界、其余只读数据接口、情景查询参数与白名单拦截。"""
import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from backend.main import app
from backend.paths import ASSET_FILES, resolve_asset_file, resolve_scenario_asset_key

client = TestClient(app)


def _write_asset(root: Path, asset_key: str, payload: dict) -> None:
    target = root / ASSET_FILES[asset_key]
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")


def test_boundary_returns_geojson_when_file_exists(tmp_path, monkeypatch):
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
    monkeypatch.setenv("CHARGELINK_ASSET_ROOT", str(tmp_path))

    response = client.get("/api/boundary")

    assert response.status_code == 404
    assert response.headers["content-type"].startswith("application/json")
    payload = response.json()
    assert "error" in payload
    assert ASSET_FILES["boundary"] in payload["error"]


def test_boundary_returns_500_when_read_fails(tmp_path, monkeypatch):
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
    monkeypatch.setenv("CHARGELINK_ASSET_ROOT", str(tmp_path))

    assert resolve_asset_file("not_in_whitelist") is None
    assert resolve_asset_file("../etc/passwd") is None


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
    sample = {"type": "FeatureCollection", "features": []} if "geo+json" in expected_content_type else {"stations": {}}
    _write_asset(tmp_path, asset_key, sample)
    monkeypatch.setenv("CHARGELINK_ASSET_ROOT", str(tmp_path))

    response = client.get(route)

    assert response.status_code == 200
    assert response.headers["content-type"] == expected_content_type
    assert response.json() == sample


def test_service_voronoi_supports_valid_scenario_and_safe_fallback(tmp_path, monkeypatch):
    _write_asset(tmp_path, "serviceVoronoi_weekday_morning", {"scenario": "weekday_morning"})
    _write_asset(tmp_path, "serviceVoronoi_weekend_afternoon", {"scenario": "weekend_afternoon"})
    monkeypatch.setenv("CHARGELINK_ASSET_ROOT", str(tmp_path))

    resp_default = client.get("/api/service-voronoi")
    assert resp_default.status_code == 200
    assert resp_default.headers["content-type"] == "application/json; charset=utf-8"
    assert resp_default.json()["scenario"] == "weekday_morning"

    resp_weekend = client.get("/api/service-voronoi", params={"scenario": "weekend_afternoon"})
    assert resp_weekend.status_code == 200
    assert resp_weekend.json()["scenario"] == "weekend_afternoon"

    resp_invalid = client.get("/api/service-voronoi", params={"scenario": "../../etc/passwd"})
    assert resp_invalid.status_code == 200
    assert resp_invalid.json()["scenario"] == "weekday_morning"


def test_site_selection_supports_default_night_and_missing_404(tmp_path, monkeypatch):
    monkeypatch.setenv("CHARGELINK_ASSET_ROOT", str(tmp_path))

    resp_missing = client.get("/api/site-selection")
    assert resp_missing.status_code == 404
    assert "error" in resp_missing.json()
    assert ASSET_FILES["siteSelection_weekday_night"] in resp_missing.json()["error"]

    _write_asset(tmp_path, "siteSelection_weekday_night", {"scenario": "weekday_night"})

    resp_ok = client.get("/api/site-selection", params={"scenario": "unknown_scenario"})
    assert resp_ok.status_code == 200
    assert resp_ok.headers["content-type"] == "application/json; charset=utf-8"
    assert resp_ok.json()["scenario"] == "weekday_night"


def test_resolve_scenario_asset_key_strips_whitespace_and_rejects_unknown():
    assert resolve_scenario_asset_key("serviceVoronoi", " weekend_night ", "weekday_morning") == (
        "serviceVoronoi_weekend_night"
    )
    assert resolve_scenario_asset_key("siteSelection", None, "weekday_night") == (
        "siteSelection_weekday_night"
    )
    assert resolve_scenario_asset_key("siteSelection", "../secret", "weekday_night") == (
        "siteSelection_weekday_night"
    )
