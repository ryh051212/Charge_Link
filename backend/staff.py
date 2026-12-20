"""外业人员独立认证、审批和同事务派单校验，不复用桌面管理员会话。"""
from datetime import datetime, timedelta, timezone
import hashlib
import secrets
import threading
from typing import Literal

from fastapi import HTTPException
from psycopg2.extensions import STATUS_READY

Role = Literal["ops", "survey"]
Status = Literal["pending", "active", "rejected", "disabled"]
TRANSITIONS = {
    "pending": {"active", "rejected"},
    "active": {"disabled"},
    "disabled": {"active"},
    "rejected": {"active"},
}

_SCHEMA = """
CREATE TABLE IF NOT EXISTS mobile_staff_users (
    staff_id VARCHAR(40) PRIMARY KEY,
    username VARCHAR(32) NOT NULL,
    username_norm VARCHAR(32) NOT NULL UNIQUE,
    display_name VARCHAR(40) NOT NULL DEFAULT '',
    role VARCHAR(16) NOT NULL CHECK (role IN ('ops', 'survey')),
    team VARCHAR(60) NOT NULL DEFAULT '',
    phone_masked VARCHAR(24) NOT NULL DEFAULT '',
    password_salt VARCHAR(64) NOT NULL,
    password_hash VARCHAR(128) NOT NULL,
    status VARCHAR(16) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'active', 'disabled', 'rejected')),
    approved_by VARCHAR(60) NOT NULL DEFAULT '',
    approved_at TIMESTAMPTZ,
    review_note VARCHAR(200) NOT NULL DEFAULT '',
    device_id VARCHAR(80) NOT NULL DEFAULT '',
    last_seen_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_mobile_staff_role_status
    ON mobile_staff_users (role, status, created_at DESC);
CREATE TABLE IF NOT EXISTS mobile_staff_sessions (
    token_hash VARCHAR(64) PRIMARY KEY,
    staff_id VARCHAR(40) NOT NULL REFERENCES mobile_staff_users(staff_id) ON DELETE CASCADE,
    expires_epoch DOUBLE PRECISION NOT NULL,
    expires_at TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_mobile_staff_sessions_expires
    ON mobile_staff_sessions (expires_epoch);
"""
_schema_lock = threading.Lock()
_ready_dsns: set[str] = set()
# 查询和序列化共用白名单，不能把登录凭据、设备号或规范化账号带进 SSE。
_PUBLIC = (
    "staff_id", "username", "display_name", "role", "team", "phone_masked", "status",
    "approved_by", "approved_at", "review_note", "last_seen_at", "created_at", "updated_at",
)
_COLUMNS = ", ".join(_PUBLIC)


def ensure_staff_tables(conn):
    dsn = conn.dsn
    with _schema_lock:
        if dsn in _ready_dsns:
            return
        # 仅在空闲连接上独立提交建表，防止首次请求被拒回滚后缓存误报已建表。
        idle = conn.status == STATUS_READY
        with conn.cursor() as cur:
            cur.execute(_SCHEMA)
        if idle:
            conn.commit()
            _ready_dsns.add(dsn)


def _public(row):
    return {
        key: value.isoformat() if isinstance(value, datetime) else value
        for key, value in zip(_PUBLIC, row)
    }


def _password_hash(password: str, salt: str) -> str:
    return hashlib.pbkdf2_hmac("sha256", password.encode(), bytes.fromhex(salt), 120_000).hex()


def _token_hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def _issue_token(cur, staff_id: str) -> str:
    token = secrets.token_urlsafe(32)
    now = datetime.now(timezone.utc)
    expires = now + timedelta(days=7)
    cur.execute("DELETE FROM mobile_staff_sessions WHERE expires_epoch <= %s", (now.timestamp(),))
    cur.execute(
        """INSERT INTO mobile_staff_sessions (token_hash, staff_id, expires_epoch, expires_at)
           VALUES (%s, %s, %s, %s)""",
        (_token_hash(token), staff_id, expires.timestamp(), expires.isoformat()),
    )
    return token


def register(conn, *, username, password, role, display_name="", phone="", team="", device_id=""):
    ensure_staff_tables(conn)
    salt = secrets.token_hex(16)
    digits = "".join(ch for ch in phone if ch.isdigit())
    masked = "***" + digits[-4:] if len(digits) >= 7 else ""
    with conn.cursor() as cur:
        cur.execute(
            f"""INSERT INTO mobile_staff_users
                (staff_id, username, username_norm, display_name, role, team, phone_masked,
                 password_salt, password_hash, device_id, last_seen_at)
                VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,NOW())
                ON CONFLICT (username_norm) DO NOTHING RETURNING {_COLUMNS}""",
            ("stf_" + secrets.token_hex(12), username, username.lower(), display_name.strip() or username,
             role, team.strip(), masked, salt, _password_hash(password, salt), device_id.strip()),
        )
        row = cur.fetchone()
        if not row:
            raise HTTPException(409, "账号已存在")
        return _public(row), _issue_token(cur, row[0])


def login(conn, *, username, password, device_id=""):
    ensure_staff_tables(conn)
    with conn.cursor() as cur:
        cur.execute(
            """SELECT staff_id, password_salt, password_hash, status, review_note
               FROM mobile_staff_users WHERE username_norm = %s FOR UPDATE""",
            (username.lower(),),
        )
        row = cur.fetchone()
        digest = _password_hash(password, row[1] if row else "00" * 16)
        if not row or not secrets.compare_digest(digest, row[2]):
            raise HTTPException(401, "账号或密码错误")
        if row[3] in {"disabled", "rejected"}:
            reason = "账号已停用" if row[3] == "disabled" else "注册已驳回"
            raise HTTPException(403, f"{reason}：{row[4]}" if row[4] else reason)
        cur.execute(
            f"""UPDATE mobile_staff_users SET last_seen_at = NOW(), device_id = COALESCE(NULLIF(%s, ''), device_id)
                WHERE staff_id = %s RETURNING {_COLUMNS}""",
            (device_id.strip(), row[0]),
        )
        return _public(cur.fetchone()), _issue_token(cur, row[0])


def current(conn, token: str, role: Role | None = None):
    if not token:
        raise HTTPException(401, "请先登录外业账号")
    ensure_staff_tables(conn)
    with conn.cursor() as cur:
        cur.execute(
            f"""SELECT {_COLUMNS} FROM mobile_staff_users
                WHERE staff_id = (SELECT staff_id FROM mobile_staff_sessions
                    WHERE token_hash = %s AND expires_epoch > EXTRACT(EPOCH FROM clock_timestamp()))
                FOR SHARE""",
            (_token_hash(token),),
        )
        row = cur.fetchone()
    if not row:
        raise HTTPException(401, "外业会话已失效")
    person = _public(row)
    if role and (person["role"] != role or person["status"] != "active"):
        raise HTTPException(403, "请使用已确认且角色匹配的外业账号")
    return person


def logout(conn, token: str):
    ensure_staff_tables(conn)
    with conn.cursor() as cur:
        cur.execute("DELETE FROM mobile_staff_sessions WHERE token_hash = %s", (_token_hash(token),))


def counts(conn):
    result = {status: 0 for status in TRANSITIONS}
    by_role = {role: result.copy() for role in ("ops", "survey")}
    with conn.cursor() as cur:
        cur.execute("SELECT role, status, COUNT(*) FROM mobile_staff_users GROUP BY role, status")
        for role, status, n in cur.fetchall():
            result[status] += n
            by_role[role][status] = n
    return {**result, "by_role": by_role}


def list_staff(conn, role: Role | None, status: Status | None):
    ensure_staff_tables(conn)
    with conn.cursor() as cur:
        cur.execute(
            f"""SELECT {_COLUMNS} FROM mobile_staff_users
                WHERE (%s IS NULL OR role = %s) AND (%s IS NULL OR status = %s)
                ORDER BY created_at DESC, staff_id""",
            (role, role, status, status),
        )
        return [_public(row) for row in cur.fetchall()]


def review(conn, staff_id: str, changes: dict, reviewer: str):
    if not changes or any(value is None for value in changes.values()):
        raise HTTPException(422, "请指定非空的审核或编辑字段")
    ensure_staff_tables(conn)
    with conn.cursor() as cur:
        cur.execute("SELECT status FROM mobile_staff_users WHERE staff_id = %s FOR UPDATE", (staff_id,))
        row = cur.fetchone()
        if not row:
            return None
        fields = []
        values = []
        status = changes.get("status")
        if status:
            if status not in TRANSITIONS[row[0]]:
                raise HTTPException(422, "当前人员状态不允许此操作")
            fields.extend(["status = %s", "approved_by = %s", "approved_at = NOW()"])
            values.extend([status, reviewer[:60]])
            changes = {"review_note": "", **changes}
            if status in {"disabled", "rejected"}:
                cur.execute("DELETE FROM mobile_staff_sessions WHERE staff_id = %s", (staff_id,))
        for key in ("display_name", "team", "review_note"):
            if key in changes:
                value = changes[key].strip()
                if key == "display_name" and not value:
                    raise HTTPException(422, "姓名不能为空")
                fields.append(f"{key} = %s")
                values.append(value)
        cur.execute(
            f"""UPDATE mobile_staff_users SET {", ".join(fields)}, updated_at = NOW()
                WHERE staff_id = %s RETURNING {_COLUMNS}""",
            (*values, staff_id),
        )
        return _public(cur.fetchone())


def require_assignee(conn, staff_id: str | None, role: Role):
    """持有人员行共享锁直到任务提交，避免审批停用与写入之间的竞态。"""
    staff_id = (staff_id or "").strip()
    if not staff_id:
        raise HTTPException(422, "必须指定受派人员")
    ensure_staff_tables(conn)
    with conn.cursor() as cur:
        cur.execute(
            """SELECT display_name FROM mobile_staff_users
               WHERE staff_id = %s AND role = %s AND status = 'active' FOR SHARE""",
            (staff_id, role),
        )
        row = cur.fetchone()
    if not row:
        raise HTTPException(422, "受派人员不存在、未启用或角色不匹配，请刷新人员列表")
    return staff_id, row[0]
