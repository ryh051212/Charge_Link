"""PostGIS 空间查询路由（按球面米距查询附近充电站）。"""
from fastapi import APIRouter, Query
from pydantic import BaseModel

from backend.db import get_db_connection
from backend.spatial import find_nearby_stations

router = APIRouter(tags=["spatial"])


class NearbyStationItem(BaseModel):
    """附近充电站单条结果（含 PostGIS 算出的球面直线距离，单位：米）。"""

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
) -> NearbyStationsResponse:
    """使用 PostGIS ST_DWithin + ST_Distance 查询某点指定半径内的最近充电站。"""
    with get_db_connection() as conn:
        items = find_nearby_stations(
            conn,
            lng=lng,
            lat=lat,
            radius_m=radius_m,
            limit=limit,
            public_only=public_only,
        )
    return NearbyStationsResponse(
        query_lng=lng,
        query_lat=lat,
        radius_m=radius_m,
        public_only=public_only,
        total=len(items),
        items=[NearbyStationItem(**item) for item in items],
    )
