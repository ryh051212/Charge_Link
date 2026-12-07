"""基础健康检查、受控只读地图资产与 3D 城市建模图层路由。"""
from typing import Any

from fastapi import APIRouter, Query
from fastapi.responses import JSONResponse, Response

from backend.city3d_clip import clip_local_city3d_scene
from backend.db import probe_database_health
from backend.paths import (
    ASSET_FILES,
    CITY3D_LAYER_KEYS,
    PROJECT_ROOT,
    asset_root,
    resolve_asset_file,
    resolve_scenario_asset_key,
)

router = APIRouter(tags=["data"])

GEOJSON_MEDIA_TYPE = "application/geo+json; charset=utf-8"
JSON_MEDIA_TYPE = "application/json; charset=utf-8"


def serve_controlled_asset(asset_key: str, media_type: str) -> Response:
    """按白名单键名读取受控文件并返回 HTTP 响应（保留 404/500 中文 error 与原始坐标精度）。"""
    file_path = resolve_asset_file(asset_key)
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
def read_boundary() -> Response:
    """读取许昌市魏都区研究边界 GeoJSON。"""
    return serve_controlled_asset("boundary", GEOJSON_MEDIA_TYPE)


@router.get("/api/pois")
def read_pois() -> Response:
    """读取许昌市魏都区五类高德 POI 点位 GeoJSON。"""
    return serve_controlled_asset("pois", GEOJSON_MEDIA_TYPE)


@router.get("/api/stations")
def read_stations() -> Response:
    """读取 S04 补全后的 247 座充电站 GeoJSON。"""
    return serve_controlled_asset("stations", GEOJSON_MEDIA_TYPE)


@router.get("/api/stations-dedup")
def read_stations_dedup() -> Response:
    """读取 S08 物理去重与楼内/地库识别后的充电站 GeoJSON。"""
    return serve_controlled_asset("stationsDedup", GEOJSON_MEDIA_TYPE)


@router.get("/api/substations")
def read_substations(shape: str = Query(default="points")) -> Response:
    """读取魏都区及周边 21 座变电站 GeoJSON（points 或 polygons）。"""
    asset_key = "substationsPolygons" if shape == "polygons" else "substationsPoints"
    return serve_controlled_asset(asset_key, GEOJSON_MEDIA_TYPE)


@router.get("/api/road-speeds")
def read_road_speeds() -> Response:
    """读取 S06 多源融合路网速度与拥堵情景 GeoJSON。"""
    return serve_controlled_asset("roadSpeeds", GEOJSON_MEDIA_TYPE)


@router.get("/api/station-service-annotations")
def read_station_service_annotations() -> Response:
    """读取 S06 充电站分时路网服务能力标注 JSON。"""
    return serve_controlled_asset("stationRoadAnnotations", JSON_MEDIA_TYPE)


@router.get("/api/service-voronoi")
def read_service_voronoi(scenario: str = "weekday_morning") -> Response:
    """按查询参数 ?scenario=... 读取 S07 10 分钟路网泰森分区 JSON。"""
    asset_key = resolve_scenario_asset_key("serviceVoronoi", scenario, "weekday_morning")
    return serve_controlled_asset(asset_key, JSON_MEDIA_TYPE)


@router.get("/api/site-selection")
def read_site_selection(scenario: str = "weekday_night") -> Response:
    """按查询参数 ?scenario=... 读取 L01 10 分钟新增选址情景 JSON。"""
    asset_key = resolve_scenario_asset_key("siteSelection", scenario, "weekday_night")
    return serve_controlled_asset(asset_key, JSON_MEDIA_TYPE)


@router.get("/api/city3d/layer")
def read_city3d_layer(name: str = Query(default="", description="3D 图层白名单名称")) -> Response:
    """读取 08_魏都区3D城市建模静态图层 GeoJSON；未知图层返回 404，命中则附带 1 小时缓存头。"""
    asset_key = CITY3D_LAYER_KEYS.get(name.strip())
    if not asset_key:
        return JSONResponse(
            status_code=404,
            content={"error": f"未知的 3D 图层：{name or '(空)'}"},
        )
    resp = serve_controlled_asset(asset_key, GEOJSON_MEDIA_TYPE)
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
) -> dict[str, Any]:
    """按坐标与半径裁剪魏都区 1km 局部 3D 建筑、地标、路网与水系，返回轻量场景与统计。"""
    return clip_local_city3d_scene(lng=lng, lat=lat, radius_m=radiusM)
