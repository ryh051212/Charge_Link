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
from backend.paths import SCENARIO_KEYS, asset_root, resolve_asset_file, resolve_scenario_asset_key
from backend.plans import create_plan
from backend.siting import SitingCandidateInput, SitingGridInput, solve_greedy_max_coverage
from backend.spatial import find_nearby_stations, parse_station_features

_BACKEND_DIR = Path(__file__).resolve().parent
load_dotenv(_BACKEND_DIR / ".env.local", override=False)

DEFAULT_AI_BASE_URL = "https://api.deepseek.com/v1"
DEFAULT_AI_MODEL = "deepseek-chat"
DEFAULT_AI_TIMEOUT_SECONDS = 30.0
DEFAULT_FLY_ZOOM = 16
EARTH_RADIUS_M = 6371008.8
MAX_TOOL_ROUNDS = 3

SYSTEM_PROMPT = (
    "你是 ChargeLink（许昌市魏都区新能源汽车充电设施规划平台）的智能助手「小可儿」。"
    "请用简洁、友好的纯文本中文回答问题，不要使用 **加粗**、## 标题等 Markdown 符号。"
    "1) 当用户要求前往、飞往、定位某个具体地点/商圈/学校/充电站时，必须调用 locate_place 查询真实坐标，严禁猜测经纬度。"
    "2) 当用户询问某地点或坐标周边有哪些充电站、距离多远、快慢充数量或公开状态时，必须调用 query_nearby_stations。"
    "3) 当用户询问高需求热点网格、某网格的需求指数/POI 结构，或 10 分钟覆盖盲区缺口时，必须调用 inspect_grid_demand。"
    "4) 当用户要求生成、推荐选址方案或新建充电站时，必须调用 generate_siting_plan（已对齐前端 S04 POI 需求权重）再解释结果。"
    "5) 当用户明确要求把方案保存、存入方案库时，必须调用 save_siting_plan；如尚未生成候选站点，可先调用 generate_siting_plan 再保存。"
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
        "description": "在许昌市魏都区本地 POI 与充电站库中检索指定地点的真实 WGS84 经纬度坐标。",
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

ALL_AI_TOOLS: list[dict[str, Any]] = [
    LOCATE_PLACE_TOOL,
    QUERY_NEARBY_STATIONS_TOOL,
    INSPECT_GRID_DEMAND_TOOL,
    GENERATE_SITING_PLAN_TOOL,
    SAVE_SITING_PLAN_TOOL,
]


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


def _extract_point_records(asset_key: str, kind: str) -> list[dict[str, Any]]:
    """从受控 GeoJSON 资产文件中提取可检索的点位名称与 WGS84 坐标。"""
    file_path = resolve_asset_file(asset_key)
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
_places_cache_items: tuple[dict[str, Any], ...] | None = None


def _load_searchable_places() -> tuple[dict[str, Any], ...]:
    """按当前资产根目录缓存本地 POI 与 S08 去重充电站记录；去重站缺失时回退全量站点，全空不永久缓存。"""
    global _places_cache_root, _places_cache_items
    current_root = str(asset_root())
    with _places_cache_lock:
        if _places_cache_items is not None and _places_cache_root == current_root:
            return _places_cache_items

    pois = _extract_point_records("pois", "poi")
    stations = _extract_point_records("stationsDedup", "station")
    if not stations:
        stations = _extract_point_records("stations", "station")
    combined = tuple([*pois, *stations])
    if combined:
        with _places_cache_lock:
            _places_cache_root = current_root
            _places_cache_items = combined
    return combined


def search_local_places(keyword: str, limit: int = 5) -> list[dict[str, Any]]:
    """按关键词在本地 POI 与充电站中检索匹配地点（精确与前缀匹配优先）。"""
    normalized = "".join(keyword.strip().lower().split())
    if not normalized:
        return []

    scored: list[tuple[tuple[int, int, int], dict[str, Any]]] = []
    for item in _load_searchable_places():
        name_norm = "".join(item["name"].lower().split())
        if normalized not in name_norm:
            continue
        exact_rank = 0 if name_norm == normalized else 1
        prefix_rank = 0 if name_norm.startswith(normalized) else 1
        scored.append(((exact_rank, prefix_rank, len(name_norm)), item))

    scored.sort(key=lambda pair: pair[0])
    return [pair[1] for pair in scored[:max(1, limit)]]


def _haversine_meters(lng1: float, lat1: float, lng2: float, lat2: float) -> float:
    """计算两点间 WGS84 球面距离（米），用于数据库离线时回退检索附近站点。"""
    phi1 = math.radians(lat1)
    phi2 = math.radians(lat2)
    d_phi = math.radians(lat2 - lat1)
    d_lambda = math.radians(lng2 - lng1)
    a = math.sin(d_phi / 2.0) ** 2 + math.cos(phi1) * math.cos(phi2) * (math.sin(d_lambda / 2.0) ** 2)
    return EARTH_RADIUS_M * 2.0 * math.atan2(math.sqrt(a), math.sqrt(max(0.0, 1.0 - a)))


def _find_nearby_stations_from_geojson(
    *,
    lng: float,
    lat: float,
    radius_m: float,
    limit: int,
    public_only: bool,
) -> list[dict[str, Any]]:
    file_path = resolve_asset_file("stations")
    if file_path is None or not file_path.is_file():
        file_path = resolve_asset_file("stationsDedup")
    if file_path is None or not file_path.is_file():
        return []

    try:
        geojson = json.loads(file_path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return []

    results: list[dict[str, Any]] = []
    for st in parse_station_features(geojson):
        if public_only and st.get("public_access") is not True:
            continue
        dist_m = _haversine_meters(lng, lat, st["lng"], st["lat"])
        if dist_m > radius_m:
            continue
        results.append({
            **st,
            "lng": round(float(st["lng"]), 6),
            "lat": round(float(st["lat"]), 6),
            "distance_m": round(dist_m, 1),
        })

    results.sort(key=lambda item: (item["distance_m"], item["station_id"]))
    return results[:limit]


def query_nearby_stations_for_ai(
    *,
    keyword: str = "",
    lng: float | None = None,
    lat: float | None = None,
    radius_m: float = 1000.0,
    public_only: bool = False,
    limit: int = 5,
) -> dict[str, Any]:
    """查询指定地点或坐标附近的充电站（优先走 PostGIS 空间索引，不可用时安全回退 GeoJSON）。"""
    safe_radius = max(100.0, min(10000.0, float(radius_m) if math.isfinite(float(radius_m)) else 1000.0))
    safe_limit = max(1, min(10, int(limit or 5)))
    center_name = ""

    cleaned_kw = str(keyword or "").strip()
    if cleaned_kw:
        matches = search_local_places(cleaned_kw, limit=1)
        if not matches:
            return {"ok": False, "error": f"未找到与「{cleaned_kw}」匹配的地点或充电站"}
        center_name = matches[0]["name"]
        lng = matches[0]["lng"]
        lat = matches[0]["lat"]

    if lng is None or lat is None or not (math.isfinite(lng) and math.isfinite(lat)):
        return {"ok": False, "error": "请提供有效的地点关键词或经纬度坐标"}
    if not (-180.0 <= lng <= 180.0 and -90.0 <= lat <= 90.0):
        return {"ok": False, "error": "经纬度超出合法范围"}

    source = "postgis"
    items: list[dict[str, Any]] = []
    try:
        with get_db_connection() as conn:
            items = find_nearby_stations(
                conn,
                lng=float(lng),
                lat=float(lat),
                radius_m=safe_radius,
                limit=safe_limit,
                public_only=bool(public_only),
            )
    except (DatabaseUnavailableError, psycopg2.Error):
        items = []

    if not items:
        fallback_items = _find_nearby_stations_from_geojson(
            lng=float(lng),
            lat=float(lat),
            radius_m=safe_radius,
            limit=safe_limit,
            public_only=bool(public_only),
        )
        if fallback_items:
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


def _load_l01_scenario_json(scenario: str) -> tuple[str, dict[str, Any] | None, str | None]:
    asset_key = resolve_scenario_asset_key("siteSelection", scenario, "weekday_morning")
    actual_scenario = asset_key.removeprefix("siteSelection_")
    file_path = resolve_asset_file(asset_key)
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
) -> dict[str, Any]:
    """查询指定情景下的网格需求指数、车主规模与 10 分钟覆盖盲区情况。"""
    actual_scenario, l01_raw, _ = _load_l01_scenario_json(scenario)
    snap = get_scenario_demand_snapshot(actual_scenario)
    if not snap.get("ok"):
        return {"ok": False, "error": snap.get("error") or "需求数据暂未就绪"}

    details_map: dict[str, dict[str, Any]] = snap["details_by_grid_id"]
    grid_baselines: dict[str, dict[str, Any]] = (l01_raw or {}).get("gridBaselines") or {}

    target_grid_id = str(grid_id or "").strip().upper()
    cleaned_kw = str(keyword or "").strip()
    if not target_grid_id and cleaned_kw:
        matches = search_local_places(cleaned_kw, limit=1)
        if not matches:
            return {"ok": False, "error": f"未找到与「{cleaned_kw}」匹配的地点"}
        found_gid = find_grid_containing_point(matches[0]["lng"], matches[0]["lat"], actual_scenario)
        if not found_gid:
            return {"ok": False, "error": f"「{matches[0]['name']}」位于魏都区 500m 需求网格范围之外"}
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


def _build_weighted_siting_inputs(
    l01_raw: dict[str, Any],
    actual_scenario: str,
) -> tuple[list[SitingGridInput], list[SitingCandidateInput], dict[str, dict[str, Any]], bool]:
    """构建与前端 siteSelection.js 同口径的需求加权选址输入（缺少需求数据时回退等权）。"""
    grid_baselines = l01_raw.get("gridBaselines") or {}
    candidates_raw = l01_raw.get("candidates") or []
    travel_map = l01_raw.get("candidateTravelMinutes") or {}

    snap = get_scenario_demand_snapshot(actual_scenario)
    demand_map: dict[str, float] = {}
    if snap.get("ok"):
        demand_map = {
            gid: float(detail.get("demand_index") or 0.0)
            for gid, detail in snap["details_by_grid_id"].items()
        }

    total_demand = sum(max(0.0, demand_map.get(str(gid), 0.0)) for gid in grid_baselines)
    blind_demand = sum(
        max(0.0, demand_map.get(str(gid), 0.0))
        for gid, info in grid_baselines.items()
        if info.get("baselineCovered") is not True
    )
    has_any_blind = any(info.get("baselineCovered") is not True for info in grid_baselines.values())
    use_demand_weight = bool(demand_map) and total_demand > 1e-6 and (not has_any_blind or blind_demand > 1e-6)

    grids: list[SitingGridInput] = []
    for gid, info in grid_baselines.items():
        covered = info.get("baselineCovered") is True
        minutes = info.get("baselineMinutes")
        baseline_min = float(minutes) if covered and isinstance(minutes, (int, float)) else None
        weight = max(0.0, float(demand_map.get(str(gid), 0.0))) if use_demand_weight else 1.0
        grids.append(SitingGridInput(grid_id=str(gid), demand=weight, baseline_travel_minutes=baseline_min))

    candidate_by_id: dict[str, dict[str, Any]] = {}
    candidates: list[SitingCandidateInput] = []
    for cand in candidates_raw:
        if cand.get("feasible") is False:
            continue
        cid = str(cand.get("id") or "").strip()
        coords = cand.get("coordinates") or []
        if not cid or len(coords) < 2:
            continue
        candidate_by_id[cid] = cand
        raw_times = travel_map.get(cid) or {}
        times = {
            str(gid): (float(val) if isinstance(val, (int, float)) else None)
            for gid, val in raw_times.items()
        }
        candidates.append(SitingCandidateInput(candidate_id=cid, travel_minutes_by_grid=times))

    return grids, candidates, candidate_by_id, use_demand_weight


def run_siting_plan_for_ai(
    max_stations: int = 3,
    scenario: str = "weekday_morning",
    threshold_minutes: float = 10.0,
) -> dict[str, Any]:
    """基于 L01 真实情景数据与 S04 需求权重运行贪心最大覆盖选址，返回结构化方案供模型解释与前端展示。"""
    clamped_max = max(1, min(5, int(max_stations or 3)))
    raw_threshold = float(threshold_minutes) if threshold_minutes is not None and not isinstance(threshold_minutes, bool) else 10.0
    safe_threshold = raw_threshold if (math.isfinite(raw_threshold) and raw_threshold > 0) else 10.0

    actual_scenario, raw, load_err = _load_l01_scenario_json(scenario)
    if load_err or raw is None:
        return {"ok": False, "error": load_err or "未找到情景选址数据"}

    grids, candidates, candidate_by_id, demand_weighted = _build_weighted_siting_inputs(raw, actual_scenario)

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
        "baseline_coverage_rate": result.get("baseline_coverage_rate"),
        "final_coverage_rate": result.get("final_coverage_rate"),
        "stop_reason": result.get("stop_reason"),
        "sites": sites,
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
) -> dict[str, Any]:
    """把 AI 生成或指定的选址方案存入 PostgreSQL siting_plans 表，兼容前端方案库一键回显。"""
    cleaned_name = str(name or "").strip()[:100]
    if not cleaned_name:
        return {"ok": False, "error": "保存方案时必须提供非空的方案名称"}

    raw_threshold = float(threshold_minutes) if threshold_minutes is not None and not isinstance(threshold_minutes, bool) else 10.0
    safe_threshold = raw_threshold if (math.isfinite(raw_threshold) and raw_threshold > 0) else 10.0
    clamped_max = max(1, min(20, int(max_stations or 3)))

    actual_scenario, raw, load_err = _load_l01_scenario_json(scenario)
    candidate_ids = [str(cid).strip() for cid in (selected_candidate_ids or []) if str(cid).strip()]

    computed_plan: dict[str, Any] | None = None
    if not candidate_ids and not load_err and raw is not None:
        computed_plan = run_siting_plan_for_ai(
            max_stations=min(5, clamped_max),
            scenario=actual_scenario,
            threshold_minutes=safe_threshold,
        )
        if computed_plan.get("ok"):
            candidate_ids = [site["id"] for site in computed_plan.get("sites") or []]
            if coverage_rate is None:
                coverage_rate = computed_plan.get("final_coverage_rate")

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
        "presetSites": snapshot_sites,
    }

    try:
        with get_db_connection() as conn:
            saved = create_plan(
                conn,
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


def _execute_tool_call(tool_call: dict[str, Any]) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    """执行模型请求的工具调用，返回 (工具 JSON 结果, 前端待执行动作列表)。"""
    fn = tool_call.get("function") or {}
    name = fn.get("name")
    args = _parse_tool_args(tool_call)

    if name == "locate_place":
        keyword = str(args.get("keyword") or "").strip()
        matches = search_local_places(keyword, limit=5)
        if not matches:
            return {"found": False, "keyword": keyword, "matches": []}, []

        best = matches[0]
        action = {
            "type": "fly_to",
            "name": best["name"],
            "category": best["category"],
            "lng": best["lng"],
            "lat": best["lat"],
            "zoom": DEFAULT_FLY_ZOOM,
        }
        return {"found": True, "selected": best, "matches": matches}, [action]

    if name == "query_nearby_stations":
        res = query_nearby_stations_for_ai(
            keyword=str(args.get("keyword") or ""),
            lng=float(args["lng"]) if isinstance(args.get("lng"), (int, float)) else None,
            lat=float(args["lat"]) if isinstance(args.get("lat"), (int, float)) else None,
            radius_m=_safe_float(args.get("radius_m"), 1000.0),
            public_only=bool(args.get("public_only", False)),
            limit=_safe_int(args.get("limit"), 5),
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
        )
        if not res.get("ok"):
            return res, []

        actions = [{
            "type": "demand_grids",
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
        )
        if not plan.get("ok"):
            return plan, []

        action = {
            "type": "siting_plan",
            "scenario": plan["scenario"],
            "scenario_label": plan["scenario_label"],
            "threshold_minutes": plan["threshold_minutes"],
            "max_stations": plan["max_stations"],
            "demand_weighted": plan["demand_weighted"],
            "demand_basis": plan["demand_basis"],
            "baseline_coverage_rate": plan["baseline_coverage_rate"],
            "final_coverage_rate": plan["final_coverage_rate"],
            "stop_reason": plan["stop_reason"],
            "sites": plan["sites"],
        }
        return plan, [action]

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
        )
        if not saved_res.get("ok"):
            return saved_res, []

        plan_row = saved_res["plan"]
        action = {
            "type": "plan_saved",
            "id": plan_row["id"],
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


def run_ai_chat(message: str, history: list[dict[str, str]] | None = None) -> dict[str, Any]:
    """执行一次完整的 AI 对话（支持多步工具链调用），返回中文回复与地图控制动作。"""
    config = _load_ai_config()
    messages: list[dict[str, Any]] = [{"role": "system", "content": SYSTEM_PROMPT}]
    for item in (history or [])[-8:]:
        role = item.get("role")
        content = str(item.get("content") or "").strip()
        if role in ("user", "assistant") and content:
            messages.append({"role": role, "content": content})
    messages.append({"role": "user", "content": message.strip()})

    collected_actions: list[dict[str, Any]] = []
    for round_idx in range(MAX_TOOL_ROUNDS + 1):
        tools_for_turn = ALL_AI_TOOLS if round_idx < MAX_TOOL_ROUNDS else None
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
            tool_result, actions = _execute_tool_call(call)
            collected_actions.extend(actions)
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
