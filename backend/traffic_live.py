"""高德实时交通态势接入与 3 分钟缓存模块（纯 Python，零 FastAPI 依赖）。

职责说明：
- 当 backend/.env.local 配置了高德「Web 服务 Key」（AMAP_WEB_SERVICE_KEY）时，
  优先查询研究区中心矩形态势，不可用时按四条骨干走廊的已知 TMC 里程汇总路况，
  并按研究区做 180 秒内存缓存，控制配额消耗；
- 若尚未配置 AMAP_WEB_SERVICE_KEY，如实返回 configured=False / source='amap_tile_only'，
  前端仍可独立使用高德 JS API 2.0 官方 AMap.TileLayer.Traffic 实时路况瓦片，绝不编造假实时指标。
"""
from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
import math
import os
from pathlib import Path
import threading
import time
from typing import Any

from dotenv import load_dotenv
import httpx

from backend.paths import DEFAULT_REGION_ID, load_regions_registry

_BACKEND_DIR = Path(__file__).resolve().parent
load_dotenv(_BACKEND_DIR / ".env.local", override=False)

AMAP_TRAFFIC_RECTANGLE_URL = "https://restapi.amap.com/v3/traffic/status/rectangle"
AMAP_DRIVING_URL = "https://restapi.amap.com/v5/direction/driving"
CACHE_TTL_SECONDS = 180.0
# 魏都主城区 GCJ-02 采样端点：建安大道、八一路、文峰路、解放路方向。
_WEIDU_CORRIDORS = (
    ("113.794660,34.035840", "113.888650,34.036360"),
    ("113.798250,34.046300", "113.884780,34.047230"),
    ("113.836620,34.007650", "113.836370,34.067650"),
    ("113.811030,34.011580", "113.812290,34.063870"),
)
# 高德矩形态势接口要求对角线 <= 10 km，取中心 ±0.025°（约 5.5 km × 4.6 km，对角线 ~7.2 km）
_RECT_HALF_LNG = 0.025
_RECT_HALF_LAT = 0.022

_STATUS_LABELS: dict[str, str] = {
    "0": "未知",
    "1": "畅通",
    "2": "缓行",
    "3": "拥堵",
    "4": "严重拥堵",
}

_cache_lock = threading.Lock()
_skip_rectangle: set[str] = set()
_traffic_cache: dict[str, tuple[float, dict[str, Any]]] = {}


def _wgs84_to_gcj02(lng: float, lat: float) -> tuple[float, float]:
    """中国境内 WGS84 -> GCJ-02 坐标转换（供高德 Web 服务矩形态势查询使用）。"""
    if lng < 72.004 or lng > 137.8347 or lat < 0.8293 or lat > 55.8271:
        return lng, lat
    pi = math.pi
    a = 6378245.0
    ee = 0.00669342162296594323

    def _transform_lat(x: float, y: float) -> float:
        ret = -100.0 + 2.0 * x + 3.0 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * math.sqrt(abs(x))
        ret += (20.0 * math.sin(6.0 * x * pi) + 20.0 * math.sin(2.0 * x * pi)) * 2.0 / 3.0
        ret += (20.0 * math.sin(y * pi) + 40.0 * math.sin(y / 3.0 * pi)) * 2.0 / 3.0
        ret += (160.0 * math.sin(y / 12.0 * pi) + 320.0 * math.sin(y * pi / 30.0)) * 2.0 / 3.0
        return ret

    def _transform_lng(x: float, y: float) -> float:
        ret = 300.0 + x + 2.0 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * math.sqrt(abs(x))
        ret += (20.0 * math.sin(6.0 * x * pi) + 20.0 * math.sin(2.0 * x * pi)) * 2.0 / 3.0
        ret += (20.0 * math.sin(x * pi) + 40.0 * math.sin(x / 3.0 * pi)) * 2.0 / 3.0
        ret += (150.0 * math.sin(x / 12.0 * pi) + 300.0 * math.sin(x / 30.0 * pi)) * 2.0 / 3.0
        return ret

    dlat = _transform_lat(lng - 105.0, lat - 35.0)
    dlng = _transform_lng(lng - 105.0, lat - 35.0)
    radlat = lat / 180.0 * pi
    magic = math.sin(radlat)
    magic = 1 - ee * magic * magic
    sqrt_magic = math.sqrt(magic)
    dlat = (dlat * 180.0) / ((a * (1 - ee)) / (magic * sqrt_magic) * pi)
    dlng = (dlng * 180.0) / (a / sqrt_magic * math.cos(radlat) * pi)
    return lng + dlng, lat + dlat


def _parse_percent(raw: Any) -> float | None:
    if raw is None:
        return None
    text = str(raw).strip().rstrip("%")
    if not text:
        return None
    try:
        val = float(text)
    except ValueError:
        return None
    return round(val, 1) if 0 <= val <= 100 else None


def _resolve_region_center(region: str | None) -> tuple[str, str, tuple[float, float]]:
    default_region, registry = load_regions_registry()
    cleaned = (region or "").strip()
    effective_id = cleaned if cleaned in registry else default_region
    entry = registry.get(effective_id) or {}
    name = str(entry.get("name") or effective_id or DEFAULT_REGION_ID)
    raw_center = entry.get("center_wgs84")
    if (
        isinstance(raw_center, list)
        and len(raw_center) >= 2
        and isinstance(raw_center[0], (int, float))
        and isinstance(raw_center[1], (int, float))
    ):
        center = (float(raw_center[0]), float(raw_center[1]))
    else:
        center = (113.85, 34.04)
    return effective_id, name, center


def _corridors(region_id: str, lng: float, lat: float) -> tuple[tuple[str, str], ...]:
    if region_id == "weidu":
        return _WEIDU_CORRIDORS
    return tuple(
        (f"{lng - dx:.6f},{lat - dy:.6f}", f"{lng + dx:.6f},{lat + dy:.6f}")
        for dx, dy in ((0.025, 0), (0, 0.020), (0.025, 0.020), (0.025, -0.020))
    )


def _request_amap(client: httpx.Client, url: str, **params: str) -> dict[str, Any]:
    try:
        response = client.get(url, params=params)
        response.raise_for_status()
        data = response.json()
    except (httpx.HTTPError, ValueError):
        # 请求异常可能包含带 Key 的 URL，不向前端透传。
        return {}
    if not isinstance(data, dict) or str(data.get("status")) != "1":
        return {}
    return data


def _rectangle_summary(data: dict[str, Any]) -> dict[str, Any] | None:
    traffic_info = data.get("trafficinfo")
    if not isinstance(traffic_info, dict):
        return None
    evaluation = traffic_info.get("evaluation")
    if not isinstance(evaluation, dict):
        return None
    percentages = {
        f"{key}_pct": _parse_percent(evaluation.get(key))
        for key in ("expedite", "congested", "blocked")
    }
    if not any(value is not None and value > 0 for value in percentages.values()):
        return None
    status_code = str(evaluation.get("status") or "").strip() or None
    return {
        **percentages,
        "status_code": status_code,
        "status_label": _STATUS_LABELS.get(status_code, "未知") if status_code else None,
        "description": str(traffic_info.get("description") or evaluation.get("description") or "").strip(),
    }


def _positive_int(raw: Any) -> int:
    """高德距离和耗时为整米、整秒；缺失或无效值不计入样本。"""
    try:
        return max(0, int(str(raw)))
    except ValueError:
        return 0


def _distance_percentages(distances: tuple[int, int, int]) -> list[float]:
    # 以千分之一为单位按最大余数分配，避免独立四舍五入后合计偏离 100.0%。
    total = sum(distances)
    units = [distance * 1000 // total for distance in distances]
    order = sorted(range(3), key=lambda i: distances[i] * 1000 % total, reverse=True)
    for index in order[:1000 - sum(units)]:
        units[index] += 1
    return [value / 10 for value in units]


def _driving_summary(
    client: httpx.Client, web_key: str, corridors: tuple[tuple[str, str], ...],
) -> dict[str, Any]:
    def fetch_path(endpoints: tuple[str, str]) -> dict[str, Any]:
        data = _request_amap(
            client, AMAP_DRIVING_URL, key=web_key, origin=endpoints[0], destination=endpoints[1],
            strategy="32", show_fields="cost,tmcs",
        )
        route = data.get("route")
        paths = route.get("paths") if isinstance(route, dict) else None
        if isinstance(paths, list) and paths and isinstance(paths[0], dict):
            return paths[0]
        return {}

    with ThreadPoolExecutor(max_workers=4) as pool:
        paths = list(pool.map(fetch_path, corridors))

    meters = {"畅通": 0, "缓行": 0, "拥堵": 0, "严重拥堵": 0}
    path_m = duration_s = corridor_count = 0
    for path in paths:
        steps = path.get("steps")
        if not isinstance(steps, list):
            continue
        known_m = 0
        for step in steps:
            tmcs = step.get("tmcs") if isinstance(step, dict) else None
            if not isinstance(tmcs, list):
                continue
            for tmc in tmcs:
                if not isinstance(tmc, dict):
                    continue
                status = str(tmc.get("tmc_status") or tmc.get("status"))
                if status in meters:
                    distance = _positive_int(tmc.get("tmc_distance"))
                    meters[status] += distance
                    known_m += distance
        if not known_m:
            continue
        corridor_count += 1
        # 仅使用距离与耗时成对有效的路径，均速分母不混入缺失样本。
        distance = _positive_int(path.get("distance"))
        cost = path.get("cost")
        duration = _positive_int(cost.get("duration")) if isinstance(cost, dict) else 0
        if distance and duration:
            path_m += distance
            duration_s += duration

    if not corridor_count:
        return {"ok": False, "error": "高德矩形态势不可用，所有走廊均未获取到有效实时路况里程。"}

    distances = (meters["畅通"], meters["缓行"], meters["拥堵"] + meters["严重拥堵"])
    expedite, congested, blocked = _distance_percentages(distances)
    # 以占里程最多的类别为综合态势；拥堵类中严重拥堵过半时进一步细分。
    status_code = str(distances.index(max(distances)) + 1)
    if status_code == "3" and meters["严重拥堵"] > meters["拥堵"]:
        status_code = "4"
    sample_km = round(sum(distances) / 1000, 3)
    speed = round(path_m / duration_s * 3.6, 1) if duration_s else None
    speed_text = f"，实时均速 {speed} km/h" if speed is not None else ""
    return {
        "probe_mode": "amap_v5_driving_tmcs",
        "corridor_count": corridor_count,
        "sample_km": sample_km,
        "avg_speed_kmh": speed,
        "status_code": status_code,
        "status_label": _STATUS_LABELS[status_code],
        "expedite_pct": expedite,
        "congested_pct": congested,
        "blocked_pct": blocked,
        "description": (
            f"监测 {corridor_count} 条骨干走廊，采样 {sample_km} km{speed_text}，"
            f"畅通 {expedite}%，缓行 {congested}%，拥堵 {blocked}%。"
        ),
    }


def clear_live_traffic_cache() -> None:
    """同步清空实时路况缓存和矩形接口跳过标记。"""
    with _cache_lock:
        _traffic_cache.clear()
        _skip_rectangle.clear()


def get_live_traffic_status(
    region: str | None = None,
    *,
    force_refresh: bool = False,
) -> dict[str, Any]:
    """获取指定研究区的高德实时交通态势摘要（180 秒缓存；未配 Web 服务 Key 时如实返回 tile_only）。"""
    region_id, region_name, (wgs_lng, wgs_lat) = _resolve_region_center(region)
    web_key = os.environ.get("AMAP_WEB_SERVICE_KEY", "").strip()
    result: dict[str, Any] = {
        "ok": True,
        "configured": bool(web_key),
        "source": "amap_web_api" if web_key else "amap_tile_only",
        "region": region_id,
        "region_name": region_name,
        "refresh_interval_sec": int(CACHE_TTL_SECONDS),
        "status_code": None,
        "status_label": None,
        "expedite_pct": None,
        "congested_pct": None,
        "blocked_pct": None,
        "description": "",
        "fetched_at": datetime.now(timezone.utc).isoformat(),
        "cached": False,
    }
    if not web_key:
        result["description"] = (
            "高德实时路况瓦片已启用（每 3 分钟自动刷新）；配置 AMAP_WEB_SERVICE_KEY 后可同步展示全区畅通/拥堵率数值。"
        )
        return result

    now_mono = time.monotonic()
    with _cache_lock:
        hit = _traffic_cache.get(region_id)
        if not force_refresh and hit is not None and hit[0] > now_mono:
            return {**hit[1], "cached": True}
        skip_rectangle = region_id in _skip_rectangle

    lng, lat = _wgs84_to_gcj02(wgs_lng, wgs_lat)
    summary = None
    with httpx.Client(timeout=5.0) as client:
        if not skip_rectangle:
            rectangle = (
                f"{lng - _RECT_HALF_LNG:.6f},{lat - _RECT_HALF_LAT:.6f};"
                f"{lng + _RECT_HALF_LNG:.6f},{lat + _RECT_HALF_LAT:.6f}"
            )
            data = _request_amap(
                client, AMAP_TRAFFIC_RECTANGLE_URL, key=web_key, rectangle=rectangle, extensions="base",
            )
            summary = _rectangle_summary(data)
            if summary is None:
                with _cache_lock:
                    _skip_rectangle.add(region_id)
        if summary is None:
            summary = _driving_summary(client, web_key, _corridors(region_id, lng, lat))

    result.update(summary)
    if result["ok"]:
        with _cache_lock:
            _traffic_cache[region_id] = (now_mono + CACHE_TTL_SECONDS, result)
    return result
