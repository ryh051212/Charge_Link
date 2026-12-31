"""高德实时交通态势接口与 3 分钟缓存回归测试。"""
import httpx
import pytest
from fastapi.testclient import TestClient

from backend.main import app
import backend.geodata.traffic_live as traffic_live

client = TestClient(app)


def test_live_traffic_without_web_key_honestly_reports_tile_only(monkeypatch):
    monkeypatch.delenv("AMAP_WEB_SERVICE_KEY", raising=False)
    traffic_live.clear_live_traffic_cache()

    resp = client.get("/api/traffic/live", params={"region": "weidu"})
    assert resp.status_code == 200
    data = resp.json()
    assert data["ok"] is True
    assert data["configured"] is False
    assert data["source"] == "amap_tile_only"
    assert data["expedite_pct"] is None
    assert data["refresh_interval_sec"] == 180


def test_live_traffic_parses_amap_response_and_caches(monkeypatch):
    monkeypatch.setenv("AMAP_WEB_SERVICE_KEY", "test-key-123")
    traffic_live.clear_live_traffic_cache()
    calls = {"count": 0}

    class _FakeResp:
        def raise_for_status(self):
            return None

        def json(self):
            return {
                "status": "1",
                "info": "OK",
                "trafficinfo": {
                    "description": "魏都区主干道整体畅通",
                    "evaluation": {
                        "status": "1",
                        "expedite": "86.50%",
                        "congested": "10.20%",
                        "blocked": "3.30%",
                    },
                },
            }

    class _FakeClient:
        def __init__(self, **_kw):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *_a):
            return False

        def get(self, url, params=None):
            calls["count"] += 1
            assert "rectangle" in (params or {})
            return _FakeResp()

    monkeypatch.setattr(traffic_live.httpx, "Client", _FakeClient)

    r1 = client.get("/api/traffic/live", params={"region": "weidu"})
    assert r1.status_code == 200
    d1 = r1.json()
    assert d1["ok"] is True
    assert d1["configured"] is True
    assert d1["status_label"] == "畅通"
    assert d1["expedite_pct"] == 86.5
    assert d1["congested_pct"] == 10.2
    assert d1["blocked_pct"] == 3.3
    assert d1["cached"] is False
    assert calls["count"] == 1

    # 第二次在 180 秒内命中缓存，不重复请求高德上游
    r2 = client.get("/api/traffic/live", params={"region": "weidu"})
    assert r2.status_code == 200
    assert r2.json()["cached"] is True
    assert calls["count"] == 1


@pytest.fixture
def amap(monkeypatch):
    monkeypatch.setenv("AMAP_WEB_SERVICE_KEY", "test-key")
    traffic_live.clear_live_traffic_cache()
    calls = []
    responses = {}

    def fake_get(self, url, params):
        calls.append((url, params))
        if url == traffic_live.AMAP_TRAFFIC_RECTANGLE_URL:
            data = responses.get("rectangle", {"status": "0", "infocode": "20003", "info": "UNKNOWN_ERROR"})
        else:
            assert url == "https://restapi.amap.com/v5/direction/driving"
            assert params["strategy"] == "32"
            assert params["show_fields"] == "cost,tmcs"
            data = responses.get(params["origin"], {"status": "0"})
        if isinstance(data, Exception):
            raise data
        return httpx.Response(200, json=data, request=httpx.Request("GET", url))

    monkeypatch.setattr(httpx.Client, "get", fake_get)
    yield calls, responses
    traffic_live.clear_live_traffic_cache()


def _route(distance, duration, *segments):
    path = {
        "distance": distance,
        "cost": {"duration": duration},
        "steps": [{"tmcs": [{"tmc_status": status, "tmc_distance": meters}]} for status, meters in segments],
    }
    return {"status": "1", "route": {"paths": [path]}}


def test_rectangle_20003_falls_back_to_weighted_tmcs_and_caches(amap):
    calls, responses = amap
    a, b, c, d = [origin for origin, _ in traffic_live._WEIDU_CORRIDORS]
    responses[a] = _route("2000", "100", ("畅通", "1200"), ("未知", "800"))
    responses[b] = _route("600", "120", ("缓行", "600"))
    responses[c] = _route("150", "30", ("拥堵", "150"))
    responses[d] = _route("50", "30", ("严重拥堵", "50"))
    # 备选路径不能重复计入首条路径的里程和耗时。
    responses[a]["route"]["paths"].append(responses[b]["route"]["paths"][0])

    result = traffic_live.get_live_traffic_status("weidu")
    assert result["ok"] and result["configured"] and not result["cached"]
    assert result["source"] == "amap_web_api"
    assert result["probe_mode"] == "amap_v5_driving_tmcs"
    assert result["status_label"] == "畅通"
    assert result["corridor_count"] == 4
    assert result["sample_km"] == 2.0
    assert result["avg_speed_kmh"] == 36.0
    assert result["expedite_pct"] == 60.0
    assert result["congested_pct"] == 30.0
    assert result["blocked_pct"] == 10.0
    assert result["refresh_interval_sec"] == 180
    assert traffic_live.get_live_traffic_status("weidu")["cached"]
    assert len(calls) == 5
    assert {(params["origin"], params["destination"]) for _, params in calls[1:]} == set(traffic_live._WEIDU_CORRIDORS)

    assert not traffic_live.get_live_traffic_status("weidu", force_refresh=True)["cached"]
    assert len(calls) == 9
    traffic_live.clear_live_traffic_cache()
    traffic_live.get_live_traffic_status("weidu")
    assert len(calls) == 14
    assert calls[9][0] == traffic_live.AMAP_TRAFFIC_RECTANGLE_URL


def test_partial_corridors_exclude_unknown_and_preserve_missing_speed(amap):
    _, responses = amap
    responses["rectangle"] = {"status": "1", "trafficinfo": {"evaluation": {}}}
    a, b, c, d = [origin for origin, _ in traffic_live._WEIDU_CORRIDORS]
    responses[a] = _route("300", None, ("畅通", "100"), ("缓行", "100"), ("拥堵", "100"))
    responses[b] = _route("200", "10", ("未知", "200"))
    responses[c] = httpx.ReadTimeout("timeout")
    responses[d] = {"status": "1", "route": {"paths": []}}
    result = traffic_live.get_live_traffic_status("weidu")
    assert result["ok"] and result["corridor_count"] == 1
    assert result["avg_speed_kmh"] is None
    assert "km/h" not in result["description"]
    assert (result["expedite_pct"], result["congested_pct"], result["blocked_pct"]) == (33.4, 33.3, 33.3)


def test_unavailable_corridors_return_null_and_can_retry(amap):
    calls, responses = amap
    responses["rectangle"] = httpx.ConnectError("test-key")
    origin = traffic_live._WEIDU_CORRIDORS[0][0]
    responses[origin] = _route("500", "30", ("未知", "500"), ("畅通", "0"))
    result = traffic_live.get_live_traffic_status("weidu")
    assert len(calls) == 5
    assert result["ok"] is False and result["configured"] is True
    assert result["error"] and "test-key" not in result["error"]
    for key in ("expedite_pct", "congested_pct", "blocked_pct", "status_code", "status_label"):
        assert result[key] is None

    responses[origin] = _route("500", "100", ("严重拥堵", "500"))
    retry = traffic_live.get_live_traffic_status("weidu")
    assert retry["ok"] and not retry["cached"]
    assert retry["status_code"] == "4"
    assert retry["expedite_pct"] == 0 and retry["blocked_pct"] == 100


def test_other_region_uses_four_corridors_around_gcj_center(amap, monkeypatch):
    calls, _ = amap
    monkeypatch.setattr(traffic_live, "_resolve_region_center", lambda region: (region, "其他区", (116.4, 39.9)))
    traffic_live.get_live_traffic_status("other")
    lng, lat = traffic_live._wgs84_to_gcj02(116.4, 39.9)
    assert len(calls) == 5
    assert len({params["origin"] for _, params in calls[1:]}) == 4
    for _, params in calls[1:]:
        x1, y1 = map(float, params["origin"].split(","))
        x2, y2 = map(float, params["destination"].split(","))
        assert (x1 + x2) / 2 == pytest.approx(lng, abs=1e-6)
        assert (y1 + y2) / 2 == pytest.approx(lat, abs=1e-6)
