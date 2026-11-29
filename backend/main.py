"""ChargeLink 学习版 FastAPI 后端入口。

已接入接口（B1–B5）：
- GET  /api/health                       服务存活检查（B1）
- GET  /api/boundary                     魏都区研究边界 GeoJSON（B2）
- GET  /api/pois                         五类高德 POI 点位 GeoJSON（B3）
- GET  /api/stations                     S04 247 座充电站 GeoJSON（B3）
- GET  /api/stations-dedup               S08 物理去重充电站 GeoJSON（B3）
- GET  /api/road-speeds                  S06 分时路网速度 GeoJSON（B3）
- GET  /api/station-service-annotations  S06 站点路网服务能力标注 JSON（B3）
- GET  /api/service-voronoi?scenario=    S07 10 分钟路网泰森分区 JSON（B3）
- GET  /api/site-selection?scenario=     L01 10 分钟新增选址情景 JSON（B3）
- POST /api/coverage                     按车程阈值计算需求覆盖率与缺口（B4）
- POST /api/siting/greedy                最大覆盖贪心逐轮选址与前后对比（B5）

3D 城市场景与实时选址评估接口暂时保留在 frontend/vite.config.js 中间件，后续按专题推进。
启动（仓库根目录）：npm run dev:backend
"""
from fastapi import FastAPI
from fastapi.responses import JSONResponse, Response
from pydantic import BaseModel, Field, field_validator

from backend.coverage import GridCoverageInput, calculate_demand_coverage
from backend.paths import (
    ASSET_FILES,
    resolve_asset_file,
    resolve_scenario_asset_key,
)
from backend.siting import (
    SitingCandidateInput,
    SitingGridInput,
    solve_greedy_max_coverage,
)

GEOJSON_MEDIA_TYPE = "application/geo+json; charset=utf-8"
JSON_MEDIA_TYPE = "application/json; charset=utf-8"

app = FastAPI(title="ChargeLink Backend", version="0.1.0")


def serve_controlled_asset(asset_key: str, media_type: str) -> Response:
    """统一读取白名单资产文件并返回 HTTP 响应。

    错误响应统一返回 {"error": "..."}，与前端 mapData.js 的错误解析契约保持一致。
    """
    file_path = resolve_asset_file(asset_key)
    if file_path is None or not file_path.is_file():
        missing_name = ASSET_FILES.get(asset_key, asset_key)
        return JSONResponse(
            status_code=404,
            content={"error": f"未找到受控资产文件：{missing_name}"},
        )

    try:
        content = file_path.read_text(encoding="utf-8")
    except OSError as exc:
        return JSONResponse(
            status_code=500,
            content={"error": f"读取受控资产失败：{exc}"},
        )

    return Response(content=content, status_code=200, media_type=media_type)


@app.get("/api/health")
def read_health() -> dict[str, str]:
    """返回服务存活状态；不读取任何数据文件，因此能单独判断后端进程是否在线。"""
    return {"status": "ok", "service": "chargelink-backend"}


@app.get("/api/boundary")
def read_boundary() -> Response:
    """读取魏都区研究边界 GeoJSON。"""
    return serve_controlled_asset("boundary", GEOJSON_MEDIA_TYPE)


@app.get("/api/pois")
def read_pois() -> Response:
    """读取五类高德 POI 点位 GeoJSON。"""
    return serve_controlled_asset("pois", GEOJSON_MEDIA_TYPE)


@app.get("/api/stations")
def read_stations() -> Response:
    """读取 S04 情景补全后的 247 座充电站 GeoJSON。"""
    return serve_controlled_asset("stations", GEOJSON_MEDIA_TYPE)


@app.get("/api/stations-dedup")
def read_stations_dedup() -> Response:
    """读取 S08 物理去重后的充电站 GeoJSON。"""
    return serve_controlled_asset("stationsDedup", GEOJSON_MEDIA_TYPE)


@app.get("/api/road-speeds")
def read_road_speeds() -> Response:
    """读取 S06 多源融合路网速度与拥堵情景 GeoJSON。"""
    return serve_controlled_asset("roadSpeeds", GEOJSON_MEDIA_TYPE)


@app.get("/api/station-service-annotations")
def read_station_service_annotations() -> Response:
    """读取 S06 247 座充电站分时路网服务能力标注 JSON。"""
    return serve_controlled_asset("stationRoadAnnotations", JSON_MEDIA_TYPE)


@app.get("/api/service-voronoi")
def read_service_voronoi(scenario: str = "weekday_morning") -> Response:
    """按日型×时段情景读取 S07 10 分钟路网泰森分区 JSON；非法情景安全回退到 weekday_morning。"""
    asset_key = resolve_scenario_asset_key("serviceVoronoi", scenario, "weekday_morning")
    return serve_controlled_asset(asset_key, JSON_MEDIA_TYPE)


@app.get("/api/site-selection")
def read_site_selection(scenario: str = "weekday_night") -> Response:
    """按日型×时段情景读取 L01 10 分钟新增选址情景 JSON；非法情景安全回退到 weekday_night。"""
    asset_key = resolve_scenario_asset_key("siteSelection", scenario, "weekday_night")
    return serve_controlled_asset(asset_key, JSON_MEDIA_TYPE)


class GridCoverageItem(BaseModel):
    """POST /api/coverage 请求体中的单个网格项。"""

    grid_id: str = Field(min_length=1, description="网格编号，如 G1、H150")
    demand: float | None = Field(default=None, ge=0, description="需求指数；缺失传 null，非负")
    travel_minutes: float | None = Field(default=None, ge=0, description="到最近站耗时（分钟）；不可达传 null")


class CoverageRequest(BaseModel):
    """POST /api/coverage 请求体模型：由 Pydantic 自动校验字段类型与取值范围。"""

    threshold_minutes: float = Field(default=10.0, gt=0, description="覆盖判定车程阈值（分钟），默认 10")
    grids: list[GridCoverageItem] = Field(description="待统计覆盖率的网格列表")


class CoverageResponse(BaseModel):
    """POST /api/coverage 响应体模型：固定输出字段结构，便于前后端与文档对齐。"""

    threshold_minutes: float
    total_valid_demand: float
    covered_demand: float
    uncovered_demand: float
    coverage_rate: float | None
    covered_grid_ids: list[str]
    uncovered_grid_ids: list[str]
    unreachable_grid_ids: list[str]
    missing_demand_grid_ids: list[str]


@app.post("/api/coverage", response_model=CoverageResponse)
def compute_coverage(payload: CoverageRequest) -> CoverageResponse:
    """按给定阈值统计有效需求覆盖率与未覆盖缺口（路由只管收发 HTTP，计算在 backend/coverage.py）。"""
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
    demand: float | None = Field(default=None, ge=0, description="需求指数；缺失传 null，非负")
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
    """单轮中每个剩余候选点的边际贡献明细。"""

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
    """POST /api/siting/greedy 响应体模型：含前后对比、逐轮贡献与停止原因。"""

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


@app.post("/api/siting/greedy", response_model=GreedySitingResponse)
def compute_greedy_siting(payload: GreedySitingRequest) -> GreedySitingResponse:
    """执行最大覆盖贪心近似选址，输出逐轮边际贡献与前后覆盖对比。"""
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
