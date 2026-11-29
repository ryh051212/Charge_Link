"""受控资产白名单路径映射（Python 后端版，与 scripts/lib/source-paths.mjs 保持同口径）。

只允许通过显式登记的键名读取 Cl资产整理 目录下的文件，
绝不接受请求直接传入任意磁盘路径，防止路径穿越。
"""
import os
from pathlib import Path

# 代码仓库根目录：backend/paths.py -> backend -> 仓库根
PROJECT_ROOT = Path(__file__).resolve().parents[1]

# 8 个标准日型 × 时段情景键（与 S07 服务泰森、L01 新增选址文件名一一对应）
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

# 受控资产白名单：键名 -> 相对 Cl资产整理 的路径
ASSET_FILES: dict[str, str] = {
    # 许昌市魏都区研究边界（EPSG:4326 / WGS84，1 个 Polygon 要素）
    "boundary": "02_研究区基础数据/boundary/weidu_boundary.geojson",
    # 许昌市魏都区五类高德 POI 点位（EPSG:4326 / WGS84，1,993 条记录）
    "pois": "02_研究区基础数据/pois/pois.geojson",
    # 许昌市魏都区既有 247 座充电站 S04 情景补全集
    "stations": "99_新数据待整理/魏都区充电站247情景补全_S04_20261122/charging_stations_247_s04_enriched.geojson",
    # S08 物理去重与楼内/地库识别充电站集
    "stationsDedup": "99_新数据待整理/魏都区充电站物理去重_S08_20261129/charging_stations_physical_dedup_s08.geojson",
    # S06 多源融合路网速度与拥堵情景 GeoJSON + 247 座充电站路网服务能力标注
    "roadSpeeds": "99_新数据待整理/魏都区路网速度与拥堵情景_S06_20261124/weidu_roads_speed_scenarios.geojson",
    "stationRoadAnnotations": "99_新数据待整理/魏都区路网速度与拥堵情景_S06_20261124/station_service_road_annotations.json",
}

# 批量登记 S07（10 分钟路网泰森）与 L01（10 分钟新增选址）各 8 情景白名单
for _scenario in SCENARIO_KEYS:
    ASSET_FILES[f"serviceVoronoi_{_scenario}"] = (
        f"99_新数据待整理/魏都区路网泰森分区与10分钟范围_S07_20261124/service_voronoi_10min_{_scenario}.json"
    )
    ASSET_FILES[f"siteSelection_{_scenario}"] = (
        f"99_新数据待整理/魏都区新增选址候选与10分钟耗时_L01_20261125/site_selection_10min_{_scenario}.json"
    )


def asset_root() -> Path:
    """返回资产根目录；优先读环境变量 CHARGELINK_ASSET_ROOT，否则找兄弟目录 Cl资产整理。"""
    configured = os.environ.get("CHARGELINK_ASSET_ROOT", "").strip()
    if configured:
        return Path(configured).expanduser().resolve()
    return (PROJECT_ROOT.parent / "Cl资产整理").resolve()


def resolve_asset_file(asset_key: str) -> Path | None:
    """按白名单键名解析真实磁盘路径；未登记的键名直接返回 None。"""
    relative_path = ASSET_FILES.get(asset_key)
    if not relative_path:
        return None
    return (asset_root() / relative_path).resolve()


def resolve_scenario_asset_key(prefix: str, scenario: str | None, default_scenario: str) -> str:
    """把查询参数 scenario 映射到受控白名单键名；空值或非法值安全回退到默认情景。"""
    raw = (scenario or "").strip()
    candidate_key = f"{prefix}_{raw}"
    if candidate_key in ASSET_FILES:
        return candidate_key
    return f"{prefix}_{default_scenario}"
