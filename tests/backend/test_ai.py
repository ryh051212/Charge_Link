"""AI 助手路由、需求口径对齐与扩展工具单元测试。"""
from contextlib import contextmanager

from fastapi.testclient import TestClient

from backend import ai as ai_module
from backend import main as main_module
from backend.auth import clear_all_sessions_for_test
from backend.db import DatabaseUnavailableError
from backend.demand import get_scenario_demand_snapshot


def _login_client(monkeypatch) -> TestClient:
    clear_all_sessions_for_test()
    monkeypatch.setenv("ADMIN_USERNAME", "admin")
    monkeypatch.setenv("ADMIN_PASSWORD", "charge2026")
    client = TestClient(main_module.app)
    resp = client.post("/api/login", json={"username": "admin", "password": "charge2026"})
    assert resp.status_code == 200
    return client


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
    """后端 500m 需求快照应与前端 gridDemand.js 严格同口径（182 格、均值 7.1、H114 最高 31.0）。"""
    snap = get_scenario_demand_snapshot("weekday_morning")
    assert snap["ok"] is True
    assert snap["total_grid_count"] == 182
    assert snap["district_mean_index"] == 7.1
    assert snap["details_by_grid_id"]["H114"]["demand_index"] == 31.0
    assert snap["details_by_grid_id"]["H149"]["demand_index"] == 30.4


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
    """真实 L01 数据加权选址：应与前端工作台口径完全对齐（97.8527% -> 99.0543%，优先选中 zone_center_B）。"""
    plan = ai_module.run_siting_plan_for_ai(max_stations=2, scenario="weekday_morning")
    assert plan["ok"] is True
    assert plan["scenario"] == "weekday_morning"
    assert plan["demand_weighted"] is True
    assert plan["demand_basis"] == "estimated_demand"
    assert plan["baseline_coverage_rate"] == 0.978527
    assert plan["final_coverage_rate"] == 0.990543
    assert len(plan["sites"]) == 2
    assert plan["sites"][0]["id"] == "zone_center_B"
    assert plan["sites"][0]["marginal_gain"] == 14.8
    assert plan["sites"][1]["id"] == "zone_north_A"
    assert plan["sites"][1]["marginal_gain"] == 0.7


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
    assert blind["grids"][0]["demand_index"] == 14.8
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
    assert captured_create["coverage_rate"] == 0.990543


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
