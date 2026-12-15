"""高德实时交通态势接入与 3 分钟缓存模块（纯 Python，零 FastAPI 依赖）。

职责说明：
- 当 backend/.env.local 配置了高德「Web 服务 Key」（AMAP_WEB_SERVICE_KEY）时，
  按当前研究区中心矩形（<= 8 km 对角线，满足高德矩形态势 API 限制）拉取真实实时畅通/缓行/拥堵占比，
  并按研究区做 180 秒内存缓存，控制配额消耗；
- 若尚未配置 AMAP_WEB_SERVICE_KEY，如实返回 configured=False / source='amap_tile_only'，
  前端仍可独立使用高德 JS API 2.0 官方 AMap.TileLayer.Traffic 实时路况瓦片，绝不编造假实时指标。
"""
from __future__ import annotations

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
CACHE_TTL_SECONDS = 180.0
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
    return round(val, 1) if math.isfinite(val) else None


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


def clear_live_traffic_cache() -> None:
    """清空实时路况内存缓存（供单元测试使用）。"""
    with _cache_lock:
        _traffic_cache.clear()


def get_live_traffic_status(
    region: str | None = None,
    *,
    force_refresh: bool = False,
) -> dict[str, Any]:
    """获取指定研究区的高德实时交通态势摘要（180 秒缓存；未配 Web 服务 Key 时如实返回 tile_only）。"""
    region_id, region_name, (wgs_lng, wgs_lat) = _resolve_region_center(region)
    web_key = os.environ.get("AMAP_WEB_SERVICE_KEY", "").strip()
    now_iso = datetime.now(timezone.utc).isoformat()

    if not web_key:
        return {
            "ok": True,
            "configured": False,
            "source": "amap_tile_only",
            "region": region_id,
            "region_name": region_name,
            "refresh_interval_sec": int(CACHE_TTL_SECONDS),
            "status_code": None,
            "status_label": None,
            "expedite_pct": None,
            "congested_pct": None,
            "blocked_pct": None,
            "description": "高德实时路况瓦片已启用（每 3 分钟自动刷新）；配置 AMAP_WEB_SERVICE_KEY 后可同步展示全区畅通/拥堵率数值。",
            "fetched_at": now_iso,
            "cached": False,
        }

    now_mono = time.monotonic()
    if not force_refresh:
        with _cache_lock:
            hit = _traffic_cache.get(region_id)
            if hit is not None and hit[0] > now_mono:
                return {**hit[1], "cached": True}

    gcj_lng, gcj_lat = _wgs84_to_gcj02(wgs_lng, wgs_lat)
    rectangle = (
        f"{gcj_lng - _RECT_HALF_LNG:.6f},{gcj_lat - _RECT_HALF_LAT:.6f};"
        f"{gcj_lng + _RECT_HALF_LNG:.6f},{gcj_lat + _RECT_HALF_LAT:.6f}"
    )

    try:
        with httpx.Client(timeout=5.0) as client:
            resp = client.get(
                AMAP_TRAFFIC_RECTANGLE_URL,
                params={"key": web_key, "rectangle": rectangle, "extensions": "base"},
            )
            resp.raise_for_status()
            data = resp.json()
    except Exception as exc:
        return {
            "ok": False,
            "configured": True,
            "source": "amap_web_api",
            "region": region_id,
            "region_name": region_name,
            "refresh_interval_sec": int(CACHE_TTL_SECONDS),
            "status_code": None,
            "status_label": None,
            "expedite_pct": None,
            "congested_pct": None,
            "blocked_pct": None,
            "description": "",
            "error": f"高德实时路况接口请求失败：{exc}",
            "fetched_at": now_iso,
            "cached": False,
        }

    if str(data.get("status")) != "1":
        return {
            "ok": False,
            "configured": True,
            "source": "amap_web_api",
            "region": region_id,
            "region_name": region_name,
            "refresh_interval_sec": int(CACHE_TTL_SECONDS),
            "status_code": None,
            "status_label": None,
            "expedite_pct": None,
            "congested_pct": None,
            "blocked_pct": None,
            "description": "",
            "error": f"高德实时路况接口返回异常：{data.get('info') or 'unknown'}",
            "fetched_at": now_iso,
            "cached": False,
        }

    traffic_info = data.get("trafficinfo") or {}
    evaluation = traffic_info.get("evaluation") or {}
    status_code = str(evaluation.get("status") or "").strip() or None
    result = {
        "ok": True,
        "configured": True,
        "source": "amap_web_api",
        "region": region_id,
        "region_name": region_name,
        "refresh_interval_sec": int(CACHE_TTL_SECONDS),
        "status_code": status_code,
        "status_label": _STATUS_LABELS.get(status_code or "", "未知") if status_code else None,
        "expedite_pct": _parse_percent(evaluation.get("expedite")),
        "congested_pct": _parse_percent(evaluation.get("congested")),
        "blocked_pct": _parse_percent(evaluation.get("blocked")),
        "description": str(traffic_info.get("description") or evaluation.get("description") or "").strip(),
        "fetched_at": now_iso,
        "cached": False,
    }
    with _cache_lock:
        _traffic_cache[region_id] = (now_mono + CACHE_TTL_SECONDS, result)
    return result
