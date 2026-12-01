"""服务端 Cookie Session 登录与鉴权模块（B10：对照学校系统门禁）。

核心学习点：
1. 为什么用 PBKDF2-HMAC-SHA256 + hmac.compare_digest：
   - 不把明文密码拿来做普通 == 比较，防止直接对比明文或计时侧信道猜测；
2. 为什么用 HttpOnly Cookie 存随机 session_id：
   - 浏览器自动在同源请求中携带 Cookie，前端 JS 无法读取（防 XSS 窃取）；
   - 会话账本记在服务端（仅存 token 的 SHA-256 哈希），退出登录时服务端删记录即可立即失效；
3. 前端路由守卫只是体验门帘，真正安全底线靠接口层的 Depends(require_auth)。
"""
from datetime import datetime, timezone
import hashlib
import hmac
import os
from pathlib import Path
import secrets
from threading import Lock
import time

from dotenv import load_dotenv
from fastapi import Request, Response

# 优先读取 backend/.env.local 中的本机账号密码配置（不覆盖系统已显式设置的环境变量）
_BACKEND_DIR = Path(__file__).resolve().parent
load_dotenv(_BACKEND_DIR / ".env.local", override=False)

COOKIE_NAME = "chargelink_session"
COOKIE_PATH = "/api"
SESSION_SECONDS = 8 * 60 * 60  # 登录有效期默认 8 小时
PASSWORD_ITERATIONS = 120_000

# 服务端内存会话账本：token_hash -> {"username": str, "expires": float}
_sessions: dict[str, dict] = {}
_lock = Lock()
# 按 (username, raw_password) 缓存派生盐值与摘要，既免去每次请求重算哈希，也方便单测修改环境变量后自动刷新
_cached_credential_key: tuple[str, str] | None = None
_cached_credential_secret: tuple[str, bytes, bytes] | None = None


class AuthConfigError(RuntimeError):
    """管理员账号或密码未正确配置时抛出，由接口层统一转成 HTTP 503。"""


class AuthUnauthorizedError(RuntimeError):
    """未登录、登录过期或账号密码错误时抛出，由接口层统一转成 HTTP 401。"""


def _load_configured_credentials() -> tuple[str, bytes, bytes]:
    """读取并校验环境变量中的管理员账号配置（ADMIN_USERNAME / ADMIN_PASSWORD）。"""
    global _cached_credential_key, _cached_credential_secret

    username = os.environ.get("ADMIN_USERNAME", "admin").strip() or "admin"
    password = os.environ.get("ADMIN_PASSWORD", "")

    if len(password) < 6:
        raise AuthConfigError(
            "管理员登录尚未配置：请在 backend/.env.local 中设置至少 6 位的 ADMIN_PASSWORD"
        )

    current_key = (username, password)
    if _cached_credential_key == current_key and _cached_credential_secret is not None:
        return _cached_credential_secret

    salt = secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, PASSWORD_ITERATIONS)
    _cached_credential_key = current_key
    _cached_credential_secret = (username, salt, digest)
    return _cached_credential_secret


def _hash_token(token: str) -> str:
    """只把 session token 的 SHA-256 哈希存进服务端账本，避免内存转储直接暴露可用凭证。"""
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def _cleanup_expired_locked(now: float) -> None:
    """清理已经过期的会话（调用前需持有 _lock）。"""
    expired_keys = [key for key, item in _sessions.items() if item["expires"] <= now]
    for key in expired_keys:
        del _sessions[key]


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


def verify_and_create_session(username: str, password: str) -> tuple[str, dict]:
    """核对账号密码并签发新的服务端会话，返回 (原始 token, 会话信息字典)。"""
    expected_user, salt, expected_digest = _load_configured_credentials()
    candidate_digest = hashlib.pbkdf2_hmac(
        "sha256", password.encode("utf-8"), salt, PASSWORD_ITERATIONS
    )

    user_ok = hmac.compare_digest(username.strip(), expected_user)
    pass_ok = hmac.compare_digest(candidate_digest, expected_digest)
    if not (user_ok and pass_ok):
        raise AuthUnauthorizedError("用户名或密码错误")

    token = secrets.token_urlsafe(32)
    now = time.time()
    expires_at = now + SESSION_SECONDS
    session_data = {
        "username": expected_user,
        "expires": expires_at,
        "expires_at": datetime.fromtimestamp(expires_at, timezone.utc).isoformat(),
    }

    with _lock:
        _cleanup_expired_locked(now)
        _sessions[_hash_token(token)] = session_data

    return token, session_data


def read_session(request: Request) -> dict | None:
    """从请求 Cookie 中读取并验证当前会话；不存在或已过期返回 None。"""
    token = request.cookies.get(COOKIE_NAME, "")
    if not token or len(token) > 256:
        return None

    now = time.time()
    with _lock:
        _cleanup_expired_locked(now)
        return _sessions.get(_hash_token(token))


def revoke_session(request: Request) -> None:
    """退出登录：从服务端会话账本中移除当前 Cookie 对应的记录。"""
    token = request.cookies.get(COOKIE_NAME, "")
    if not token:
        return
    with _lock:
        _sessions.pop(_hash_token(token), None)


def require_auth(request: Request, response: Response) -> dict:
    """FastAPI 依赖注入门禁：未登录或会话失效时拦截返回 401，已登录返回用户信息。"""
    response.headers["Cache-Control"] = "no-store"
    session = read_session(request)
    if session is None:
        raise AuthUnauthorizedError("身份认证信息未提供或已失效，请先登录")
    return session


def clear_all_sessions_for_test() -> None:
    """仅供自动化测试重置内存会话状态使用。"""
    with _lock:
        _sessions.clear()
