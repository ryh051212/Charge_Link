"""ChargeLink FastAPI 后端主入口（总装配层）。

职责划分：
- 创建 FastAPI 应用实例并注册全局异常处理器（503/401/404 SPA 兜底）；
- 通过 app.include_router 挂载 backend/routers/ 下的 5 个业务路由模块；
- 在生产构建存在时直接托管 frontend/dist/ 静态页面。

启动方式（仓库根目录）：npm run dev:backend 或 npm run start:prod
"""
from fastapi import FastAPI, Request
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from starlette.exceptions import HTTPException as StarletteHTTPException

from backend.auth import AuthConfigError, AuthUnauthorizedError
from backend.db import DatabaseUnavailableError
from backend.paths import PROJECT_ROOT
from backend.routers import auth as auth_router
from backend.routers import data as data_router
from backend.routers import plans as plans_router
from backend.routers import siting as siting_router
from backend.routers import spatial as spatial_router

app = FastAPI(title="ChargeLink Backend", version="0.1.0")


@app.exception_handler(DatabaseUnavailableError)
def handle_database_unavailable(_request: Request, exc: DatabaseUnavailableError) -> JSONResponse:
    """统一异常处理：数据库未配置或无法连接时返回 HTTP 503，避免暴露 500 堆栈给前端。"""
    return JSONResponse(status_code=503, content={"error": str(exc)})


@app.exception_handler(AuthConfigError)
def handle_auth_config_error(_request: Request, exc: AuthConfigError) -> JSONResponse:
    """统一异常处理：管理员账号尚未在 .env.local 配置时返回 HTTP 503 清晰中文提示。"""
    return JSONResponse(status_code=503, content={"error": str(exc)})


@app.exception_handler(AuthUnauthorizedError)
def handle_auth_unauthorized(_request: Request, exc: AuthUnauthorizedError) -> JSONResponse:
    """统一异常处理：未登录或账号密码错误时返回 HTTP 401，并附上 no-store 响应头防止浏览器缓存。"""
    return JSONResponse(
        status_code=401,
        content={"error": str(exc)},
        headers={"Cache-Control": "no-store"},
    )


# 挂载分模块路由
app.include_router(auth_router.router)
app.include_router(data_router.router)
app.include_router(siting_router.router)
app.include_router(plans_router.router)
app.include_router(spatial_router.router)

# =====================================================================
# 生产静态构建托管（脱离 Vite 开发服务器单进程运行 frontend/dist）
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
