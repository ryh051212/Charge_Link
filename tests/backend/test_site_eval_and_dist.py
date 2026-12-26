"""B13 选址实时评估与 FastAPI 托管 frontend/dist 生产静态资源测试。"""
from fastapi.testclient import TestClient

from backend import main as main_module
from backend.routers import siting as siting_router
from backend.site_eval import SiteEvaluationError

client = TestClient(main_module.app)


def test_evaluate_site_selection_point_forwards_params_and_handles_error(monkeypatch):
    """验证 /api/site-selection/evaluate-point 参数解析、透传与 400/422 语义。"""
    captured = {}

    def _fake_eval(params):
        captured.update(params)
        return {
            "feasible": True,
            "coordinates": [params["lng"], params["lat"]],
            "checks": [],
        }

    monkeypatch.setattr(siting_router, "evaluate_site_point", _fake_eval)

    ok = client.get(
        "/api/site-selection/evaluate-point",
        params={
            "lng": 113.826,
            "lat": 34.028,
            "scenario": "weekday_night",
            "radiusM": 1200,
            "pinExact": "1",
            "tier": "super",
            "gunCount": 16,
            "gunPowerKw": 240,
        },
    )
    assert ok.status_code == 200
    assert ok.json()["feasible"] is True
    assert captured["scenarioKey"] == "weekday_night"
    assert captured["pinExact"] is True
    assert captured["stationConfig"] == {"tier": "super", "gunCount": 16, "gunPowerKw": 240.0}

    def _fail_eval(_params):
        raise SiteEvaluationError("测试点位超出研究区")

    monkeypatch.setattr(siting_router, "evaluate_site_point", _fail_eval)
    err = client.get("/api/site-selection/evaluate-point", params={"lng": 113.826, "lat": 34.028})
    assert err.status_code == 400
    assert "超出研究区" in err.json()["error"]

    invalid = client.get("/api/site-selection/evaluate-point", params={"lng": 500, "lat": 34.028})
    assert invalid.status_code == 422


def test_dist_static_hosting_and_api_404_isolation(tmp_path, monkeypatch):
    """验证生产首页托管与未命中 /api/* 不会被 SPA 兜底吞成 index.html。"""
    fake_dist = tmp_path / "dist"
    fake_dist.mkdir()
    (fake_dist / "index.html").write_text("<html><body>ChargeLink Dist</body></html>", encoding="utf-8")

    monkeypatch.setattr(main_module, "FRONTEND_DIST_DIR", fake_dist)

    home = client.get("/")
    assert home.status_code == 200
    assert "ChargeLink Dist" in home.text

    spa_fallback = client.get("/planning/sites")
    assert spa_fallback.status_code == 200
    assert "ChargeLink Dist" in spa_fallback.text

    api_missing = client.get("/api/not-exists")
    assert api_missing.status_code == 404
    assert "接口不存在" in api_missing.json()["error"]

    # 缺失的 /assets/*.js 与静态扩展名必须返回 404（禁止回退成 200 text/html）
    missing_chunk = client.get("/assets/stale-chunk-abc123.js")
    assert missing_chunk.status_code == 404
    assert "text/html" not in missing_chunk.headers.get("content-type", "")
    assert "静态资源不存在" in missing_chunk.json()["error"]

    missing_css = client.get("/missing-style.css")
    assert missing_css.status_code == 404
    assert "text/html" not in missing_css.headers.get("content-type", "")
