"""B5 新增选址贪心测试：验证手算样例、并集去重、确定性并列、提前停止与 HTTP 422 校验。"""
import pytest
from fastapi.testclient import TestClient

from backend.main import app
from backend.siting import (
    SitingCandidateInput,
    SitingGridInput,
    solve_greedy_max_coverage,
)

client = TestClient(app)


def test_hand_calculated_3_grids_2_candidates_stops_early_when_no_gain():
    # 手算教学样例（3 网格 2 候选，10 分钟阈值，预算 2 站）：
    # G1(50, 基线15分未覆盖)、G2(30, 基线12分未覆盖)、G3(20, 基线8分已覆盖)
    # C1 可覆盖 G1/G2/G3 -> 新增 G1+G2 = 80（G3 已覆盖不重复算）
    # C2 可覆盖 G2/G3    -> 新增 G2 = 30
    # 第 1 轮选 C1 后全区已 100% 覆盖；第 2 轮 C2 增益掉为 0 -> 提前停止，只建 1 站
    grids = [
        SitingGridInput(grid_id="G1", demand=50, baseline_travel_minutes=15.0),
        SitingGridInput(grid_id="G2", demand=30, baseline_travel_minutes=12.0),
        SitingGridInput(grid_id="G3", demand=20, baseline_travel_minutes=8.0),
    ]
    candidates = [
        SitingCandidateInput(candidate_id="C1", travel_minutes_by_grid={"G1": 6.0, "G2": 9.0, "G3": 7.0}),
        SitingCandidateInput(candidate_id="C2", travel_minutes_by_grid={"G2": 5.0, "G3": 4.0}),
    ]

    result = solve_greedy_max_coverage(grids, candidates, max_stations=2, threshold_minutes=10.0)

    assert result["total_valid_demand"] == 100.0
    assert result["baseline_covered_demand"] == 20.0
    assert result["baseline_coverage_rate"] == 0.2
    assert result["final_covered_demand"] == 100.0
    assert result["final_coverage_rate"] == 1.0
    assert result["added_covered_demand"] == 80.0
    assert result["selected_candidate_ids"] == ["C1"]
    assert result["stop_reason"] == "no_positive_gain"
    assert len(result["rounds"]) == 1
    assert result["rounds"][0]["newly_covered_grid_ids"] == ["G1", "G2"]


def test_second_round_marginal_gain_deduplicates_overlap():
    # G1(50)、G2(30)、G3(40) 均未被既有站覆盖（总需求 120）
    # 第 1 轮：C1 覆盖 G1+G2=80，C2 覆盖 G2+G3=70 -> 选 C1
    # 第 2 轮：G2 已被 C1 覆盖，所以 C2 的边际增益从 70 降为 40（只剩 G3），绝不把 G2 重复算两次
    grids = [
        SitingGridInput(grid_id="G1", demand=50, baseline_travel_minutes=None),
        SitingGridInput(grid_id="G2", demand=30, baseline_travel_minutes=18.0),
        SitingGridInput(grid_id="G3", demand=40, baseline_travel_minutes=20.0),
    ]
    candidates = [
        SitingCandidateInput(candidate_id="C1", travel_minutes_by_grid={"G1": 5.0, "G2": 8.0}),
        SitingCandidateInput(candidate_id="C2", travel_minutes_by_grid={"G2": 7.0, "G3": 6.0}),
    ]

    result = solve_greedy_max_coverage(grids, candidates, max_stations=2, threshold_minutes=10.0)

    assert result["selected_candidate_ids"] == ["C1", "C2"]
    assert result["stop_reason"] == "budget_reached"
    assert result["added_covered_demand"] == 120.0
    assert result["rounds"][0]["marginal_gain"] == 80.0
    assert result["rounds"][1]["marginal_gain"] == 40.0
    assert result["rounds"][1]["newly_covered_grid_ids"] == ["G3"]


def test_deterministic_tie_breaking_by_grid_count_then_id():
    # 边际增益同为 40：C_more 覆盖 2 格(G1+G2)，C_one 覆盖 1 格(G3) -> 优先选 C_more
    grids = [
        SitingGridInput(grid_id="G1", demand=20, baseline_travel_minutes=None),
        SitingGridInput(grid_id="G2", demand=20, baseline_travel_minutes=None),
        SitingGridInput(grid_id="G3", demand=40, baseline_travel_minutes=None),
    ]
    candidates = [
        SitingCandidateInput(candidate_id="A_one", travel_minutes_by_grid={"G3": 5.0}),
        SitingCandidateInput(candidate_id="B_more", travel_minutes_by_grid={"G1": 5.0, "G2": 5.0}),
    ]
    res1 = solve_greedy_max_coverage(grids, candidates, max_stations=1, threshold_minutes=10.0)
    assert res1["selected_candidate_ids"] == ["B_more"]

    # 增益和新增格数都完全相同时：按 candidate_id 字典序升序选 A
    same_grids = [
        SitingGridInput(grid_id="G1", demand=30, baseline_travel_minutes=None),
        SitingGridInput(grid_id="G2", demand=30, baseline_travel_minutes=None),
    ]
    same_cands = [
        SitingCandidateInput(candidate_id="B", travel_minutes_by_grid={"G2": 5.0}),
        SitingCandidateInput(candidate_id="A", travel_minutes_by_grid={"G1": 5.0}),
    ]
    res2 = solve_greedy_max_coverage(same_grids, same_cands, max_stations=1, threshold_minutes=10.0)
    assert res2["selected_candidate_ids"] == ["A"]


def test_post_greedy_siting_api_returns_200():
    body = {
        "threshold_minutes": 10,
        "max_stations": 2,
        "grids": [
            {"grid_id": "G1", "demand": 50, "baseline_travel_minutes": 15.0},
            {"grid_id": "G2", "demand": 30, "baseline_travel_minutes": 12.0},
            {"grid_id": "G3", "demand": 20, "baseline_travel_minutes": 8.0},
        ],
        "candidates": [
            {"candidate_id": "C1", "travel_minutes_by_grid": {"G1": 6.0, "G2": 9.0, "G3": 7.0}},
            {"candidate_id": "C2", "travel_minutes_by_grid": {"G2": 5.0, "G3": 4.0}},
        ],
    }

    response = client.post("/api/siting/greedy", json=body)

    assert response.status_code == 200
    data = response.json()
    assert data["method"] == "greedy_max_coverage_approx"
    assert data["selected_candidate_ids"] == ["C1"]
    assert data["stop_reason"] == "no_positive_gain"
    assert data["baseline_coverage_rate"] == 0.2
    assert data["final_coverage_rate"] == 1.0


def test_greedy_siting_api_rejects_get_and_invalid_payload():
    assert client.get("/api/siting/greedy").status_code == 405

    invalid_cases = [
        {"max_stations": 0, "grids": [], "candidates": []},
        {"max_stations": 25, "grids": [], "candidates": []},
        {"threshold_minutes": -1, "grids": [], "candidates": []},
        {
            "grids": [{"grid_id": "G1", "demand": 10}],
            "candidates": [{"candidate_id": "C1", "travel_minutes_by_grid": {"G1": -2.0}}],
        },
    ]
    for bad in invalid_cases:
        assert client.post("/api/siting/greedy", json=bad).status_code == 422
