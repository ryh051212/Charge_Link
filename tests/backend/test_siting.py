"""B5 新增选址贪心测试：验证手算样例、并集去重、确定性并列、提前停止与 HTTP 422 校验。"""
from fastapi.testclient import TestClient

from backend.main import app
from backend.siting import (
    SitingCandidateInput,
    SitingGridInput,
    solve_greedy_max_coverage,
)

client = TestClient(app)


def test_hand_calculated_3_grids_2_candidates_stops_early_when_no_gain():
    """手算 3 格 2 候选样例：验证既有站覆盖不重复记功，且无正增益时提前停止。

    - 基线：G1(50 未覆盖)、G2(30 未覆盖)、G3(20 已被既有站覆盖) -> 基线覆盖率 20/100 = 0.2
    - 第 1 轮：C1 新增 G1+G2=80（G3 不重复算），C2 新增 G2=30 -> 选 C1，覆盖率达 1.0
    - 第 2 轮：C2 剩余边际增益为 0 -> 即使预算有 2 站也触发 no_positive_gain 提前停止，只建 1 站
    """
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
    """多轮并集去重测试：确认第 2 轮会自动扣掉第 1 轮已覆盖的重叠网格 G2。

    - 第 1 轮：C1 覆盖 G1+G2=80，C2 覆盖 G2+G3=70 -> 选 C1
    - 第 2 轮：G2 已被 C1 吃掉，C2 的边际增益必须从 70 降到 40（仅剩 G3），总新增需求为 120 而非 150
    """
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
    """确定性并列测试：防止同分时依赖输入顺序或随机结果，确保任意次复算一致。"""
    # 场景 1：边际增益同为 40，B_more 覆盖 2 格(G1+G2)，A_one 覆盖 1 格(G3) -> 新增格数多者胜出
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

    # 场景 2：增益与新增格数均完全相同（各 30 需求、1 格）-> 按 candidate_id 字典序升序选 A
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
    """接口冒烟：验证 POST /api/siting/greedy 正常返回 200 与约定的近似方法标记。"""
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
    """边界与校验测试：GET 应返 405，预算越界、负阈值与字典内负耗时均应被 Pydantic 拦下返 422。"""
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
