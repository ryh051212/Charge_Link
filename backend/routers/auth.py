"""身份认证与会话门禁路由（Cookie 适配 + /api/login /api/check-auth /api/logout）。"""
import os

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from fastapi.params import Depends as DependsParam
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from backend.auth import (
    AuthUnauthorizedError,
    COOKIE_NAME,
    COOKIE_PATH,
    SESSION_SECONDS,
    VALID_ROLES,
    permissions_for_role,
    read_session_by_token,
    revoke_session_by_token,
    verify_and_create_session,
)

router = APIRouter(tags=["auth"])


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


def require_roles(*allowed_roles: str):
    """依赖工厂：未登录仍 401，角色缺失、非法或不在白名单时返回 403 中文提示。"""
    allowed = {str(role).strip().lower() for role in allowed_roles if str(role).strip()}
    if not allowed:
        raise ValueError("require_roles 至少需要指定一个有效角色")

    def check_role(
        request: Request,
        response: Response,
        session: dict = Depends(require_auth),
    ) -> dict:
        if isinstance(session, DependsParam) or not isinstance(session, dict):
            session = require_auth(request, response)
        raw_role = session.get("role")
        role = raw_role.strip().lower() if isinstance(raw_role, str) else ""
        if role not in VALID_ROLES or role not in allowed:
            raise HTTPException(status_code=403, detail="当前角色无权执行此操作")
        return session

    return check_role


def _build_auth_status(session_data: dict) -> "AuthStatusResponse":
    """统一组装登录态响应；角色与权限同时放在顶层和 user 对象内，缺失或非法角色按最小权限 viewer 处理。"""
    raw_role = session_data.get("role")
    normalized_role = raw_role.strip().lower() if isinstance(raw_role, str) else ""
    if normalized_role in VALID_ROLES:
        role = normalized_role
        permissions = session_data.get("permissions")
        if not isinstance(permissions, dict):
            permissions = permissions_for_role(role)
    else:
        # 角色缺失或非法时，丢弃可能失真的 permissions 并统一按最小权限 viewer 处理
        role = "viewer"
        permissions = permissions_for_role("viewer")
    return AuthStatusResponse(
        authenticated=True,
        user=AuthUserInfo(
            username=session_data["username"],
            expires_at=session_data["expires_at"],
            role=role,
            permissions=permissions,
        ),
        role=role,
        permissions=permissions,
    )


class LoginRequest(BaseModel):
    """POST /api/login 请求体：校验用户名与密码非空。"""

    username: str = Field(min_length=1, max_length=64, description="管理员用户名")
    password: str = Field(min_length=1, max_length=256, description="登录密码")


class AuthUserInfo(BaseModel):
    """当前已登录用户信息（绝不返回密码或内部摘要）。"""

    username: str
    expires_at: str
    role: str = "viewer"
    permissions: dict[str, bool] = Field(default_factory=lambda: permissions_for_role("viewer"))


class AuthStatusResponse(BaseModel):
    """GET /api/check-auth 与 POST /api/login 成功时的统一返回格式。"""

    authenticated: bool
    user: AuthUserInfo
    role: str = "viewer"
    permissions: dict[str, bool] = Field(default_factory=lambda: permissions_for_role("viewer"))


@router.post("/api/login", response_model=AuthStatusResponse)
def login(payload: LoginRequest, request: Request, response: Response) -> AuthStatusResponse:
    """核对账号密码并下发 HttpOnly 会话 Cookie。"""
    response.headers["Cache-Control"] = "no-store"
    token, session_data = verify_and_create_session(payload.username, payload.password)
    set_session_cookie(request, response, token)
    return _build_auth_status(session_data)


@router.get("/api/check-auth", response_model=AuthStatusResponse)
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

    return _build_auth_status(session_data)


@router.post("/api/logout")
def logout(request: Request, response: Response) -> dict[str, bool]:
    """退出登录：删除服务端会话记录并通知浏览器清空 Cookie。"""
    response.headers["Cache-Control"] = "no-store"
    revoke_session_by_token(request.cookies.get(COOKIE_NAME, ""))
    clear_session_cookie(request, response)
    return {"logged_out": True}
