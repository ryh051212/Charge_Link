"""B1 健康检查接口测试：用 TestClient 在进程内发请求，不需要先启动 uvicorn。"""
from fastapi.testclient import TestClient

from backend.main import app

client = TestClient(app)


def test_health_returns_ok_json():
    response = client.get("/api/health")

    assert response.status_code == 200
    assert response.headers["content-type"].startswith("application/json")
    assert response.json() == {"status": "ok", "service": "chargelink-backend"}


def test_health_rejects_post():
    # 只登记了 GET，其他方法应由 FastAPI 返回 405，而不是静默成功
    response = client.post("/api/health")

    assert response.status_code == 405


def test_unknown_api_returns_404():
    response = client.get("/api/not-exist")

    assert response.status_code == 404
