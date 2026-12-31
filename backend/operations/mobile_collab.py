"""移动端 × PC 端协同业务（到站决策调度 & 外业实景勘察）的 PostgreSQL 数据访问层。

设计要点：
1. 独立维护 `mobile_dispatch_tasks`（PC/运维下发到站决策与车主领券回执）与
   `mobile_field_surveys`（勘察端水印实景采点、枪数核验与 PC 端审核入库状态）；
2. 全部 SQL 采用 psycopg2 的 %s 参数化占位符，防 SQL 注入；
3. 首次访问按连接 DSN 单次幂等建表与建索引，兼容单测假连接对象。
"""
from __future__ import annotations

from datetime import datetime
import json
from pathlib import Path
import threading
from typing import Any

from backend.operations.error_reports_bridge import PROTOCOL_VERSION, is_task_row_id, now_iso

_collab_schema_lock = threading.Lock()
_collab_schema_dsns: set[str] = set()

VALID_SURVEY_STATUSES = ("DISPATCHED", "SUBMITTED", "APPROVED", "REJECTED")
VALID_BAY_LOCK_STATUSES = ("ACTIVE", "CHECKED_IN", "RELEASED", "TRANSFERRED")
VALID_SURVEY_TASK_TYPES = (
    "FIELD_SUBMIT",
    "PROSPECT_DISPATCH",
    "candidate_plot",
    "existing_station",
    "epc_quick",
)
# 与前端 fieldSurveyReflow.js 的 GEOFENCE_LIMIT_M 保持一致
GEOFENCE_LIMIT_M = 25.0
_SURVEY_TASK_TYPE_ALIASES = {
    "field_submit": "FIELD_SUBMIT",
    "prospect_dispatch": "PROSPECT_DISPATCH",
    "prospect_verify": "PROSPECT_DISPATCH",
    "candidate_plot": "candidate_plot",
    "existing_station": "existing_station",
    "epc_quick": "epc_quick",
}
# 用于区分「调用方未传字段」与「显式传 None 清空」
SURVEY_FIELD_UNSET = object()

CREATE_COLLAB_TABLES_SQL = """
CREATE TABLE IF NOT EXISTS mobile_dispatch_tasks (
    id SERIAL PRIMARY KEY,
    ticket_ref VARCHAR(40) NOT NULL DEFAULT '',
    active BOOLEAN NOT NULL DEFAULT TRUE,
    from_station VARCHAR(120) NOT NULL DEFAULT '',
    to_station VARCHAR(120) NOT NULL DEFAULT '',
    bay_id VARCHAR(30) NOT NULL DEFAULT '',
    load_pct INTEGER NOT NULL DEFAULT 90,
    wait_min INTEGER NOT NULL DEFAULT 20,
    save_min INTEGER NOT NULL DEFAULT 15,
    voucher_yuan INTEGER NOT NULL DEFAULT 8,
    reason TEXT NOT NULL DEFAULT '',
    operator VARCHAR(60) NOT NULL DEFAULT 'PC 调度中心',
    driver_ack_action VARCHAR(20) NOT NULL DEFAULT '',
    driver_ack_id VARCHAR(60) NOT NULL DEFAULT '',
    driver_acked_at TIMESTAMPTZ,
    dispatch_kind VARCHAR(30) NOT NULL DEFAULT 'REROUTE',
    linked_task_id VARCHAR(40) NOT NULL DEFAULT '',
    spatial_snapshot_json TEXT NOT NULL DEFAULT '{}',
    pushed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE mobile_dispatch_tasks ADD COLUMN IF NOT EXISTS dispatch_kind VARCHAR(30) NOT NULL DEFAULT 'REROUTE';
ALTER TABLE mobile_dispatch_tasks ADD COLUMN IF NOT EXISTS linked_task_id VARCHAR(40) NOT NULL DEFAULT '';
ALTER TABLE mobile_dispatch_tasks ADD COLUMN IF NOT EXISTS spatial_snapshot_json TEXT NOT NULL DEFAULT '{}';

ALTER TABLE mobile_dispatch_tasks ADD COLUMN IF NOT EXISTS target_device_id VARCHAR(80) NOT NULL DEFAULT '';
ALTER TABLE mobile_dispatch_tasks ADD COLUMN IF NOT EXISTS decision_payload_json TEXT NOT NULL DEFAULT '{}';
ALTER TABLE mobile_dispatch_tasks ADD COLUMN IF NOT EXISTS chosen_option VARCHAR(20) NOT NULL DEFAULT '';
UPDATE mobile_dispatch_tasks SET active = FALSE WHERE active AND dispatch_kind = 'REROUTE';
CREATE INDEX IF NOT EXISTS idx_mobile_dispatch_active_pushed
    ON mobile_dispatch_tasks (active, pushed_at DESC, id DESC);

CREATE TABLE IF NOT EXISTS mobile_field_surveys (
    id SERIAL PRIMARY KEY,
    survey_id VARCHAR(40) NOT NULL DEFAULT '',
    station_id VARCHAR(80) NOT NULL DEFAULT '',
    station_name VARCHAR(120) NOT NULL DEFAULT '',
    lng DOUBLE PRECISION,
    lat DOUBLE PRECISION,
    dc_count INTEGER NOT NULL DEFAULT 0,
    ac_count INTEGER NOT NULL DEFAULT 0,
    s08_dc INTEGER NOT NULL DEFAULT 0,
    s08_ac INTEGER NOT NULL DEFAULT 0,
    tags_json TEXT NOT NULL DEFAULT '[]',
    note TEXT NOT NULL DEFAULT '',
    surveyor_id VARCHAR(60) NOT NULL DEFAULT '',
    photo_urls_json TEXT NOT NULL DEFAULT '[]',
    status VARCHAR(20) NOT NULL DEFAULT 'SUBMITTED',
    review_note TEXT NOT NULL DEFAULT '',
    reviewed_by VARCHAR(60) NOT NULL DEFAULT '',
    reviewed_at TIMESTAMPTZ,
    task_type VARCHAR(30) NOT NULL DEFAULT 'FIELD_SUBMIT',
    checklist_json TEXT NOT NULL DEFAULT '[]',
    pc_note TEXT NOT NULL DEFAULT '',
    linked_task_id VARCHAR(40) NOT NULL DEFAULT '',
    spatial_snapshot_json TEXT NOT NULL DEFAULT '{}',
    plot_survey_json TEXT NOT NULL DEFAULT '{}',
    gps_offset_m DOUBLE PRECISION,
    reject_reason TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE mobile_field_surveys ADD COLUMN IF NOT EXISTS assignee_staff_id VARCHAR(40) NOT NULL DEFAULT '';
ALTER TABLE mobile_field_surveys ALTER COLUMN surveyor_id SET DEFAULT '';
ALTER TABLE mobile_field_surveys ADD COLUMN IF NOT EXISTS task_type VARCHAR(30) NOT NULL DEFAULT 'FIELD_SUBMIT';
ALTER TABLE mobile_field_surveys ADD COLUMN IF NOT EXISTS checklist_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE mobile_field_surveys ADD COLUMN IF NOT EXISTS pc_note TEXT NOT NULL DEFAULT '';
ALTER TABLE mobile_field_surveys ADD COLUMN IF NOT EXISTS linked_task_id VARCHAR(40) NOT NULL DEFAULT '';
ALTER TABLE mobile_field_surveys ADD COLUMN IF NOT EXISTS spatial_snapshot_json TEXT NOT NULL DEFAULT '{}';
ALTER TABLE mobile_field_surveys ADD COLUMN IF NOT EXISTS plot_survey_json TEXT NOT NULL DEFAULT '{}';
ALTER TABLE mobile_field_surveys ADD COLUMN IF NOT EXISTS gps_offset_m DOUBLE PRECISION;
ALTER TABLE mobile_field_surveys ADD COLUMN IF NOT EXISTS reject_reason TEXT NOT NULL DEFAULT '';

CREATE UNIQUE INDEX IF NOT EXISTS idx_mobile_field_surveys_survey_id
    ON mobile_field_surveys (survey_id)
    WHERE survey_id <> '';
CREATE INDEX IF NOT EXISTS idx_mobile_field_surveys_status_created
    ON mobile_field_surveys (status, created_at DESC, id DESC);

CREATE TABLE IF NOT EXISTS mobile_bay_locks (
    id SERIAL PRIMARY KEY,
    lock_code VARCHAR(40) NOT NULL DEFAULT '',
    station_id VARCHAR(80) NOT NULL DEFAULT '',
    station_name VARCHAR(120) NOT NULL DEFAULT '',
    bay_id VARCHAR(30) NOT NULL DEFAULT '',
    plate VARCHAR(30) NOT NULL DEFAULT '',
    driver_id VARCHAR(60) NOT NULL DEFAULT 'owner_weidu_01',
    source VARCHAR(80) NOT NULL DEFAULT '车主移动端锁桩',
    eta_min INTEGER NOT NULL DEFAULT 8,
    remain_min INTEGER NOT NULL DEFAULT 15,
    status VARCHAR(20) NOT NULL DEFAULT 'ACTIVE',
    linked_task_id VARCHAR(40) NOT NULL DEFAULT '',
    note TEXT NOT NULL DEFAULT '',
    spatial_snapshot_json TEXT NOT NULL DEFAULT '{}',
    expires_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '15 minutes'),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_mobile_bay_locks_code
    ON mobile_bay_locks (lock_code)
    WHERE lock_code <> '';
CREATE INDEX IF NOT EXISTS idx_mobile_bay_locks_status_created
    ON mobile_bay_locks (status, created_at DESC, id DESC);
"""

_DISPATCH_COLUMNS = (
    "id",
    "ticket_ref",
    "active",
    "from_station",
    "to_station",
    "bay_id",
    "load_pct",
    "wait_min",
    "save_min",
    "voucher_yuan",
    "reason",
    "operator",
    "driver_ack_action",
    "driver_ack_id",
    "driver_acked_at",
    "dispatch_kind",
    "linked_task_id",
    "spatial_snapshot_json",
    "target_device_id",
    "decision_payload_json",
    "chosen_option",
    "pushed_at",
    "updated_at",
)

_SURVEY_COLUMNS = (
    "id",
    "survey_id",
    "station_id",
    "station_name",
    "lng",
    "lat",
    "dc_count",
    "ac_count",
    "s08_dc",
    "s08_ac",
    "tags_json",
    "note",
    "surveyor_id",
    "assignee_staff_id",
    "photo_urls_json",
    "status",
    "review_note",
    "reviewed_by",
    "reviewed_at",
    "task_type",
    "checklist_json",
    "pc_note",
    "linked_task_id",
    "spatial_snapshot_json",
    "plot_survey_json",
    "gps_offset_m",
    "reject_reason",
    "created_at",
    "updated_at",
)

_BAY_LOCK_COLUMNS = (
    "id",
    "lock_code",
    "station_id",
    "station_name",
    "bay_id",
    "plate",
    "driver_id",
    "source",
    "eta_min",
    "remain_min",
    "status",
    "linked_task_id",
    "note",
    "spatial_snapshot_json",
    "expires_at",
    "created_at",
    "updated_at",
)


def _safe_json_dict(raw: Any) -> dict[str, Any]:
    if isinstance(raw, dict):
        return raw
    if not raw:
        return {}
    try:
        parsed = json.loads(str(raw))
        return parsed if isinstance(parsed, dict) else {}
    except Exception:
        return {}


def _safe_json_list(raw: Any) -> list[Any]:
    if isinstance(raw, list):
        return raw
    if not raw:
        return []
    try:
        parsed = json.loads(str(raw))
        return parsed if isinstance(parsed, list) else []
    except Exception:
        return []


def _iso_or_empty(val: Any) -> str:
    if val is None:
        return ""
    return val.isoformat() if hasattr(val, "isoformat") else str(val)


def normalize_survey_task_type(value: Any) -> str:
    """统一踏勘任务类型：兼容大小写与旧值 PROSPECT_VERIFY，未知值保留大写兜底。"""
    raw = str(value or "").strip()
    if not raw:
        return "FIELD_SUBMIT"
    mapped = _SURVEY_TASK_TYPE_ALIASES.get(raw.lower())
    if mapped:
        return mapped
    return raw.upper()[:30]


def _normalize_gps_offset_m(value: Any) -> float | None:
    """定位偏移米数：None 保持缺失，0.0 是有效值不得被当作缺失丢弃。"""
    if value is None:
        return None
    return float(value)


def _normalize_plot_survey(value: Any) -> dict[str, Any]:
    if isinstance(value, dict):
        return value
    if isinstance(value, str) and value.strip():
        return _safe_json_dict(value)
    return {}


def ensure_mobile_collab_tables(conn) -> None:
    """确保双端调度与外业勘察表存在；同一真实库连接按进程单次执行。"""
    dsn = getattr(conn, "dsn", None)
    if isinstance(dsn, str) and dsn:
        with _collab_schema_lock:
            if dsn in _collab_schema_dsns:
                return
            with conn.cursor() as cur:
                cur.execute(CREATE_COLLAB_TABLES_SQL)
            _collab_schema_dsns.add(dsn)
        return
    with conn.cursor() as cur:
        cur.execute(CREATE_COLLAB_TABLES_SQL)


# =====================================================================
# 1. 到站决策调度（PC / 运维 -> 车主）
# =====================================================================


def _row_to_dispatch_dict(row: tuple) -> dict[str, Any]:
    (
        task_id,
        ticket_ref,
        active,
        from_station,
        to_station,
        bay_id,
        load_pct,
        wait_min,
        save_min,
        voucher_yuan,
        reason,
        operator,
        ack_action,
        ack_driver_id,
        acked_at,
        dispatch_kind,
        linked_task_id,
        spatial_snapshot_json,
        target_device_id,
        decision_payload_json,
        chosen_option,
        pushed_at,
        updated_at,
    ) = row
    driver_ack = None
    if ack_action:
        driver_ack = {
            "action": ack_action,
            "driver_id": ack_driver_id or "owner_1388821",
            "acked_at": _iso_or_empty(acked_at),
        }
    return {
        "protocol": PROTOCOL_VERSION,
        "id": int(task_id),
        "active": bool(active),
        "ticket_ref": ticket_ref or f"SSE-{int(task_id):04d}",
        "from_station": from_station or "",
        "to_station": to_station or "",
        "bay_id": bay_id or "",
        "load_pct": int(load_pct or 0),
        "wait_min": int(wait_min or 0),
        "save_min": int(save_min or 0),
        "voucher_yuan": int(voucher_yuan or 0),
        "reason": reason or "",
        "operator": operator or "PC 调度中心",
        "dispatch_kind": (dispatch_kind or "REROUTE").upper(),
        "linked_task_id": linked_task_id or "",
        "spatial_snapshot": _safe_json_dict(spatial_snapshot_json),
        "target_device_id": target_device_id,
        "decision_payload": _safe_json_dict(decision_payload_json),
        "chosen_option": chosen_option,
        "pushed_at": _iso_or_empty(pushed_at),
        "updated_at": _iso_or_empty(updated_at),
        "driver_ack": driver_ack,
    }


def default_idle_dispatch() -> dict[str, Any]:
    return {
        "protocol": PROTOCOL_VERSION,
        "id": 0,
        "active": False,
        "ticket_ref": "",
        "from_station": "",
        "to_station": "",
        "bay_id": "",
        "load_pct": 0,
        "wait_min": 0,
        "save_min": 0,
        "voucher_yuan": 0,
        "reason": "",
        "operator": "PC 调度中心",
        "dispatch_kind": "RECOMMEND",
        "linked_task_id": "",
        "spatial_snapshot": {},
        "pushed_at": now_iso(),
        "updated_at": now_iso(),
        "driver_ack": None,
    }


def get_latest_dispatch(conn, device_id: str | None = None) -> dict[str, Any]:
    """读取最近一条调度指令（供手机端初始化与 PC 调度台状态卡片展示）。"""
    ensure_mobile_collab_tables(conn)
    cols_sql = ", ".join(_DISPATCH_COLUMNS)
    with conn.cursor() as cur:
        cur.execute(
            f"""
            SELECT {cols_sql}
            FROM mobile_dispatch_tasks
            WHERE active AND (%s OR target_device_id IN ('', %s))
            ORDER BY (target_device_id <> '' AND chosen_option = '') DESC, pushed_at DESC, id DESC
            LIMIT 1;
            """, (device_id is None, device_id or ""),
        )
        row = cur.fetchone()
    return _row_to_dispatch_dict(row) if row else default_idle_dispatch()


def list_dispatch_history(conn, *, limit: int = 30) -> list[dict[str, Any]]:
    """读取最近调度下发与车主领券回执历史。"""
    ensure_mobile_collab_tables(conn)
    cols_sql = ", ".join(_DISPATCH_COLUMNS)
    with conn.cursor() as cur:
        cur.execute(
            f"""
            SELECT {cols_sql}
            FROM mobile_dispatch_tasks
            ORDER BY pushed_at DESC, id DESC
            LIMIT %s;
            """,
            (limit,),
        )
        rows = cur.fetchall()
    return [_row_to_dispatch_dict(r) for r in rows]


def create_dispatch_task(
    conn,
    *,
    from_station: str,
    to_station: str,
    bay_id: str = "",
    load_pct: int = 92,
    wait_min: int = 22,
    save_min: int = 16,
    voucher_yuan: int = 8,
    reason: str = "",
    operator: str = "PC 调度中心",
    ticket_ref: str = "",
    dispatch_kind: str,
    target_device_id: str = "",
    decision_payload: dict[str, Any] | None = None,
    linked_task_id: str = "",
    spatial_snapshot: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """同一设备只保留一条有效决策，独立于公共通知。"""
    ensure_mobile_collab_tables(conn)
    clean_ref = ticket_ref.strip() or f"SSE-{datetime.now().strftime('%H%M%S')[-4:]}"
    clean_bay = bay_id.strip()[:30]
    clean_kind = dispatch_kind.strip().upper()
    if clean_kind not in {"ARRIVAL_DECISION", "RECOMMEND", "OFFPEAK"}:
        raise ValueError("不支持此调度类型")
    clean_reason = reason.strip() or "站点服务通知"
    snap_json = json.dumps(spatial_snapshot or {}, ensure_ascii=False)
    cols_sql = ", ".join(_DISPATCH_COLUMNS)
    with conn.cursor() as cur:
        # 串行化同设备的替换，避免同时推送时出现两张有效卡片。
        cur.execute("SELECT pg_advisory_xact_lock(hashtext(%s))", (target_device_id,))
        cur.execute(
            "UPDATE mobile_dispatch_tasks SET active = FALSE, updated_at = NOW() WHERE active AND target_device_id = %s",
            (target_device_id,),
        )
        cur.execute(
            f"""
            INSERT INTO mobile_dispatch_tasks (
                ticket_ref, active, from_station, to_station, bay_id,
                load_pct, wait_min, save_min, voucher_yuan, reason, operator,
                dispatch_kind, linked_task_id, spatial_snapshot_json, target_device_id, decision_payload_json,
                pushed_at, updated_at
            )
            VALUES (%s, TRUE, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, NOW(), NOW())
            RETURNING {cols_sql};
            """,
            (
                clean_ref[:40],
                from_station.strip()[:120],
                to_station.strip()[:120],
                clean_bay,
                max(10, min(100, int(load_pct))),
                max(0, min(120, int(wait_min))),
                max(0, min(90, int(save_min))),
                max(0, min(50, int(voucher_yuan))),
                clean_reason[:240],
                operator.strip()[:60] or "PC 调度中心",
                clean_kind,
                str(linked_task_id or "").strip()[:40],
                snap_json,
                target_device_id,
                json.dumps(decision_payload or {}, ensure_ascii=False),
            ),
        )
        row = cur.fetchone()
    return _row_to_dispatch_dict(row)


def ack_active_dispatch(
    conn,
    *,
    action: str = "accepted",
    driver_id: str = "owner_1388821",
    device_id: str = "",
    task_id: int | None = None,
    chosen_option: str = "",
) -> dict[str, Any]:
    """只允许回应仍有效、属于该设备且未回应过的任务。"""
    ensure_mobile_collab_tables(conn)
    norm_action = "dismissed" if str(action).strip().lower() == "dismissed" else "accepted"
    next_active = norm_action != "dismissed" and chosen_option != "stay"
    cols_sql = ", ".join(_DISPATCH_COLUMNS)
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT id FROM mobile_dispatch_tasks
            WHERE active AND target_device_id = %s AND chosen_option = ''
              AND (%s IS NULL OR id = %s)
              AND (%s <> 'transfer' OR decision_payload_json::jsonb ->> 'transfer' IS NOT NULL)
            ORDER BY pushed_at DESC, id DESC LIMIT 1 FOR UPDATE;
            """, (device_id, task_id, task_id, chosen_option),
        )
        hit = cur.fetchone()
        if not hit:
            return default_idle_dispatch()
        cur.execute(
            f"""
            UPDATE mobile_dispatch_tasks
            SET active = %s,
                chosen_option = %s,
                driver_ack_action = %s,
                driver_ack_id = %s,
                driver_acked_at = NOW(),
                updated_at = NOW()
            WHERE id = %s
            RETURNING {cols_sql};
            """,
            (next_active, chosen_option, norm_action, (driver_id or "owner_1388821").strip()[:60], int(hit[0])),
        )
        row = cur.fetchone()
    return _row_to_dispatch_dict(row) if row else default_idle_dispatch()


def cancel_dispatch_task(conn, task_id: int | None = None) -> dict[str, Any]:
    """PC 端撤销当前生效的调度。"""
    ensure_mobile_collab_tables(conn)
    cols_sql = ", ".join(_DISPATCH_COLUMNS)
    with conn.cursor() as cur:
        if task_id is not None:
            cur.execute(
                f"""
                UPDATE mobile_dispatch_tasks
                SET active = FALSE, updated_at = NOW()
                WHERE id = %s AND active
                RETURNING {cols_sql};
                """,
                (int(task_id),),
            )
            row = cur.fetchone()
            return _row_to_dispatch_dict(row) if row else default_idle_dispatch()
        cur.execute("UPDATE mobile_dispatch_tasks SET active = FALSE, updated_at = NOW() WHERE active AND target_device_id = '';")
    return get_latest_dispatch(conn)


# =====================================================================
# 2. 外业实景勘察（勘察端采点 -> PC 审核入库）
# =====================================================================


def _format_survey_id(row_id: int, created_at: Any) -> str:
    mmdd = created_at.strftime("%m%d") if isinstance(created_at, datetime) else datetime.now().strftime("%m%d")
    return f"SV-{mmdd}-{row_id:03d}"


def _row_to_survey_dict(row: tuple) -> dict[str, Any]:
    (
        row_id,
        survey_id,
        station_id,
        station_name,
        lng,
        lat,
        dc_count,
        ac_count,
        s08_dc,
        s08_ac,
        tags_json,
        note,
        surveyor_id,
        assignee_staff_id,
        photo_urls_json,
        status,
        review_note,
        reviewed_by,
        reviewed_at,
        task_type,
        checklist_json,
        pc_note,
        linked_task_id,
        spatial_snapshot_json,
        plot_survey_json,
        gps_offset_m,
        reject_reason,
        created_at,
        updated_at,
    ) = row
    norm_status = str(status or "SUBMITTED").upper()
    if norm_status == "VERIFIED":
        norm_status = "APPROVED"
    elif norm_status not in VALID_SURVEY_STATUSES:
        norm_status = "SUBMITTED"
    clean_sid = (survey_id or "").strip() or _format_survey_id(int(row_id), created_at)
    gps_value = _normalize_gps_offset_m(gps_offset_m)
    return {
        "protocol": PROTOCOL_VERSION,
        "id": int(row_id),
        "survey_id": clean_sid,
        "station_id": station_id or "",
        "station_name": station_name or "",
        "lng": float(lng) if lng is not None else None,
        "lat": float(lat) if lat is not None else None,
        "dc_count": int(dc_count or 0),
        "ac_count": int(ac_count or 0),
        "s08_dc": int(s08_dc or 0),
        "s08_ac": int(s08_ac or 0),
        "tags": _safe_json_list(tags_json),
        "note": note or "",
        "surveyor_id": surveyor_id or "",
        "assignee_staff_id": assignee_staff_id or "",
        "photo_urls": _safe_json_list(photo_urls_json),
        "status": norm_status,
        "review_note": review_note or "",
        "reviewed_by": reviewed_by or "",
        "reviewed_at": _iso_or_empty(reviewed_at),
        "task_type": normalize_survey_task_type(task_type),
        "checklist": _safe_json_list(checklist_json),
        "pc_note": pc_note or "",
        "linked_task_id": linked_task_id or "",
        "spatial_snapshot": _safe_json_dict(spatial_snapshot_json),
        "plot_survey": _safe_json_dict(plot_survey_json),
        "gps_offset_m": gps_value,
        "geofence_exceeded": gps_value is not None and gps_value > GEOFENCE_LIMIT_M,
        "reject_reason": reject_reason or "",
        "created_at": _iso_or_empty(created_at),
        "updated_at": _iso_or_empty(updated_at),
    }


def get_field_survey_by_ref(conn, survey_ref: int | str, *, for_update: bool = False) -> dict[str, Any] | None:
    ensure_mobile_collab_tables(conn)
    cols_sql = ", ".join(_SURVEY_COLUMNS)
    ref_str = str(survey_ref).strip()
    with conn.cursor() as cur:
        key = "id" if is_task_row_id(ref_str) else "survey_id"
        lock = " FOR UPDATE" if for_update else ""
        cur.execute(f"SELECT {cols_sql} FROM mobile_field_surveys WHERE {key} = %s{lock}", (ref_str,))
        row = cur.fetchone()
    return _row_to_survey_dict(row) if row else None


def count_pending_field_surveys(conn) -> int:
    ensure_mobile_collab_tables(conn)
    with conn.cursor() as cur:
        cur.execute("SELECT COUNT(*) FROM mobile_field_surveys WHERE status = 'SUBMITTED';")
        row = cur.fetchone()
    return int(row[0] or 0) if row else 0


def list_field_surveys(
    conn,
    *,
    assignee_staff_id: str | None = None,
    status: str | None = None,
    keyword: str | None = None,
    limit: int = 50,
    offset: int = 0,
) -> dict[str, Any]:
    ensure_mobile_collab_tables(conn)
    clauses: list[str] = []
    params: list[Any] = []
    if assignee_staff_id is not None:
        clauses.append("assignee_staff_id = %s")
        params.append(assignee_staff_id)
    clean_status = (status or "").strip().upper()
    if clean_status in VALID_SURVEY_STATUSES:
        clauses.append("status = %s")
        params.append(clean_status)
    if keyword and keyword.strip():
        escaped = keyword.strip().replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
        like = f"%{escaped}%"
        clauses.append(
            "(station_name ILIKE %s OR survey_id ILIKE %s OR note ILIKE %s "
            "OR surveyor_id ILIKE %s OR tags_json ILIKE %s)"
        )
        params.extend([like, like, like, like, like])
    where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""
    cols_sql = ", ".join(_SURVEY_COLUMNS)
    with conn.cursor() as cur:
        cur.execute(f"SELECT COUNT(*) FROM mobile_field_surveys {where_sql};", params)
        total = int(cur.fetchone()[0] or 0)
        cur.execute("SELECT COUNT(*) FROM mobile_field_surveys WHERE status = 'SUBMITTED';")
        pending_count = int(cur.fetchone()[0] or 0)
        cur.execute(
            f"""
            SELECT {cols_sql}
            FROM mobile_field_surveys
            {where_sql}
            ORDER BY CASE WHEN status = 'SUBMITTED' THEN 0 ELSE 1 END, created_at DESC, id DESC
            LIMIT %s OFFSET %s;
            """,
            [*params, limit, offset],
        )
        rows = cur.fetchall()
    return {
        "items": [_row_to_survey_dict(r) for r in rows],
        "total": total,
        "pending_count": pending_count,
        "limit": limit,
        "offset": offset,
    }


def create_field_survey(
    conn,
    *,
    station_id: str = "",
    station_name: str,
    lng: float | None = None,
    lat: float | None = None,
    dc_count: int = 0,
    ac_count: int = 0,
    s08_dc: int = 0,
    s08_ac: int = 0,
    tags: list[str] | None = None,
    note: str = "",
    surveyor_id: str = "",
    assignee_staff_id: str = "",
    photo_urls: list[str] | None = None,
    survey_id: str = "",
    status: str = "SUBMITTED",
    task_type: str = "FIELD_SUBMIT",
    checklist: list[str] | None = None,
    pc_note: str = "",
    linked_task_id: str = "",
    spatial_snapshot: dict[str, Any] | None = None,
    plot_survey: dict[str, Any] | None = None,
    gps_offset_m: float | None = None,
    reject_reason: str = "",
    created_at: str | None = None,
) -> dict[str, Any]:
    ensure_mobile_collab_tables(conn)
    norm_status = str(status or "SUBMITTED").upper()
    if norm_status == "VERIFIED":
        norm_status = "APPROVED"
    elif norm_status not in VALID_SURVEY_STATUSES:
        norm_status = "SUBMITTED"
    norm_task_type = normalize_survey_task_type(task_type)
    # epc_quick 允许免前置派单直接进入待审池
    if norm_task_type == "epc_quick" and norm_status == "DISPATCHED":
        norm_status = "SUBMITTED"
    cols_sql = ", ".join(_SURVEY_COLUMNS)
    ts_expr = "%s" if created_at else "NOW()"
    params: list[Any] = [
        survey_id.strip()[:40],
        station_id.strip()[:80],
        station_name.strip()[:120] or "未命名勘察点",
        lng,
        lat,
        max(0, int(dc_count)),
        max(0, int(ac_count)),
        max(0, int(s08_dc)),
        max(0, int(s08_ac)),
        json.dumps([str(t)[:24] for t in list(tags or [])[:10]], ensure_ascii=False),
        note.strip()[:500],
        surveyor_id.strip()[:60],
        assignee_staff_id,
        json.dumps(list(photo_urls or []), ensure_ascii=False),
        norm_status,
        norm_task_type,
        json.dumps([str(c)[:60] for c in list(checklist or [])[:10]], ensure_ascii=False),
        pc_note.strip()[:500],
        str(linked_task_id or "").strip()[:40],
        json.dumps(spatial_snapshot or {}, ensure_ascii=False),
        json.dumps(_normalize_plot_survey(plot_survey), ensure_ascii=False),
        _normalize_gps_offset_m(gps_offset_m),
        str(reject_reason or "").strip()[:400],
    ]
    if created_at:
        params.extend([created_at, created_at])
    with conn.cursor() as cur:
        cur.execute(
            f"""
            INSERT INTO mobile_field_surveys (
                survey_id, station_id, station_name, lng, lat,
                dc_count, ac_count, s08_dc, s08_ac,
                tags_json, note, surveyor_id, assignee_staff_id, photo_urls_json, status,
                task_type, checklist_json, pc_note, linked_task_id, spatial_snapshot_json,
                plot_survey_json, gps_offset_m, reject_reason,
                created_at, updated_at
            )
            VALUES (
                %s, %s, %s, %s, %s,
                %s, %s, %s, %s,
                %s, %s, %s, %s, %s, %s,
                %s, %s, %s, %s, %s,
                %s, %s, %s,
                {ts_expr}, {ts_expr}
            )
            RETURNING {cols_sql};
            """,
            params,
        )
        row = cur.fetchone()
        rec = _row_to_survey_dict(row)
        if not survey_id.strip():
            gen_sid = _format_survey_id(rec["id"], rec["created_at"])
            cur.execute(
                f"UPDATE mobile_field_surveys SET survey_id = %s WHERE id = %s RETURNING {cols_sql};",
                (gen_sid, rec["id"]),
            )
            row = cur.fetchone()
            rec = _row_to_survey_dict(row)
    return rec


def submit_field_survey_reply(
    conn,
    survey_ref: int | str,
    *,
    dc_count: int = 0,
    ac_count: int = 0,
    tags: list[str] | None = None,
    note: str = "",
    surveyor_id: str = "",
    assignee_staff_id: str = "",
    photo_urls: list[str] | None = None,
    task_type: str | None = None,
    plot_survey: Any = SURVEY_FIELD_UNSET,
    gps_offset_m: Any = SURVEY_FIELD_UNSET,
) -> dict[str, Any] | None:
    """勘察员实地核验回传：回填实测数据与照片，状态流转为 SUBMITTED，保留原 3D spatial_snapshot。"""
    ensure_mobile_collab_tables(conn)
    ref_str = str(survey_ref).strip()
    where_col = "id" if is_task_row_id(ref_str) else "survey_id"
    where_val = ref_str
    cols_sql = ", ".join(_SURVEY_COLUMNS)
    norm_task_type = normalize_survey_task_type(task_type) if task_type is not None else ""
    has_plot_survey = plot_survey is not SURVEY_FIELD_UNSET
    has_gps_offset = gps_offset_m is not SURVEY_FIELD_UNSET
    plot_survey_json = json.dumps(_normalize_plot_survey(plot_survey), ensure_ascii=False)
    gps_value = _normalize_gps_offset_m(gps_offset_m) if has_gps_offset else None
    with conn.cursor() as cur:
        cur.execute(
            f"""
            UPDATE mobile_field_surveys
            SET dc_count = %s,
                ac_count = %s,
                tags_json = %s,
                note = %s,
                assignee_staff_id = COALESCE(NULLIF(%s, ''), assignee_staff_id),
                surveyor_id = CASE WHEN %s <> '' THEN %s ELSE surveyor_id END,
                photo_urls_json = CASE WHEN %s <> '[]' THEN %s ELSE photo_urls_json END,
                task_type = CASE WHEN %s <> '' THEN %s ELSE task_type END,
                plot_survey_json = CASE WHEN %s THEN %s ELSE plot_survey_json END,
                gps_offset_m = CASE WHEN %s THEN %s ELSE gps_offset_m END,
                reject_reason = '',
                status = 'SUBMITTED',
                updated_at = NOW()
            WHERE {where_col} = %s
            RETURNING {cols_sql};
            """,
            (
                max(0, int(dc_count)),
                max(0, int(ac_count)),
                json.dumps([str(t)[:24] for t in list(tags or [])[:10]], ensure_ascii=False),
                note.strip()[:500],
                assignee_staff_id,
                surveyor_id.strip()[:60],
                surveyor_id.strip()[:60],
                json.dumps(list(photo_urls or []), ensure_ascii=False),
                json.dumps(list(photo_urls or []), ensure_ascii=False),
                norm_task_type,
                norm_task_type,
                has_plot_survey,
                plot_survey_json,
                has_gps_offset,
                gps_value,
                where_val,
            ),
        )
        row = cur.fetchone()
    return _row_to_survey_dict(row) if row else None


# =====================================================================
# 3. 车主预约锁桩（手机车主端 <-> PC 3D 枪位双向同步）
# =====================================================================


def _format_lock_code(row_id: int, created_at: Any) -> str:
    mmdd = created_at.strftime("%m%d") if isinstance(created_at, datetime) else datetime.now().strftime("%m%d")
    return f"LK-{mmdd}-{row_id:03d}"


def _row_to_bay_lock_dict(row: tuple) -> dict[str, Any]:
    (
        row_id,
        lock_code,
        station_id,
        station_name,
        bay_id,
        plate,
        driver_id,
        source,
        eta_min,
        remain_min,
        status,
        linked_task_id,
        note,
        spatial_snapshot_json,
        expires_at,
        created_at,
        updated_at,
    ) = row
    norm_status = str(status or "ACTIVE").upper()
    if norm_status not in VALID_BAY_LOCK_STATUSES:
        norm_status = "ACTIVE"
    clean_code = (lock_code or "").strip() or _format_lock_code(int(row_id), created_at)
    return {
        "protocol": PROTOCOL_VERSION,
        "id": int(row_id),
        "lock_code": clean_code,
        "station_id": station_id or "",
        "station_name": station_name or "",
        "bay_id": bay_id or "",
        "plate": plate or "粤B·D89201",
        "driver_id": driver_id or "owner_weidu_01",
        "source": source or "车主移动端锁桩",
        "eta_min": int(eta_min or 8),
        "remain_min": int(remain_min or 15),
        "status": norm_status,
        "linked_task_id": linked_task_id or "",
        "note": note or "",
        "spatial_snapshot": _safe_json_dict(spatial_snapshot_json),
        "expires_at": _iso_or_empty(expires_at),
        "created_at": _iso_or_empty(created_at),
        "updated_at": _iso_or_empty(updated_at),
    }


def list_bay_locks(
    conn,
    *,
    status: str | None = None,
    station_id: str | None = None,
    limit: int = 50,
) -> dict[str, Any]:
    ensure_mobile_collab_tables(conn)
    clauses: list[str] = []
    params: list[Any] = []
    clean_status = (status or "").strip().upper()
    if clean_status in VALID_BAY_LOCK_STATUSES:
        clauses.append("status = %s")
        params.append(clean_status)
    if station_id and station_id.strip():
        clauses.append("station_id = %s")
        params.append(station_id.strip())
    where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""
    cols_sql = ", ".join(_BAY_LOCK_COLUMNS)
    with conn.cursor() as cur:
        cur.execute("SELECT COUNT(*) FROM mobile_bay_locks WHERE status = 'ACTIVE';")
        active_count = int(cur.fetchone()[0] or 0)
        cur.execute(
            f"""
            SELECT {cols_sql}
            FROM mobile_bay_locks
            {where_sql}
            ORDER BY CASE WHEN status = 'ACTIVE' THEN 0 ELSE 1 END, created_at DESC, id DESC
            LIMIT %s;
            """,
            [*params, limit],
        )
        rows = cur.fetchall()
    return {
        "items": [_row_to_bay_lock_dict(r) for r in rows],
        "active_count": active_count,
    }


def create_bay_lock(
    conn,
    *,
    station_id: str = "",
    station_name: str,
    bay_id: str,
    plate: str = "豫K·D89201",
    driver_id: str = "owner_weidu_01",
    source: str = "车主移动端锁桩",
    eta_min: int = 8,
    duration_min: int = 15,
    linked_task_id: str = "",
    note: str = "",
    spatial_snapshot: dict[str, Any] | None = None,
) -> dict[str, Any]:
    ensure_mobile_collab_tables(conn)
    clean_bay = bay_id.strip().upper()[:30] or "A01"
    dur = max(5, min(60, int(duration_min)))
    cols_sql = ", ".join(_BAY_LOCK_COLUMNS)
    with conn.cursor() as cur:
        cur.execute(
            f"""
            INSERT INTO mobile_bay_locks (
                lock_code, station_id, station_name, bay_id, plate, driver_id,
                source, eta_min, remain_min, status, linked_task_id, note,
                spatial_snapshot_json, expires_at, created_at, updated_at
            )
            VALUES (
                '', %s, %s, %s, %s, %s,
                %s, %s, %s, 'ACTIVE', %s, %s,
                %s, NOW() + (%s || ' minutes')::interval, NOW(), NOW()
            )
            RETURNING {cols_sql};
            """,
            (
                station_id.strip()[:80],
                station_name.strip()[:120] or "魏都超充站",
                clean_bay,
                plate.strip()[:30] or "豫K·D89201",
                driver_id.strip()[:60] or "owner_weidu_01",
                source.strip()[:80] or "车主移动端锁桩",
                max(1, min(60, int(eta_min))),
                dur,
                str(linked_task_id or "").strip()[:40],
                note.strip()[:300],
                json.dumps(spatial_snapshot or {}, ensure_ascii=False),
                str(dur),
            ),
        )
        row = cur.fetchone()
        rec = _row_to_bay_lock_dict(row)
        gen_code = _format_lock_code(rec["id"], rec["created_at"])
        cur.execute(
            f"UPDATE mobile_bay_locks SET lock_code = %s WHERE id = %s RETURNING {cols_sql};",
            (gen_code, rec["id"]),
        )
        row = cur.fetchone()
    return _row_to_bay_lock_dict(row)


def update_bay_lock(
    conn,
    lock_ref: int | str,
    *,
    action: str,
    extend_min: int = 10,
    new_station_id: str = "",
    new_station_name: str = "",
    new_bay_id: str = "",
    note: str = "",
) -> dict[str, Any] | None:
    ensure_mobile_collab_tables(conn)
    ref_str = str(lock_ref).strip()
    where_col = "id" if ref_str.isdigit() else "lock_code"
    where_val: int | str = int(ref_str) if ref_str.isdigit() else ref_str
    cols_sql = ", ".join(_BAY_LOCK_COLUMNS)
    act = str(action or "").strip().lower()

    with conn.cursor() as cur:
        if act == "extend":
            add_m = max(5, min(30, int(extend_min)))
            cur.execute(
                f"""
                UPDATE mobile_bay_locks
                SET remain_min = remain_min + %s,
                    expires_at = expires_at + (%s || ' minutes')::interval,
                    note = CASE WHEN %s <> '' THEN %s ELSE note END,
                    updated_at = NOW()
                WHERE {where_col} = %s
                RETURNING {cols_sql};
                """,
                (add_m, str(add_m), note.strip()[:300], note.strip()[:300], where_val),
            )
        elif act == "checkin":
            cur.execute(
                f"""
                UPDATE mobile_bay_locks
                SET status = 'CHECKED_IN', remain_min = 0, updated_at = NOW()
                WHERE {where_col} = %s
                RETURNING {cols_sql};
                """,
                (where_val,),
            )
        elif act == "release":
            cur.execute(
                f"""
                UPDATE mobile_bay_locks
                SET status = 'RELEASED', remain_min = 0, updated_at = NOW()
                WHERE {where_col} = %s
                RETURNING {cols_sql};
                """,
                (where_val,),
            )
        elif act == "transfer":
            clean_bay = new_bay_id.strip().upper()[:30] or "A02"
            cur.execute(
                f"""
                UPDATE mobile_bay_locks
                SET station_id = CASE WHEN %s <> '' THEN %s ELSE station_id END,
                    station_name = CASE WHEN %s <> '' THEN %s ELSE station_name END,
                    bay_id = %s,
                    source = '故障/拥堵保底自动转锁',
                    note = CASE WHEN %s <> '' THEN %s ELSE '已自动保底转锁至相邻空闲枪位' END,
                    updated_at = NOW()
                WHERE {where_col} = %s
                RETURNING {cols_sql};
                """,
                (
                    new_station_id.strip()[:80],
                    new_station_id.strip()[:80],
                    new_station_name.strip()[:120],
                    new_station_name.strip()[:120],
                    clean_bay,
                    note.strip()[:300],
                    note.strip()[:300],
                    where_val,
                ),
            )
        else:
            raise ValueError(f"不支持的锁桩动作：{action}")
        row = cur.fetchone()
    return _row_to_bay_lock_dict(row) if row else None


def cancel_dispatches_for_station(conn, station_name: str, ticket_code: str = "") -> list[dict[str, Any]]:
    """当某站点故障解封时，自动撤销绑定该站或该工单的生效分流令。"""
    ensure_mobile_collab_tables(conn)
    clean_st = (station_name or "").strip()
    clean_tk = (ticket_code or "").strip()
    if not clean_st and not clean_tk:
        return []
    cols_sql = ", ".join(_DISPATCH_COLUMNS)
    with conn.cursor() as cur:
        cur.execute(
            f"""
            UPDATE mobile_dispatch_tasks
            SET active = FALSE, updated_at = NOW()
            WHERE active = TRUE
              AND (
                (target_device_id = '' AND %s <> '' AND from_station = %s)
                OR (%s <> '' AND (ticket_ref = %s OR linked_task_id = %s))
              )
            RETURNING {cols_sql};
            """,
            (clean_st, clean_st, clean_tk, clean_tk, clean_tk),
        )
        rows = cur.fetchall()
    return [_row_to_dispatch_dict(r) for r in rows]


def update_field_survey_photos(conn, survey_ref: int | str, photo_urls: list[str]) -> dict[str, Any] | None:
    ensure_mobile_collab_tables(conn)
    ref_str = str(survey_ref).strip()
    where_col = "id" if is_task_row_id(ref_str) else "survey_id"
    where_val = ref_str
    cols_sql = ", ".join(_SURVEY_COLUMNS)
    with conn.cursor() as cur:
        cur.execute(
            f"""
            UPDATE mobile_field_surveys
            SET photo_urls_json = %s, updated_at = NOW()
            WHERE {where_col} = %s
            RETURNING {cols_sql};
            """,
            (json.dumps(list(photo_urls or []), ensure_ascii=False), where_val),
        )
        row = cur.fetchone()
    return _row_to_survey_dict(row) if row else None


def review_field_survey(
    conn,
    survey_ref: int | str,
    *,
    status: str,
    review_note: str = "",
    reviewed_by: str = "admin",
    reject_reason: str = "",
) -> dict[str, Any] | None:
    """PC 端审核外业勘察记录（APPROVED 审核入库 / REJECTED 退回重采）。"""
    ensure_mobile_collab_tables(conn)
    norm_status = str(status or "").strip().upper()
    if norm_status not in VALID_SURVEY_STATUSES:
        raise ValueError(f"非法审核状态：{status}")
    clean_note = review_note.strip()[:400]
    if norm_status == "REJECTED":
        clean_reject = str(reject_reason or "").strip()[:400] or clean_note
        if not clean_note:
            clean_note = clean_reject
    else:
        # 审核通过（或非驳回状态）时清空旧驳回原因
        clean_reject = ""
    ref_str = str(survey_ref).strip()
    where_col = "id" if is_task_row_id(ref_str) else "survey_id"
    where_val = ref_str
    cols_sql = ", ".join(_SURVEY_COLUMNS)
    with conn.cursor() as cur:
        cur.execute(
            f"""
            UPDATE mobile_field_surveys
            SET status = %s,
                review_note = %s,
                reject_reason = %s,
                reviewed_by = %s,
                reviewed_at = NOW(),
                updated_at = NOW()
            WHERE {where_col} = %s
            RETURNING {cols_sql};
            """,
            (norm_status, clean_note, clean_reject, reviewed_by.strip()[:60] or "admin", where_val),
        )
        row = cur.fetchone()
    return _row_to_survey_dict(row) if row else None


def delete_field_survey(conn, survey_ref: int | str) -> bool:
    ensure_mobile_collab_tables(conn)
    ref_str = str(survey_ref).strip()
    where_col = "id" if is_task_row_id(ref_str) else "survey_id"
    where_val = ref_str
    with conn.cursor() as cur:
        cur.execute(f"DELETE FROM mobile_field_surveys WHERE {where_col} = %s;", (where_val,))
        return cur.rowcount > 0


def import_legacy_surveys(conn, surveys_file: Path) -> dict[str, Any]:
    """幂等导入 ChargeLink_AI 旧桥接文件中的外业勘察记录。"""
    ensure_mobile_collab_tables(conn)
    if not surveys_file.is_file():
        return {"imported_count": 0, "items": []}
    try:
        raw_list = json.loads(surveys_file.read_text(encoding="utf-8"))
    except Exception:
        return {"imported_count": 0, "items": []}
    if not isinstance(raw_list, list):
        return {"imported_count": 0, "items": []}

    imported: list[dict[str, Any]] = []
    for raw in reversed(raw_list):
        if not isinstance(raw, dict):
            continue
        sid = str(raw.get("survey_id") or "").strip()
        if sid and get_field_survey_by_ref(conn, sid):
            continue
        created = create_field_survey(
            conn,
            survey_id=sid,
            station_id=str(raw.get("station_id") or ""),
            station_name=str(raw.get("station_name") or "未命名勘察点"),
            lng=float(raw["lng"]) if raw.get("lng") is not None else None,
            lat=float(raw["lat"]) if raw.get("lat") is not None else None,
            dc_count=int(raw.get("dc_count") or 0),
            ac_count=int(raw.get("ac_count") or 0),
            s08_dc=int(raw.get("s08_dc") or 0),
            s08_ac=int(raw.get("s08_ac") or 0),
            tags=list(raw.get("tags") or []),
            note=str(raw.get("note") or ""),
            surveyor_id=str(raw.get("surveyor_id") or ""),
            photo_urls=list(raw.get("photo_urls") or []),
            status=str(raw.get("status") or "SUBMITTED"),
            created_at=str(raw.get("created_at") or "") or None,
        )
        imported.append(created)
    return {"imported_count": len(imported), "items": imported}
