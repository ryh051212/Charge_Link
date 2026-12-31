"""ChargeLink FastAPI 后端主入口（总装配层）。

职责划分：
- 创建 FastAPI 应用实例并注册全局异常处理器（503/401/404 SPA 兜底）；
- 通过 app.include_router 挂载 backend/routers/ 下的核心及可选业务路由模块；
- 在生产构建存在时直接托管 frontend/dist/ 静态页面。

启动方式（仓库根目录）：npm run dev:backend 或 npm run start:prod
"""
from contextlib import asynccontextmanager
import math
import os
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.encoders import jsonable_encoder
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles
import psycopg2
from starlette.exceptions import HTTPException as StarletteHTTPException

from backend.ai import AiConfigError, AiUpstreamError
from backend.auth import AuthConfigError, AuthUnauthorizedError
from backend.db import DatabaseUnavailableError, close_db_pool
from backend.operations.error_reports_bridge import reset_sse_shutdown, shutdown_sse_subscribers
from backend.paths import PROJECT_ROOT
from backend.operations.public_h5 import anonymous_key, check_rate_limit
from backend.regions.region_intake import RegionIntakeError
from backend.routers import ai as ai_router
from backend.routers import auth as auth_router
from backend.routers import data as data_router
from backend.routers import error_reports as error_reports_router
from backend.routers import plans as plans_router
from backend.routers import public_h5 as public_h5_router
from backend.routers import region_intake as region_intake_router
from backend.routers import site_suggestions
from backend.routers import siting as siting_router
from backend.routers import spatial as spatial_router
from backend.planning.site_eval import _stop_worker as stop_site_eval_worker


@asynccontextmanager
async def _app_lifespan(_app: FastAPI):
    """应用启停生命周期：启动恢复 SSE 标志，退出/热重载时主动唤醒 SSE 并释放子进程与连接池。"""
    if _app.state.ops_collab_enabled:
        reset_sse_shutdown()
    try:
        yield
    finally:
        if _app.state.ops_collab_enabled:
            shutdown_sse_subscribers()
        stop_site_eval_worker()
        close_db_pool()


def is_ops_collab_enabled() -> bool:
    return os.getenv("ENABLE_OPS_COLLAB", "true").strip().lower() not in {"0", "false", "no", "off"}


def is_public_h5_enabled() -> bool:
    return os.getenv("ENABLE_PUBLIC_H5", "true").strip().lower() not in {"0", "false", "no", "off"}


_MOBILE_CORS_HEADERS = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, PATCH, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, X-Protocol-Version, X-Pair-Token, X-Staff-Token, X-Member-Token, X-Idempotency-Key, Last-Event-ID",
}


async def mobile_proto_cors_middleware(request: Request, call_next) -> Response:
    """仅为移动端直传协议（/api/v1/* 与 /api/mobile/*）放行跨域，兼容 Capacitor APK 与局域网访问。"""
    req_path = request.url.path
    public = req_path.startswith("/api/v1/public/")
    if public:
        if not request.app.state.public_h5_enabled:
            return await call_next(request)
    elif not request.app.state.ops_collab_enabled or not req_path.startswith(("/api/v1/", "/api/mobile/")):
        return await call_next(request)
    if request.method == "OPTIONS":
        return Response(status_code=204, headers=_MOBILE_CORS_HEADERS)
    if public:
        # 在解析 JSON 与解码图片之前按连接地址限频，不信任客户端提供的转发头。
        ip = request.client.host if request.client else ""
        try:
            check_rate_limit("public:" + request.method, anonymous_key(ip, ""), 20 if request.method == "POST" else 90)
        except StarletteHTTPException as exc:
            return JSONResponse({"error": exc.detail}, status_code=exc.status_code, headers=_MOBILE_CORS_HEADERS)
        if request.method == "POST":
            limit = 23 * 1024 * 1024 if req_path.rstrip("/").endswith("/fault-reports") else 16384
            length = request.headers.get("content-length", "")
            if not length.isdecimal() or len(length) > 10 or int(length) > limit:
                return JSONResponse({"error": "请提供有效的请求体长度且不超过上限"}, status_code=413, headers=_MOBILE_CORS_HEADERS)
    response = await call_next(request)
    if public or req_path.startswith("/api/v1/staff/") or "X-Staff-Token" in request.headers:
        response.headers["Cache-Control"] = "no-store"
    for k, v in _MOBILE_CORS_HEADERS.items():
        response.headers.setdefault(k, v)
    return response


def handle_database_unavailable(_request: Request, exc: DatabaseUnavailableError) -> JSONResponse:
    """统一异常处理：数据库未配置或无法连接时返回 HTTP 503，避免暴露 500 堆栈给前端。"""
    if _request.url.path.startswith("/api/v1/public/"):
        return JSONResponse(status_code=503, content={"error": "扫码服务暂时不可用"})
    return JSONResponse(status_code=503, content={"error": str(exc)})


def handle_psycopg2_connection_error(_request: Request, exc: psycopg2.Error) -> JSONResponse:
    """兜底处理查询期数据库断链/驱动异常，返回 HTTP 503 而非裸 500。"""
    if _request.url.path.startswith("/api/v1/public/"):
        return JSONResponse(status_code=503, content={"error": "扫码服务暂时不可用"})
    return JSONResponse(status_code=503, content={"error": f"数据库连接暂时不可用：{exc}"})


def _sanitize_json_value(value):
    """递归清理校验详情中的 NaN/Inf 等非标准 JSON 浮点，防止 422 响应序列化自身抛 500。"""
    if isinstance(value, float) and not math.isfinite(value):
        return str(value)
    if isinstance(value, dict):
        return {k: _sanitize_json_value(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [_sanitize_json_value(v) for v in value]
    return value


def handle_validation_error(_request: Request, exc: RequestValidationError) -> JSONResponse:
    """参数校验失败时同时返回可读中文 error 摘要与标准 detail 列表，兼容所有前后端调用方。"""
    if _request.url.path.startswith("/api/v1/public/"):
        # 防止原样回显照片、设备标识或整份请求体。
        return JSONResponse(status_code=422, content={"error": "扫码提交内容不合法，请检查字段及照片格式、大小"})
    if _request.url.path.startswith("/api/v1/staff/"):
        # 校验错误的 input 可能含明文密码或整份请求体。
        return JSONResponse(status_code=422, content={"error": "请检查账号、角色及密码格式（密码至少 8 位）"})
    errors = _sanitize_json_value(jsonable_encoder(exc.errors()))
    first = errors[0] if errors else None
    summary = "请求参数校验失败"
    if isinstance(first, dict):
        loc = ".".join(str(part) for part in (first.get("loc") or []) if part != "body")
        msg = str(first.get("msg") or "").strip()
        if loc and msg:
            summary = f"参数 {loc} 不合法：{msg}"
        elif msg:
            summary = f"请求参数不合法：{msg}"
    return JSONResponse(
        status_code=422,
        content={"error": summary, "detail": errors},
    )


def handle_auth_config_error(_request: Request, exc: AuthConfigError) -> JSONResponse:
    """统一异常处理：管理员账号尚未在 .env.local 配置时返回 HTTP 503 清晰中文提示。"""
    return JSONResponse(status_code=503, content={"error": str(exc)})


def handle_auth_unauthorized(_request: Request, exc: AuthUnauthorizedError) -> JSONResponse:
    """统一异常处理：未登录或账号密码错误时返回 HTTP 401，并附上 no-store 响应头防止浏览器缓存。"""
    return JSONResponse(
        status_code=401,
        content={"error": str(exc)},
        headers={"Cache-Control": "no-store"},
    )


def handle_ai_config_error(_request: Request, exc: AiConfigError) -> JSONResponse:
    """统一异常处理：AI API 密钥尚未配置时返回 HTTP 503 清晰中文提示。"""
    return JSONResponse(status_code=503, content={"error": str(exc)})


def handle_ai_upstream_error(_request: Request, exc: AiUpstreamError) -> JSONResponse:
    """统一异常处理：上游大模型接口异常或超时时返回 HTTP 502。"""
    return JSONResponse(status_code=502, content={"error": str(exc)})


def handle_region_intake_error(_request: Request, exc: RegionIntakeError) -> JSONResponse:
    """统一异常处理：新地区导入业务校验或构建前置检查失败时返回清晰中文错误。"""
    return JSONResponse(status_code=exc.status_code, content={"error": str(exc)})


# =====================================================================
# 生产静态构建托管（脱离 Vite 开发服务器单进程运行 frontend/dist）
# =====================================================================

FRONTEND_DIST_DIR = PROJECT_ROOT / "frontend" / "dist"
_DIST_ASSETS_DIR = FRONTEND_DIST_DIR / "assets"
# 静态资源扩展名：文件不存在时必须返回 404，严禁回退 index.html 导致浏览器把 HTML 当脚本/样式加载
_STATIC_ASSET_EXTENSIONS = frozenset({
    ".js", ".mjs", ".cjs", ".css", ".map", ".json", ".geojson",
    ".svg", ".png", ".jpg", ".jpeg", ".webp", ".gif", ".ico",
    ".woff", ".woff2", ".ttf", ".eot", ".wasm", ".glb", ".gltf",
    ".mp3", ".mp4", ".pdf", ".txt", ".xml",
})


def _is_static_asset_path(req_path: str) -> bool:
    if req_path == "/assets" or req_path.startswith("/assets/"):
        return True
    return Path(req_path).suffix.lower() in _STATIC_ASSET_EXTENSIONS


def serve_frontend_index(request: Request) -> Response:
    """返回生产入口，要求浏览器在复用前重新校验构建版本。"""
    index_file = FRONTEND_DIST_DIR / "index.html"
    if not index_file.is_file():
        message = "页面不存在"
        if request.url.path == "/":
            message = "尚未生成前端生产包，请先在仓库根目录运行 npm run build"
        return JSONResponse(status_code=404, content={"error": message})
    return FileResponse(index_file, headers={"Cache-Control": "no-cache"})


async def handle_http_exception(request: Request, exc: StarletteHTTPException) -> Response:
    """生产静态托管兜底：仅 SPA 页面路径回退 index.html，/api/* 与缺失静态资源严格返回 404。"""
    if exc.status_code == 404:
        req_path = request.url.path
        if req_path == "/api" or req_path.startswith("/api/"):
            return JSONResponse(status_code=404, content={"error": f"接口不存在：{req_path}"})

        rel_path = req_path.lstrip("/")
        if rel_path:
            dist_dir = FRONTEND_DIST_DIR.resolve()
            candidate = (dist_dir / rel_path).resolve()
            if candidate.is_file() and candidate.is_relative_to(dist_dir):
                if candidate == dist_dir / "index.html":
                    return serve_frontend_index(request)
                return FileResponse(candidate)

        if _is_static_asset_path(req_path):
            return JSONResponse(status_code=404, content={"error": f"静态资源不存在：{req_path}"})

        return serve_frontend_index(request)

    return JSONResponse(status_code=exc.status_code, content={"detail": exc.detail})


def create_app(enable_ops_collab: bool | None = None, enable_public_h5: bool | None = None) -> FastAPI:
    app = FastAPI(title="ChargeLink Backend", version="0.1.0", lifespan=_app_lifespan)
    app.state.ops_collab_enabled = is_ops_collab_enabled() if enable_ops_collab is None else enable_ops_collab
    app.state.public_h5_enabled = is_public_h5_enabled() if enable_public_h5 is None else enable_public_h5
    app.add_middleware(GZipMiddleware, minimum_size=1024)
    app.add_exception_handler(DatabaseUnavailableError, handle_database_unavailable)
    app.add_exception_handler(psycopg2.OperationalError, handle_psycopg2_connection_error)
    app.add_exception_handler(psycopg2.InterfaceError, handle_psycopg2_connection_error)
    app.add_exception_handler(RequestValidationError, handle_validation_error)
    app.add_exception_handler(AuthConfigError, handle_auth_config_error)
    app.add_exception_handler(AuthUnauthorizedError, handle_auth_unauthorized)
    app.add_exception_handler(AiConfigError, handle_ai_config_error)
    app.add_exception_handler(AiUpstreamError, handle_ai_upstream_error)
    app.add_exception_handler(RegionIntakeError, handle_region_intake_error)
    app.add_exception_handler(StarletteHTTPException, handle_http_exception)

    for module in (ai_router, auth_router, data_router, siting_router, plans_router, region_intake_router, spatial_router):
        app.include_router(module.router)
    if app.state.ops_collab_enabled or app.state.public_h5_enabled:
        app.middleware("http")(mobile_proto_cors_middleware)
    if app.state.public_h5_enabled:
        app.include_router(public_h5_router.router)
        app.include_router(public_h5_router.pc_router)
    if app.state.ops_collab_enabled:
        app.include_router(error_reports_router.router)
        app.include_router(site_suggestions.router)

    if _DIST_ASSETS_DIR.is_dir():
        app.mount("/assets", StaticFiles(directory=_DIST_ASSETS_DIR), name="frontend-assets")
    app.add_api_route("/", serve_frontend_index, methods=["GET"], include_in_schema=False)
    return app


app = create_app()
