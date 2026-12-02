"""需求覆盖率计算、最大覆盖贪心选址与实时选址评估路由。"""
from typing import Any

from fastapi import APIRouter, Query
from fastapi.responses import JSONResponse, Response
from pydantic import BaseModel, Field, field_validator

from backend.coverage import GridCoverageInput, calculate_demand_coverage
from backend.site_eval import (
    SiteEvaluationError,
    evaluate_district_buildable,
    evaluate_site_point,
)
from backend.siting import (
    SitingCandidateInput,
    SitingGridInput,
    solve_greedy_max_coverage,
)

router = APIRouter(tags=["siting"])


class GridCoverageItem(BaseModel):
    """POST /api/coverage 请求体中的单个网格项。"""

    grid_id: str = Field(min_length=1, description="网格编号，如 G1、H150")
    demand: float | None = Field(default=None, ge=0, description="需求指数；缺失传 null，不能为负")
    travel_minutes: float | None = Field(default=None, ge=0, description="到最近站耗时（分钟）；不可达传 null")


class CoverageRequest(BaseModel):
    """POST /api/coverage 请求体模型。"""

    threshold_minutes: float = Field(default=10.0, gt=0, description="覆盖判定车程阈值（分钟），默认 10")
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

    grid_id: str = Field(min_length=1, description="网格编号，如 G1、H150")
    demand: float | None = Field(default=None, ge=0, description="需求指数；缺失传 null，不能为负")
    baseline_travel_minutes: float | None = Field(
        default=None, ge=0, description="既有充电站到该网格的最短耗时（分钟）；不可达传 null"
    )


class SitingCandidateItem(BaseModel):
    """POST /api/siting/greedy 请求体中的单个候选点及其到各网格耗时。"""

    candidate_id: str = Field(min_length=1, description="候选点编号，如 C1、A")
    travel_minutes_by_grid: dict[str, float | None] = Field(
        default_factory=dict,
        description="该候选点到各网格的耗时（分钟）；不可达可传 null 或省略",
    )

    @field_validator("travel_minutes_by_grid")
    @classmethod
    def validate_non_negative_minutes(
        cls, value: dict[str, float | None]
    ) -> dict[str, float | None]:
        for grid_id, minutes in value.items():
            if minutes is not None and minutes < 0:
                raise ValueError(f"到网格 {grid_id} 的耗时不能为负数")
        return value


class GreedySitingRequest(BaseModel):
    """POST /api/siting/greedy 请求体模型。"""

    threshold_minutes: float = Field(default=10.0, gt=0, description="覆盖判定车程阈值（分钟），默认 10")
    max_stations: int = Field(default=5, ge=1, le=20, description="最多新增站数（1..20），默认 5")
    grids: list[SitingGridItem] = Field(description="需求网格及既有覆盖基线")
    candidates: list[SitingCandidateItem] = Field(description="候选建站点集合")


class CandidateRoundScore(BaseModel):
    """单轮中单个剩余候选点的边际贡献明细。"""

    candidate_id: str
    marginal_gain: float
    newly_covered_grid_ids: list[str]


class GreedyRoundDetail(BaseModel):
    """贪心算法单轮选点结果。"""

    round: int
    selected_candidate_id: str
    marginal_gain: float
    newly_covered_grid_ids: list[str]
    cumulative_covered_demand: float
    cumulative_coverage_rate: float | None
    remaining_uncovered_demand: float
    candidate_scores: list[CandidateRoundScore]


class GreedySitingResponse(BaseModel):
    """POST /api/siting/greedy 响应体模型。"""

    method: str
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


@router.post("/api/siting/greedy", response_model=GreedySitingResponse)
def compute_greedy_siting(payload: GreedySitingRequest) -> GreedySitingResponse:
    """执行最大覆盖贪心近似选址，计算过程委托给纯算法模块 backend/siting.py。"""
    grid_inputs = [
        SitingGridInput(
            grid_id=item.grid_id,
            demand=item.demand,
            baseline_travel_minutes=item.baseline_travel_minutes,
        )
        for item in payload.grids
    ]
    candidate_inputs = [
        SitingCandidateInput(
            candidate_id=item.candidate_id,
            travel_minutes_by_grid=item.travel_minutes_by_grid,
        )
        for item in payload.candidates
    ]
    result = solve_greedy_max_coverage(
        grids=grid_inputs,
        candidates=candidate_inputs,
        max_stations=payload.max_stations,
        threshold_minutes=payload.threshold_minutes,
    )
    return GreedySitingResponse(**result)


def _parse_bool_flag(raw: str | None, default: bool) -> bool:
    if raw is None:
        return default
    cleaned = raw.strip().lower()
    if cleaned in ("1", "true"):
        return True
    if cleaned in ("0", "false"):
        return False
    return default


@router.get("/api/site-selection/evaluate-point")
def evaluate_site_selection_point(
    lng: float = Query(ge=-180, le=180, description="点击位置经度（WGS84）"),
    lat: float = Query(ge=-90, le=90, description="点击位置纬度（WGS84）"),
    scenario: str = Query(default="weekday_morning", description="情景键"),
    radiusM: float | None = Query(default=None, description="搜索半径（米）"),
    roadCorridorM: float | None = Query(default=None, description="道路接入走廊（米）"),
    stationClearanceM: float | None = Query(default=None, description="既有站避让半径（米）"),
    maxLandPricePerM2: float | None = Query(default=None, description="最高参考地价（元/㎡）"),
    excludeBuildings: str | None = Query(default=None),
    onlyFitArea: str | None = Query(default=None),
    requireParkingOnly: str | None = Query(default=None),
    avoidCongestedRoads: str | None = Query(default=None),
    pinExact: str | None = Query(default=None),
    tier: str | None = Query(default=None),
    gunCount: int | None = Query(default=None),
    gunPowerKw: float | None = Query(default=None),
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

    try:
        result = evaluate_site_point(eval_params)
        return JSONResponse(status_code=200, content=result)
    except SiteEvaluationError as exc:
        return JSONResponse(status_code=400, content={"error": str(exc)})


@router.get("/api/site-selection/buildable-overview")
def get_site_selection_buildable_overview(
    scenario: str = Query(default="weekday_morning", description="情景键"),
    stationClearanceM: float | None = Query(default=None, description="既有站避让半径（米）"),
    roadCorridorM: float | None = Query(default=None, description="道路走廊半径（米）"),
    stationTier: str = Query(default="medium", description="站型等级"),
    excludeBuildings: bool = Query(default=True, description="是否扣除建筑与水体"),
    avoidCongestedRoads: bool = Query(default=False, description="是否避开拥堵路段"),
) -> JSONResponse:
    """返回全魏都区满足当前空间约束的可建设区域光滑轮廓 GeoJSON。"""
    eval_params: dict[str, Any] = {
        "scenario": scenario,
        "stationTier": stationTier,
        "excludeBuildings": excludeBuildings,
        "avoidCongestedRoads": avoidCongestedRoads,
    }
    if stationClearanceM is not None:
        eval_params["stationClearanceM"] = stationClearanceM
    if roadCorridorM is not None:
        eval_params["roadCorridorM"] = roadCorridorM

    try:
        result = evaluate_district_buildable(eval_params)
        return JSONResponse(status_code=200, content=result)
    except SiteEvaluationError as exc:
        return JSONResponse(status_code=400, content={"error": str(exc)})
