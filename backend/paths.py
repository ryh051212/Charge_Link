"""受控资产白名单路径映射（Python 后端版，与 scripts/lib/source-paths.mjs 保持同口径）。

为什么要有这个文件：
- 数据文件统一存放在项目外部的兄弟目录 Cl资产整理，不复制进代码仓库。
- 所有接口只能按这里的白名单键名查文件，绝不把浏览器传来的字符串直接拼成磁盘路径，
  从而彻底防止“路径穿越”越权读取（例如传入 ../../Windows/...）。
"""
import os
from pathlib import Path

# 代码仓库根目录：backend/paths.py -> 父级 backend -> 再上一级即 ChargeLink 根目录
PROJECT_ROOT = Path(__file__).resolve().parents[1]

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
    # S06 多源融合路网速度与拥堵情景 GeoJSON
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
for _scenario in SCENARIO_KEYS:
    ASSET_FILES[f"serviceVoronoi_{_scenario}"] = (
        f"99_新数据待整理/魏都区路网泰森分区与10分钟范围_S07_20261124/service_voronoi_10min_{_scenario}.json"
    )
    ASSET_FILES[f"siteSelection_{_scenario}"] = (
        f"{SITE_SELECTION_ASSET_DIR}/site_selection_10min_{_scenario}.json"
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
