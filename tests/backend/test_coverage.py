"""B4 需求覆盖率测试：分别验证纯计算函数（backend/coverage.py）与 HTTP 接口校验（POST /api/coverage）。"""
import pytest
from fastapi.testclient import TestClient

from backend.planning.coverage import GridCoverageInput, calculate_demand_coverage
from backend.main import app

client = TestClient(app)


def test_hand_calculated_example_matches_exact_numbers():
    """手算 4 格教学样例核对：同时验证 10 分钟基线与放宽到 15 分钟后的变化。

    样本设计：
    - G1: 需求 60，耗时 6.0 分  -> 10 分钟内已覆盖
    - G2: 需求 40，耗时 12.5 分 -> 10 分钟未覆盖；放宽到 15 分钟后变成已覆盖
    - G3: 需求 20，不可达(None) -> 无论阈值怎么放宽都未覆盖，但仍计入有效分母
    - G4: 需求缺失(None)，5.0分 -> 不进入分母，单列在 missing_demand_grid_ids
    """
    grids = [
        GridCoverageInput(grid_id="G1", demand=60, travel_minutes=6.0),
        GridCoverageInput(grid_id="G2", demand=40, travel_minutes=12.5),
        GridCoverageInput(grid_id="G3", demand=20, travel_minutes=None),
        GridCoverageInput(grid_id="G4", demand=None, travel_minutes=5.0),
    ]

    # 10 分钟情景：有效总需求 = 60 + 40 + 20 = 120，已覆盖 = 60，覆盖率 = 60 / 120 = 0.5
    result_10 = calculate_demand_coverage(grids, threshold_minutes=10.0)
    assert result_10["total_valid_demand"] == 120.0
    assert result_10["covered_demand"] == 60.0
    assert result_10["uncovered_demand"] == 60.0
    assert result_10["coverage_rate"] == 0.5
    assert result_10["covered_grid_ids"] == ["G1"]
    assert result_10["uncovered_grid_ids"] == ["G2", "G3"]
    assert result_10["unreachable_grid_ids"] == ["G3"]
    assert result_10["missing_demand_grid_ids"] == ["G4"]

    # 15 分钟情景：G2 达标，已覆盖 = 60 + 40 = 100，覆盖率 = 100 / 120 ≈ 0.833333
    result_15 = calculate_demand_coverage(grids, threshold_minutes=15.0)
    assert result_15["covered_demand"] == 100.0
    assert result_15["uncovered_demand"] == 20.0
    assert result_15["coverage_rate"] == round(100 / 120, 6)
    assert result_15["covered_grid_ids"] == ["G1", "G2"]
    assert result_15["uncovered_grid_ids"] == ["G3"]


def test_zero_denominator_returns_none_not_misleading_percentage():
    """边界保护：有效需求总和为 0 时必须返回 coverage_rate=None，防止除以 0 或误报 0%/100%。"""
    grids = [
        GridCoverageInput(grid_id="Z1", demand=0, travel_minutes=4.0),
        GridCoverageInput(grid_id="Z2", demand=None, travel_minutes=3.0),
    ]

    result = calculate_demand_coverage(grids, threshold_minutes=10.0)
    assert result["total_valid_demand"] == 0.0
    assert result["coverage_rate"] is None
    assert result["covered_grid_ids"] == ["Z1"]
    assert result["missing_demand_grid_ids"] == ["Z2"]


def test_post_coverage_api_returns_200_json():
    """接口冒烟：发送合法 JSON 请求体到 POST /api/coverage，核对 HTTP 200 与返回字段。"""
    body = {
        "threshold_minutes": 10,
        "grids": [
            {"grid_id": "G1", "demand": 60, "travel_minutes": 6.0},
            {"grid_id": "G2", "demand": 40, "travel_minutes": 12.5},
            {"grid_id": "G3", "demand": 20, "travel_minutes": None},
            {"grid_id": "G4", "demand": None, "travel_minutes": 5.0},
        ],
    }

    response = client.post("/api/coverage", json=body)

    assert response.status_code == 200
    data = response.json()
    assert data["total_valid_demand"] == 120.0
    assert data["covered_demand"] == 60.0
    assert data["coverage_rate"] == 0.5
    assert data["missing_demand_grid_ids"] == ["G4"]


def test_coverage_api_rejects_get_method():
    """方法约束：只允许 POST 提交计算体，发 GET 时返回 405 Method Not Allowed。"""
    response = client.get("/api/coverage")
    assert response.status_code == 405


# 批量验证 5 种典型非法请求体（阈值<=0、负需求、负耗时、缺少必填 grids），均应被 Pydantic 拦下返 422
@pytest.mark.parametrize(
    "invalid_body",
    [
        {"threshold_minutes": 0, "grids": []},
        {"threshold_minutes": -5, "grids": []},
        {"threshold_minutes": 10, "grids": [{"grid_id": "G1", "demand": -1, "travel_minutes": 5}]},
        {"threshold_minutes": 10, "grids": [{"grid_id": "G1", "demand": 10, "travel_minutes": -2}]},
        {"threshold_minutes": 10},
    ],
)
def test_post_coverage_api_rejects_invalid_payload_with_422(invalid_body):
    """入口校验：验证 Pydantic 在进入业务函数前自动拦截非法数据并返回 HTTP 422。"""
    response = client.post("/api/coverage", json=invalid_body)
    assert response.status_code == 422
