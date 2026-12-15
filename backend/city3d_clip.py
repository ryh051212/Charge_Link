"""魏都区 3D 城市建模 1km 局部裁剪与内存 BBox 索引模块（B12）。

职责划分：
- 纯计算与空间裁剪模块，不依赖 FastAPI，便于单元测试与独立复用；
- 按受控白名单读取 08_魏都区3D城市建模 5 份 GeoJSON，按当前资产根目录缓存 BBox 索引；
- 每次请求按给定经纬度与半径（400–1600m）执行「BBox 粗筛 + 距离精筛」，输出轻量局部 3D 场景与统计指标。
"""
from collections import OrderedDict
import json
import math
import threading
from typing import Any

from backend.paths import DEFAULT_REGION_ID, asset_root, load_regions_registry, resolve_region_asset_file

METERS_PER_DEG_LAT = 111200.0
_MAX_CACHED_REGIONS = 2
_SPATIAL_BUCKET_DEG = 0.003

# 按资产根目录与研究区隔离缓存空间桶索引（带 LRU 上限，防止多大城市切换撑爆内存）
_index_lock = threading.Lock()
_cached_root_key: str | None = None
_cached_indexes_by_region: OrderedDict[str, dict[str, dict[str, Any]]] = OrderedDict()


def reset_city3d_index_cache() -> None:
    """清空内存 BBox 索引缓存（仅供自动化测试或强制重载使用）。"""
    global _cached_root_key
    with _index_lock:
        _cached_root_key = None
        _cached_indexes_by_region.clear()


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


def _build_spatial_layer_index(items: list[dict[str, Any]]) -> dict[str, Any]:
    """为单个图层要素构建约 300m 经纬度空间哈希桶，避免大城市几十万栋建筑线性全扫。"""
    buckets: dict[tuple[int, int], list[int]] = {}
    for idx, item in enumerate(items):
        bbox = item["bbox"]
        x0 = math.floor(bbox["min_lng"] / _SPATIAL_BUCKET_DEG)
        x1 = math.floor(bbox["max_lng"] / _SPATIAL_BUCKET_DEG)
        y0 = math.floor(bbox["min_lat"] / _SPATIAL_BUCKET_DEG)
        y1 = math.floor(bbox["max_lat"] / _SPATIAL_BUCKET_DEG)
        # 极端跨城巨型水系/路网要素跨度太大时限制桶写入数，放入 overflow 列表
        if (x1 - x0 + 1) * (y1 - y0 + 1) > 64:
            buckets.setdefault((-1_000_000, -1_000_000), []).append(idx)
            continue
        for bx in range(x0, x1 + 1):
            for by in range(y0, y1 + 1):
                buckets.setdefault((bx, by), []).append(idx)
    return {"items": items, "buckets": buckets}


def _query_spatial_layer(layer_index: dict[str, Any], query_box: dict[str, float]) -> list[dict[str, Any]]:
    """按外包盒查空间桶并去重，返回候选要素列表。"""
    items = layer_index["items"]
    if not items:
        return []
    buckets = layer_index["buckets"]
    x0 = math.floor(query_box["min_lng"] / _SPATIAL_BUCKET_DEG)
    x1 = math.floor(query_box["max_lng"] / _SPATIAL_BUCKET_DEG)
    y0 = math.floor(query_box["min_lat"] / _SPATIAL_BUCKET_DEG)
    y1 = math.floor(query_box["max_lat"] / _SPATIAL_BUCKET_DEG)

    seen: set[int] = set()
    hits: list[dict[str, Any]] = []
    overflow = buckets.get((-1_000_000, -1_000_000))
    if overflow:
        for idx in overflow:
            if idx not in seen:
                seen.add(idx)
                item = items[idx]
                if _intersects_bbox(item["bbox"], query_box):
                    hits.append(item)

    for bx in range(x0, x1 + 1):
        for by in range(y0, y1 + 1):
            bucket = buckets.get((bx, by))
            if not bucket:
                continue
            for idx in bucket:
                if idx in seen:
                    continue
                seen.add(idx)
                item = items[idx]
                if _intersects_bbox(item["bbox"], query_box):
                    hits.append(item)
    return hits


def _load_indexed_geojson(asset_key: str, region: str | None = None) -> dict[str, Any]:
    """读取单个白名单 GeoJSON 文件并为每个有效要素建立空间桶 + BBox 索引。"""
    file_path = resolve_region_asset_file(region, asset_key)
    if file_path is None or not file_path.exists():
        return {"items": [], "buckets": {}}
    try:
        raw = json.loads(file_path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {"items": [], "buckets": {}}
    features = raw.get("features") if isinstance(raw, dict) else None
    if not isinstance(features, list):
        return {"items": [], "buckets": {}}

    indexed: list[dict[str, Any]] = []
    for feat in features:
        if not isinstance(feat, dict):
            continue
        bbox = _compute_feature_bbox(feat.get("geometry"))
        if bbox is None:
            continue
        indexed.append({"feat": feat, "bbox": bbox})
    return _build_spatial_layer_index(indexed)


def _get_or_build_city3d_index(region: str | None = None) -> dict[str, dict[str, Any]]:
    """懒加载并 LRU 缓存指定研究区 3D 城市建模图层的空间桶索引（最多常驻 2 个城市）。"""
    global _cached_root_key
    current_root = str(asset_root())
    default_region, _ = load_regions_registry()
    effective_region = (region or "").strip() or default_region or DEFAULT_REGION_ID

    with _index_lock:
        if _cached_root_key == current_root and effective_region in _cached_indexes_by_region:
            _cached_indexes_by_region.move_to_end(effective_region)
            return _cached_indexes_by_region[effective_region]
        built = {
            "buildings": _load_indexed_geojson("city3dBuildings", effective_region),
            "landmarks": _load_indexed_geojson("city3dLandmarks", effective_region),
            "roads": _load_indexed_geojson("city3dRoads", effective_region),
            "water": _load_indexed_geojson("city3dWater", effective_region),
            "landuse": _load_indexed_geojson("city3dLanduse", effective_region),
        }
        if _cached_root_key != current_root:
            _cached_indexes_by_region.clear()
            _cached_root_key = current_root
        _cached_indexes_by_region[effective_region] = built
        _cached_indexes_by_region.move_to_end(effective_region)
        while len(_cached_indexes_by_region) > _MAX_CACHED_REGIONS:
            _cached_indexes_by_region.popitem(last=False)
        return built


def _intersects_bbox(a: dict[str, float], b: dict[str, float]) -> bool:
    """判断两个经纬度外包矩形是否有重叠（粗筛，只需 4 次浮点比较）。"""
    return not (
        a["max_lng"] < b["min_lng"]
        or a["min_lng"] > b["max_lng"]
        or a["max_lat"] < b["min_lat"]
        or a["min_lat"] > b["max_lat"]
    )


def _meters_per_deg_lng(ref_lat: float) -> float:
    return METERS_PER_DEG_LAT * max(0.1, math.cos(math.radians(ref_lat)))


def _distance_meters(lng_a: float, lat_a: float, lng_b: float, lat_b: float) -> float:
    """按参考纬度计算的局部平面近似距离（米）。"""
    m_lng = _meters_per_deg_lng(lat_b)
    return math.hypot((lng_a - lng_b) * m_lng, (lat_a - lat_b) * METERS_PER_DEG_LAT)


def clip_local_city3d_scene(
    *,
    lng: float,
    lat: float,
    radius_m: float = 1000.0,
    region: str | None = None,
) -> dict[str, Any]:
    """按给定坐标、半径与研究区裁剪局部 3D 城市建模场景并输出统计指标。"""
    if not (math.isfinite(lng) and math.isfinite(lat)):
        raise ValueError("缺少有效的经纬度坐标（lng / lat）")

    safe_radius = float(radius_m) if (radius_m is not None and math.isfinite(radius_m) and radius_m > 0) else 1000.0
    clamped_radius_m = max(400, min(1600, round(safe_radius)))
    pad_radius_m = clamped_radius_m + 120
    d_lng = pad_radius_m / _meters_per_deg_lng(lat)
    d_lat = pad_radius_m / METERS_PER_DEG_LAT

    query_box = {
        "min_lng": lng - d_lng,
        "max_lng": lng + d_lng,
        "min_lat": lat - d_lat,
        "max_lat": lat + d_lat,
    }

    idx = _get_or_build_city3d_index(region=region)

    # 1. 建筑：BBox 粗筛 + 中心距离 <= radius + 60m 精筛，并统计高度与实名覆盖
    buildings: list[dict[str, Any]] = []
    named_building_count = 0
    height_sum = 0.0
    valid_height_count = 0
    max_height_m = 0.0
    tallest_name = ""
    total_footprint_area_m2 = 0.0
    building_clip_radius_m = clamped_radius_m + 60

    for item in _query_spatial_layer(idx["buildings"], query_box):
        bbox = item["bbox"]
        if _distance_meters(bbox["c_lng"], bbox["c_lat"], lng, lat) > building_clip_radius_m:
            continue

        feat = item["feat"]
        buildings.append(feat)
        props = feat.get("properties") or {}
        raw_h = props.get("h") if props.get("h") is not None else props.get("height")
        has_valid_h = (
            not isinstance(raw_h, bool)
            and isinstance(raw_h, (int, float))
            and math.isfinite(raw_h)
            and raw_h > 0
        )
        h = float(raw_h) if has_valid_h else None
        raw_a = props.get("a") if props.get("a") is not None else props.get("area")
        area = (
            float(raw_a)
            if not isinstance(raw_a, bool) and isinstance(raw_a, (int, float)) and math.isfinite(raw_a) and raw_a > 0
            else 0.0
        )
        raw_n = props.get("n") if props.get("n") is not None else props.get("name")
        name = raw_n.strip() if isinstance(raw_n, str) else ""

        if name:
            named_building_count += 1
        if h is not None:
            height_sum += h
            valid_height_count += 1
            if h > max_height_m:
                max_height_m = h
                tallest_name = name or str(props.get("cl") or "")
        total_footprint_area_m2 += area

    # 2. 分层地标：外扩 1.25 倍半径保证标志性建筑不被切半
    landmark_box = {
        "min_lng": lng - d_lng * 1.25,
        "max_lng": lng + d_lng * 1.25,
        "min_lat": lat - d_lat * 1.25,
        "max_lat": lat + d_lat * 1.25,
    }
    landmarks: list[dict[str, Any]] = []
    landmark_names: set[str] = set()
    for item in _query_spatial_layer(idx["landmarks"], landmark_box):
        feat = item["feat"]
        landmarks.append(feat)
        l_name = (feat.get("properties") or {}).get("name")
        if l_name:
            landmark_names.add(str(l_name))

    # 3. 道路、水系、用地：按外扩包围盒裁剪保证边界衔接完整
    roads = [item["feat"] for item in _query_spatial_layer(idx["roads"], query_box)]
    water = [item["feat"] for item in _query_spatial_layer(idx["water"], query_box)]
    landuse = [item["feat"] for item in _query_spatial_layer(idx["landuse"], query_box)]

    # 仅对有真实高度数据的建筑求均值，不把缺失高度当 0m 拉低均值；建筑密度分母与建筑筛选半径同口径
    avg_height_m = round(height_sum / valid_height_count, 1) if valid_height_count > 0 else 0.0
    circle_area_m2 = math.pi * building_clip_radius_m * building_clip_radius_m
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
