"""B5 新增选址贪心测试：验证手算样例、并集去重、确定性并列、提前停止与 HTTP 422 校验。"""
import json
from pathlib import Path

from fastapi.testclient import TestClient

from backend.main import app
from backend.planning import site_eval
from backend.routers import siting as siting_router
from backend.planning.siting import (
    SitingCandidateInput,
    SitingConstraints,
    SitingGridInput,
    compare_greedy_and_exact_siting,
    solve_greedy_max_coverage,
)

client = TestClient(app)


def test_reliable_supply_gap_keeps_demand_and_takes_best_reachable_station():
    """复算两个固定需求 100 的网格，低分站单独覆盖缺 38，另有备用站时仅缺 3.5。"""
    body = {
        "max_stations": 1,
        "grids": [
            {"grid_id": "G1", "demand": 100, "baseline_travel_minutes": 10,
             "reachable_reliability_by_station": {"B": 0.62}},
            {"grid_id": "G2", "demand": 100, "baseline_travel_minutes": 6,
             "reachable_reliability_by_station": {"A": 0.965, "B": 0.62}},
        ],
        "candidates": [
            {"candidate_id": "C1", "travel_minutes_by_grid": {"G1": 10}},
            {"candidate_id": "C2", "travel_minutes_by_grid": {"G2": 3}},
        ],
    }
    greedy = client.post("/api/siting/greedy", json=body).json()
    compared = client.post("/api/siting/optimize", json=body).json()
    for result in [greedy, compared["greedy"], compared["exact"]]:
        assert result["total_valid_demand"] == 200
        assert result["baseline_covered_demand"] == 158.5
        assert result["selected_candidate_ids"] == ["C1"]
        assert result["added_covered_demand"] == result["replacement_gain"] == 38
        assert result["blind_gain"] == 0
        assert result["remaining_uncovered_demand"] == 3.5
        assert result["remaining_uncovered_grid_ids"] == ["G2"]
        assert result["final_coverage_rate"] == 0.9825
    scores = greedy["rounds"][0]["candidate_scores"]
    assert [item["replacement_gain"] for item in scores] == [38, 3.5]


def test_blind_and_replacement_gains_obey_budget_and_do_not_overlap():
    grids = [
        SitingGridInput("blind", 25, 10.01, {"out_of_range": 1}),
        SitingGridInput("weak", 100, 2, {"low": 0.2}),
        SitingGridInput("backup", 100, 2, {"low": 0.2, "good": 1}),
        SitingGridInput("unknown", 100, 8),
        SitingGridInput("missing", None, 8, {"low": 0.2}),
        SitingGridInput("zero", 0, 8, {"low": 0.2}),
    ]
    candidates = [
        SitingCandidateInput("costly", {"blind": 7, "weak": 8}, capex_wan=10),
        SitingCandidateInput("A", {"weak": 3, "backup": 5, "unknown": 6}, capex_wan=2),
        SitingCandidateInput("B", {"weak": 9, "blind": 5, "missing": 8, "zero": 1}, capex_wan=4),
    ]
    result = compare_greedy_and_exact_siting(grids, candidates, constraints=SitingConstraints(max_budget_wan=6))
    for solution in [result["greedy"], result["exact"]]:
        assert solution["total_valid_demand"] == 325
        assert solution["baseline_covered_demand"] == 220
        assert solution["added_covered_demand"] == 105
        assert solution["blind_gain"] == 25
        assert solution["replacement_gain"] == 80
        assert solution["final_coverage_rate"] == 1
        assert solution["remaining_uncovered_grid_ids"] == []
        assert solution["missing_demand_grid_ids"] == ["missing"]
    assert result["exact"]["selected_candidate_ids"] == ["B"]
    # 让 A 额外覆盖更大盲区，从而先当选；第二轮 B 不能重复计算弱站缺口。
    grids.append(SitingGridInput("far", 50, None))
    candidates[1] = SitingCandidateInput("A", {"weak": 3, "far": 5}, capex_wan=2)
    rounds = solve_greedy_max_coverage(grids, candidates[1:])["rounds"]
    assert [(r["blind_gain"], r["replacement_gain"]) for r in rounds] == [(50, 80), (25, 0)]


def test_reliability_input_rejects_invalid_factors():
    for invalid in [0.19, 1.01, None, True, "0.8"]:
        grid = {"grid_id": "G", "demand": 10, "baseline_travel_minutes": 8,
                "reachable_reliability_by_station": {"S": invalid}}
        response = client.post("/api/siting/optimize", json={"grids": [grid], "candidates": []})
        assert response.status_code == 422


def test_station_travel_validates_region_scenario_and_worker_failure(monkeypatch):
    def fake_worker(payload):
        assert payload == {"action": "station_travel", "params": {"scenario": "weekday_night", "region": "weidu"}}
        return {"stationMinutesByGrid": {"G1": {"A": 7.5, "B": 10}}}

    monkeypatch.setattr(site_eval, "_call_worker", fake_worker)
    route = "/api/site-selection/station-travel"
    params = {"region": "weidu", "scenario": "weekday_night"}
    assert client.get(route, params=params).json()["stationMinutesByGrid"]["G1"] == {"A": 7.5, "B": 10}
    assert client.get(route, params={"scenario": "invalid"}).status_code == 400
    assert client.get(route, params={"region": "../invalid"}).status_code == 400

    def unavailable(payload):
        raise site_eval.SiteEvaluationUnavailableError("车程计算超时")

    monkeypatch.setattr(site_eval, "_call_worker", unavailable)
    response = client.get(route, params=params)
    assert response.status_code == 503
    assert response.json()["error"] == "车程计算超时"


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
        {
            "grids": [{"grid_id": "G1", "demand": 10}, {"grid_id": "G1", "demand": 20}],
            "candidates": [],
        },
        {
            "grids": [{"grid_id": "G1", "demand": 10}],
            "candidates": [
                {"candidate_id": "C1", "travel_minutes_by_grid": {"G1": 5.0}},
                {"candidate_id": "C1", "travel_minutes_by_grid": {"G1": 6.0}},
            ],
        },
    ]
    for bad in invalid_cases:
        resp = client.post("/api/siting/greedy", json=bad)
        assert resp.status_code == 422
        assert "error" in resp.json()

    # 回归：原始 JSON 中的 NaN / Infinity 不得绕过校验返 200
    raw_inf_resp = client.post(
        "/api/siting/greedy",
        content='{"threshold_minutes": Infinity, "grids": [], "candidates": []}',
        headers={"Content-Type": "application/json"},
    )
    assert raw_inf_resp.status_code == 422


def test_exact_branch_and_bound_beats_greedy_on_hand_calculated_overlap_case():
    """手算 4 格 3 候选反例：贪心陷入局部次优 (17)，分支定界全局精确求解找到最优 {B, C} (22)。"""
    grids = [
        SitingGridInput(grid_id="G1", demand=6.0, baseline_travel_minutes=15.0),
        SitingGridInput(grid_id="G2", demand=6.0, baseline_travel_minutes=15.0),
        SitingGridInput(grid_id="G3", demand=5.0, baseline_travel_minutes=15.0),
        SitingGridInput(grid_id="G4", demand=5.0, baseline_travel_minutes=15.0),
    ]
    candidates = [
        SitingCandidateInput(candidate_id="A", travel_minutes_by_grid={"G1": 5.0, "G2": 5.0}),
        SitingCandidateInput(candidate_id="B", travel_minutes_by_grid={"G1": 5.0, "G3": 5.0}),
        SitingCandidateInput(candidate_id="C", travel_minutes_by_grid={"G2": 5.0, "G4": 5.0}),
    ]

    result = compare_greedy_and_exact_siting(grids=grids, candidates=candidates, max_stations=2, threshold_minutes=10.0)

    assert result["greedy"]["selected_candidate_ids"] == ["A", "B"]
    assert result["greedy"]["added_covered_demand"] == 17.0
    assert result["exact"]["selected_candidate_ids"] == ["B", "C"]
    assert result["exact"]["added_covered_demand"] == 22.0
    assert result["exact"]["optimal"] is True
    assert result["comparison"]["is_greedy_optimal"] is False
    assert result["comparison"]["optimality_gap_demand"] == 5.0
    assert result["comparison"]["optimality_gap_rate_pct"] == 22.73


def test_constraints_reject_budget_transformer_and_queue_violations():
    """工程硬约束测试：预算总额、台区配变余量与高峰排队上限同时写入贪心与精确求解器。"""
    grids = [
        SitingGridInput(grid_id="G1", demand=40.0, baseline_travel_minutes=None),
        SitingGridInput(grid_id="G2", demand=30.0, baseline_travel_minutes=None),
        SitingGridInput(grid_id="G3", demand=25.0, baseline_travel_minutes=None),
    ]
    candidates = [
        # C_over_kva：所需 1000 kVA 超出可用配变 800 kVA
        SitingCandidateInput(
            candidate_id="C_over_kva",
            travel_minutes_by_grid={"G1": 5.0, "G2": 5.0},
            capex_wan=150.0,
            transformer_load_kva=1000.0,
            transformer_capacity_kva=800.0,
            estimated_queue_minutes=4.0,
        ),
        # C_slow_queue：高峰排队 12 分钟超出 8 分钟上限
        SitingCandidateInput(
            candidate_id="C_slow_queue",
            travel_minutes_by_grid={"G1": 5.0},
            capex_wan=100.0,
            transformer_load_kva=500.0,
            transformer_capacity_kva=1000.0,
            estimated_queue_minutes=12.0,
        ),
        # C_ok_1 与 C_ok_2 均满足单站约束，但受总预算 250 万限制只能 2 选 1（各自需 140 万）
        SitingCandidateInput(
            candidate_id="C_ok_1",
            travel_minutes_by_grid={"G2": 5.0},
            capex_wan=140.0,
            transformer_load_kva=630.0,
            transformer_capacity_kva=1250.0,
            estimated_queue_minutes=5.0,
        ),
        SitingCandidateInput(
            candidate_id="C_ok_2",
            travel_minutes_by_grid={"G3": 5.0},
            capex_wan=140.0,
            transformer_load_kva=630.0,
            transformer_capacity_kva=1250.0,
            estimated_queue_minutes=3.5,
        ),
    ]
    constraints = SitingConstraints(
        max_budget_wan=250.0,
        max_total_transformer_kva=1400.0,
        max_queue_minutes=8.0,
    )

    result = compare_greedy_and_exact_siting(
        grids=grids,
        candidates=candidates,
        max_stations=3,
        threshold_minutes=10.0,
        constraints=constraints,
    )

    rejected = {r["candidate_id"]: r["reasons"] for r in result["rejected_candidates"]}
    assert rejected["C_over_kva"] == ["transformer_capacity_exceeded"]
    assert rejected["C_slow_queue"] == ["queue_limit_exceeded"]
    # 预算 250 万仅够建 1 站（140 + 140 = 280 > 250），因此选覆盖更高的 C_ok_1
    assert result["greedy"]["selected_candidate_ids"] == ["C_ok_1"]
    assert result["greedy"]["stop_reason"] == "resource_limit_reached"
    assert result["exact"]["selected_candidate_ids"] == ["C_ok_1"]
    assert result["exact"]["resource_usage"]["total_capex_wan"] == 140.0
    assert result["exact"]["resource_usage"]["total_transformer_kva"] == 630.0


def test_post_optimize_siting_api_returns_comparison_and_validates_payload():
    """POST /api/siting/optimize 接口测试：返回贪心/精确对比结果并拦截非法负预算。"""
    body = {
        "threshold_minutes": 10.0,
        "max_stations": 2,
        "grids": [
            {"grid_id": "G1", "demand": 6.0, "baseline_travel_minutes": 15.0},
            {"grid_id": "G2", "demand": 6.0, "baseline_travel_minutes": 15.0},
            {"grid_id": "G3", "demand": 5.0, "baseline_travel_minutes": 15.0},
            {"grid_id": "G4", "demand": 5.0, "baseline_travel_minutes": 15.0},
        ],
        "candidates": [
            {"candidate_id": "A", "travel_minutes_by_grid": {"G1": 5.0, "G2": 5.0}, "capex_wan": 100.0, "transformer_load_kva": 630.0},
            {"candidate_id": "B", "travel_minutes_by_grid": {"G1": 5.0, "G3": 5.0}, "capex_wan": 110.0, "transformer_load_kva": 630.0},
            {"candidate_id": "C", "travel_minutes_by_grid": {"G2": 5.0, "G4": 5.0}, "capex_wan": 110.0, "transformer_load_kva": 630.0},
        ],
        "constraints": {
            "max_budget_wan": 240.0,
            "max_total_transformer_kva": 1300.0,
            "max_queue_minutes": 10.0,
        },
        "include_exact_comparison": True,
    }

    resp = client.post("/api/siting/optimize", json=body)
    assert resp.status_code == 200
    data = resp.json()
    assert data["greedy"]["selected_candidate_ids"] == ["A", "B"]
    assert data["exact"]["selected_candidate_ids"] == ["B", "C"]
    assert data["exact"]["optimal"] is True
    assert data["comparison"]["is_greedy_optimal"] is False
    assert data["comparison"]["optimality_gap_demand"] == 5.0

    bad_resp = client.post(
        "/api/siting/optimize",
        json={**body, "constraints": {"max_budget_wan": -50}},
    )
    assert bad_resp.status_code == 422


def test_constrained_greedy_uses_density_pass_and_float_tie_tolerance():
    """回归：预算约束下双路性价比贪心避免高价单站陷阱，且浮点 0.1+0.2 与 0.3 稳定触发破平。"""
    # 1. 预算 100 万：A(100万, 增益12) vs B(50万, 增益10) + C(50万, 增益10) -> 双路贪心应选 B+C(20)
    grids = [
        SitingGridInput(grid_id="G1", demand=12.0, baseline_travel_minutes=15.0),
        SitingGridInput(grid_id="G2", demand=10.0, baseline_travel_minutes=15.0),
        SitingGridInput(grid_id="G3", demand=10.0, baseline_travel_minutes=15.0),
    ]
    candidates = [
        SitingCandidateInput(candidate_id="A", travel_minutes_by_grid={"G1": 5.0}, capex_wan=100.0),
        SitingCandidateInput(candidate_id="B", travel_minutes_by_grid={"G2": 5.0}, capex_wan=50.0),
        SitingCandidateInput(candidate_id="C", travel_minutes_by_grid={"G3": 5.0}, capex_wan=50.0),
    ]
    cmp = compare_greedy_and_exact_siting(
        grids=grids,
        candidates=candidates,
        max_stations=2,
        threshold_minutes=10.0,
        constraints=SitingConstraints(max_budget_wan=100.0),
    )
    assert cmp["greedy"]["selected_candidate_ids"] == ["B", "C"]
    assert cmp["greedy"]["added_covered_demand"] == 20.0
    assert cmp["comparison"]["is_greedy_optimal"] is True

    # 2. 浮点精度破平：0.1 + 0.2 (0.30000000000000004) 与 0.3 增益相等，2 格者应按新增格数优先胜出
    fp_grids = [
        SitingGridInput(grid_id="G1", demand=0.1, baseline_travel_minutes=None),
        SitingGridInput(grid_id="G2", demand=0.2, baseline_travel_minutes=None),
        SitingGridInput(grid_id="G3", demand=0.3, baseline_travel_minutes=None),
    ]
    fp_cands = [
        SitingCandidateInput(candidate_id="A_one", travel_minutes_by_grid={"G3": 5.0}),
        SitingCandidateInput(candidate_id="B_two", travel_minutes_by_grid={"G1": 5.0, "G2": 5.0}),
    ]
    fp_res = solve_greedy_max_coverage(fp_grids, fp_cands, max_stations=1, threshold_minutes=10.0)
    assert fp_res["selected_candidate_ids"] == ["B_two"]


def test_api_siting_optimize_allows_null_resource_totals_when_attributes_omitted():
    """回归：POST /api/siting/optimize 候选点省略配变负荷或造价时，resource_usage 允许 null 而非 500 校验崩溃。"""
    body = {
        "threshold_minutes": 10.0,
        "max_stations": 2,
        "grids": [
            {"grid_id": "G1", "demand": 60.0, "baseline_travel_minutes": 14.0},
            {"grid_id": "G2", "demand": 50.0, "baseline_travel_minutes": None},
            {"grid_id": "G3", "demand": 50.0, "baseline_travel_minutes": None},
        ],
        "candidates": [
            {"candidate_id": "C1", "travel_minutes_by_grid": {"G1": 5.0}, "capex_wan": 90.0},
            {"candidate_id": "C2", "travel_minutes_by_grid": {"G2": 5.0}, "capex_wan": 45.0},
            {"candidate_id": "C3", "travel_minutes_by_grid": {"G3": 5.0}, "capex_wan": 45.0},
        ],
        "constraints": {"max_budget_wan": 100.0},
        "include_exact_comparison": True,
    }
    resp = client.post("/api/siting/optimize", json=body)
    assert resp.status_code == 200
    data = resp.json()
    assert data["greedy"]["selected_candidate_ids"] == ["C2", "C3"]
    assert data["greedy"]["resource_usage"]["total_capex_wan"] == 90.0
    assert data["greedy"]["resource_usage"]["total_transformer_kva"] is None
    assert data["exact"]["resource_usage"]["total_transformer_kva"] is None


def test_capacity_gap_mode_solves_ab_counterexample_and_splits_blind_vs_capacity_gain():
    """CL-RFC-17 E-2 验收：A(100 辆, Sat=0.2, 缺口 80) vs B(10 辆, 盲区 10)。

    - geometry_reliability 口径认为 A 已覆盖（缺口 0），只能选 B（增益 10）
    - capacity_gap 口径识别 A 真实缺口 80 > B 盲区 10，首轮必选 C_A 且拆分 blind_gain / capacity_gap_gain
    """
    grids = [
        SitingGridInput(grid_id="A", demand=100.0, baseline_travel_minutes=2.5, baseline_satisfaction=0.2, is_blind=False),
        SitingGridInput(grid_id="B", demand=10.0, baseline_travel_minutes=12.0, baseline_satisfaction=0.0, is_blind=True),
        SitingGridInput(grid_id="G0", demand=None, baseline_travel_minutes=5.0, baseline_satisfaction=None, is_blind=False),
    ]
    candidates = [
        SitingCandidateInput(candidate_id="C_A", travel_minutes_by_grid={"A": 2.0}),
        SitingCandidateInput(candidate_id="C_B", travel_minutes_by_grid={"B": 2.0}),
    ]

    geo_res = solve_greedy_max_coverage(grids, candidates, max_stations=1, mode="geometry_reliability")
    assert geo_res["selected_candidate_ids"] == ["C_B"]
    assert geo_res["blind_gain"] == 10.0
    assert geo_res["capacity_gap_gain"] == 0.0

    cap_res = compare_greedy_and_exact_siting(grids, candidates, max_stations=1, mode="capacity_gap")
    for sol in [cap_res["greedy"], cap_res["exact"]]:
        assert sol["mode"] == "capacity_gap"
        assert sol["selected_candidate_ids"] == ["C_A"]
        assert sol["baseline_covered_demand"] == 20.0
        assert sol["added_covered_demand"] == 80.0
        assert sol["blind_gain"] == 0.0
        assert sol["capacity_gap_gain"] == 80.0
        assert sol["replacement_gain"] == 0.0
        assert sol["missing_demand_grid_ids"] == ["G0"]

    # 两站全建：纯盲区收益 10 + 能力缺口收益 80 = 90
    both = solve_greedy_max_coverage(grids, candidates, max_stations=2, mode="capacity_gap")
    assert both["selected_candidate_ids"] == ["C_A", "C_B"]
    assert both["blind_gain"] == 10.0
    assert both["capacity_gap_gain"] == 80.0
    assert both["final_coverage_rate"] == 1.0


def test_capacity_gap_bounded_candidate_capacity_respects_conservation_and_api_validation():
    """带单站服务能力 S_c 时，单轮消减量严格 <= S_c，剩余缺口可由第二站继续补足；API 校验越界 Sat 返 422。"""
    body = {
        "mode": "capacity_gap",
        "threshold_minutes": 10.0,
        "max_stations": 2,
        "grids": [
            {"grid_id": "A", "demand": 100.0, "baseline_travel_minutes": 3.0, "baseline_satisfaction": 0.2, "is_blind": False},
            {"grid_id": "B", "demand": 10.0, "baseline_travel_minutes": None, "baseline_satisfaction": 0.0, "is_blind": True},
        ],
        "candidates": [
            {"candidate_id": "C_A1", "travel_minutes_by_grid": {"A": 2.0}, "service_capacity_vehicles": 50.0},
            {"candidate_id": "C_A2", "travel_minutes_by_grid": {"A": 2.5}, "service_capacity_vehicles": 50.0},
            {"candidate_id": "C_B", "travel_minutes_by_grid": {"B": 2.0}, "service_capacity_vehicles": 50.0},
        ],
    }
    resp = client.post("/api/siting/optimize", json=body)
    assert resp.status_code == 200
    greedy = resp.json()["greedy"]
    assert greedy["mode"] == "capacity_gap"
    # 第 1 轮选 C_A1 最多消减 50（<= S_c=50），A 剩 30 > B 的 10，第 2 轮再选 C_A2 补齐剩余 30
    assert greedy["selected_candidate_ids"] == ["C_A1", "C_A2"]
    assert greedy["rounds"][0]["marginal_gain"] == 50.0
    assert greedy["rounds"][1]["marginal_gain"] == 30.0
    assert greedy["capacity_gap_gain"] == 80.0
    assert greedy["blind_gain"] == 0.0

    bad = client.post(
        "/api/siting/optimize",
        json={
            "mode": "capacity_gap",
            "grids": [{"grid_id": "A", "demand": 10, "baseline_satisfaction": 1.2}],
            "candidates": [],
        },
    )
    assert bad.status_code == 422


def test_capacity_gap_bounded_rejects_missing_capacity_and_zero_capacity_has_zero_gain():
    """有限容量模式下：缺容量候选排除排名（不得靠隐式无限容量获选）、0 容量增益 0、不误标全局最优。"""
    body = {
        "mode": "capacity_gap",
        "threshold_minutes": 10.0,
        "max_stations": 1,
        "grids": [
            {"grid_id": "A", "demand": 100.0, "baseline_travel_minutes": 3.0, "baseline_satisfaction": 0.2, "is_blind": False},
        ],
        "candidates": [
            {"candidate_id": "C_CAP50", "travel_minutes_by_grid": {"A": 2.0}, "service_capacity_vehicles": 50.0},
            {"candidate_id": "C_ZERO", "travel_minutes_by_grid": {"A": 1.0}, "service_capacity_vehicles": 0.0},
            {"candidate_id": "C_MISSING", "travel_minutes_by_grid": {"A": 1.0}, "service_capacity_vehicles": None},
        ],
    }
    resp = client.post("/api/siting/optimize", json=body)
    assert resp.status_code == 200
    data = resp.json()
    assert data["greedy"]["selected_candidate_ids"] == ["C_CAP50"]
    assert data["greedy"]["added_covered_demand"] == 50.0
    assert data["greedy"]["remaining_uncovered_demand"] == 30.0
    assert data["rejected_candidates"] == [{"candidate_id": "C_MISSING", "reasons": ["missing_service_capacity"]}]
    assert data["exact"]["optimal"] is False
    assert data["comparison"]["exact_proven_optimal"] is False
    assert data["comparison"]["is_greedy_optimal"] is False

    # 仅提交 0 容量候选时增益严格为 0，不选出无效站点
    zero_only = client.post(
        "/api/siting/optimize",
        json={**body, "candidates": [{"candidate_id": "C_ZERO", "travel_minutes_by_grid": {"A": 1.0}, "service_capacity_vehicles": 0.0}]},
    )
    assert zero_only.status_code == 200
    assert zero_only.json()["greedy"]["selected_candidate_ids"] == []
    assert zero_only.json()["greedy"]["added_covered_demand"] == 0.0


def test_shared_bounded_capacity_fixture_matches_backend():
    """前后端共享 JSON 样例：后端 /api/siting/optimize 严格满足同一组有限容量契约预期。"""
    fixture_path = Path(__file__).resolve().parent.parent / "fixtures" / "siting_bounded_capacity.json"
    fixture = json.loads(fixture_path.read_text(encoding="utf-8"))

    for tc in fixture["cases"]:
        body = {
            "mode": fixture["mode"],
            "threshold_minutes": fixture["threshold_minutes"],
            "max_stations": tc["max_stations"],
            "grids": tc["grids"],
            "candidates": tc["candidates"],
        }
        resp = client.post("/api/siting/optimize", json=body)
        assert resp.status_code == 200, tc["id"]
        data = resp.json()
        exp = tc["expected"]

        assert data["greedy"]["selected_candidate_ids"] == exp["selected_candidate_ids"], tc["id"]
        assert [r["marginal_gain"] for r in data["greedy"]["rounds"]] == exp["round_marginal_gains"], tc["id"]
        assert data["greedy"]["added_covered_demand"] == exp["added_covered_demand"], tc["id"]
        assert data["greedy"]["remaining_uncovered_demand"] == exp["remaining_uncovered_demand"], tc["id"]
        assert data["rejected_candidates"] == exp["rejected_candidates"], tc["id"]
        assert data["exact"]["optimal"] is exp["exact_optimal"], tc["id"]
        assert data["comparison"]["is_greedy_optimal"] is exp["is_greedy_optimal"], tc["id"]


def test_capacity_gap_dc_ac_channel_matching_and_conservation():
    """快慢充通道独立守恒：纯快充站不消减纯慢充缺口，重叠候选不超原格各通道缺口。"""
    body = {
        "mode": "capacity_gap",
        "threshold_minutes": 10.0,
        "max_stations": 2,
        "grids": [
            {
                "grid_id": "H_AC",
                "demand": 100.0,
                "baseline_travel_minutes": None,
                "baseline_satisfaction": 0.0,
                "is_blind": True,
                "dc_gap": 0.0,
                "ac_gap": 100.0,
            },
            {
                "grid_id": "H_DC",
                "demand": 60.0,
                "baseline_travel_minutes": None,
                "baseline_satisfaction": 0.0,
                "is_blind": True,
                "dc_gap": 60.0,
                "ac_gap": 0.0,
            },
        ],
        "candidates": [
            {
                "candidate_id": "C_DC_ONLY",
                "travel_minutes_by_grid": {"H_AC": 2.0, "H_DC": 25.0},
                "service_capacity_vehicles": 90.0,
                "dc_service_capacity_vehicles": 90.0,
                "ac_service_capacity_vehicles": 0.0,
            },
            {
                "candidate_id": "C_AC_ONLY",
                "travel_minutes_by_grid": {"H_AC": 2.0, "H_DC": 2.0},
                "service_capacity_vehicles": 40.0,
                "dc_service_capacity_vehicles": 0.0,
                "ac_service_capacity_vehicles": 40.0,
            },
            {
                "candidate_id": "C_MIXED",
                "travel_minutes_by_grid": {"H_AC": 2.0, "H_DC": 2.0},
                "service_capacity_vehicles": 80.0,
                "dc_service_capacity_vehicles": 50.0,
                "ac_service_capacity_vehicles": 30.0,
            },
        ],
    }
    resp = client.post("/api/siting/optimize", json=body)
    assert resp.status_code == 200
    data = resp.json()
    greedy = data["greedy"]
    assert greedy["channel_matched"] is True
    assert greedy["selected_candidate_ids"] == ["C_MIXED", "C_AC_ONLY"]
    assert "C_DC_ONLY" not in greedy["selected_candidate_ids"]
    assert greedy["dc_gain"] == 50.0
    assert greedy["ac_gain"] == 70.0
    assert greedy["added_covered_demand"] == 120.0
    assert greedy["remaining_uncovered_demand"] == 40.0

    # 仅提交纯快充候选覆盖纯慢充缺口时，增益严格为 0 且不选中
    dc_only_resp = client.post(
        "/api/siting/optimize",
        json={**body, "candidates": [body["candidates"][0]]},
    )
    assert dc_only_resp.status_code == 200
    assert dc_only_resp.json()["greedy"]["selected_candidate_ids"] == []
    assert dc_only_resp.json()["greedy"]["added_covered_demand"] == 0.0


def test_audit_single_channel_demand_blind_split_and_all_missing_capacity():
    """审计回归 I.1 / I.3 / I.6：单通道选址不放大缺口、单通道盲区归因一致、全缺容量排除、有限容量方法名诚实。"""
    # I.1：G1 快充需求 40、保障率 0.5 → 缺口 20；G2 快充缺口 30；即使误传总需求 100 也不得把 dc_gap=20 放大到 50
    for g1_demand in (40.0, 100.0):
        resp = client.post(
            "/api/siting/optimize",
            json={
                "mode": "capacity_gap",
                "max_stations": 1,
                "grids": [
                    {
                        "grid_id": "G1",
                        "demand": g1_demand,
                        "baseline_travel_minutes": 2.0,
                        "baseline_satisfaction": 0.5,
                        "is_blind": False,
                        "dc_gap": 20.0,
                        "ac_gap": 0.0,
                    },
                    {
                        "grid_id": "G2",
                        "demand": 30.0,
                        "baseline_travel_minutes": None,
                        "baseline_satisfaction": 0.0,
                        "is_blind": True,
                        "dc_gap": 30.0,
                        "ac_gap": 0.0,
                    },
                ],
                "candidates": [
                    {"candidate_id": "A", "travel_minutes_by_grid": {"G1": 2.0}},
                    {"candidate_id": "B", "travel_minutes_by_grid": {"G2": 2.0}},
                ],
            },
        )
        assert resp.status_code == 200
        greedy = resp.json()["greedy"]
        assert greedy["selected_candidate_ids"] == ["B"]
        assert greedy["added_covered_demand"] == 30.0

    # I.3：混合单通道盲区（快充盲区缺 40 + 慢充可达能力缺 20）按通道拆分补盲 40 与能力缺口 20
    mixed_resp = client.post(
        "/api/siting/optimize",
        json={
            "mode": "capacity_gap",
            "max_stations": 1,
            "grids": [
                {
                    "grid_id": "H_MIX",
                    "demand": 100.0,
                    "baseline_travel_minutes": 2.0,
                    "baseline_satisfaction": 0.4,
                    "is_blind": False,
                    "dc_is_blind": True,
                    "ac_is_blind": False,
                    "dc_gap": 40.0,
                    "ac_gap": 20.0,
                }
            ],
            "candidates": [
                {
                    "candidate_id": "C_MIX",
                    "travel_minutes_by_grid": {"H_MIX": 2.0},
                    "service_capacity_vehicles": 80.0,
                    "dc_service_capacity_vehicles": 50.0,
                    "ac_service_capacity_vehicles": 30.0,
                }
            ],
        },
    )
    assert mixed_resp.status_code == 200
    mixed_data = mixed_resp.json()
    assert mixed_data["greedy"]["blind_gain"] == 40.0
    assert mixed_data["greedy"]["capacity_gap_gain"] == 20.0
    assert mixed_data["exact"]["method"] == "bounded_capacity_greedy"
    assert mixed_data["exact"]["optimal"] is False

    # I.6：全部候选显式传入 service_capacity_vehicles=None 时全部剔除，不得退回无限容量获益 80
    all_null_resp = client.post(
        "/api/siting/optimize",
        json={
            "mode": "capacity_gap",
            "max_stations": 1,
            "grids": [
                {
                    "grid_id": "A",
                    "demand": 100.0,
                    "baseline_travel_minutes": 3.0,
                    "baseline_satisfaction": 0.2,
                    "is_blind": False,
                }
            ],
            "candidates": [
                {
                    "candidate_id": "C_UNK",
                    "travel_minutes_by_grid": {"A": 2.0},
                    "service_capacity_vehicles": None,
                }
            ],
        },
    )
    assert all_null_resp.status_code == 200
    all_null = all_null_resp.json()
    assert all_null["greedy"]["selected_candidate_ids"] == []
    assert all_null["greedy"]["added_covered_demand"] == 0.0
    assert all_null["rejected_candidates"] == [{"candidate_id": "C_UNK", "reasons": ["missing_service_capacity"]}]


def test_station_travel_backend_caches_same_region_and_scenario(monkeypatch):
    """审计回归 II.1：同研究区同情景的 /api/site-selection/station-travel 命中后端缓存，不重复跑工作进程。"""
    site_eval.clear_station_travel_cache()
    calls = []

    def counting_worker(payload):
        calls.append(payload)
        return {"stationMinutesByGrid": {"H001": {"S1": 3.0}}}

    monkeypatch.setattr(site_eval, "_call_worker", counting_worker)
    r1 = client.get("/api/site-selection/station-travel", params={"region": "weidu", "scenario": "weekday_morning"})
    r2 = client.get("/api/site-selection/station-travel", params={"region": "weidu", "scenario": "weekday_morning"})
    assert r1.status_code == 200
    assert r2.status_code == 200
    assert r1.json() == r2.json()
    assert len(calls) == 1

    # 同一地区发布新 asset_version 时必须失效旧缓存并重算，避免返回旧版路网矩阵
    monkeypatch.setattr(
        siting_router,
        "load_regions_registry",
        lambda: ("weidu", {"weidu": {"id": "weidu", "asset_version": "v2_rebuilt"}}),
    )
    r3 = client.get("/api/site-selection/station-travel", params={"region": "weidu", "scenario": "weekday_morning"})
    assert r3.status_code == 200
    assert len(calls) == 2

    # 同版本再次命中缓存，不重复调用工作进程
    r4 = client.get("/api/site-selection/station-travel", params={"region": "weidu", "scenario": "weekday_morning"})
    assert r4.status_code == 200
    assert len(calls) == 2
    site_eval.clear_station_travel_cache()


def test_all_period_baseline_endpoint_caches_and_validates(monkeypatch):
    """方案 1C：GET /api/site-selection/all-period-baseline 单接口预聚合、内存 LRU 缓存与 400/503 防护。"""
    site_eval.clear_station_travel_cache()
    calls = []

    def fake_worker(payload):
        calls.append(payload)
        assert payload["action"] == "all_period_baseline"
        return {
            "region_id": "weidu",
            "asset_version": "baseline",
            "valid_scenario_count": 8,
            "total_scenario_count": 8,
            "missing_scenarios": [],
            "per_scenario": {"grids": {"H001": {"gClass": "G4", "satisfaction": 0.9}}, "summary": {"totalGapDemand": 12.0}},
            "pre_aggregate": {"grids": {"H001": {"gClass": "G4", "satisfaction": 0.95}}, "summary": {"totalGapDemand": 8.0}},
            "jensen_bias": {"deltaGapBMinusA": 4.0},
            "station_summary": {},
        }

    monkeypatch.setattr(site_eval, "_call_worker", fake_worker)
    r1 = client.get("/api/site-selection/all-period-baseline", params={"region": "weidu", "stat": "weighted_mean"})
    r2 = client.get("/api/site-selection/all-period-baseline", params={"region": "weidu", "stat": "weighted_mean"})
    assert r1.status_code == 200
    assert r2.status_code == 200
    assert r1.json()["per_scenario"]["summary"]["totalGapDemand"] == 12.0
    assert len(calls) == 1
    assert client.get("/api/site-selection/all-period-baseline", params={"region": "../bad"}).status_code == 400

    # optimize 透传 baseline_mode 快照标记
    opt_resp = client.post(
        "/api/siting/optimize",
        json={
            "mode": "capacity_gap",
            "baseline_mode": "all_period_per_scenario",
            "max_stations": 1,
            "grids": [
                {"grid_id": "H1", "demand": 50.0, "baseline_travel_minutes": None, "baseline_satisfaction": 0.0, "is_blind": True}
            ],
            "candidates": [
                {"candidate_id": "C1", "travel_minutes_by_grid": {"H1": 3.0}, "service_capacity_vehicles": 30.0}
            ],
        },
    )
    assert opt_resp.status_code == 200
    assert opt_resp.json()["baseline_mode"] == "all_period_per_scenario"
    site_eval.clear_station_travel_cache()


