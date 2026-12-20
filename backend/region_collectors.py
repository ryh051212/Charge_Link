"""官方 GIS 通道直连采集器（闭环 B）。

支持按用户在 region_source_profiles.json 中配置的渠道优先级，自动从以下公开/官方通道拉取真实空间数据：
1. 行政边界（boundary.geojson）：
   - 阿里云 DataV GeoAtlas（基于民政区划，WGS84）；
   - 高德行政区划 API（v3/config/district，自动 GCJ-02 → WGS84 精确纠偏）；
   - OpenStreetMap Nominatim（兜底公开边界）；
2. 有向路网 / 建筑 / 水系 / 安全红线 / 变电站：
   - 优先命中本地 Cl资产整理 省域 OSM Shapefile 流式裁剪（scripts/data/clip-local-osm.mjs）；
   - 未命中时自动回退 OpenStreetMap Overpass API（多镜像容错）；
3. 五类功能 POI 与既有充电站（pois.csv / stations.csv）：
   - 优先使用本地 backend/.env.local 配置的高德 Web 服务 Key（AMAP_WEB_SERVICE_KEY）检索真实点位，
     自动执行 GCJ-02 → WGS84 纠偏并按边界多边形严格过滤；
   - 充电站公开接口不含枪数/电价时，严格留空 null（标记 status='partial'），绝不静默伪造数字；
   - 未配置高德 Key 或未命中时，自动回退本地 OSM / Overpass 公开设施。
"""
from __future__ import annotations

import csv
import io
import json
import math
import os
from pathlib import Path
import subprocess
from typing import Any

from dotenv import load_dotenv
import httpx

from backend.paths import PROJECT_ROOT, asset_root
from backend.region_intake import (
    INTAKE_ITEM_MAP,
    RegionIntakeError,
    _decorate_draft_response,
    _extract_polygon_rings,
    _point_in_any_ring,
    _read_draft_meta,
    _rings_bbox_and_area_km2,
    _sync_region_json_file,
    _utc_now_iso,
    _write_draft_meta_and_provenance,
    load_source_profile,
)
from backend.traffic_live import _wgs84_to_gcj02

_BACKEND_DIR = Path(__file__).resolve().parent
load_dotenv(_BACKEND_DIR / ".env.local", override=False)

AMAP_DISTRICT_URL = "https://restapi.amap.com/v3/config/district"
AMAP_PLACE_POLYGON_URL = "https://restapi.amap.com/v3/place/polygon"
DATAV_BOUND_URL_TEMPLATE = "https://geo.datav.aliyun.com/areas_v3/bound/{adcode}.json"
NOMINATIM_SEARCH_URL = "https://nominatim.openstreetmap.org/search"
OVERPASS_ENDPOINTS: tuple[str, ...] = (
    "https://overpass-api.de/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
)

# 高德五类 POI 官方分类编码映射（严格对齐 ChargeLink 五类枚举）
AMAP_POI_CATEGORY_TYPES: tuple[tuple[str, str], ...] = (
    ("residential", "120300"),
    ("work", "120200|170000"),
    ("commercial", "060100|060400|050000"),
    ("leisure", "110100|080100"),
    ("public_service", "090100|141200|130100|150200|150900"),
)

_OPERATOR_HINTS: tuple[tuple[str, str], ...] = (
    ("特来电", "特来电"),
    ("星星充电", "星星充电"),
    ("国家电网", "国家电网"),
    ("国网", "国家电网"),
    ("e充电", "国家电网"),
    ("南方电网", "南方电网"),
    ("小桔", "小桔充电"),
    ("云快充", "云快充"),
    ("蔚来", "蔚来能源"),
    ("特斯拉", "特斯拉"),
    ("理想", "理想超充"),
    ("极氪", "极氪能源"),
    ("华为", "华为超充"),
    ("开迈斯", "开迈斯"),
    ("万城万充", "万城万充"),
)

DEFAULT_COLLECT_ORDER: tuple[str, ...] = (
    "boundary",
    "roads",
    "pois",
    "stations",
    "buildings",
    "water",
    "siting_context",
    "substations",
)


def gcj02_to_wgs84(gcj_lng: float, gcj_lat: float) -> tuple[float, float]:
    """采用迭代反解法将 GCJ-02 精确转换为 WGS84（误差 < 0.1 米，零第三方依赖）。"""
    if gcj_lng < 72.004 or gcj_lng > 137.8347 or gcj_lat < 0.8293 or gcj_lat > 55.8271:
        return round(gcj_lng, 6), round(gcj_lat, 6)

    w_lng, w_lat = gcj_lng, gcj_lat
    for _ in range(6):
        est_lng, est_lat = _wgs84_to_gcj02(w_lng, w_lat)
        d_lng = gcj_lng - est_lng
        d_lat = gcj_lat - est_lat
        w_lng += d_lng
        w_lat += d_lat
        if abs(d_lng) < 1e-7 and abs(d_lat) < 1e-7:
            break
    return round(w_lng, 6), round(w_lat, 6)


def _channel_enabled(profile: dict[str, Any], channel_id: str) -> bool:
    for ch in profile.get("channels") or []:
        if ch.get("id") == channel_id:
            return bool(ch.get("enabled", True))
    return True


def _amap_key() -> str:
    return os.environ.get("AMAP_WEB_SERVICE_KEY", "").strip()


def _parse_amap_polyline_to_wgs84_polygons(polyline_text: str) -> list[list[list[list[float]]]]:
    """把高德 district.polyline（多环以 | 分隔，点以 ; 分隔）转换为 WGS84 MultiPolygon 坐标。"""
    polygons: list[list[list[list[float]]]] = []
    for raw_ring in str(polyline_text or "").split("|"):
        pts: list[list[float]] = []
        for pair in raw_ring.split(";"):
            parts = pair.split(",")
            if len(parts) < 2:
                continue
            try:
                g_lng = float(parts[0])
                g_lat = float(parts[1])
            except ValueError:
                continue
            w_lng, w_lat = gcj02_to_wgs84(g_lng, g_lat)
            pts.append([w_lng, w_lat])
        if len(pts) >= 4:
            if pts[0] != pts[-1]:
                pts.append(list(pts[0]))
            polygons.append([pts])
    return polygons


def _infer_operator_from_name(name: str) -> str:
    for keyword, label in _OPERATOR_HINTS:
        if keyword in name:
            return label
    return ""


def _http_get_json(url: str, *, params: dict[str, Any] | None = None, timeout: float = 15.0) -> Any:
    headers = {"User-Agent": "ChargeLink-RegionIntake/1.0"}
    with httpx.Client(timeout=timeout, follow_redirects=True, headers=headers) as client:
        resp = client.get(url, params=params)
        resp.raise_for_status()
        return resp.json()


def _http_post_overpass(query: str, *, timeout: float = 28.0) -> dict[str, Any]:
    last_exc: Exception | None = None
    headers = {"User-Agent": "ChargeLink-RegionIntake/1.0"}
    for endpoint in OVERPASS_ENDPOINTS:
        try:
            with httpx.Client(timeout=timeout, headers=headers) as client:
                resp = client.post(endpoint, data={"data": query})
                resp.raise_for_status()
                payload = resp.json()
                if isinstance(payload, dict) and isinstance(payload.get("elements"), list):
                    return payload
        except Exception as exc:  # noqa: BLE001
            last_exc = exc
            continue
    raise RuntimeError(f"Overpass 镜像均不可用或超时：{last_exc}")


def geocode_region_query(query_text: str) -> dict[str, Any]:
    """根据地区名定位中心经纬度（WGS84）与建议缩放，供「地图手绘边界」快速飞往目标区域。"""
    cleaned = str(query_text or "").strip()
    if not cleaned:
        raise RegionIntakeError("请输入地区关键词", 422)

    key = _amap_key()
    if key:
        try:
            data = _http_get_json(
                AMAP_DISTRICT_URL,
                params={"key": key, "keywords": cleaned, "subdistrict": 0, "extensions": "base"},
                timeout=10.0,
            )
            districts = data.get("districts") if isinstance(data, dict) else None
            if data.get("status") == "1" and isinstance(districts, list) and districts:
                first = districts[0]
                center_raw = str(first.get("center") or "")
                parts = center_raw.split(",")
                if len(parts) >= 2:
                    w_lng, w_lat = gcj02_to_wgs84(float(parts[0]), float(parts[1]))
                    return {
                        "found": True,
                        "source": "amap_district",
                        "name": first.get("name") or cleaned,
                        "adcode": first.get("adcode") or "",
                        "center_wgs84": [w_lng, w_lat],
                        "zoom": 12,
                    }
        except Exception:  # noqa: BLE001
            pass

    try:
        rows = _http_get_json(
            NOMINATIM_SEARCH_URL,
            params={"q": cleaned, "format": "jsonv2", "limit": 1, "accept-language": "zh-CN"},
            timeout=10.0,
        )
        if isinstance(rows, list) and rows:
            first = rows[0]
            return {
                "found": True,
                "source": "osm_nominatim",
                "name": first.get("display_name") or cleaned,
                "adcode": "",
                "center_wgs84": [round(float(first["lon"]), 6), round(float(first["lat"]), 6)],
                "zoom": 12,
            }
    except Exception:  # noqa: BLE001
        pass

    return {
        "found": False,
        "source": "fallback",
        "name": cleaned,
        "adcode": "",
        "center_wgs84": [113.6654, 34.7579],
        "zoom": 11,
    }


def collect_boundary_official(
    region_name: str,
    region_id: str,
    profile: dict[str, Any],
) -> tuple[dict[str, Any], list[str], str]:
    """按高德行政区划 + 阿里云 DataV + OSM Nominatim 顺序采集标准 WGS84 边界。"""
    key = _amap_key()
    adcode = ""
    amap_polygons: list[list[list[list[float]]]] = []
    amap_name = region_name

    # 1. 高德行政区划查询（同时获得标准 6 位 adcode 与 GCJ-02 轮廓）
    if key and _channel_enabled(profile, "amap_web_api"):
        try:
            data = _http_get_json(
                AMAP_DISTRICT_URL,
                params={"key": key, "keywords": region_name, "subdistrict": 0, "extensions": "all"},
                timeout=12.0,
            )
            districts = data.get("districts") if isinstance(data, dict) else None
            if data.get("status") == "1" and isinstance(districts, list) and districts:
                first = districts[0]
                adcode = str(first.get("adcode") or "").strip()
                amap_name = str(first.get("name") or region_name).strip()
                amap_polygons = _parse_amap_polyline_to_wgs84_polygons(first.get("polyline") or "")
        except Exception:  # noqa: BLE001
            pass

    # 2. 若已拿到 6 位行政编码且启用 DataV，优先尝试阿里云 DataV GeoAtlas 官方 WGS84 边界
    if adcode and len(adcode) == 6 and _channel_enabled(profile, "datav_geoatlas"):
        datav_url = DATAV_BOUND_URL_TEMPLATE.format(adcode=adcode)
        try:
            datav_gj = _http_get_json(datav_url, timeout=12.0)
            rings = _extract_polygon_rings(datav_gj) if isinstance(datav_gj, dict) else []
            if rings:
                for feat in datav_gj.get("features") or []:
                    if isinstance(feat, dict):
                        props = feat.setdefault("properties", {})
                        props["region_id"] = region_id
                        props["name"] = props.get("name") or amap_name
                return datav_gj, [datav_url], "阿里云 DataV GeoAtlas（民政部区划 WGS84）"
        except Exception:  # noqa: BLE001
            pass

    # 3. 使用高德行政区划轮廓（已精确 GCJ-02 → WGS84 纠偏）
    if amap_polygons:
        geom = (
            {"type": "Polygon", "coordinates": amap_polygons[0]}
            if len(amap_polygons) == 1
            else {"type": "MultiPolygon", "coordinates": amap_polygons}
        )
        fc = {
            "type": "FeatureCollection",
            "features": [
                {
                    "type": "Feature",
                    "properties": {
                        "region_id": region_id,
                        "name": amap_name,
                        "adcode": adcode,
                        "source": "amap_district_gcj02_to_wgs84",
                    },
                    "geometry": geom,
                }
            ],
        }
        return fc, [AMAP_DISTRICT_URL], "高德行政区划 API（已自动 GCJ-02 → WGS84 纠偏）"

    # 4. 零 Key 兜底：OpenStreetMap Nominatim 边界
    if _channel_enabled(profile, "osm_overpass"):
        try:
            rows = _http_get_json(
                NOMINATIM_SEARCH_URL,
                params={
                    "q": region_name,
                    "format": "jsonv2",
                    "polygon_geojson": 1,
                    "limit": 3,
                    "accept-language": "zh-CN",
                },
                timeout=14.0,
            )
            if isinstance(rows, list):
                for row in rows:
                    geom = row.get("geojson") if isinstance(row, dict) else None
                    if isinstance(geom, dict) and geom.get("type") in ("Polygon", "MultiPolygon"):
                        fc = {
                            "type": "FeatureCollection",
                            "features": [
                                {
                                    "type": "Feature",
                                    "properties": {
                                        "region_id": region_id,
                                        "name": region_name,
                                        "source": "osm_nominatim",
                                    },
                                    "geometry": geom,
                                }
                            ],
                        }
                        return fc, [NOMINATIM_SEARCH_URL], "OpenStreetMap Nominatim 行政边界"
        except Exception:  # noqa: BLE001
            pass

    raise RegionIntakeError(
        f"未能从官方渠道自动匹配「{region_name}」的行政边界（非标准片区如开发区/大学城建议直接使用「地图手绘边界」或手动上传 GeoJSON）",
        404,
    )


def _build_gcj_bbox_polygon_param(rings: list[list[list[float]]]) -> str:
    (min_lng, min_lat, max_lng, max_lat), _ = _rings_bbox_and_area_km2(rings)
    sw_lng, sw_lat = _wgs84_to_gcj02(min_lng, min_lat)
    ne_lng, ne_lat = _wgs84_to_gcj02(max_lng, max_lat)
    return f"{sw_lng:.6f},{sw_lat:.6f}|{ne_lng:.6f},{ne_lat:.6f}"


def collect_amap_pois(
    rings: list[list[list[float]]],
    *,
    max_pages_per_category: int = 3,
) -> tuple[str, int]:
    """使用高德 Web 服务多边形搜索检索五类 POI，自动 GCJ-02→WGS84 纠偏并严格裁剪在边界内。"""
    key = _amap_key()
    if not key:
        raise RegionIntakeError("尚未配置 AMAP_WEB_SERVICE_KEY，跳过高德 POI 检索", 503)

    polygon_param = _build_gcj_bbox_polygon_param(rings)
    rows: list[list[str]] = []
    seen_ids: set[str] = set()

    for category, types_code in AMAP_POI_CATEGORY_TYPES:
        for page in range(1, max_pages_per_category + 1):
            data = _http_get_json(
                AMAP_PLACE_POLYGON_URL,
                params={
                    "key": key,
                    "polygon": polygon_param,
                    "types": types_code,
                    "offset": 25,
                    "page": page,
                    "extensions": "base",
                },
                timeout=12.0,
            )
            if data.get("status") != "1":
                break
            pois = data.get("pois") or []
            if not pois:
                break
            for poi in pois:
                pid = str(poi.get("id") or "").strip()
                loc = str(poi.get("location") or "")
                parts = loc.split(",")
                if len(parts) < 2:
                    continue
                try:
                    w_lng, w_lat = gcj02_to_wgs84(float(parts[0]), float(parts[1]))
                except ValueError:
                    continue
                if not _point_in_any_ring(w_lng, w_lat, rings):
                    continue
                dedup_key = pid or f"{category}:{w_lng:.5f},{w_lat:.5f}:{poi.get('name', '')}"
                if dedup_key in seen_ids:
                    continue
                seen_ids.add(dedup_key)
                addr = poi.get("address")
                addr_text = addr if isinstance(addr, str) else ""
                rows.append([
                    f"amap:{pid or len(rows) + 1}",
                    str(poi.get("name") or "未命名设施").strip(),
                    category,
                    f"{w_lng:.6f}",
                    f"{w_lat:.6f}",
                    "WGS84",
                    addr_text.strip(),
                    "amap_web_api",
                    "false",
                    str(poi.get("type") or "").strip(),
                ])
            if len(pois) < 25:
                break

    buf = io.StringIO()
    writer = csv.writer(buf, lineterminator="\n")
    writer.writerow(["id", "name", "category", "lng", "lat", "coord_system", "address", "source", "is_simulated", "notes"])
    writer.writerows(rows)
    return buf.getvalue(), len(rows)


def collect_amap_stations(
    rings: list[list[list[float]]],
    *,
    max_pages: int = 5,
) -> tuple[str, int]:
    """使用高德 Web 服务检索边界内真实既有充电站，未知枪数/电价严格留空（null ≠ 0）。"""
    key = _amap_key()
    if not key:
        raise RegionIntakeError("尚未配置 AMAP_WEB_SERVICE_KEY，跳过高德充电站检索", 503)

    polygon_param = _build_gcj_bbox_polygon_param(rings)
    rows: list[list[str]] = []
    seen_ids: set[str] = set()

    for page in range(1, max_pages + 1):
        data = _http_get_json(
            AMAP_PLACE_POLYGON_URL,
            params={
                "key": key,
                "polygon": polygon_param,
                "types": "011100",
                "keywords": "充电站",
                "offset": 25,
                "page": page,
                "extensions": "all",
            },
            timeout=12.0,
        )
        if data.get("status") != "1":
            break
        pois = data.get("pois") or []
        if not pois:
            break
        for poi in pois:
            name = str(poi.get("name") or "").strip()
            if not name or "换电站" in name:
                continue
            pid = str(poi.get("id") or "").strip()
            loc = str(poi.get("location") or "")
            parts = loc.split(",")
            if len(parts) < 2:
                continue
            try:
                w_lng, w_lat = gcj02_to_wgs84(float(parts[0]), float(parts[1]))
            except ValueError:
                continue
            if not _point_in_any_ring(w_lng, w_lat, rings):
                continue
            dedup_key = pid or f"{w_lng:.5f},{w_lat:.5f}:{name}"
            if dedup_key in seen_ids:
                continue
            seen_ids.add(dedup_key)
            addr = poi.get("address")
            addr_text = addr if isinstance(addr, str) else ""
            operator = _infer_operator_from_name(name)
            # 严守 ChargeLink 规范：高德公开接口不含精确枪数/功率/电价，必须留空字符串（null），严禁填 0
            rows.append([
                f"amap-sta-{pid or len(rows) + 1}",
                name,
                addr_text.strip(),
                f"{w_lng:.6f}",
                f"{w_lat:.6f}",
                "WGS84",
                operator,
                "true",
                "",  # dc_guns (null)
                "",  # dc_gun_rated_kw
                "",  # ac_guns
                "",  # ac_gun_rated_kw
                "",  # opening_hours
                "",  # daily_open_hours
                "",  # elec_fee_flat_cny_kwh
                "",  # service_fee_cny_kwh
                "false",
                "高德开放平台实采站位；枪数与电价公开接口未提供，已按规范保留未知",
            ])
        if len(pois) < 25:
            break

    buf = io.StringIO()
    writer = csv.writer(buf, lineterminator="\n")
    writer.writerow([
        "id", "name", "address", "lng", "lat", "coord_system", "operator",
        "public_access", "dc_guns", "dc_gun_rated_kw", "ac_guns", "ac_gun_rated_kw",
        "opening_hours", "daily_open_hours", "elec_fee_flat_cny_kwh",
        "service_fee_cny_kwh", "is_simulated", "notes",
    ])
    writer.writerows(rows)
    return buf.getvalue(), len(rows)


def _overpass_elements_to_geojson(item_key: str, payload: dict[str, Any]) -> dict[str, Any]:
    """把 Overpass out geom JSON 转换为标准 GeoJSON FeatureCollection。"""
    features: list[dict[str, Any]] = []
    for elem in payload.get("elements") or []:
        if not isinstance(elem, dict):
            continue
        tags = elem.get("tags") if isinstance(elem.get("tags"), dict) else {}
        etype = elem.get("type")

        if item_key == "roads" and etype == "way":
            geom_pts = elem.get("geometry") or []
            coords = [[round(float(p["lon"]), 6), round(float(p["lat"]), 6)] for p in geom_pts if "lon" in p and "lat" in p]
            if len(coords) < 2:
                continue
            lanes_val = None
            try:
                lanes_val = int(str(tags.get("lanes") or "").split(";")[0])
            except ValueError:
                lanes_val = None
            features.append({
                "type": "Feature",
                "properties": {
                    "osmId": elem.get("id"),
                    "name": tags.get("name") or "",
                    "highway": tags.get("highway") or "unclassified",
                    "oneway": tags.get("oneway") or "no",
                    "lanes": lanes_val,
                },
                "geometry": {"type": "LineString", "coordinates": coords},
            })
        elif item_key in ("buildings", "water", "siting_context") and etype == "way":
            geom_pts = elem.get("geometry") or []
            coords = [[round(float(p["lon"]), 6), round(float(p["lat"]), 6)] for p in geom_pts if "lon" in p and "lat" in p]
            if len(coords) < 4:
                continue
            if coords[0] != coords[-1]:
                coords.append(list(coords[0]))
            props: dict[str, Any] = {"osmId": elem.get("id"), "name": tags.get("name") or ""}
            if item_key == "buildings":
                levels = None
                try:
                    levels = float(tags.get("building:levels") or "")
                except ValueError:
                    levels = None
                props["height"] = round(levels * 3.2, 1) if levels and levels > 0 else 18.0
            elif item_key == "siting_context":
                props["kind"] = (
                    "fuel_station" if tags.get("amenity") == "fuel"
                    else "parking" if tags.get("amenity") == "parking"
                    else tags.get("landuse") or "constraint"
                )
            features.append({
                "type": "Feature",
                "properties": props,
                "geometry": {"type": "Polygon", "coordinates": [coords]},
            })
        elif item_key == "substations":
            lon = elem.get("lon")
            lat = elem.get("lat")
            if (lon is None or lat is None) and isinstance(elem.get("center"), dict):
                lon = elem["center"].get("lon")
                lat = elem["center"].get("lat")
            if lon is None or lat is None:
                continue
            features.append({
                "type": "Feature",
                "properties": {
                    "id": f"osm-sub-{elem.get('id')}",
                    "name": tags.get("name") or f"OSM 变电站 {elem.get('id')}",
                    "voltage": tags.get("voltage") or "",
                    "is_simulated": False,
                },
                "geometry": {"type": "Point", "coordinates": [round(float(lon), 6), round(float(lat), 6)]},
            })
    return {"type": "FeatureCollection", "features": features}


def collect_overpass_layer(item_key: str, rings: list[list[list[float]]]) -> tuple[dict[str, Any], int]:
    """通过 OSM Overpass API 拉取指定研究区范围的路网、建筑、水系、红线或变电站。"""
    (min_lng, min_lat, max_lng, max_lat), area_km2 = _rings_bbox_and_area_km2(rings)
    pad = 0.025 if item_key == "roads" else 0.002
    s = round(min_lat - pad, 5)
    w = round(min_lng - pad, 5)
    n = round(max_lat + pad, 5)
    e = round(max_lng + pad, 5)
    bbox_str = f"{s},{w},{n},{e}"

    if item_key == "roads":
        # 超大区域精简支路防 Overpass 过载
        hw_regex = (
            "motorway|trunk|primary|secondary|tertiary"
            if area_km2 > 220
            else "motorway|trunk|primary|secondary|tertiary|unclassified|residential"
        )
        query = f'[out:json][timeout:25];(way["highway"~"^({hw_regex})$"]({bbox_str}););out geom;'
    elif item_key == "buildings":
        query = f'[out:json][timeout:25];(way["building"]({bbox_str}););out geom 2500;'
    elif item_key == "water":
        query = f'[out:json][timeout:25];(way["natural"="water"]({bbox_str});way["waterway"="riverbank"]({bbox_str}););out geom;'
    elif item_key == "siting_context":
        query = f'[out:json][timeout:25];(way["amenity"~"^(fuel|parking)$"]({bbox_str});way["landuse"="residential"]({bbox_str}););out geom 1500;'
    elif item_key == "substations":
        query = f'[out:json][timeout:25];(node["power"="substation"]({bbox_str});way["power"="substation"]({bbox_str}););out center;'
    else:
        raise RegionIntakeError(f"Overpass 不支持图层：{item_key}", 422)

    raw = _http_post_overpass(query)
    fc = _overpass_elements_to_geojson(item_key, raw)
    return fc, len(fc["features"])


def run_local_osm_clip(d_dir: Path, layers: list[str]) -> dict[str, Any]:
    """尝试调用本地省域 OSM Shapefile 流式裁剪器，未命中时返回 matched=False。"""
    boundary_path = d_dir / "boundary.geojson"
    if not boundary_path.is_file() or not layers:
        return {"matched": False, "clipped": {}}

    script_path = PROJECT_ROOT / "scripts" / "data" / "clip-local-osm.mjs"
    env = {**os.environ, "CHARGELINK_ASSET_ROOT": str(asset_root())}
    try:
        proc = subprocess.run(
            [
                "node",
                str(script_path),
                "--boundary",
                str(boundary_path),
                "--out-dir",
                str(d_dir),
                "--layers",
                ",".join(layers),
                "--json",
            ],
            cwd=str(PROJECT_ROOT),
            env=env,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=90,
            check=False,
        )
    except (OSError, subprocess.TimeoutExpired) as exc:
        return {"matched": False, "reason": str(exc), "clipped": {}}

    if proc.returncode != 0 or not (proc.stdout or "").strip():
        return {"matched": False, "reason": (proc.stderr or proc.stdout or "").strip()[:200], "clipped": {}}
    try:
        parsed = json.loads(proc.stdout)
        return parsed if isinstance(parsed, dict) else {"matched": False, "clipped": {}}
    except ValueError:
        return {"matched": False, "clipped": {}}


def collect_draft_official_gis(
    draft_id: str,
    *,
    items: list[str] | None = None,
    overwrite: bool = False,
) -> dict[str, Any]:
    """按用户渠道配置顺序，为指定草稿批量或单项拉取官方 GIS 数据并记录完整溯源。"""
    d_dir, meta = _read_draft_meta(draft_id)
    profile = load_source_profile()

    requested = [k for k in (items or list(DEFAULT_COLLECT_ORDER)) if k in INTAKE_ITEM_MAP and k != "region_meta"]
    if not requested:
        raise RegionIntakeError("请至少选择一项可采集的空间资料（如 boundary / roads / pois / stations）", 422)

    # 保证边界总在依赖它的其他图层之前采集
    ordered: list[str] = []
    if "boundary" in requested:
        ordered.append("boundary")
    for k in DEFAULT_COLLECT_ORDER:
        if k in requested and k not in ordered:
            ordered.append(k)

    steps: list[dict[str, Any]] = []

    def _should_skip_existing(key: str) -> bool:
        if overwrite:
            return False
        cur_status = (meta["items"].get(key) or {}).get("status")
        return cur_status in ("ready", "simulated")

    # 1. 边界优先
    if "boundary" in ordered:
        if _should_skip_existing("boundary"):
            steps.append({"key": "boundary", "ok": True, "skipped": True, "message": "已有就绪边界，未覆盖"})
        else:
            try:
                fc, urls, channel_label = collect_boundary_official(meta["name"], meta["region_id"], profile)
                rings = _extract_polygon_rings(fc)
                _, area_km2 = _rings_bbox_and_area_km2(rings)
                (d_dir / "boundary.geojson").write_text(json.dumps(fc, ensure_ascii=False), encoding="utf-8")
                meta["items"]["boundary"] = {
                    **meta["items"]["boundary"],
                    "status": "ready",
                    "source_type": "official_api",
                    "filename": "boundary.geojson",
                    "record_count": len(fc.get("features") or []),
                    "summary": f"{channel_label}（{len(rings)} 环 · 约 {area_km2:.2f} km²）",
                    "source_urls": urls,
                    "simulation_spec": None,
                    "updated_at": _utc_now_iso(),
                }
                steps.append({"key": "boundary", "ok": True, "channel": channel_label, "message": meta["items"]["boundary"]["summary"]})
            except Exception as exc:  # noqa: BLE001
                steps.append({"key": "boundary", "ok": False, "message": str(exc)})

    # 后续图层依赖边界
    boundary_path = d_dir / "boundary.geojson"
    rings: list[list[list[float]]] = []
    if boundary_path.is_file():
        try:
            rings = _extract_polygon_rings(json.loads(boundary_path.read_text(encoding="utf-8")))
        except (OSError, ValueError):
            rings = []

    remaining = [k for k in ordered if k != "boundary"]
    if remaining and not rings:
        for k in remaining:
            steps.append({"key": k, "ok": False, "message": "缺少有效边界，请先采集、上传或地图手绘 boundary.geojson"})
        _sync_region_json_file(d_dir, meta)
        _write_draft_meta_and_provenance(d_dir, meta)
        return {"steps": steps, "draft": _decorate_draft_response(meta)}

    # 2. 优先尝试本地省域 OSM Shapefile 秒级裁剪（若渠道已启用）
    local_candidates = [
        k for k in ("roads", "buildings", "water", "siting_context")
        if k in remaining and not _should_skip_existing(k)
    ]
    local_clipped_keys: set[str] = set()
    if local_candidates and _channel_enabled(profile, "local_assets"):
        clip_res = run_local_osm_clip(d_dir, local_candidates)
        if clip_res.get("matched") and isinstance(clip_res.get("clipped"), dict):
            for k, info in clip_res["clipped"].items():
                if not isinstance(info, dict) or not info.get("count"):
                    continue
                local_clipped_keys.add(k)
                meta["items"][k] = {
                    **meta["items"][k],
                    "status": "ready",
                    "source_type": "local_asset",
                    "filename": info["filename"],
                    "record_count": int(info["count"]),
                    "summary": f"本地省域 OSM（{info.get('sourceDir', 'SHP')}）裁剪命中 {info['count']} 条",
                    "source_urls": [],
                    "simulation_spec": None,
                    "updated_at": _utc_now_iso(),
                }
                steps.append({"key": k, "ok": True, "channel": "local_assets", "message": meta["items"][k]["summary"]})

    # 3. 逐项执行剩余官方 API（高德 Web API / Overpass）
    for key in remaining:
        if key in local_clipped_keys:
            continue
        if _should_skip_existing(key):
            steps.append({"key": key, "ok": True, "skipped": True, "message": "已有就绪资料，未覆盖"})
            continue

        if key == "pois":
            collected = False
            if _amap_key() and _channel_enabled(profile, "amap_web_api"):
                try:
                    csv_text, count = collect_amap_pois(rings)
                    if count > 0:
                        old_gj = d_dir / "pois.geojson"
                        if old_gj.is_file():
                            old_gj.unlink()
                        (d_dir / "pois.csv").write_text(csv_text, encoding="utf-8")
                        meta["items"]["pois"] = {
                            **meta["items"]["pois"],
                            "status": "ready",
                            "source_type": "official_api",
                            "filename": "pois.csv",
                            "record_count": count,
                            "summary": f"高德开放平台 Web API 实采 {count} 条五类 POI（已 GCJ-02→WGS84 纠偏）",
                            "source_urls": [AMAP_PLACE_POLYGON_URL],
                            "simulation_spec": None,
                            "updated_at": _utc_now_iso(),
                        }
                        steps.append({"key": "pois", "ok": True, "channel": "amap_web_api", "message": meta["items"]["pois"]["summary"]})
                        collected = True
                except Exception as exc:  # noqa: BLE001
                    steps.append({"key": "pois", "ok": False, "channel": "amap_web_api", "message": f"高德 POI 采集失败：{exc}"})
            if not collected and _channel_enabled(profile, "local_assets"):
                clip_poi = run_local_osm_clip(d_dir, ["pois"])
                poi_info = (clip_poi.get("clipped") or {}).get("pois")
                if poi_info and poi_info.get("count"):
                    meta["items"]["pois"] = {
                        **meta["items"]["pois"],
                        "status": "ready",
                        "source_type": "local_asset",
                        "filename": "pois.csv",
                        "record_count": int(poi_info["count"]),
                        "summary": f"本地省域 OSM 裁剪命中 {poi_info['count']} 条五类 POI",
                        "source_urls": [],
                        "simulation_spec": None,
                        "updated_at": _utc_now_iso(),
                    }
                    steps.append({"key": "pois", "ok": True, "channel": "local_assets", "message": meta["items"]["pois"]["summary"]})
                    collected = True
            if not collected and not any(s.get("key") == "pois" for s in steps):
                steps.append({"key": "pois", "ok": False, "message": "未能自动获取五类 POI，请手动上传或点击「按要求模拟」"})

        elif key == "stations":
            if _amap_key() and _channel_enabled(profile, "amap_web_api"):
                try:
                    csv_text, count = collect_amap_stations(rings)
                    if count > 0:
                        old_gj = d_dir / "stations.geojson"
                        if old_gj.is_file():
                            old_gj.unlink()
                        (d_dir / "stations.csv").write_text(csv_text, encoding="utf-8")
                        # 高德公开接口不含枪数/电价，状态标为 partial 提醒用户决定：保留未知 / 补传 / 按档位补全
                        meta["items"]["stations"] = {
                            **meta["items"]["stations"],
                            "status": "partial",
                            "source_type": "official_api",
                            "filename": "stations.csv",
                            "record_count": count,
                            "summary": f"高德开放平台实采 {count} 座充电站位（枪数与电价公开接口未提供，已按规范保留未知，可直接构建或按规则补全）",
                            "source_urls": [AMAP_PLACE_POLYGON_URL],
                            "simulation_spec": None,
                            "updated_at": _utc_now_iso(),
                        }
                        steps.append({"key": "stations", "ok": True, "channel": "amap_web_api", "message": meta["items"]["stations"]["summary"]})
                    else:
                        steps.append({"key": "stations", "ok": False, "channel": "amap_web_api", "message": "高德接口在该边界内未检索到公开充电站，请手动上传或按要求模拟"})
                except Exception as exc:  # noqa: BLE001
                    steps.append({"key": "stations", "ok": False, "channel": "amap_web_api", "message": f"高德充电站检索失败：{exc}"})
            else:
                steps.append({"key": "stations", "ok": False, "message": "高德 Web API 未启用或未配置 Key，请手动上传充电站 CSV 或按要求模拟"})

        elif key in ("roads", "buildings", "water", "siting_context", "substations"):
            if not _channel_enabled(profile, "osm_overpass"):
                steps.append({"key": key, "ok": False, "message": "OSM Overpass 渠道已在设置中关闭"})
                continue
            try:
                fc, count = collect_overpass_layer(key, rings)
                if count > 0:
                    target_name = INTAKE_ITEM_MAP[key]["filename"]
                    (d_dir / target_name).write_text(json.dumps(fc, ensure_ascii=False), encoding="utf-8")
                    meta["items"][key] = {
                        **meta["items"][key],
                        "status": "ready",
                        "source_type": "official_api",
                        "filename": target_name,
                        "record_count": count,
                        "summary": f"OSM Overpass 拉取 {count} 条实测要素",
                        "source_urls": [OVERPASS_ENDPOINTS[0]],
                        "simulation_spec": None,
                        "updated_at": _utc_now_iso(),
                    }
                    steps.append({"key": key, "ok": True, "channel": "osm_overpass", "message": meta["items"][key]["summary"]})
                else:
                    steps.append({"key": key, "ok": False, "channel": "osm_overpass", "message": "OSM Overpass 在该范围内无要素，可选层可跳过降级"})
            except Exception as exc:  # noqa: BLE001
                steps.append({"key": key, "ok": False, "channel": "osm_overpass", "message": str(exc)})

    _sync_region_json_file(d_dir, meta)
    _write_draft_meta_and_provenance(d_dir, meta)
    return {
        "steps": steps,
        "draft": _decorate_draft_response(meta),
    }
