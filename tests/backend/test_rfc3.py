"""CL-RFC-3：只读真实情景，其余输入隔离到临时目录。"""
from collections import OrderedDict

import pytest

from backend import ai
from backend.planning import demand
from backend.regions import region_ai_intake, region_intake


@pytest.mark.parametrize("limit,before,after,blind", [(8, 97.3, 98.4, 24), (10, 98.5, 99.3, 22)])
def test_weidu_fixed_pair(limit, before, after, blind):
    scenario, raw, error = ai._load_l01_scenario_json("weekday_morning", region="weidu")
    assert not error
    grids, candidates, _, weighted = ai.build_weighted_siting_inputs(
        raw, scenario, "weidu", threshold_minutes=limit,
    )
    pair = [c for c in candidates if c.candidate_id in {"zone_center_B", "zone_south_B"}]
    assert weighted and len(pair) == 2 and len(grids) == 182
    total = sum(g.demand for g in grids)
    existing = [g for g in grids if g.baseline_travel_minutes is not None and g.baseline_travel_minutes <= limit]
    covered = [g for g in grids if g in existing or any(
        t is not None and 0 <= t <= limit for t in (c.travel_minutes_by_grid.get(g.grid_id) for c in pair)
    )]
    assert round(100 * sum(g.demand for g in existing) / total, 1) == before
    assert round(100 * sum(g.demand for g in covered) / total, 1) == after
    assert len(grids) - len(covered) == blind


@pytest.mark.parametrize("scenario", ["weekday_afternoon", "weekend_night"])
def test_longzihu_zero_demand_blind_grid(scenario):
    region = "zhengzhou_longzihu"
    details = demand.get_scenario_demand_snapshot(scenario, region)["details_by_grid_id"]
    assert details["H033"]["demand_index"] == 0
    plan = ai.run_siting_plan_for_ai(1, scenario, 10, region)
    assert plan["demand_basis"] == plan["coverage"]["basis"] == "grid_count_fallback"
    assert plan["baseline_coverage_rate"] == pytest.approx(34 / 35)
    assert plan["final_coverage_rate"] == 1
    coverage = plan["coverage"]
    assert coverage["grid"] == {"before": 34, "after": 35, "total": 35}
    assert coverage["demand"]["before"] == coverage["demand"]["after"] == coverage["demand"]["total"] > 0


@pytest.fixture
def draft(tmp_path, monkeypatch):
    monkeypatch.setenv("CHARGELINK_ASSET_ROOT", str(tmp_path))
    return region_intake.create_draft({"region_query": "洛阳市洛龙区"})["draft_id"]


@pytest.mark.parametrize("field", ["city_ev_total", "district_share_ratio"])
def test_invalid_ratio_inputs_preserve_draft(draft, field):
    before = region_intake.get_draft(draft)["region_meta_values"]
    with pytest.raises(region_intake.RegionIntakeError):
        region_intake.simulate_item(draft, "region_meta", {field: 0})
    assert region_intake.get_draft(draft)["region_meta_values"] == before


@pytest.mark.parametrize("value", [False, True, -1, float("inf"), float("nan")])
def test_invalid_service_fee_is_not_free(value):
    with pytest.raises(region_intake.RegionIntakeError):
        region_intake.validate_meta_number("service_fee_yuan_kwh", value)


def test_free_service_is_not_missing(draft):
    region_intake.simulate_item(draft, "region_meta", {"service_fee_yuan_kwh": 0})
    fee = region_intake.get_draft(draft)["region_meta_values"]["service_fee_yuan_kwh"]
    assert type(fee) is float and fee == 0


@pytest.mark.parametrize("quote,value,summary", [
    ("新能源汽车保有量 32000 辆", 32000, 32000),
    ("新能源汽车保有量 31000 辆", 31000, 56000),
    ("新能源汽车保有量 32000 辆", 31000, 31000),
    ("新能源汽车保有量 32000 辆", 32000, 56000),
])
def test_same_url_is_not_evidence(draft, monkeypatch, quote, value, summary):
    url = "https://tjj.ly.gov.cn/2025.html"
    monkeypatch.setenv("AI_API_KEY", "test")
    monkeypatch.setattr(region_ai_intake, "_is_host_public_safe", lambda host: True)
    monkeypatch.setattr(region_ai_intake, "_http_fetch_public_page", lambda *a, **kw: (
        200, "text/html", "<p>洛龙区统计公报：全区新能源汽车保有量 32000 辆，公共设施用地基准地价 2100 元/平方米。</p>",
    ))
    monkeypatch.setattr(region_ai_intake, "_call_ai_json_completion", lambda *a, **kw: {
        "ev_total_vehicles": summary,
        "evidence": [{"field": "ev_total_vehicles", "value": value, "quote": quote, "source_url": url}],
    })
    result = region_ai_intake.extract_region_meta_from_web(draft, urls=[url])
    if summary == value == 32000:
        assert result["extracted"]["ev_total_vehicles"] == 32000
        assert result["evidence"][0]["source_url"] == url
    else:
        assert result["extracted"]["ev_total_vehicles"] is None
        assert not result["evidence"]
        assert "ev_total_vehicles" in result["pending_fields"]


def test_same_region_replacement(tmp_path, monkeypatch):
    monkeypatch.setenv("CHARGELINK_ASSET_ROOT", str(tmp_path))
    monkeypatch.setattr(demand, "_cached_root", None)
    monkeypatch.setattr(demand, "_cached_snapshots", OrderedDict())
    entry = {"ev_total_vehicles": 1000, "asset_version": "v1"}
    monkeypatch.setattr(demand, "load_regions_registry", lambda: ("demo", {"demo": entry}))
    monkeypatch.setattr(demand, "_read_json_asset", lambda *a: {})
    monkeypatch.setattr(demand, "build_grid_demand_snapshot", lambda **kw: {
        "ok": True, "owners": kw["ev_total_vehicles"],
    })
    first = demand.get_scenario_demand_snapshot("weekday_morning", "demo")
    assert first["owners"] == 1000
    assert demand.get_scenario_demand_snapshot("weekday_morning", "demo") is first
    entry["ev_total_vehicles"] = 2000
    second = demand.get_scenario_demand_snapshot("weekday_morning", "demo")
    assert second["owners"] == 2000
    entry["asset_version"] = "v2"
    assert demand.get_scenario_demand_snapshot("weekday_morning", "demo") is not second


def test_evidence_is_bound_to_field_and_manual_revision(draft, monkeypatch):
    urls = ["https://tjj.ly.gov.cn/ev", "https://fgw.ly.gov.cn/fee"]
    monkeypatch.delenv("AI_API_KEY", raising=False)
    monkeypatch.setattr(region_ai_intake, "_is_host_public_safe", lambda host: True)
    monkeypatch.setattr(region_ai_intake, "_http_fetch_public_page", lambda url, **kw: (
        200, "text/html", "新能源汽车保有量 3.2 万辆" if url == urls[0] else "充电服务费 0 元/度",
    ))
    result = region_ai_intake.extract_region_meta_from_web(draft, urls=urls)
    assert result["extracted"]["ev_total_vehicles"] == 32000
    assert result["extracted"]["service_fee_yuan_kwh"] == 0
    saved = region_intake.save_region_meta(draft, {
        **result["extracted"], "evidence_id": result["evidence_id"], "ev_total_vehicles": 35000,
    })
    item = saved["items"]["region_meta"]
    assert item["manual_values"] == {"ev_total_vehicles": 35000}
    assert [ev["source_url"] for ev in item["evidence"]] == urls
    assert item["evidence"][0]["value"] == 32000
    assert item["evidence"][0]["unit"] == "万辆"


def test_rule_parser_zero(draft, monkeypatch):
    monkeypatch.delenv("AI_API_KEY", raising=False)
    parsed = region_ai_intake.parse_simulation_requirement(draft, "region_meta", "全市10万辆，占比15%，服务费0元")
    assert parsed["params"]["service_fee_yuan_kwh"] == 0
    with pytest.raises(region_intake.RegionIntakeError):
        region_ai_intake.parse_simulation_requirement(draft, "region_meta", "全市10万辆，占比0%")
