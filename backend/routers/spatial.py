"""PostGIS 空间查询路由（按球面米距查询附近充电站，支持 ?region= 切换研究区）。"""
from fastapi import APIRouter, Query
from fastapi.responses import JSONResponse
import psycopg2
from pydantic import BaseModel

from backend.db import DatabaseUnavailableError, get_db_connection
from backend.paths import is_valid_region_id, load_regions_registry
from backend.geodata.spatial import find_nearby_stations, find_nearby_stations_from_geojson

router = APIRouter(tags=["spatial"])


class NearbyStationItem(BaseModel):
    """附近充电站单条结果（含球面直线距离，单位：米）。"""

    station_id: str
    name: str
    address: str | None
    charge_type: str | None
    gun_count: int | None
    max_gun_power_kw: float | None
    public_access: bool | None
    inside_boundary: bool | None
    lng: float
    lat: float
    distance_m: float


class NearbyStationsResponse(BaseModel):
    """GET /api/stations/nearby 响应结构：回显查询中心与半径。"""

    query_lng: float
    query_lat: float
    radius_m: float
    public_only: bool
    total: int
    items: list[NearbyStationItem]


@router.get("/api/stations/nearby", response_model=NearbyStationsResponse)
def read_nearby_stations(
    lng: float = Query(ge=-180, le=180, description="查询中心经度（WGS84，例如许昌魏都区约 113.826）"),
    lat: float = Query(ge=-90, le=90, description="查询中心纬度（WGS84，例如许昌魏都区约 34.028）"),
    radius_m: float = Query(default=1000.0, ge=50, le=20000, description="搜索半径（米，50..20000），默认 1000"),
    limit: int = Query(default=20, ge=1, le=100, description="最多返回站点数（1..100），默认 20"),
    public_only: bool = Query(default=False, description="是否仅返回公开可用的充电站"),
    region: str | None = Query(default=None, description="可选研究区 ID；默认区走 PostGIS，其余已注册区按受控站点资产检索"),
):
    """查询某点指定半径内的最近充电站（优先使用 PostGIS 按 region_id 隔离检索，非默认区未入库时平滑回退 GeoJSON）。"""
    default_region, registry = load_regions_registry()
    cleaned_region = (region or "").strip()
    if cleaned_region and (not is_valid_region_id(cleaned_region) or cleaned_region not in registry):
        return JSONResponse(status_code=404, content={"error": f"未注册的研究区：{cleaned_region}"})

    effective_region = cleaned_region or default_region
    if effective_region != default_region:
        # 非默认研究区优先尝试按 region_id 走 PostGIS 空间索引，尚未入库或库异常时平滑回退受控 GeoJSON
        items: list[dict] = []
        try:
            with get_db_connection() as conn:
                items = find_nearby_stations(
                    conn,
                    lng=lng,
                    lat=lat,
                    radius_m=radius_m,
                    limit=limit,
                    public_only=public_only,
                    region_id=effective_region,
                )
        except (DatabaseUnavailableError, psycopg2.Error):
            items = []
        if not items:
            items = find_nearby_stations_from_geojson(
                lng=lng,
                lat=lat,
                radius_m=radius_m,
                limit=limit,
                public_only=public_only,
                region=effective_region,
            )
        return NearbyStationsResponse(
            query_lng=lng,
            query_lat=lat,
            radius_m=radius_m,
            public_only=public_only,
            total=len(items),
            items=[NearbyStationItem(**item) for item in items],
        )

    with get_db_connection() as conn:
        items = find_nearby_stations(
            conn,
            lng=lng,
            lat=lat,
            radius_m=radius_m,
            limit=limit,
            public_only=public_only,
            region_id=effective_region,
        )
    return NearbyStationsResponse(
        query_lng=lng,
        query_lat=lat,
        radius_m=radius_m,
        public_only=public_only,
        total=len(items),
        items=[NearbyStationItem(**item) for item in items],
    )
