"""PostGIS 空间数据库操作模块：充电站入库与“附近充电站”半径查询（B8）。

核心学习点：
1. CREATE EXTENSION IF NOT EXISTS postgis：在当前库开启 PostGIS 空间能力；
2. geom geometry(Point, 4326) + GIST 空间索引：把经纬度存成 WGS84 空间点，并用空间树加速范围查询；
3. ::geography 配合 ST_DWithin / ST_Distance：直接按真实地球球面距离（单位：米）筛选和排序，
   无需手写经纬度换算公式；
4. INSERT ... ON CONFLICT (station_id) DO UPDATE（Upsert）：重复执行导入脚本只更新不重复插入。
"""

import json
import math
import threading

from backend.paths import resolve_region_asset_file

_EARTH_RADIUS_M = 6371008.8

_spatial_schema_lock = threading.Lock()
_spatial_schema_dsns: set[str] = set()

# 初始化 PostGIS 扩展、充电站空间表与 GIST 空间索引（复合主键按 region_id 隔离，兼容旧库平滑迁移）
INIT_SPATIAL_SQL = """
CREATE EXTENSION IF NOT EXISTS postgis;

CREATE TABLE IF NOT EXISTS charging_stations (
    station_id VARCHAR(120) NOT NULL,
    region_id VARCHAR(64) NOT NULL DEFAULT 'weidu',
    name VARCHAR(200) NOT NULL,
    address TEXT,
    charge_type VARCHAR(30),
    gun_count INTEGER,
    max_gun_power_kw DOUBLE PRECISION,
    public_access BOOLEAN,
    inside_boundary BOOLEAN,
    geom geometry(Point, 4326) NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (region_id, station_id)
);

ALTER TABLE charging_stations
    ADD COLUMN IF NOT EXISTS region_id VARCHAR(64) NOT NULL DEFAULT 'weidu';

DO $$
DECLARE
    pk_name text;
    pk_cols int;
BEGIN
    SELECT c.conname, array_length(c.conkey, 1)
      INTO pk_name, pk_cols
      FROM pg_constraint c
      JOIN pg_class t ON t.oid = c.conrelid
     WHERE t.relname = 'charging_stations' AND c.contype = 'p';
    IF pk_name IS NOT NULL AND pk_cols = 1 THEN
        EXECUTE format('ALTER TABLE charging_stations DROP CONSTRAINT %I', pk_name);
        ALTER TABLE charging_stations ADD PRIMARY KEY (region_id, station_id);
    END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_charging_stations_region
    ON charging_stations (region_id);
CREATE INDEX IF NOT EXISTS idx_charging_stations_geom
    ON charging_stations USING GIST (geom);
CREATE INDEX IF NOT EXISTS idx_charging_stations_geog
    ON charging_stations USING GIST ((geom::geography));
"""


def _to_optional_int(value) -> int | None:
    """安全转为有限整数；保持 None 为 None，拦截 NaN/Infinity，不把缺失值偷偷填成 0。"""
    if value is None or isinstance(value, bool):
        return None
    try:
        parsed = float(value)
        if not math.isfinite(parsed):
            return None
        return int(round(parsed))
    except (TypeError, ValueError, OverflowError):
        return None


def _to_optional_float(value) -> float | None:
    """安全转为有限浮点数；保持 None 为 None，拦截 NaN/Infinity，不把缺失值偷偷填成 0。"""
    if value is None or isinstance(value, bool):
        return None
    try:
        parsed = float(value)
        if not math.isfinite(parsed):
            return None
        return parsed
    except (TypeError, ValueError, OverflowError):
        return None


def _to_optional_bool(value) -> bool | None:
    """仅保留真实布尔值，未知值维持 None。"""
    return value if isinstance(value, bool) else None


def parse_station_features(geojson: dict) -> list[dict]:
    """从标准 GeoJSON FeatureCollection 中提取可入库的充电站记录列表。

    清洗规则：
    - 跳过缺少 id 或非 Point 合法 [lng, lat] 坐标的无效要素；
    - 保留 gun_count / max_gun_power_kw / public_access 的 None 与 0 区别。
    """
    features = geojson.get("features") if isinstance(geojson, dict) else None
    if not isinstance(features, list):
        return []

    records: list[dict] = []
    for feat in features:
        if not isinstance(feat, dict):
            continue
        geom = feat.get("geometry") or {}
        props = feat.get("properties") or {}
        if geom.get("type") != "Point":
            continue

        coords = geom.get("coordinates")
        if not isinstance(coords, (list, tuple)) or len(coords) < 2:
            continue
        lng = _to_optional_float(coords[0])
        lat = _to_optional_float(coords[1])
        if lng is None or lat is None or not (-180 <= lng <= 180 and -90 <= lat <= 90):
            continue

        station_id = str(props.get("id") or "").strip()
        name = str(props.get("name") or "").strip()
        if not station_id or not name:
            continue

        address_raw = props.get("address")
        address = str(address_raw).strip() if address_raw is not None and str(address_raw).strip() else None
        charge_type_raw = props.get("charge_type")
        charge_type = str(charge_type_raw).strip() if charge_type_raw is not None and str(charge_type_raw).strip() else None

        records.append(
            {
                "station_id": station_id,
                "name": name,
                "address": address,
                "charge_type": charge_type,
                "gun_count": _to_optional_int(props.get("gun_count")),
                "max_gun_power_kw": _to_optional_float(props.get("max_gun_power_kw")),
                "public_access": _to_optional_bool(props.get("public_access")),
                "inside_boundary": _to_optional_bool(props.get("inside_boundary")),
                "lng": lng,
                "lat": lat,
            }
        )

    return records


def ensure_spatial_schema(conn) -> None:
    """确保当前 PostgreSQL 库已启用 PostGIS 并建成 charging_stations 表与 GIST 索引（真实库按进程单次初始化）。"""
    dsn = getattr(conn, "dsn", None)
    if isinstance(dsn, str) and dsn:
        with _spatial_schema_lock:
            if dsn in _spatial_schema_dsns:
                return
            with conn.cursor() as cur:
                cur.execute(INIT_SPATIAL_SQL)
            _spatial_schema_dsns.add(dsn)
        return
    with conn.cursor() as cur:
        cur.execute(INIT_SPATIAL_SQL)


def import_stations_from_geojson(conn, geojson: dict, *, region_id: str = "weidu") -> int:
    """将 GeoJSON 充电站批量写入 PostGIS（支持多研究区 region_id 隔离与 Upsert 幂等导入）。

    返回本次成功写入或更新的站点数量。
    """
    ensure_spatial_schema(conn)
    records = parse_station_features(geojson)
    if not records:
        return 0

    safe_region = (region_id or "weidu").strip() or "weidu"
    # 注意 ST_MakePoint 参数顺序必须是 (经度 lng, 纬度 lat)，切勿写反！
    upsert_sql = """
    INSERT INTO charging_stations (
        station_id, region_id, name, address, charge_type,
        gun_count, max_gun_power_kw, public_access, inside_boundary, geom
    )
    VALUES (
        %s, %s, %s, %s, %s,
        %s, %s, %s, %s,
        ST_SetSRID(ST_MakePoint(%s, %s), 4326)
    )
    ON CONFLICT (region_id, station_id) DO UPDATE SET
        name = EXCLUDED.name,
        address = EXCLUDED.address,
        charge_type = EXCLUDED.charge_type,
        gun_count = EXCLUDED.gun_count,
        max_gun_power_kw = EXCLUDED.max_gun_power_kw,
        public_access = EXCLUDED.public_access,
        inside_boundary = EXCLUDED.inside_boundary,
        geom = EXCLUDED.geom,
        updated_at = NOW();
    """

    with conn.cursor() as cur:
        for item in records:
            cur.execute(
                upsert_sql,
                (
                    item["station_id"],
                    safe_region,
                    item["name"],
                    item["address"],
                    item["charge_type"],
                    item["gun_count"],
                    item["max_gun_power_kw"],
                    item["public_access"],
                    item["inside_boundary"],
                    item["lng"],
                    item["lat"],
                ),
            )
    return len(records)


def find_nearby_stations(
    conn,
    *,
    lng: float,
    lat: float,
    radius_m: float = 1000.0,
    limit: int = 20,
    public_only: bool = False,
    region_id: str | None = None,
) -> list[dict]:
    """用 PostGIS 查询指定经纬度半径 radius_m 米内的充电站，按球面距离由近到远返回（支持按 region_id 隔离）。"""
    ensure_spatial_schema(conn)

    clauses: list[str] = []
    extra_params: list = []
    if region_id and region_id.strip():
        clauses.append("AND region_id = %s")
        extra_params.append(region_id.strip())
    if public_only:
        clauses.append("AND public_access IS TRUE")
    filter_sql = "\n    ".join(clauses)

    # 使用 ST_DWithin(geom::geography, ..., %s) 过滤半径（单位：米），
    # 再用 ST_Distance 计算每个站到查询点的精确球面距离（米）并升序排序
    query_sql = f"""
    SELECT
        station_id,
        name,
        address,
        charge_type,
        gun_count,
        max_gun_power_kw,
        public_access,
        inside_boundary,
        ST_X(geom) AS lng,
        ST_Y(geom) AS lat,
        ST_Distance(
            geom::geography,
            ST_SetSRID(ST_MakePoint(%s, %s), 4326)::geography
        ) AS distance_m
    FROM charging_stations
    WHERE ST_DWithin(
        geom::geography,
        ST_SetSRID(ST_MakePoint(%s, %s), 4326)::geography,
        %s
    )
    {filter_sql}
    ORDER BY distance_m ASC, station_id ASC
    LIMIT %s;
    """

    params = (lng, lat, lng, lat, radius_m, *extra_params, limit)
    with conn.cursor() as cur:
        cur.execute(query_sql, params)
        rows = cur.fetchall()

    results: list[dict] = []
    for row in rows:
        (
            station_id,
            name,
            address,
            charge_type,
            gun_count,
            max_gun_power_kw,
            public_access,
            inside_boundary,
            st_lng,
            st_lat,
            distance_m,
        ) = row
        results.append(
            {
                "station_id": station_id,
                "name": name,
                "address": address,
                "charge_type": charge_type,
                "gun_count": int(gun_count) if gun_count is not None else None,
                "max_gun_power_kw": float(max_gun_power_kw) if max_gun_power_kw is not None else None,
                "public_access": public_access,
                "inside_boundary": inside_boundary,
                "lng": round(float(st_lng), 6),
                "lat": round(float(st_lat), 6),
                "distance_m": round(float(distance_m), 1),
            }
        )
    return results


def _haversine_meters(lng1: float, lat1: float, lng2: float, lat2: float) -> float:
    """计算两点间 WGS84 球面距离（米），用于非默认研究区或数据库离线回退查询。"""
    phi1 = math.radians(lat1)
    phi2 = math.radians(lat2)
    d_phi = math.radians(lat2 - lat1)
    d_lambda = math.radians(lng2 - lng1)
    a = math.sin(d_phi / 2.0) ** 2 + math.cos(phi1) * math.cos(phi2) * (math.sin(d_lambda / 2.0) ** 2)
    return _EARTH_RADIUS_M * 2.0 * math.atan2(math.sqrt(a), math.sqrt(max(0.0, 1.0 - a)))


def find_nearby_stations_from_geojson(
    *,
    lng: float,
    lat: float,
    radius_m: float,
    limit: int,
    public_only: bool,
    region: str | None = None,
) -> list[dict]:
    """按研究区受控 stations GeoJSON 计算球面距离并返回半径内最近充电站。"""
    file_path = resolve_region_asset_file(region, "stations")
    if file_path is None or not file_path.is_file():
        file_path = resolve_region_asset_file(region, "stationsDedup")
    if file_path is None or not file_path.is_file():
        return []

    try:
        geojson = json.loads(file_path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return []

    results: list[dict] = []
    for st in parse_station_features(geojson):
        if public_only and st.get("public_access") is not True:
            continue
        dist_m = _haversine_meters(lng, lat, st["lng"], st["lat"])
        if dist_m > radius_m:
            continue
        results.append({
            **st,
            "lng": round(float(st["lng"]), 6),
            "lat": round(float(st["lat"]), 6),
            "distance_m": round(dist_m, 1),
        })

    results.sort(key=lambda item: (item["distance_m"], item["station_id"]))
    return results[:limit]
