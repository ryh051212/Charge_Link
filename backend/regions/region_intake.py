"""新地区资料导入、渠道配置、透明模拟补齐与多城市 ETL 调度服务（闭环 A）。

职责划分：
- 管理官方白名单与用户自定义渠道配置（Cl资产整理/01_业务数据/managed/region_source_profiles.json）；
- 管理新地区导入草稿会话（Cl资产整理/99_新数据待整理/_intake_drafts/<draft_id>/），
  维护 4+1 必填项与 4 可选项的就绪状态及 provenance.json 溯源清单；
- 校验用户手动上传的 CSV / GeoJSON 文件，严守缺失值 null != 0 原则；
- 提供按用户明确参数与固定种子执行的确定性模拟补齐（边界与路网不做随机模拟），
  全部模拟项强制打标 is_simulated = true；
- 调用既有 scripts/data/validate-region.mjs 与 scripts/data/import-region.mjs 完成体检、
  8 情景资产构建与 regions.json 注册。
"""
from __future__ import annotations

import csv
from datetime import datetime, timezone
import hashlib
import io
import json
import math
import os
from pathlib import Path
import random
import re
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory
from threading import Lock
from uuid import uuid4
from typing import Any
from urllib.parse import urlparse


from backend.paths import (
    DEFAULT_REGION_ID,
    PROJECT_ROOT,
    REGIONS_MANIFEST_REL_PATH,
    asset_root,
    is_valid_region_id,
)
from backend.planning.site_eval import clear_station_travel_cache

SOURCE_PROFILES_REL_PATH = "01_业务数据/managed/region_source_profiles.json"
DRAFTS_ROOT_REL_PATH = "99_新数据待整理/_intake_drafts"
_DRAFT_ID_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{2,63}$")
MAX_UPLOAD_CHARS = 18 * 1024 * 1024  # 约 18 MB 文本上传保护上限

VALID_POI_CATEGORIES: tuple[str, ...] = (
    "residential",
    "work",
    "commercial",
    "leisure",
    "public_service",
)

# 9 项标准资料清单（严格对齐 docs/多城市数据导入规范.md）
INTAKE_ITEM_SPECS: tuple[dict[str, Any], ...] = (
    {
        "key": "region_meta",
        "label": "研究区元信息与经济参数",
        "filename": "region.json",
        "required": True,
        "simulatable": True,
        "accepted_exts": [".json"],
        "description": "地区名称、EV 保有量、基准地价与参考电价/服务费",
        "official_hints": [
            {"label": "地方统计局国民经济公报", "url": "https://www.stats.gov.cn/"},
            {"label": "国家电网 95598 公开电价", "url": "https://www.95598.cn/"},
        ],
    },
    {
        "key": "boundary",
        "label": "研究区行政/规划边界",
        "filename": "boundary.geojson",
        "required": True,
        "simulatable": False,
        "accepted_exts": [".geojson", ".json"],
        "description": "WGS84（EPSG:4326）Polygon / MultiPolygon 边界，用于自动切分需求六边形网格",
        "official_hints": [
            {"label": "阿里云 DataV GeoAtlas 民政边界", "url": "https://datav.aliyun.com/portal/school/atlas/area_selector"},
            {"label": "国家地理信息公共服务平台（天地图）", "url": "https://www.tianditu.gov.cn/"},
        ],
    },
    {
        "key": "roads",
        "label": "有向道路网络拓扑",
        "filename": "roads.geojson",
        "required": True,
        "simulatable": False,
        "accepted_exts": [".geojson", ".json"],
        "description": "含 highway / oneway / lanes 的 LineString 路网（建议较边界外延 3–10 km）",
        "official_hints": [
            {"label": "OpenStreetMap Overpass 开放路网", "url": "https://overpass-turbo.eu/"},
            {"label": "Geofabrik 省级 OSM 数据", "url": "https://download.geofabrik.de/asia/china.html"},
        ],
    },
    {
        "key": "pois",
        "label": "五类功能 POI 点位",
        "filename": "pois.csv",
        "alt_filenames": ["pois.geojson"],
        "required": True,
        "simulatable": True,
        "accepted_exts": [".csv", ".geojson", ".json"],
        "description": "居住/工作/商业/休闲/公服五类 POI（支持 WGS84 / GCJ-02 / BD-09 自动纠偏）",
        "official_hints": [
            {"label": "高德开放平台 POI 检索", "url": "https://lbs.amap.com/"},
            {"label": "天地图地名搜索服务", "url": "https://www.tianditu.gov.cn/"},
        ],
    },
    {
        "key": "stations",
        "label": "既有充电站明细",
        "filename": "stations.csv",
        "alt_filenames": ["stations.geojson"],
        "required": True,
        "simulatable": True,
        "accepted_exts": [".csv", ".geojson", ".json"],
        "description": "位置、公开属性、交直流枪数与功率、营业时段与电价（未知留空 null，严禁填 0）",
        "official_hints": [
            {"label": "高德充电站检索", "url": "https://lbs.amap.com/"},
            {"label": "国家充电设施监测服务平台", "url": "https://www.evcipa.org.cn/"},
        ],
    },
    {
        "key": "buildings",
        "label": "建筑轮廓与楼高（可选）",
        "filename": "buildings.geojson",
        "required": False,
        "simulatable": False,
        "accepted_exts": [".geojson", ".json"],
        "description": "选址禁建建筑扣除与 3D 城市白模；缺失时自动降级为 2D 选址",
        "official_hints": [
            {"label": "OSM 建筑轮廓（building）", "url": "https://overpass-turbo.eu/"},
        ],
    },
    {
        "key": "water",
        "label": "河湖水系多边形（可选）",
        "filename": "water.geojson",
        "required": False,
        "simulatable": False,
        "accepted_exts": [".geojson", ".json"],
        "description": "选址水体避让与 3D 水面展示；缺失时可跳过降级",
        "official_hints": [
            {"label": "OSM 水系轮廓（waterway / water）", "url": "https://overpass-turbo.eu/"},
        ],
    },
    {
        "key": "siting_context",
        "label": "安全红线与用地约束（可选）",
        "filename": "siting_context.geojson",
        "required": False,
        "simulatable": False,
        "accepted_exts": [".geojson", ".json"],
        "description": "居住区/铁路/加油站安全退距与公共停车场载体；缺失时可跳过降级",
        "official_hints": [
            {"label": "地方自然资源和规划局公开规划图", "url": "https://www.mnr.gov.cn/"},
        ],
    },
    {
        "key": "substations",
        "label": "变电站与电网接入点（可选）",
        "filename": "substations_points.geojson",
        "required": False,
        "simulatable": True,
        "accepted_exts": [".geojson", ".json"],
        "description": "选址外线估算与配变负载参考；可跳过或按边界方位生成参考接入点",
        "official_hints": [
            {"label": "OSM 变电站（power=substation）", "url": "https://overpass-turbo.eu/"},
        ],
    },
)

INTAKE_ITEM_MAP: dict[str, dict[str, Any]] = {spec["key"]: spec for spec in INTAKE_ITEM_SPECS}

DEFAULT_SOURCE_PROFILE: dict[str, Any] = {
    "version": 1,
    "official_domains": [
        "gov.cn",
        "tianditu.gov.cn",
        "datav.aliyun.com",
        "overpass-api.de",
        "restapi.amap.com",
        "95598.cn",
        "evcipa.org.cn",
    ],
    "channels": [
        {
            "id": "local_assets",
            "name": "本地资产库优先（Cl资产整理）",
            "enabled": True,
            "priority": 1,
            "kind": "local",
            "description": "优先命中本机已归档的省域 OSM 底图与标准模板，免网络等待",
        },
        {
            "id": "amap_web_api",
            "name": "高德开放平台 Web API",
            "enabled": True,
            "priority": 2,
            "kind": "official_api",
            "requires_secret": "AMAP_WEB_SERVICE_KEY",
            "description": "用于检索五类功能 POI 与既有充电站，并自动执行 GCJ-02 → WGS84 纠偏",
        },
        {
            "id": "datav_geoatlas",
            "name": "阿里云 DataV 行政边界",
            "enabled": True,
            "priority": 3,
            "kind": "official_api",
            "description": "基于民政部行政区划边界获取标准 WGS84 Polygon",
        },
        {
            "id": "osm_overpass",
            "name": "OpenStreetMap Overpass 路网与要素",
            "enabled": True,
            "priority": 4,
            "kind": "official_api",
            "description": "按边界外延 3 km 拉取有向道路拓扑、建筑轮廓、水系与变电站",
        },
        {
            "id": "official_web_search",
            "name": "官方白名单网页指标检索（AI 抽取）",
            "enabled": True,
            "priority": 5,
            "kind": "official_web",
            "requires_secret": "AI_API_KEY",
            "description": "仅检索 *.gov.cn 与 95598 公开统计公报/电价/地价，强制附带原文来源 URL",
        },
    ],
    "custom_sources": [],
}

# 常用中文城市/区县拼音片段映射，辅助生成易读的 region_id（用户也可自行修改）
_PINYIN_HINTS: tuple[tuple[str, str], ...] = (
    ("北京", "beijing"),
    ("上海", "shanghai"),
    ("广州", "guangzhou"),
    ("深圳", "shenzhen"),
    ("杭州", "hangzhou"),
    ("南京", "nanjing"),
    ("武汉", "wuhan"),
    ("成都", "chengdu"),
    ("重庆", "chongqing"),
    ("西安", "xian"),
    ("郑州", "zhengzhou"),
    ("许昌", "xuchang"),
    ("洛阳", "luoyang"),
    ("开封", "kaifeng"),
    ("新乡", "xinxiang"),
    ("南阳", "nanyang"),
    ("魏都", "weidu"),
    ("金水", "jinshui"),
    ("中原", "zhongyuan"),
    ("二七", "erqi"),
    ("管城", "guancheng"),
    ("郑东", "zhengdong"),
    ("龙子湖", "longzihu"),
    ("洛龙", "luolong"),
    ("涧西", "jianxi"),
    ("高新", "gaoxin"),
    ("经开", "jingkai"),
    ("示范", "shifan"),
    ("新城", "xincheng"),
)

_POI_PROFILE_WEIGHTS: dict[str, dict[str, float]] = {
    "balanced": {
        "residential": 0.34,
        "work": 0.22,
        "commercial": 0.20,
        "leisure": 0.10,
        "public_service": 0.14,
    },
    "urban_core": {
        "residential": 0.28,
        "work": 0.22,
        "commercial": 0.30,
        "leisure": 0.08,
        "public_service": 0.12,
    },
    "campus": {
        "residential": 0.24,
        "work": 0.24,
        "commercial": 0.16,
        "leisure": 0.12,
        "public_service": 0.24,
    },
    "industrial": {
        "residential": 0.18,
        "work": 0.44,
        "commercial": 0.14,
        "leisure": 0.08,
        "public_service": 0.16,
    },
}

_STATION_TIER_DEFAULTS: dict[str, dict[str, Any]] = {
    "conservative": {
        "dc_guns": 6,
        "dc_kw": 60,
        "ac_guns": 4,
        "ac_kw": 7,
        "opening_hours": "07:00-23:00",
        "daily_open_hours": 16,
        "elec_fee": 0.65,
        "service_fee": 0.38,
    },
    "baseline": {
        "dc_guns": 10,
        "dc_kw": 120,
        "ac_guns": 4,
        "ac_kw": 7,
        "opening_hours": "00:00-24:00",
        "daily_open_hours": 24,
        "elec_fee": 0.68,
        "service_fee": 0.42,
    },
    "optimistic": {
        "dc_guns": 16,
        "dc_kw": 120,
        "ac_guns": 6,
        "ac_kw": 7,
        "opening_hours": "00:00-24:00",
        "daily_open_hours": 24,
        "elec_fee": 0.62,
        "service_fee": 0.35,
    },
}


class RegionIntakeError(ValueError):
    """地区导入业务校验异常，由路由统一映射为 HTTP 400/404/422。"""

    def __init__(self, message: str, status_code: int = 400) -> None:
        super().__init__(message)
        self.status_code = status_code


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def _safe_under_asset_root(rel_path: str) -> Path:
    root = asset_root()
    candidate = (root / rel_path).resolve()
    if not candidate.is_relative_to(root):
        raise RegionIntakeError("目标路径超出受控资产根目录，已拒绝访问", 400)
    return candidate


def _drafts_root_dir() -> Path:
    return _safe_under_asset_root(DRAFTS_ROOT_REL_PATH)


def _draft_dir(draft_id: str) -> Path:
    cleaned = str(draft_id or "").strip().lower()
    if not _DRAFT_ID_RE.match(cleaned):
        raise RegionIntakeError(f"非法的草稿 ID：{draft_id}", 400)
    root = _drafts_root_dir()
    candidate = (root / cleaned).resolve()
    if not candidate.is_relative_to(root):
        raise RegionIntakeError("非法的草稿目录路径", 400)
    return candidate


def _secrets_status() -> dict[str, bool]:
    """仅返回本机关键环境变量是否已配置，绝不回显明文密钥。"""
    return {
        "amap_web_service_key_configured": bool(os.environ.get("AMAP_WEB_SERVICE_KEY", "").strip()),
        "tianditu_key_configured": bool(os.environ.get("TIANDITU_API_KEY", "").strip()),
        "ai_api_key_configured": bool(os.environ.get("AI_API_KEY", "").strip()),
    }


def load_source_profile() -> dict[str, Any]:
    """读取官方白名单与用户自定义渠道配置；不存在时返回默认配置。"""
    profile_path = _safe_under_asset_root(SOURCE_PROFILES_REL_PATH)
    stored: dict[str, Any] = {}
    if profile_path.is_file():
        try:
            raw = json.loads(profile_path.read_text(encoding="utf-8"))
            if isinstance(raw, dict):
                stored = raw
        except (OSError, ValueError):
            stored = {}

    official_domains = stored.get("official_domains")
    if not isinstance(official_domains, list) or not official_domains:
        official_domains = list(DEFAULT_SOURCE_PROFILE["official_domains"])

    stored_channels = stored.get("channels")
    channel_map: dict[str, dict[str, Any]] = {}
    if isinstance(stored_channels, list):
        for ch in stored_channels:
            if isinstance(ch, dict) and ch.get("id"):
                channel_map[str(ch["id"])] = ch

    merged_channels: list[dict[str, Any]] = []
    secrets = _secrets_status()
    for base in DEFAULT_SOURCE_PROFILE["channels"]:
        override = channel_map.get(base["id"], {})
        item = {
            **base,
            "enabled": bool(override.get("enabled", base["enabled"])),
            "priority": int(override.get("priority", base["priority"])),
        }
        req_secret = item.get("requires_secret")
        if req_secret == "AMAP_WEB_SERVICE_KEY":
            item["secret_configured"] = secrets["amap_web_service_key_configured"]
        elif req_secret == "AI_API_KEY":
            item["secret_configured"] = secrets["ai_api_key_configured"]
        else:
            item["secret_configured"] = True
        merged_channels.append(item)
    merged_channels.sort(key=lambda ch: (ch["priority"], ch["id"]))

    custom_sources = stored.get("custom_sources")
    if not isinstance(custom_sources, list):
        custom_sources = []

    return {
        "version": 1,
        "updated_at": stored.get("updated_at"),
        "official_domains": [str(d).strip().lower() for d in official_domains if str(d).strip()],
        "channels": merged_channels,
        "custom_sources": custom_sources,
        "secrets_status": secrets,
    }


def _validate_http_url(url_text: str) -> str:
    cleaned = str(url_text or "").strip()
    parsed = urlparse(cleaned)
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        raise RegionIntakeError(f"自定义来源网址必须是有效的 http/https 地址：{cleaned}", 422)
    return cleaned


def save_source_profile(payload: dict[str, Any]) -> dict[str, Any]:
    """校验并持久化保存官方白名单、渠道开关与自定义网站来源。"""
    current = load_source_profile()

    raw_domains = payload.get("official_domains", current["official_domains"])
    if not isinstance(raw_domains, list):
        raise RegionIntakeError("official_domains 必须是域名数组", 422)
    cleaned_domains: list[str] = []
    seen_domains: set[str] = set()
    for d in raw_domains:
        text = str(d or "").strip().lower().removeprefix("https://").removeprefix("http://").strip("/")
        if not text or len(text) > 120 or " " in text:
            continue
        if text not in seen_domains:
            seen_domains.add(text)
            cleaned_domains.append(text)
    if not cleaned_domains:
        cleaned_domains = list(DEFAULT_SOURCE_PROFILE["official_domains"])

    raw_channels = payload.get("channels", current["channels"])
    if not isinstance(raw_channels, list):
        raise RegionIntakeError("channels 必须是数组", 422)
    valid_channel_ids = {c["id"] for c in DEFAULT_SOURCE_PROFILE["channels"]}
    saved_channels: list[dict[str, Any]] = []
    for idx, ch in enumerate(raw_channels):
        if not isinstance(ch, dict):
            continue
        cid = str(ch.get("id") or "").strip()
        if cid not in valid_channel_ids:
            continue
        priority = ch.get("priority", idx + 1)
        try:
            priority_int = max(1, min(99, int(priority)))
        except (TypeError, ValueError):
            priority_int = idx + 1
        saved_channels.append({
            "id": cid,
            "enabled": bool(ch.get("enabled", True)),
            "priority": priority_int,
        })

    raw_custom = payload.get("custom_sources", current["custom_sources"])
    if not isinstance(raw_custom, list):
        raise RegionIntakeError("custom_sources 必须是数组", 422)
    cleaned_custom: list[dict[str, Any]] = []
    for idx, src in enumerate(raw_custom[:50]):
        if not isinstance(src, dict):
            continue
        name = str(src.get("name") or "").strip()
        url = _validate_http_url(src.get("url") or "")
        category = str(src.get("category") or "region_meta").strip()
        if category not in INTAKE_ITEM_MAP:
            category = "region_meta"
        if not name:
            name = urlparse(url).netloc
        src_id = str(src.get("id") or f"custom_{idx + 1}_{hashlib.sha1(url.encode('utf-8')).hexdigest()[:6]}").strip()
        cleaned_custom.append({
            "id": src_id,
            "name": name[:80],
            "url": url,
            "category": category,
            "enabled": bool(src.get("enabled", True)),
            "notes": str(src.get("notes") or "").strip()[:240],
        })

    profile_path = _safe_under_asset_root(SOURCE_PROFILES_REL_PATH)
    profile_path.parent.mkdir(parents=True, exist_ok=True)
    record = {
        "version": 1,
        "updated_at": _utc_now_iso(),
        "official_domains": cleaned_domains,
        "channels": saved_channels,
        "custom_sources": cleaned_custom,
    }
    profile_path.write_text(json.dumps(record, ensure_ascii=False, indent=2), encoding="utf-8")
    return load_source_profile()


def suggest_region_id(region_name: str, explicit_id: str | None = None) -> str:
    """根据用户输入的中文/英文地区名生成合法小写 region_id。"""
    if explicit_id and explicit_id.strip():
        cleaned = re.sub(r"[^a-z0-9_-]+", "_", explicit_id.strip().lower()).strip("_-")
        if is_valid_region_id(cleaned):
            return cleaned
        raise RegionIntakeError(
            "region_id 仅允许小写英文字母、数字、下划线或短横线，且须以字母或数字开头",
            422,
        )

    text = str(region_name or "").strip()
    ascii_part = re.sub(r"[^a-z0-9]+", "_", text.lower()).strip("_")
    hints: list[str] = []
    for zh, py in _PINYIN_HINTS:
        if zh in text and py not in hints:
            hints.append(py)
    if hints:
        base = "_".join(hints[:3])
        if is_valid_region_id(base):
            return base
    if ascii_part and is_valid_region_id(ascii_part):
        return ascii_part[:48]
    digest = hashlib.sha1(text.encode("utf-8")).hexdigest()[:8]
    return f"region_{digest}"


def parse_region_query_text(query_text: str) -> dict[str, str]:
    """把用户输入如「洛阳市洛龙区」或「郑州市金水区」拆出市/区/显示名。"""
    cleaned = re.sub(r"\s+", "", str(query_text or "").strip())
    if not cleaned:
        raise RegionIntakeError("请输入目标地区名称，例如：洛阳市洛龙区、郑州经开区", 422)

    city = ""
    district = ""
    city_match = re.search(r"([^省市]+?(?:市|盟|州))", cleaned)
    if city_match:
        city = city_match.group(1)
        rest = cleaned[city_match.end():].strip()
        district = rest or city
    else:
        district = cleaned
        city = cleaned

    return {
        "name": cleaned,
        "city": city,
        "district": district,
    }


def _default_items_state() -> dict[str, dict[str, Any]]:
    items: dict[str, dict[str, Any]] = {}
    for spec in INTAKE_ITEM_SPECS:
        items[spec["key"]] = {
            "key": spec["key"],
            "label": spec["label"],
            "required": spec["required"],
            "simulatable": spec["simulatable"],
            "status": "missing",  # ready | partial | simulated | missing | skipped
            "source_type": "none",  # official_api | official_web | local_asset | user_upload | simulated | skipped | none
            "filename": None,
            "record_count": None,
            "summary": "尚未提供该项资料",
            "source_urls": [],
            "simulation_spec": None,
            "updated_at": None,
        }
    return items


def _read_draft_meta(draft_id: str) -> tuple[Path, dict[str, Any]]:
    d_dir = _draft_dir(draft_id)
    meta_path = d_dir / "draft_meta.json"
    if not meta_path.is_file():
        raise RegionIntakeError(f"未找到地区导入草稿：{draft_id}", 404)
    try:
        meta = json.loads(meta_path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        raise RegionIntakeError(f"草稿元数据损坏：{exc}", 500) from exc
    if not isinstance(meta, dict):
        raise RegionIntakeError("草稿元数据格式无效", 500)
    return d_dir, meta


def _write_draft_meta_and_provenance(d_dir: Path, meta: dict[str, Any]) -> None:
    meta["updated_at"] = _utc_now_iso()
    items = meta.get("items") or {}
    required_keys = [spec["key"] for spec in INTAKE_ITEM_SPECS if spec["required"]]
    has_simulated_required = any(
        (items.get(k) or {}).get("source_type") == "simulated"
        for k in required_keys
    )
    has_any_simulated = any(
        (items.get(spec["key"]) or {}).get("source_type") == "simulated"
        for spec in INTAKE_ITEM_SPECS
    )
    meta["is_simulated"] = bool(has_simulated_required or has_any_simulated)
    meta["ready_required_count"] = sum(
        1 for k in required_keys if (items.get(k) or {}).get("status") in ("ready", "simulated", "partial")
    )
    meta["total_required_count"] = len(required_keys)
    meta["can_build"] = meta["ready_required_count"] == meta["total_required_count"]

    (d_dir / "draft_meta.json").write_text(
        json.dumps(meta, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )

    provenance = {
        "schema_version": 1,
        "draft_id": meta.get("draft_id"),
        "region_id": meta.get("region_id"),
        "region_name": meta.get("name"),
        "is_simulated": meta["is_simulated"],
        "updated_at": meta["updated_at"],
        "items": {
            key: {
                "status": item.get("status"),
                "source_type": item.get("source_type"),
                "filename": item.get("filename"),
                "record_count": item.get("record_count"),
                "summary": item.get("summary"),
                "source_urls": item.get("source_urls") or [],
                "evidence": item.get("evidence") or [],
                "manual_values": item.get("manual_values") or {},
                "simulation_spec": item.get("simulation_spec"),
                "updated_at": item.get("updated_at"),
            }
            for key, item in items.items()
        },
    }
    (d_dir / "provenance.json").write_text(
        json.dumps(provenance, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )


def _decorate_draft_response(meta: dict[str, Any]) -> dict[str, Any]:
    """为前端补充每项资料的静态说明、官方推荐链接与可接受格式。"""
    items = meta.get("items") or {}
    ordered_items: list[dict[str, Any]] = []
    for spec in INTAKE_ITEM_SPECS:
        cur = items.get(spec["key"]) or {}
        ordered_items.append({
            **cur,
            "key": spec["key"],
            "label": spec["label"],
            "required": spec["required"],
            "simulatable": spec["simulatable"],
            "expected_filename": spec["filename"],
            "accepted_exts": spec["accepted_exts"],
            "description": spec["description"],
            "official_hints": spec["official_hints"],
        })
    return {
        **meta,
        "items_list": ordered_items,
    }


def list_drafts() -> list[dict[str, Any]]:
    """按最近更新时间倒序列出全部地区导入草稿。"""
    root = _drafts_root_dir()
    if not root.is_dir():
        return []
    drafts: list[dict[str, Any]] = []
    for child in root.iterdir():
        meta_file = child / "draft_meta.json"
        if not child.is_dir() or not meta_file.is_file():
            continue
        try:
            meta = json.loads(meta_file.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        if isinstance(meta, dict):
            drafts.append(_decorate_draft_response(meta))
    drafts.sort(key=lambda item: str(item.get("updated_at") or ""), reverse=True)
    return drafts


def get_draft(draft_id: str) -> dict[str, Any]:
    _, meta = _read_draft_meta(draft_id)
    return _decorate_draft_response(meta)


def delete_draft(draft_id: str) -> dict[str, Any]:
    d_dir, _ = _read_draft_meta(draft_id)
    shutil.rmtree(d_dir, ignore_errors=False)
    return {"deleted": True, "draft_id": draft_id}


def create_draft(payload: dict[str, Any]) -> dict[str, Any]:
    """创建新地区导入草稿，解析地区名并初始化 9 项体检清单。"""
    raw_query = str(payload.get("region_query") or payload.get("name") or "").strip()
    parsed = parse_region_query_text(raw_query)
    city = str(payload.get("city") or "").strip() or parsed["city"]
    district = str(payload.get("district") or "").strip() or parsed["district"]
    display_name = str(payload.get("name") or "").strip() or parsed["name"]
    region_id = suggest_region_id(display_name, payload.get("region_id"))

    stamp = datetime.now(timezone.utc).strftime("%Y%m%d%H%M%S")
    short_rand = hashlib.sha1(f"{region_id}:{stamp}:{random.random()}".encode("utf-8")).hexdigest()[:4]
    draft_id = f"{region_id[:36]}_{stamp[-6:]}_{short_rand}"
    d_dir = _draft_dir(draft_id)
    d_dir.mkdir(parents=True, exist_ok=True)

    now = _utc_now_iso()
    meta: dict[str, Any] = {
        "draft_id": draft_id,
        "region_id": region_id,
        "name": display_name,
        "city": city,
        "district": district,
        "status": "draft",  # draft | validated | built | failed
        "created_at": now,
        "updated_at": now,
        "is_simulated": False,
        "region_meta_values": {
            "ev_total_vehicles": None,
            "base_land_price_per_m2": None,
            "electricity_price_yuan_kwh": None,
            "service_fee_yuan_kwh": None,
            "description": f"{city} {district} 新导入研究区",
        },
        "items": _default_items_state(),
        "validation_report": None,
        "build_result": None,
    }
    _write_draft_meta_and_provenance(d_dir, meta)
    return _decorate_draft_response(meta)


def _sync_region_json_file(d_dir: Path, meta: dict[str, Any]) -> None:
    """根据草稿元信息与模拟标记写出标准 region.json，供 validate-region.mjs 读取。"""
    values = meta.get("region_meta_values") or {}
    ev_total = values.get("ev_total_vehicles")
    land_price = values.get("base_land_price_per_m2")
    elec_price = values.get("electricity_price_yuan_kwh")
    service_fee = values.get("service_fee_yuan_kwh")

    economics: dict[str, Any] = {}
    if isinstance(land_price, (int, float)) and math.isfinite(land_price) and land_price > 0:
        economics["base_land_price_per_m2"] = round(float(land_price), 2)
    if isinstance(elec_price, (int, float)) and math.isfinite(elec_price) and elec_price > 0:
        economics["electricity_price_yuan_kwh"] = round(float(elec_price), 4)
    if isinstance(service_fee, (int, float)) and math.isfinite(service_fee) and service_fee >= 0:
        economics["service_fee_yuan_kwh"] = round(float(service_fee), 4)

    items = meta.get("items") or {}
    any_sim = any(
        (items.get(spec["key"]) or {}).get("source_type") == "simulated"
        for spec in INTAKE_ITEM_SPECS
    )
    region_json: dict[str, Any] = {
        "region_id": meta["region_id"],
        "name": meta["name"],
        "city": meta["city"],
        "district": meta["district"],
        "ev_total_vehicles": round(float(ev_total), 1) if isinstance(ev_total, (int, float)) and ev_total > 0 else None,
        "is_simulated": bool(any_sim),
        "description": str(values.get("description") or f"{meta['city']} {meta['district']} 研究区").strip(),
    }
    if economics:
        region_json["economics"] = economics

    (d_dir / "region.json").write_text(
        json.dumps(region_json, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )


_META_LABELS = {
    "ev_total_vehicles": "新能源汽车保有量", "city_ev_total": "市级保有量",
    "district_share_ratio": "本区占比", "estimated_population_wan": "估算人口",
    "ev_per_1000_residents": "千人保有率", "base_land_price_per_m2": "基准地价",
    "electricity_price_yuan_kwh": "参考电价", "service_fee_yuan_kwh": "参考服务费",
}


def validate_meta_number(key, value, default=None):
    if value is None or (isinstance(value, str) and not value.strip()):
        return default
    label = _META_LABELS[key]
    try:
        number = float(value)
    except (ValueError, TypeError, OverflowError) as exc:
        raise RegionIntakeError(f"{label}必须是有效数字", 422) from exc
    if isinstance(value, bool) or not math.isfinite(number) or number < 0:
        raise RegionIntakeError(f"{label}数值范围不合法", 422)
    if number == 0 and key != "service_fee_yuan_kwh":
        raise RegionIntakeError(f"{label}必须大于 0", 422)
    if key == "district_share_ratio" and not 0.005 <= number <= 1:
        raise RegionIntakeError("本区占比须在 0.005 至 1.0 之间", 422)
    return number


def save_region_meta(draft_id: str, payload: dict[str, Any]) -> dict[str, Any]:
    """手动保存研究区元信息与经济参数（EV 保有量、地价、电价），并更新 region.json。"""
    d_dir, meta = _read_draft_meta(draft_id)

    if payload.get("region_id"):
        meta["region_id"] = suggest_region_id(meta["name"], str(payload["region_id"]))
    if payload.get("name"):
        meta["name"] = str(payload["name"]).strip()[:80]
    if payload.get("city"):
        meta["city"] = str(payload["city"]).strip()[:60]
    if payload.get("district"):
        meta["district"] = str(payload["district"]).strip()[:60]

    ev_raw = payload.get("ev_total_vehicles")
    if ev_raw is None or str(ev_raw).strip() == "":
        raise RegionIntakeError("请填写新能源汽车保有量（ev_total_vehicles），或点击「按规则估算」生成", 422)
    ev_val = validate_meta_number("ev_total_vehicles", ev_raw)
    land_price = validate_meta_number("base_land_price_per_m2", payload.get("base_land_price_per_m2"))
    elec_price = validate_meta_number("electricity_price_yuan_kwh", payload.get("electricity_price_yuan_kwh"))
    service_fee = validate_meta_number("service_fee_yuan_kwh", payload.get("service_fee_yuan_kwh"))
    desc = str(payload.get("description") or meta.get("region_meta_values", {}).get("description") or "").strip()[:240]
    source_urls = [
        _validate_http_url(u)
        for u in (payload.get("source_urls") or [])
        if str(u or "").strip()
    ]

    meta["region_meta_values"] = {
        "ev_total_vehicles": round(ev_val, 1),
        "base_land_price_per_m2": land_price,
        "electricity_price_yuan_kwh": elec_price,
        "service_fee_yuan_kwh": service_fee,
        "description": desc or f"{meta['city']} {meta['district']} 研究区",
    }

    previous = meta["items"]["region_meta"]
    evidence = previous.get("evidence") or []
    evidence_id = payload.get("evidence_id")
    if evidence_id:
        if not re.fullmatch(r"[0-9a-f]{32}", evidence_id):
            raise RegionIntakeError("证据编号无效", 422)
        try:
            accepted = json.loads((d_dir / f"evidence_{evidence_id}.json").read_text(encoding="utf-8"))
        except (OSError, ValueError) as exc:
            raise RegionIntakeError("当前草稿没有对应证据，请重新抽取", 422) from exc
        replaced = {ev["field"] for ev in accepted}
        evidence = [ev for ev in evidence if ev["field"] not in replaced] + accepted
    verified = {ev["field"]: ev["value"] for ev in evidence}
    if "ev_total_vehicles" in verified:
        verified["ev_total_vehicles"] = round(verified["ev_total_vehicles"], 1)
    manual = {
        key: value for key, value in meta["region_meta_values"].items()
        if key != "description" and value != verified.get(key)
    }
    source_urls = list(dict.fromkeys(source_urls + [ev["source_url"] for ev in evidence]))
    source_type = "official_web" if evidence and not manual else "user_upload"
    meta["items"]["region_meta"] = {
        **meta["items"]["region_meta"],
        "status": "ready",
        "source_type": source_type,
        "evidence": evidence,
        "manual_values": manual,
        "filename": "region.json",
        "record_count": 1,
        "summary": (
            f"EV 保有量 {round(ev_val, 1):g} 辆"
            + (f" · 基准地价 {land_price:g} 元/㎡" if land_price is not None else "")
            + (f" · 电价 {elec_price:g} 元/kWh" if elec_price is not None else "")
        ),
        "source_urls": source_urls,
        "simulation_spec": None,
        "updated_at": _utc_now_iso(),
    }
    _sync_region_json_file(d_dir, meta)
    _write_draft_meta_and_provenance(d_dir, meta)
    return _decorate_draft_response(meta)


def _extract_polygon_rings(boundary_geojson: dict[str, Any]) -> list[list[list[float]]]:
    """提取 GeoJSON 边界内所有外环坐标列表，用于边界内采样与面积估算。"""
    rings: list[list[list[float]]] = []

    def _visit_geom(geom: Any) -> None:
        if not isinstance(geom, dict):
            return
        gtype = geom.get("type")
        coords = geom.get("coordinates")
        if gtype == "Polygon" and isinstance(coords, list) and coords:
            if isinstance(coords[0], list) and len(coords[0]) >= 4:
                rings.append(coords[0])
        elif gtype == "MultiPolygon" and isinstance(coords, list):
            for poly in coords:
                if isinstance(poly, list) and poly and isinstance(poly[0], list) and len(poly[0]) >= 4:
                    rings.append(poly[0])
        elif gtype == "GeometryCollection":
            for child in geom.get("geometries") or []:
                _visit_geom(child)

    if boundary_geojson.get("type") == "FeatureCollection":
        for feat in boundary_geojson.get("features") or []:
            if isinstance(feat, dict):
                _visit_geom(feat.get("geometry"))
    elif boundary_geojson.get("type") == "Feature":
        _visit_geom(boundary_geojson.get("geometry"))
    else:
        _visit_geom(boundary_geojson)
    return rings


def _point_in_ring(lng: float, lat: float, ring: list[list[float]]) -> bool:
    inside = False
    n = len(ring)
    j = n - 1
    for i in range(n):
        xi, yi = float(ring[i][0]), float(ring[i][1])
        xj, yj = float(ring[j][0]), float(ring[j][1])
        intersects = ((yi > lat) != (yj > lat)) and (
            lng < (xj - xi) * (lat - yi) / ((yj - yi) or 1e-12) + xi
        )
        if intersects:
            inside = not inside
        j = i
    return inside


def _point_in_any_ring(lng: float, lat: float, rings: list[list[list[float]]]) -> bool:
    return any(_point_in_ring(lng, lat, ring) for ring in rings)


def _rings_bbox_and_area_km2(rings: list[list[list[float]]]) -> tuple[tuple[float, float, float, float], float]:
    min_lng = float("inf")
    min_lat = float("inf")
    max_lng = float("-inf")
    max_lat = float("-inf")
    for ring in rings:
        for pt in ring:
            lng, lat = float(pt[0]), float(pt[1])
            min_lng = min(min_lng, lng)
            min_lat = min(min_lat, lat)
            max_lng = max(max_lng, lng)
            max_lat = max(max_lat, lat)

    mean_lat = (min_lat + max_lat) * 0.5
    km_per_lat = 111.32
    km_per_lng = 111.32 * max(0.2, math.cos(math.radians(mean_lat)))
    area_km2 = 0.0
    for ring in rings:
        acc = 0.0
        for i in range(len(ring) - 1):
            x1 = float(ring[i][0]) * km_per_lng
            y1 = float(ring[i][1]) * km_per_lat
            x2 = float(ring[i + 1][0]) * km_per_lng
            y2 = float(ring[i + 1][1]) * km_per_lat
            acc += x1 * y2 - x2 * y1
        area_km2 += abs(acc) * 0.5
    return (min_lng, min_lat, max_lng, max_lat), round(area_km2, 3)


def _extract_road_vertices_in_boundary(
    roads_geojson: dict[str, Any] | None,
    rings: list[list[list[float]]],
) -> list[tuple[float, float, str]]:
    """从已有道路 GeoJSON 中抽取落在边界内的道路节点与道路名，供模拟站点贴路落点。"""
    if not isinstance(roads_geojson, dict):
        return []
    nodes: list[tuple[float, float, str]] = []
    seen: set[tuple[int, int]] = set()
    for feat in roads_geojson.get("features") or []:
        if not isinstance(feat, dict):
            continue
        geom = feat.get("geometry") or {}
        props = feat.get("properties") or {}
        road_name = str(props.get("name") or "").strip()
        highway = str(props.get("highway") or "").strip().lower()
        lines: list[list[list[float]]] = []
        if geom.get("type") == "LineString" and isinstance(geom.get("coordinates"), list):
            lines.append(geom["coordinates"])
        elif geom.get("type") == "MultiLineString" and isinstance(geom.get("coordinates"), list):
            lines.extend(line for line in geom["coordinates"] if isinstance(line, list))
        for line in lines:
            for pt in line:
                if not isinstance(pt, list) or len(pt) < 2:
                    continue
                lng, lat = float(pt[0]), float(pt[1])
                key = (round(lng * 10000), round(lat * 10000))
                if key in seen:
                    continue
                if _point_in_any_ring(lng, lat, rings):
                    seen.add(key)
                    label = road_name or highway or "道路节点"
                    nodes.append((round(lng, 6), round(lat, 6), label))
    return nodes


def _validate_and_inspect_geojson(item_key: str, text: str) -> tuple[dict[str, Any], int, str]:
    try:
        data = json.loads(text)
    except ValueError as exc:
        raise RegionIntakeError(f"GeoJSON 解析失败：{exc}", 422) from exc
    if not isinstance(data, dict):
        raise RegionIntakeError("GeoJSON 根节点必须是 JSON 对象", 422)

    if data.get("type") == "Feature":
        data = {"type": "FeatureCollection", "features": [data]}
    elif data.get("type") in ("Polygon", "MultiPolygon", "LineString", "MultiLineString", "Point"):
        data = {"type": "FeatureCollection", "features": [{"type": "Feature", "properties": {}, "geometry": data}]}

    if data.get("type") != "FeatureCollection" or not isinstance(data.get("features"), list):
        raise RegionIntakeError("文件必须是合法的 GeoJSON FeatureCollection", 422)

    features = data["features"]
    if len(features) == 0:
        raise RegionIntakeError("GeoJSON 不包含任何要素（features 为空）", 422)

    if item_key == "boundary":
        rings = _extract_polygon_rings(data)
        if not rings:
            raise RegionIntakeError("boundary.geojson 必须包含至少 1 个有效 Polygon / MultiPolygon 要素", 422)
        _, area_km2 = _rings_bbox_and_area_km2(rings)
        return data, len(features), f"已加载边界（{len(rings)} 个外环 · 约 {area_km2:.2f} km²）"

    if item_key == "roads":
        line_count = 0
        for feat in features:
            gtype = ((feat or {}).get("geometry") or {}).get("type")
            if gtype in ("LineString", "MultiLineString"):
                line_count += 1
        if line_count == 0:
            raise RegionIntakeError("roads.geojson 必须包含至少 1 条 LineString / MultiLineString 道路要素", 422)
        return data, line_count, f"已加载有向路网（{line_count} 条道路要素）"

    return data, len(features), f"已加载 {len(features)} 个地理要素"


def _validate_and_inspect_csv(item_key: str, text: str) -> tuple[int, str, int]:
    cleaned = text.lstrip("\ufeff")
    reader = csv.DictReader(io.StringIO(cleaned))
    headers = [h.strip() for h in (reader.fieldnames or []) if h and h.strip()]
    if not headers:
        raise RegionIntakeError("CSV 缺少表头行", 422)

    required_cols = {"id", "name", "lng", "lat", "coord_system"}
    if item_key == "pois":
        required_cols.add("category")
    missing_cols = sorted(required_cols - set(headers))
    if missing_cols:
        raise RegionIntakeError(f"CSV 缺少必填列：{', '.join(missing_cols)}", 422)

    rows = [row for row in reader if any(str(v or "").strip() for v in row.values())]
    if not rows:
        raise RegionIntakeError("CSV 不包含任何有效数据行", 422)

    missing_attr_rows = 0
    if item_key == "stations":
        for row in rows:
            dc = str(row.get("dc_guns") or "").strip()
            ac = str(row.get("ac_guns") or "").strip()
            if not dc and not ac:
                missing_attr_rows += 1
        summary = f"已加载 {len(rows)} 座充电站"
        if missing_attr_rows > 0:
            summary += f"（其中 {missing_attr_rows} 座缺少枪数，当前按规范保留为空 null）"
        return len(rows), summary, missing_attr_rows

    if item_key == "pois":
        valid_cat_rows = sum(
            1 for row in rows if str(row.get("category") or "").strip().lower() in VALID_POI_CATEGORIES
        )
        summary = f"已加载 {len(rows)} 条 POI（五类标准命中 {valid_cat_rows} 条）"
        return len(rows), summary, len(rows) - valid_cat_rows

    return len(rows), f"已加载 {len(rows)} 条记录", 0


def upload_item_file(
    draft_id: str,
    item_key: str,
    filename: str,
    content: str,
    source_url: str | None = None,
) -> dict[str, Any]:
    """接收并校验用户上传的单文件（CSV/GeoJSON/JSON），写入草稿目录并更新溯源。"""
    spec = INTAKE_ITEM_MAP.get(item_key)
    if not spec:
        raise RegionIntakeError(f"未知的资料项：{item_key}", 404)

    if not isinstance(content, str) or not content.strip():
        raise RegionIntakeError("上传文件内容不能为空", 422)
    if len(content) > MAX_UPLOAD_CHARS:
        raise RegionIntakeError("单文件大小超过 18 MB 限制，请先裁剪或压缩", 413)

    ext = Path(str(filename or "")).suffix.lower()
    if ext not in spec["accepted_exts"]:
        raise RegionIntakeError(
            f"{spec['label']} 仅支持 {', '.join(spec['accepted_exts'])} 格式，当前收到：{ext or '无扩展名'}",
            422,
        )

    d_dir, meta = _read_draft_meta(draft_id)
    cleaned_urls = [_validate_http_url(source_url)] if source_url and str(source_url).strip() else []

    if item_key == "region_meta":
        try:
            parsed_meta = json.loads(content)
        except ValueError as exc:
            raise RegionIntakeError(f"region.json 解析失败：{exc}", 422) from exc
        if not isinstance(parsed_meta, dict):
            raise RegionIntakeError("region.json 必须是 JSON 对象", 422)
        econ = parsed_meta.get("economics") if isinstance(parsed_meta.get("economics"), dict) else {}
        return save_region_meta(
            draft_id,
            {
                "region_id": parsed_meta.get("region_id") or meta["region_id"],
                "name": parsed_meta.get("name") or meta["name"],
                "city": parsed_meta.get("city") or meta["city"],
                "district": parsed_meta.get("district") or meta["district"],
                "ev_total_vehicles": parsed_meta.get("ev_total_vehicles"),
                "base_land_price_per_m2": econ.get("base_land_price_per_m2"),
                "electricity_price_yuan_kwh": econ.get("electricity_price_yuan_kwh"),
                "service_fee_yuan_kwh": econ.get("service_fee_yuan_kwh"),
                "description": parsed_meta.get("description"),
                "source_urls": cleaned_urls,
            },
        )

    # 若上传 pois/stations 时在 csv 与 geojson 间切换，清理另一种旧格式防止冲突
    target_filename = spec["filename"]
    if item_key in ("pois", "stations"):
        if ext in (".geojson", ".json"):
            target_filename = f"{item_key}.geojson"
            old_csv = d_dir / f"{item_key}.csv"
            if old_csv.is_file():
                old_csv.unlink()
        else:
            target_filename = f"{item_key}.csv"
            old_gj = d_dir / f"{item_key}.geojson"
            if old_gj.is_file():
                old_gj.unlink()

    status = "ready"
    if ext in (".geojson", ".json"):
        normalized_obj, count, summary = _validate_and_inspect_geojson(item_key, content)
        (d_dir / target_filename).write_text(
            json.dumps(normalized_obj, ensure_ascii=False),
            encoding="utf-8",
        )
    else:
        count, summary, missing_attr_rows = _validate_and_inspect_csv(item_key, content)
        if item_key == "stations" and missing_attr_rows > 0:
            status = "partial"
        (d_dir / target_filename).write_text(content.lstrip("\ufeff"), encoding="utf-8")

    meta["items"][item_key] = {
        **meta["items"][item_key],
        "status": status,
        "source_type": "official_web" if cleaned_urls else "user_upload",
        "filename": target_filename,
        "uploaded_filename": Path(filename).name[:120],
        "record_count": count,
        "summary": summary,
        "source_urls": cleaned_urls,
        "simulation_spec": None,
        "updated_at": _utc_now_iso(),
    }
    _sync_region_json_file(d_dir, meta)
    _write_draft_meta_and_provenance(d_dir, meta)
    return _decorate_draft_response(meta)


def skip_optional_item(draft_id: str, item_key: str) -> dict[str, Any]:
    """将可选增强图层显式标记为跳过降级（必填项不可跳过）。"""
    spec = INTAKE_ITEM_MAP.get(item_key)
    if not spec:
        raise RegionIntakeError(f"未知的资料项：{item_key}", 404)
    if spec["required"]:
        raise RegionIntakeError(f"{spec['label']} 属于必填资料，不能跳过；请手动上传或按规则模拟", 422)

    d_dir, meta = _read_draft_meta(draft_id)
    existing = d_dir / spec["filename"]
    if existing.is_file():
        existing.unlink()

    meta["items"][item_key] = {
        **meta["items"][item_key],
        "status": "skipped",
        "source_type": "skipped",
        "filename": None,
        "record_count": 0,
        "summary": "已选择跳过（系统将自动降级运行，不阻断导入）",
        "source_urls": [],
        "simulation_spec": None,
        "updated_at": _utc_now_iso(),
    }
    _sync_region_json_file(d_dir, meta)
    _write_draft_meta_and_provenance(d_dir, meta)
    return _decorate_draft_response(meta)


def _sample_points_in_boundary(
    rings: list[list[list[float]]],
    count: int,
    rng: random.Random,
    road_nodes: list[tuple[float, float, str]] | None = None,
    prefer_roads: bool = False,
) -> list[tuple[float, float, str]]:
    """在研究区边界多边形内确定性采样点位，可选贴近真实道路节点。"""
    (min_lng, min_lat, max_lng, max_lat), _ = _rings_bbox_and_area_km2(rings)
    sampled: list[tuple[float, float, str]] = []

    if road_nodes and prefer_roads:
        pool = list(road_nodes)
        rng.shuffle(pool)
        for lng, lat, label in pool[:count]:
            # 微小偏移避免多点完全重合
            jit_lng = round(lng + rng.uniform(-0.00035, 0.00035), 6)
            jit_lat = round(lat + rng.uniform(-0.00035, 0.00035), 6)
            if _point_in_any_ring(jit_lng, jit_lat, rings):
                sampled.append((jit_lng, jit_lat, label))
            else:
                sampled.append((lng, lat, label))

    attempts = 0
    max_attempts = max(4000, count * 60)
    while len(sampled) < count and attempts < max_attempts:
        attempts += 1
        lng = round(rng.uniform(min_lng, max_lng), 6)
        lat = round(rng.uniform(min_lat, max_lat), 6)
        if _point_in_any_ring(lng, lat, rings):
            sampled.append((lng, lat, "边界内采样点"))

    # 极端细长边界兜底：取环上顶点微向中心内缩
    if len(sampled) < count:
        center_lng = (min_lng + max_lng) * 0.5
        center_lat = (min_lat + max_lat) * 0.5
        while len(sampled) < count:
            sampled.append((round(center_lng, 6), round(center_lat, 6), "边界中心兜底点"))
    return sampled[:count]


def _load_draft_boundary_rings(d_dir: Path) -> list[list[list[float]]]:
    boundary_path = d_dir / "boundary.geojson"
    if not boundary_path.is_file():
        raise RegionIntakeError("请先提供研究区边界（boundary.geojson），才能在真实区域内生成空间模拟数据", 422)
    try:
        boundary_obj = json.loads(boundary_path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        raise RegionIntakeError(f"读取边界文件失败：{exc}", 500) from exc
    rings = _extract_polygon_rings(boundary_obj)
    if not rings:
        raise RegionIntakeError("boundary.geojson 缺少有效多边形，无法采样模拟数据", 422)
    return rings


def _load_optional_draft_roads(d_dir: Path) -> dict[str, Any] | None:
    roads_path = d_dir / "roads.geojson"
    if not roads_path.is_file():
        return None
    try:
        obj = json.loads(roads_path.read_text(encoding="utf-8"))
        return obj if isinstance(obj, dict) else None
    except (OSError, ValueError):
        return None


def simulate_item(draft_id: str, item_key: str, params: dict[str, Any]) -> dict[str, Any]:
    """按用户显式配置的参数与固定种子生成透明模拟资料（强制标记 is_simulated = true）。"""
    spec = INTAKE_ITEM_MAP.get(item_key)
    if not spec:
        raise RegionIntakeError(f"未知的资料项：{item_key}", 404)
    if not spec["simulatable"]:
        raise RegionIntakeError(
            f"{spec['label']} 属于空间拓扑根基或可选实测轮廓，不支持盲目随机模拟；请手动上传或通过官方 GIS 通道获取",
            422,
        )

    d_dir, meta = _read_draft_meta(draft_id)
    seed_raw = params.get("seed")
    try:
        seed = int(seed_raw) if seed_raw is not None and str(seed_raw).strip() != "" else 20261216
    except (TypeError, ValueError):
        seed = 20261216
    rng = random.Random(f"{meta['region_id']}:{item_key}:{seed}")
    user_note = str(params.get("user_requirement") or "").strip()[:240]

    if item_key == "region_meta":
        mode = str(params.get("mode") or "city_ratio").strip()
        if mode == "city_ratio":
            city_ev = validate_meta_number("city_ev_total", params.get("city_ev_total"), 120000)
            ratio = validate_meta_number("district_share_ratio", params.get("district_share_ratio"), 0.12)
            ev_est = round(city_ev * ratio, 1)
            formula = f"市级 EV 总量 {city_ev:g} × 本区占比 {ratio * 100:.1f}% = {ev_est:g} 辆"
        elif mode == "poi_rate":
            ev_per_1000 = validate_meta_number("ev_per_1000_residents", params.get("ev_per_1000_residents"), 38)
            est_pop_wan = validate_meta_number("estimated_population_wan", params.get("estimated_population_wan"), 25)
            ev_est = round(est_pop_wan * 10 * ev_per_1000, 1)
            formula = f"估算人口 {est_pop_wan:g} 万 × 千人保有率 {ev_per_1000:g} 辆/千人 = {ev_est:g} 辆"
        else:
            raise RegionIntakeError("不支持的研究区模拟方式", 422)
        if not math.isfinite(ev_est) or ev_est <= 0:
            raise RegionIntakeError("估算保有量必须大于 0", 422)
        land_price = validate_meta_number("base_land_price_per_m2", params.get("base_land_price_per_m2"), 1800)
        elec_price = validate_meta_number("electricity_price_yuan_kwh", params.get("electricity_price_yuan_kwh"), 0.68)
        service_fee = validate_meta_number("service_fee_yuan_kwh", params.get("service_fee_yuan_kwh"), 0.42)

        meta["region_meta_values"] = {
            "ev_total_vehicles": ev_est,
            "base_land_price_per_m2": round(land_price, 2),
            "electricity_price_yuan_kwh": round(elec_price, 4),
            "service_fee_yuan_kwh": round(service_fee, 4),
            "description": f"{meta['city']} {meta['district']}（含规则估算元信息）",
        }
        sim_spec = {
            "mode": mode,
            "seed": seed,
            "formula": formula,
            "base_land_price_per_m2": round(land_price, 2),
            "electricity_price_yuan_kwh": round(elec_price, 4),
            "service_fee_yuan_kwh": round(service_fee, 4),
            "user_requirement": user_note or None,
        }
        meta["items"]["region_meta"] = {
            **meta["items"]["region_meta"],
            "status": "simulated",
            "source_type": "simulated",
            "filename": "region.json",
            "evidence": [],
            "manual_values": {},
            "record_count": 1,
            "summary": f"模拟估算：{formula} · 地价 {land_price:g} 元/㎡",
            "source_urls": [],
            "simulation_spec": sim_spec,
            "updated_at": _utc_now_iso(),
        }
        _sync_region_json_file(d_dir, meta)
        _write_draft_meta_and_provenance(d_dir, meta)
        return _decorate_draft_response(meta)

    rings = _load_draft_boundary_rings(d_dir)
    roads_geojson = _load_optional_draft_roads(d_dir)
    road_nodes = _extract_road_vertices_in_boundary(roads_geojson, rings)

    if item_key == "pois":
        profile = str(params.get("profile") or "balanced").strip()
        weights = _POI_PROFILE_WEIGHTS.get(profile, _POI_PROFILE_WEIGHTS["balanced"])
        try:
            count = int(params.get("count") or 160)
        except (TypeError, ValueError) as exc:
            raise RegionIntakeError("模拟 POI 数量必须是整数", 422) from exc
        count = max(20, min(1000, count))

        points = _sample_points_in_boundary(rings, count, rng, road_nodes=road_nodes, prefer_roads=True)
        categories_list: list[str] = []
        for cat, weight in weights.items():
            categories_list.extend([cat] * max(1, round(count * weight)))
        while len(categories_list) < count:
            categories_list.append("residential")
        categories_list = categories_list[:count]
        rng.shuffle(categories_list)

        cat_zh = {
            "residential": "模拟居住小区",
            "work": "模拟办公园区",
            "commercial": "模拟商业网点",
            "leisure": "模拟休闲公园",
            "public_service": "模拟公共设施",
        }
        buf = io.StringIO()
        writer = csv.writer(buf, lineterminator="\n")
        writer.writerow(["id", "name", "category", "lng", "lat", "coord_system", "address", "source", "is_simulated", "notes"])
        for idx, ((lng, lat, road_label), cat) in enumerate(zip(points, categories_list), start=1):
            writer.writerow([
                f"sim-poi-{idx:04d}",
                f"{meta['name']}{cat_zh[cat]}{idx:02d}",
                cat,
                f"{lng:.6f}",
                f"{lat:.6f}",
                "WGS84",
                f"{meta['district']} {road_label}周边",
                f"simulated:{profile}",
                "true",
                user_note or f"按 {profile} 片区画像模拟生成（seed={seed}）",
            ])

        old_gj = d_dir / "pois.geojson"
        if old_gj.is_file():
            old_gj.unlink()
        (d_dir / "pois.csv").write_text(buf.getvalue(), encoding="utf-8")

        meta["items"]["pois"] = {
            **meta["items"]["pois"],
            "status": "simulated",
            "source_type": "simulated",
            "filename": "pois.csv",
            "record_count": count,
            "summary": f"已按「{profile}」片区画像模拟生成 {count} 条五类 POI（is_simulated=true）",
            "source_urls": [],
            "simulation_spec": {
                "profile": profile,
                "count": count,
                "seed": seed,
                "used_road_nodes": len(road_nodes) > 0,
                "user_requirement": user_note or None,
            },
            "updated_at": _utc_now_iso(),
        }
        _sync_region_json_file(d_dir, meta)
        _write_draft_meta_and_provenance(d_dir, meta)
        return _decorate_draft_response(meta)

    if item_key == "stations":
        mode = str(params.get("mode") or "generate_from_scratch").strip()
        tier = str(params.get("tier") or "baseline").strip()
        defaults = _STATION_TIER_DEFAULTS.get(tier, _STATION_TIER_DEFAULTS["baseline"])

        if mode == "fill_missing_fields":
            stations_csv = d_dir / "stations.csv"
            if not stations_csv.is_file():
                raise RegionIntakeError("当前尚无已上传的 stations.csv，请先上传或选择「从零生成模拟充电站」", 422)
            raw_text = stations_csv.read_text(encoding="utf-8").lstrip("\ufeff")
            reader = csv.DictReader(io.StringIO(raw_text))
            fieldnames = list(reader.fieldnames or [])
            extra_cols = [
                "dc_guns", "dc_gun_rated_kw", "ac_guns", "ac_gun_rated_kw",
                "opening_hours", "daily_open_hours", "elec_fee_flat_cny_kwh",
                "service_fee_cny_kwh", "is_simulated", "notes",
            ]
            for col in extra_cols:
                if col not in fieldnames:
                    fieldnames.append(col)

            rows = list(reader)
            filled_count = 0
            for row in rows:
                touched = False
                if not str(row.get("dc_guns") or "").strip() and not str(row.get("ac_guns") or "").strip():
                    row["dc_guns"] = str(defaults["dc_guns"])
                    row["dc_gun_rated_kw"] = str(defaults["dc_kw"])
                    row["ac_guns"] = str(defaults["ac_guns"])
                    row["ac_gun_rated_kw"] = str(defaults["ac_kw"])
                    touched = True
                if not str(row.get("opening_hours") or "").strip():
                    row["opening_hours"] = defaults["opening_hours"]
                    row["daily_open_hours"] = str(defaults["daily_open_hours"])
                    touched = True
                if not str(row.get("elec_fee_flat_cny_kwh") or "").strip():
                    row["elec_fee_flat_cny_kwh"] = str(defaults["elec_fee"])
                    row["service_fee_cny_kwh"] = str(defaults["service_fee"])
                    touched = True
                if touched:
                    filled_count += 1
                    row["is_simulated"] = "true"
                    prev_note = str(row.get("notes") or "").strip()
                    tag = f"按 {tier} 档位补全缺失属性"
                    row["notes"] = f"{prev_note}；{tag}" if prev_note else tag

            out_buf = io.StringIO()
            writer = csv.DictWriter(out_buf, fieldnames=fieldnames, lineterminator="\n")
            writer.writeheader()
            writer.writerows(rows)
            stations_csv.write_text(out_buf.getvalue(), encoding="utf-8")

            meta["items"]["stations"] = {
                **meta["items"]["stations"],
                "status": "simulated" if filled_count > 0 else "ready",
                "source_type": "simulated" if filled_count > 0 else meta["items"]["stations"].get("source_type", "user_upload"),
                "filename": "stations.csv",
                "record_count": len(rows),
                "summary": f"保留既有 {len(rows)} 座站位，按「{tier}」档位补全了 {filled_count} 座缺失属性站点",
                "simulation_spec": {
                    "mode": "fill_missing_fields",
                    "tier": tier,
                    "filled_count": filled_count,
                    "seed": seed,
                    "user_requirement": user_note or None,
                },
                "updated_at": _utc_now_iso(),
            }
            _sync_region_json_file(d_dir, meta)
            _write_draft_meta_and_provenance(d_dir, meta)
            return _decorate_draft_response(meta)

        # mode == generate_from_scratch
        try:
            station_count = int(params.get("station_count") or 12)
        except (TypeError, ValueError) as exc:
            raise RegionIntakeError("模拟充电站数量必须是整数", 422) from exc
        station_count = max(3, min(120, station_count))
        dc_guns_avg = max(2, min(40, int(params.get("dc_guns_avg") or defaults["dc_guns"])))
        ac_guns_avg = max(0, min(20, int(params.get("ac_guns_avg") if params.get("ac_guns_avg") is not None else defaults["ac_guns"])))
        strategy = str(params.get("strategy") or "road_arterial").strip()

        points = _sample_points_in_boundary(
            rings,
            station_count,
            rng,
            road_nodes=road_nodes,
            prefer_roads=(strategy != "uniform"),
        )
        buf = io.StringIO()
        writer = csv.writer(buf, lineterminator="\n")
        writer.writerow([
            "id", "name", "address", "lng", "lat", "coord_system", "operator",
            "public_access", "dc_guns", "dc_gun_rated_kw", "ac_guns", "ac_gun_rated_kw",
            "opening_hours", "daily_open_hours", "elec_fee_flat_cny_kwh",
            "service_fee_cny_kwh", "is_simulated", "notes",
        ])
        for idx, (lng, lat, road_label) in enumerate(points, start=1):
            dc_n = max(2, dc_guns_avg + rng.choice([-2, 0, 0, 2, 4]))
            ac_n = max(0, ac_guns_avg + rng.choice([-2, 0, 2])) if ac_guns_avg > 0 else 0
            writer.writerow([
                f"sim-sta-{idx:03d}",
                f"{meta['name']}示范充电站{idx:02d}",
                f"{meta['district']} {road_label}附近",
                f"{lng:.6f}",
                f"{lat:.6f}",
                "WGS84",
                "模拟示范运营商",
                "true",
                dc_n,
                defaults["dc_kw"],
                ac_n,
                defaults["ac_kw"] if ac_n > 0 else "",
                defaults["opening_hours"],
                defaults["daily_open_hours"],
                defaults["elec_fee"],
                defaults["service_fee"],
                "true",
                user_note or f"按 {strategy}/{tier} 策略沿边界内路网模拟生成（seed={seed}）",
            ])

        old_gj = d_dir / "stations.geojson"
        if old_gj.is_file():
            old_gj.unlink()
        (d_dir / "stations.csv").write_text(buf.getvalue(), encoding="utf-8")

        meta["items"]["stations"] = {
            **meta["items"]["stations"],
            "status": "simulated",
            "source_type": "simulated",
            "filename": "stations.csv",
            "record_count": station_count,
            "summary": f"已按「{strategy} · {tier}」规则模拟生成 {station_count} 座既有充电站（is_simulated=true）",
            "source_urls": [],
            "simulation_spec": {
                "mode": "generate_from_scratch",
                "strategy": strategy,
                "tier": tier,
                "station_count": station_count,
                "dc_guns_avg": dc_guns_avg,
                "ac_guns_avg": ac_guns_avg,
                "seed": seed,
                "used_road_nodes": len(road_nodes) > 0,
                "user_requirement": user_note or None,
            },
            "updated_at": _utc_now_iso(),
        }
        _sync_region_json_file(d_dir, meta)
        _write_draft_meta_and_provenance(d_dir, meta)
        return _decorate_draft_response(meta)

    if item_key == "substations":
        try:
            sub_count = int(params.get("count") or 3)
        except (TypeError, ValueError) as exc:
            raise RegionIntakeError("模拟变电站数量必须是整数", 422) from exc
        sub_count = max(1, min(12, sub_count))
        points = _sample_points_in_boundary(rings, sub_count, rng, road_nodes=road_nodes, prefer_roads=True)
        fc = {
            "type": "FeatureCollection",
            "features": [
                {
                    "type": "Feature",
                    "properties": {
                        "id": f"sim-sub-{idx:02d}",
                        "name": f"{meta['name']} 110kV 参考变电站{idx:02d}（模拟）",
                        "voltage": "110kV",
                        "is_simulated": True,
                        "notes": user_note or f"按边界参考生成（seed={seed}）",
                    },
                    "geometry": {"type": "Point", "coordinates": [lng, lat]},
                }
                for idx, (lng, lat, _) in enumerate(points, start=1)
            ],
        }
        (d_dir / "substations_points.geojson").write_text(
            json.dumps(fc, ensure_ascii=False, indent=2),
            encoding="utf-8",
        )
        meta["items"]["substations"] = {
            **meta["items"]["substations"],
            "status": "simulated",
            "source_type": "simulated",
            "filename": "substations_points.geojson",
            "record_count": sub_count,
            "summary": f"已模拟生成 {sub_count} 座参考变电站（is_simulated=true）",
            "source_urls": [],
            "simulation_spec": {"count": sub_count, "seed": seed, "user_requirement": user_note or None},
            "updated_at": _utc_now_iso(),
        }
        _sync_region_json_file(d_dir, meta)
        _write_draft_meta_and_provenance(d_dir, meta)
        return _decorate_draft_response(meta)

    raise RegionIntakeError(f"暂不支持对 {item_key} 执行自动模拟", 422)


def validate_draft(draft_id: str) -> dict[str, Any]:
    """调用既有 scripts/data/validate-region.mjs --json 对草稿目录执行完整导入前体检。"""
    d_dir, meta = _read_draft_meta(draft_id)
    _sync_region_json_file(d_dir, meta)

    script_path = PROJECT_ROOT / "scripts" / "data" / "validate-region.mjs"
    env = {**os.environ, "CHARGELINK_ASSET_ROOT": str(asset_root())}
    try:
        proc = subprocess.run(
            ["node", str(script_path), "--input-dir", str(d_dir), "--json"],
            cwd=str(PROJECT_ROOT),
            env=env,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=60,
            check=False,
        )
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise RegionIntakeError(f"调用区域体检脚本失败：{exc}", 500) from exc

    stdout = (proc.stdout or "").strip()
    report: dict[str, Any] | None = None
    if stdout:
        try:
            report = json.loads(stdout)
        except ValueError:
            report = None

    if report is None:
        raise RegionIntakeError(
            f"体检脚本返回非 JSON 输出（exit={proc.returncode}）：{(proc.stderr or stdout)[:300]}",
            500,
        )

    meta["validation_report"] = report
    if report.get("ok"):
        meta["status"] = "validated"
    _write_draft_meta_and_provenance(d_dir, meta)
    return {
        "ok": bool(report.get("ok")),
        "report": report,
        "draft": _decorate_draft_response(meta),
    }


_publish_lock = Lock()


def _publish_region(stage: Path, output_dir: str, meta: dict, version: str, draft_dir: Path):
    """ETL 在临时资产根目录内注册；所有成果就绪后才原子切换正式清单。"""
    region_id = meta["region_id"]
    staged = json.loads((stage / REGIONS_MANIFEST_REL_PATH).read_text(encoding="utf-8"))
    entry = staged["regions"][region_id]
    entry["asset_version"] = version
    entry["provenance_summary"] = {
        key: {field: item.get(field) for field in ("status", "source_type", "record_count")}
        for key, item in meta["items"].items()
    }
    shutil.copy2(draft_dir / "provenance.json", stage / output_dir / "provenance.json")
    manifest_path = _safe_under_asset_root(REGIONS_MANIFEST_REL_PATH)
    manifest_path.parent.mkdir(parents=True, exist_ok=True)
    with _publish_lock:
        manifest = staged
        if manifest_path.exists():
            manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        if not isinstance(manifest, dict) or not isinstance(manifest.get("regions", {}), dict):
            raise ValueError("地区清单格式无效，已停止发布")
        manifest.setdefault("regions", {})[region_id] = entry
        pending = stage / "published.json"
        pending.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
        target = _safe_under_asset_root(output_dir)
        target.parent.mkdir(parents=True, exist_ok=True)
        (stage / output_dir).rename(target)
        try:
            pending.replace(manifest_path)
        except OSError as exc:
            try:
                target.rename(stage / output_dir)
            except OSError as rollback:
                exc.add_note(f"未发布目录需人工检查：{target}，{rollback}")
            raise
    # 资产版本切换后立即清空路网矩阵/等时圈/全时段后端内存缓存，避免命中旧版数据
    clear_station_travel_cache()


def build_draft_region(draft_id: str, sync_postgis: bool = False) -> dict[str, Any]:
    """执行正式多城市 ETL 构建（import-region.mjs），生成 8 情景资产并注册到 regions.json。"""
    d_dir, meta = _read_draft_meta(draft_id)
    _sync_region_json_file(d_dir, meta)
    _write_draft_meta_and_provenance(d_dir, meta)

    if not meta.get("can_build"):
        missing = [
            spec["label"]
            for spec in INTAKE_ITEM_SPECS
            if spec["required"] and (meta["items"].get(spec["key"]) or {}).get("status") not in ("ready", "simulated", "partial")
        ]
        raise RegionIntakeError(
            f"尚有必填资料未满足，无法构建：{('、'.join(missing))}",
            422,
        )

    validation = validate_draft(draft_id)
    if not validation["ok"]:
        errs = validation["report"].get("errors") or []
        raise RegionIntakeError(
            f"导入前体检未通过：{errs[0] if errs else '请检查体检报告错误项'}",
            422,
        )

    # 重新读取更新后的元数据
    d_dir, meta = _read_draft_meta(draft_id)
    if meta["region_id"] == DEFAULT_REGION_ID:
        raise RegionIntakeError("不能覆盖内置魏都区基线，请使用其他地区编号", 422)
    version = uuid4().hex
    output_rel_dir = f"99_新数据待整理/{meta['region_id']}_{version}"
    script_path = PROJECT_ROOT / "scripts" / "data" / "import-region.mjs"
    env = {**os.environ, "CHARGELINK_ASSET_ROOT": str(asset_root())}
    try:
        with TemporaryDirectory(dir=d_dir, prefix="etl-") as temp:
            proc = subprocess.run(
                ["node", str(script_path), "--input-dir", str(d_dir), "--output-dir", output_rel_dir],
                cwd=str(PROJECT_ROOT), env={**env, "CHARGELINK_ASSET_ROOT": temp},
                capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=240, check=False,
            )
            if proc.returncode != 0:
                raise RegionIntakeError(f"研究区构建失败：{(proc.stderr or proc.stdout or '未知构建错误')[-300:]}", 422)
            _publish_region(Path(temp), output_rel_dir, meta, version, d_dir)
    except (OSError, subprocess.TimeoutExpired, KeyError, ValueError, RegionIntakeError) as exc:
        meta["status"] = "failed"
        meta["build_result"] = {"ok": False, "error": str(exc), "finished_at": _utc_now_iso()}
        _write_draft_meta_and_provenance(d_dir, meta)
        if isinstance(exc, RegionIntakeError):
            raise
        raise RegionIntakeError(f"构建或发布地区失败：{exc}", 500) from exc

    postgis_note: str | None = None
    if sync_postgis:
        try:
            pg_proc = subprocess.run(
                [sys.executable, "-m", "backend.import_stations", "--region", meta["region_id"]],
                cwd=str(PROJECT_ROOT),
                env=env,
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=60,
                check=False,
            )
            if pg_proc.returncode == 0:
                postgis_note = "PostGIS 空间站表已同步"
            else:
                postgis_note = f"PostGIS 同步跳过（{(pg_proc.stderr or pg_proc.stdout).strip()[:120]}）"
        except (OSError, subprocess.TimeoutExpired) as exc:
            postgis_note = f"PostGIS 同步跳过（{exc}）"

    meta["status"] = "built"
    meta["build_result"] = {
        "ok": True,
        "region_id": meta["region_id"],
        "output_rel_dir": output_rel_dir,
        "is_simulated": meta.get("is_simulated", False),
        "postgis_note": postgis_note,
        "asset_version": version,
        "log_tail": (proc.stdout or "").strip()[-1200:],
        "finished_at": _utc_now_iso(),
    }
    _write_draft_meta_and_provenance(d_dir, meta)
    return {
        "ok": True,
        "region_id": meta["region_id"],
        "output_rel_dir": output_rel_dir,
        "is_simulated": meta.get("is_simulated", False),
        "postgis_note": postgis_note,
        "draft": _decorate_draft_response(meta),
    }


def get_template_file(item_key: str) -> tuple[str, str, str]:
    """返回标准下载模板的 (filename, media_type, content)。"""
    if item_key == "region_meta":
        content = json.dumps(
            {
                "region_id": "demo_district",
                "name": "示例示范区",
                "city": "示例市",
                "district": "示例区",
                "ev_total_vehicles": 15000,
                "is_simulated": False,
                "description": "标准多城市研究区元信息模板",
                "economics": {
                    "base_land_price_per_m2": 1800,
                    "electricity_price_yuan_kwh": 0.68,
                    "service_fee_yuan_kwh": 0.42,
                },
            },
            ensure_ascii=False,
            indent=2,
        )
        return "region.json", "application/json; charset=utf-8", content

    if item_key == "boundary":
        content = json.dumps(
            {
                "type": "FeatureCollection",
                "features": [
                    {
                        "type": "Feature",
                        "properties": {"region_id": "demo_district", "name": "示例示范区"},
                        "geometry": {
                            "type": "Polygon",
                            "coordinates": [[
                                [113.800, 34.770],
                                [113.830, 34.770],
                                [113.830, 34.795],
                                [113.800, 34.795],
                                [113.800, 34.770],
                            ]],
                        },
                    }
                ],
            },
            ensure_ascii=False,
            indent=2,
        )
        return "boundary.geojson", "application/geo+json; charset=utf-8", content

    if item_key == "roads":
        content = json.dumps(
            {
                "type": "FeatureCollection",
                "features": [
                    {
                        "type": "Feature",
                        "properties": {"osmId": 1001, "name": "示范主干道", "highway": "primary", "oneway": "no", "lanes": 4},
                        "geometry": {
                            "type": "LineString",
                            "coordinates": [[113.795, 34.782], [113.815, 34.782], [113.835, 34.782]],
                        },
                    },
                    {
                        "type": "Feature",
                        "properties": {"osmId": 1002, "name": "示范南北大道", "highway": "secondary", "oneway": "no", "lanes": 4},
                        "geometry": {
                            "type": "LineString",
                            "coordinates": [[113.815, 34.765], [113.815, 34.782], [113.815, 34.800]],
                        },
                    },
                ],
            },
            ensure_ascii=False,
            indent=2,
        )
        return "roads.geojson", "application/geo+json; charset=utf-8", content

    if item_key == "pois":
        content = (
            "id,name,category,lng,lat,coord_system,address,source,is_simulated,notes\n"
            "poi-001,示范花园小区,residential,113.812000,34.784000,WGS84,示范路18号,template,false,居住类样例\n"
            "poi-002,示范科技大厦,work,113.818000,34.783000,WGS84,示范大道66号,template,false,工作类样例\n"
            "poi-003,示范万达广场,commercial,113.815500,34.781500,WGS84,中心广场1号,template,false,商业类样例\n"
            "poi-004,示范中心公园,leisure,113.810500,34.779000,WGS84,公园北路,template,false,休闲类样例\n"
            "poi-005,示范人民医院,public_service,113.821000,34.785000,WGS84,健康路10号,template,false,公服类样例\n"
        )
        return "pois.csv", "text/csv; charset=utf-8", content

    if item_key == "stations":
        content = (
            "id,name,address,lng,lat,coord_system,operator,public_access,dc_guns,dc_gun_rated_kw,ac_guns,ac_gun_rated_kw,opening_hours,daily_open_hours,elec_fee_flat_cny_kwh,service_fee_cny_kwh,is_simulated,notes\n"
            "sta-001,示范中心超充站,示范主干道与南北大道口,113.815200,34.782100,WGS84,特来电,true,12,120,4,7,00:00-24:00,24,0.68,0.42,false,完整字段样例\n"
            "sta-002,示范社区充电站,示范路18号东门,113.812400,34.784100,WGS84,国家电网,true,,,,,,,,false,未知数值必须留空严禁填0\n"
        )
        return "stations.csv", "text/csv; charset=utf-8", content

    if item_key in ("buildings", "water", "siting_context", "substations"):
        content = json.dumps({"type": "FeatureCollection", "features": []}, ensure_ascii=False, indent=2)
        return INTAKE_ITEM_MAP[item_key]["filename"], "application/geo+json; charset=utf-8", content

    raise RegionIntakeError(f"未找到模板：{item_key}", 404)
