"""AI 助手服务层：读取环境配置、调度本地地理/需求/选址/方案库工具及兼容 OpenAI 的大模型对话。"""
import json
import math
import os
from pathlib import Path
import threading
from typing import Any

from dotenv import load_dotenv
import httpx
import psycopg2

from backend.db import DatabaseUnavailableError, get_db_connection
from backend.demand import (
    find_grid_containing_point,
    get_scenario_demand_snapshot,
)
from backend.error_reports import list_error_reports
from backend.paths import (
    DEFAULT_REGION_ID,
    SCENARIO_KEYS,
    asset_root,
    is_valid_region_id,
    list_regions_summary,
    load_regions_registry,
    resolve_region_asset_file,
    resolve_scenario_asset_key,
)
from backend.plans import create_plan
from backend.siting import (
    SitingCandidateInput,
    SitingConstraints,
    SitingGridInput,
    compare_greedy_and_exact_siting,
    solve_greedy_max_coverage,
)
from backend.spatial import (
    find_nearby_stations,
    find_nearby_stations_from_geojson,
    parse_station_features,
)

_BACKEND_DIR = Path(__file__).resolve().parent
load_dotenv(_BACKEND_DIR / ".env.local", override=False)

DEFAULT_AI_BASE_URL = "https://api.deepseek.com/v1"
DEFAULT_AI_MODEL = "deepseek-chat"
DEFAULT_AI_TIMEOUT_SECONDS = 30.0
DEFAULT_FLY_ZOOM = 16
EARTH_RADIUS_M = 6371008.8
MAX_TOOL_ROUNDS = 3

SYSTEM_PROMPT = (
    "你是 ChargeLink 新能源充电设施规划与投决空间工作台的空间副驾驶「小可儿」。"
    "用简洁、友好的纯文本中文回答，不使用 Markdown。只使用本轮提供的工具。\n"
    "1) 有预算、配变容量或高峰排队约束，或要比较贪心解与全局精确最优解的 Gap 时，必须调用 optimize_siting_plan。\n"
    "2) 生成无上述硬约束的常规补盲选址方案时，调用 generate_siting_plan。\n"
    "3) 查询高需求热点、网格需求指数、POI 结构或 10 分钟覆盖盲区时，必须调用 inspect_grid_demand。\n"
    "4) 比较多个研究区的覆盖率、盲区与补盲效益时，必须调用 compare_regions。\n"
    "5) 仅在用户明确要求保存方案时调用 save_siting_plan；尚无候选站点时先生成方案。\n"
    "6) 定位地点或站点时必须调用 locate_place 查询真实坐标；查询周边充电站、距离、快慢充数量或公开状态时，"
    "必须调用 query_nearby_stations。\n"
    "7) 仅在用户明确询问故障、封枪、运维异常或邻站承接时，才调用 inspect_station_ops。\n"
    "严守 null ≠ 0，缺失值不按零计算或展示。不编造经纬度、ROI 或 IRR 数值。"
    "涉及自定义五项投资报价或 IRR 灵敏度调参时，提示用户在「新增选址 → 成本回本 → 财务调参」联动复算。"
)

SCENARIO_LABELS: dict[str, str] = {
    "weekday_early_morning": "工作日凌晨",
    "weekday_morning": "工作日上午",
    "weekday_afternoon": "工作日下午",
    "weekday_night": "工作日夜间",
    "weekend_early_morning": "周末凌晨",
    "weekend_morning": "周末上午",
    "weekend_afternoon": "周末下午",
    "weekend_night": "周末夜间",
}

LOCATE_PLACE_TOOL: dict[str, Any] = {
    "type": "function",
    "function": {
        "name": "locate_place",
        "description": "在当前研究区本地 POI 与充电站库中检索指定地点的真实 WGS84 经纬度坐标。",
        "parameters": {
            "type": "object",
            "properties": {
                "keyword": {
                    "type": "string",
                    "description": "要查找的地点名称或关键词，例如：许昌学院、胖东来、许昌站",
                },
            },
            "required": ["keyword"],
        },
    },
}

QUERY_NEARBY_STATIONS_TOOL: dict[str, Any] = {
    "type": "function",
    "function": {
        "name": "query_nearby_stations",
        "description": "查询指定地点关键词或 WGS84 经纬度周边半径内的充电站列表（优先使用 PostGIS 球面米距检索，数据库离线时回退本地 GeoJSON）。",
        "parameters": {
            "type": "object",
            "properties": {
                "keyword": {
                    "type": "string",
                    "description": "参考地点名称或关键词，如「许昌学院」「胖东来」；与 lng/lat 二选一提供",
                },
                "lng": {
                    "type": "number",
                    "description": "查询中心经度（WGS84）",
                },
                "lat": {
                    "type": "number",
                    "description": "查询中心纬度（WGS84）",
                },
                "radius_m": {
                    "type": "number",
                    "description": "搜索半径（米，100..10000，默认 1000）",
                },
                "public_only": {
                    "type": "boolean",
                    "description": "是否仅返回公开可用的充电站，默认 false",
                },
                "limit": {
                    "type": "integer",
                    "description": "最多返回站点数（1..10，默认 5）",
                },
            },
            "required": [],
        },
    },
}

INSPECT_GRID_DEMAND_TOOL: dict[str, Any] = {
    "type": "function",
    "function": {
        "name": "inspect_grid_demand",
        "description": "查询魏都区 500m 网格在指定情景下的充电需求指数、车主规模、POI 结构及 10 分钟覆盖盲区情况。",
        "parameters": {
            "type": "object",
            "properties": {
                "scenario": {
                    "type": "string",
                    "enum": list(SCENARIO_KEYS),
                    "description": "分析情景，默认 weekday_morning",
                },
                "grid_id": {
                    "type": "string",
                    "description": "要查询的特定网格编号，例如 H149、H114；不传则按需求排序返回热点榜单",
                },
                "keyword": {
                    "type": "string",
                    "description": "可选地点关键词（如「许昌学院」），自动定位其所在的 500m 网格并查询详情",
                },
                "blind_only": {
                    "type": "boolean",
                    "description": "查询榜单时是否只看当前 10 分钟未覆盖盲区网格，默认 false",
                },
                "top_n": {
                    "type": "integer",
                    "description": "返回高需求网格数量（1..10，默认 5）",
                },
            },
            "required": [],
        },
    },
}

GENERATE_SITING_PLAN_TOOL: dict[str, Any] = {
    "type": "function",
    "function": {
        "name": "generate_siting_plan",
        "description": "基于许昌市魏都区 L01 真实 10 分钟路网与前端同口径 S04 需求权重，运行最大覆盖贪心算法生成新建充电站选址方案。",
        "parameters": {
            "type": "object",
            "properties": {
                "max_stations": {
                    "type": "integer",
                    "description": "最多新增的充电站数量（1 到 5 之间，默认 3）",
                },
                "scenario": {
                    "type": "string",
                    "enum": list(SCENARIO_KEYS),
                    "description": "分析情景：weekday_early_morning / weekday_morning / weekday_afternoon / weekday_night / weekend_early_morning / weekend_morning / weekend_afternoon / weekend_night",
                },
                "threshold_minutes": {
                    "type": "number",
                    "description": "10 分钟车程覆盖阈值（默认 10.0）",
                },
            },
            "required": [],
        },
    },
}

SAVE_SITING_PLAN_TOOL: dict[str, Any] = {
    "type": "function",
    "function": {
        "name": "save_siting_plan",
        "description": "将选址方案保存到 PostgreSQL 数据库方案库中（对应 /api/plans）。",
        "parameters": {
            "type": "object",
            "properties": {
                "name": {
                    "type": "string",
                    "description": "方案名称（1..100 字），如：工作日上午三站补盲方案",
                },
                "scenario": {
                    "type": "string",
                    "enum": list(SCENARIO_KEYS),
                    "description": "所属情景键，默认 weekday_morning",
                },
                "selected_candidate_ids": {
                    "type": "array",
                    "items": {"type": "string"},
                    "description": "选中的候选点 id 列表（来自 generate_siting_plan 返回的 sites[].id）；若未传则按参数自动求解后保存",
                },
                "threshold_minutes": {
                    "type": "number",
                    "description": "车程阈值（分钟，默认 10.0）",
                },
                "max_stations": {
                    "type": "integer",
                    "description": "预算站数（1..20，默认 3）",
                },
                "coverage_rate": {
                    "type": "number",
                    "description": "可选 0..1 之间最终覆盖率；不传则自动依据当前需求权重复算",
                },
                "note": {
                    "type": "string",
                    "description": "可选方案备注说明",
                },
            },
            "required": ["name"],
        },
    },
}

OPTIMIZE_SITING_PLAN_TOOL: dict[str, Any] = {
    "type": "function",
    "function": {
        "name": "optimize_siting_plan",
        "description": "在总预算（万元）、配变总负荷（kVA）与高峰排队上限（分钟）等工程硬约束下运行选址优化，并与分支定界全局精确最优解对比回报 Optimality Gap。",
        "parameters": {
            "type": "object",
            "properties": {
                "scenario": {
                    "type": "string",
                    "enum": list(SCENARIO_KEYS),
                    "description": "分析情景，默认 weekday_morning",
                },
                "max_stations": {
                    "type": "integer",
                    "description": "最多新增站数（1..5，默认 3）",
                },
                "threshold_minutes": {
                    "type": "number",
                    "description": "车程覆盖阈值（分钟，默认 10.0）",
                },
                "max_budget_wan": {
                    "type": "number",
                    "description": "可选总建设预算上限（万元），例如 250",
                },
                "max_total_transformer_kva": {
                    "type": "number",
                    "description": "可选新增配变总容量上限（kVA），例如 1600",
                },
                "max_queue_minutes": {
                    "type": "number",
                    "description": "可选单站高峰排队时长上限（分钟），例如 8",
                },
                "station_tier": {
                    "type": "string",
                    "enum": ["micro", "standard", "hub"],
                    "description": "拟建站型规模：micro（微型4枪60kW）/ standard（标准10枪120kW，默认）/ hub（大型20枪240kW）",
                },
            },
            "required": [],
        },
    },
}

COMPARE_REGIONS_TOOL: dict[str, Any] = {
    "type": "function",
    "function": {
        "name": "compare_regions",
        "description": "横向对比平台已注册的多个研究区/城市在指定情景下的空间面积、网格与站点规模、10 分钟覆盖率、盲区数量及推荐新增 2 站的边际增益。",
        "parameters": {
            "type": "object",
            "properties": {
                "scenario": {
                    "type": "string",
                    "enum": list(SCENARIO_KEYS),
                    "description": "对比情景键，默认 weekday_morning",
                },
                "region_ids": {
                    "type": "array",
                    "items": {"type": "string"},
                    "description": "可选，只对比指定的研究区 ID 列表；不传则对比全部已注册研究区",
                },
            },
            "required": [],
        },
    },
}

INSPECT_STATION_OPS_TOOL: dict[str, Any] = {
    "type": "function",
    "function": {
        "name": "inspect_station_ops",
        "description": "查询当前研究区存在未解决报错单或已封枪的高故障充电站态势，并自动就近推荐可用的备用充电站与直线距离。",
        "parameters": {
            "type": "object",
            "properties": {
                "station_keyword": {
                    "type": "string",
                    "description": "可选站点名称关键词，不传则按未解决故障数与封枪数降序返回重点异常站",
                },
                "only_sealed": {
                    "type": "boolean",
                    "description": "是否仅返回存在已封枪（bay_sealed=true）的站点，默认 false",
                },
                "limit": {
                    "type": "integer",
                    "description": "最多返回异常站点数（1..10，默认 5）",
                },
            },
            "required": [],
        },
    },
}

PLANNING_AI_TOOLS: list[dict[str, Any]] = [
    OPTIMIZE_SITING_PLAN_TOOL,
    GENERATE_SITING_PLAN_TOOL,
    INSPECT_GRID_DEMAND_TOOL,
    COMPARE_REGIONS_TOOL,
    SAVE_SITING_PLAN_TOOL,
    LOCATE_PLACE_TOOL,
    QUERY_NEARBY_STATIONS_TOOL,
]
ALL_AI_TOOLS = [*PLANNING_AI_TOOLS, INSPECT_STATION_OPS_TOOL]
OPS_KEYWORDS = ("故障", "报错", "封枪", "锁桩", "运维", "坏桩", "异常站", "巡检", "维修", "工单", "承接")


def select_ai_tools(message: str, context_tab: str | None = None) -> list[dict[str, Any]]:
    """只看当前页签和本轮提问，避免历史查障对话影响后续规划。"""
    if context_tab == "inbox" or any(keyword in message for keyword in OPS_KEYWORDS):
        return ALL_AI_TOOLS
    return PLANNING_AI_TOOLS


class AiConfigError(RuntimeError):
    """AI 接口密钥或基础地址未配置时抛出，由接口层统一转成 HTTP 503。"""


class AiUpstreamError(RuntimeError):
    """调用上游大模型接口超时、断网或返回异常状态时抛出，由接口层统一转成 HTTP 502。"""


def _load_ai_config() -> dict[str, str]:
    """读取环境变量中的 AI 配置（.env.local 已在模块导入时加载）。"""
    api_key = os.getenv("AI_API_KEY", "").strip()
    if not api_key:
        raise AiConfigError("AI 服务尚未配置密钥，请在 backend/.env.local 中设置 AI_API_KEY")

    base_url = (os.getenv("AI_BASE_URL", DEFAULT_AI_BASE_URL).strip() or DEFAULT_AI_BASE_URL).rstrip("/")
    model = os.getenv("AI_MODEL", DEFAULT_AI_MODEL).strip() or DEFAULT_AI_MODEL
    return {
        "api_key": api_key,
        "base_url": base_url,
        "model": model,
    }


def _extract_point_records(
    asset_key: str,
    kind: str,
    region: str | None = None,
) -> list[dict[str, Any]]:
    """从受控 GeoJSON 资产文件中提取可检索的点位名称与 WGS84 坐标。"""
    file_path = resolve_region_asset_file(region, asset_key)
    if file_path is None or not file_path.is_file():
        return []

    try:
        payload = json.loads(file_path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return []

    records: list[dict[str, Any]] = []
    for feature in payload.get("features") or []:
        geometry = feature.get("geometry") or {}
        if geometry.get("type") != "Point":
            continue
        coords = geometry.get("coordinates") or []
        if len(coords) < 2:
            continue
        lng, lat = coords[0], coords[1]
        if (
            isinstance(lng, bool)
            or isinstance(lat, bool)
            or not isinstance(lng, (int, float))
            or not isinstance(lat, (int, float))
            or not math.isfinite(lng)
            or not math.isfinite(lat)
        ):
            continue

        props = feature.get("properties") or {}
        name = str(props.get("name") or props.get("title") or "").strip()
        if not name:
            continue
        category = str(props.get("category") or props.get("type") or props.get("operator") or kind).strip()
        records.append({
            "name": name,
            "kind": kind,
            "category": category,
            "lng": float(lng),
            "lat": float(lat),
        })
    return records


_places_cache_lock = threading.Lock()
_places_cache_root: str | None = None
_places_cache_by_region: dict[tuple[str, str], tuple[dict[str, Any], ...]] = {}


def _resolve_effective_region_id(region: str | None) -> str:
    default_region, _ = load_regions_registry()
    cleaned = (region or "").strip()
    return cleaned or default_region or DEFAULT_REGION_ID


def _load_searchable_places(region: str | None = None) -> tuple[dict[str, Any], ...]:
    """按资产根目录与研究区隔离缓存本地 POI 与去重充电站记录；去重站缺失时回退全量站点，全空不永久缓存。"""
    global _places_cache_root
    current_root = str(asset_root())
    effective_region = _resolve_effective_region_id(region)
    _, registry = load_regions_registry()
    version = registry.get(effective_region, {}).get("asset_version") or "baseline"
    cache_key = (effective_region, version)
    with _places_cache_lock:
        if _places_cache_root == current_root and cache_key in _places_cache_by_region:
            return _places_cache_by_region[cache_key]

    pois = _extract_point_records("pois", "poi", region=effective_region)
    stations = _extract_point_records("stationsDedup", "station", region=effective_region)
    if not stations:
        stations = _extract_point_records("stations", "station", region=effective_region)
    combined = tuple([*pois, *stations])
    if combined:
        with _places_cache_lock:
            if _places_cache_root != current_root:
                _places_cache_by_region.clear()
                _places_cache_root = current_root
            for previous in list(_places_cache_by_region):
                if previous[0] == effective_region:
                    del _places_cache_by_region[previous]
            _places_cache_by_region[cache_key] = combined
    return combined


def search_local_places(
    keyword: str,
    limit: int = 5,
    region: str | None = None,
) -> list[dict[str, Any]]:
    """按关键词在本地 POI 与充电站中检索匹配地点（精确与前缀匹配优先）。"""
    normalized = "".join(keyword.strip().lower().split())
    if not normalized:
        return []

    scored: list[tuple[tuple[int, int, int], dict[str, Any]]] = []
    for item in _load_searchable_places(region=region):
        name_norm = "".join(item["name"].lower().split())
        if normalized not in name_norm:
            continue
        exact_rank = 0 if name_norm == normalized else 1
        prefix_rank = 0 if name_norm.startswith(normalized) else 1
        scored.append(((exact_rank, prefix_rank, len(name_norm)), item))

    scored.sort(key=lambda pair: pair[0])
    return [pair[1] for pair in scored[:max(1, limit)]]


_find_nearby_stations_from_geojson = find_nearby_stations_from_geojson


def query_nearby_stations_for_ai(
    *,
    keyword: str = "",
    lng: float | None = None,
    lat: float | None = None,
    radius_m: float = 1000.0,
    public_only: bool = False,
    limit: int = 5,
    region: str | None = None,
) -> dict[str, Any]:
    """查询指定地点或坐标附近的充电站（优先走 PostGIS 按 region_id 隔离检索，不可用或未入库时安全回退 GeoJSON）。"""
    safe_radius = max(100.0, min(10000.0, _safe_float(radius_m, 1000.0)))
    safe_limit = max(1, min(10, _safe_int(limit, 5)))
    center_name = ""

    cleaned_kw = str(keyword or "").strip()
    if cleaned_kw:
        matches = search_local_places(cleaned_kw, limit=1, region=region)
        if not matches:
            return {"ok": False, "error": f"未找到与「{cleaned_kw}」匹配的地点或充电站"}
        center_name = matches[0]["name"]
        lng = matches[0]["lng"]
        lat = matches[0]["lat"]

    if lng is None or lat is None or not (math.isfinite(lng) and math.isfinite(lat)):
        return {"ok": False, "error": "请提供有效的地点关键词或经纬度坐标"}
    if not (-180.0 <= lng <= 180.0 and -90.0 <= lat <= 90.0):
        return {"ok": False, "error": "经纬度超出合法范围"}

    default_region, _ = load_regions_registry()
    effective_region = _resolve_effective_region_id(region)

    source = "postgis"
    items: list[dict[str, Any]] = []
    db_queried_ok = False
    try:
        with get_db_connection() as conn:
            items = find_nearby_stations(
                conn,
                lng=float(lng),
                lat=float(lat),
                radius_m=safe_radius,
                limit=safe_limit,
                public_only=bool(public_only),
                region_id=effective_region,
            )
            db_queried_ok = True
    except (DatabaseUnavailableError, psycopg2.Error):
        items = []

    # 数据库不可用时强制回退 GeoJSON；非默认区在 PostGIS 查无结果时（可能尚未导入该区站点）亦尝试回退
    if not db_queried_ok or (not items and effective_region != default_region):
        fallback_items = _find_nearby_stations_from_geojson(
            lng=float(lng),
            lat=float(lat),
            radius_m=safe_radius,
            limit=safe_limit,
            public_only=bool(public_only),
            region=effective_region,
        )
        if not db_queried_ok or fallback_items:
            items = fallback_items
            source = "geojson_fallback"

    return {
        "ok": True,
        "source": source,
        "center": {
            "name": center_name or f"{lng:.4f}, {lat:.4f}",
            "lng": round(float(lng), 6),
            "lat": round(float(lat), 6),
        },
        "radius_m": round(safe_radius, 1),
        "public_only": bool(public_only),
        "total": len(items),
        "stations": items,
    }


def _load_l01_scenario_json(
    scenario: str,
    region: str | None = None,
) -> tuple[str, dict[str, Any] | None, str | None]:
    asset_key = resolve_scenario_asset_key("siteSelection", scenario, "weekday_morning")
    actual_scenario = asset_key.removeprefix("siteSelection_")
    file_path = resolve_region_asset_file(region, asset_key)
    if file_path is None or not file_path.is_file():
        return actual_scenario, None, f"未找到情景选址数据：{asset_key}"
    try:
        raw = json.loads(file_path.read_text(encoding="utf-8"))
        return actual_scenario, raw, None
    except (OSError, ValueError) as exc:
        return actual_scenario, None, f"读取情景选址数据失败：{exc}"


def inspect_grid_demand_for_ai(
    *,
    scenario: str = "weekday_morning",
    grid_id: str = "",
    keyword: str = "",
    blind_only: bool = False,
    top_n: int = 5,
    region: str | None = None,
) -> dict[str, Any]:
    """查询指定情景下的网格需求指数、车主规模与 10 分钟覆盖盲区情况。"""
    actual_scenario, l01_raw, _ = _load_l01_scenario_json(scenario, region=region)
    snap = get_scenario_demand_snapshot(actual_scenario, region=region)
    if not snap.get("ok"):
        return {"ok": False, "error": snap.get("error") or "需求数据暂未就绪"}

    details_map: dict[str, dict[str, Any]] = snap["details_by_grid_id"]
    grid_baselines: dict[str, dict[str, Any]] = (l01_raw or {}).get("gridBaselines") or {}

    target_grid_id = str(grid_id or "").strip().upper()
    cleaned_kw = str(keyword or "").strip()
    if not target_grid_id and cleaned_kw:
        matches = search_local_places(cleaned_kw, limit=1, region=region)
        if not matches:
            return {"ok": False, "error": f"未找到与「{cleaned_kw}」匹配的地点"}
        found_gid = find_grid_containing_point(
            matches[0]["lng"],
            matches[0]["lat"],
            actual_scenario,
            region=region,
        )
        if not found_gid:
            return {"ok": False, "error": f"「{matches[0]['name']}」位于当前研究区 500m 需求网格范围之外"}
        target_grid_id = found_gid

    def format_grid_entry(detail: dict[str, Any]) -> dict[str, Any]:
        gid = detail["grid_id"]
        base = grid_baselines.get(gid) or {}
        covered = base.get("baselineCovered") is True
        minutes = base.get("baselineMinutes")
        return {
            "grid_id": gid,
            "lng": detail["lng"],
            "lat": detail["lat"],
            "demand_index": detail["demand_index"],
            "demand_rank": detail["demand_rank"],
            "total_grid_count": snap["total_grid_count"],
            "estimated_owner_scale": detail["estimated_owner_scale"],
            "poi_count": detail["poi_count"],
            "sample_pois": detail["sample_pois"],
            "station_count": detail["station_count"],
            "dominant_zone": detail["dominant_zone"],
            "baseline_covered": covered,
            "baseline_minutes": round(float(minutes), 1) if isinstance(minutes, (int, float)) else None,
        }

    if target_grid_id:
        detail = details_map.get(target_grid_id)
        if not detail:
            return {"ok": False, "error": f"未找到网格编号 {target_grid_id}"}
        item = format_grid_entry(detail)
        return {
            "ok": True,
            "mode": "single_grid",
            "scenario": actual_scenario,
            "scenario_label": SCENARIO_LABELS.get(actual_scenario, actual_scenario),
            "district_mean_index": snap["district_mean_index"],
            "grids": [item],
        }

    safe_top = max(1, min(10, int(top_n or 5)))
    candidates = list(details_map.values())
    if blind_only and grid_baselines:
        candidates = [
            item for item in candidates
            if grid_baselines.get(item["grid_id"], {}).get("baselineCovered") is not True
        ]

    candidates.sort(
        key=lambda item: (-item["demand_index"], -item["estimated_owner_scale"], item["grid_id"])
    )
    return {
        "ok": True,
        "mode": "ranking",
        "scenario": actual_scenario,
        "scenario_label": SCENARIO_LABELS.get(actual_scenario, actual_scenario),
        "blind_only": bool(blind_only),
        "district_mean_index": snap["district_mean_index"],
        "total_matching_grids": len(candidates),
        "grids": [format_grid_entry(item) for item in candidates[:safe_top]],
    }


def _resolve_baseline_travel_minutes(info: dict[str, Any], threshold_minutes: float = 10.0) -> tuple[float | None, bool]:
    """与前端 siteSelection.js 同口径解析网格基线车程（分钟）及在指定阈值下是否已覆盖。"""
    if not isinstance(info, dict):
        return None, False
    if info.get("routeStatus") == "distant_snap":
        return None, False

    raw_minutes = info.get("baselineMinutes")
    has_finite_minutes = (
        isinstance(raw_minutes, (int, float))
        and not isinstance(raw_minutes, bool)
        and math.isfinite(raw_minutes)
        and raw_minutes >= 0
    )
    baseline_min: float | None
    if has_finite_minutes:
        baseline_min = float(raw_minutes)
    elif info.get("baselineCovered") is True:
        baseline_min = 0.0
    else:
        baseline_min = None

    if abs(threshold_minutes - 10.0) < 1e-6 and isinstance(info.get("baselineCovered"), bool):
        is_covered = info["baselineCovered"]
        if not is_covered and baseline_min is not None and baseline_min <= 10.0:
            baseline_min = None
        return baseline_min, is_covered

    is_covered = baseline_min is not None and baseline_min <= threshold_minutes
    return baseline_min, is_covered


def build_weighted_siting_inputs(
    l01_raw: dict[str, Any],
    actual_scenario: str,
    region: str | None = None,
    *,
    require_coordinates: bool = True,
    threshold_minutes: float = 10.0,
) -> tuple[list[SitingGridInput], list[SitingCandidateInput], dict[str, dict[str, Any]], bool]:
    """构建与前端 siteSelection.js 同口径的需求加权选址输入（缺少需求数据时回退等权）。"""
    grid_baselines = l01_raw.get("gridBaselines") or {}
    candidates_raw = l01_raw.get("candidates") or []
    travel_map = l01_raw.get("candidateTravelMinutes") or {}
    safe_threshold = (
        float(threshold_minutes)
        if isinstance(threshold_minutes, (int, float))
        and not isinstance(threshold_minutes, bool)
        and math.isfinite(threshold_minutes)
        and threshold_minutes > 0
        else 10.0
    )

    snap = get_scenario_demand_snapshot(actual_scenario, region=region)
    demand_map: dict[str, float] = {}
    if snap.get("ok"):
        demand_map = {
            gid: float(detail.get("demand_index") or 0.0)
            for gid, detail in snap["details_by_grid_id"].items()
        }

    resolved_baselines: dict[str, tuple[float | None, bool]] = {
        str(gid): _resolve_baseline_travel_minutes(info, safe_threshold)
        for gid, info in grid_baselines.items()
    }
    total_demand = sum(max(0.0, demand_map.get(gid, 0.0)) for gid in resolved_baselines)
    blind_demand = sum(
        max(0.0, demand_map.get(gid, 0.0))
        for gid, (_, is_covered) in resolved_baselines.items()
        if not is_covered
    )
    has_any_blind = any(not is_covered for _, is_covered in resolved_baselines.values())
    use_demand_weight = bool(demand_map) and total_demand > 1e-6 and (not has_any_blind or blind_demand > 1e-6)

    grids: list[SitingGridInput] = []
    for gid, (baseline_min, _) in resolved_baselines.items():
        weight = max(0.0, float(demand_map.get(gid, 0.0))) if use_demand_weight else 1.0
        grids.append(SitingGridInput(grid_id=gid, demand=weight, baseline_travel_minutes=baseline_min))

    candidate_by_id: dict[str, dict[str, Any]] = {}
    candidates: list[SitingCandidateInput] = []
    for cand in candidates_raw:
        if cand.get("feasible") is False:
            continue
        cid = str(cand.get("id") or "").strip()
        coords = cand.get("coordinates") or []
        if not cid or (require_coordinates and len(coords) < 2):
            continue
        candidate_by_id[cid] = cand
        raw_times = travel_map.get(cid) or {}
        times = {
            str(gid): (float(val) if isinstance(val, (int, float)) else None)
            for gid, val in raw_times.items()
        }
        candidates.append(SitingCandidateInput(candidate_id=cid, travel_minutes_by_grid=times))

    return grids, candidates, candidate_by_id, use_demand_weight


_build_weighted_siting_inputs = build_weighted_siting_inputs


def _coverage_snapshot(grids, candidates, selected_ids, weighted, scenario, region, limit):
    """保留两套分子与分母，等权补盲时不把网格数当成需求。"""
    region_id = _resolve_effective_region_id(region)
    _, registry = load_regions_registry()
    details = get_scenario_demand_snapshot(scenario, region=region).get("details_by_grid_id") or {}
    times = [c.travel_minutes_by_grid for c in candidates if c.candidate_id in selected_ids]
    grid = {"before": 0, "after": 0, "total": len(grids)}
    demand = {"before": 0.0, "after": 0.0, "total": 0.0}
    for g in grids:
        before = g.baseline_travel_minutes is not None and 0 <= g.baseline_travel_minutes <= limit
        after = before or any(
            t is not None and 0 <= t <= limit for t in (row.get(g.grid_id) for row in times)
        )
        weight = max(0.0, float(details.get(g.grid_id, {}).get("demand_index") or 0))
        demand["total"] += weight
        if before:
            grid["before"] += 1
            demand["before"] += weight
        if after:
            grid["after"] += 1
            demand["after"] += weight
    return {
        "region": region_id, "scenario": scenario, "thresholdMinutes": limit,
        "trafficSource": "static", "trafficFactor": 1,
        "assetVersion": registry.get(region_id, {}).get("asset_version") or "baseline",
        "basis": "estimated_demand" if weighted else "grid_count_fallback",
        "grid": grid, "demand": demand if demand["total"] > 0 else None,
    }


def run_siting_plan_for_ai(
    max_stations: int = 3,
    scenario: str = "weekday_morning",
    threshold_minutes: float = 10.0,
    region: str | None = None,
) -> dict[str, Any]:
    """基于 L01 真实情景数据与 S04 需求权重运行贪心最大覆盖选址，返回结构化方案供模型解释与前端展示。"""
    clamped_max = max(1, min(5, int(max_stations or 3)))
    raw_threshold = float(threshold_minutes) if threshold_minutes is not None and not isinstance(threshold_minutes, bool) else 10.0
    safe_threshold = raw_threshold if (math.isfinite(raw_threshold) and raw_threshold > 0) else 10.0

    actual_scenario, raw, load_err = _load_l01_scenario_json(scenario, region=region)
    if load_err or raw is None:
        return {"ok": False, "error": load_err or "未找到情景选址数据"}

    grids, candidates, candidate_by_id, demand_weighted = _build_weighted_siting_inputs(
        raw,
        actual_scenario,
        region=region,
        threshold_minutes=safe_threshold,
    )

    try:
        result = solve_greedy_max_coverage(
            grids=grids,
            candidates=candidates,
            max_stations=clamped_max,
            threshold_minutes=safe_threshold,
        )
    except ValueError as exc:
        return {"ok": False, "error": f"选址情景数据异常：{exc}"}

    sites: list[dict[str, Any]] = []
    for step in result.get("rounds") or []:
        cid = step.get("selected_candidate_id")
        cand = candidate_by_id.get(cid)
        if not cand:
            continue
        coords = cand["coordinates"]
        sites.append({
            "id": cid,
            "code": str(cand.get("code") or cid),
            "name": str(cand.get("shortName") or cand.get("name") or cid),
            "grid_id": str(cand.get("gridId") or ""),
            "lng": float(coords[0]),
            "lat": float(coords[1]),
            "marginal_gain": step.get("marginal_gain", 0),
            "newly_covered_count": len(step.get("newly_covered_grid_ids") or []),
        })

    return {
        "ok": True,
        "scenario": actual_scenario,
        "scenario_label": SCENARIO_LABELS.get(actual_scenario, actual_scenario),
        "threshold_minutes": safe_threshold,
        "max_stations": clamped_max,
        "demand_weighted": demand_weighted,
        "demand_basis": "estimated_demand" if demand_weighted else "grid_count_fallback",
        "coverage": _coverage_snapshot(
            grids, candidates, {s["id"] for s in sites}, demand_weighted, actual_scenario, region, safe_threshold,
        ),
        "baseline_coverage_rate": result.get("baseline_coverage_rate"),
        "final_coverage_rate": result.get("final_coverage_rate"),
        "stop_reason": result.get("stop_reason"),
        "sites": sites,
    }


# 与前端 site-selection-router.mjs / siteSelection.js 同口径站型参数（同时率 0.60 / 功率因数 0.90）：
# - micro: 4 枪 × 60 kW = 240 kW -> 160 kVA
# - standard: 10 枪 × 120 kW = 1200 kW -> 800 kVA
# - hub: 20 枪 × 240 kW = 4800 kW -> 3500 kVA（满足 3200 kVA 需求）
_STATION_TIER_COST_PROFILE: dict[str, dict[str, float]] = {
    "micro": {"capex_wan": 48.0, "transformer_kva": 160.0, "gun_count": 4.0, "gun_power_kw": 60.0},
    "standard": {"capex_wan": 115.0, "transformer_kva": 800.0, "gun_count": 10.0, "gun_power_kw": 120.0},
    "hub": {"capex_wan": 320.0, "transformer_kva": 3500.0, "gun_count": 20.0, "gun_power_kw": 240.0},
}

_REJECT_REASON_LABELS: dict[str, str] = {
    "budget_exceeded": "超出总预算上限",
    "total_transformer_exceeded": "超出配变总容量上限",
    "transformer_total_exceeded": "超出配变总容量上限",
    "transformer_capacity_exceeded": "单站配变容量不足",
    "queue_limit_exceeded": "高峰排队超出上限",
    "missing_capex_for_budget": "缺少单站建设投资估算，无法核验预算上限",
    "missing_transformer_load": "缺少单站配变负荷估算，无法核验配变上限",
}


def optimize_siting_plan_for_ai(
    *,
    max_stations: int = 3,
    scenario: str = "weekday_morning",
    threshold_minutes: float = 10.0,
    max_budget_wan: float | None = None,
    max_total_transformer_kva: float | None = None,
    max_queue_minutes: float | None = None,
    station_tier: str = "standard",
    region: str | None = None,
) -> dict[str, Any]:
    """在预算/配变/排队硬约束下运行贪心选址，并对照分支定界全局精确最优解计算 Gap。"""
    clamped_max = max(1, min(5, int(max_stations or 3)))
    raw_threshold = float(threshold_minutes) if threshold_minutes is not None and not isinstance(threshold_minutes, bool) else 10.0
    safe_threshold = raw_threshold if (math.isfinite(raw_threshold) and raw_threshold > 0) else 10.0
    tier_key = station_tier if station_tier in _STATION_TIER_COST_PROFILE else "standard"
    profile = _STATION_TIER_COST_PROFILE[tier_key]

    actual_scenario, raw, load_err = _load_l01_scenario_json(scenario, region=region)
    if load_err or raw is None:
        return {"ok": False, "error": load_err or "未找到情景选址数据"}

    grids, base_candidates, candidate_by_id, demand_weighted = _build_weighted_siting_inputs(
        raw,
        actual_scenario,
        region=region,
        threshold_minutes=safe_threshold,
    )

    # 结合片区地价系数与候选点覆盖需求负荷，估算单站建设投资、配变容量与高峰排队时长
    zone_cost_factor = {
        "zone_center": 1.12,
        "zone_east": 1.05,
        "zone_south": 0.98,
        "zone_north": 0.94,
        "zone_west": 0.90,
    }
    demand_by_grid_id = {g.grid_id: g.demand for g in grids}
    gun_count = max(1.0, profile["gun_count"])
    enriched_candidates: list[SitingCandidateInput] = []
    for cand in base_candidates:
        meta = candidate_by_id.get(cand.candidate_id) or {}
        factor = zone_cost_factor.get(str(meta.get("zoneId") or ""), 1.0)
        est_capex = round(profile["capex_wan"] * factor, 1)
        # 按候选点阈值内可覆盖网格需求之和与枪位供给估算相对负荷率与排队分钟
        covered_demand = sum(
            demand_by_grid_id.get(gid, 0.0)
            for gid, mins in cand.travel_minutes_by_grid.items()
            if mins is not None and 0.0 <= mins <= safe_threshold
        )
        load_ratio = min(0.95, covered_demand / max(1.0, gun_count * 12.0))
        est_queue = round(max(0.0, (load_ratio - 0.55) * 28.0), 1) if load_ratio > 0.55 else 0.0
        enriched_candidates.append(
            SitingCandidateInput(
                candidate_id=cand.candidate_id,
                travel_minutes_by_grid=cand.travel_minutes_by_grid,
                capex_wan=est_capex,
                transformer_load_kva=profile["transformer_kva"],
                estimated_queue_minutes=est_queue,
            )
        )

    def _valid_non_neg(value: float | None) -> float | None:
        if isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value) and value >= 0:
            return float(value)
        return None

    constraints = SitingConstraints(
        max_budget_wan=_valid_non_neg(max_budget_wan),
        max_total_transformer_kva=_valid_non_neg(max_total_transformer_kva),
        max_queue_minutes=_valid_non_neg(max_queue_minutes),
    )

    try:
        compared = compare_greedy_and_exact_siting(
            grids=grids,
            candidates=enriched_candidates,
            max_stations=clamped_max,
            threshold_minutes=safe_threshold,
            constraints=constraints,
        )
    except ValueError as exc:
        return {"ok": False, "error": f"约束优化参数异常：{exc}"}

    greedy = compared["greedy"]
    exact = compared.get("exact")
    comp = compared.get("comparison")

    sites: list[dict[str, Any]] = []
    for step in greedy.get("rounds") or []:
        cid = step.get("selected_candidate_id")
        cand_meta = candidate_by_id.get(cid)
        if not cand_meta:
            continue
        coords = cand_meta["coordinates"]
        sites.append({
            "id": cid,
            "code": str(cand_meta.get("code") or cid),
            "name": str(cand_meta.get("shortName") or cand_meta.get("name") or cid),
            "grid_id": str(cand_meta.get("gridId") or ""),
            "lng": float(coords[0]),
            "lat": float(coords[1]),
            "marginal_gain": step.get("marginal_gain", 0),
            "newly_covered_count": len(step.get("newly_covered_grid_ids") or []),
        })

    rejected_list = [
        {
            "candidate_id": item["candidate_id"],
            "name": str((candidate_by_id.get(item["candidate_id"]) or {}).get("shortName") or item["candidate_id"]),
            "reasons": [_REJECT_REASON_LABELS.get(r, r) for r in (item.get("reasons") or [])],
        }
        for item in (compared.get("rejected_candidates") or [])
    ]

    exact_site_names = [
        str((candidate_by_id.get(cid) or {}).get("shortName") or cid)
        for cid in ((exact or {}).get("selected_candidate_ids") or [])
    ]

    return {
        "ok": True,
        "region": _resolve_effective_region_id(region),
        "scenario": actual_scenario,
        "scenario_label": SCENARIO_LABELS.get(actual_scenario, actual_scenario),
        "station_tier": tier_key,
        "threshold_minutes": safe_threshold,
        "max_stations": clamped_max,
        "demand_weighted": demand_weighted,
        "demand_basis": "estimated_demand" if demand_weighted else "grid_count_fallback",
        "coverage": _coverage_snapshot(
            grids, base_candidates, {s["id"] for s in sites}, demand_weighted, actual_scenario, region, safe_threshold,
        ),
        "constraints": {
            "maxBudgetWan": constraints.max_budget_wan,
            "maxTotalTransformerKva": constraints.max_total_transformer_kva,
            "maxQueueMinutes": constraints.max_queue_minutes,
        },
        "baseline_coverage_rate": greedy.get("baseline_coverage_rate"),
        "final_coverage_rate": greedy.get("final_coverage_rate"),
        "stop_reason": greedy.get("stop_reason"),
        "sites": sites,
        "resource_usage": greedy.get("resource_usage"),
        "rejected_candidates": rejected_list,
        "exact_coverage_rate": (exact or {}).get("final_coverage_rate"),
        "exact_site_names": exact_site_names,
        "comparison": comp,
    }


def compare_regions_for_ai(
    *,
    scenario: str = "weekday_morning",
    region_ids: list[str] | None = None,
) -> dict[str, Any]:
    """跨研究区指标对比（优先直读预生成 region_summary.json，缺失时现场计算）。"""
    voronoi_key = resolve_scenario_asset_key("serviceVoronoi", scenario, "weekday_morning")
    actual_scenario = voronoi_key.removeprefix("serviceVoronoi_")
    site_key = resolve_scenario_asset_key("siteSelection", actual_scenario, "weekday_morning")
    summary = list_regions_summary()
    allow_set = {str(r).strip() for r in (region_ids or []) if str(r).strip()}

    items: list[dict[str, Any]] = []
    for reg in summary["regions"]:
        rid = reg["id"]
        if allow_set and rid not in allow_set:
            continue

        summary_path = resolve_region_asset_file(rid, "regionSummary")
        if summary_path is not None and summary_path.is_file():
            try:
                summary_json = json.loads(summary_path.read_text(encoding="utf-8"))
                sc_entry = (summary_json.get("scenarios") or {}).get(actual_scenario) or {}
                items.append({
                    "id": rid,
                    "name": reg["name"],
                    "city": reg.get("city") or "",
                    "area_km2": summary_json.get("area_km2"),
                    "grid_count": summary_json.get("grid_count"),
                    "poi_count": summary_json.get("poi_count"),
                    "station_count": summary_json.get("station_count"),
                    "voronoi_area_coverage_pct": sc_entry.get("voronoi_area_coverage_pct"),
                    "blind_grid_count": sc_entry.get("blind_grid_count"),
                    "demand_coverage_baseline_pct": sc_entry.get("demand_coverage_baseline_pct"),
                    "demand_coverage_after_2_pct": sc_entry.get("demand_coverage_after_2_pct"),
                    "two_station_gain_pct": sc_entry.get("two_station_gain_pct"),
                    "recommended_2_sites": sc_entry.get("recommended_2_sites") or [],
                })
                continue
            except (OSError, ValueError):
                pass

        def _read_opt(key: str) -> dict[str, Any] | None:
            fp = resolve_region_asset_file(rid, key)
            if fp is None or not fp.is_file():
                return None
            try:
                return json.loads(fp.read_text(encoding="utf-8"))
            except (OSError, ValueError):
                return None

        pois_json = _read_opt("pois")
        stations_json = _read_opt("stations")
        voronoi_json = _read_opt(voronoi_key)
        site_json = _read_opt(site_key)
        demand_snap = get_scenario_demand_snapshot(actual_scenario, region=rid)
        voronoi_meta = (voronoi_json or {}).get("metadata") or {}
        site_meta = (site_json or {}).get("metadata") or {}

        baseline_cov_pct: float | None = None
        after_two_cov_pct: float | None = None
        two_gain_pct: float | None = None
        selected_names: list[str] = []

        if site_json:
            grid_inputs, cand_inputs, cand_by_id, _ = build_weighted_siting_inputs(
                site_json,
                actual_scenario,
                region=rid,
                require_coordinates=False,
            )
            if grid_inputs and cand_inputs:
                greedy = solve_greedy_max_coverage(
                    grids=grid_inputs,
                    candidates=cand_inputs,
                    max_stations=2,
                    threshold_minutes=10.0,
                )
                b_rate = greedy.get("baseline_coverage_rate")
                f_rate = greedy.get("final_coverage_rate")
                if isinstance(b_rate, (int, float)):
                    baseline_cov_pct = round(b_rate * 100, 1)
                if isinstance(f_rate, (int, float)):
                    after_two_cov_pct = round(f_rate * 100, 1)
                if isinstance(b_rate, (int, float)) and isinstance(f_rate, (int, float)):
                    two_gain_pct = round((f_rate - b_rate) * 100, 1)
                selected_names = [
                    str((cand_by_id.get(cid) or {}).get("shortName") or (cand_by_id.get(cid) or {}).get("name") or cid)
                    for cid in (greedy.get("selected_candidate_ids") or [])
                ]

        items.append({
            "id": rid,
            "name": reg["name"],
            "city": reg.get("city") or "",
            "area_km2": voronoi_meta.get("totalBoundaryAreaKm2"),
            "grid_count": demand_snap.get("total_grid_count") if demand_snap.get("ok") else site_meta.get("totalGridCount"),
            "poi_count": len((pois_json or {}).get("features") or []) if pois_json else None,
            "station_count": len((stations_json or {}).get("features") or []) if stations_json else None,
            "voronoi_area_coverage_pct": voronoi_meta.get("coveredAreaPct"),
            "blind_grid_count": site_meta.get("baselineBlindGridCount"),
            "demand_coverage_baseline_pct": baseline_cov_pct,
            "demand_coverage_after_2_pct": after_two_cov_pct,
            "two_station_gain_pct": two_gain_pct,
            "recommended_2_sites": selected_names,
        })

    return {
        "ok": True,
        "scenario": actual_scenario,
        "scenario_label": SCENARIO_LABELS.get(actual_scenario, actual_scenario),
        "regions": items,
    }


def inspect_station_ops_for_ai(
    *,
    station_keyword: str = "",
    only_sealed: bool = False,
    limit: int = 5,
    region: str | None = None,
) -> dict[str, Any]:
    """查询高故障/已封枪充电站实时运维工单态势，并为异常站就近推荐可用备用站。"""
    safe_limit = max(1, min(10, int(limit or 5)))
    cleaned_kw = (station_keyword or "").strip().lower()
    effective_region = _resolve_effective_region_id(region)

    # 读取当前研究区站点坐标底表（供坐标回填与附近备用站搜索）
    stations_by_id: dict[str, dict[str, Any]] = {}
    stations_by_name: dict[str, dict[str, Any]] = {}
    st_file = resolve_region_asset_file(effective_region, "stations")
    if st_file is not None and st_file.is_file():
        try:
            st_geo = json.loads(st_file.read_text(encoding="utf-8"))
            for item in parse_station_features(st_geo):
                stations_by_id[item["station_id"]] = item
                stations_by_name[item["name"]] = item
        except (OSError, ValueError):
            pass

    active_reports: list[dict[str, Any]] = []
    db_available = True
    try:
        with get_db_connection() as conn:
            pending_res = list_error_reports(conn, status="pending", limit=200, offset=0)
            proc_res = list_error_reports(conn, status="processing", limit=200, offset=0)
            active_reports = [*(pending_res.get("items") or []), *(proc_res.get("items") or [])]
    except (DatabaseUnavailableError, psycopg2.Error):
        db_available = False

    if not db_available:
        return {
            "ok": True,
            "region": effective_region,
            "db_available": False,
            "total_open_reports": 0,
            "sealed_bay_count": 0,
            "stations": [],
            "message": "数据库当前未连接，暂无法读取实时故障与封枪工单，请确认 PostgreSQL 已启动。",
        }

    default_region, _ = load_regions_registry()
    # 先汇总当前研究区全量异常站点 ID（避免按关键词过滤后把周边其他故障/封枪站误推为备用站）
    all_abnormal_ids: set[str] = set()
    grouped: dict[str, dict[str, Any]] = {}
    for rep in active_reports:
        st_id = str(rep.get("station_id") or "").strip()
        st_name = str(rep.get("station_name") or "").strip() or st_id or "未命名站点"
        matched_st = stations_by_id.get(st_id) or stations_by_name.get(st_name)
        if effective_region != default_region and stations_by_id and matched_st is None:
            continue
        if st_id:
            all_abnormal_ids.add(st_id)
        if matched_st and matched_st.get("station_id"):
            all_abnormal_ids.add(str(matched_st["station_id"]))
        if cleaned_kw and cleaned_kw not in st_name.lower() and cleaned_kw not in st_id.lower():
            continue

        key = st_id or st_name
        entry = grouped.setdefault(
            key,
            {
                "station_id": st_id or key,
                "station_name": st_name,
                "open_reports": 0,
                "sealed_bays": set(),
                "fault_labels": set(),
                "lng": rep.get("lng") if isinstance(rep.get("lng"), (int, float)) else (matched_st or {}).get("lng"),
                "lat": rep.get("lat") if isinstance(rep.get("lat"), (int, float)) else (matched_st or {}).get("lat"),
                "gun_count": (matched_st or {}).get("gun_count"),
            },
        )
        entry["open_reports"] += 1
        if rep.get("bay_sealed"):
            entry["sealed_bays"].add(str(rep.get("bay_id") or f"工单#{rep.get('id')}"))
        for lbl in rep.get("fault_labels") or []:
            if lbl:
                entry["fault_labels"].add(str(lbl))
        if not entry["fault_labels"] and rep.get("category"):
            entry["fault_labels"].add(str(rep.get("category")))

    abnormal_ids = all_abnormal_ids | {item["station_id"] for item in grouped.values()}
    candidates_list = list(grouped.values())
    if only_sealed:
        candidates_list = [item for item in candidates_list if len(item["sealed_bays"]) > 0]

    candidates_list.sort(key=lambda item: (-len(item["sealed_bays"]), -item["open_reports"], item["station_name"]))

    results: list[dict[str, Any]] = []
    for item in candidates_list[:safe_limit]:
        diversion_options: list[dict[str, Any]] = []
        if isinstance(item["lng"], (int, float)) and isinstance(item["lat"], (int, float)):
            nearby = find_nearby_stations_from_geojson(
                lng=float(item["lng"]),
                lat=float(item["lat"]),
                radius_m=3000.0,
                limit=8,
                public_only=True,
                region=effective_region,
            )
            for alt in nearby:
                if alt["station_id"] == item["station_id"] or alt["station_id"] in abnormal_ids:
                    continue
                diversion_options.append({
                    "station_id": alt["station_id"],
                    "name": alt["name"],
                    "distance_m": alt["distance_m"],
                    "gun_count": alt.get("gun_count"),
                    "lng": alt["lng"],
                    "lat": alt["lat"],
                })
                if len(diversion_options) >= 2:
                    break

        results.append({
            "station_id": item["station_id"],
            "station_name": item["station_name"],
            "open_reports": item["open_reports"],
            "sealed_bay_count": len(item["sealed_bays"]),
            "sealed_bays": sorted(item["sealed_bays"]),
            "fault_labels": sorted(item["fault_labels"])[:4],
            "gun_count": item["gun_count"],
            "lng": item["lng"],
            "lat": item["lat"],
            "diversion_stations": diversion_options,
        })

    return {
        "ok": True,
        "region": effective_region,
        "db_available": True,
        "total_open_reports": sum(item["open_reports"] for item in grouped.values()),
        "sealed_bay_count": sum(len(item["sealed_bays"]) for item in grouped.values()),
        "stations": results,
    }


def save_siting_plan_for_ai(
    *,
    name: str,
    scenario: str = "weekday_morning",
    selected_candidate_ids: list[str] | None = None,
    threshold_minutes: float = 10.0,
    max_stations: int = 3,
    coverage_rate: float | None = None,
    note: str = "",
    region: str | None = None,
) -> dict[str, Any]:
    """把 AI 生成或指定的选址方案存入 PostgreSQL siting_plans 表，兼容前端方案库一键回显。"""
    cleaned_name = str(name or "").strip()[:100]
    if not cleaned_name:
        return {"ok": False, "error": "保存方案时必须提供非空的方案名称"}

    raw_threshold = float(threshold_minutes) if threshold_minutes is not None and not isinstance(threshold_minutes, bool) else 10.0
    safe_threshold = raw_threshold if (math.isfinite(raw_threshold) and raw_threshold > 0) else 10.0
    clamped_max = max(1, min(20, int(max_stations or 3)))
    raw_region = (region or "").strip()
    safe_region = raw_region if is_valid_region_id(raw_region) else DEFAULT_REGION_ID

    actual_scenario, raw, load_err = _load_l01_scenario_json(scenario, region=region)
    candidate_ids = [str(cid).strip() for cid in (selected_candidate_ids or []) if str(cid).strip()]

    computed_plan: dict[str, Any] | None = None
    if not candidate_ids and not load_err and raw is not None:
        computed_plan = run_siting_plan_for_ai(
            max_stations=min(5, clamped_max),
            scenario=actual_scenario,
            threshold_minutes=safe_threshold,
            region=region,
        )
        if computed_plan.get("ok"):
            candidate_ids = [site["id"] for site in computed_plan.get("sites") or []]
    coverage = computed_plan.get("coverage") if computed_plan else None
    if candidate_ids and not computed_plan and not load_err and raw is not None:
        grids, candidates, lookup, weighted = _build_weighted_siting_inputs(
            raw, actual_scenario, region=region, require_coordinates=False, threshold_minutes=safe_threshold,
        )
        if all(cid in lookup for cid in candidate_ids):
            coverage = _coverage_snapshot(
                grids, candidates, set(candidate_ids), weighted, actual_scenario, region, safe_threshold,
            )
    if coverage:
        primary = coverage["demand"] if coverage["basis"] == "estimated_demand" else coverage["grid"]
        if primary and primary["total"]:
            coverage_rate = primary["after"] / primary["total"]

    safe_cov: float | None = None
    if coverage_rate is not None and not isinstance(coverage_rate, bool):
        cov_num = float(coverage_rate)
        if math.isfinite(cov_num):
            if cov_num > 1.0 and cov_num <= 100.0:
                cov_num = cov_num / 100.0
            if 0.0 <= cov_num <= 1.0:
                safe_cov = round(cov_num, 6)

    preset_lookup: dict[str, dict[str, Any]] = {}
    if raw is not None:
        for cand in raw.get("candidates") or []:
            cid = str(cand.get("id") or "").strip()
            if cid:
                preset_lookup[cid] = cand

    snapshot_sites = [
        {
            "id": cid,
            "code": str(preset_lookup[cid].get("code") or cid),
            "name": str(preset_lookup[cid].get("shortName") or preset_lookup[cid].get("name") or cid),
            "coordinates": preset_lookup[cid].get("coordinates"),
        }
        for cid in candidate_ids
        if cid in preset_lookup
    ]
    snapshot = {
        "source": "ai_assistant",
        "scenario": actual_scenario,
        "coverage": coverage,
        "constraints": {},
        "stationConfig": {"tier": "standard"},
        "candidates": snapshot_sites,
        "presetSites": snapshot_sites,
    }

    try:
        with get_db_connection() as conn:
            saved = create_plan(
                conn,
                region=safe_region,
                name=cleaned_name,
                scenario=actual_scenario,
                threshold_minutes=safe_threshold,
                max_stations=clamped_max,
                selected_candidate_ids=candidate_ids,
                coverage_rate=safe_cov,
                note=str(note or "").strip()[:500],
                snapshot=snapshot,
            )
    except (DatabaseUnavailableError, psycopg2.Error) as exc:
        return {"ok": False, "error": f"方案库数据库暂不可用：{exc}"}

    return {
        "ok": True,
        "plan": saved,
        "scenario_label": SCENARIO_LABELS.get(actual_scenario, actual_scenario),
    }


def _call_chat_completions(
    config: dict[str, str],
    messages: list[dict[str, Any]],
    tools: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """向兼容 OpenAI 的 Chat Completions 接口发起一次同步 HTTP 请求。"""
    endpoint = f"{config['base_url']}/chat/completions"
    body: dict[str, Any] = {
        "model": config["model"],
        "messages": messages,
        "temperature": 0.2,
    }
    if tools:
        body["tools"] = tools
        body["tool_choice"] = "auto"

    headers = {
        "Authorization": f"Bearer {config['api_key']}",
        "Content-Type": "application/json",
    }

    try:
        with httpx.Client(timeout=DEFAULT_AI_TIMEOUT_SECONDS) as client:
            response = client.post(endpoint, headers=headers, json=body)
    except httpx.TimeoutException as exc:
        raise AiUpstreamError("AI 服务响应超时，请稍后再试") from exc
    except httpx.HTTPError as exc:
        raise AiUpstreamError(f"连接 AI 服务失败：{exc}") from exc

    if response.status_code >= 400:
        detail = response.text[:200].strip()
        raise AiUpstreamError(f"AI 上游接口返回错误（HTTP {response.status_code}）：{detail or '未知错误'}")

    try:
        return response.json()
    except ValueError as exc:
        raise AiUpstreamError("AI 上游接口返回了无法解析的 JSON 数据") from exc


def _parse_tool_args(tool_call: dict[str, Any]) -> dict[str, Any]:
    fn = tool_call.get("function") or {}
    raw_args = fn.get("arguments") or "{}"
    try:
        return json.loads(raw_args) if isinstance(raw_args, str) else dict(raw_args)
    except (ValueError, TypeError):
        return {}


def _safe_float(value: Any, default: float) -> float:
    try:
        num = float(value)
        return num if math.isfinite(num) else default
    except (TypeError, ValueError):
        return default


def _safe_int(value: Any, default: int) -> int:
    try:
        return int(value)
    except (TypeError, ValueError):
        return default


def _execute_tool_call(
    tool_call: dict[str, Any],
    *,
    region: str | None = None,
) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    """执行模型请求的工具调用，返回 (工具 JSON 结果, 前端待执行动作列表)。"""
    fn = tool_call.get("function") or {}
    name = fn.get("name")
    args = _parse_tool_args(tool_call)
    effective_region = _resolve_effective_region_id(region)

    if name == "locate_place":
        keyword = str(args.get("keyword") or "").strip()
        matches = search_local_places(keyword, limit=5, region=effective_region)
        if not matches:
            return {"found": False, "keyword": keyword, "region": effective_region, "matches": []}, []

        best = matches[0]
        action = {
            "type": "fly_to",
            "name": best["name"],
            "category": best["category"],
            "lng": best["lng"],
            "lat": best["lat"],
            "zoom": DEFAULT_FLY_ZOOM,
        }
        return {"found": True, "region": effective_region, "selected": best, "matches": matches}, [action]

    if name == "query_nearby_stations":
        res = query_nearby_stations_for_ai(
            keyword=str(args.get("keyword") or ""),
            lng=float(args["lng"]) if isinstance(args.get("lng"), (int, float)) else None,
            lat=float(args["lat"]) if isinstance(args.get("lat"), (int, float)) else None,
            radius_m=_safe_float(args.get("radius_m"), 1000.0),
            public_only=bool(args.get("public_only", False)),
            limit=_safe_int(args.get("limit"), 5),
            region=effective_region,
        )
        if not res.get("ok"):
            return res, []

        center = res["center"]
        actions: list[dict[str, Any]] = [
            {
                "type": "fly_to",
                "name": center["name"],
                "lng": center["lng"],
                "lat": center["lat"],
                "zoom": 15,
            },
            {
                "type": "nearby_stations",
                "center": center,
                "radius_m": res["radius_m"],
                "source": res["source"],
                "stations": res["stations"],
            },
        ]
        return res, actions

    if name == "inspect_grid_demand":
        res = inspect_grid_demand_for_ai(
            scenario=str(args.get("scenario") or "weekday_morning"),
            grid_id=str(args.get("grid_id") or ""),
            keyword=str(args.get("keyword") or ""),
            blind_only=bool(args.get("blind_only", False)),
            top_n=_safe_int(args.get("top_n"), 5),
            region=effective_region,
        )
        if not res.get("ok"):
            return res, []

        actions = [{
            "type": "demand_grids",
            "region": effective_region,
            "mode": res["mode"],
            "scenario": res["scenario"],
            "scenario_label": res["scenario_label"],
            "district_mean_index": res["district_mean_index"],
            "grids": res["grids"],
        }]
        if res["mode"] == "single_grid" and res["grids"]:
            g = res["grids"][0]
            actions.insert(0, {
                "type": "fly_to",
                "name": f"网格 {g['grid_id']}",
                "lng": g["lng"],
                "lat": g["lat"],
                "zoom": 15,
            })
        return res, actions

    if name == "generate_siting_plan":
        max_stations = _safe_int(args.get("max_stations"), 3)
        scenario = str(args.get("scenario") or "weekday_morning").strip()
        threshold_minutes = _safe_float(args.get("threshold_minutes"), 10.0)
        if threshold_minutes <= 0:
            threshold_minutes = 10.0

        plan = run_siting_plan_for_ai(
            max_stations=max_stations,
            scenario=scenario,
            threshold_minutes=threshold_minutes,
            region=effective_region,
        )
        if not plan.get("ok"):
            return plan, []

        action = {
            "type": "siting_plan",
            "region": effective_region,
            "scenario": plan["scenario"],
            "scenario_label": plan["scenario_label"],
            "threshold_minutes": plan["threshold_minutes"],
            "max_stations": plan["max_stations"],
            "demand_weighted": plan["demand_weighted"],
            "demand_basis": plan["demand_basis"],
            "coverage": plan["coverage"],
            "baseline_coverage_rate": plan["baseline_coverage_rate"],
            "final_coverage_rate": plan["final_coverage_rate"],
            "stop_reason": plan["stop_reason"],
            "sites": plan["sites"],
        }
        return plan, [action]

    if name == "optimize_siting_plan":
        raw_budget = args.get("max_budget_wan")
        raw_kva = args.get("max_total_transformer_kva")
        raw_queue = args.get("max_queue_minutes")
        opt_res = optimize_siting_plan_for_ai(
            max_stations=_safe_int(args.get("max_stations"), 3),
            scenario=str(args.get("scenario") or "weekday_morning").strip(),
            threshold_minutes=_safe_float(args.get("threshold_minutes"), 10.0),
            max_budget_wan=float(raw_budget) if isinstance(raw_budget, (int, float)) else None,
            max_total_transformer_kva=float(raw_kva) if isinstance(raw_kva, (int, float)) else None,
            max_queue_minutes=float(raw_queue) if isinstance(raw_queue, (int, float)) else None,
            station_tier=str(args.get("station_tier") or "standard").strip(),
            region=effective_region,
        )
        if not opt_res.get("ok"):
            return opt_res, []
        action = {
            "type": "siting_optimize",
            "region": effective_region,
            "scenario": opt_res["scenario"],
            "scenario_label": opt_res["scenario_label"],
            "station_tier": opt_res["station_tier"],
            "coverage": opt_res["coverage"],
            "constraints": opt_res["constraints"],
            "demand_basis": opt_res["coverage"]["basis"],
            "threshold_minutes": opt_res["threshold_minutes"],
            "max_stations": opt_res["max_stations"],
            "baseline_coverage_rate": opt_res["baseline_coverage_rate"],
            "final_coverage_rate": opt_res["final_coverage_rate"],
            "exact_coverage_rate": opt_res["exact_coverage_rate"],
            "exact_site_names": opt_res["exact_site_names"],
            "comparison": opt_res["comparison"],
            "resource_usage": opt_res["resource_usage"],
            "rejected_count": len(opt_res["rejected_candidates"]),
            "sites": opt_res["sites"],
        }
        return opt_res, [action]

    if name == "compare_regions":
        raw_rids = args.get("region_ids")
        rid_list = [str(x) for x in raw_rids] if isinstance(raw_rids, list) else None
        cmp_res = compare_regions_for_ai(
            scenario=str(args.get("scenario") or "weekday_morning").strip(),
            region_ids=rid_list,
        )
        action = {
            "type": "region_compare",
            "scenario": cmp_res["scenario"],
            "scenario_label": cmp_res["scenario_label"],
            "regions": cmp_res["regions"],
        }
        return cmp_res, [action]

    if name == "inspect_station_ops":
        ops_res = inspect_station_ops_for_ai(
            station_keyword=str(args.get("station_keyword") or ""),
            only_sealed=bool(args.get("only_sealed", False)),
            limit=_safe_int(args.get("limit"), 5),
            region=effective_region,
        )
        action = {
            "type": "station_ops",
            "region": effective_region,
            "db_available": ops_res.get("db_available", True),
            "total_open_reports": ops_res.get("total_open_reports", 0),
            "sealed_bay_count": ops_res.get("sealed_bay_count", 0),
            "stations": ops_res.get("stations") or [],
            "message": ops_res.get("message") or "",
        }
        return ops_res, [action]

    if name == "save_siting_plan":
        raw_ids = args.get("selected_candidate_ids")
        candidate_ids = [str(item) for item in raw_ids] if isinstance(raw_ids, list) else None
        raw_cov = args.get("coverage_rate")
        cov_val = float(raw_cov) if isinstance(raw_cov, (int, float)) else None

        saved_res = save_siting_plan_for_ai(
            name=str(args.get("name") or ""),
            scenario=str(args.get("scenario") or "weekday_morning"),
            selected_candidate_ids=candidate_ids,
            threshold_minutes=_safe_float(args.get("threshold_minutes"), 10.0),
            max_stations=_safe_int(args.get("max_stations"), 3),
            coverage_rate=cov_val,
            note=str(args.get("note") or ""),
            region=effective_region,
        )
        if not saved_res.get("ok"):
            return saved_res, []

        plan_row = saved_res["plan"]
        action = {
            "type": "plan_saved",
            "id": plan_row["id"],
            "region": plan_row.get("region", effective_region),
            "name": plan_row["name"],
            "scenario": plan_row["scenario"],
            "scenario_label": saved_res["scenario_label"],
            "coverage_rate": plan_row["coverage_rate"],
            "selected_candidate_ids": plan_row["selected_candidate_ids"],
        }
        return saved_res, [action]

    return {"error": f"不支持的工具调用：{name}"}, []


def _build_fallback_reply(collected_actions: list[dict[str, Any]]) -> str:
    if not collected_actions:
        return "本次未能查询到匹配结果，请尝试换个关键词或重新描述需求。"

    for act in reversed(collected_actions):
        act_type = act.get("type")
        if act_type == "plan_saved":
            return f"已将选址方案「{act.get('name')}」保存到方案库（编号 #{act.get('id')}）。"
        if act_type == "siting_optimize":
            scenario_label = act.get("scenario_label") or act.get("scenario") or "当前情景"
            site_count = len(act.get("sites") or [])
            comp = act.get("comparison") or {}
            gap_note = "已达全局精确最优" if comp.get("is_greedy_optimal") else f"与精确最优差距 {comp.get('optimality_gap_rate_pct', 0)}%"
            return f"已按约束生成「{scenario_label}」{site_count} 座优化选址方案（{gap_note}），可在下方卡片查看或入库。"
        if act_type == "region_compare":
            reg_count = len(act.get("regions") or [])
            return f"已汇总 {reg_count} 个研究区在「{act.get('scenario_label') or '当前情景'}」下的覆盖率与补盲效益对比。"
        if act_type == "station_ops":
            st_count = len(act.get("stations") or [])
            return f"已排查当前研究区运维工单，共定位 {st_count} 座异常/封枪站点并匹配周边可用备用站。"
        if act_type == "siting_plan":
            scenario_label = act.get("scenario_label") or act.get("scenario") or "当前情景"
            site_count = len(act.get("sites") or [])
            return f"已基于「{scenario_label}」生成 {site_count} 座推荐选址方案，可点击下方卡片查看定位。"
        if act_type == "nearby_stations":
            center_name = (act.get("center") or {}).get("name") or "目标位置"
            count = len(act.get("stations") or [])
            return f"已在「{center_name}」周边检索到 {count} 座充电站，可点击下方卡片定位查看。"
        if act_type == "demand_grids":
            scenario_label = act.get("scenario_label") or "当前情景"
            count = len(act.get("grids") or [])
            return f"已查询「{scenario_label}」下 {count} 个重点网格需求情况，可点击下方卡片定位查看。"
        if act_type == "fly_to":
            return f"已为您定位到「{act.get('name') or '目标位置'}」，正在飞往该位置。"

    return "已完成查询处理。"


def run_ai_chat(
    message: str,
    history: list[dict[str, str]] | None = None,
    *,
    region: str | None = None,
    context_tab: str | None = None,
) -> dict[str, Any]:
    """执行一次完整的 AI 对话（支持多步工具链调用），返回中文回复与地图控制动作。"""
    config = _load_ai_config()
    default_region, registry = load_regions_registry()
    cleaned_region = (region or "").strip()
    effective_region = cleaned_region if cleaned_region in registry else default_region
    reg_entry = registry.get(effective_region) or {}
    reg_label = f"{reg_entry.get('city', '')}{reg_entry.get('name') or effective_region}".strip()
    view = {
        "sites": "规划工作台 · 新增选址",
        "demand": "规划工作台 · 需求分析",
        "monitoring": "规划工作台 · 服务分析",
        "inbox": "运维协同台",
    }.get(context_tab, "规划工作台")
    system_content = (
        f"{SYSTEM_PROMPT}\n当前视图：{view}。"
        f"当前用户视图研究区：{reg_label}（region_id={effective_region}）。"
        "除多区对比外，查询与选址计算均限定在当前研究区内。"
    )
    messages: list[dict[str, Any]] = [{"role": "system", "content": system_content}]
    for item in (history or [])[-8:]:
        role = item.get("role")
        content = str(item.get("content") or "").strip()
        if role in ("user", "assistant") and content:
            messages.append({"role": role, "content": content})
    messages.append({"role": "user", "content": message.strip()})

    collected_actions: list[dict[str, Any]] = []
    selected_tools = select_ai_tools(message, context_tab=context_tab)
    allowed_names = {tool["function"]["name"] for tool in selected_tools}
    for round_idx in range(MAX_TOOL_ROUNDS + 1):
        tools_for_turn = selected_tools if round_idx < MAX_TOOL_ROUNDS else None
        resp = _call_chat_completions(config, messages, tools=tools_for_turn)
        choices = resp.get("choices") if isinstance(resp, dict) else None
        if not isinstance(choices, list) or not choices or not isinstance(choices[0], dict):
            raise AiUpstreamError("AI 接口未返回有效回复内容")

        assistant_msg = choices[0].get("message")
        if not isinstance(assistant_msg, dict):
            raise AiUpstreamError("AI 接口返回的消息格式异常")

        raw_tool_calls = assistant_msg.get("tool_calls") or []
        tool_calls = (
            [call for call in raw_tool_calls if isinstance(call, dict)]
            if isinstance(raw_tool_calls, list)
            else []
        )
        if not tool_calls or round_idx >= MAX_TOOL_ROUNDS:
            reply_text = str(assistant_msg.get("content") or "").strip()
            if not reply_text:
                reply_text = (
                    _build_fallback_reply(collected_actions)
                    if collected_actions
                    else "我收到你的消息啦，请再具体说一下想查看的地点或问题。"
                )
            return {
                "reply": reply_text,
                "actions": collected_actions,
                "model": config["model"],
            }

        messages.append(assistant_msg)
        for call in tool_calls:
            # 模型可能沿用历史轮次的工具名；执行范围与本轮提供的工具保持一致。
            function = call.get("function")
            name = function.get("name") if isinstance(function, dict) else None
            if isinstance(name, str) and name in allowed_names:
                tool_result, actions = _execute_tool_call(call, region=effective_region)
                collected_actions.extend(actions)
            else:
                tool_result = {"error": f"不支持的工具调用：{name}"}
            messages.append({
                "role": "tool",
                "tool_call_id": call.get("id", ""),
                "content": json.dumps(tool_result, ensure_ascii=False),
            })

    return {
        "reply": _build_fallback_reply(collected_actions),
        "actions": collected_actions,
        "model": config["model"],
    }
