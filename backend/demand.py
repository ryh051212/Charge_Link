"""500 米六边形网格需求指数计算模块（与前端 hexGrid.js / gridDemand.js 严格同口径）。

职责说明：
- 纯 Python 实现，零 FastAPI 依赖，可供 AI 助手（backend/ai.py）、选址计算与单元测试直接复用；
- 基于研究区边界 GeoJSON 与五类高德 POI GeoJSON，生成固定 500 米平顶正六边形网格（H001..H182）
  及 8 个「日型 × 时段」情景下的相对潜在需求指数（0~100）与网格车主规模估算；
- 按当前 CHARGELINK_ASSET_ROOT 缓存计算结果，避免重复解析数 MB GeoJSON。
"""
from __future__ import annotations

from collections import OrderedDict
import json
import math
import threading
from typing import Any

from backend.paths import (
    DEFAULT_REGION_ID,
    SCENARIO_KEYS,
    asset_root,
    load_regions_registry,
    resolve_region_asset_file,
)

EARTH_RADIUS_M = 6371008.8
HEX_SIDE_M = 500.0
DEFAULT_EV_TOTAL_VEHICLES = 13311.1
DAY_TYPES: tuple[str, ...] = ("weekday", "weekend")
TIME_PERIODS: tuple[str, ...] = ("early_morning", "morning", "afternoon", "night")
CATEGORY_IDS: tuple[str, ...] = ("residential", "work", "commercial", "leisure", "public_service")

CATEGORY_LABELS: dict[str, str] = {
    "residential": "居住",
    "work": "工作",
    "commercial": "购物",
    "leisure": "休闲",
    "public_service": "公共服务",
}

# 与 gridDemand.js 完全一致的 S04 五类功能 × 日型 × 四时段活动强度权重 A(k, d, t)
ACTIVITY_INTENSITY_WEIGHT: dict[str, dict[str, dict[str, float]]] = {
    "residential": {
        "weekday": {"early_morning": 1.0000, "morning": 0.4167, "afternoon": 0.3000, "night": 0.8833},
        "weekend": {"early_morning": 1.0000, "morning": 0.6250, "afternoon": 0.5500, "night": 0.9250},
    },
    "work": {
        "weekday": {"early_morning": 0.1500, "morning": 0.5750, "afternoon": 1.0000, "night": 0.1500},
        "weekend": {"early_morning": 0.0675, "morning": 0.2587, "afternoon": 0.4500, "night": 0.0675},
    },
    "commercial": {
        "weekday": {"early_morning": 0.1000, "morning": 0.4000, "afternoon": 1.0000, "night": 0.5500},
        "weekend": {"early_morning": 0.1000, "morning": 0.4000, "afternoon": 1.0000, "night": 0.5500},
    },
    "leisure": {
        "weekday": {"early_morning": 0.2000, "morning": 0.6000, "afternoon": 1.0000, "night": 0.6000},
        "weekend": {"early_morning": 0.2000, "morning": 0.6000, "afternoon": 1.0000, "night": 0.6000},
    },
    "public_service": {
        "weekday": {"early_morning": 0.2500, "morning": 0.6167, "afternoon": 0.8000, "night": 0.2500},
        "weekend": {"early_morning": 0.2500, "morning": 0.6167, "afternoon": 0.8000, "night": 0.2500},
    },
}

# 与 gridDemand.js 一致的时段平均充电开始占比（%）
PERIOD_CHARGING_START_PERCENT: dict[str, dict[str, dict[str, float]]] = {
    "residential": {
        "weekday": {"early_morning": 1.17, "morning": 2.50, "afternoon": 3.83, "night": 9.17},
        "weekend": {"early_morning": 1.17, "morning": 2.17, "afternoon": 5.17, "night": 8.17},
    },
    "work": {
        "weekday": {"early_morning": 0.17, "morning": 7.67, "afternoon": 7.33, "night": 1.50},
        "weekend": {"early_morning": 0.17, "morning": 5.17, "afternoon": 8.67, "night": 2.67},
    },
    "commercial": {
        "weekday": {"early_morning": 0.00, "morning": 2.33, "afternoon": 8.67, "night": 5.67},
        "weekend": {"early_morning": 0.00, "morning": 2.33, "afternoon": 9.67, "night": 4.67},
    },
    "leisure": {
        "weekday": {"early_morning": 0.00, "morning": 1.83, "afternoon": 8.50, "night": 6.33},
        "weekend": {"early_morning": 0.00, "morning": 2.17, "afternoon": 9.33, "night": 5.17},
    },
    "public_service": {
        "weekday": {"early_morning": 1.33, "morning": 6.17, "afternoon": 6.50, "night": 2.67},
        "weekend": {"early_morning": 1.33, "morning": 5.50, "afternoon": 7.17, "night": 2.67},
    },
}

# S04 公共充电倾向 Q(k)
PUBLIC_CHARGING_FACTOR: dict[str, float] = {
    "residential": 0.42,
    "work": 0.62,
    "commercial": 0.88,
    "leisure": 0.85,
    "public_service": 0.78,
}

# S04 五类功能区时段私人纯电车主规模参数（辆）
PERIOD_EV_OWNER_SCALE: dict[str, dict[str, dict[str, float]]] = {
    "residential": {
        "weekday": {"early_morning": 8081.48, "morning": 3139.99, "afternoon": 1018.87, "night": 5887.73},
        "weekend": {"early_morning": 8820.32, "morning": 4746.82, "afternoon": 2247.54, "night": 6561.48},
    },
    "work": {
        "weekday": {"early_morning": 1965.75, "morning": 4291.46, "afternoon": 5507.36, "night": 1606.93},
        "weekend": {"early_morning": 965.46, "morning": 2195.81, "afternoon": 2981.96, "night": 766.12},
    },
    "commercial": {
        "weekday": {"early_morning": 608.69, "morning": 1319.04, "afternoon": 2558.03, "night": 2236.74},
        "weekend": {"early_morning": 664.34, "morning": 1482.83, "afternoon": 3077.89, "night": 2282.19},
    },
    "leisure": {
        "weekday": {"early_morning": 1051.63, "morning": 1900.89, "afternoon": 2209.73, "night": 2195.09},
        "weekend": {"early_morning": 1147.77, "morning": 2126.96, "afternoon": 2658.80, "night": 2258.39},
    },
    "public_service": {
        "weekday": {"early_morning": 1199.42, "morning": 2255.58, "afternoon": 1612.97, "night": 980.48},
        "weekend": {"early_morning": 1309.07, "morning": 2354.54, "afternoon": 1940.77, "night": 1038.78},
    },
}


def parse_scenario_key(scenario: str | None) -> tuple[str, str]:
    """将 8 个情景键拆分为 (day_type, time_period)，未知值安全回退到工作日上午。"""
    cleaned = (scenario or "").strip()
    if cleaned not in SCENARIO_KEYS:
        return "weekday", "morning"
    day_type, time_period = cleaned.split("_", 1)
    return day_type, time_period


def _point_in_ring(point: tuple[float, float], ring: list[list[float]]) -> bool:
    px, py = point
    inside = False
    n = len(ring)
    j = n - 1
    for i in range(n):
        xi, yi = ring[i][0], ring[i][1]
        xj, yj = ring[j][0], ring[j][1]
        if (yi > py) != (yj > py):
            denom = yj - yi
            if denom != 0 and px < ((xj - xi) * (py - yi)) / denom + xi:
                inside = not inside
        j = i
    return inside


def _point_in_polygon_rings(point: tuple[float, float], rings: list[list[list[float]]]) -> bool:
    if not rings or not _point_in_ring(point, rings[0]):
        return False
    for hole in rings[1:]:
        if _point_in_ring(point, hole):
            return False
    return True


def _cross_product(a: tuple[float, float], b: tuple[float, float], c: tuple[float, float]) -> float:
    return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])


def _point_on_segment(a: tuple[float, float], b: tuple[float, float], p: tuple[float, float]) -> bool:
    return (
        min(a[0], b[0]) <= p[0] + 1e-9
        and p[0] <= max(a[0], b[0]) + 1e-9
        and min(a[1], b[1]) <= p[1] + 1e-9
        and p[1] <= max(a[1], b[1]) + 1e-9
    )


def _segments_intersect(
    a: tuple[float, float],
    b: tuple[float, float],
    c: tuple[float, float],
    d: tuple[float, float],
) -> bool:
    d1 = _cross_product(a, b, c)
    d2 = _cross_product(a, b, d)
    d3 = _cross_product(c, d, a)
    d4 = _cross_product(c, d, b)
    if ((d1 > 0 and d2 < 0) or (d1 < 0 and d2 > 0)) and ((d3 > 0 and d4 < 0) or (d3 < 0 and d4 > 0)):
        return True
    if d1 == 0 and _point_on_segment(a, b, c):
        return True
    if d2 == 0 and _point_on_segment(a, b, d):
        return True
    if d3 == 0 and _point_on_segment(c, d, a):
        return True
    if d4 == 0 and _point_on_segment(c, d, b):
        return True
    return False


def _compute_rings_bbox(rings: list[list[tuple[float, float]]]) -> tuple[float, float, float, float]:
    min_x = math.inf
    min_y = math.inf
    max_x = -math.inf
    max_y = -math.inf
    for ring in rings:
        for x, y in ring:
            if x < min_x:
                min_x = x
            if y < min_y:
                min_y = y
            if x > max_x:
                max_x = x
            if y > max_y:
                max_y = y
    return min_x, min_y, max_x, max_y


def _extract_polygon_list(geojson: dict[str, Any] | None) -> list[list[list[list[float]]]]:
    polygons: list[list[list[list[float]]]] = []

    def visit(node: Any) -> None:
        if not isinstance(node, dict):
            return
        node_type = node.get("type")
        if node_type == "FeatureCollection":
            for feat in node.get("features") or []:
                visit(feat)
        elif node_type == "Feature":
            visit(node.get("geometry"))
        elif node_type == "GeometryCollection":
            for geom in node.get("geometries") or []:
                visit(geom)
        elif node_type == "Polygon":
            coords = node.get("coordinates")
            if isinstance(coords, list):
                polygons.append(coords)
        elif node_type == "MultiPolygon":
            coords = node.get("coordinates")
            if isinstance(coords, list):
                for poly in coords:
                    if isinstance(poly, list):
                        polygons.append(poly)

    visit(geojson)
    return polygons


def _hex_intersects_polygons(
    hex_center: tuple[float, float],
    hex_ring: list[tuple[float, float]],
    projected_polygons: list[tuple[list[list[tuple[float, float]]], tuple[float, float, float, float]]],
) -> bool:
    h_min_x = hex_ring[3][0]
    h_max_x = hex_ring[0][0]
    h_min_y = hex_ring[4][1]
    h_max_y = hex_ring[1][1]

    for rings, bbox in projected_polygons:
        b_min_x, b_min_y, b_max_x, b_max_y = bbox
        if h_max_x < b_min_x or h_min_x > b_max_x or h_max_y < b_min_y or h_min_y > b_max_y:
            continue

        if _point_in_polygon_rings(hex_center, rings):
            return True
        for corner in hex_ring[:6]:
            if _point_in_polygon_rings(corner, rings):
                return True
        for ring in rings:
            for pt in ring:
                if _point_in_ring(pt, hex_ring):
                    return True
        for i in range(6):
            a = hex_ring[i]
            b = hex_ring[i + 1]
            for ring in rings:
                for k in range(len(ring) - 1):
                    if _segments_intersect(a, b, ring[k], ring[k + 1]):
                        return True
    return False


def generate_weidu_hex_grid(
    boundary_geojson: dict[str, Any] | None,
    side_length_m: float = HEX_SIDE_M,
) -> list[dict[str, Any]]:
    """按 hexGrid.js 完全一致的局部米制投影与行列步进生成 500m 平顶正六边形网格。"""
    raw_polygons = _extract_polygon_list(boundary_geojson)
    if not raw_polygons:
        return []

    min_lng = math.inf
    min_lat = math.inf
    max_lng = -math.inf
    max_lat = -math.inf
    for poly in raw_polygons:
        for ring in poly:
            for pt in ring:
                if len(pt) < 2:
                    continue
                lng, lat = float(pt[0]), float(pt[1])
                if lng < min_lng:
                    min_lng = lng
                if lat < min_lat:
                    min_lat = lat
                if lng > max_lng:
                    max_lng = lng
                if lat > max_lat:
                    max_lat = lat

    ref_lng = (min_lng + max_lng) / 2.0
    ref_lat = (min_lat + max_lat) / 2.0
    meters_per_deg_lat = (math.pi * EARTH_RADIUS_M) / 180.0
    meters_per_deg_lng = meters_per_deg_lat * math.cos(math.radians(ref_lat))

    def to_meters(pt: list[float]) -> tuple[float, float]:
        return (float(pt[0]) - ref_lng) * meters_per_deg_lng, (float(pt[1]) - ref_lat) * meters_per_deg_lat

    def to_lng_lat(pt: tuple[float, float]) -> list[float]:
        return [ref_lng + pt[0] / meters_per_deg_lng, ref_lat + pt[1] / meters_per_deg_lat]

    projected_polygons: list[tuple[list[list[tuple[float, float]]], tuple[float, float, float, float]]] = []
    g_min_x = math.inf
    g_min_y = math.inf
    g_max_x = -math.inf
    g_max_y = -math.inf

    for poly in raw_polygons:
        rings = [[to_meters(pt) for pt in ring if len(pt) >= 2] for ring in poly]
        bbox = _compute_rings_bbox(rings)
        projected_polygons.append((rings, bbox))
        if bbox[0] < g_min_x:
            g_min_x = bbox[0]
        if bbox[1] < g_min_y:
            g_min_y = bbox[1]
        if bbox[2] > g_max_x:
            g_max_x = bbox[2]
        if bbox[3] > g_max_y:
            g_max_y = bbox[3]

    s = float(side_length_m)
    half_height = (math.sqrt(3.0) * s) / 2.0
    col_step = 1.5 * s
    row_step = math.sqrt(3.0) * s

    start_col = math.floor((g_min_x - s) / col_step)
    end_col = math.ceil((g_max_x + s) / col_step)
    start_row = math.floor((g_min_y - half_height) / row_step)
    end_row = math.ceil((g_max_y + half_height) / row_step)

    corner_offsets = (
        (s, 0.0),
        (s / 2.0, half_height),
        (-s / 2.0, half_height),
        (-s, 0.0),
        (-s / 2.0, -half_height),
        (s / 2.0, -half_height),
    )

    grids: list[dict[str, Any]] = []
    seq = 0
    for col in range(start_col, end_col + 1):
        cx = col * col_step
        y_offset = half_height if (col & 1) != 0 else 0.0
        for row in range(start_row, end_row + 1):
            cy = row * row_step + y_offset
            hex_center = (cx, cy)
            hex_ring_m = [(cx + dx, cy + dy) for dx, dy in corner_offsets]
            hex_ring_m.append(hex_ring_m[0])
            if not _hex_intersects_polygons(hex_center, hex_ring_m, projected_polygons):
                continue

            seq += 1
            grid_id = f"H{seq:03d}"
            ring_wgs84 = [to_lng_lat(pt) for pt in hex_ring_m]
            center_wgs84 = to_lng_lat(hex_center)
            lngs = [pt[0] for pt in ring_wgs84]
            lats = [pt[1] for pt in ring_wgs84]
            grids.append({
                "grid_id": grid_id,
                "col": col,
                "row": row,
                "center_lng": round(center_wgs84[0], 6),
                "center_lat": round(center_wgs84[1], 6),
                "ring": ring_wgs84,
                "bbox": (min(lngs), min(lats), max(lngs), max(lats)),
            })

    return grids


def _percentile_95(values: list[float]) -> float | None:
    valid = sorted(v for v in values if isinstance(v, (int, float)) and math.isfinite(v) and v >= 0)
    if not valid:
        return None
    index = (len(valid) - 1) * 0.95
    lower = math.floor(index)
    upper = math.ceil(index)
    return valid[lower] + (valid[upper] - valid[lower]) * (index - lower)


def _compute_grid_raw_period_score(
    intensity: dict[str, float],
    day_type: str,
    time_period: str,
) -> float:
    total = 0.0
    n_cats = len(CATEGORY_IDS)
    for cat_id in CATEGORY_IDS:
        act = ACTIVITY_INTENSITY_WEIGHT[cat_id][day_type][time_period]
        q_factor = PUBLIC_CHARGING_FACTOR[cat_id]
        start_pct = PERIOD_CHARGING_START_PERCENT[cat_id][day_type][time_period]
        total += (act / n_cats) * intensity[cat_id] * q_factor * (start_pct / 100.0)
    return total


def _build_grid_spatial_buckets(
    grids: list[dict[str, Any]],
) -> tuple[float, float, dict[tuple[int, int], list[dict[str, Any]]]]:
    """为六边形网格构建经纬度空间哈希桶，将大城市 POI 落格从 O(P × G) 降为 O(P)。"""
    if not grids:
        return 0.01, 0.01, {}
    sample_bbox = grids[0]["bbox"]
    step_lng = max(0.002, (sample_bbox[2] - sample_bbox[0]) * 1.2)
    step_lat = max(0.002, (sample_bbox[3] - sample_bbox[1]) * 1.2)
    buckets: dict[tuple[int, int], list[dict[str, Any]]] = {}
    for g in grids:
        min_lng, min_lat, max_lng, max_lat = g["bbox"]
        x0 = math.floor(min_lng / step_lng)
        x1 = math.floor(max_lng / step_lng)
        y0 = math.floor(min_lat / step_lat)
        y1 = math.floor(max_lat / step_lat)
        for bx in range(x0, x1 + 1):
            for by in range(y0, y1 + 1):
                buckets.setdefault((bx, by), []).append(g)
    return step_lng, step_lat, buckets


def build_grid_demand_snapshot(
    boundary_geojson: dict[str, Any] | None,
    pois_geojson: dict[str, Any] | None,
    stations_geojson: dict[str, Any] | None = None,
    day_type: str = "weekday",
    time_period: str = "morning",
    ev_total_vehicles: float | None = None,
    side_length_m: float = HEX_SIDE_M,
) -> dict[str, Any]:
    """构建指定「日型 × 时段」的六边形网格需求指数与格内统计快照（支持大城市自适应边长）。"""
    safe_day = day_type if day_type in DAY_TYPES else "weekday"
    safe_period = time_period if time_period in TIME_PERIODS else "morning"
    safe_side_m = (
        float(side_length_m)
        if isinstance(side_length_m, (int, float))
        and not isinstance(side_length_m, bool)
        and math.isfinite(side_length_m)
        and 500.0 <= float(side_length_m) <= 2000.0
        else HEX_SIDE_M
    )
    scale_factor = 1.0
    if (
        isinstance(ev_total_vehicles, (int, float))
        and not isinstance(ev_total_vehicles, bool)
        and math.isfinite(ev_total_vehicles)
        and ev_total_vehicles > 0
    ):
        scale_factor = float(ev_total_vehicles) / DEFAULT_EV_TOTAL_VEHICLES

    grids = generate_weidu_hex_grid(boundary_geojson, safe_side_m)
    if not grids:
        return {"ok": False, "error": "研究区边界为空，无法生成需求网格", "details_by_grid_id": {}}

    counts_by_grid: dict[str, dict[str, int]] = {
        g["grid_id"]: {cat: 0 for cat in CATEGORY_IDS}
        for g in grids
    }
    poi_total_by_grid: dict[str, int] = {g["grid_id"]: 0 for g in grids}
    poi_names_by_grid: dict[str, list[str]] = {g["grid_id"]: [] for g in grids}
    stations_by_grid: dict[str, list[str]] = {g["grid_id"]: [] for g in grids}
    total_counts_by_cat: dict[str, int] = {cat: 0 for cat in CATEGORY_IDS}

    step_lng, step_lat, grid_buckets = _build_grid_spatial_buckets(grids)

    def locate_grid(lng: float, lat: float) -> str | None:
        pt = (lng, lat)
        candidates = grid_buckets.get((math.floor(lng / step_lng), math.floor(lat / step_lat)))
        if not candidates:
            return None
        for g in candidates:
            min_lng, min_lat, max_lng, max_lat = g["bbox"]
            if lng < min_lng or lng > max_lng or lat < min_lat or lat > max_lat:
                continue
            if _point_in_ring(pt, g["ring"]):
                return g["grid_id"]
        return None

    pois_loaded = isinstance((pois_geojson or {}).get("features"), list)
    if pois_loaded:
        for feat in pois_geojson["features"]:
            geom = feat.get("geometry") or {}
            if geom.get("type") != "Point":
                continue
            coords = geom.get("coordinates") or []
            if len(coords) < 2:
                continue
            lng, lat = coords[0], coords[1]
            if not isinstance(lng, (int, float)) or not isinstance(lat, (int, float)):
                continue
            if not (math.isfinite(lng) and math.isfinite(lat)):
                continue
            gid = locate_grid(float(lng), float(lat))
            if not gid:
                continue
            props = feat.get("properties") or {}
            cat = str(props.get("category") or "")
            name = str(props.get("name") or "").strip()
            poi_total_by_grid[gid] += 1
            if name and len(poi_names_by_grid[gid]) < 5:
                poi_names_by_grid[gid].append(name)
            if cat in counts_by_grid[gid]:
                counts_by_grid[gid][cat] += 1
                total_counts_by_cat[cat] += 1

    if isinstance((stations_geojson or {}).get("features"), list):
        for feat in stations_geojson["features"]:
            geom = feat.get("geometry") or {}
            if geom.get("type") != "Point":
                continue
            coords = geom.get("coordinates") or []
            if len(coords) < 2:
                continue
            lng, lat = coords[0], coords[1]
            if not isinstance(lng, (int, float)) or not isinstance(lat, (int, float)):
                continue
            gid = locate_grid(float(lng), float(lat))
            if not gid:
                continue
            name = str((feat.get("properties") or {}).get("name") or "").strip()
            if name:
                stations_by_grid[gid].append(name)

    if not pois_loaded:
        return {
            "ok": False,
            "error": "未加载 POI 数据，需求指数保持未知",
            "details_by_grid_id": {},
        }

    benchmarks: dict[str, float | None] = {}
    for cat_id in CATEGORY_IDS:
        vals = [float(counts_by_grid[g["grid_id"]][cat_id]) for g in grids]
        p95 = _percentile_95(vals)
        non_zero = [v for v in vals if v > 0]
        if p95 is not None and p95 > 0:
            benchmarks[cat_id] = p95
        elif non_zero:
            benchmarks[cat_id] = _percentile_95(non_zero)
        else:
            benchmarks[cat_id] = None

    intensity_by_grid: dict[str, dict[str, float]] = {}
    for g in grids:
        gid = g["grid_id"]
        counts = counts_by_grid[gid]
        intensity: dict[str, float] = {}
        for cat_id in CATEGORY_IDS:
            cnt = counts[cat_id]
            ref = benchmarks[cat_id]
            if cnt == 0 or not ref or ref <= 0:
                intensity[cat_id] = 0.0
            else:
                intensity[cat_id] = min(1.0, cnt / ref)
        intensity_by_grid[gid] = intensity

    global_peak = 0.0
    for g in grids:
        intensity = intensity_by_grid[g["grid_id"]]
        for d in DAY_TYPES:
            for t in TIME_PERIODS:
                score = _compute_grid_raw_period_score(intensity, d, t)
                if score > global_peak:
                    global_peak = score

    details_by_grid_id: dict[str, dict[str, Any]] = {}
    scores_list: list[float] = []
    for g in grids:
        gid = g["grid_id"]
        counts = counts_by_grid[gid]
        total_poi = poi_total_by_grid[gid]
        raw_total = _compute_grid_raw_period_score(intensity_by_grid[gid], safe_day, safe_period)
        demand_index = round((raw_total / global_peak) * 100.0, 1) if global_peak > 0 else 0.0
        scores_list.append(demand_index)

        owner_scale = 0.0
        for cat_id in CATEGORY_IDS:
            cat_total = total_counts_by_cat[cat_id]
            if cat_total > 0:
                district_scale = PERIOD_EV_OWNER_SCALE[cat_id][safe_day][safe_period]
                owner_scale += district_scale * (counts[cat_id] / cat_total)
        owner_scale *= scale_factor

        dominant_label = "无功能 POI"
        if total_poi > 0:
            top_cat = max(CATEGORY_IDS, key=lambda c: counts[c])
            top_share = (counts[top_cat] / total_poi) * 100.0
            dominant_label = (
                f"{CATEGORY_LABELS[top_cat]}主导"
                if top_share >= 50.0
                else f"混合功能（以{CATEGORY_LABELS[top_cat]}为主）"
            )

        details_by_grid_id[gid] = {
            "grid_id": gid,
            "lng": g["center_lng"],
            "lat": g["center_lat"],
            "demand_index": demand_index,
            "demand_rank": None,
            "poi_count": total_poi,
            "poi_counts": counts,
            "sample_pois": poi_names_by_grid[gid],
            "station_count": len(stations_by_grid[gid]),
            "station_names": stations_by_grid[gid],
            "dominant_zone": dominant_label,
            "estimated_owner_scale": round(owner_scale, 2),
        }

    sorted_scores = sorted(scores_list, reverse=True)
    district_mean = round(sum(scores_list) / len(scores_list), 1) if scores_list else None
    rank_by_score: dict[float, int] = {}
    for idx, val in enumerate(sorted_scores):
        rank_by_score.setdefault(val, idx + 1)
    for detail in details_by_grid_id.values():
        detail["demand_rank"] = rank_by_score[detail["demand_index"]]

    return {
        "ok": True,
        "day_type": safe_day,
        "time_period": safe_period,
        "hex_side_length_m": safe_side_m,
        "ev_total_vehicles": round(DEFAULT_EV_TOTAL_VEHICLES * scale_factor, 1),
        "total_grid_count": len(grids),
        "district_mean_index": district_mean,
        "details_by_grid_id": details_by_grid_id,
    }


_MAX_CACHED_SNAPSHOTS = 16
_cache_lock = threading.Lock()
_cached_root: str | None = None
_cached_snapshots: OrderedDict[tuple[str, str, str, float | None, float], dict[str, Any]] = OrderedDict()


def _read_json_asset(asset_key: str, region: str | None = None) -> dict[str, Any] | None:
    path = resolve_region_asset_file(region, asset_key)
    if path is None or not path.is_file():
        return None
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


def _resolve_effective_region(region: str | None) -> tuple[str, float | None, float, str]:
    default_region, registry = load_regions_registry()
    cleaned = (region or "").strip()
    effective_id = cleaned or default_region
    entry = registry.get(effective_id)
    if not isinstance(entry, dict):
        return effective_id, None, HEX_SIDE_M, "baseline"

    ev_total = entry.get("ev_total_vehicles")
    resolved_ev = (
        float(ev_total)
        if isinstance(ev_total, (int, float))
        and not isinstance(ev_total, bool)
        and math.isfinite(ev_total)
        and ev_total > 0
        else None
    )
    raw_side = entry.get("analysis_grid_side_m")
    resolved_side = (
        float(raw_side)
        if isinstance(raw_side, (int, float))
        and not isinstance(raw_side, bool)
        and math.isfinite(raw_side)
        and 500.0 <= float(raw_side) <= 2000.0
        else HEX_SIDE_M
    )
    return effective_id, resolved_ev, resolved_side, entry.get("asset_version") or "baseline"


def get_scenario_demand_snapshot(
    scenario: str | None,
    region: str | None = None,
) -> dict[str, Any]:
    """按资产根目录与研究区缓存并读取指定情景（8 情景之一）的需求快照（带 LRU 上限）。"""
    global _cached_root
    day_type, time_period = parse_scenario_key(scenario)
    canonical = f"{day_type}_{time_period}"
    effective_region, ev_total, side_m, version = _resolve_effective_region(region)
    cache_key = (effective_region or DEFAULT_REGION_ID, canonical, version, ev_total, side_m)
    current_root = str(asset_root())

    with _cache_lock:
        if _cached_root == current_root and cache_key in _cached_snapshots:
            _cached_snapshots.move_to_end(cache_key)
            return _cached_snapshots[cache_key]

    boundary = _read_json_asset("boundary", effective_region)
    pois = _read_json_asset("pois", effective_region)
    stations = _read_json_asset("stations", effective_region)
    snapshot = build_grid_demand_snapshot(
        boundary_geojson=boundary,
        pois_geojson=pois,
        stations_geojson=stations,
        day_type=day_type,
        time_period=time_period,
        ev_total_vehicles=ev_total,
        side_length_m=side_m,
    )
    if snapshot.get("ok"):
        with _cache_lock:
            if _cached_root != current_root:
                _cached_snapshots.clear()
                _cached_root = current_root
            _cached_snapshots[cache_key] = snapshot
            _cached_snapshots.move_to_end(cache_key)
            while len(_cached_snapshots) > _MAX_CACHED_SNAPSHOTS:
                _cached_snapshots.popitem(last=False)
    return snapshot


def find_grid_containing_point(
    lng: float,
    lat: float,
    scenario: str | None = "weekday_morning",
    region: str | None = None,
) -> str | None:
    """查找包含指定 WGS84 坐标点的六边形网格编号（对齐研究区 analysis_grid_side_m）。"""
    effective_region, _, side_m, _ = _resolve_effective_region(region)
    boundary = _read_json_asset("boundary", effective_region)
    grids = generate_weidu_hex_grid(boundary, side_m)
    pt = (lng, lat)
    for g in grids:
        min_lng, min_lat, max_lng, max_lat = g["bbox"]
        if lng < min_lng or lng > max_lng or lat < min_lat or lat > max_lat:
            continue
        if _point_in_ring(pt, g["ring"]):
            return g["grid_id"]
    _ = scenario
    return None
