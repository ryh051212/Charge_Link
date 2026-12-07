"""魏都区 3D 城市建模 1km 局部裁剪与内存 BBox 索引模块（B12）。

职责划分：
- 纯计算与空间裁剪模块，不依赖 FastAPI，便于单元测试与独立复用；
- 按受控白名单读取 08_魏都区3D城市建模 5 份 GeoJSON，按当前资产根目录缓存 BBox 索引；
- 每次请求按给定经纬度与半径（400–1600m）执行「BBox 粗筛 + 距离精筛」，输出轻量局部 3D 场景与统计指标。
"""
import json
import math
import threading
from typing import Any

from backend.paths import asset_root, resolve_asset_file

METERS_PER_DEG_LAT = 111200.0
METERS_PER_DEG_LNG = 92200.0

# 按资产根目录路径缓存 BBox 索引：既保证生产环境一次加载毫秒复用，又避免测试切换临时目录时串缓存
_index_lock = threading.Lock()
_cached_root_key: str | None = None
_cached_index: dict[str, list[dict[str, Any]]] | None = None


def reset_city3d_index_cache() -> None:
    """清空内存 BBox 索引缓存（仅供自动化测试或强制重载使用）。"""
    global _cached_root_key, _cached_index
    with _index_lock:
        _cached_root_key = None
        _cached_index = None


def _compute_feature_bbox(geometry: dict[str, Any] | None) -> dict[str, float] | None:
    """递归遍历 GeoJSON geometry.coordinates，计算最小外包矩形（BBox）与中心点。"""
    if not isinstance(geometry, dict):
        return None
    coords = geometry.get("coordinates")
    if not isinstance(coords, list) or not coords:
        return None

    min_lng = math.inf
    max_lng = -math.inf
    min_lat = math.inf
    max_lat = -math.inf

    # 用显式栈替代深层递归，避免复杂 MultiPolygon 触发递归栈开销
    stack: list[Any] = [coords]
    while stack:
        node = stack.pop()
        if not isinstance(node, (list, tuple)) or len(node) == 0:
            continue
        if isinstance(node[0], (int, float)) and len(node) >= 2 and isinstance(node[1], (int, float)):
            lng = float(node[0])
            lat = float(node[1])
            if math.isfinite(lng) and math.isfinite(lat):
                if lng < min_lng:
                    min_lng = lng
                if lng > max_lng:
                    max_lng = lng
                if lat < min_lat:
                    min_lat = lat
                if lat > max_lat:
                    max_lat = lat
        else:
            stack.extend(node)

    if not math.isfinite(min_lng):
        return None
    return {
        "min_lng": min_lng,
        "max_lng": max_lng,
        "min_lat": min_lat,
        "max_lat": max_lat,
        "c_lng": (min_lng + max_lng) / 2.0,
        "c_lat": (min_lat + max_lat) / 2.0,
    }


def _load_indexed_geojson(asset_key: str) -> list[dict[str, Any]]:
    """读取单个白名单 GeoJSON 文件并为每个有效要素建立 BBox 索引。"""
    file_path = resolve_asset_file(asset_key)
    if file_path is None or not file_path.exists():
        return []
    try:
        raw = json.loads(file_path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return []
    features = raw.get("features") if isinstance(raw, dict) else None
    if not isinstance(features, list):
        return []

    indexed: list[dict[str, Any]] = []
    for feat in features:
        if not isinstance(feat, dict):
            continue
        bbox = _compute_feature_bbox(feat.get("geometry"))
        if bbox is None:
            continue
        indexed.append({"feat": feat, "bbox": bbox})
    return indexed


def _get_or_build_city3d_index() -> dict[str, list[dict[str, Any]]]:
    """懒加载并缓存 5 类 3D 城市建模图层的 BBox 索引（双重检查锁防冷启动并发重算）。"""
    global _cached_root_key, _cached_index
    current_root = str(asset_root())
    if _cached_index is not None and _cached_root_key == current_root:
        return _cached_index

    with _index_lock:
        if _cached_index is not None and _cached_root_key == current_root:
            return _cached_index
        built = {
            "buildings": _load_indexed_geojson("city3dBuildings"),
            "landmarks": _load_indexed_geojson("city3dLandmarks"),
            "roads": _load_indexed_geojson("city3dRoads"),
            "water": _load_indexed_geojson("city3dWater"),
            "landuse": _load_indexed_geojson("city3dLanduse"),
        }
        _cached_index = built
        _cached_root_key = current_root
        return built


def _intersects_bbox(a: dict[str, float], b: dict[str, float]) -> bool:
    """判断两个经纬度外包矩形是否有重叠（粗筛，只需 4 次浮点比较）。"""
    return not (
        a["max_lng"] < b["min_lng"]
        or a["min_lng"] > b["max_lng"]
        or a["max_lat"] < b["min_lat"]
        or a["min_lat"] > b["max_lat"]
    )


def _distance_meters(lng_a: float, lat_a: float, lng_b: float, lat_b: float) -> float:
    """魏都区局部平面近似距离（米）。"""
    return math.hypot((lng_a - lng_b) * METERS_PER_DEG_LNG, (lat_a - lat_b) * METERS_PER_DEG_LAT)


def clip_local_city3d_scene(
    *,
    lng: float,
    lat: float,
    radius_m: float = 1000.0,
) -> dict[str, Any]:
    """按给定坐标与半径裁剪魏都区局部 3D 城市建模场景并输出统计指标。"""
    if not (math.isfinite(lng) and math.isfinite(lat)):
        raise ValueError("缺少有效的经纬度坐标（lng / lat）")

    safe_radius = float(radius_m) if (radius_m is not None and math.isfinite(radius_m) and radius_m > 0) else 1000.0
    clamped_radius_m = max(400, min(1600, round(safe_radius)))
    pad_radius_m = clamped_radius_m + 120
    d_lng = pad_radius_m / METERS_PER_DEG_LNG
    d_lat = pad_radius_m / METERS_PER_DEG_LAT

    query_box = {
        "min_lng": lng - d_lng,
        "max_lng": lng + d_lng,
        "min_lat": lat - d_lat,
        "max_lat": lat + d_lat,
    }

    idx = _get_or_build_city3d_index()

    # 1. 建筑：BBox 粗筛 + 中心距离 <= radius + 60m 精筛，并统计高度与实名覆盖
    buildings: list[dict[str, Any]] = []
    named_building_count = 0
    height_sum = 0.0
    max_height_m = 0.0
    tallest_name = ""
    total_footprint_area_m2 = 0.0

    for item in idx["buildings"]:
        bbox = item["bbox"]
        if not _intersects_bbox(bbox, query_box):
            continue
        if _distance_meters(bbox["c_lng"], bbox["c_lat"], lng, lat) > clamped_radius_m + 60:
            continue

        feat = item["feat"]
        buildings.append(feat)
        props = feat.get("properties") or {}
        raw_h = props.get("h")
        h = float(raw_h) if isinstance(raw_h, (int, float)) and math.isfinite(raw_h) else 0.0
        raw_a = props.get("a")
        area = float(raw_a) if isinstance(raw_a, (int, float)) and math.isfinite(raw_a) else 0.0
        raw_n = props.get("n")
        name = raw_n.strip() if isinstance(raw_n, str) else ""

        if name:
            named_building_count += 1
        height_sum += h
        total_footprint_area_m2 += area
        if h > max_height_m:
            max_height_m = h
            tallest_name = name or str(props.get("cl") or "")

    # 2. 分层地标：外扩 1.25 倍半径保证标志性建筑不被切半
    landmark_box = {
        "min_lng": lng - d_lng * 1.25,
        "max_lng": lng + d_lng * 1.25,
        "min_lat": lat - d_lat * 1.25,
        "max_lat": lat + d_lat * 1.25,
    }
    landmarks: list[dict[str, Any]] = []
    landmark_names: set[str] = set()
    for item in idx["landmarks"]:
        if not _intersects_bbox(item["bbox"], landmark_box):
            continue
        feat = item["feat"]
        landmarks.append(feat)
        l_name = (feat.get("properties") or {}).get("name")
        if l_name:
            landmark_names.add(str(l_name))

    # 3. 道路、水系、用地：按外扩包围盒裁剪保证边界衔接完整
    roads = [item["feat"] for item in idx["roads"] if _intersects_bbox(item["bbox"], query_box)]
    water = [item["feat"] for item in idx["water"] if _intersects_bbox(item["bbox"], query_box)]
    landuse = [item["feat"] for item in idx["landuse"] if _intersects_bbox(item["bbox"], query_box)]

    avg_height_m = round(height_sum / len(buildings), 1) if buildings else 0.0
    circle_area_m2 = math.pi * clamped_radius_m * clamped_radius_m
    building_density_pct = (
        round(min(100.0, (total_footprint_area_m2 / circle_area_m2) * 100.0), 1)
        if circle_area_m2 > 0
        else 0.0
    )

    return {
        "center": [round(lng, 6), round(lat, 6)],
        "radiusM": clamped_radius_m,
        "stats": {
            "buildingCount": len(buildings),
            "namedBuildingCount": named_building_count,
            "landmarkCount": len(landmark_names),
            "landmarkNames": sorted(landmark_names),
            "avgHeightM": avg_height_m,
            "maxHeightM": round(max_height_m, 1),
            "tallestName": tallest_name,
            "buildingDensityPct": building_density_pct,
            "roadCount": len(roads),
        },
        "buildings": {"type": "FeatureCollection", "features": buildings},
        "landmarks": {"type": "FeatureCollection", "features": landmarks},
        "roads": {"type": "FeatureCollection", "features": roads},
        "water": {"type": "FeatureCollection", "features": water},
        "landuse": {"type": "FeatureCollection", "features": landuse},
    }
