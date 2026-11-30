"""B1 健康检查接口测试。

使用 FastAPI 自带的 TestClient 在进程内模拟 HTTP 请求，无需提前启动 uvicorn 端口，
单次运行只需零点几秒。
"""
from fastapi.testclient import TestClient

from backend.main import app

# 创建内存测试客户端，直接对接 FastAPI 应用实例
client = TestClient(app)


def test_health_returns_ok_json():
    """验证正常 GET 请求返回 200、JSON 响应头与约定字段。"""
    response = client.get("/api/health")

    assert response.status_code == 200
    assert response.headers["content-type"].startswith("application/json")
    assert response.json() == {"status": "ok", "service": "chargelink-backend"}


def test_health_rejects_post():
    """验证未注册的 HTTP 方法（POST）会被 FastAPI 自动拦截返回 405，不静默放行。"""
    response = client.post("/api/health")

    assert response.status_code == 405


def test_unknown_api_returns_404():
    """验证访问不存在的路由时返回标准 404。"""
    response = client.get("/api/not-exist")

    assert response.status_code == 404
