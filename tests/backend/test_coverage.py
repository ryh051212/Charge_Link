"""B4 需求覆盖率测试：分别验证 backend/coverage.py 纯计算逻辑与 POST /api/coverage 接口校验。"""
import pytest
from fastapi.testclient import TestClient

from backend.coverage import GridCoverageInput, calculate_demand_coverage
from backend.main import app

client = TestClient(app)


def test_hand_calculated_example_matches_exact_numbers():
    # 手算教学样例（3 个有效网格 + 1 个需求缺失网格）：
    # G1: 需求 60，6.0 分 <= 10 -> 已覆盖
    # G2: 需求 40，12.5 分 > 10 -> 未覆盖
    # G3: 需求 20，不可达(None) -> 未覆盖（仍计入有效分母）
    # G4: 需求缺失(None)，5.0 分 -> 不计入分母，单独列出
    grids = [
        GridCoverageInput(grid_id="G1", demand=60, travel_minutes=6.0),
        GridCoverageInput(grid_id="G2", demand=40, travel_minutes=12.5),
        GridCoverageInput(grid_id="G3", demand=20, travel_minutes=None),
        GridCoverageInput(grid_id="G4", demand=None, travel_minutes=5.0),
    ]

    result_10 = calculate_demand_coverage(grids, threshold_minutes=10.0)
    assert result_10["total_valid_demand"] == 120.0
    assert result_10["covered_demand"] == 60.0
    assert result_10["uncovered_demand"] == 60.0
    assert result_10["coverage_rate"] == 0.5
    assert result_10["covered_grid_ids"] == ["G1"]
    assert result_10["uncovered_grid_ids"] == ["G2", "G3"]
    assert result_10["unreachable_grid_ids"] == ["G3"]
    assert result_10["missing_demand_grid_ids"] == ["G4"]

    # 放宽阈值至 15 分钟：G2 变成已覆盖，不可达的 G3 仍未覆盖 -> (60 + 40) / 120
    result_15 = calculate_demand_coverage(grids, threshold_minutes=15.0)
    assert result_15["covered_demand"] == 100.0
    assert result_15["uncovered_demand"] == 20.0
    assert result_15["coverage_rate"] == round(100 / 120, 6)
    assert result_15["covered_grid_ids"] == ["G1", "G2"]
    assert result_15["uncovered_grid_ids"] == ["G3"]


def test_zero_denominator_returns_none_not_misleading_percentage():
    # 已知需求全为 0 或全缺失：分母为 0 时 coverage_rate 必须是 None（不适用）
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
    response = client.get("/api/coverage")
    assert response.status_code == 405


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
    # Pydantic 校验失败时，FastAPI 自动在入口拦截并返回 HTTP 422
    response = client.post("/api/coverage", json=invalid_body)
    assert response.status_code == 422
