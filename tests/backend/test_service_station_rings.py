"""服务分析单站 3/6/9 分钟有向路网等时圈与周边站车程接口回归测试。"""
from fastapi.testclient import TestClient

from backend.main import app


client = TestClient(app)


def test_service_station_rings_validation_errors():
    r_bad_scenario = client.get(
        "/api/service/station-rings",
        params={"station_id": "amap:B0LRJ4GMGV", "scenario": "invalid_slot", "region": "weidu"},
    )
    assert r_bad_scenario.status_code == 400

    r_bad_region = client.get(
        "/api/service/station-rings",
        params={"station_id": "amap:B0LRJ4GMGV", "scenario": "weekday_morning", "region": "unknown_city"},
    )
    assert r_bad_region.status_code == 400

    r_missing_id = client.get("/api/service/station-rings", params={"scenario": "weekday_morning"})
    assert r_missing_id.status_code == 422


def test_service_station_rings_returns_3_6_9_road_network_rings():
    resp = client.get(
        "/api/service/station-rings",
        params={"station_id": "amap:B0LRJ4GMGV", "scenario": "weekday_morning", "region": "weidu"},
    )
    assert resp.status_code == 200
    data = resp.json()
    assert data["stationId"] == "amap:B0LRJ4GMGV"
    assert data["direction"] == "from_station"
    assert data["source"] == "road_network"
    assert data["thresholds"] == [3, 6, 9]
    assert set(data["rings"].keys()) == {"3", "6", "9"}
    assert all(data["rings"][k] is not None for k in ("3", "6", "9"))
    assert len(data["stations"]) >= 1
    assert data["stations"][0]["stationId"] == "amap:B0LRJ4GMGV"
    assert data["stations"][0]["driveMinutes"] == 0
