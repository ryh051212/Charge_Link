"""CL-RFC-15 阶段 D1：后端 ENABLE_OPS_COLLAB 运维/建站路由开关测试。"""
import pytest
from fastapi.testclient import TestClient

from backend import main as main_module

OPS_ROUTE_PATHS = (
    "/api/v1/health",
    "/api/error-reports/unread-count",
    "/api/v1/site-suggestions",
)
CORE_ROUTE_PATHS = (
    "/api/regions",
    "/api/health",
    "/api/check-auth",
)


def registered_paths(app):
    """从 OpenAPI 路径表收集已注册路由，用于判断可选路由是否已挂载。"""
    return set(app.openapi()["paths"].keys())


def test_ops_collab_enabled_by_default(monkeypatch):
    """未配置 ENABLE_OPS_COLLAB 时默认开启运维协同路由。"""
    monkeypatch.delenv("ENABLE_OPS_COLLAB", raising=False)
    assert main_module.is_ops_collab_enabled() is True
    app = main_module.create_app()
    assert app.state.ops_collab_enabled is True
    paths = registered_paths(app)
    for path in OPS_ROUTE_PATHS:
        assert path in paths


@pytest.mark.parametrize("value", ["0", "false", "FALSE", "no", "off", " False "])
def test_ops_collab_disabled_values(monkeypatch, value):
    """0 / false / no / off（忽略大小写与空白）均视为关闭。"""
    monkeypatch.setenv("ENABLE_OPS_COLLAB", value)
    assert main_module.is_ops_collab_enabled() is False


@pytest.mark.parametrize("value", ["1", "true", "yes", "on", "anything"])
def test_ops_collab_enabled_values(monkeypatch, value):
    """除关闭取值外其余配置保持开启，向后兼容。"""
    monkeypatch.setenv("ENABLE_OPS_COLLAB", value)
    assert main_module.is_ops_collab_enabled() is True


def test_default_app_mounts_ops_and_core_routes(monkeypatch):
    """默认开启时挂载运维/建站路由，同时保留核心规划路由。"""
    monkeypatch.delenv("ENABLE_OPS_COLLAB", raising=False)
    app = main_module.create_app(enable_ops_collab=True)
    paths = registered_paths(app)
    for path in OPS_ROUTE_PATHS + CORE_ROUTE_PATHS:
        assert path in paths

    with TestClient(app) as client:
        for path in OPS_ROUTE_PATHS:
            assert client.get(path).status_code != 404
        assert client.get("/api/regions").status_code != 404


def test_disabled_app_skips_ops_routes_but_keeps_core_routes(monkeypatch):
    """关闭时跳过运维/建站路由并返回 404，核心规划路由仍正常注册且生命周期不报错。"""
    app = main_module.create_app(enable_ops_collab=False)
    assert app.state.ops_collab_enabled is False
    paths = registered_paths(app)
    for path in OPS_ROUTE_PATHS:
        assert path not in paths
    for path in CORE_ROUTE_PATHS:
        assert path in paths

    with TestClient(app) as client:
        for path in OPS_ROUTE_PATHS:
            assert client.get(path).status_code == 404
        assert client.get("/api/regions").status_code != 404


def test_env_disable_flows_into_create_app(monkeypatch):
    """ENABLE_OPS_COLLAB=false 经环境变量传入 create_app() 时同样不挂载运维路由。"""
    monkeypatch.setenv("ENABLE_OPS_COLLAB", "false")
    app = main_module.create_app()
    assert app.state.ops_collab_enabled is False
    paths = registered_paths(app)
    for path in OPS_ROUTE_PATHS:
        assert path not in paths
    assert "/api/regions" in paths
