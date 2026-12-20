"""选址方案 PostgreSQL 持久化 CRUD 路由（写接口受登录门禁保护）。"""
from typing import Any

from fastapi import APIRouter, Depends, Path, Query
from fastapi.responses import JSONResponse, Response
from pydantic import BaseModel, ConfigDict, Field, field_validator

from backend.db import get_db_connection
from backend.paths import DEFAULT_REGION_ID, is_valid_region_id
from backend.plans import create_plan, delete_plan, get_plan, list_plans, update_plan
from backend.routers.auth import require_auth, require_roles

router = APIRouter(tags=["plans"])


def _normalize_region_id(value: str) -> str:
    """研究区 ID 统一去空白并校验字符范围，避免把非法字符串写进方案表。"""
    cleaned = value.strip()
    if not is_valid_region_id(cleaned):
        raise ValueError("研究区 ID 只能包含小写字母、数字、下划线或短横线")
    return cleaned


class PlanCreateRequest(BaseModel):
    """POST /api/plans 请求体：校验要存入 PostgreSQL 的选址方案信息。"""

    model_config = ConfigDict(allow_inf_nan=False)

    region: str = Field(default=DEFAULT_REGION_ID, min_length=1, max_length=50, description="所属研究区 ID，如 weidu")
    name: str = Field(min_length=1, max_length=100, description="方案名称，如：工作日夜间3站补盲方案")
    scenario: str = Field(default="weekday_night", min_length=1, max_length=50, description="所属情景键")
    threshold_minutes: float = Field(default=10.0, gt=0, allow_inf_nan=False, description="车程阈值（分钟），默认 10")
    max_stations: int = Field(default=5, ge=1, le=20, description="预算最多新增站数（1..20）")
    selected_candidate_ids: list[str] = Field(default_factory=list, description="选中的候选点编号列表")
    coverage_rate: float | None = Field(default=None, ge=0, le=1, allow_inf_nan=False, description="最终需求覆盖率（0..1）；未计算传 null")
    note: str = Field(default="", max_length=500, description="人工备注")
    snapshot: dict[str, Any] = Field(default_factory=dict, description="方案地图快照（自定义站点坐标、站型配置等）")

    @field_validator("name", "scenario")
    @classmethod
    def strip_required_text(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("方案名称与情景键不能为空白")
        return cleaned

    @field_validator("region")
    @classmethod
    def validate_region(cls, value: str) -> str:
        return _normalize_region_id(value)


class PlanResponse(BaseModel):
    """单条选址方案的返回结构（含数据库自动生成的 id 与创建时间）。"""

    id: int
    region: str
    name: str
    scenario: str
    threshold_minutes: float
    max_stations: int
    selected_candidate_ids: list[str]
    coverage_rate: float | None
    note: str
    snapshot: dict[str, Any] = Field(default_factory=dict)
    created_at: str


class PlanListResponse(BaseModel):
    """方案列表返回结构：含当前页数据、满足筛选条件的真实总数与分页参数。"""

    items: list[PlanResponse]
    total: int
    limit: int
    offset: int


class PlanUpdateRequest(BaseModel):
    """PATCH /api/plans/{plan_id} 局部更新请求体：所有字段均可选，只更新实际传入的字段。"""

    model_config = ConfigDict(allow_inf_nan=False)

    region: str | None = Field(default=None, min_length=1, max_length=50, description="新研究区 ID")
    name: str | None = Field(default=None, min_length=1, max_length=100, description="新方案名称")
    scenario: str | None = Field(default=None, min_length=1, max_length=50, description="新情景键")
    threshold_minutes: float | None = Field(default=None, gt=0, allow_inf_nan=False, description="新车程阈值（分钟）")
    max_stations: int | None = Field(default=None, ge=1, le=20, description="新预算站数（1..20）")
    selected_candidate_ids: list[str] | None = Field(default=None, description="新选中的候选点列表")
    coverage_rate: float | None = Field(default=None, ge=0, le=1, allow_inf_nan=False, description="新覆盖率（0..1）；传 null 可清空")
    note: str | None = Field(default=None, max_length=500, description="新备注")
    snapshot: dict[str, Any] | None = Field(default=None, description="新地图快照")

    @field_validator("name", "scenario")
    @classmethod
    def strip_optional_text(cls, value: str | None) -> str | None:
        if value is None:
            return None
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("方案名称与情景键不能为空白")
        return cleaned

    @field_validator("region")
    @classmethod
    def validate_optional_region(cls, value: str | None) -> str | None:
        if value is None:
            return None
        return _normalize_region_id(value)


class PlanDeleteResponse(BaseModel):
    """删除方案成功时的返回结构。"""

    deleted: bool
    id: int


@router.post("/api/plans", response_model=PlanResponse, status_code=201)
def create_siting_plan(
    payload: PlanCreateRequest,
    _session: dict = Depends(require_roles("admin", "planner")),
) -> PlanResponse:
    """保存一条新的选址方案到 PostgreSQL（受登录门禁保护），创建成功返回 HTTP 201 Created。"""
    with get_db_connection() as conn:
        saved = create_plan(
            conn,
            region=payload.region,
            name=payload.name.strip(),
            scenario=payload.scenario.strip(),
            threshold_minutes=payload.threshold_minutes,
            max_stations=payload.max_stations,
            selected_candidate_ids=payload.selected_candidate_ids,
            coverage_rate=payload.coverage_rate,
            note=payload.note.strip(),
            snapshot=payload.snapshot,
        )
    return PlanResponse(**saved)


@router.get("/api/plans", response_model=PlanListResponse)
def read_siting_plans(
    region: str | None = Query(default=None, description="按研究区精确筛选，如 weidu"),
    scenario: str | None = Query(default=None, description="按情景精确筛选，如 weekday_night"),
    keyword: str | None = Query(default=None, description="按方案名称或备注模糊搜索"),
    limit: int = Query(default=20, ge=1, le=100, description="每页最多返回条数（1..100）"),
    offset: int = Query(default=0, ge=0, description="跳过前面多少条记录，用于分页"),
) -> PlanListResponse:
    """按研究区、情景与关键词分页查询已保存的选址方案（按创建时间倒序）。"""
    with get_db_connection() as conn:
        items, total = list_plans(
            conn,
            region=region,
            scenario=scenario,
            keyword=keyword,
            limit=limit,
            offset=offset,
        )
    return PlanListResponse(
        items=[PlanResponse(**item) for item in items],
        total=total,
        limit=limit,
        offset=offset,
    )


@router.get("/api/plans/{plan_id}", response_model=PlanResponse)
def read_siting_plan_detail(plan_id: int = Path(ge=1, le=2147483647)) -> Response | PlanResponse:
    """按路径参数 plan_id 查询单条方案详情；不存在时返回 HTTP 404。"""
    with get_db_connection() as conn:
        found = get_plan(conn, plan_id)
    if found is None:
        return JSONResponse(status_code=404, content={"error": f"未找到选址方案：{plan_id}"})
    return PlanResponse(**found)


@router.patch("/api/plans/{plan_id}", response_model=PlanResponse)
def patch_siting_plan(
    plan_id: int = Path(ge=1, le=2147483647),
    payload: PlanUpdateRequest = ...,
    _session: dict = Depends(require_roles("admin", "planner")),
) -> Response | PlanResponse:
    """局部更新单条方案（PATCH，受登录门禁保护）：仅修改请求体中显式传入的字段。"""
    updates = payload.model_dump(exclude_unset=True)
    for non_null_field in ("region", "name", "scenario", "threshold_minutes", "max_stations", "selected_candidate_ids", "note"):
        if non_null_field in updates and updates[non_null_field] is None:
            return JSONResponse(
                status_code=422,
                content={"error": f"字段 {non_null_field} 不能为空值 null"},
            )
    for text_field in ("region", "name", "scenario", "note"):
        if text_field in updates and isinstance(updates[text_field], str):
            updates[text_field] = updates[text_field].strip()

    with get_db_connection() as conn:
        updated = update_plan(conn, plan_id, updates)
    if updated is None:
        return JSONResponse(status_code=404, content={"error": f"未找到选址方案：{plan_id}"})
    return PlanResponse(**updated)


@router.delete("/api/plans/{plan_id}", response_model=PlanDeleteResponse)
def remove_siting_plan(
    plan_id: int = Path(ge=1, le=2147483647),
    _session: dict = Depends(require_roles("admin", "planner")),
) -> Response | PlanDeleteResponse:
    """按路径参数 plan_id 删除单条方案（受登录门禁保护）；记录不存在时返回 HTTP 404。"""
    with get_db_connection() as conn:
        deleted = delete_plan(conn, plan_id)
    if not deleted:
        return JSONResponse(status_code=404, content={"error": f"未找到选址方案：{plan_id}"})
    return PlanDeleteResponse(deleted=True, id=plan_id)
