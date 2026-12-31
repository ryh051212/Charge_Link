"""基础健康检查、受控只读地图资产、跨区对比与 3D 城市建模图层路由。"""
import json
import math
from typing import Any

from fastapi import APIRouter, Query
from fastapi.responses import FileResponse, JSONResponse, Response

from backend.ai import build_weighted_siting_inputs
from backend.geodata.city3d_clip import clip_local_city3d_scene
from backend.db import probe_database_health
from backend.planning.demand import get_scenario_demand_snapshot
from backend.paths import (
    ASSET_FILES,
    CITY3D_LAYER_KEYS,
    PROJECT_ROOT,
    asset_root,
    list_regions_summary,
    load_regions_registry,
    resolve_region_asset_file,
    resolve_region_asset_info,
    resolve_scenario_asset_key,
)
from backend.planning.siting import solve_greedy_max_coverage
from backend.geodata.traffic_live import get_live_traffic_status

router = APIRouter(tags=["data"])

GEOJSON_MEDIA_TYPE = "application/geo+json; charset=utf-8"
JSON_MEDIA_TYPE = "application/json; charset=utf-8"


def serve_controlled_asset(asset_key: str, media_type: str) -> Response:
    """按白名单键名读取受控文件并返回 HTTP 响应（保留 404/500 中文 error 与原始坐标精度）。"""
    file_path = resolve_region_asset_file(None, asset_key)
    if file_path is None or not file_path.is_file():
        missing_name = ASSET_FILES.get(asset_key, asset_key)
        return JSONResponse(
            status_code=404,
            content={"error": f"未找到受控资产文件：{missing_name}"},
        )

    try:
        content = file_path.read_text(encoding="utf-8")
    except OSError as exc:
        return JSONResponse(
            status_code=500,
            content={"error": f"读取受控资产失败：{exc}"},
        )

    return Response(content=content, status_code=200, media_type=media_type)


def serve_region_asset(region: str | None, asset_key: str, media_type: str) -> Response:
    """按研究区与逻辑键名读取受控资产；未传 region 时沿用默认研究区。"""
    if region is None or not region.strip():
        return serve_controlled_asset(asset_key, media_type)

    file_path, rel_path, error_msg = resolve_region_asset_info(region, asset_key)
    if error_msg and file_path is None:
        return JSONResponse(status_code=404, content={"error": error_msg})
    if file_path is None or not file_path.is_file():
        missing_name = rel_path or asset_key
        return JSONResponse(
            status_code=404,
            content={"error": f"未找到受控资产文件：{missing_name}"},
        )

    try:
        content = file_path.read_text(encoding="utf-8")
    except OSError as exc:
        return JSONResponse(
            status_code=500,
            content={"error": f"读取受控资产失败：{exc}"},
        )

    return Response(content=content, status_code=200, media_type=media_type)


@router.get("/api/regions")
def read_regions() -> dict[str, Any]:
    """返回已注册研究区列表、元信息与各模块文件就绪状态。"""
    return list_regions_summary()


def _parse_bbox_param(bbox_raw: str | None) -> tuple[float, float, float, float] | None:
    """解析 ?bbox=minLng,minLat,maxLng,maxLat 查询参数；格式非法时返回 None。"""
    if not bbox_raw or not bbox_raw.strip():
        return None
    parts = [p.strip() for p in bbox_raw.split(",")]
    if len(parts) != 4:
        return None
    try:
        min_lng, min_lat, max_lng, max_lat = (float(p) for p in parts)
    except ValueError:
        return None
    if not all(math.isfinite(v) for v in (min_lng, min_lat, max_lng, max_lat)):
        return None
    if min_lng >= max_lng or min_lat >= max_lat:
        return None
    if not (-180 <= min_lng <= 180 and -180 <= max_lng <= 180 and -90 <= min_lat <= 90 and -90 <= max_lat <= 90):
        return None
    return min_lng, min_lat, max_lng, max_lat


def _geometry_intersects_bbox(geometry: dict[str, Any] | None, bbox: tuple[float, float, float, float]) -> bool:
    """判断任意 GeoJSON 几何体包围盒是否与视口 bbox 相交。"""
    if not isinstance(geometry, dict):
        return False
    min_lng, min_lat, max_lng, max_lat = bbox
    gtype = geometry.get("type")
    coords = geometry.get("coordinates")
    if not isinstance(coords, list) or not coords:
        return False
    if gtype == "Point":
        if len(coords) < 2:
            return False
        lng, lat = coords[0], coords[1]
        if (
            isinstance(lng, bool)
            or isinstance(lat, bool)
            or not isinstance(lng, (int, float))
            or not isinstance(lat, (int, float))
            or not math.isfinite(lng)
            or not math.isfinite(lat)
        ):
            return False
        return min_lng <= lng <= max_lng and min_lat <= lat <= max_lat

    g_min_x = math.inf
    g_min_y = math.inf
    g_max_x = -math.inf
    g_max_y = -math.inf
    stack: list[Any] = [coords]
    while stack:
        node = stack.pop()
        if not isinstance(node, (list, tuple)) or not node:
            continue
        if isinstance(node[0], (int, float)) and len(node) >= 2 and isinstance(node[1], (int, float)):
            x, y = float(node[0]), float(node[1])
            if x < g_min_x:
                g_min_x = x
            if x > g_max_x:
                g_max_x = x
            if y < g_min_y:
                g_min_y = y
            if y > g_max_y:
                g_max_y = y
        else:
            stack.extend(node)
    if not math.isfinite(g_min_x):
        return False
    return not (g_max_x < min_lng or g_min_x > max_lng or g_max_y < min_lat or g_min_y > max_lat)


def serve_region_geojson_with_bbox(
    region: str | None,
    asset_key: str,
    bbox: str | None,
) -> Response:
    """读取受控 GeoJSON；若传入合法 ?bbox= 则按视口裁剪要素，未传则零开销透传原文件。"""
    if bbox is None or not bbox.strip():
        return serve_region_asset(region, asset_key, GEOJSON_MEDIA_TYPE)
    parsed_bbox = _parse_bbox_param(bbox)
    if parsed_bbox is None:
        return JSONResponse(status_code=422, content={"error": "bbox 参数格式错误，应为 minLng,minLat,maxLng,maxLat"})

    file_path, rel_path, error_msg = resolve_region_asset_info(region, asset_key)
    if error_msg and file_path is None:
        return JSONResponse(status_code=404, content={"error": error_msg})
    if file_path is None or not file_path.is_file():
        return JSONResponse(status_code=404, content={"error": f"未找到受控资产文件：{rel_path or asset_key}"})

    try:
        payload = json.loads(file_path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        return JSONResponse(status_code=500, content={"error": f"读取受控资产失败：{exc}"})

    features = payload.get("features") if isinstance(payload, dict) else None
    if not isinstance(features, list):
        return JSONResponse(status_code=500, content={"error": "受控 GeoJSON 缺少 features 数组"})

    clipped = [feat for feat in features if _geometry_intersects_bbox((feat or {}).get("geometry"), parsed_bbox)]
    result = {
        "type": "FeatureCollection",
        "metadata": {
            **(payload.get("metadata") if isinstance(payload.get("metadata"), dict) else {}),
            "clippedByBbox": list(parsed_bbox),
            "clippedFeatureCount": len(clipped),
            "sourceFeatureCount": len(features),
        },
        "features": clipped,
    }
    return Response(
        content=json.dumps(result, ensure_ascii=False, separators=(",", ":")),
        status_code=200,
        media_type=GEOJSON_MEDIA_TYPE,
    )


def _read_json_if_exists(file_path) -> dict[str, Any] | None:
    if file_path is None or not file_path.is_file():
        return None
    try:
        return json.loads(file_path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


@router.get("/api/regions/compare")
def compare_regions(
    scenario: str = Query(default="weekday_morning", description="对比情景键"),
) -> dict[str, Any]:
    """汇总所有已注册研究区在指定情景下的空间规模、覆盖率与推荐 2 站边际增益，用于跨城市可迁移对比。"""
    voronoi_key = resolve_scenario_asset_key("serviceVoronoi", scenario, "weekday_morning")
    actual_scenario = voronoi_key.removeprefix("serviceVoronoi_")
    site_key = resolve_scenario_asset_key("siteSelection", actual_scenario, "weekday_morning")
    summary = list_regions_summary()
    items: list[dict[str, Any]] = []

    for reg in summary["regions"]:
        rid = reg["id"]
        # 大城市与新导入区优先直读预生成的 region_summary.json，毫秒返回避免现场全量重算
        summary_json = _read_json_if_exists(resolve_region_asset_file(rid, "regionSummary"))
        if isinstance(summary_json, dict) and isinstance(summary_json.get("scenarios"), dict):
            sc_entry = summary_json["scenarios"].get(actual_scenario) or {}
            items.append({
                "id": rid,
                "name": reg["name"],
                "city": reg["city"],
                "district": reg["district"],
                "is_default": reg["is_default"],
                "is_simulated": reg["is_simulated"],
                "ev_total_vehicles": reg.get("ev_total_vehicles"),
                "area_km2": summary_json.get("area_km2"),
                "grid_count": summary_json.get("grid_count"),
                "poi_count": summary_json.get("poi_count"),
                "station_count": summary_json.get("station_count"),
                "voronoi_area_coverage_pct": sc_entry.get("voronoi_area_coverage_pct"),
                "blind_grid_count": sc_entry.get("blind_grid_count"),
                "candidate_count": sc_entry.get("candidate_count"),
                "demand_coverage_baseline_pct": sc_entry.get("demand_coverage_baseline_pct"),
                "demand_coverage_after_2_pct": sc_entry.get("demand_coverage_after_2_pct"),
                "two_station_gain_pct": sc_entry.get("two_station_gain_pct"),
                "recommended_2_sites": sc_entry.get("recommended_2_sites") or [],
                "capabilities": reg["capabilities"],
            })
            continue

        pois_json = _read_json_if_exists(resolve_region_asset_file(rid, "pois"))
        stations_json = _read_json_if_exists(resolve_region_asset_file(rid, "stations"))
        voronoi_json = _read_json_if_exists(resolve_region_asset_file(rid, voronoi_key))
        site_json = _read_json_if_exists(resolve_region_asset_file(rid, site_key))
        demand_snap = get_scenario_demand_snapshot(actual_scenario, region=rid)

        poi_features = (pois_json or {}).get("features") or []
        station_features = (stations_json or {}).get("features") or []
        voronoi_meta = (voronoi_json or {}).get("metadata") or {}
        site_meta = (site_json or {}).get("metadata") or {}

        baseline_cov_pct: float | None = None
        after_two_cov_pct: float | None = None
        two_station_gain_pct: float | None = None
        selected_names: list[str] = []

        if site_json:
            candidates_raw = site_json.get("candidates") or []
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
                    two_station_gain_pct = round((f_rate - b_rate) * 100, 1)
                cand_name_map = {
                    str(c.get("id")): str(c.get("shortName") or c.get("name") or c.get("id"))
                    for c in candidates_raw
                }
                selected_names = [
                    cand_name_map.get(cid) or str((cand_by_id.get(cid) or {}).get("shortName") or cid)
                    for cid in greedy.get("selected_candidate_ids") or []
                ]

        items.append({
            "id": rid,
            "name": reg["name"],
            "city": reg["city"],
            "district": reg["district"],
            "is_default": reg["is_default"],
            "is_simulated": reg["is_simulated"],
            "ev_total_vehicles": reg.get("ev_total_vehicles"),
            "analysis_grid_side_m": reg.get("analysis_grid_side_m", 500),
            "area_km2": voronoi_meta.get("totalBoundaryAreaKm2"),
            "grid_count": demand_snap.get("total_grid_count") if demand_snap.get("ok") else site_meta.get("totalGridCount"),
            "poi_count": len(poi_features) if pois_json else None,
            "station_count": len(station_features) if stations_json else None,
            "voronoi_area_coverage_pct": voronoi_meta.get("coveredAreaPct"),
            "blind_grid_count": site_meta.get("baselineBlindGridCount"),
            "candidate_count": site_meta.get("selectedCandidateCount"),
            "demand_coverage_baseline_pct": baseline_cov_pct,
            "demand_coverage_after_2_pct": after_two_cov_pct,
            "two_station_gain_pct": two_station_gain_pct,
            "recommended_2_sites": selected_names,
            "capabilities": reg["capabilities"],
        })

    return {
        "scenario": actual_scenario,
        "regions": items,
    }


@router.get("/api/health")
def read_health() -> dict[str, Any]:
    """只读返回服务存活、静态资产目录、前端构建包与 PostgreSQL/PostGIS 就绪状态。"""
    dist_index = PROJECT_ROOT / "frontend" / "dist" / "index.html"
    asset_ready = asset_root().is_dir()
    dist_ready = dist_index.is_file()
    db_status = probe_database_health()
    overall_status = "ok" if (asset_ready and db_status.get("connected")) else "degraded"
    return {
        "status": overall_status,
        "service": "chargelink-backend",
        "asset_root_ready": asset_ready,
        "dist_ready": dist_ready,
        "database": db_status,
    }


@router.get("/api/boundary")
def read_boundary(region: str | None = Query(default=None)) -> Response:
    """读取研究区边界 GeoJSON（默认许昌市魏都区，支持 ?region= 切换）。"""
    return serve_region_asset(region, "boundary", GEOJSON_MEDIA_TYPE)


@router.get("/api/pois")
def read_pois(
    region: str | None = Query(default=None),
    bbox: str | None = Query(default=None, description="可选视口裁剪框：minLng,minLat,maxLng,maxLat"),
) -> Response:
    """读取五类功能 POI 点位 GeoJSON（支持 ?region= 切换与可选 ?bbox= 视口裁剪）。"""
    return serve_region_geojson_with_bbox(region, "pois", bbox)


@router.get("/api/stations")
def read_stations(region: str | None = Query(default=None)) -> Response:
    """读取 S04 补全后的充电站 GeoJSON（支持 ?region= 切换）。"""
    return serve_region_asset(region, "stations", GEOJSON_MEDIA_TYPE)


@router.get("/api/stations-dedup")
def read_stations_dedup(region: str | None = Query(default=None)) -> Response:
    """读取物理去重与楼内/地库识别后的充电站 GeoJSON（支持 ?region= 切换）。"""
    return serve_region_asset(region, "stationsDedup", GEOJSON_MEDIA_TYPE)


@router.get("/api/substations")
def read_substations(
    shape: str = Query(default="points"),
    region: str | None = Query(default=None),
) -> Response:
    """读取变电站 GeoJSON（points 或 polygons，支持 ?region= 切换；已注册非默认区缺失可选变电站图层时返回空集合）。"""
    asset_key = "substationsPolygons" if shape == "polygons" else "substationsPoints"
    resp = serve_region_asset(region, asset_key, GEOJSON_MEDIA_TYPE)
    if resp.status_code == 404 and region is not None and region.strip():
        default_region, _ = load_regions_registry()
        if region.strip() != default_region:
            file_path, _, err_msg = resolve_region_asset_info(region, "boundary")
            if err_msg is None or (file_path is not None and file_path.is_file()):
                return Response(
                    content='{"type":"FeatureCollection","features":[]}',
                    status_code=200,
                    media_type=GEOJSON_MEDIA_TYPE,
                )
    return resp


@router.get("/api/road-speeds")
def read_road_speeds(
    region: str | None = Query(default=None),
    bbox: str | None = Query(default=None, description="可选视口裁剪框：minLng,minLat,maxLng,maxLat"),
) -> Response:
    """读取 S06 多源融合路网速度与拥堵情景 GeoJSON（支持 ?region= 切换与可选 ?bbox= 裁剪）。"""
    return serve_region_geojson_with_bbox(region, "roadSpeeds", bbox)


@router.get("/api/station-service-annotations")
def read_station_service_annotations(region: str | None = Query(default=None)) -> Response:
    """读取 S06 充电站分时路网服务能力标注 JSON（支持 ?region= 切换）。"""
    return serve_region_asset(region, "stationRoadAnnotations", JSON_MEDIA_TYPE)


@router.get("/api/service-voronoi")
def read_service_voronoi(
    scenario: str = "weekday_morning",
    mode: str = Query(default="travel_time", description="泰森口径：travel_time（S07 10分钟纯车程）或 capability（S08 15分钟含排队离线估算）"),
    region: str | None = Query(default=None),
) -> Response:
    """按查询参数 ?scenario=...&mode=...&region=... 读取 S07 纯车程或 S08 能力加权泰森分区 JSON。"""
    cleaned_mode = (mode or "travel_time").strip().lower()
    if cleaned_mode not in ("travel_time", "capability"):
        return JSONResponse(status_code=400, content={"error": "不支持的泰森口径 mode，仅支持 travel_time 或 capability"})

    if cleaned_mode == "travel_time":
        asset_key = resolve_scenario_asset_key("serviceVoronoi", scenario, "weekday_morning")
        return serve_region_asset(region, asset_key, JSON_MEDIA_TYPE)

    asset_key = resolve_scenario_asset_key("serviceVoronoiCapability", scenario, "weekday_morning")
    file_path, rel_path, error_msg = resolve_region_asset_info(region, asset_key)
    if error_msg and file_path is None:
        return JSONResponse(status_code=404, content={"error": error_msg})
    if file_path is None or not file_path.is_file():
        return JSONResponse(status_code=404, content={"error": f"当前研究区未配置能力加权泰森资产：{rel_path or asset_key}"})

    try:
        payload = json.loads(file_path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        return JSONResponse(status_code=500, content={"error": f"读取能力加权泰森资产失败：{exc}"})

    if isinstance(payload, dict):
        meta = dict(payload.get("metadata") or {})
        # 核对并修正 S08 旧字段 coveredCells10Min（实际阈值为 15 分钟），避免下游误把 15 分钟结果当 10 分钟展示
        legacy_cells = meta.pop("coveredCells10Min", None)
        if legacy_cells is not None:
            meta.setdefault("coveredCells15Min", legacy_cells)
            meta["coveredCellsInThreshold"] = legacy_cells
        meta["mode"] = "capability"
        meta["basis"] = "capability"
        meta["travelTimeLimitMin"] = int(meta.get("travelTimeLimitMin") or 15)
        meta["queueTimeIncluded"] = True
        meta["offlineEstimate"] = True
        meta["thresholdLabel"] = "15 分钟、含排队、离线估算"
        payload["metadata"] = meta

    return Response(
        content=json.dumps(payload, ensure_ascii=False, separators=(",", ":")),
        status_code=200,
        media_type=JSON_MEDIA_TYPE,
    )


@router.get("/api/site-selection")
def read_site_selection(
    scenario: str = "weekday_night",
    region: str | None = Query(default=None),
) -> Response:
    """按查询参数 ?scenario=...&region=... 读取 L01 10 分钟新增选址情景 JSON。"""
    asset_key = resolve_scenario_asset_key("siteSelection", scenario, "weekday_night")
    return serve_region_asset(region, asset_key, JSON_MEDIA_TYPE)


_OPTIONAL_CITY3D_LAYERS = frozenset({"landmarks", "road_labels", "water_labels", "landuse", "mask"})


def _serve_city_model(key: str, label: str) -> Response:
    path = resolve_region_asset_file("weidu", key)
    if path is None or not path.is_file():
        return JSONResponse(status_code=404, content={"error": f"未找到{label}模型"})
    return FileResponse(path, media_type="model/gltf-binary")


@router.get("/api/city3d/weidu/xcu.glb")
def read_xcu_campus() -> Response:
    return _serve_city_model("xcuCampus", "许昌学院")


@router.get("/api/city3d/weidu/streets.glb")
def read_street_kit() -> Response:
    return _serve_city_model("streetKit", "街景")


@router.get("/api/city3d/weidu/ev-kit.glb")
def read_ev_kit() -> Response:
    return _serve_city_model("evKit", "车辆与充电桩")


@router.get("/api/city3d/layer")
def read_city3d_layer(
    name: str = Query(default="", description="3D 图层白名单名称"),
    region: str | None = Query(default=None),
    bbox: str | None = Query(default=None, description="可选视口裁剪框：minLng,minLat,maxLng,maxLat"),
) -> Response:
    """读取 3D 城市建模静态图层 GeoJSON；支持可选 ?bbox= 裁剪，非默认区缺失装饰层时返回空要素集合。"""
    layer_name = name.strip()
    asset_key = CITY3D_LAYER_KEYS.get(layer_name)
    if not asset_key:
        return JSONResponse(
            status_code=404,
            content={"error": f"未知的 3D 图层：{name or '(空)'}"},
        )
    resp = serve_region_geojson_with_bbox(region, asset_key, bbox)
    if (
        resp.status_code == 404
        and region is not None
        and region.strip()
        and layer_name in _OPTIONAL_CITY3D_LAYERS
    ):
        default_region, _ = load_regions_registry()
        if region.strip() != default_region:
            file_path, _, err_msg = resolve_region_asset_info(region, "boundary")
            if err_msg is None or (file_path is not None and file_path.is_file()):
                return Response(
                    content='{"type":"FeatureCollection","features":[]}',
                    status_code=200,
                    media_type=GEOJSON_MEDIA_TYPE,
                )
    if resp.status_code == 200:
        resp.headers["Cache-Control"] = "public, max-age=3600"
    return resp


@router.get("/api/city3d/glyphs/{font_path:path}")
def read_city3d_glyphs(font_path: str) -> Response:
    """MapLibre 中文注记已由本地栅格化，返回合法空 PBF 兜底零星 ASCII 字符以避免 404。"""
    _ = font_path
    return Response(
        content=b"",
        status_code=200,
        media_type="application/x-protobuf",
        headers={"Cache-Control": "public, max-age=86400"},
    )


@router.get("/api/city3d/local-scene")
def read_local_city3d_scene(
    lng: float = Query(ge=-180, le=180, allow_inf_nan=False, description="选址中心经度（WGS84）"),
    lat: float = Query(ge=-90, le=90, allow_inf_nan=False, description="选址中心纬度（WGS84）"),
    radiusM: float = Query(default=1000.0, gt=0, allow_inf_nan=False, description="局部裁剪半径（米，自动约束至 400..1600）"),
    region: str | None = Query(default=None, description="研究区 ID"),
) -> dict[str, Any]:
    """按坐标、半径与研究区裁剪局部 3D 建筑、地标、路网与水系，返回轻量场景与统计。"""
    return clip_local_city3d_scene(lng=lng, lat=lat, radius_m=radiusM, region=region)


@router.get("/api/traffic/live")
def read_live_traffic_status(
    region: str | None = Query(default=None, description="研究区 ID"),
    force: bool = Query(default=False, description="是否跳过 3 分钟缓存强制刷新"),
) -> dict[str, Any]:
    """读取研究区高德实时交通态势摘要（未配 AMAP_WEB_SERVICE_KEY 时如实返回 tile_only）。"""
    return get_live_traffic_status(region=region, force_refresh=force)


@router.get("/api/demand-mcs")
def read_demand_mcs(
    scenario: str = Query(default="weekday_morning", description="8 个日型×时段情景键"),
    region: str | None = Query(default=None, description="研究区 ID"),
) -> Response:
    """读取 D01 纯潜在需求快照（建筑 GFA 精确相交 + 200m 平滑 + 重力马尔可夫 + SOC 蒙特卡洛，零站点依赖）。"""
    asset_key = resolve_scenario_asset_key("demandMcs", scenario, "weekday_morning")
    return serve_region_asset(region, asset_key, JSON_MEDIA_TYPE)


@router.get("/api/demand-mcs/meta")
def read_demand_mcs_meta(
    region: str | None = Query(default=None, description="研究区 ID"),
) -> Response:
    """读取 D01 纯需求总索引（守恒断言、参数可辨识性矩阵与 MAUP 摘要）。"""
    return serve_region_asset(region, "demandMcsIndex", JSON_MEDIA_TYPE)


@router.get("/api/demand-mcs/traces")
def read_demand_mcs_traces(
    region: str | None = Query(default=None, description="研究区 ID"),
) -> Response:
    """读取 D01 第 1 轮典型虚拟代表车「电子行程卡」（用于核查 SOC 守恒与答辩展示，非真实车牌）。"""
    return serve_region_asset(region, "demandMcsTraces", JSON_MEDIA_TYPE)
