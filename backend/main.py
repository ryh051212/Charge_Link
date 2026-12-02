"""ChargeLink 学习版 FastAPI 后端入口（接口层）。

职责划分：
- 本文件只负责“收发 HTTP 请求、用 Pydantic 校验入参、按契约返回状态码与 JSON/GeoJSON”；
- 文件路径白名单放在 backend/paths.py，业务算法放在 backend/coverage.py 与 backend/siting.py。

已接入接口（B1–B10）：
- GET  /api/health                       服务存活检查（B1）
- POST /api/login /check-auth /logout    Cookie Session 登录门禁与身份校验（B10）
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
- POST/GET/PATCH/DELETE /api/plans       PostgreSQL 选址方案持久化完整 CRUD（写操作受登录门禁保护）（B6–B7/B10）
- GET  /api/stations/nearby              PostGIS 空间半径查询附近充电站（B8）

3D 城市场景与实时选址评估接口暂时保留在 frontend/vite.config.js 中间件，后续按专题推进。
启动方式（仓库根目录）：npm run dev:backend，打开 http://127.0.0.1:8000/docs 可在线调试。
"""
import os
from typing import Any

from fastapi import Depends, FastAPI, Query, Request
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field, field_validator
from starlette.exceptions import HTTPException as StarletteHTTPException

from backend.auth import (
    AuthConfigError,
    AuthUnauthorizedError,
    COOKIE_NAME,
    COOKIE_PATH,
    SESSION_SECONDS,
    read_session_by_token,
    revoke_session_by_token,
    verify_and_create_session,
)
from backend.coverage import GridCoverageInput, calculate_demand_coverage
from backend.city3d_clip import clip_local_city3d_scene
from backend.db import DatabaseUnavailableError, get_db_connection, probe_database_health
from backend.paths import (
    ASSET_FILES,
    CITY3D_LAYER_KEYS,
    PROJECT_ROOT,
    asset_root,
    resolve_asset_file,
    resolve_scenario_asset_key,
)
from backend.site_eval import (
    SiteEvaluationError,
    evaluate_district_buildable,
    evaluate_site_point,
)
from backend.plans import create_plan, delete_plan, get_plan, list_plans, update_plan
from backend.siting import (
    SitingCandidateInput,
    SitingGridInput,
    solve_greedy_max_coverage,
)
from backend.spatial import find_nearby_stations

# 统一响应头 Content-Type 常量，避免在多个路由里重复手写或拼错
GEOJSON_MEDIA_TYPE = "application/geo+json; charset=utf-8"
JSON_MEDIA_TYPE = "application/json; charset=utf-8"

# 创建 FastAPI 应用实例；uvicorn 启动时加载的就是这个 app 对象（backend.main:app）
app = FastAPI(title="ChargeLink Backend", version="0.1.0")


@app.exception_handler(DatabaseUnavailableError)
def handle_database_unavailable(_request, exc: DatabaseUnavailableError) -> JSONResponse:
    """统一异常处理：数据库未配置或无法连接时返回 HTTP 503，避免暴露 500 堆栈给前端。"""
    return JSONResponse(status_code=503, content={"error": str(exc)})


@app.exception_handler(AuthConfigError)
def handle_auth_config_error(_request, exc: AuthConfigError) -> JSONResponse:
    """统一异常处理：管理员账号尚未在 .env.local 配置时返回 HTTP 503 清晰中文提示。"""
    return JSONResponse(status_code=503, content={"error": str(exc)})


@app.exception_handler(AuthUnauthorizedError)
def handle_auth_unauthorized(_request, exc: AuthUnauthorizedError) -> JSONResponse:
    """统一异常处理：未登录或账号密码错误时返回 HTTP 401，并附上 no-store 响应头防止浏览器缓存。"""
    return JSONResponse(
        status_code=401,
        content={"error": str(exc)},
        headers={"Cache-Control": "no-store"},
    )


# =====================================================================
# 一、公共只读资产读取辅助函数（供 8 个只读数据接口复用）
# =====================================================================

def serve_controlled_asset(asset_key: str, media_type: str) -> Response:
    """按白名单键名读取受控文件并返回 HTTP 响应。

    设计细节：
    - 报错时显式返回 JSONResponse(..., content={"error": "..."}) 而非默认 HTTPException，
      因为前端 mapData.js 约定从 payload.error 读取中文错误提示，这样前端无需改动一行代码。
    - 成功时直接透传文件 UTF-8 原文，省去“先反序列化再重新序列化”的开销并保留原始坐标精度。
    """
    file_path = resolve_asset_file(asset_key)
    # 提前返回分支 1：白名单未命中或硬盘文件缺失 -> 返回 404
    if file_path is None or not file_path.is_file():
        missing_name = ASSET_FILES.get(asset_key, asset_key)
        return JSONResponse(
            status_code=404,
            content={"error": f"未找到受控资产文件：{missing_name}"},
        )

    # 提前返回分支 2：文件存在但读盘失败（如权限不足、IO 错误）-> 捕获异常返回 500
    try:
        content = file_path.read_text(encoding="utf-8")
    except OSError as exc:
        return JSONResponse(
            status_code=500,
            content={"error": f"读取受控资产失败：{exc}"},
        )

    # 正常分支：返回 200 及对应的 GeoJSON / JSON 媒体类型
    return Response(content=content, status_code=200, media_type=media_type)


# =====================================================================
# 二、基础存活检查与只读数据接口（GET）
# =====================================================================

@app.get("/api/health")
def read_health() -> dict[str, Any]:
    """只读返回服务存活、静态资产目录、前端构建包与 PostgreSQL/PostGIS 就绪状态。"""
    asset_ready = asset_root().is_dir()
    dist_ready = (FRONTEND_DIST_DIR / "index.html").is_file()
    db_status = probe_database_health()
    overall_status = "ok" if (asset_ready and db_status.get("connected")) else "degraded"
    return {
        "status": overall_status,
        "service": "chargelink-backend",
        "asset_root_ready": asset_ready,
        "dist_ready": dist_ready,
        "database": db_status,
    }


# =====================================================================
# 二（B）、身份登录、会话检查与退出登录（接口层 Cookie 适配 + B10 门禁）
# =====================================================================

def _is_secure_cookie(request: Request) -> bool:
    """本机 HTTP 开发时允许明文 Cookie，HTTPS 线上部署自动启用 Secure 属性。"""
    env_flag = os.environ.get("AUTH_COOKIE_SECURE", "").strip().lower()
    if env_flag in ("1", "true"):
        return True
    if env_flag in ("0", "false"):
        return False
    return request.url.scheme == "https"


def set_session_cookie(request: Request, response: Response, token: str) -> None:
    """向浏览器下发 HttpOnly + SameSite=Lax 会话 Cookie。"""
    response.set_cookie(
        key=COOKIE_NAME,
        value=token,
        max_age=SESSION_SECONDS,
        path=COOKIE_PATH,
        httponly=True,
        samesite="lax",
        secure=_is_secure_cookie(request),
    )


def clear_session_cookie(request: Request, response: Response) -> None:
    """通知浏览器删除会话 Cookie。"""
    response.delete_cookie(
        key=COOKIE_NAME,
        path=COOKIE_PATH,
        httponly=True,
        samesite="lax",
        secure=_is_secure_cookie(request),
    )


def read_session_from_request(request: Request) -> dict | None:
    """接口层辅助函数：从 HTTP Cookie 提取 token，交由业务层校验会话。"""
    token = request.cookies.get(COOKIE_NAME, "")
    return read_session_by_token(token)


def require_auth(request: Request, response: Response) -> dict:
    """FastAPI 依赖注入门禁：未登录或会话失效时拦截返回 401，已登录返回用户信息。"""
    response.headers["Cache-Control"] = "no-store"
    session = read_session_from_request(request)
    if session is None:
        raise AuthUnauthorizedError("身份认证信息未提供或已失效，请先登录")
    return session


class LoginRequest(BaseModel):
    """POST /api/login 请求体：校验用户名与密码非空。"""

    username: str = Field(min_length=1, max_length=64, description="管理员用户名")
    password: str = Field(min_length=1, max_length=256, description="登录密码")


class AuthUserInfo(BaseModel):
    """当前已登录用户信息（绝不返回密码或内部摘要）。"""

    username: str
    expires_at: str


class AuthStatusResponse(BaseModel):
    """GET /api/check-auth 与 POST /api/login 成功时的统一返回格式。"""

    authenticated: bool
    user: AuthUserInfo


@app.post("/api/login", response_model=AuthStatusResponse)
def login(payload: LoginRequest, request: Request, response: Response) -> AuthStatusResponse:
    """核对管理员账号密码并下发 HttpOnly 会话 Cookie。"""
    response.headers["Cache-Control"] = "no-store"
    token, session_data = verify_and_create_session(payload.username, payload.password)
    set_session_cookie(request, response, token)
    return AuthStatusResponse(
        authenticated=True,
        user=AuthUserInfo(
            username=session_data["username"],
            expires_at=session_data["expires_at"],
        ),
    )


@app.get("/api/check-auth", response_model=AuthStatusResponse)
def check_auth(request: Request, response: Response) -> Response | AuthStatusResponse:
    """前端路由守卫专用接口：检查当前 Cookie 是否有效；未登录返回 HTTP 401 并顺手清理过期 Cookie。"""
    response.headers["Cache-Control"] = "no-store"
    session_data = read_session_from_request(request)
    if session_data is None:
        resp = JSONResponse(
            status_code=401,
            content={"error": "身份认证信息未提供或已失效，请先登录"},
            headers={"Cache-Control": "no-store"},
        )
        if request.cookies.get(COOKIE_NAME):
            clear_session_cookie(request, resp)
        return resp

    return AuthStatusResponse(
        authenticated=True,
        user=AuthUserInfo(
            username=session_data["username"],
            expires_at=session_data["expires_at"],
        ),
    )


@app.post("/api/logout")
def logout(request: Request, response: Response) -> dict[str, bool]:
    """退出登录：删除服务端会话记录并通知浏览器清空 Cookie。"""
    response.headers["Cache-Control"] = "no-store"
    revoke_session_by_token(request.cookies.get(COOKIE_NAME, ""))
    clear_session_cookie(request, response)
    return {"logged_out": True}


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
    """读取 S08 物理去重与楼内地库识别后的实体充电站 GeoJSON。"""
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
    """按查询参数 ?scenario=... 读取 S07 10 分钟路网泰森分区 JSON。

    不传或传入非法情景名时，通过白名单安全回退到 weekday_morning。
    """
    asset_key = resolve_scenario_asset_key("serviceVoronoi", scenario, "weekday_morning")
    return serve_controlled_asset(asset_key, JSON_MEDIA_TYPE)


@app.get("/api/site-selection")
def read_site_selection(scenario: str = "weekday_night") -> Response:
    """按查询参数 ?scenario=... 读取 L01 10 分钟新增选址情景 JSON。

    不传或传入非法情景名时，通过白名单安全回退到 weekday_night。
    """
    asset_key = resolve_scenario_asset_key("siteSelection", scenario, "weekday_night")
    return serve_controlled_asset(asset_key, JSON_MEDIA_TYPE)


@app.get("/api/city3d/layer")
def read_city3d_layer(name: str = Query(default="", description="3D 图层白名单名称")) -> Response:
    """读取 08_魏都区3D城市建模静态图层 GeoJSON；未知图层返回 404，命中则附带 1 小时缓存头。"""
    asset_key = CITY3D_LAYER_KEYS.get(name.strip())
    if not asset_key:
        return JSONResponse(
            status_code=404,
            content={"error": f"未知的 3D 图层：{name or '(空)'}"},
        )
    resp = serve_controlled_asset(asset_key, GEOJSON_MEDIA_TYPE)
    if resp.status_code == 200:
        resp.headers["Cache-Control"] = "public, max-age=3600"
    return resp


@app.get("/api/city3d/glyphs/{font_path:path}")
def read_city3d_glyphs(font_path: str) -> Response:
    """MapLibre 中文注记已由本地栅格化，返回合法空 PBF 兜底零星 ASCII 字符以避免 404。"""
    _ = font_path
    return Response(
        content=b"",
        status_code=200,
        media_type="application/x-protobuf",
        headers={"Cache-Control": "public, max-age=86400"},
    )


@app.get("/api/city3d/local-scene")
def read_local_city3d_scene(
    lng: float = Query(ge=-180, le=180, description="选址中心经度（WGS84）"),
    lat: float = Query(ge=-90, le=90, description="选址中心纬度（WGS84）"),
    radiusM: float = Query(default=1000.0, description="局部裁剪半径（米，自动约束至 400..1600）"),
) -> dict[str, Any]:
    """B12：按坐标与半径裁剪魏都区 1km 局部 3D 建筑、地标、路网与水系，返回轻量场景与统计。"""
    return clip_local_city3d_scene(lng=lng, lat=lat, radius_m=radiusM)


# =====================================================================
# 三、需求覆盖率计算接口（POST /api/coverage）
# =====================================================================

class GridCoverageItem(BaseModel):
    """POST /api/coverage 请求体中的单个网格项。"""

    grid_id: str = Field(min_length=1, description="网格编号，如 G1、H150")
    demand: float | None = Field(default=None, ge=0, description="需求指数；缺失传 null，不能为负")
    travel_minutes: float | None = Field(default=None, ge=0, description="到最近站耗时（分钟）；不可达传 null")


class CoverageRequest(BaseModel):
    """POST /api/coverage 请求体模型：进入路由前由 Pydantic 自动做类型与范围校验，不合规返 422。"""

    threshold_minutes: float = Field(default=10.0, gt=0, description="覆盖判定车程阈值（分钟），默认 10")
    grids: list[GridCoverageItem] = Field(description="待统计覆盖率的网格列表")


class CoverageResponse(BaseModel):
    """POST /api/coverage 响应体模型：固定输出结构并自动生成 /docs 接口文档。"""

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
    """按给定阈值统计有效需求覆盖率与未覆盖缺口。

    路由本身不写计算公式：只把 Pydantic 请求对象转换成纯数据列表，交给 backend/coverage.py 计算。
    """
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


# =====================================================================
# 四、新增选址最大覆盖贪心接口（POST /api/siting/greedy）
# =====================================================================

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
        """自定义字段校验：普通 Field(ge=0) 管不到字典内部的值，这里手动拦截负数耗时并返回 422。"""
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
    """贪心算法单轮选点结果，用来解释每轮“为什么选它、选完后还剩多少缺口”。"""

    round: int
    selected_candidate_id: str
    marginal_gain: float
    newly_covered_grid_ids: list[str]
    cumulative_covered_demand: float
    cumulative_coverage_rate: float | None
    remaining_uncovered_demand: float
    candidate_scores: list[CandidateRoundScore]


class GreedySitingResponse(BaseModel):
    """POST /api/siting/greedy 响应体模型：含建站前后同口径对比、逐轮明细与停止原因。"""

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


# =====================================================================
# 五、选址方案持久化接口（B6：PostgreSQL 增删改查 CRUD）
# =====================================================================

class PlanCreateRequest(BaseModel):
    """POST /api/plans 请求体：校验要存入 PostgreSQL 的选址方案信息。"""

    name: str = Field(min_length=1, max_length=100, description="方案名称，如：工作日夜间3站补盲方案")
    scenario: str = Field(default="weekday_night", min_length=1, max_length=50, description="所属情景键")
    threshold_minutes: float = Field(default=10.0, gt=0, description="车程阈值（分钟），默认 10")
    max_stations: int = Field(default=5, ge=1, le=20, description="预算最多新增站数（1..20）")
    selected_candidate_ids: list[str] = Field(default_factory=list, description="选中的候选点编号列表")
    coverage_rate: float | None = Field(default=None, ge=0, le=1, description="最终需求覆盖率（0..1）；未计算传 null")
    note: str = Field(default="", max_length=500, description="人工备注")
    snapshot: dict[str, Any] = Field(default_factory=dict, description="方案地图快照（自定义站点坐标、站型配置等）")


class PlanResponse(BaseModel):
    """单条选址方案的返回结构（含数据库自动生成的 id 与创建时间）。"""

    id: int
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

    name: str | None = Field(default=None, min_length=1, max_length=100, description="新方案名称")
    scenario: str | None = Field(default=None, min_length=1, max_length=50, description="新情景键")
    threshold_minutes: float | None = Field(default=None, gt=0, description="新车程阈值（分钟）")
    max_stations: int | None = Field(default=None, ge=1, le=20, description="新预算站数（1..20）")
    selected_candidate_ids: list[str] | None = Field(default=None, description="新选中的候选点列表")
    coverage_rate: float | None = Field(default=None, ge=0, le=1, description="新覆盖率（0..1）；传 null 可清空")
    note: str | None = Field(default=None, max_length=500, description="新备注")
    snapshot: dict[str, Any] | None = Field(default=None, description="新地图快照")


class PlanDeleteResponse(BaseModel):
    """删除方案成功时的返回结构。"""

    deleted: bool
    id: int


@app.post("/api/plans", response_model=PlanResponse, status_code=201)
def create_siting_plan(
    payload: PlanCreateRequest,
    _session: dict = Depends(require_auth),
) -> PlanResponse:
    """保存一条新的选址方案到 PostgreSQL（受登录门禁保护），创建成功返回 HTTP 201 Created。"""
    with get_db_connection() as conn:
        saved = create_plan(
            conn,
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


@app.get("/api/plans", response_model=PlanListResponse)
def read_siting_plans(
    scenario: str | None = Query(default=None, description="按情景精确筛选，如 weekday_night"),
    keyword: str | None = Query(default=None, description="按方案名称或备注模糊搜索"),
    limit: int = Query(default=20, ge=1, le=100, description="每页最多返回条数（1..100）"),
    offset: int = Query(default=0, ge=0, description="跳过前面多少条记录，用于分页"),
) -> PlanListResponse:
    """按情景与关键词分页查询已保存的选址方案（按创建时间倒序）。"""
    with get_db_connection() as conn:
        items, total = list_plans(
            conn,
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


@app.get("/api/plans/{plan_id}", response_model=PlanResponse)
def read_siting_plan_detail(plan_id: int) -> Response | PlanResponse:
    """按路径参数 plan_id 查询单条方案详情；不存在时返回 HTTP 404。"""
    with get_db_connection() as conn:
        found = get_plan(conn, plan_id)
    if found is None:
        return JSONResponse(status_code=404, content={"error": f"未找到选址方案：{plan_id}"})
    return PlanResponse(**found)


@app.patch("/api/plans/{plan_id}", response_model=PlanResponse)
def patch_siting_plan(
    plan_id: int,
    payload: PlanUpdateRequest,
    _session: dict = Depends(require_auth),
) -> Response | PlanResponse:
    """局部更新单条方案（PATCH，受登录门禁保护）：仅修改请求体中显式传入的字段，未传字段保持原值不变。

    关键技巧：model_dump(exclude_unset=True) 会精确区分“客户端没传这个字段”和“客户端显式传了 null”。
    """
    updates = payload.model_dump(exclude_unset=True)
    # 防止客户端把非空字符串字段（name / scenario / note）显式传成 null 破坏数据库 NOT NULL 约束
    for non_null_field in ("name", "scenario", "threshold_minutes", "max_stations", "selected_candidate_ids", "note"):
        if non_null_field in updates and updates[non_null_field] is None:
            return JSONResponse(
                status_code=422,
                content={"error": f"字段 {non_null_field} 不能为空值 null"},
            )
    for text_field in ("name", "scenario", "note"):
        if text_field in updates and isinstance(updates[text_field], str):
            updates[text_field] = updates[text_field].strip()

    with get_db_connection() as conn:
        updated = update_plan(conn, plan_id, updates)
    if updated is None:
        return JSONResponse(status_code=404, content={"error": f"未找到选址方案：{plan_id}"})
    return PlanResponse(**updated)


@app.delete("/api/plans/{plan_id}", response_model=PlanDeleteResponse)
def remove_siting_plan(
    plan_id: int,
    _session: dict = Depends(require_auth),
) -> Response | PlanDeleteResponse:
    """按路径参数 plan_id 删除单条方案（受登录门禁保护）；记录不存在时返回 HTTP 404。"""
    with get_db_connection() as conn:
        deleted = delete_plan(conn, plan_id)
    if not deleted:
        return JSONResponse(status_code=404, content={"error": f"未找到选址方案：{plan_id}"})
    return PlanDeleteResponse(deleted=True, id=plan_id)


# =====================================================================
# 六、PostGIS 空间查询接口（B8：按球面米距查询附近充电站）
# =====================================================================

class NearbyStationItem(BaseModel):
    """附近充电站单条结果（含 PostGIS 算出的球面直线距离，单位：米）。"""

    station_id: str
    name: str
    address: str | None
    charge_type: str | None
    gun_count: int | None
    max_gun_power_kw: float | None
    public_access: bool | None
    inside_boundary: bool | None
    lng: float
    lat: float
    distance_m: float


class NearbyStationsResponse(BaseModel):
    """GET /api/stations/nearby 响应结构：回显查询中心与半径，便于前端和学习者核对。"""

    query_lng: float
    query_lat: float
    radius_m: float
    public_only: bool
    total: int
    items: list[NearbyStationItem]


@app.get("/api/stations/nearby", response_model=NearbyStationsResponse)
def read_nearby_stations(
    lng: float = Query(ge=-180, le=180, description="查询中心经度（WGS84，例如许昌魏都区约 113.826）"),
    lat: float = Query(ge=-90, le=90, description="查询中心纬度（WGS84，例如许昌魏都区约 34.028）"),
    radius_m: float = Query(default=1000.0, ge=50, le=20000, description="搜索半径（米，50..20000），默认 1000"),
    limit: int = Query(default=20, ge=1, le=100, description="最多返回站点数（1..100），默认 20"),
    public_only: bool = Query(default=False, description="是否仅返回公开可用的充电站"),
) -> NearbyStationsResponse:
    """使用 PostGIS ST_DWithin + ST_Distance 查询某点指定半径内的最近充电站。

    注意：此距离为地球球面直线距离（米），不等同于道路驾车距离或 10 分钟车程。
    """
    with get_db_connection() as conn:
        items = find_nearby_stations(
            conn,
            lng=lng,
            lat=lat,
            radius_m=radius_m,
            limit=limit,
            public_only=public_only,
        )
    return NearbyStationsResponse(
        query_lng=lng,
        query_lat=lat,
        radius_m=radius_m,
        public_only=public_only,
        total=len(items),
        items=[NearbyStationItem(**item) for item in items],
    )


# =====================================================================
# 七、新增选址实时评估（B13：迁移最后 1 个 Vite 中间件接口）
# =====================================================================

def _parse_bool_flag(raw: str | None, default: bool) -> bool:
    if raw is None:
        return default
    cleaned = raw.strip().lower()
    if cleaned in ("1", "true"):
        return True
    if cleaned in ("0", "false"):
        return False
    return default


@app.get("/api/site-selection/evaluate-point")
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
    """B13：实时评估选址缓冲范围与精确落点可建性，复用经全测验证的选址路由引擎。"""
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


@app.get("/api/site-selection/buildable-overview")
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


# =====================================================================
# 八、生产静态构建托管（B13：脱离 Vite 开发服务器单进程运行 frontend/dist）
# =====================================================================

FRONTEND_DIST_DIR = PROJECT_ROOT / "frontend" / "dist"
_DIST_ASSETS_DIR = FRONTEND_DIST_DIR / "assets"
if _DIST_ASSETS_DIR.is_dir():
    app.mount("/assets", StaticFiles(directory=_DIST_ASSETS_DIR), name="frontend-assets")


@app.get("/", include_in_schema=False)
def serve_frontend_index() -> Response:
    """单进程生产模式首页：返回 npm run build 产出的 frontend/dist/index.html。"""
    index_file = FRONTEND_DIST_DIR / "index.html"
    if not index_file.is_file():
        return JSONResponse(
            status_code=404,
            content={"error": "尚未生成前端生产包，请先在仓库根目录运行 npm run build"},
        )
    return FileResponse(index_file)


@app.exception_handler(StarletteHTTPException)
async def handle_http_exception(request: Request, exc: StarletteHTTPException) -> Response:
    """生产静态托管兜底：非 /api/* 的 404 请求回退到 frontend/dist/index.html，同时严格保留 405 与 /api/* 404。"""
    if exc.status_code == 404:
        req_path = request.url.path
        if req_path == "/api" or req_path.startswith("/api/"):
            return JSONResponse(status_code=404, content={"error": f"接口不存在：{req_path}"})

        rel_path = req_path.lstrip("/")
        if rel_path:
            candidate = (FRONTEND_DIST_DIR / rel_path).resolve()
            if candidate.is_file() and candidate.is_relative_to(FRONTEND_DIST_DIR.resolve()):
                return FileResponse(candidate)

        index_file = FRONTEND_DIST_DIR / "index.html"
        if index_file.is_file():
            return FileResponse(index_file)
        return JSONResponse(status_code=404, content={"error": "页面不存在"})

    return JSONResponse(status_code=exc.status_code, content={"detail": exc.detail})
