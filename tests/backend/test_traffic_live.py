"""高德实时交通态势接口与 3 分钟缓存回归测试。"""
from fastapi.testclient import TestClient

from backend.main import app
import backend.traffic_live as traffic_live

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
