"""B1 / B16 健康检查接口测试（含数据库与环境就绪探活）。"""
from fastapi.testclient import TestClient

from backend import main as main_module
from backend.routers import data as data_router

client = TestClient(main_module.app)


def test_health_returns_ok_when_db_and_assets_ready(tmp_path, monkeypatch):
    """环境与数据库均就绪时，返回 status='ok' 与完整数据库统计。"""
    monkeypatch.setenv("CHARGELINK_ASSET_ROOT", str(tmp_path))
    monkeypatch.setattr(
        data_router,
        "probe_database_health",
        lambda: {
            "connected": True,
            "postgis_ready": True,
            "postgis_version": "3.5",
            "stations_count": 247,
            "plans_count": 3,
        },
    )

    response = client.get("/api/health")
    assert response.status_code == 200
    assert response.headers["content-type"].startswith("application/json")
    body = response.json()
    assert body["status"] == "ok"
    assert body["service"] == "chargelink-backend"
    assert body["asset_root_ready"] is True
    assert body["database"]["stations_count"] == 247


def test_health_returns_degraded_when_database_unavailable(tmp_path, monkeypatch):
    """数据库未启动或未配置密码时，优雅返回 status='degraded' 与具体原因，不崩 500。"""
    monkeypatch.setenv("CHARGELINK_ASSET_ROOT", str(tmp_path))
    monkeypatch.setattr(
        data_router,
        "probe_database_health",
        lambda: {
            "connected": False,
            "postgis_ready": False,
            "postgis_version": None,
            "stations_count": 0,
            "plans_count": 0,
            "error": "未配置 DB_PASSWORD",
        },
    )

    response = client.get("/api/health")
    assert response.status_code == 200
    body = response.json()
    assert body["status"] == "degraded"
    assert body["database"]["connected"] is False
    assert "DB_PASSWORD" in body["database"]["error"]


def test_health_rejects_post():
    """验证未注册的 HTTP 方法（POST）会被 FastAPI 自动拦截返回 405，不静默放行。"""
    response = client.post("/api/health")
    assert response.status_code == 405


def test_unknown_api_returns_404():
    """验证访问不存在的路由时返回标准 404。"""
    response = client.get("/api/not-exist")
    assert response.status_code == 404
