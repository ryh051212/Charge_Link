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
import json
import os
from pathlib import Path
import secrets
import threading
import time

from dotenv import load_dotenv
import psycopg2

from backend.db import DatabaseUnavailableError, get_db_connection

# 优先读取 backend/.env.local 中的本机账号密码配置（不覆盖系统已显式设置的环境变量）
_BACKEND_DIR = Path(__file__).resolve().parent
load_dotenv(_BACKEND_DIR / ".env.local", override=False)

COOKIE_NAME = "chargelink_session"
COOKIE_PATH = "/api"
SESSION_SECONDS = 8 * 60 * 60  # 登录有效期默认 8 小时
PASSWORD_ITERATIONS = 120_000

# 轻量 RBAC 角色与权限矩阵：未设置 RBAC_USERS_JSON 时仅默认管理员（恒为 admin）
VALID_ROLES = ("admin", "planner", "field", "viewer")
ROLE_PERMISSIONS = {
    "admin": {"can_write_planning": True, "can_write_ops": True, "can_manage_users": True},
    "planner": {"can_write_planning": True, "can_write_ops": False, "can_manage_users": False},
    "field": {"can_write_planning": False, "can_write_ops": True, "can_manage_users": False},
    "viewer": {"can_write_planning": False, "can_write_ops": False, "can_manage_users": False},
}


def permissions_for_role(role: str) -> dict[str, bool]:
    """返回角色对应的权限副本，未知角色按最小权限 viewer 处理。"""
    return dict(ROLE_PERMISSIONS.get(role, ROLE_PERMISSIONS["viewer"]))


def _load_rbac_users() -> list[dict[str, str]]:
    """解析可选环境变量 RBAC_USERS_JSON；格式非法或字段缺失的条目直接跳过。"""
    raw = os.environ.get("RBAC_USERS_JSON", "").strip()
    if not raw:
        return []
    try:
        parsed = json.loads(raw)
    except (TypeError, ValueError):
        return []
    if not isinstance(parsed, list):
        return []
    users: list[dict[str, str]] = []
    for item in parsed:
        if not isinstance(item, dict):
            continue
        username = str(item.get("username") or "").strip()
        password = item.get("password")
        role = str(item.get("role") or "").strip().lower()
        if not username or not isinstance(password, str) or not password:
            continue
        if role not in VALID_ROLES:
            continue
        users.append({"username": username, "password": password, "role": role})
    return users


def _verify_password(password: str, salt: bytes, expected_digest: bytes) -> bool:
    candidate_digest = hashlib.pbkdf2_hmac(
        "sha256", str(password).encode("utf-8"), salt, PASSWORD_ITERATIONS
    )
    return hmac.compare_digest(candidate_digest, expected_digest)

CREATE_SESSIONS_TABLE_SQL = """
CREATE TABLE IF NOT EXISTS user_sessions (
    token_hash VARCHAR(64) PRIMARY KEY,
    username VARCHAR(100) NOT NULL,
    expires_epoch DOUBLE PRECISION NOT NULL,
    expires_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_user_sessions_expires
    ON user_sessions (expires_epoch);
"""

# 服务端内存会话账本：token_hash -> {"username": str, "expires": float}
_sessions: dict[str, dict] = {}
_lock = threading.Lock()
_sessions_schema_lock = threading.Lock()
_sessions_schema_dsns: set[str] = set()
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
    with _lock:
        if _cached_credential_key == current_key and _cached_credential_secret is not None:
            return _cached_credential_secret

    salt = secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, PASSWORD_ITERATIONS)
    secret_tuple = (username, salt, digest)
    with _lock:
        _cached_credential_key = current_key
        _cached_credential_secret = secret_tuple
    return secret_tuple


def _hash_token(token: str) -> str:
    """只把 session token 的 SHA-256 哈希存进服务端账本，避免内存转储直接暴露可用凭证。"""
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def _cleanup_expired_locked(now: float) -> None:
    """清理已经过期的会话（调用前需持有 _lock）。"""
    expired_keys = [key for key, item in _sessions.items() if item["expires"] <= now]
    for key in expired_keys:
        del _sessions[key]


def _should_use_db_sessions() -> bool:
    """运行 pytest 时默认隔离在内存，真实服务运行且数据库可用时持久化到 PostgreSQL。"""
    if os.environ.get("PYTEST_CURRENT_TEST") and os.environ.get("AUTH_USE_DB_IN_TEST") != "1":
        return False
    return True


def ensure_sessions_table(conn) -> None:
    """确保 user_sessions 表与索引存在；同一真实库按进程单次初始化，避免每次鉴权申请表级锁。"""
    dsn = getattr(conn, "dsn", None)
    if isinstance(dsn, str) and dsn:
        with _sessions_schema_lock:
            if dsn in _sessions_schema_dsns:
                return
            with conn.cursor() as cur:
                cur.execute(CREATE_SESSIONS_TABLE_SQL)
            _sessions_schema_dsns.add(dsn)
        return

    with conn.cursor() as cur:
        cur.execute(CREATE_SESSIONS_TABLE_SQL)


def _persist_session_db(token_hash: str, session_data: dict, now: float) -> bool:
    """尝试写入 PostgreSQL user_sessions 表；数据库不可用时返回 False 降级内存。"""
    if not _should_use_db_sessions():
        return False
    try:
        with get_db_connection() as conn:
            ensure_sessions_table(conn)
            with conn.cursor() as cur:
                cur.execute("DELETE FROM user_sessions WHERE expires_epoch <= %s;", (now,))
                cur.execute(
                    """
                    INSERT INTO user_sessions (token_hash, username, expires_epoch, expires_at)
                    VALUES (%s, %s, %s, %s)
                    ON CONFLICT (token_hash) DO UPDATE SET
                        username = EXCLUDED.username,
                        expires_epoch = EXCLUDED.expires_epoch,
                        expires_at = EXCLUDED.expires_at;
                    """,
                    (
                        token_hash,
                        session_data["username"],
                        session_data["expires"],
                        session_data["expires_at"],
                    ),
                )
        return True
    except (DatabaseUnavailableError, psycopg2.Error):
        return False


def _read_session_db(token_hash: str, now: float) -> tuple[bool, dict | None]:
    """尝试从 PostgreSQL 读取有效会话；返回 (是否成功走库, 会话字典或 None)。"""
    if not _should_use_db_sessions():
        return False, None
    try:
        with get_db_connection() as conn:
            ensure_sessions_table(conn)
            with conn.cursor() as cur:
                cur.execute(
                    """
                    SELECT username, expires_epoch, expires_at
                    FROM user_sessions
                    WHERE token_hash = %s;
                    """,
                    (token_hash,),
                )
                row = cur.fetchone()
                if row is None:
                    return True, None
                username, expires_epoch, expires_at = row
                if float(expires_epoch) <= now:
                    cur.execute("DELETE FROM user_sessions WHERE token_hash = %s;", (token_hash,))
                    return True, None
                return True, {
                    "username": username,
                    "expires": float(expires_epoch),
                    "expires_at": expires_at,
                }
    except (DatabaseUnavailableError, psycopg2.Error):
        return False, None


def _revoke_session_db(token_hash: str) -> bool:
    """尝试从 PostgreSQL 删除会话；数据库不可用时返回 False。"""
    if not _should_use_db_sessions():
        return False
    try:
        with get_db_connection() as conn:
            ensure_sessions_table(conn)
            with conn.cursor() as cur:
                cur.execute("DELETE FROM user_sessions WHERE token_hash = %s;", (token_hash,))
        return True
    except (DatabaseUnavailableError, psycopg2.Error):
        return False


def _authenticate_admin(username: str, password: str, *, allow_missing_config: bool) -> dict | None:
    """校验默认管理员账号；仅当配置了 RBAC 用户时允许管理员密码未配置。"""
    try:
        expected_user, salt, expected_digest = _load_configured_credentials()
    except AuthConfigError:
        if allow_missing_config:
            return None
        raise
    user_ok = hmac.compare_digest(username, expected_user)
    pass_ok = _verify_password(password, salt, expected_digest)
    if user_ok and pass_ok:
        return {"username": expected_user, "role": "admin"}
    return None


def authenticate_user(username: str, password: str) -> dict | None:
    """核对账号密码并返回 {username, role}；默认管理员恒为 admin，其次匹配 RBAC_USERS_JSON。"""
    clean_user = str(username or "").strip()
    rbac_users = _load_rbac_users()
    admin = _authenticate_admin(clean_user, password, allow_missing_config=bool(rbac_users))
    if admin is not None:
        return admin
    for entry in rbac_users:
        # 为每个 RBAC 用户派生固定盐，既不落明文比较也无需持久化盐值
        salt = hashlib.sha256(f"chargelink-rbac:{entry['username']}".encode("utf-8")).digest()[:16]
        expected_digest = hashlib.pbkdf2_hmac(
            "sha256", entry["password"].encode("utf-8"), salt, PASSWORD_ITERATIONS
        )
        user_ok = hmac.compare_digest(clean_user, entry["username"])
        pass_ok = _verify_password(password, salt, expected_digest)
        if user_ok and pass_ok:
            return {"username": entry["username"], "role": entry["role"]}
    return None


def _normalize_role(role: str, *, fallback: str = "viewer") -> str:
    value = str(role or "").strip().lower()
    return value if value in VALID_ROLES else fallback


def create_session(username: str, role: str = "admin") -> tuple[str, dict]:
    """签发新的服务端会话并返回 (原始 token, 含 role/permissions 的会话信息)。"""
    if isinstance(username, dict):
        role = username.get("role") or role
        username = username.get("username") or ""
    clean_user = str(username or "").strip()
    clean_role = _normalize_role(role, fallback="viewer")
    token = secrets.token_urlsafe(32)
    now = time.time()
    expires_at = now + SESSION_SECONDS
    session_data = {
        "username": clean_user,
        "role": clean_role,
        "permissions": permissions_for_role(clean_role),
        "expires": expires_at,
        "expires_at": datetime.fromtimestamp(expires_at, timezone.utc).isoformat(),
    }
    token_hash = _hash_token(token)

    # 持久化到数据库的同时在进程内保留一份热缓存，避免数据库短暂抖动或恢复切换时引发会话脑裂
    _persist_session_db(token_hash, session_data, now)
    with _lock:
        _cleanup_expired_locked(now)
        _sessions[token_hash] = session_data

    return token, session_data


def verify_and_create_session(username: str, password: str) -> tuple[str, dict]:
    """核对账号密码并签发新的服务端会话，返回 (原始 token, 会话信息字典)。"""
    user = authenticate_user(username, password)
    if user is None:
        raise AuthUnauthorizedError("用户名或密码错误")
    return create_session(user["username"], user["role"])


def _resolve_role_for_username(username: str) -> str:
    """为未携带 role 的历史会话补齐角色：默认管理员优先，其次查 RBAC_USERS_JSON。"""
    clean_user = str(username or "").strip()
    admin_user = os.environ.get("ADMIN_USERNAME", "admin").strip() or "admin"
    if clean_user == admin_user:
        return "admin"
    for entry in _load_rbac_users():
        if entry["username"] == clean_user:
            return entry["role"]
    # 最小权限 fail-closed：未知用户名（如被移出 RBAC_USERS_JSON 的旧会话）一律降级为只读
    return "viewer"


def _with_role_permissions(session: dict | None) -> dict | None:
    if not isinstance(session, dict):
        return None
    role = session.get("role")
    if role not in VALID_ROLES:
        role = _resolve_role_for_username(session.get("username", ""))
    return {
        **session,
        "role": role,
        "permissions": permissions_for_role(role),
    }


def read_session_by_token(token: str) -> dict | None:
    """按原始 session token 读取并验证会话；不存在、格式非法或已过期返回 None。"""
    if not token or len(token) > 256:
        return None

    now = time.time()
    token_hash = _hash_token(token)
    used_db, db_session = _read_session_db(token_hash, now)
    if used_db and db_session is not None:
        enriched = _with_role_permissions(db_session)
        with _lock:
            _sessions[token_hash] = enriched
        return enriched

    with _lock:
        _cleanup_expired_locked(now)
        return _with_role_permissions(_sessions.get(token_hash))


def get_session(token: str) -> dict | None:
    """别名：读取并校验会话（含 role 与 permissions）。"""
    return read_session_by_token(token)


def revoke_session_by_token(token: str) -> None:
    """按原始 session token 吊销服务端会话记录。"""
    if not token:
        return
    token_hash = _hash_token(token)
    _revoke_session_db(token_hash)
    with _lock:
        _sessions.pop(token_hash, None)


def clear_all_sessions_for_test() -> None:
    """仅供自动化测试重置内存会话状态使用。"""
    with _lock:
        _sessions.clear()
