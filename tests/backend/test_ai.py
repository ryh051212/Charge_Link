"""AI 助手路由、需求口径对齐与扩展工具单元测试。"""
from contextlib import contextmanager

import json
from fastapi.testclient import TestClient

from backend import ai as ai_module
from backend import main as main_module
from backend.auth import clear_all_sessions_for_test
from backend.db import DatabaseUnavailableError
from backend.planning.demand import get_scenario_demand_snapshot


def _login_client(monkeypatch) -> TestClient:
    clear_all_sessions_for_test()
    monkeypatch.setenv("ADMIN_USERNAME", "admin")
    monkeypatch.setenv("ADMIN_PASSWORD", "charge2026")
    client = TestClient(main_module.app)
    resp = client.post("/api/login", json={"username": "admin", "password": "charge2026"})
    assert resp.status_code == 200
    return client


def test_ai_tools_prioritize_planning_and_enable_ops_on_demand():
    planning_names = [tool["function"]["name"] for tool in ai_module.PLANNING_AI_TOOLS]
    assert planning_names == [
        "optimize_siting_plan", "generate_siting_plan", "inspect_grid_demand", "compare_regions",
        "save_siting_plan", "locate_place", "query_nearby_stations",
    ]
    assert [tool["function"]["name"] for tool in ai_module.ALL_AI_TOOLS] == [*planning_names, "inspect_station_ops"]
    for tab in (None, "sites", "demand", "monitoring"):
        assert ai_module.select_ai_tools("工作日上午有哪些盲区", context_tab=tab) == ai_module.PLANNING_AI_TOOLS
    for keyword in ("故障", "报错", "封枪", "锁桩", "运维", "坏桩", "异常站", "巡检", "维修", "工单", "承接"):
        assert ai_module.select_ai_tools(f"查一下{keyword}情况", context_tab="sites") == ai_module.ALL_AI_TOOLS
    assert ai_module.select_ai_tools("排查当前故障封枪站点", context_tab="sites") == ai_module.ALL_AI_TOOLS
    assert ai_module.select_ai_tools("看看当前情况", context_tab="inbox") == ai_module.ALL_AI_TOOLS


def test_ai_chat_uses_current_view_and_message_not_history(monkeypatch):
    client = _login_client(monkeypatch)
    monkeypatch.setattr(ai_module, "_load_ai_config", lambda: {"model": "test-model"})
    calls = []

    def fake_chat(config, messages, tools=None):
        calls.append((messages[0]["content"], tools))
        return {"choices": [{"message": {"role": "assistant", "content": "已分析"}}]}

    monkeypatch.setattr(ai_module, "_call_chat_completions", fake_chat)
    payload = {"message": "工作日上午有哪些盲区", "history": [{"role": "user", "content": "排查故障"}]}
    for tab, label, expected in [
        ("sites", "规划工作台 · 新增选址", ai_module.PLANNING_AI_TOOLS),
        ("demand", "规划工作台 · 需求分析", ai_module.PLANNING_AI_TOOLS),
        ("monitoring", "规划工作台 · 服务分析", ai_module.PLANNING_AI_TOOLS),
        ("inbox", "运维协同台", ai_module.ALL_AI_TOOLS),
    ]:
        response = client.post("/api/ai/chat", json={**payload, "context_tab": tab})
        assert response.status_code == 200
        system, tools = calls[-1]
        assert f"当前视图：{label}。" in system
        assert tools == expected
    assert client.post("/api/ai/chat", json={**payload, "context_tab": "other"}).status_code == 422
    assert len(calls) == 4


def test_planning_chat_rejects_unoffered_ops_and_forces_final_summary(monkeypatch):
    monkeypatch.setattr(ai_module, "_load_ai_config", lambda: {"model": "test-model"})
    calls = []

    def unexpected_call(*args, **kwargs):
        raise AssertionError("未向模型提供的运维工具不应执行")

    def fake_chat(config, messages, tools=None):
        calls.append(tools)
        if tools is None:
            return {"choices": [{"message": {"role": "assistant", "content": "汇总"}}]}
        call = {
            "id": str(len(calls)), "type": "function",
            "function": {"name": "inspect_station_ops", "arguments": "{}"},
        }
        return {"choices": [{"message": {"role": "assistant", "tool_calls": [call]}}]}

    monkeypatch.setattr(ai_module, "_call_chat_completions", fake_chat)
    monkeypatch.setattr(ai_module, "_execute_tool_call", unexpected_call)
    result = ai_module.run_ai_chat("对比研究区的覆盖与补盲效益")
    assert result["reply"] == "汇总" and result["actions"] == []
    assert calls == [ai_module.PLANNING_AI_TOOLS] * ai_module.MAX_TOOL_ROUNDS + [None]


def test_ai_chat_requires_auth():
    """未登录调用 /api/ai/chat 必须返回 401。"""
    clear_all_sessions_for_test()
    client = TestClient(main_module.app)
    resp = client.post("/api/ai/chat", json={"message": "飞到许昌学院"})
    assert resp.status_code == 401


def test_ai_chat_returns_503_when_api_key_missing(monkeypatch):
    """未配置 AI_API_KEY 时应返回 503 清晰中文提示。"""
    monkeypatch.delenv("AI_API_KEY", raising=False)
    client = _login_client(monkeypatch)
    resp = client.post("/api/ai/chat", json={"message": "飞到许昌学院"})
    assert resp.status_code == 503
    assert "AI_API_KEY" in resp.json()["error"]


def test_search_local_places_finds_xuchang_university():
    """真实资产检索：应能从本地 POI 中找到许昌学院并返回有效 WGS84 坐标。"""
    matches = ai_module.search_local_places("许昌学院")
    assert len(matches) >= 1
    first = matches[0]
    assert "许昌学院" in first["name"]
    assert 113.0 < first["lng"] < 115.0
    assert 33.0 < first["lat"] < 35.0


def test_demand_snapshot_matches_frontend_model():
    """魏都区 500m 网格按 S04 车辆数归一化，工作日上午 H149 最高。"""
    snap = get_scenario_demand_snapshot("weekday_morning")
    assert snap["ok"] is True
    assert snap["total_grid_count"] == 182
    assert snap["district_mean_index"] == 6.3
    assert round(snap["details_by_grid_id"]["H114"]["demand_index"], 1) == 26.4
    assert round(snap["details_by_grid_id"]["H149"]["demand_index"], 1) == 55.2
    assert snap["details_by_grid_id"]["H149"]["demand_rank"] == 1


def test_ai_chat_fly_to_tool_call_flow(monkeypatch):
    """完整工具调用闭环：模型触发 locate_place -> 返回真实坐标 fly_to 动作与中文回复。"""
    monkeypatch.setenv("AI_API_KEY", "test-secret-key")
    monkeypatch.setenv("AI_MODEL", "test-model")
    client = _login_client(monkeypatch)

    calls = []

    def fake_call_chat_completions(config, messages, tools=None):
        calls.append({"config": config, "messages": messages, "tools": tools})
        if len(calls) == 1:
            return {
                "choices": [{
                    "message": {
                        "role": "assistant",
                        "content": None,
                        "tool_calls": [{
                            "id": "call_1",
                            "type": "function",
                            "function": {
                                "name": "locate_place",
                                "arguments": '{"keyword": "许昌学院"}',
                            },
                        }],
                    },
                }],
            }
        return {
            "choices": [{
                "message": {
                    "role": "assistant",
                    "content": "已为您定位到许昌学院，正在飞往该位置！",
                },
            }],
        }

    monkeypatch.setattr(ai_module, "_call_chat_completions", fake_call_chat_completions)

    resp = client.post("/api/ai/chat", json={"message": "飞到许昌学院"})
    assert resp.status_code == 200
    data = resp.json()
    assert "许昌学院" in data["reply"]
    assert data["model"] == "test-model"
    assert len(data["actions"]) == 1
    action = data["actions"][0]
    assert action["type"] == "fly_to"
    assert "许昌学院" in action["name"]
    assert action["zoom"] == 16
    assert 113.0 < action["lng"] < 115.0
    assert 33.0 < action["lat"] < 35.0
    assert len(calls) == 2


def test_run_siting_plan_for_ai_real_scenario_uses_demand_weights():
    """真实 L01 按 S04 相对需求加权，优先选中 zone_center_B。"""
    plan = ai_module.run_siting_plan_for_ai(max_stations=2, scenario="weekday_morning")
    assert plan["ok"] is True
    assert plan["scenario"] == "weekday_morning"
    assert plan["demand_weighted"] is True
    assert plan["demand_basis"] == "estimated_demand"
    assert plan["baseline_coverage_rate"] == 0.984979
    assert plan["final_coverage_rate"] == 0.994124
    assert len(plan["sites"]) == 2
    assert plan["sites"][0]["id"] == "zone_center_B"
    assert plan["sites"][0]["marginal_gain"] == 9.4781
    assert plan["sites"][1]["id"] == "zone_north_A"
    assert plan["sites"][1]["marginal_gain"] == 0.9663


def test_query_nearby_stations_for_ai_geojson_fallback(monkeypatch):
    """查站工具：数据库不可用时应优雅降级至本地 GeoJSON 球面距离排序。"""
    def broken_conn():
        raise DatabaseUnavailableError("db offline in test")

    monkeypatch.setattr(ai_module, "get_db_connection", broken_conn)
    res = ai_module.query_nearby_stations_for_ai(keyword="许昌学院", radius_m=1500, limit=3)
    assert res["ok"] is True
    assert res["source"] == "geojson_fallback"
    assert res["total"] == 3
    distances = [item["distance_m"] for item in res["stations"]]
    assert distances == sorted(distances)
    assert distances[-1] <= 1500


def test_inspect_grid_demand_for_ai_ranking_and_place():
    """查需求工具：支持盲区热点排序与按地名定位所属 500m 网格。"""
    blind = ai_module.inspect_grid_demand_for_ai(scenario="weekday_morning", blind_only=True, top_n=3)
    assert blind["ok"] is True
    assert blind["mode"] == "ranking"
    assert blind["grids"][0]["grid_id"] == "H118"
    assert round(blind["grids"][0]["demand_index"], 4) == 9.4781
    assert blind["grids"][0]["baseline_covered"] is False

    single = ai_module.inspect_grid_demand_for_ai(scenario="weekday_morning", keyword="许昌学院")
    assert single["ok"] is True
    assert single["mode"] == "single_grid"
    assert len(single["grids"]) == 1
    assert single["grids"][0]["poi_count"] > 0


def test_ai_chat_siting_plan_and_save_plan_flow(monkeypatch):
    """工具调用闭环：generate_siting_plan 与 save_siting_plan 均可通过 /api/ai/chat 执行并输出动作卡片。"""
    monkeypatch.setenv("AI_API_KEY", "test-secret-key")
    monkeypatch.setenv("AI_MODEL", "test-model")
    client = _login_client(monkeypatch)

    @contextmanager
    def fake_db_conn():
        yield object()

    captured_create = {}

    def fake_create_plan(conn, **kwargs):
        captured_create.update(kwargs)
        return {
            "id": 88,
            "name": kwargs["name"],
            "scenario": kwargs["scenario"],
            "threshold_minutes": kwargs["threshold_minutes"],
            "max_stations": kwargs["max_stations"],
            "selected_candidate_ids": kwargs["selected_candidate_ids"],
            "coverage_rate": kwargs["coverage_rate"],
            "note": kwargs["note"],
            "snapshot": kwargs["snapshot"],
            "created_at": "2026-12-06T15:50:00+00:00",
        }

    monkeypatch.setattr(ai_module, "get_db_connection", fake_db_conn)
    monkeypatch.setattr(ai_module, "create_plan", fake_create_plan)

    calls = []

    def fake_call_chat_completions(config, messages, tools=None):
        calls.append({"tools": tools})
        if len(calls) == 1:
            return {
                "choices": [{
                    "message": {
                        "role": "assistant",
                        "content": None,
                        "tool_calls": [
                            {
                                "id": "call_siting_1",
                                "type": "function",
                                "function": {
                                    "name": "generate_siting_plan",
                                    "arguments": '{"max_stations": 2, "scenario": "weekday_morning"}',
                                },
                            },
                            {
                                "id": "call_save_1",
                                "type": "function",
                                "function": {
                                    "name": "save_siting_plan",
                                    "arguments": '{"name": "早高峰双站补盲", "scenario": "weekday_morning", "max_stations": 2}',
                                },
                            },
                        ],
                    },
                }],
            }
        return {
            "choices": [{
                "message": {
                    "role": "assistant",
                    "content": "已为您生成并保存工作日上午 2 站选址方案。",
                },
            }],
        }

    monkeypatch.setattr(ai_module, "_call_chat_completions", fake_call_chat_completions)

    resp = client.post("/api/ai/chat", json={"message": "帮我出个早高峰2站方案并存到方案库"})
    assert resp.status_code == 200
    data = resp.json()
    action_types = [act["type"] for act in data["actions"]]
    assert "siting_plan" in action_types
    assert "plan_saved" in action_types
    saved_act = next(act for act in data["actions"] if act["type"] == "plan_saved")
    assert saved_act["id"] == 88
    assert saved_act["name"] == "早高峰双站补盲"
    assert captured_create["selected_candidate_ids"] == ["zone_center_B", "zone_north_A"]
    assert captured_create["coverage_rate"] == 0.994124


def test_ai_chat_siting_plan_empty_second_reply_does_not_crash(monkeypatch):
    """回归：generate_siting_plan 动作在二次回复为空时不得因缺少 name 键抛 KeyError 500。"""
    monkeypatch.setenv("AI_API_KEY", "test-secret-key")
    monkeypatch.setenv("AI_MODEL", "test-model")
    client = _login_client(monkeypatch)

    calls = []

    def fake_call_chat_completions(config, messages, tools=None):
        calls.append(len(messages))
        if len(calls) == 1:
            return {
                "choices": [{
                    "message": {
                        "role": "assistant",
                        "content": None,
                        "tool_calls": [{
                            "id": "call_siting_empty",
                            "type": "function",
                            "function": {
                                "name": "generate_siting_plan",
                                "arguments": '{"max_stations": 2, "scenario": "weekday_morning"}',
                            },
                        }],
                    },
                }],
            }
        return {"choices": [{"message": {"role": "assistant", "content": ""}}]}

    monkeypatch.setattr(ai_module, "_call_chat_completions", fake_call_chat_completions)
    resp = client.post("/api/ai/chat", json={"message": "推荐 2 个选址"})
    assert resp.status_code == 200
    body = resp.json()
    assert "选址方案" in body["reply"]
    assert body["actions"][0]["type"] == "siting_plan"


def test_ai_chat_routes_tool_calls_to_requested_region(tmp_path, monkeypatch):
    """传入 region 时，AI 对话与 locate_place 应限定在目标研究区内检索坐标，不串回默认魏都区。"""
    import json as _json

    weidu_boundary = {
        "type": "FeatureCollection",
        "features": [{"type": "Feature", "geometry": {"type": "Polygon", "coordinates": [[[113.80, 34.02], [113.82, 34.02], [113.82, 34.04], [113.80, 34.04], [113.80, 34.02]]]}}],
    }
    weidu_pois = {
        "type": "FeatureCollection",
        "features": [{"type": "Feature", "properties": {"name": "魏都测试点", "category": "commercial"}, "geometry": {"type": "Point", "coordinates": [113.81, 34.03]}}],
    }
    zz_boundary = {
        "type": "FeatureCollection",
        "features": [{"type": "Feature", "geometry": {"type": "Polygon", "coordinates": [[[113.78, 34.78], [113.81, 34.78], [113.81, 34.81], [113.78, 34.81], [113.78, 34.78]]]}}],
    }
    zz_pois = {
        "type": "FeatureCollection",
        "features": [{"type": "Feature", "properties": {"name": "龙子湖测试点", "category": "public_service"}, "geometry": {"type": "Point", "coordinates": [113.796, 34.788]}}],
    }

    for rel, obj in (
        ("02_研究区基础数据/boundary/weidu_boundary.geojson", weidu_boundary),
        ("02_研究区基础数据/pois/pois.geojson", weidu_pois),
        ("99_新数据待整理/zz_demo/boundary.geojson", zz_boundary),
        ("99_新数据待整理/zz_demo/pois.geojson", zz_pois),
        ("01_业务数据/managed/regions.json", {
            "default_region": "weidu",
            "regions": {
                "weidu": {"name": "魏都区", "assets": {"boundary": "02_研究区基础数据/boundary/weidu_boundary.geojson", "pois": "02_研究区基础数据/pois/pois.geojson"}},
                "zz_demo": {"name": "龙子湖示范区", "city": "郑州市", "assets": {"boundary": "99_新数据待整理/zz_demo/boundary.geojson", "pois": "99_新数据待整理/zz_demo/pois.geojson"}},
            },
        }),
    ):
        p = tmp_path / rel
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(_json.dumps(obj, ensure_ascii=False), encoding="utf-8")

    monkeypatch.setenv("CHARGELINK_ASSET_ROOT", str(tmp_path))
    monkeypatch.setenv("AI_API_KEY", "test-secret-key")
    monkeypatch.setenv("AI_MODEL", "test-model")
    client = _login_client(monkeypatch)

    seen_systems = []
    calls = []

    def fake_call_chat_completions(config, messages, tools=None):
        seen_systems.append(messages[0]["content"])
        calls.append(len(messages))
        if len(calls) == 1:
            return {
                "choices": [{
                    "message": {
                        "role": "assistant",
                        "content": None,
                        "tool_calls": [{
                            "id": "call_loc_zz",
                            "type": "function",
                            "function": {
                                "name": "locate_place",
                                "arguments": '{"keyword": "龙子湖测试点"}',
                            },
                        }],
                    },
                }],
            }
        return {"choices": [{"message": {"role": "assistant", "content": "已飞往龙子湖测试点。"}}]}

    monkeypatch.setattr(ai_module, "_call_chat_completions", fake_call_chat_completions)
    resp = client.post("/api/ai/chat", json={"message": "飞到龙子湖测试点", "region": "zz_demo"})
    assert resp.status_code == 200
    body = resp.json()
    assert "zz_demo" in seen_systems[0]
    assert body["actions"][0]["type"] == "fly_to"
    assert abs(body["actions"][0]["lng"] - 113.796) < 1e-6
    assert abs(body["actions"][0]["lat"] - 34.788) < 1e-6



def test_ai_has_eight_tools_and_executes_optimize_compare_and_ops(tmp_path, monkeypatch):
    """验证 AI 助手扩展至 8 个工具，且 optimize_siting_plan / compare_regions / inspect_station_ops 均正确执行并返回前端动作。"""
    tool_names = [t["function"]["name"] for t in ai_module.ALL_AI_TOOLS]
    assert len(tool_names) == 8
    assert {"optimize_siting_plan", "compare_regions", "inspect_station_ops"}.issubset(set(tool_names))

    # 准备临时多区资产与模拟数据
    boundary = {
        "type": "FeatureCollection",
        "features": [{
            "type": "Feature",
            "geometry": {
                "type": "Polygon",
                "coordinates": [[[113.80, 34.02], [113.84, 34.02], [113.84, 34.05], [113.80, 34.05], [113.80, 34.02]]],
            },
        }],
    }
    pois = {
        "type": "FeatureCollection",
        "features": [
            {"type": "Feature", "properties": {"name": "商圈A", "category": "commercial"}, "geometry": {"type": "Point", "coordinates": [113.81, 34.03]}},
            {"type": "Feature", "properties": {"name": "社区B", "category": "residential"}, "geometry": {"type": "Point", "coordinates": [113.83, 34.04]}},
        ],
    }
    stations = {
        "type": "FeatureCollection",
        "features": [
            {"type": "Feature", "properties": {"id": "ST_FAULT", "name": "故障站甲", "public_access": True, "gun_count": 8}, "geometry": {"type": "Point", "coordinates": [113.815, 34.032]}},
            {"type": "Feature", "properties": {"id": "ST_OK", "name": "空闲替代站乙", "public_access": True, "gun_count": 12}, "geometry": {"type": "Point", "coordinates": [113.820, 34.033]}},
        ],
    }
    site_l01 = {
        "candidates": [
            {"id": "C1", "code": "A", "shortName": "候选东站", "gridId": "H001", "zoneId": "zone_east", "feasible": True, "coordinates": [113.82, 34.035]},
            {"id": "C2", "code": "B", "shortName": "候选北站", "gridId": "H002", "zoneId": "zone_north", "feasible": True, "coordinates": [113.83, 34.045]},
        ],
        "gridBaselines": {
            "H001": {"baselineCovered": False, "baselineMinutes": 14.0},
            "H002": {"baselineCovered": False, "baselineMinutes": 15.0},
        },
        "candidateTravelMinutes": {
            "C1": {"H001": 6.0},
            "C2": {"H002": 7.0},
        },
    }
    summary_json = {
        "version": "1.0",
        "region_id": "weidu",
        "area_km2": 88.5,
        "grid_count": 182,
        "poi_count": 2,
        "station_count": 2,
        "scenarios": {
            "weekday_morning": {
                "voronoi_area_coverage_pct": 84.0,
                "blind_grid_count": 12,
                "demand_coverage_baseline_pct": 79.0,
                "demand_coverage_after_2_pct": 91.5,
                "two_station_gain_pct": 12.5,
                "recommended_2_sites": ["候选东站", "候选北站"],
            },
        },
    }

    def _w(rel: str, obj: dict) -> None:
        p = tmp_path / rel
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(json.dumps(obj, ensure_ascii=False), encoding="utf-8")

    _w("02_研究区基础数据/boundary/weidu_boundary.geojson", boundary)
    _w("02_研究区基础数据/pois/pois.geojson", pois)
    _w("99_新数据待整理/魏都区充电站247情景补全_S04_20261122/charging_stations_247_s04_enriched.geojson", stations)
    _w("99_新数据待整理/魏都区新增选址候选与10分钟耗时_L01_20261204_v3/site_selection_10min_weekday_morning.json", site_l01)
    _w("99_新数据待整理/weidu_summary/region_summary.json", summary_json)
    _w(
        "01_业务数据/managed/regions.json",
        {
            "default_region": "weidu",
            "regions": {
                "weidu": {
                    "name": "魏都区",
                    "city": "许昌市",
                    "assets": {
                        "boundary": "02_研究区基础数据/boundary/weidu_boundary.geojson",
                        "pois": "02_研究区基础数据/pois/pois.geojson",
                        "stations": "99_新数据待整理/魏都区充电站247情景补全_S04_20261122/charging_stations_247_s04_enriched.geojson",
                        "siteSelectionPattern": "99_新数据待整理/魏都区新增选址候选与10分钟耗时_L01_20261204_v3/site_selection_10min_{scenario}.json",
                        "regionSummary": "99_新数据待整理/weidu_summary/region_summary.json",
                    },
                },
            },
        },
    )
    monkeypatch.setenv("CHARGELINK_ASSET_ROOT", str(tmp_path))

    # 1) optimize_siting_plan：预算 130 万仅允许建 1 座标准站（每站 ~110–121 万），并返回 exact comparison
    opt_res, opt_actions = ai_module._execute_tool_call(
        {
            "function": {
                "name": "optimize_siting_plan",
                "arguments": json.dumps({
                    "scenario": "weekday_morning",
                    "max_stations": 3,
                    "max_budget_wan": 130,
                    "station_tier": "standard",
                }),
            },
        },
        region="weidu",
    )
    assert opt_res["ok"] is True
    assert len(opt_res["sites"]) == 1
    assert opt_res["comparison"] is not None
    assert opt_actions[0]["type"] == "siting_optimize"

    # 2) compare_regions：命中 region_summary.json 并返回 region_compare 动作
    cmp_res, cmp_actions = ai_module._execute_tool_call(
        {"function": {"name": "compare_regions", "arguments": json.dumps({"scenario": "weekday_morning"})}},
        region="weidu",
    )
    assert cmp_res["ok"] is True
    assert cmp_res["regions"][0]["two_station_gain_pct"] == 12.5
    assert cmp_actions[0]["type"] == "region_compare"

    # 3) inspect_station_ops：聚合故障封枪工单并推荐未异常的「空闲替代站乙」
    class _FakeDbCtx:
        def __enter__(self):
            return object()

        def __exit__(self, *_args):
            return False

    monkeypatch.setattr(ai_module, "get_db_connection", lambda: _FakeDbCtx())
    monkeypatch.setattr(
        ai_module,
        "list_error_reports",
        lambda _conn, status=None, **_kw: {
            "items": [
                {
                    "id": 9,
                    "station_id": "ST_FAULT",
                    "station_name": "故障站甲",
                    "bay_id": "03",
                    "bay_sealed": True,
                    "fault_labels": ["枪头故障"],
                    "lng": 113.815,
                    "lat": 34.032,
                },
            ] if status == "pending" else [],
        },
    )
    ops_res, ops_actions = ai_module._execute_tool_call(
        {"function": {"name": "inspect_station_ops", "arguments": json.dumps({"only_sealed": True})}},
        region="weidu",
    )
    assert ops_res["ok"] is True
    assert ops_res["sealed_bay_count"] == 1
    assert ops_res["stations"][0]["station_id"] == "ST_FAULT"
    assert ops_res["stations"][0]["diversion_stations"][0]["station_id"] == "ST_OK"
    assert ops_actions[0]["type"] == "station_ops"


def test_build_weighted_siting_inputs_preserves_gt10min_baselines_and_excludes_distant_snap(monkeypatch):
    """回归：阈值 > 10 分钟时保留 routeStatus='ok' 的基线耗时，同时屏蔽 distant_snap 伪可达。"""
    monkeypatch.setattr(
        ai_module,
        "get_scenario_demand_snapshot",
        lambda *_a, **_kw: {
            "ok": True,
            "details_by_grid_id": {
                "G_OK_11": {"demand_index": 50.0},
                "G_DISTANT": {"demand_index": 40.0},
                "G_UNREACH": {"demand_index": 30.0},
            },
        },
    )
    l01_raw = {
        "gridBaselines": {
            "G_OK_11": {"baselineCovered": False, "baselineMinutes": 11.2, "routeStatus": "ok"},
            "G_DISTANT": {"baselineCovered": False, "baselineMinutes": 6.3, "routeStatus": "distant_snap"},
            "G_UNREACH": {"baselineCovered": False, "baselineMinutes": None, "routeStatus": "unreachable"},
        },
        "candidates": [
            {"id": "C1", "coordinates": [113.82, 34.03], "feasible": True},
        ],
        "candidateTravelMinutes": {
            "C1": {"G_OK_11": 5.0, "G_DISTANT": 5.0, "G_UNREACH": 5.0},
        },
    }

    grids_12, _, _, weighted_12 = ai_module.build_weighted_siting_inputs(
        l01_raw,
        "weekday_night",
        threshold_minutes=12.0,
    )
    by_id = {g.grid_id: g for g in grids_12}
    assert weighted_12 is True
    assert by_id["G_OK_11"].baseline_travel_minutes == 11.2
    assert by_id["G_DISTANT"].baseline_travel_minutes is None
    assert by_id["G_UNREACH"].baseline_travel_minutes is None
    assert ai_module._REJECT_REASON_LABELS["total_transformer_exceeded"] == "超出配变总容量上限"
    assert "missing_capex_for_budget" in ai_module._REJECT_REASON_LABELS
    assert "missing_transformer_load" in ai_module._REJECT_REASON_LABELS
