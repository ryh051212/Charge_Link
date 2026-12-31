"""新地区资料导入、渠道配置、透明模拟补齐与一键 ETL 构建接口路由（闭环 A）。"""
from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, Response
from pydantic import BaseModel, Field

from backend.routers.auth import require_auth
from backend.regions.region_ai_intake import (
    extract_region_meta_from_web,
    list_managed_regions_with_provenance,
    parse_simulation_requirement,
    prepare_replace_draft_from_region,
)
from backend.regions.region_collectors import (
    collect_draft_official_gis,
    geocode_region_query,
)
from backend.regions.region_intake import (
    INTAKE_ITEM_SPECS,
    build_draft_region,
    create_draft,
    delete_draft,
    get_draft,
    get_template_file,
    list_drafts,
    load_source_profile,
    save_region_meta,
    save_source_profile,
    simulate_item,
    skip_optional_item,
    upload_item_file,
    validate_draft,
)

router = APIRouter(prefix="/api/region-intake", tags=["region-intake"])


class SourceProfilePayload(BaseModel):
    official_domains: list[str] | None = None
    channels: list[dict[str, Any]] | None = None
    custom_sources: list[dict[str, Any]] | None = None


class CreateDraftPayload(BaseModel):
    region_query: str = Field(..., min_length=1, max_length=120)
    region_id: str | None = Field(default=None, max_length=64)
    name: str | None = Field(default=None, max_length=80)
    city: str | None = Field(default=None, max_length=60)
    district: str | None = Field(default=None, max_length=60)


class RegionMetaPayload(BaseModel):
    region_id: str | None = Field(default=None, max_length=64)
    name: str | None = Field(default=None, max_length=80)
    city: str | None = Field(default=None, max_length=60)
    district: str | None = Field(default=None, max_length=60)
    ev_total_vehicles: float | None = None
    base_land_price_per_m2: float | None = None
    electricity_price_yuan_kwh: float | None = None
    service_fee_yuan_kwh: float | None = None
    description: str | None = Field(default=None, max_length=240)
    source_urls: list[str] = Field(default_factory=list)
    evidence_id: str | None = Field(default=None, pattern=r"^[a-f0-9]{32}$")


class UploadItemPayload(BaseModel):
    filename: str = Field(..., min_length=1, max_length=180)
    content: str = Field(..., min_length=1)
    source_url: str | None = Field(default=None, max_length=500)


class SimulateItemPayload(BaseModel):
    mode: str | None = None
    tier: str | None = None
    profile: str | None = None
    strategy: str | None = None
    count: int | None = None
    station_count: int | None = None
    dc_guns_avg: int | None = None
    ac_guns_avg: int | None = None
    city_ev_total: float | None = None
    district_share_ratio: float | None = None
    ev_per_1000_residents: float | None = None
    estimated_population_wan: float | None = None
    base_land_price_per_m2: float | None = None
    electricity_price_yuan_kwh: float | None = None
    service_fee_yuan_kwh: float | None = None
    seed: int | None = None
    user_requirement: str | None = Field(default=None, max_length=240)


class BuildDraftPayload(BaseModel):
    sync_postgis: bool = False


class CollectGisPayload(BaseModel):
    items: list[str] | None = None
    overwrite: bool = False


class AiExtractMetaPayload(BaseModel):
    urls: list[str] = Field(default_factory=list)
    allow_custom_unlisted: bool = False


class AiParseSimPayload(BaseModel):
    requirement: str = Field(..., min_length=1, max_length=300)


@router.get("/geocode")
def api_geocode_region(
    query: str,
    _user: dict[str, Any] = Depends(require_auth),
) -> dict[str, Any]:
    """解析地区名称的 WGS84 中心点，供前端「地图手绘边界」快速定位目标区域。"""
    return geocode_region_query(query)


@router.get("/specs")
def api_get_intake_specs(_user: dict[str, Any] = Depends(require_auth)) -> dict[str, Any]:
    """返回 9 项标准资料项定义与官方推荐获取入口。"""
    return {"items": list(INTAKE_ITEM_SPECS)}


@router.get("/source-profile")
def api_get_source_profile(_user: dict[str, Any] = Depends(require_auth)) -> dict[str, Any]:
    """读取官方域名白名单、渠道优先级、自定义网站及本地密钥就绪状态（绝不返回明文 Key）。"""
    return load_source_profile()


@router.put("/source-profile")
def api_save_source_profile(
    body: SourceProfilePayload,
    _user: dict[str, Any] = Depends(require_auth),
) -> dict[str, Any]:
    """持久化用户自定义的官方域名白名单、渠道开关与自定义来源网址。"""
    return save_source_profile(body.model_dump(exclude_none=True))


@router.get("/templates/{item_key}")
def api_download_template(
    item_key: str,
    _user: dict[str, Any] = Depends(require_auth),
) -> Response:
    """下载标准多城市资料模板（CSV / GeoJSON / region.json）。"""
    filename, media_type, content = get_template_file(item_key)
    return Response(
        content=content,
        media_type=media_type,
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


@router.get("/drafts")
def api_list_drafts(_user: dict[str, Any] = Depends(require_auth)) -> dict[str, Any]:
    """列出全部地区导入草稿（按最近更新时间倒序）。"""
    return {"drafts": list_drafts()}


@router.post("/drafts", status_code=201)
def api_create_draft(
    body: CreateDraftPayload,
    _user: dict[str, Any] = Depends(require_auth),
) -> dict[str, Any]:
    """输入目标地区名创建新的导入草稿会话。"""
    return create_draft(body.model_dump())


@router.get("/drafts/{draft_id}")
def api_get_draft(
    draft_id: str,
    _user: dict[str, Any] = Depends(require_auth),
) -> dict[str, Any]:
    """获取单个导入草稿的 9 项资料状态、溯源清单与最近体检结果。"""
    return get_draft(draft_id)


@router.delete("/drafts/{draft_id}")
def api_delete_draft(
    draft_id: str,
    _user: dict[str, Any] = Depends(require_auth),
) -> dict[str, Any]:
    """删除未需要保留的地区导入草稿目录。"""
    return delete_draft(draft_id)


@router.put("/drafts/{draft_id}/region-meta")
def api_save_region_meta(
    draft_id: str,
    body: RegionMetaPayload,
    _user: dict[str, Any] = Depends(require_auth),
) -> dict[str, Any]:
    """保存或更新研究区元信息与经济参数（EV 保有量、地价、电价）。"""
    return save_region_meta(draft_id, body.model_dump())


@router.post("/drafts/{draft_id}/items/{item_key}/upload")
def api_upload_item(
    draft_id: str,
    item_key: str,
    body: UploadItemPayload,
    _user: dict[str, Any] = Depends(require_auth),
) -> dict[str, Any]:
    """手动上传并校验单项资料文件（CSV / GeoJSON / JSON）。"""
    return upload_item_file(
        draft_id,
        item_key,
        filename=body.filename,
        content=body.content,
        source_url=body.source_url,
    )


@router.post("/drafts/{draft_id}/items/{item_key}/simulate")
def api_simulate_item(
    draft_id: str,
    item_key: str,
    body: SimulateItemPayload,
    _user: dict[str, Any] = Depends(require_auth),
) -> dict[str, Any]:
    """按用户确认的参数与固定种子执行透明规则模拟补齐（强制打标 is_simulated=true）。"""
    return simulate_item(draft_id, item_key, body.model_dump(exclude_none=True))


@router.post("/drafts/{draft_id}/items/{item_key}/skip")
def api_skip_item(
    draft_id: str,
    item_key: str,
    _user: dict[str, Any] = Depends(require_auth),
) -> dict[str, Any]:
    """显式跳过某项可选增强图层以优雅降级运行。"""
    return skip_optional_item(draft_id, item_key)


@router.post("/drafts/{draft_id}/collect")
def api_collect_draft_gis(
    draft_id: str,
    body: CollectGisPayload | None = None,
    _user: dict[str, Any] = Depends(require_auth),
) -> dict[str, Any]:
    """按用户渠道配置顺序自动从 DataV / 高德 Web API / 本地省域 SHP / OSM Overpass 拉取空间资料。"""
    items = body.items if body else None
    overwrite = bool(body.overwrite) if body else False
    return collect_draft_official_gis(draft_id, items=items, overwrite=overwrite)


@router.post("/drafts/{draft_id}/ai-extract-meta")
def api_ai_extract_region_meta(
    draft_id: str,
    body: AiExtractMetaPayload,
    _user: dict[str, Any] = Depends(require_auth),
) -> dict[str, Any]:
    """合规抓取官方白名单/自定义网页，由 AI 抽取带原文摘录与 URL 核验的元信息指标。"""
    return extract_region_meta_from_web(
        draft_id,
        urls=body.urls,
        allow_custom_unlisted=body.allow_custom_unlisted,
    )


@router.post("/drafts/{draft_id}/items/{item_key}/ai-parse-sim")
def api_ai_parse_simulation(
    draft_id: str,
    item_key: str,
    body: AiParseSimPayload,
    _user: dict[str, Any] = Depends(require_auth),
) -> dict[str, Any]:
    """将用户自然语言模拟需求转为可审计的结构化参数，供前端回填确认后执行。"""
    return parse_simulation_requirement(draft_id, item_key, body.requirement)


@router.get("/managed-regions")
def api_list_managed_regions(_user: dict[str, Any] = Depends(require_auth)) -> dict[str, Any]:
    """列出已注册研究区及其资料来源构成（实测 vs 模拟），用于单文件渐进替换。"""
    return {"regions": list_managed_regions_with_provenance()}


@router.post("/managed-regions/{region_id}/prepare-replace", status_code=201)
def api_prepare_replace_region(
    region_id: str,
    _user: dict[str, Any] = Depends(require_auth),
) -> dict[str, Any]:
    """从已有研究区派生替换草稿，复制现有文件以支持单独替换模拟项后一键重算 ETL。"""
    return prepare_replace_draft_from_region(region_id)


@router.post("/drafts/{draft_id}/validate")
def api_validate_draft(
    draft_id: str,
    _user: dict[str, Any] = Depends(require_auth),
) -> dict[str, Any]:
    """调用 scripts/data/validate-region.mjs 对草稿执行导入前深度体检。"""
    return validate_draft(draft_id)


@router.post("/drafts/{draft_id}/build")
def api_build_draft(
    draft_id: str,
    body: BuildDraftPayload | None = None,
    _user: dict[str, Any] = Depends(require_auth),
) -> dict[str, Any]:
    """校验并执行多城市 ETL 构建，生成 8 情景全模块资产并注册到 regions.json。"""
    sync_pg = bool(body.sync_postgis) if body else False
    return build_draft_region(draft_id, sync_postgis=sync_pg)
