"""移动端报错单的 PostgreSQL 增删改查数据访问层（兼容桌面工单与 CL-PROTO/1.0 移动端直传协议）。

设计要点：
1. 全部 SQL 采用 psycopg2 的 %s 参数化占位符，防 SQL 注入；
2. 独立维护 is_read（未读提醒红点）、status（pending / processing / resolved）与
   dispatch_stage（OPEN / ACKED / DISPATCHED / RESOLVED），兼容桌面筛查与手机进度回传；
3. 借助 client_msg_id 局部唯一索引实现地库弱网补发幂等去重；
4. 建表、补列与索引均幂等执行，首次访问自动初始化升级。
"""
from __future__ import annotations

from datetime import datetime
import json
from pathlib import Path
import threading
from typing import Any

from psycopg2.extensions import STATUS_READY

_reports_schema_lock = threading.Lock()
_reports_schema_dsns: set[str] = set()

from backend.operations.error_reports_bridge import (
    STATUS_TO_DEFAULT_STAGE,
    derive_category_from_faults,
    is_task_row_id,
    normalize_stage_and_status,
)

CREATE_ERROR_REPORTS_TABLE_SQL = """
CREATE TABLE IF NOT EXISTS mobile_error_reports (
    id SERIAL PRIMARY KEY,
    station_id VARCHAR(80) NOT NULL DEFAULT '',
    station_name VARCHAR(120) NOT NULL DEFAULT '',
    category VARCHAR(40) NOT NULL DEFAULT 'device_fault',
    severity VARCHAR(20) NOT NULL DEFAULT 'medium',
    description TEXT NOT NULL DEFAULT '',
    reporter_name VARCHAR(60) NOT NULL DEFAULT '移动端用户',
    reporter_phone VARCHAR(30) NOT NULL DEFAULT '',
    source VARCHAR(30) NOT NULL DEFAULT 'mobile',
    lng DOUBLE PRECISION,
    lat DOUBLE PRECISION,
    status VARCHAR(20) NOT NULL DEFAULT 'pending',
    is_read BOOLEAN NOT NULL DEFAULT FALSE,
    handle_note TEXT NOT NULL DEFAULT '',
    ticket_code VARCHAR(40) NOT NULL DEFAULT '',
    client_msg_id VARCHAR(80) NOT NULL DEFAULT '',
    bay_id VARCHAR(30) NOT NULL DEFAULT '',
    alt_bay VARCHAR(30) NOT NULL DEFAULT '',
    fault_codes_json TEXT NOT NULL DEFAULT '[]',
    fault_labels_json TEXT NOT NULL DEFAULT '[]',
    photo_urls_json TEXT NOT NULL DEFAULT '[]',
    after_photo_urls_json TEXT NOT NULL DEFAULT '[]',
    repair_actions_json TEXT NOT NULL DEFAULT '[]',
    operator_id VARCHAR(60) NOT NULL DEFAULT '',
    device_id VARCHAR(80) NOT NULL DEFAULT '',
    device_info_json TEXT NOT NULL DEFAULT '{}',
    scenario VARCHAR(40) NOT NULL DEFAULT '',
    reward_kwh INTEGER NOT NULL DEFAULT 10,
    dispatch_stage VARCHAR(20) NOT NULL DEFAULT 'OPEN',
    bay_sealed BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE mobile_error_reports ADD COLUMN IF NOT EXISTS ticket_code VARCHAR(40) NOT NULL DEFAULT '';
ALTER TABLE mobile_error_reports ADD COLUMN IF NOT EXISTS client_msg_id VARCHAR(80) NOT NULL DEFAULT '';
ALTER TABLE mobile_error_reports ADD COLUMN IF NOT EXISTS bay_id VARCHAR(30) NOT NULL DEFAULT '';
ALTER TABLE mobile_error_reports ADD COLUMN IF NOT EXISTS alt_bay VARCHAR(30) NOT NULL DEFAULT '';
ALTER TABLE mobile_error_reports ADD COLUMN IF NOT EXISTS fault_codes_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE mobile_error_reports ADD COLUMN IF NOT EXISTS fault_labels_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE mobile_error_reports ADD COLUMN IF NOT EXISTS photo_urls_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE mobile_error_reports ADD COLUMN IF NOT EXISTS after_photo_urls_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE mobile_error_reports ADD COLUMN IF NOT EXISTS repair_actions_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE mobile_error_reports ADD COLUMN IF NOT EXISTS assignee_staff_id VARCHAR(40) NOT NULL DEFAULT '';
ALTER TABLE mobile_error_reports ADD COLUMN IF NOT EXISTS operator_id VARCHAR(60) NOT NULL DEFAULT '';
ALTER TABLE mobile_error_reports ADD COLUMN IF NOT EXISTS device_id VARCHAR(80) NOT NULL DEFAULT '';
ALTER TABLE mobile_error_reports ADD COLUMN IF NOT EXISTS device_info_json TEXT NOT NULL DEFAULT '{}';
ALTER TABLE mobile_error_reports ADD COLUMN IF NOT EXISTS scenario VARCHAR(40) NOT NULL DEFAULT '';
ALTER TABLE mobile_error_reports ADD COLUMN IF NOT EXISTS reward_kwh INTEGER NOT NULL DEFAULT 10;
ALTER TABLE mobile_error_reports ADD COLUMN IF NOT EXISTS dispatch_stage VARCHAR(20) NOT NULL DEFAULT 'OPEN';
ALTER TABLE mobile_error_reports ADD COLUMN IF NOT EXISTS bay_sealed BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE mobile_error_reports ADD COLUMN IF NOT EXISTS reporter_role VARCHAR(16) NOT NULL DEFAULT 'owner';
ALTER TABLE mobile_error_reports ADD COLUMN IF NOT EXISTS repair_note TEXT NOT NULL DEFAULT '';
ALTER TABLE mobile_error_reports ADD COLUMN IF NOT EXISTS repair_submitted_at TIMESTAMPTZ;
ALTER TABLE mobile_error_reports ADD COLUMN IF NOT EXISTS repair_accepted_at TIMESTAMPTZ;
ALTER TABLE mobile_error_reports ADD COLUMN IF NOT EXISTS repair_submitted_by VARCHAR(60) NOT NULL DEFAULT '';
ALTER TABLE mobile_error_reports ADD COLUMN IF NOT EXISTS repair_reject_reason TEXT NOT NULL DEFAULT '';
UPDATE mobile_error_reports SET reporter_role = 'pc'
    WHERE source IN ('pc_dispatch', 'pc_seal') AND reporter_role = 'owner';
-- 迁移旧版 PC 已明确确认封枪的工单，普通上报或接单不参与迁移。
UPDATE mobile_error_reports
    SET bay_sealed = TRUE
    WHERE category IN ('device_fault', 'offline') AND NOT bay_sealed AND dispatch_stage = 'DISPATCHED'
      AND handle_note = 'PC 回传台确认封枪并派修';

CREATE INDEX IF NOT EXISTS idx_mobile_error_reports_read_created
    ON mobile_error_reports (is_read, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_mobile_error_reports_status_created
    ON mobile_error_reports (status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_mobile_error_reports_device_created
    ON mobile_error_reports (device_id, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_mobile_error_reports_client_msg_id
    ON mobile_error_reports (client_msg_id)
    WHERE client_msg_id <> '';
"""

_REPORT_COLUMNS = (
    "id",
    "station_id",
    "station_name",
    "category",
    "severity",
    "description",
    "reporter_name",
    "reporter_phone",
    "source",
    "lng",
    "lat",
    "status",
    "is_read",
    "handle_note",
    "ticket_code",
    "client_msg_id",
    "bay_id",
    "alt_bay",
    "fault_codes_json",
    "fault_labels_json",
    "photo_urls_json",
    "after_photo_urls_json",
    "repair_actions_json",
    "operator_id",
    "assignee_staff_id",
    "device_id",
    "device_info_json",
    "scenario",
    "reward_kwh",
    "dispatch_stage",
    "bay_sealed",
    "reporter_role",
    "repair_note",
    "repair_submitted_at",
    "repair_submitted_by",
    "repair_reject_reason",
    "created_at",
    "updated_at",
)

_UPDATABLE_COLUMNS = frozenset({
    "status",
    "dispatch_stage",
    "is_read",
    "bay_sealed",
    "handle_note",
    "photo_urls_json",
    "after_photo_urls_json",
    "repair_actions_json",
    "operator_id",
    "assignee_staff_id",
    "ticket_code",
    "repair_note",
    "repair_submitted_at",
    "repair_submitted_by",
    "repair_reject_reason",
    "repair_accepted_at",
})


def _safe_json_loads(raw: Any, fallback: Any) -> Any:
    if isinstance(raw, type(fallback)):
        return raw
    if not raw:
        return fallback
    try:
        parsed = json.loads(str(raw))
        return parsed if isinstance(parsed, type(fallback)) else fallback
    except Exception:
        return fallback


def _format_ticket_code(report_id: int, created_at: Any) -> str:
    if isinstance(created_at, datetime):
        mmdd = created_at.strftime("%m%d")
    else:
        mmdd = datetime.now().strftime("%m%d")
    return f"CL-{mmdd}-{report_id:03d}"


def _row_to_report_dict(row: tuple) -> dict[str, Any]:
    (
        report_id,
        station_id,
        station_name,
        category,
        severity,
        description,
        reporter_name,
        reporter_phone,
        source,
        lng,
        lat,
        status,
        is_read,
        handle_note,
        ticket_code,
        client_msg_id,
        bay_id,
        alt_bay,
        fault_codes_json,
        fault_labels_json,
        photo_urls_json,
        after_photo_urls_json,
        repair_actions_json,
        operator_id,
        assignee_staff_id,
        device_id,
        device_info_json,
        scenario,
        reward_kwh,
        dispatch_stage,
        bay_sealed,
        reporter_role,
        repair_note,
        repair_submitted_at,
        repair_submitted_by,
        repair_reject_reason,
        created_at,
        updated_at,
    ) = row
    created_str = created_at.isoformat() if hasattr(created_at, "isoformat") else str(created_at)
    updated_str = updated_at.isoformat() if hasattr(updated_at, "isoformat") else str(updated_at)
    norm_status = status or "pending"
    norm_stage = dispatch_stage or STATUS_TO_DEFAULT_STAGE.get(norm_status, "OPEN")
    clean_code = (ticket_code or "").strip() or _format_ticket_code(int(report_id), created_at)
    return {
        "id": int(report_id),
        "ticket_code": clean_code,
        "client_msg_id": client_msg_id or "",
        "station_id": station_id or "",
        "station_name": station_name or "",
        "bay_id": bay_id or "",
        "alt_bay": alt_bay or "",
        "category": category or "device_fault",
        "severity": severity or "medium",
        "fault_codes": _safe_json_loads(fault_codes_json, []),
        "fault_labels": _safe_json_loads(fault_labels_json, []),
        "photo_urls": _safe_json_loads(photo_urls_json, []),
        "after_photo_urls": _safe_json_loads(after_photo_urls_json, []),
        "repair_actions": _safe_json_loads(repair_actions_json, []),
        "reporter_role": reporter_role,
        "repair_note": repair_note,
        "repair_submitted_by": repair_submitted_by,
        "repair_reject_reason": repair_reject_reason,
        "repair_submitted_at": repair_submitted_at.isoformat() if repair_submitted_at else None,
        "operator_id": operator_id or "",
        "assignee_staff_id": assignee_staff_id or "",
        "device_id": device_id or "",
        "device_info": _safe_json_loads(device_info_json, {}),
        "scenario": scenario or "",
        "reward_kwh": int(reward_kwh) if reward_kwh is not None else 10,
        "description": description or "",
        "reporter_name": reporter_name or "移动端用户",
        "reporter_phone": reporter_phone or "",
        "source": source or "mobile",
        "lng": float(lng) if lng is not None else None,
        "lat": float(lat) if lat is not None else None,
        "status": norm_status,
        "dispatch_stage": norm_stage,
        "bay_sealed": bool(bay_sealed) and norm_stage != "RESOLVED",
        "is_read": bool(is_read),
        "handle_note": handle_note or "",
        "created_at": created_str,
        "updated_at": updated_str,
    }


def ensure_error_reports_table(conn) -> None:
    """确保 mobile_error_reports 表、扩展列与索引存在；同一真实库按进程单次初始化，避免每次只读查询申请表级锁。"""
    dsn = getattr(conn, "dsn", None)
    if isinstance(dsn, str) and dsn and dsn in _reports_schema_dsns:
        return
    # 事务中不可提前提交或缓存迁移结果，也不能拿着进程锁等待别的事务释放表锁。
    if isinstance(dsn, str) and dsn and conn.status == STATUS_READY:
        with _reports_schema_lock:
            if dsn in _reports_schema_dsns:
                return
            with conn.cursor() as cur:
                cur.execute(CREATE_ERROR_REPORTS_TABLE_SQL)
            conn.commit()
            _reports_schema_dsns.add(dsn)
        return
    with conn.cursor() as cur:
        cur.execute(CREATE_ERROR_REPORTS_TABLE_SQL)


def get_error_report_by_client_msg_id(conn, client_msg_id: str) -> dict[str, Any] | None:
    """按客户端幂等键查询已存在的报错单。"""
    clean_id = (client_msg_id or "").strip()
    if not clean_id:
        return None
    ensure_error_reports_table(conn)
    cols_sql = ", ".join(_REPORT_COLUMNS)
    with conn.cursor() as cur:
        cur.execute(
            f"SELECT {cols_sql} FROM mobile_error_reports WHERE client_msg_id = %s;",
            (clean_id,),
        )
        row = cur.fetchone()
    return _row_to_report_dict(row) if row else None


def get_error_report_by_ref(conn, report_ref: int | str, *, for_update: bool = False) -> dict[str, Any] | None:
    """按主键 ID 或工单编号（如 CL-1206-001）查询报错单。"""
    ensure_error_reports_table(conn)
    cols_sql = ", ".join(_REPORT_COLUMNS)
    ref_str = str(report_ref).strip()
    with conn.cursor() as cur:
        key = "id" if is_task_row_id(ref_str) else "ticket_code"
        lock = " FOR UPDATE" if for_update else ""
        cur.execute(f"SELECT {cols_sql} FROM mobile_error_reports WHERE {key} = %s{lock}", (ref_str,))
        row = cur.fetchone()
    return _row_to_report_dict(row) if row else None


def get_error_report(conn, report_id: int) -> dict[str, Any] | None:
    """按主键查询单条报错单。"""
    return get_error_report_by_ref(conn, report_id)


def create_error_report(
    conn,
    *,
    station_id: str = "",
    station_name: str,
    category: str = "device_fault",
    severity: str = "medium",
    description: str,
    reporter_name: str = "移动端用户",
    reporter_phone: str = "",
    source: str = "mobile",
    lng: float | None = None,
    lat: float | None = None,
    ticket_code: str = "",
    client_msg_id: str = "",
    bay_id: str = "",
    alt_bay: str = "",
    fault_codes: list[str] | None = None,
    fault_labels: list[str] | None = None,
    photo_urls: list[str] | None = None,
    after_photo_urls: list[str] | None = None,
    repair_actions: list[str] | None = None,
    operator_id: str = "",
    assignee_staff_id: str = "",
    device_id: str = "",
    device_info: dict[str, Any] | None = None,
    scenario: str = "",
    reward_kwh: int = 10,
    dispatch_stage: str = "OPEN",
    status: str = "pending",
    is_read: bool = False,
    handle_note: str = "",
    bay_sealed: bool = False,
    reporter_role: str = "owner",
    created_at: str | None = None,
) -> dict[str, Any]:
    """新增一条来自移动端的错误上报工单（默认未读 is_read=FALSE，触发主界面红点）。"""
    ensure_error_reports_table(conn)
    norm_status, norm_stage = normalize_stage_and_status(status=status, dispatch_stage=dispatch_stage)
    final_status = norm_status or "pending"
    final_stage = norm_stage or "OPEN"
    cols_sql = ", ".join(_REPORT_COLUMNS)
    ts_expr = "%s" if created_at else "NOW()"
    sql = f"""
        INSERT INTO mobile_error_reports (
            station_id, station_name, category, severity, description,
            reporter_name, reporter_phone, source, lng, lat,
            status, is_read, handle_note,
            ticket_code, client_msg_id, bay_id, alt_bay,
            fault_codes_json, fault_labels_json, photo_urls_json,
            after_photo_urls_json, repair_actions_json, operator_id, assignee_staff_id,
            device_id, device_info_json, scenario, reward_kwh, dispatch_stage, bay_sealed, reporter_role,
            created_at, updated_at
        )
        VALUES (
            %s, %s, %s, %s, %s,
            %s, %s, %s, %s, %s,
            %s, %s, %s,
            %s, %s, %s, %s,
            %s, %s, %s,
            %s, %s, %s, %s,
            %s, %s, %s, %s, %s, %s,
            %s, {ts_expr}, {ts_expr}
        )
        RETURNING {cols_sql};
    """
    params: list[Any] = [
        station_id.strip(),
        station_name.strip(),
        category,
        severity,
        description.strip(),
        reporter_name.strip() or "移动端用户",
        reporter_phone.strip(),
        source.strip() or "mobile",
        lng,
        lat,
        final_status,
        bool(is_read),
        handle_note,
        ticket_code.strip(),
        client_msg_id.strip(),
        bay_id.strip(),
        alt_bay.strip(),
        json.dumps(list(fault_codes or []), ensure_ascii=False),
        json.dumps(list(fault_labels or []), ensure_ascii=False),
        json.dumps(list(photo_urls or []), ensure_ascii=False),
        json.dumps(list(after_photo_urls or []), ensure_ascii=False),
        json.dumps(list(repair_actions or []), ensure_ascii=False),
        operator_id.strip()[:60],
        assignee_staff_id,
        device_id.strip(),
        json.dumps(dict(device_info or {}), ensure_ascii=False),
        scenario.strip(),
        int(reward_kwh),
        final_stage,
        bay_sealed,
        reporter_role,
    ]
    if created_at:
        params.extend([created_at, created_at])

    with conn.cursor() as cur:
        cur.execute(sql, params)
        row = cur.fetchone()
        report = _row_to_report_dict(row)
        if not ticket_code.strip():
            gen_code = _format_ticket_code(report["id"], report["created_at"])
            cur.execute(
                f"UPDATE mobile_error_reports SET ticket_code = %s WHERE id = %s RETURNING {cols_sql};",
                (gen_code, report["id"]),
            )
            row = cur.fetchone()
            report = _row_to_report_dict(row)
    return report


def count_unread_error_reports(conn) -> int:
    """统计当前未读报错单总数，供主界面头像红点轻量轮询。"""
    ensure_error_reports_table(conn)
    with conn.cursor() as cur:
        cur.execute("SELECT COUNT(*) FROM mobile_error_reports WHERE is_read = FALSE;")
        row = cur.fetchone()
    return int(row[0]) if row else 0


def count_error_report_stats(conn) -> dict[str, int]:
    """统计总工单数与待处理 OPEN 数量，供健康检查接口使用。"""
    ensure_error_reports_table(conn)
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT
                COUNT(*),
                COUNT(*) FILTER (WHERE status = 'pending'),
                COUNT(*) FILTER (WHERE is_read = FALSE)
            FROM mobile_error_reports;
            """
        )
        row = cur.fetchone() or (0, 0, 0)
    return {
        "total_tickets": int(row[0] or 0),
        "open_tickets": int(row[1] or 0),
        "unread_count": int(row[2] or 0),
    }


def list_reliability_history(conn) -> list[dict[str, Any]]:
    """读取独立于工单分页的评分证据，设备仅在本次快照内编号。"""
    ensure_error_reports_table(conn)
    with conn.cursor() as cur:
        cur.execute("""
            SELECT station_id, station_name, bay_id, category, device_id, created_at,
                   bay_sealed, dispatch_stage = 'RESOLVED', repair_accepted_at,
                   repair_submitted_at IS NOT NULL AND repair_reject_reason = '',
                   fault_codes_json
            FROM mobile_error_reports
            WHERE category IN ('device_fault', 'offline', 'occupied')
              AND bay_id <> '' AND (station_id <> '' OR station_name <> '')
              AND reporter_name NOT LIKE '%(模拟移动端)'
              AND lower(scenario) NOT IN ('wrong_bay', 'false_alarm')
              AND handle_note NOT IN ('确认车主误报撤销', '误报（现场正常）', '驳回误报')
            ORDER BY created_at, id
        """)
        rows = cur.fetchall()

    devices = {}
    history = []
    for (station_id, station_name, bay, category, device, created, sealed,
         resolved, accepted, submitted, codes) in rows:
        if any(str(code).lower() in {"wrong_bay", "false_alarm"} for code in _safe_json_loads(codes, [])):
            continue
        # 旧单的已读或备注也会改写 updated_at，不能据此推断验收时长。
        history.append({
            "station_id": station_id,
            "station_name": station_name,
            "bay_id": bay,
            "category": category,
            "device_key": devices.setdefault(device, len(devices) + 1) if device else None,
            "created_at": created.isoformat(),
            "verified": sealed or (resolved and (accepted is not None or submitted)),
            "resolved": resolved,
            "accepted_at": accepted.isoformat() if resolved and accepted else None,
        })
    return history


def list_error_reports(
    conn,
    *,
    status: str | None = None,
    unread_only: bool = False,
    keyword: str | None = None,
    device_id: str | None = None,
    assignee_staff_id: str | None = None,
    limit: int = 20,
    offset: int = 0,
) -> dict[str, Any]:
    """分页查询报错单列表，并同时返回满足筛选的总数与全局未读数。"""
    ensure_error_reports_table(conn)
    clauses: list[str] = []
    params: list[Any] = []

    if status and status in {"pending", "processing", "resolved"}:
        clauses.append("status = %s")
        params.append(status)
    if unread_only:
        clauses.append("is_read = FALSE")
    if assignee_staff_id is not None:
        clauses.append("assignee_staff_id = %s")
        params.append(assignee_staff_id)
    if device_id and device_id.strip():
        clauses.append("device_id = %s")
        params.append(device_id.strip())
    if keyword and keyword.strip():
        escaped = keyword.strip().replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
        like = f"%{escaped}%"
        clauses.append(
            "(station_name ILIKE %s OR description ILIKE %s "
            "OR reporter_name ILIKE %s OR ticket_code ILIKE %s "
            "OR bay_id ILIKE %s OR fault_labels_json ILIKE %s)"
        )
        params.extend([like, like, like, like, like, like])

    where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""
    cols_sql = ", ".join(_REPORT_COLUMNS)

    with conn.cursor() as cur:
        cur.execute(f"SELECT COUNT(*) FROM mobile_error_reports {where_sql};", params)
        total = int(cur.fetchone()[0])

        cur.execute("SELECT COUNT(*) FROM mobile_error_reports WHERE is_read = FALSE;")
        unread_count = int(cur.fetchone()[0])

        cur.execute(
            f"""
            SELECT {cols_sql}
            FROM mobile_error_reports
            {where_sql}
            ORDER BY is_read ASC, created_at DESC, id DESC
            LIMIT %s OFFSET %s;
            """,
            [*params, limit, offset],
        )
        rows = cur.fetchall()

    return {
        "items": [_row_to_report_dict(row) for row in rows],
        "total": total,
        "unread_count": unread_count,
        "limit": limit,
        "offset": offset,
    }


def update_error_report(conn, report_id: int | str, updates: dict[str, Any]) -> dict[str, Any] | None:
    """局部更新报错单处理状态、流转阶段、已读标记或处理备注。"""
    ensure_error_reports_table(conn)
    clean_updates = dict(updates)
    if "dispatch_stage" in clean_updates or "status" in clean_updates:
        norm_status, norm_stage = normalize_stage_and_status(
            status=clean_updates.get("status"),
            dispatch_stage=clean_updates.get("dispatch_stage"),
        )
        if norm_status:
            clean_updates["status"] = norm_status
        if norm_stage:
            clean_updates["dispatch_stage"] = norm_stage
        if norm_stage == "RESOLVED":
            clean_updates["bay_sealed"] = False
        elif norm_stage:
            clean_updates["repair_accepted_at"] = None

    filtered = {k: v for k, v in clean_updates.items() if k in _UPDATABLE_COLUMNS}
    if not filtered:
        return get_error_report_by_ref(conn, report_id)

    ref_str = str(report_id).strip()
    where_col = "id" if is_task_row_id(ref_str) else "ticket_code"
    where_val = ref_str

    set_parts = [f"{col} = %s" for col in filtered]
    set_parts.append("updated_at = NOW()")
    params = [*filtered.values(), where_val]
    cols_sql = ", ".join(_REPORT_COLUMNS)
    sql = f"""
        UPDATE mobile_error_reports
        SET {', '.join(set_parts)}
        WHERE {where_col} = %s
        RETURNING {cols_sql};
    """
    with conn.cursor() as cur:
        cur.execute(sql, params)
        row = cur.fetchone()
    return _row_to_report_dict(row) if row else None


def mark_all_error_reports_read(conn) -> int:
    """将全部未读报错单标记为已读，返回受影响行数。"""
    ensure_error_reports_table(conn)
    with conn.cursor() as cur:
        cur.execute(
            "UPDATE mobile_error_reports SET is_read = TRUE, updated_at = NOW() WHERE is_read = FALSE;"
        )
        return int(cur.rowcount or 0)


def _normalize_bay_key(raw: str) -> str:
    clean = str(raw or "").strip().upper().replace(" ", "")
    if not clean:
        return ""
    for prefix, norm in (("DC-", "DC-"), ("DC_", "DC-"), ("DC", "DC-"), ("D-", "DC-"), ("D", "DC-"), ("AC-", "AC-"), ("AC_", "AC-"), ("AC", "AC-"), ("A-", "AC-"), ("A", "AC-")):
        if clean.startswith(prefix):
            rest = clean[len(prefix):]
            if rest.isdigit():
                return f"{norm}{int(rest):02d}"
    return clean


def resolve_sibling_bay_reports(conn, resolved_report: dict[str, Any]) -> list[dict[str, Any]]:
    """当某站某枪位工单标记为 RESOLVED 时，联动闭环同站同枪位的历史未解决重复工单，避免地图与枪位残留幽灵封锁。"""
    ensure_error_reports_table(conn)
    target_bay = _normalize_bay_key(resolved_report.get("bay_id") or "")
    target_station_id = str(resolved_report.get("station_id") or "").strip()
    target_station_name = str(resolved_report.get("station_name") or "").strip()
    source_id = int(resolved_report.get("id") or 0)
    source_code = str(resolved_report.get("ticket_code") or f"#{source_id}")
    if not target_bay or (not target_station_id and not target_station_name):
        return []

    cols_sql = ", ".join(_REPORT_COLUMNS)
    with conn.cursor() as cur:
        cur.execute(
            f"""
            SELECT {cols_sql}
            FROM mobile_error_reports
            WHERE id <> %s AND NOT bay_sealed AND category = %s
              AND (status <> 'resolved' OR dispatch_stage <> 'RESOLVED');
            """,
            (source_id, resolved_report["category"]),
        )
        candidates = [_row_to_report_dict(r) for r in cur.fetchall()]

    sibling_ids: list[int] = []
    for item in candidates:
        if _normalize_bay_key(item.get("bay_id") or "") != target_bay:
            continue
        st_id = str(item.get("station_id") or "").strip()
        st_name = str(item.get("station_name") or "").strip()
        same_station = (
            target_station_id == st_id if target_station_id and st_id
            else bool(target_station_name and target_station_name == st_name)
        )
        if same_station:
            sibling_ids.append(int(item["id"]))

    if not sibling_ids:
        return []

    note = f"同枪位联动解封（随工单 {source_code} 修复闭环）"
    updated_siblings: list[dict[str, Any]] = []
    with conn.cursor() as cur:
        for sid in sibling_ids:
            cur.execute(
                f"""
                UPDATE mobile_error_reports
                SET status = 'resolved',
                    dispatch_stage = 'RESOLVED',
                    bay_sealed = FALSE,
                    is_read = TRUE,
                    handle_note = CASE WHEN handle_note = '' THEN %s ELSE handle_note END,
                    updated_at = NOW()
                WHERE id = %s AND NOT bay_sealed
                RETURNING {cols_sql};
                """,
                (note, sid),
            )
            row = cur.fetchone()
            if row:
                updated_siblings.append(_row_to_report_dict(row))
    return updated_siblings


def delete_error_report(conn, report_id: int) -> bool:
    """删除单条报错单。"""
    ensure_error_reports_table(conn)
    with conn.cursor() as cur:
        cur.execute("DELETE FROM mobile_error_reports WHERE id = %s;", (report_id,))
        return cur.rowcount > 0


def import_legacy_bridge_reports(conn, reports_file: Path) -> dict[str, Any]:
    """幂等导入 ChargeLink_AI 旧桥接文件中的已有手机工单，避免历史实测工单丢失。"""
    ensure_error_reports_table(conn)
    if not reports_file.is_file():
        return {"imported_count": 0, "items": []}

    try:
        raw_list = json.loads(reports_file.read_text(encoding="utf-8"))
    except Exception:
        return {"imported_count": 0, "items": []}
    if not isinstance(raw_list, list):
        return {"imported_count": 0, "items": []}

    imported: list[dict[str, Any]] = []
    # 从旧到新依次导入，保证最新工单排序靠前
    for raw in reversed(raw_list):
        if not isinstance(raw, dict):
            continue
        client_msg_id = str(raw.get("client_msg_id") or "").strip()
        ticket_code = str(raw.get("ticket_id") or raw.get("ticketId") or "").strip()
        if client_msg_id and get_error_report_by_client_msg_id(conn, client_msg_id):
            continue
        if ticket_code and get_error_report_by_ref(conn, ticket_code):
            continue

        stage = str(raw.get("status") or "OPEN").upper()
        norm_status, norm_stage = normalize_stage_and_status(dispatch_stage=stage)
        fault_codes = list(raw.get("fault_codes") or [])
        fault_labels = list(raw.get("fault_labels") or raw.get("faults") or [])
        loc = raw.get("location") if isinstance(raw.get("location"), dict) else {}
        dev = raw.get("device") if isinstance(raw.get("device"), dict) else {}
        note = str(raw.get("note") or "").strip()
        desc = note or ("、".join(fault_labels) if fault_labels else "移动端现场报错")

        created = create_error_report(
            conn,
            station_id=str(raw.get("station_id") or raw.get("stationId") or ""),
            station_name=str(raw.get("station_name") or raw.get("stationName") or "未知站点"),
            category=derive_category_from_faults(fault_codes, fault_labels),
            severity=str(raw.get("severity") or "medium"),
            description=desc,
            reporter_name=str(dev.get("model") or "移动端设备"),
            source=str(dev.get("client") or "android-apk"),
            lng=float(loc["lng"]) if loc.get("lng") is not None else None,
            lat=float(loc["lat"]) if loc.get("lat") is not None else None,
            ticket_code=ticket_code,
            client_msg_id=client_msg_id,
            bay_id=str(raw.get("bay_id") or raw.get("bay") or ""),
            alt_bay=str(raw.get("alt_bay") or ""),
            fault_codes=fault_codes,
            fault_labels=fault_labels,
            photo_urls=list(raw.get("photo_urls") or []),
            after_photo_urls=list(raw.get("after_photo_urls") or []),
            repair_actions=list(raw.get("repair_actions") or []),
            operator_id=str(raw.get("operator_id") or ""),
            device_id=str(dev.get("device_id") or ""),
            device_info=dev,
            scenario=str(raw.get("scenario") or ""),
            reward_kwh=int(raw.get("reward_kwh") or 10),
            dispatch_stage=norm_stage or "OPEN",
            status=norm_status or "pending",
            is_read=(norm_stage != "OPEN"),
            handle_note=str(raw.get("pc_remark") or ""),
            created_at=str(raw.get("received_at") or raw.get("createdAt") or "") or None,
        )
        imported.append(created)

    return {"imported_count": len(imported), "items": imported}
