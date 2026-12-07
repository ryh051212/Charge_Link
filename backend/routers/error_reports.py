"""移动端错误提醒与报错单管理路由（融合 CL-PROTO/1.0 手机直传协议与桌面报错单工作台）。

路由划分：
- 移动端公开协议接口（供已安装 APK / PWA 局域网直连，受 X-Pair-Token 配对码校验保护）：
  - GET  /api/v1/health：健康检查、局域网地址与工单统计
  - POST /api/v1/fault-reports：X-Pair-Token 鉴权 + X-Idempotency-Key 幂等去重 + 现场照片落盘 + 入库 PostgreSQL + SSE 实时推送
  - GET  /api/v1/fault-reports：手机端按 device_id 拉取「近期上报进度」
  - PATCH /api/v1/fault-reports/{ticket_ref}：供桌面或桥接按工单编号推进状态（需登录或有效 X-Pair-Token）
  - GET  /api/v1/fault-reports/{ticket_ref}/photos/{idx}：现场照片安全预览
  - GET  /api/v1/download/app.apk：便捷局域网分发已构建的 Android APK（若存在）
- 桌面端报错单接口（需登录 require_auth）：
  - POST /api/mobile/error-reports：轻量级移动端/模拟测试上报入口
  - GET  /api/error-reports/unread-count：主界面头像红点轻量轮询接口
  - GET  /api/error-reports/events/stream：桌面端 SSE 实时事件流（新报错单秒级亮红点 + 弹窗同步）
  - GET  /api/error-reports/pair-info 与 pair-qr.svg / POST pair-token/reset：配对信息与二维码
  - POST /api/error-reports/import-bridge：幂等导入 ChargeLink_AI 旧桥接文件中的历史工单
  - GET  /api/error-reports：分页筛选与关键词搜索
  - PATCH /api/error-reports/{report_id}：更新工单状态 / 派修阶段 / 已读标记 / 处理备注（同步 SSE）
  - POST /api/error-reports/mark-all-read：一键全部标为已读
  - DELETE /api/error-reports/{report_id}：删除单条报错单
"""
from __future__ import annotations

import asyncio
import json
import secrets
from typing import Any, Literal

from fastapi import APIRouter, Depends, Path, Query, Request
from fastapi.responses import FileResponse, JSONResponse, Response, StreamingResponse
from pydantic import BaseModel, ConfigDict, Field, field_validator

from backend.db import DatabaseUnavailableError, get_db_connection
from backend.error_reports import (
    count_error_report_stats,
    count_unread_error_reports,
    create_error_report,
    delete_error_report,
    get_error_report_by_client_msg_id,
    import_legacy_bridge_reports,
    list_error_reports,
    mark_all_error_reports_read,
    update_error_report,
)
from backend.error_reports_bridge import (
    PROTOCOL_VERSION,
    active_sse_client_count,
    build_pair_context,
    derive_category_from_faults,
    detect_lan_ip,
    find_fault_photo,
    load_or_create_pair_token,
    now_iso,
    publish_sse_event,
    reset_pair_token,
    resolve_legacy_apk_file,
    resolve_legacy_reports_file,
    save_fault_photos,
    subscribe_sse,
    to_cl_proto_ticket,
    unsubscribe_sse,
)
from backend.qr_svg import make_qr_svg
from backend.routers.auth import read_session_from_request, require_auth

router = APIRouter(tags=["error-reports"])

ReportCategory = Literal[
    "device_fault",
    "offline",
    "occupied",
    "price_issue",
    "location_error",
    "other",
]
ReportSeverity = Literal["high", "medium", "low"]
ReportStatus = Literal["pending", "processing", "resolved"]
DispatchStage = Literal["OPEN", "ACKED", "DISPATCHED", "RESOLVED"]


class MobileErrorReportCreateRequest(BaseModel):
    """移动端提交错误提醒请求体。"""

    model_config = ConfigDict(allow_inf_nan=False)

    station_id: str = Field(default="", max_length=80)
    station_name: str = Field(min_length=1, max_length=120, description="涉及站点或地点名称")
    category: ReportCategory = Field(default="device_fault", description="错误类型")
    severity: ReportSeverity = Field(default="medium", description="严重等级")
    description: str = Field(min_length=1, max_length=600, description="现场故障或异常描述")
    reporter_name: str = Field(default="移动端用户", max_length=60)
    reporter_phone: str = Field(default="", max_length=30)
    source: str = Field(default="mobile", max_length=30)
    lng: float | None = Field(default=None, ge=-180, le=180, allow_inf_nan=False)
    lat: float | None = Field(default=None, ge=-90, le=90, allow_inf_nan=False)
    bay_id: str = Field(default="", max_length=30)
    alt_bay: str = Field(default="", max_length=30)
    fault_codes: list[str] = Field(default_factory=list)
    fault_labels: list[str] = Field(default_factory=list)
    photos: list[Any] = Field(default_factory=list)

    @field_validator("station_name", "description")
    @classmethod
    def strip_non_empty_text(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("必填文本不能为空白")
        return cleaned


class ErrorReportResponse(BaseModel):
    id: int
    ticket_code: str = ""
    client_msg_id: str = ""
    station_id: str
    station_name: str
    bay_id: str = ""
    alt_bay: str = ""
    category: str
    severity: str
    fault_codes: list[str] = Field(default_factory=list)
    fault_labels: list[str] = Field(default_factory=list)
    photo_urls: list[str] = Field(default_factory=list)
    device_id: str = ""
    device_info: dict[str, Any] = Field(default_factory=dict)
    scenario: str = ""
    reward_kwh: int = 10
    description: str
    reporter_name: str
    reporter_phone: str
    source: str
    lng: float | None
    lat: float | None
    status: str
    dispatch_stage: str = "OPEN"
    is_read: bool
    handle_note: str
    created_at: str
    updated_at: str


class ErrorReportListResponse(BaseModel):
    items: list[ErrorReportResponse]
    total: int
    unread_count: int
    limit: int
    offset: int


class ErrorReportUpdateRequest(BaseModel):
    status: ReportStatus | None = None
    dispatch_stage: DispatchStage | None = None
    is_read: bool | None = None
    handle_note: str | None = Field(default=None, max_length=500)


class ClProtoStatusPatchRequest(BaseModel):
    status: DispatchStage
    pc_remark: str = Field(default="", max_length=500)


def _request_port(request: Request, fallback: int = 8000) -> int:
    if request.url.port:
        return int(request.url.port)
    return fallback


def _safe_unread_count(conn) -> int:
    try:
        return count_unread_error_reports(conn)
    except Exception:
        return 0


def _authorize_pair_token_or_session(request: Request) -> bool:
    if read_session_from_request(request) is not None:
        return True
    expected = load_or_create_pair_token()
    got = (request.headers.get("X-Pair-Token") or "").strip().upper()
    return bool(expected and got == expected)


# =====================================================================
# 1. 桌面端轻量报错接口 & CL-PROTO/1.0 配对与 SSE 实时通道
# =====================================================================

@router.post("/api/mobile/error-reports", status_code=201, response_model=ErrorReportResponse)
def submit_mobile_error_report(payload: MobileErrorReportCreateRequest):
    """接收来自移动端的错误提醒并写入报错单表（默认未读，主界面头像自动亮红点）。"""
    with get_db_connection() as conn:
        created = create_error_report(
            conn,
            station_id=payload.station_id,
            station_name=payload.station_name,
            category=payload.category,
            severity=payload.severity,
            description=payload.description,
            reporter_name=payload.reporter_name,
            reporter_phone=payload.reporter_phone,
            source=payload.source,
            lng=payload.lng,
            lat=payload.lat,
            bay_id=payload.bay_id,
            alt_bay=payload.alt_bay,
            fault_codes=payload.fault_codes,
            fault_labels=payload.fault_labels,
        )
        if payload.photos:
            photo_urls = save_fault_photos(created["ticket_code"], payload.photos)
            if photo_urls:
                updated = update_error_report(
                    conn,
                    created["id"],
                    {"photo_urls_json": json.dumps(photo_urls, ensure_ascii=False)},
                )
                if updated:
                    created = updated
        unread_count = _safe_unread_count(conn)

    publish_sse_event("fault.created", {"report": created, "ticket": to_cl_proto_ticket(created), "unread_count": unread_count})
    return created


@router.get("/api/error-reports/unread-count")
def get_unread_error_reports_count(_user: dict = Depends(require_auth)):
    """主界面头像红点轻量未读计数接口。"""
    with get_db_connection() as conn:
        return {"unread_count": count_unread_error_reports(conn)}


@router.get("/api/error-reports/pair-info")
def get_error_report_pair_info(
    request: Request,
    base: str = Query(default="", description="可选隧道或自定义访问地址"),
    _user: dict = Depends(require_auth),
):
    """返回手机端 APK / PWA 直连配对参数（LAN IP、配对码、配对链接与 APK 下载状态）。"""
    return build_pair_context(custom_base=base, port=_request_port(request))


@router.get("/api/error-reports/pair-qr.svg")
def get_error_report_pair_qr(
    request: Request,
    base: str = Query(default=""),
    _user: dict = Depends(require_auth),
):
    """生成纯矢量配对二维码 SVG，供「报错单」扫码配置手机端。"""
    ctx = build_pair_context(custom_base=base, port=_request_port(request))
    try:
        svg = make_qr_svg(ctx["pair_url"], size_px=172)
    except ValueError:
        svg = make_qr_svg(f"{ctx['pc_base_url']}/?t={ctx['pair_token']}", size_px=172)
    return Response(content=svg, media_type="image/svg+xml", headers={"Cache-Control": "no-store"})


@router.post("/api/error-reports/pair-token/reset")
def reset_error_report_pair_token(_user: dict = Depends(require_auth)):
    """重置 6 位配对码。"""
    tok = reset_pair_token()
    return {"protocol": PROTOCOL_VERSION, "ok": True, "pair_token": tok}


@router.post("/api/error-reports/import-bridge")
def import_bridge_history(_user: dict = Depends(require_auth)):
    """幂等导入 ChargeLink_AI 旧桥接服务沉淀的历史实测报错单。"""
    with get_db_connection() as conn:
        result = import_legacy_bridge_reports(conn, resolve_legacy_reports_file())
        unread_count = count_unread_error_reports(conn)
    if result["imported_count"] > 0:
        for item in result["items"]:
            publish_sse_event("fault.created", {"report": item, "ticket": to_cl_proto_ticket(item), "unread_count": unread_count})
    return {
        "imported_count": result["imported_count"],
        "unread_count": unread_count,
    }


@router.get("/api/error-reports/events/stream")
async def stream_desktop_error_report_events(
    request: Request,
    lastEventId: str = Query(default=""),
    _user: dict = Depends(require_auth),
):
    """桌面端报错单 SSE 实时推送流（支撑头像红点与报错单面板毫秒级同步）。"""
    return await _build_sse_response(request, lastEventId)


@router.get("/api/error-reports", response_model=ErrorReportListResponse)
def get_error_reports_list(
    status: ReportStatus | None = Query(default=None, description="按处理状态筛选：pending / processing / resolved"),
    unread_only: bool = Query(default=False, description="仅看未读新单"),
    keyword: str | None = Query(default=None, description="按站名、描述、编号、桩号或上报人检索"),
    limit: int = Query(default=20, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
    _user: dict = Depends(require_auth),
):
    """分页查询移动端报错单列表与全局未读计数。"""
    with get_db_connection() as conn:
        return list_error_reports(
            conn,
            status=status,
            unread_only=unread_only,
            keyword=keyword,
            limit=limit,
            offset=offset,
        )


@router.post("/api/error-reports/mark-all-read")
def mark_all_reports_read(_user: dict = Depends(require_auth)):
    """一键将全部未读报错单标记为已读。"""
    with get_db_connection() as conn:
        updated = mark_all_error_reports_read(conn)
    publish_sse_event("reports.read", {"marked_count": updated, "unread_count": 0})
    return {"marked_count": updated, "unread_count": 0}


@router.patch("/api/error-reports/{report_id}", response_model=ErrorReportResponse)
def patch_error_report(
    report_id: int = Path(ge=1, le=2147483647),
    payload: ErrorReportUpdateRequest = ...,
    _user: dict = Depends(require_auth),
):
    """更新报错单状态、流转阶段、已读标记或处理备注。"""
    updates = payload.model_dump(exclude_unset=True)
    for non_null_field in ("status", "dispatch_stage", "is_read", "handle_note"):
        if non_null_field in updates and updates[non_null_field] is None:
            return JSONResponse(
                status_code=422,
                content={"error": f"字段 {non_null_field} 不能为空值 null"},
            )
    # 受理、派修或解决工单时同步标为已读，消退红点
    if updates.get("status") in {"processing", "resolved"} or updates.get("dispatch_stage") in {"ACKED", "DISPATCHED", "RESOLVED"}:
        if "is_read" not in updates:
            updates["is_read"] = True
    with get_db_connection() as conn:
        updated = update_error_report(conn, report_id, updates)
        unread_count = _safe_unread_count(conn) if updated else 0
    if not updated:
        return JSONResponse(status_code=404, content={"error": f"报错单 #{report_id} 不存在"})
    publish_sse_event("fault.updated", {"report": updated, "ticket": to_cl_proto_ticket(updated), "unread_count": unread_count})
    return updated


@router.delete("/api/error-reports/{report_id}")
def remove_error_report(
    report_id: int = Path(ge=1, le=2147483647),
    _user: dict = Depends(require_auth),
):
    """删除单条报错单。"""
    with get_db_connection() as conn:
        deleted = delete_error_report(conn, report_id)
        unread_count = _safe_unread_count(conn)
    if not deleted:
        return JSONResponse(status_code=404, content={"error": f"报错单 #{report_id} 不存在"})
    publish_sse_event("fault.deleted", {"id": report_id, "unread_count": unread_count})
    return {"deleted": True, "id": report_id}


# =====================================================================
# 2. CL-PROTO/1.0 手机端直连兼容接口（/api/v1/*）
# =====================================================================

@router.get("/api/v1/health")
def cl_proto_health(request: Request):
    """CL-PROTO/1.0 手机端测速与健康检查接口。"""
    port = _request_port(request)
    lan_ip = detect_lan_ip()
    stats = {"total_tickets": 0, "open_tickets": 0, "unread_count": 0}
    db_online = True
    try:
        with get_db_connection() as conn:
            stats = count_error_report_stats(conn)
    except DatabaseUnavailableError:
        db_online = False

    apk_ready = resolve_legacy_apk_file().is_file()
    return {
        "protocol": PROTOCOL_VERSION,
        "ok": True,
        "db_online": db_online,
        "lan_ip": lan_ip,
        "port": port,
        "pc_base_url": f"http://{lan_ip}:{port}",
        "sse_clients": active_sse_client_count(),
        "open_tickets": stats["open_tickets"],
        "total_tickets": stats["total_tickets"],
        "unread_count": stats["unread_count"],
        "apk_ready": apk_ready,
        "apk_url": f"http://{lan_ip}:{port}/api/v1/download/app.apk" if apk_ready else "",
        "server_time": now_iso(),
    }


@router.post("/api/v1/fault-reports")
def cl_proto_create_fault_report(request: Request, envelope: dict[str, Any]):
    """CL-PROTO/1.0 手机端直传建单接口（X-Pair-Token 鉴权 + 幂等去重 + 照片存储 + SSE 广播）。"""
    if not _authorize_pair_token_or_session(request):
        return JSONResponse(
            status_code=401,
            content={"protocol": PROTOCOL_VERSION, "ok": False, "error": "PAIR_TOKEN_INVALID", "message": "配对码不匹配或已重置"},
        )

    payload = envelope.get("payload") if isinstance(envelope.get("payload"), dict) else envelope
    device = envelope.get("device") if isinstance(envelope.get("device"), dict) else {}
    idem_header = (request.headers.get("X-Idempotency-Key") or "").strip()
    client_msg_id = str(idem_header or envelope.get("client_msg_id") or "").strip()

    station_name = str(payload.get("station_name") or payload.get("stationName") or "").strip()
    if not station_name:
        return JSONResponse(
            status_code=400,
            content={"protocol": PROTOCOL_VERSION, "ok": False, "error": "STATION_NAME_REQUIRED", "message": "缺少站点名称"},
        )

    with get_db_connection() as conn:
        if client_msg_id:
            existing = get_error_report_by_client_msg_id(conn, client_msg_id)
            if existing is not None:
                ticket = to_cl_proto_ticket(existing)
                return JSONResponse(
                    status_code=200,
                    content={
                        "protocol": PROTOCOL_VERSION,
                        "ok": True,
                        "deduplicated": True,
                        "ticket_id": ticket["ticket_id"],
                        "client_msg_id": client_msg_id,
                        "status": ticket["status"],
                        "alt_bay": ticket["alt_bay"],
                        "reward_kwh": ticket["reward_kwh"],
                        "photo_urls": ticket["photo_urls"],
                        "received_at": ticket["received_at"],
                        "item": ticket,
                    },
                )

        bay_id = str(payload.get("bay_id") or payload.get("bay") or "D01").strip()[:30]
        alt_bay = str(payload.get("alt_bay") or ("D02" if bay_id != "D02" else "D03")).strip()[:30]
        fault_codes = [str(c) for c in (payload.get("fault_codes") or [])]
        fault_labels = [str(lb) for lb in (payload.get("fault_labels") or payload.get("faults") or [])]
        if not fault_labels:
            fault_labels = ["桩体异常"]
        note = str(payload.get("note") or payload.get("description") or "").strip()[:500]
        desc = note or f"{bay_id} 桩现场上报：{'、'.join(fault_labels)}"
        severity = str(payload.get("severity") or "medium").lower()
        if severity not in {"high", "medium", "low"}:
            severity = "medium"

        loc = payload.get("location") if isinstance(payload.get("location"), dict) else {}
        raw_lng = loc.get("lng", payload.get("lng"))
        raw_lat = loc.get("lat", payload.get("lat"))
        lng = float(raw_lng) if raw_lng is not None else None
        lat = float(raw_lat) if raw_lat is not None else None

        device_info = {
            "device_id": str(device.get("device_id") or ""),
            "client": str(device.get("client") or "mobile-web"),
            "model": str(device.get("model") or "Mobile"),
            "app_version": str(device.get("app_version") or "1.0.0"),
        }
        final_msg_id = client_msg_id or f"srv_{secrets.token_hex(4)}"

        created = create_error_report(
            conn,
            station_id=str(payload.get("station_id") or payload.get("stationId") or ""),
            station_name=station_name,
            category=derive_category_from_faults(fault_codes, fault_labels),
            severity=severity,
            description=desc,
            reporter_name=device_info["model"] or "移动端用户",
            source=device_info["client"] or "mobile",
            lng=lng,
            lat=lat,
            client_msg_id=final_msg_id,
            bay_id=bay_id,
            alt_bay=alt_bay,
            fault_codes=fault_codes,
            fault_labels=fault_labels,
            device_id=device_info["device_id"],
            device_info=device_info,
            scenario=str(payload.get("scenario") or "weekday_afternoon"),
            reward_kwh=10,
            dispatch_stage="OPEN",
        )

        photos_in = list(payload.get("photos") or [])
        if photos_in:
            photo_urls = save_fault_photos(created["ticket_code"], photos_in)
            if photo_urls:
                updated = update_error_report(
                    conn,
                    created["id"],
                    {"photo_urls_json": json.dumps(photo_urls, ensure_ascii=False)},
                )
                if updated:
                    created = updated
        unread_count = _safe_unread_count(conn)

    ticket = to_cl_proto_ticket(created)
    publish_sse_event("fault.created", {"report": created, "ticket": ticket, "unread_count": unread_count})
    return JSONResponse(
        status_code=201,
        content={
            "protocol": PROTOCOL_VERSION,
            "ok": True,
            "deduplicated": False,
            "ticket_id": ticket["ticket_id"],
            "client_msg_id": ticket["client_msg_id"],
            "status": ticket["status"],
            "alt_bay": ticket["alt_bay"],
            "reward_kwh": ticket["reward_kwh"],
            "photo_urls": ticket["photo_urls"],
            "received_at": ticket["received_at"],
            "item": ticket,
        },
    )


@router.get("/api/v1/fault-reports")
def cl_proto_list_fault_reports(
    device_id: str = Query(default="", description="手机端设备 ID，用于拉取个人近期进度"),
    status: str = Query(default="", description="按状态筛选：OPEN/ACKED/DISPATCHED/RESOLVED"),
    limit: int = Query(default=80, ge=1, le=200),
):
    """CL-PROTO/1.0 查询工单进度（供手机端「近期上报进度」实时同步 PC 处理状态）。"""
    stage_upper = status.strip().upper()
    desktop_status = None
    if stage_upper == "OPEN":
        desktop_status = "pending"
    elif stage_upper in {"ACKED", "DISPATCHED"}:
        desktop_status = "processing"
    elif stage_upper == "RESOLVED":
        desktop_status = "resolved"

    with get_db_connection() as conn:
        result = list_error_reports(
            conn,
            status=desktop_status,
            device_id=device_id.strip() or None,
            limit=limit,
            offset=0,
        )
    tickets = [to_cl_proto_ticket(item) for item in result["items"]]
    if stage_upper in {"ACKED", "DISPATCHED"}:
        tickets = [tk for tk in tickets if tk["status"] == stage_upper]
    return {"protocol": PROTOCOL_VERSION, "ok": True, "items": tickets}


@router.patch("/api/v1/fault-reports/{ticket_ref}")
def cl_proto_patch_fault_report(
    ticket_ref: str,
    payload: ClProtoStatusPatchRequest,
    request: Request,
):
    """CL-PROTO/1.0 按工单编号或 ID 推进处置状态（需桌面登录或有效配对码）。"""
    if not _authorize_pair_token_or_session(request):
        return JSONResponse(status_code=401, content={"protocol": PROTOCOL_VERSION, "ok": False, "error": "UNAUTHORIZED"})
    updates: dict[str, Any] = {
        "dispatch_stage": payload.status,
        "is_read": payload.status != "OPEN",
    }
    if payload.pc_remark.strip():
        updates["handle_note"] = payload.pc_remark.strip()
    with get_db_connection() as conn:
        updated = update_error_report(conn, ticket_ref, updates)
        unread_count = _safe_unread_count(conn) if updated else 0
    if not updated:
        return JSONResponse(status_code=404, content={"protocol": PROTOCOL_VERSION, "ok": False, "error": "TICKET_NOT_FOUND"})
    ticket = to_cl_proto_ticket(updated)
    publish_sse_event("fault.updated", {"report": updated, "ticket": ticket, "unread_count": unread_count})
    return {"protocol": PROTOCOL_VERSION, "ok": True, "item": ticket}


@router.get("/api/v1/fault-reports/{ticket_ref}/photos/{idx}")
def cl_proto_get_fault_photo(ticket_ref: str, idx: int):
    """安全返回移动端上传的现场拍照图片。"""
    found = find_fault_photo(ticket_ref, idx)
    if not found:
        return JSONResponse(status_code=404, content={"error": "照片不存在"})
    raw_bytes, mime = found
    return Response(content=raw_bytes, media_type=mime, headers={"Cache-Control": "public, max-age=86400"})


@router.get("/api/v1/events/stream")
async def cl_proto_event_stream(
    request: Request,
    lastEventId: str = Query(default=""),
):
    """CL-PROTO/1.0 SSE 实时事件流（需桌面登录或 X-Pair-Token / token 参数）。"""
    token_q = (request.query_params.get("token") or "").strip().upper()
    expected = load_or_create_pair_token()
    if not _authorize_pair_token_or_session(request) and not (expected and token_q == expected):
        return JSONResponse(status_code=401, content={"protocol": PROTOCOL_VERSION, "ok": False, "error": "UNAUTHORIZED"})
    return await _build_sse_response(request, lastEventId)


@router.get("/api/v1/download/app.apk")
def download_mobile_apk():
    """若已存在构建好的 Android APK，提供局域网便捷下载。"""
    apk_path = resolve_legacy_apk_file()
    if not apk_path.is_file():
        return JSONResponse(status_code=404, content={"error": "未找到本地 APK 文件"})
    return FileResponse(
        path=apk_path,
        media_type="application/vnd.android.package-archive",
        filename="ChargeLink-Weidu-debug.apk",
    )


async def _build_sse_response(request: Request, last_event_id_param: str) -> StreamingResponse:
    raw_last = (request.headers.get("Last-Event-ID") or last_event_id_param or "").strip()
    last_id = int(raw_last) if raw_last.isdigit() else None
    loop = asyncio.get_running_loop()
    sub_q, missed = subscribe_sse(loop, last_id)

    async def event_generator():
        try:
            yield f": connected {PROTOCOL_VERSION}\n\n"
            for ev in missed:
                payload = json.dumps(ev, ensure_ascii=False)
                yield f"id: {ev['event_id']}\nevent: {ev['event']}\ndata: {payload}\n\n"
            while True:
                if await request.is_disconnected():
                    break
                try:
                    ev = await asyncio.wait_for(sub_q.get(), timeout=25.0)
                    payload = json.dumps(ev, ensure_ascii=False)
                    yield f"id: {ev['event_id']}\nevent: {ev['event']}\ndata: {payload}\n\n"
                except asyncio.TimeoutError:
                    yield f": heartbeat {now_iso()}\n\n"
        finally:
            unsubscribe_sse(loop, sub_q)

    return StreamingResponse(
        event_generator(),
        media_type="text/event-stream; charset=utf-8",
        headers={
            "Cache-Control": "no-cache, no-transform",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )
