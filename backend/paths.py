"""受控资产白名单路径映射（Python 后端版，与 scripts/lib/source-paths.mjs 保持同口径）。

为什么要有这个文件：
- 数据文件统一存放在项目外部的兄弟目录 Cl资产整理，不复制进代码仓库。
- 所有接口只能按这里的白名单键名查文件，绝不把浏览器传来的字符串直接拼成磁盘路径，
  从而彻底防止“路径穿越”越权读取（例如传入 ../../Windows/...）。
"""
import json
import os
from pathlib import Path
import re
from typing import Any

from backend import BACKEND_DIR


PROJECT_ROOT = BACKEND_DIR.parent

# 默认研究区与全局区域注册表相对路径（受控于 Cl资产整理 根目录）
DEFAULT_REGION_ID = "weidu"
REGIONS_MANIFEST_REL_PATH = "01_业务数据/managed/regions.json"
_REGION_ID_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{0,63}$")

# 8 个标准“日型 × 时段”情景名称；与 S07 服务泰森、L01 新增选址的数据文件名后缀一一对应
SCENARIO_KEYS: tuple[str, ...] = (
    "weekday_early_morning",
    "weekday_morning",
    "weekday_afternoon",
    "weekday_night",
    "weekend_early_morning",
    "weekend_morning",
    "weekend_afternoon",
    "weekend_night",
)

# 受控资产白名单：逻辑键名 -> 相对 Cl资产整理 根目录的文件路径
# 只有登记在这张表里的文件，后端才允许对外读取
ASSET_FILES: dict[str, str] = {
    # 许昌市魏都区研究边界（EPSG:4326 / WGS84，1 个 Polygon 要素）
    "boundary": "02_研究区基础数据/boundary/weidu_boundary.geojson",
    # 许昌市魏都区五类高德 POI 点位（EPSG:4326 / WGS84，1,993 条记录）
    "pois": "02_研究区基础数据/pois/pois.geojson",
    # 许昌市魏都区既有 247 座充电站 S04 情景补全集
    "stations": "99_新数据待整理/魏都区充电站247情景补全_S04_20261122/charging_stations_247_s04_enriched.geojson",
    # S08 物理去重与楼内/地库识别后的实体充电站集（用于 3D 防穿模展示）
    "stationsDedup": "99_新数据待整理/魏都区充电站物理去重_S08_20261129/charging_stations_physical_dedup_s08.geojson",
    # 魏都区及周边 10km 变电站空间数据（OSM 21 座，EPSG:4326）
    "substationsPoints": "99_新数据待整理/魏都区变电站数据_20261203/weidu_substations_osm_points_20261203_v01.geojson",
    "substationsPolygons": "99_新数据待整理/魏都区变电站数据_20261203/weidu_substations_osm_polygons_20261203_v01.geojson",
    # S06 多源融合路网速度与拥堵情景 GeoJSON 与道路拓扑
    "roadNetwork": "02_研究区基础数据/roads/road_network.json",
    "roadSpeeds": "99_新数据待整理/魏都区路网速度与拥堵情景_S06_20261124/weidu_roads_speed_scenarios.geojson",
    # S06 247 座充电站分时路网服务能力标注 JSON
    "stationRoadAnnotations": "99_新数据待整理/魏都区路网速度与拥堵情景_S06_20261124/station_service_road_annotations.json",
    # 08 许昌市魏都区 3D 城市建模归档资产（WGS84）
    "city3dBuildings": "08_魏都区3D城市建模/buildings_all.geojson",
    "city3dLandmarks": "08_魏都区3D城市建模/hero_landmarks_3d.geojson",
    "city3dRoads": "08_魏都区3D城市建模/roads.geojson",
    "city3dRoadLabels": "08_魏都区3D城市建模/road_labels.geojson",
    "city3dWater": "08_魏都区3D城市建模/water.geojson",
    "city3dWaterLabels": "08_魏都区3D城市建模/water_labels.geojson",
    "city3dLanduse": "08_魏都区3D城市建模/landuse.geojson",
    "city3dBoundary": "08_魏都区3D城市建模/boundary.geojson",
    "city3dMask": "08_魏都区3D城市建模/weidu_mask.geojson",
    "streetKit": "99_新数据待整理/魏都街景3D_20261224/streets.glb",
    "evKit": "99_新数据待整理/车辆与充电站3D_20261223/ev-kit.glb",
    "xcuCampus": "99_新数据待整理/许昌学院3D_20261223/xcu.glb",
}

# 3D 城市模型静态图层查询参数白名单：?name= -> ASSET_FILES 键名
CITY3D_LAYER_KEYS: dict[str, str] = {
    "buildings": "city3dBuildings",
    "landmarks": "city3dLandmarks",
    "roads": "city3dRoads",
    "road_labels": "city3dRoadLabels",
    "water": "city3dWater",
    "water_labels": "city3dWaterLabels",
    "landuse": "city3dLanduse",
    "boundary": "city3dBoundary",
    "mask": "city3dMask",
}

# 用循环把 S07（10 分钟路网泰森）和 L01（10 分钟新增选址）各 8 个情景文件批量登记进白名单，
# 既避免手写 16 条重复路径出错，又保证每个文件名都在受控范围内
SITE_SELECTION_ASSET_DIR = "99_新数据待整理/魏都区新增选址候选与10分钟耗时_L01_20261204_v3"
CAPABILITY_VORONOI_ASSET_DIR = "99_新数据待整理/魏都区能力加权泰森与服务范围_S08_20261125"
DEMAND_MCS_ASSET_DIR = "99_新数据待整理/魏都区需求GFA蒙特卡洛_D01_20261228"
ASSET_FILES["demandMcsIndex"] = f"{DEMAND_MCS_ASSET_DIR}/index.json"
ASSET_FILES["demandMcsMaup"] = f"{DEMAND_MCS_ASSET_DIR}/maup_report.json"
ASSET_FILES["demandMcsTraces"] = f"{DEMAND_MCS_ASSET_DIR}/sample_traces.json"
ASSET_FILES["demandMcsGfaWeights"] = f"{DEMAND_MCS_ASSET_DIR}/hex_gfa_weights_500m.json"
for _scenario in SCENARIO_KEYS:
    ASSET_FILES[f"serviceVoronoi_{_scenario}"] = (
        f"99_新数据待整理/魏都区路网泰森分区与10分钟范围_S07_20261124/service_voronoi_10min_{_scenario}.json"
    )
    ASSET_FILES[f"serviceVoronoiCapability_{_scenario}"] = (
        f"{CAPABILITY_VORONOI_ASSET_DIR}/service_voronoi_capability_15min_{_scenario}.json"
    )
    ASSET_FILES[f"siteSelection_{_scenario}"] = (
        f"{SITE_SELECTION_ASSET_DIR}/site_selection_10min_{_scenario}.json"
    )
    ASSET_FILES[f"demandMcs_{_scenario}"] = (
        f"{DEMAND_MCS_ASSET_DIR}/demand_gfa_mcs_{_scenario}.json"
    )


def asset_root() -> Path:
    """解析资产根目录：优先读取环境变量，未配置时默认找兄弟目录 Cl资产整理。

    支持 CHARGELINK_ASSET_ROOT 环境变量主要是为了：
    1. 自动化测试时指向临时文件夹（不碰真实大文件）；
    2. 换机器或在不同目录运行时可以不改代码直接指路。
    """
    configured = os.environ.get("CHARGELINK_ASSET_ROOT", "").strip()
    if configured:
        return Path(configured).expanduser().resolve()
    return (PROJECT_ROOT.parent / "Cl资产整理").resolve()


def resolve_asset_file(asset_key: str) -> Path | None:
    """根据白名单键名解析真实磁盘路径；未登记的键名一律返回 None 拦截。"""
    relative_path = ASSET_FILES.get(asset_key)
    if not relative_path:
        return None
    return (asset_root() / relative_path).resolve()


def resolve_scenario_asset_key(prefix: str, scenario: str | None, default_scenario: str) -> str:
    """把 URL 查询参数 scenario 安全映射成白名单键名。

    边界处理：
    - 去掉首尾空白后拼接 prefix 与 scenario，再去 ASSET_FILES 中核对；
    - 传空值、未知情景名或恶意路径（如 ../）时，安全回退到默认情景键，绝不报错崩掉也不越权读文件。
    """
    raw = (scenario or "").strip()
    candidate_key = f"{prefix}_{raw}"
    if candidate_key in ASSET_FILES:
        return candidate_key
    return f"{prefix}_{default_scenario}"


def _build_builtin_weidu_region() -> dict[str, Any]:
    """当资产目录尚未创建 regions.json（如临时测试目录）时，提供默认魏都区条目。"""
    return {
        "id": DEFAULT_REGION_ID,
        "name": "魏都区",
        "city": "许昌市",
        "district": "魏都区",
        "center_wgs84": [113.85, 34.04],
        "default_zoom": 12,
        "ev_total_vehicles": 13311.1,
        "is_simulated": False,
        "description": "许昌市魏都区基准研究区",
        "assets": dict(ASSET_FILES),
    }


def is_valid_region_id(region_id: str | None) -> bool:
    """校验研究区 ID 是否仅包含小写字母、数字、下划线或短横线，彻底拦截路径穿越字符。"""
    if not isinstance(region_id, str):
        return False
    return bool(_REGION_ID_RE.match(region_id.strip()))


def _safe_resolve_under_root(root: Path, relative_path: str) -> Path | None:
    """将相对路径解析为绝对路径，并强制校验其必须位于 asset_root 内部。"""
    cleaned = relative_path.strip() if isinstance(relative_path, str) else ""
    if not cleaned:
        return None
    candidate = (root / cleaned).resolve()
    try:
        if not candidate.is_relative_to(root):
            return None
    except ValueError:
        return None
    return candidate


def load_regions_registry() -> tuple[str, dict[str, dict[str, Any]]]:
    """读取受控区域注册表；缺失或损坏时安全回退内置魏都区配置。"""
    default_region = DEFAULT_REGION_ID
    registry: dict[str, dict[str, Any]] = {
        DEFAULT_REGION_ID: _build_builtin_weidu_region(),
    }

    root = asset_root()
    manifest_path = _safe_resolve_under_root(root, REGIONS_MANIFEST_REL_PATH)
    if manifest_path is None or not manifest_path.is_file():
        return default_region, registry

    try:
        payload = json.loads(manifest_path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return default_region, registry

    if not isinstance(payload, dict):
        return default_region, registry

    raw_regions = payload.get("regions")
    if isinstance(raw_regions, dict):
        for key, item in raw_regions.items():
            if not is_valid_region_id(key) or not isinstance(item, dict):
                continue
            region_id = key.strip()
            assets = item.get("assets")
            registry[region_id] = {
                **item,
                "id": region_id,
                "assets": dict(assets) if isinstance(assets, dict) else {},
            }

    manifest_default = payload.get("default_region")
    if isinstance(manifest_default, str) and manifest_default.strip() in registry:
        default_region = manifest_default.strip()

    return default_region, registry


def _lookup_region_relative_path(region_entry: dict[str, Any], asset_key: str) -> str | None:
    """从单个区域配置中解析逻辑资产键对应的相对路径，支持情景通配模板。"""
    assets = region_entry.get("assets")
    if isinstance(assets, dict):
        direct = assets.get(asset_key)
        if isinstance(direct, str) and direct.strip():
            return direct.strip()

        if asset_key.startswith("serviceVoronoiCapability_"):
            scenario = asset_key.removeprefix("serviceVoronoiCapability_")
            pattern = assets.get("serviceVoronoiCapabilityPattern")
            if scenario in SCENARIO_KEYS and isinstance(pattern, str) and "{scenario}" in pattern:
                return pattern.replace("{scenario}", scenario).strip()

        if asset_key.startswith("serviceVoronoi_"):
            scenario = asset_key.removeprefix("serviceVoronoi_")
            pattern = assets.get("serviceVoronoiPattern")
            if scenario in SCENARIO_KEYS and isinstance(pattern, str) and "{scenario}" in pattern:
                return pattern.replace("{scenario}", scenario).strip()

        if asset_key.startswith("siteSelection_"):
            scenario = asset_key.removeprefix("siteSelection_")
            pattern = assets.get("siteSelectionPattern")
            if scenario in SCENARIO_KEYS and isinstance(pattern, str) and "{scenario}" in pattern:
                return pattern.replace("{scenario}", scenario).strip()

    if region_entry.get("id") == DEFAULT_REGION_ID:
        return ASSET_FILES.get(asset_key)
    return None


def resolve_region_asset_info(
    region_id: str | None,
    asset_key: str,
) -> tuple[Path | None, str | None, str | None]:
    """按研究区与白名单键解析磁盘路径，返回 (绝对路径, 预期相对路径, 错误消息)。"""
    default_region, registry = load_regions_registry()
    cleaned_region = (region_id or "").strip()
    target_region = cleaned_region or default_region

    if not is_valid_region_id(target_region) or target_region not in registry:
        return None, None, f"未注册的研究区：{target_region}"

    region_entry = registry[target_region]
    rel_path = _lookup_region_relative_path(region_entry, asset_key)
    if not rel_path:
        return None, asset_key, f"研究区 {target_region} 未配置受控资产：{asset_key}"

    resolved = _safe_resolve_under_root(asset_root(), rel_path)
    if resolved is None:
        return None, rel_path, f"受控资产路径越界：{rel_path}"

    return resolved, rel_path, None


def resolve_region_asset_file(region_id: str | None, asset_key: str) -> Path | None:
    """仅返回解析后的安全磁盘路径；未知区域、未配置资产或越界路径均返回 None。"""
    resolved, _, _ = resolve_region_asset_info(region_id, asset_key)
    return resolved


def list_regions_summary() -> dict[str, Any]:
    """汇总所有已注册研究区的元信息与各模块文件就绪能力。"""
    default_region, registry = load_regions_registry()
    root = asset_root()
    summaries: list[dict[str, Any]] = []

    for region_id, entry in registry.items():
        def _exists(key: str) -> bool:
            rel = _lookup_region_relative_path(entry, key)
            if not rel:
                return False
            p = _safe_resolve_under_root(root, rel)
            return bool(p is not None and p.is_file())

        raw_grid_side = entry.get("analysis_grid_side_m")
        analysis_grid_side_m = (
            int(round(float(raw_grid_side)))
            if isinstance(raw_grid_side, (int, float)) and not isinstance(raw_grid_side, bool) and raw_grid_side >= 500
            else 500
        )
        summaries.append({
            "id": region_id,
            "name": entry.get("name") or region_id,
            "city": entry.get("city") or "",
            "district": entry.get("district") or "",
            "center_wgs84": entry.get("center_wgs84"),
            "default_zoom": entry.get("default_zoom", 12),
            "ev_total_vehicles": entry.get("ev_total_vehicles"),
            "asset_version": entry.get("asset_version") or "baseline",
            "is_simulated": bool(entry.get("is_simulated", False)),
            "is_default": region_id == default_region,
            "scale_tier": entry.get("scale_tier") or "district",
            "is_large_city": bool(entry.get("is_large_city", False)),
            "analysis_grid_side_m": analysis_grid_side_m,
            "voronoi_cell_m": entry.get("voronoi_cell_m"),
            "building_count": entry.get("building_count"),
            "description": entry.get("description") or "",
            "capabilities": {
                "has_boundary": _exists("boundary"),
                "has_pois": _exists("pois"),
                "has_stations": _exists("stations"),
                "has_road_speeds": _exists("roadSpeeds"),
                "has_service_voronoi": _exists("serviceVoronoi_weekday_morning"),
                "has_capability_voronoi": _exists("serviceVoronoiCapability_weekday_morning"),
                "has_site_selection": _exists("siteSelection_weekday_night"),
                "has_city3d": _exists("city3dBuildings"),
                "has_region_summary": _exists("regionSummary"),
            },
        })

    return {
        "default_region": default_region,
        "regions": summaries,
    }
