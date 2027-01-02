"""需求覆盖率计算、最大覆盖贪心选址与实时选址评估路由。"""
import math
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Query
from fastapi.responses import JSONResponse, Response
from pydantic import BaseModel, ConfigDict, Field, field_validator

from backend.planning.coverage import GridCoverageInput, calculate_demand_coverage
from backend.paths import SCENARIO_KEYS, load_regions_registry
from backend.planning.site_eval import (
    SiteEvaluationError,
    SiteEvaluationUnavailableError,
    evaluate_all_period_baseline,
    evaluate_district_buildable,
    evaluate_site_point,
    evaluate_station_rings,
    evaluate_station_travel,
)
from backend.planning.siting import (
    SitingCandidateInput,
    SitingConstraints,
    SitingGridInput,
    compare_greedy_and_exact_siting,
    solve_greedy_max_coverage,
)

router = APIRouter(tags=["siting"])


class GridCoverageItem(BaseModel):
    """POST /api/coverage 请求体中的单个网格项。"""

    model_config = ConfigDict(allow_inf_nan=False)

    grid_id: str = Field(min_length=1, description="网格编号，如 G1、H150")
    demand: float | None = Field(default=None, ge=0, allow_inf_nan=False, description="需求指数；缺失传 null，不能为负")
    travel_minutes: float | None = Field(default=None, ge=0, allow_inf_nan=False, description="到最近站耗时（分钟）；不可达传 null")


class CoverageRequest(BaseModel):
    """POST /api/coverage 请求体模型。"""

    model_config = ConfigDict(allow_inf_nan=False)

    threshold_minutes: float = Field(default=10.0, gt=0, allow_inf_nan=False, description="覆盖判定车程阈值（分钟），默认 10")
    grids: list[GridCoverageItem] = Field(description="待统计覆盖率的网格列表")


class CoverageResponse(BaseModel):
    """POST /api/coverage 响应体模型。"""

    threshold_minutes: float
    total_valid_demand: float
    covered_demand: float
    uncovered_demand: float
    coverage_rate: float | None
    covered_grid_ids: list[str]
    uncovered_grid_ids: list[str]
    unreachable_grid_ids: list[str]
    missing_demand_grid_ids: list[str]


@router.post("/api/coverage", response_model=CoverageResponse)
def compute_coverage(payload: CoverageRequest) -> CoverageResponse:
    """按给定阈值统计有效需求覆盖率与未覆盖缺口。"""
    grid_inputs = [
        GridCoverageInput(
            grid_id=item.grid_id,
            demand=item.demand,
            travel_minutes=item.travel_minutes,
        )
        for item in payload.grids
    ]
    result = calculate_demand_coverage(
        grids=grid_inputs,
        threshold_minutes=payload.threshold_minutes,
    )
    return CoverageResponse(**result)


class SitingGridItem(BaseModel):
    """POST /api/siting/greedy 请求体中的单个网格基线项。"""

    model_config = ConfigDict(allow_inf_nan=False)

    grid_id: str = Field(min_length=1, description="网格编号，如 G1、H150")
    demand: float | None = Field(default=None, ge=0, allow_inf_nan=False, description="网格估算充电需求（辆/时段）；缺失传 null，不能为负")
    baseline_travel_minutes: float | None = Field(
        default=None, ge=0, allow_inf_nan=False, description="既有充电站到该网格的最短耗时（分钟）；不可达传 null"
    )
    reachable_reliability_by_station: dict[
        Annotated[str, Field(min_length=1)], Annotated[float, Field(strict=True, ge=0.2, le=1)]
    ] = Field(default_factory=dict, description="阈值内全部既有站的长期可靠度，未达折减门槛取 1")
    baseline_satisfaction: float | None = Field(
        default=None, ge=0, le=1, allow_inf_nan=False, description="E2SFCA 既有供给保障率 Sat_i ∈ [0, 1]（capacity_gap 模式）"
    )
    is_blind: bool | None = Field(
        default=None, description="10 分钟内是否无可达在服站（capacity_gap 模式用于拆分纯盲区与能力缺口）"
    )
    dc_gap: float | None = Field(
        default=None, ge=0, allow_inf_nan=False, description="快充 DC 通道缺口（辆/时段，capacity_gap 双通道匹配可选）"
    )
    ac_gap: float | None = Field(
        default=None, ge=0, allow_inf_nan=False, description="慢充 AC 通道缺口（辆/时段，capacity_gap 双通道匹配可选）"
    )
    dc_is_blind: bool | None = Field(
        default=None, description="快充 DC 通道在 10 分钟内是否无可达在服站（用于快慢充双通道盲区归因）"
    )
    ac_is_blind: bool | None = Field(
        default=None, description="慢充 AC 通道在 10 分钟内是否无可达在服站（用于快慢充双通道盲区归因）"
    )


class SitingCandidateItem(BaseModel):
    """POST /api/siting/greedy 与 /optimize 请求体中的单个候选点及其到各网格耗时和工程资源属性。"""

    model_config = ConfigDict(allow_inf_nan=False)

    candidate_id: str = Field(min_length=1, description="候选点编号，如 C1、A")
    travel_minutes_by_grid: dict[str, float | None] = Field(
        default_factory=dict,
        description="该候选点到各网格的耗时（分钟）；不可达可传 null 或省略",
    )
    capex_wan: float | None = Field(default=None, ge=0, allow_inf_nan=False, description="单站估算总投资（万元）")
    transformer_load_kva: float | None = Field(default=None, ge=0, allow_inf_nan=False, description="单站配变负荷（kVA）")
    transformer_capacity_kva: float | None = Field(default=None, ge=0, allow_inf_nan=False, description="可用配变容量上限（kVA）")
    estimated_queue_minutes: float | None = Field(default=None, ge=0, allow_inf_nan=False, description="单站估算高峰排队时长（分钟）")
    service_capacity_vehicles: float | None = Field(
        default=None, ge=0, allow_inf_nan=False, description="拟建单站有效服务能力 S_c（辆/时段，capacity_gap 模式可选）"
    )
    dc_service_capacity_vehicles: float | None = Field(
        default=None, ge=0, allow_inf_nan=False, description="拟建单站快充 DC 有效服务能力（辆/时段，双通道匹配可选）"
    )
    ac_service_capacity_vehicles: float | None = Field(
        default=None, ge=0, allow_inf_nan=False, description="拟建单站慢充 AC 有效服务能力（辆/时段，双通道匹配可选）"
    )

    @field_validator("travel_minutes_by_grid")
    @classmethod
    def validate_non_negative_minutes(
        cls, value: dict[str, float | None]
    ) -> dict[str, float | None]:
        for grid_id, minutes in value.items():
            if minutes is not None and (not math.isfinite(minutes) or minutes < 0):
                raise ValueError(f"到网格 {grid_id} 的耗时必须为非负有限数值")
        return value


class GreedySitingRequest(BaseModel):
    """POST /api/siting/greedy 请求体模型。"""

    model_config = ConfigDict(allow_inf_nan=False)

    mode: Literal["geometry_reliability", "capacity_gap"] = Field(
        default="geometry_reliability",
        description="选址缺口口径：geometry_reliability（仅车程与可靠度对照）或 capacity_gap（E2SFCA 供需能力缺口）",
    )
    threshold_minutes: float = Field(default=10.0, gt=0, allow_inf_nan=False, description="覆盖判定车程阈值（分钟），默认 10")
    max_stations: int = Field(default=5, ge=1, le=20, description="最多新增站数（1..20），默认 5")
    grids: list[SitingGridItem] = Field(description="需求网格及既有覆盖基线")
    candidates: list[SitingCandidateItem] = Field(description="候选建站点集合")

    @field_validator("grids")
    @classmethod
    def validate_unique_grids(cls, value: list[SitingGridItem]) -> list[SitingGridItem]:
        seen: set[str] = set()
        for item in value:
            if item.grid_id in seen:
                raise ValueError(f"网格编号重复：{item.grid_id}")
            seen.add(item.grid_id)
        return value

    @field_validator("candidates")
    @classmethod
    def validate_unique_candidates(cls, value: list[SitingCandidateItem]) -> list[SitingCandidateItem]:
        seen: set[str] = set()
        for item in value:
            if item.candidate_id in seen:
                raise ValueError(f"候选点编号重复：{item.candidate_id}")
            seen.add(item.candidate_id)
        return value


class CoverageGain(BaseModel):
    """新增覆盖由纯盲区补足、能力缺口缓解和长期低可靠站替代组成。"""

    blind_gain: float
    capacity_gap_gain: float = 0.0
    replacement_gain: float


class CandidateRoundScore(CoverageGain):
    """单轮中单个剩余候选点的边际贡献明细。"""

    candidate_id: str
    marginal_gain: float
    newly_covered_grid_ids: list[str]


class GreedyRoundDetail(CoverageGain):
    """贪心算法单轮选点结果。"""

    round: int
    selected_candidate_id: str
    marginal_gain: float
    newly_covered_grid_ids: list[str]
    cumulative_covered_demand: float
    cumulative_coverage_rate: float | None
    remaining_uncovered_demand: float
    candidate_scores: list[CandidateRoundScore]


class GreedySitingResponse(CoverageGain):
    """POST /api/siting/greedy 响应体模型。"""

    mode: str = "geometry_reliability"
    method: str
    channel_matched: bool = False
    dc_gain: float = 0.0
    ac_gain: float = 0.0
    threshold_minutes: float
    max_stations: int
    total_valid_demand: float
    baseline_covered_demand: float
    baseline_coverage_rate: float | None
    final_covered_demand: float
    final_coverage_rate: float | None
    added_covered_demand: float
    remaining_uncovered_demand: float
    selected_candidate_ids: list[str]
    stop_reason: str
    rounds: list[GreedyRoundDetail]
    remaining_uncovered_grid_ids: list[str]
    missing_demand_grid_ids: list[str]


_CAPACITY_FIELDS = ("service_capacity_vehicles", "dc_service_capacity_vehicles", "ac_service_capacity_vehicles")


def _candidate_has_explicit_capacity_field(item: SitingCandidateItem) -> bool:
    return any(field in item.model_fields_set for field in _CAPACITY_FIELDS)


@router.post("/api/siting/greedy", response_model=GreedySitingResponse)
def compute_greedy_siting(payload: GreedySitingRequest) -> GreedySitingResponse:
    """执行最大覆盖贪心近似选址，计算过程委托给纯算法模块 backend/siting.py。"""
    grid_inputs = [
        SitingGridInput(**item.model_dump())
        for item in payload.grids
    ]
    candidate_inputs = [
        SitingCandidateInput(
            candidate_id=item.candidate_id,
            travel_minutes_by_grid=item.travel_minutes_by_grid,
            service_capacity_vehicles=item.service_capacity_vehicles,
            dc_service_capacity_vehicles=item.dc_service_capacity_vehicles,
            ac_service_capacity_vehicles=item.ac_service_capacity_vehicles,
            capacity_field_provided=_candidate_has_explicit_capacity_field(item),
        )
        for item in payload.candidates
    ]
    result = solve_greedy_max_coverage(
        grids=grid_inputs,
        candidates=candidate_inputs,
        max_stations=payload.max_stations,
        threshold_minutes=payload.threshold_minutes,
        mode=payload.mode,
    )
    return GreedySitingResponse(**result)


class SitingConstraintsInput(BaseModel):
    """带工程硬约束的选址约束参数。"""

    model_config = ConfigDict(allow_inf_nan=False)

    max_budget_wan: float | None = Field(default=None, ge=0, allow_inf_nan=False, description="总建设预算上限（万元）")
    max_total_transformer_kva: float | None = Field(default=None, ge=0, allow_inf_nan=False, description="总配变负荷上限（kVA）")
    max_queue_minutes: float | None = Field(default=None, ge=0, allow_inf_nan=False, description="单站高峰排队上限（分钟）")


class OptimizeSitingRequest(GreedySitingRequest):
    """POST /api/siting/optimize 请求体：带预算/配变/排队约束、精确最优对照与全时段基线模式标记。"""

    constraints: SitingConstraintsInput = Field(default_factory=SitingConstraintsInput)
    include_exact_comparison: bool = Field(default=True, description="是否同步运行分支定界全局精确求解对照")
    baseline_mode: Literal["single_scenario", "all_period_per_scenario", "all_period_pre_aggregate"] = Field(
        default="single_scenario",
        description="选址基线模式：single_scenario（单时段）或 all_period_per_scenario（全 8 情景路径 B 真源）",
    )


class RejectedCandidateDetail(BaseModel):
    candidate_id: str
    reasons: list[str]


class ResourceUsageSummary(BaseModel):
    station_count: int
    total_capex_wan: float | None
    max_budget_wan: float | None
    total_transformer_kva: float | None
    max_total_transformer_kva: float | None
    max_station_queue_minutes: float | None
    max_queue_minutes: float | None


class ConstrainedGreedyResponse(GreedySitingResponse):
    rejected_candidates: list[RejectedCandidateDetail]
    resource_usage: ResourceUsageSummary


class ExactSitingResponse(CoverageGain):
    mode: str = "geometry_reliability"
    method: str
    optimal: bool
    nodes_explored: int
    solver_ms: float
    threshold_minutes: float
    max_stations: int
    total_valid_demand: float
    baseline_covered_demand: float
    baseline_coverage_rate: float | None
    final_covered_demand: float
    final_coverage_rate: float | None
    added_covered_demand: float
    remaining_uncovered_demand: float
    selected_candidate_ids: list[str]
    newly_covered_grid_ids: list[str]
    remaining_uncovered_grid_ids: list[str]
    missing_demand_grid_ids: list[str]
    rejected_candidates: list[RejectedCandidateDetail]
    resource_usage: ResourceUsageSummary


class SitingComparisonSummary(BaseModel):
    is_greedy_optimal: bool
    optimality_gap_demand: float
    optimality_gap_rate_pct: float
    optimality_gap_pct: float
    exact_proven_optimal: bool
    solver_ms: float


class OptimizeSitingResponse(BaseModel):
    """POST /api/siting/optimize 响应体模型。"""

    baseline_mode: str = "single_scenario"
    greedy: ConstrainedGreedyResponse
    exact: ExactSitingResponse | None
    comparison: SitingComparisonSummary | None
    rejected_candidates: list[RejectedCandidateDetail]


@router.post("/api/siting/optimize", response_model=OptimizeSitingResponse)
def compute_constrained_optimize_siting(payload: OptimizeSitingRequest) -> OptimizeSitingResponse:
    """在预算、配变容量与排队上限约束下执行贪心求解，并对照零依赖分支定界全局最优。"""
    grid_inputs = [
        SitingGridInput(**item.model_dump())
        for item in payload.grids
    ]
    candidate_inputs = [
        SitingCandidateInput(
            **item.model_dump(),
            capacity_field_provided=_candidate_has_explicit_capacity_field(item),
        )
        for item in payload.candidates
    ]
    constraints = SitingConstraints(**payload.constraints.model_dump())
    result = compare_greedy_and_exact_siting(
        grids=grid_inputs,
        candidates=candidate_inputs,
        max_stations=payload.max_stations,
        threshold_minutes=payload.threshold_minutes,
        constraints=constraints,
        include_exact_comparison=payload.include_exact_comparison,
        mode=payload.mode,
    )
    return OptimizeSitingResponse(baseline_mode=payload.baseline_mode, **result)


def _parse_bool_flag(raw: str | None, default: bool) -> bool:
    if raw is None:
        return default
    cleaned = raw.strip().lower()
    if cleaned in ("1", "true"):
        return True
    if cleaned in ("0", "false"):
        return False
    return default


@router.get("/api/site-selection/all-period-baseline")
def get_all_period_baseline(
    region: str | None = Query(default=None, description="研究区 ID"),
    stat: Literal["weighted_mean", "p90", "max"] = Query(default="weighted_mean", description="聚合统计口径"),
    weight_profile: Literal["standard", "peak"] = Query(default="standard", description="情景权重配置（默认 standard：工作日 5/28、周末 2/28）"),
    p_threshold: float = Query(default=0.10, ge=0.0, le=1.0, allow_inf_nan=False, description="高峰最大相对遗憾阈值 p"),
) -> JSONResponse:
    """一次性返回 8 情景预聚合双口径基线（路径 B 默认真源 + 路径 A 琴生/VSS 对照），杜绝前端并发拉 8 次路网矩阵。"""
    default_region, registry = load_regions_registry()
    region_id = (region or "").strip() or default_region
    if region_id not in registry:
        return JSONResponse(status_code=400, content={"error": "研究区未登记"})
    region_meta = registry.get(region_id) or {}
    asset_version = str(region_meta.get("asset_version") or "baseline")
    try:
        data = evaluate_all_period_baseline(
            region=region_id,
            asset_version=asset_version,
            stat=stat,
            weight_profile=weight_profile,
            p_threshold=p_threshold,
        )
        return JSONResponse(content=data)
    except SiteEvaluationUnavailableError as exc:
        return JSONResponse(status_code=503, content={"error": str(exc)})
    except SiteEvaluationError as exc:
        return JSONResponse(status_code=400, content={"error": str(exc)})


@router.get("/api/site-selection/station-travel")
def get_station_travel(
    scenario: str = Query(default="weekday_morning", description="选址情景键"),
    region: str | None = Query(default=None, description="研究区 ID"),
) -> JSONResponse:
    """计算网格到各营业站的有向路网车程，供选址比较同一阈值内的可靠备用站。"""
    if scenario not in SCENARIO_KEYS:
        return JSONResponse(status_code=400, content={"error": "选址情景无效"})
    default_region, registry = load_regions_registry()
    region_id = (region or "").strip() or default_region
    if region_id not in registry:
        return JSONResponse(status_code=400, content={"error": "研究区未登记"})
    asset_version = str((registry.get(region_id) or {}).get("asset_version") or "baseline")
    try:
        return JSONResponse(content=evaluate_station_travel(scenario, region_id, asset_version=asset_version))
    except SiteEvaluationUnavailableError as exc:
        return JSONResponse(status_code=503, content={"error": str(exc)})
    except SiteEvaluationError as exc:
        return JSONResponse(status_code=400, content={"error": str(exc)})


@router.get("/api/service/station-rings")
def get_service_station_rings(
    station_id: str = Query(min_length=1, description="目标充电站 ID"),
    scenario: str = Query(default="weekday_morning", description="情景键"),
    region: str | None = Query(default=None, description="研究区 ID"),
) -> JSONResponse:
    """返回单站 3 / 6 / 9 分钟有向路网等时圈与圈内站点精确车程，供服务分析阶段排队对比使用。"""
    if scenario not in SCENARIO_KEYS:
        return JSONResponse(status_code=400, content={"error": "情景键无效"})
    default_region, registry = load_regions_registry()
    region_id = (region or "").strip() or default_region
    if region_id not in registry:
        return JSONResponse(status_code=400, content={"error": "研究区未登记"})
    asset_version = str((registry.get(region_id) or {}).get("asset_version") or "baseline")
    try:
        return JSONResponse(content=evaluate_station_rings(station_id.strip(), scenario, region_id, asset_version=asset_version))
    except SiteEvaluationUnavailableError as exc:
        return JSONResponse(status_code=503, content={"error": str(exc)})
    except SiteEvaluationError as exc:
        return JSONResponse(status_code=400, content={"error": str(exc)})


@router.get("/api/site-selection/evaluate-point")
def evaluate_site_selection_point(
    lng: float = Query(ge=-180, le=180, allow_inf_nan=False, description="点击位置经度（WGS84）"),
    lat: float = Query(ge=-90, le=90, allow_inf_nan=False, description="点击位置纬度（WGS84）"),
    region: str | None = Query(default=None, description="研究区 ID"),
    scenario: str = Query(default="weekday_morning", description="情景键"),
    radiusM: float | None = Query(default=None, gt=0, allow_inf_nan=False, description="搜索半径（米）"),
    roadCorridorM: float | None = Query(default=None, gt=0, allow_inf_nan=False, description="道路接入走廊（米）"),
    stationClearanceM: float | None = Query(default=None, ge=0, allow_inf_nan=False, description="既有站避让半径（米）"),
    maxLandPricePerM2: float | None = Query(default=None, gt=0, allow_inf_nan=False, description="最高参考地价（元/㎡）"),
    excludeBuildings: str | None = Query(default=None),
    onlyFitArea: str | None = Query(default=None),
    requireParkingOnly: str | None = Query(default=None),
    avoidCongestedRoads: str | None = Query(default=None),
    pinExact: str | None = Query(default=None),
    tier: str | None = Query(default=None),
    gunCount: int | None = Query(default=None, ge=1),
    gunPowerKw: float | None = Query(default=None, gt=0, allow_inf_nan=False),
) -> Response:
    """实时评估选址缓冲范围与精确落点可建性。"""
    station_config = None
    if tier is not None or gunCount is not None or gunPowerKw is not None:
        station_config = {
            **({"tier": tier} if tier is not None else {}),
            **({"gunCount": gunCount} if gunCount is not None else {}),
            **({"gunPowerKw": gunPowerKw} if gunPowerKw is not None else {}),
        }

    eval_params: dict[str, Any] = {
        "lng": lng,
        "lat": lat,
        "scenarioKey": scenario or "weekday_morning",
        "excludeBuildings": _parse_bool_flag(excludeBuildings, True),
        "onlyFitArea": _parse_bool_flag(onlyFitArea, True),
        "requireParkingOnly": _parse_bool_flag(requireParkingOnly, False),
        "avoidCongestedRoads": _parse_bool_flag(avoidCongestedRoads, False),
        "pinExact": _parse_bool_flag(pinExact, False),
    }
    if radiusM is not None:
        eval_params["radiusM"] = radiusM
    if roadCorridorM is not None:
        eval_params["roadCorridorM"] = roadCorridorM
    if stationClearanceM is not None:
        eval_params["stationClearanceM"] = stationClearanceM
    if maxLandPricePerM2 is not None:
        eval_params["maxLandPricePerM2"] = maxLandPricePerM2
    if station_config is not None:
        eval_params["stationConfig"] = station_config
    if region is not None and region.strip():
        eval_params["region"] = region.strip()

    try:
        result = evaluate_site_point(eval_params)
        return JSONResponse(status_code=200, content=result)
    except SiteEvaluationUnavailableError as exc:
        return JSONResponse(status_code=503, content={"error": str(exc)})
    except SiteEvaluationError as exc:
        return JSONResponse(status_code=400, content={"error": str(exc)})


@router.get("/api/site-selection/buildable-overview")
def get_site_selection_buildable_overview(
    region: str | None = Query(default=None, description="研究区 ID"),
    scenario: str = Query(default="weekday_morning", description="情景键"),
    stationClearanceM: float | None = Query(default=None, ge=0, allow_inf_nan=False, description="既有站避让半径（米）"),
    roadCorridorM: float | None = Query(default=None, gt=0, allow_inf_nan=False, description="道路走廊半径（米）"),
    stationTier: str = Query(default="standard", description="站型等级"),
    excludeBuildings: bool = Query(default=True, description="是否扣除建筑与水体"),
    avoidCongestedRoads: bool = Query(default=False, description="是否避开拥堵路段"),
) -> JSONResponse:
    """返回指定研究区满足当前空间约束的可建设区域光滑轮廓 GeoJSON。"""
    eval_params: dict[str, Any] = {
        "scenario": scenario,
        "stationTier": stationTier,
        "excludeBuildings": excludeBuildings,
        "avoidCongestedRoads": avoidCongestedRoads,
    }
    if region is not None and region.strip():
        eval_params["region"] = region.strip()
    if stationClearanceM is not None:
        eval_params["stationClearanceM"] = stationClearanceM
    if roadCorridorM is not None:
        eval_params["roadCorridorM"] = roadCorridorM

    try:
        result = evaluate_district_buildable(eval_params)
        return JSONResponse(status_code=200, content=result)
    except SiteEvaluationUnavailableError as exc:
        return JSONResponse(status_code=503, content={"error": str(exc)})
    except SiteEvaluationError as exc:
        return JSONResponse(status_code=400, content={"error": str(exc)})
