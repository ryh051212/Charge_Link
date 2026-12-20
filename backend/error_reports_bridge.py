"""CL-PROTO/1.0 手机端报错实时接入、配对码鉴权、现场照片存储与 SSE 广播辅助层。"""
from __future__ import annotations

import asyncio
import base64
from collections import deque
from datetime import datetime
import json
import os
from pathlib import Path
import re
import secrets
import socket
import subprocess
import threading
from typing import Any

from backend.paths import PROJECT_ROOT

PROTOCOL_VERSION = "cl-proto/1.0"
VALID_DISPATCH_STAGES = ("OPEN", "ACKED", "DISPATCHED", "RESOLVED")

STAGE_TO_STATUS: dict[str, str] = {
    "OPEN": "pending",
    "ACKED": "processing",
    "DISPATCHED": "processing",
    "RESOLVED": "resolved",
}

STATUS_TO_DEFAULT_STAGE: dict[str, str] = {
    "pending": "OPEN",
    "processing": "DISPATCHED",
    "resolved": "RESOLVED",
}

FAULT_CODE_TO_CATEGORY: dict[str, str] = {
    "CANNOT_START": "device_fault",
    "LOCK_MALFUNCTION": "device_fault",
    "LOW_POWER": "device_fault",
    "OFFLINE": "offline",
    "OTHER": "other",
    "ICE_OCCUPIED": "occupied",
    "WRONG_LOCATION": "location_error",
    "BILLING_ERROR": "price_issue",
}

_TICKET_REF_RE = re.compile(r"^[A-Za-z0-9\-_]{1,64}$")
_DATA_URL_RE = re.compile(r"^data:image/(png|jpeg|jpg|webp);base64,(.+)$", flags=re.S | re.I)

_state_lock = threading.RLock()
_event_history: deque[dict[str, Any]] = deque(maxlen=500)
_next_event_id = 1
_sse_subscribers: list[tuple[asyncio.AbstractEventLoop, asyncio.Queue[dict[str, Any] | None]]] = []
_sse_shutting_down = False


def now_iso() -> str:
    return datetime.now().astimezone().isoformat(timespec="seconds")


def resolve_bridge_state_dir() -> Path:
    configured = os.environ.get("CHARGELINK_BRIDGE_STATE_DIR", "").strip()
    if configured:
        return Path(configured).expanduser().resolve()
    return (PROJECT_ROOT / ".code-quality" / "mobile-bridge").resolve()


def resolve_ai_dir() -> Path:
    configured = os.environ.get("CHARGELINK_AI_DIR", "").strip()
    if configured:
        return Path(configured).expanduser().resolve()
    return (PROJECT_ROOT.parent / "ChargeLink_AI").resolve()


def resolve_photos_dir() -> Path:
    return resolve_bridge_state_dir() / "fault-photos"


def resolve_survey_photos_dir() -> Path:
    return resolve_bridge_state_dir() / "survey-photos"


def resolve_legacy_photos_dir() -> Path:
    return resolve_ai_dir() / "shared-fault-photos"


def resolve_legacy_survey_photos_dir() -> Path:
    return resolve_ai_dir() / "shared-survey-photos"


def resolve_legacy_reports_file() -> Path:
    return resolve_ai_dir() / "shared-fault-reports.json"


def resolve_legacy_repair_meta_file() -> Path:
    return resolve_ai_dir() / "shared-repair-meta.json"


def resolve_legacy_surveys_file() -> Path:
    return resolve_ai_dir() / "shared-survey-records.json"


def resolve_legacy_dispatch_file() -> Path:
    return resolve_ai_dir() / "shared-dispatch-state.json"


def resolve_legacy_apk_file() -> Path:
    return resolve_ai_dir() / "dist-apk" / "ChargeLink-Weidu-debug.apk"


def _pair_config_file() -> Path:
    return resolve_bridge_state_dir() / "pair-config.json"


def _legacy_pair_config_file() -> Path:
    return resolve_ai_dir() / "shared-bridge-config.json"


def detect_lan_ip() -> str:
    """探测本机局域网真实 IP（自动跳过虚拟网卡与代理 TUN 网卡）。"""
    env_ip = os.environ.get("CHARGELINK_LAN_IP", "").strip()
    if env_ip:
        return env_ip
    if os.name == "nt":
        try:
            out = subprocess.check_output(
                ["ipconfig"], stderr=subprocess.DEVNULL, text=True, encoding="gbk", errors="ignore"
            )
            cur_if = ""
            cands: list[tuple[int, str]] = []
            for line in out.splitlines():
                if line and not line[0].isspace():
                    cur_if = line.strip()
                m = re.search(r"IPv4[^:]*:\s*(\d+\.\d+\.\d+\.\d+)", line)
                if m:
                    ip = m.group(1)
                    if ip.startswith(("127.", "169.254.", "198.18.")):
                        continue
                    low = cur_if.lower()
                    if any(
                        bad in low
                        for bad in (
                            "vmware",
                            "virtual",
                            "mihomo",
                            "clash",
                            "tap",
                            "tun",
                            "wsl",
                            "hyper-v",
                            "蓝牙",
                            "bluetooth",
                            "vethernet",
                        )
                    ):
                        continue
                    prio = (
                        0
                        if any(g in low for g in ("wlan", "wi-fi", "wifi", "无线"))
                        else (1 if any(g in low for g in ("ethernet", "以太网")) else 2)
                    )
                    cands.append((prio, ip))
            if cands:
                cands.sort()
                return cands[0][1]
        except Exception:
            pass
    try:
        sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        sock.connect(("8.8.8.8", 80))
        ip = sock.getsockname()[0]
        sock.close()
        if not ip.startswith("198.18."):
            return ip
    except Exception:
        pass
    return "127.0.0.1"


def _write_pair_token_files(token: str) -> None:
    cfg_file = _pair_config_file()
    cfg_file.parent.mkdir(parents=True, exist_ok=True)
    payload = json.dumps({"pair_token": token, "updated_at": now_iso()}, indent=2)
    cfg_file.write_text(payload, encoding="utf-8")


def load_or_create_pair_token() -> str:
    """读取或首次生成 6 位配对码；若已有 ChargeLink_AI 配对配置则自动沿用，避免已装 APK 失效。"""
    env_tok = os.environ.get("CHARGELINK_PAIR_TOKEN", "").strip().upper()
    if env_tok:
        return env_tok

    with _state_lock:
        for candidate in (_pair_config_file(), _legacy_pair_config_file()):
            if candidate.is_file():
                try:
                    cfg = json.loads(candidate.read_text(encoding="utf-8"))
                    tok = str(cfg.get("pair_token") or "").strip().upper()
                    if tok:
                        if candidate != _pair_config_file():
                            _write_pair_token_files(tok)
                        return tok
                except Exception:
                    pass

        tok = "CL" + "".join(secrets.choice("23456789ABCDEFGHJKLMNPQRSTUVWXYZ") for _ in range(4))
        _write_pair_token_files(tok)
        return tok


def reset_pair_token() -> str:
    """重置 6 位配对码并持久化。"""
    with _state_lock:
        tok = "CL" + "".join(secrets.choice("23456789ABCDEFGHJKLMNPQRSTUVWXYZ") for _ in range(4))
        _write_pair_token_files(tok)
        return tok


def build_pair_context(custom_base: str = "", port: int = 8000) -> dict[str, Any]:
    lan_ip = detect_lan_ip()
    default_base = f"http://{lan_ip}:{port}"
    clean_custom = (custom_base or "").strip().rstrip("/")
    eff_base = clean_custom or default_base
    token = load_or_create_pair_token()
    apk_ready = resolve_legacy_apk_file().is_file()
    return {
        "protocol": PROTOCOL_VERSION,
        "lan_ip": lan_ip,
        "port": str(port),
        "pc_base_url": default_base,
        "effective_base_url": eff_base,
        "pair_token": token,
        "pair_url": f"{eff_base}/?t={token}",
        "apk_ready": apk_ready,
        "apk_url": f"{eff_base}/api/v1/download/app.apk" if apk_ready else "",
    }


def sanitize_ticket_ref(ticket_ref: str) -> str | None:
    clean = str(ticket_ref or "").strip()
    if not _TICKET_REF_RE.match(clean):
        return None
    return clean


def save_fault_photos(ticket_ref: str, photos_in: list[Any], *, prefix: str = "") -> list[str]:
    """校验并落盘移动端上传的 Base64 现场/修后照片，返回访问路径列表。"""
    clean_ref = sanitize_ticket_ref(ticket_ref)
    if not clean_ref or not photos_in:
        return []
    photos_dir = resolve_photos_dir()
    photos_dir.mkdir(parents=True, exist_ok=True)
    urls: list[str] = []
    seg = f"_{prefix}_" if prefix else "_"
    url_seg = f"{prefix}-photos" if prefix else "photos"
    for idx, ph in enumerate(photos_in[:4]):
        data_url = ""
        if isinstance(ph, dict):
            data_url = str(ph.get("data_url") or ph.get("dataUrl") or "")
        elif isinstance(ph, str):
            data_url = ph
        m = _DATA_URL_RE.match(data_url)
        if not m:
            continue
        ext = m.group(1).lower()
        if ext == "jpeg":
            ext = "jpg"
        try:
            raw = base64.b64decode(m.group(2), validate=True)
        except Exception:
            continue
        if len(raw) > 4 * 1024 * 1024:
            continue
        fname = f"{clean_ref}{seg}{idx}.{ext}"
        (photos_dir / fname).write_bytes(raw)
        urls.append(f"/api/v1/fault-reports/{clean_ref}/{url_seg}/{idx}")
    return urls


def find_fault_photo(ticket_ref: str, idx: int, *, prefix: str = "") -> tuple[bytes, str] | None:
    """安全查找现场或修后照片文件（先查主库存储目录，再兼容旧 ChargeLink_AI 目录）。"""
    clean_ref = sanitize_ticket_ref(ticket_ref)
    if not clean_ref or idx < 0 or idx > 9:
        return None
    seg = f"_{prefix}_" if prefix else "_"
    for base_dir in (resolve_photos_dir(), resolve_legacy_photos_dir()):
        for ext, mime in (("jpg", "image/jpeg"), ("png", "image/png"), ("webp", "image/webp")):
            fp = base_dir / f"{clean_ref}{seg}{idx}.{ext}"
            if fp.is_file():
                return fp.read_bytes(), mime
    return None


def save_survey_photos(survey_id: str, photos_in: list[Any]) -> list[str]:
    """校验并落盘勘察端上传的水印实景照片，返回访问路径列表。"""
    clean_id = sanitize_ticket_ref(survey_id)
    if not clean_id or not photos_in:
        return []
    photos_dir = resolve_survey_photos_dir()
    photos_dir.mkdir(parents=True, exist_ok=True)
    urls: list[str] = []
    for idx, ph in enumerate(photos_in[:4]):
        data_url = ""
        if isinstance(ph, dict):
            data_url = str(ph.get("data_url") or ph.get("dataUrl") or "")
        elif isinstance(ph, str):
            data_url = ph
        m = _DATA_URL_RE.match(data_url)
        if not m:
            continue
        ext = m.group(1).lower()
        if ext == "jpeg":
            ext = "jpg"
        try:
            raw = base64.b64decode(m.group(2), validate=True)
        except Exception:
            continue
        if len(raw) > 4 * 1024 * 1024:
            continue
        (photos_dir / f"{clean_id}_{idx}.{ext}").write_bytes(raw)
        urls.append(f"/api/v1/surveys/{clean_id}/photos/{idx}")
    return urls


def find_survey_photo(survey_id: str, idx: int) -> tuple[bytes, str] | None:
    """安全查找外业勘察照片文件（先查主库目录，再兼容旧 ChargeLink_AI 目录）。"""
    clean_id = sanitize_ticket_ref(survey_id)
    if not clean_id or idx < 0 or idx > 9:
        return None
    for base_dir in (resolve_survey_photos_dir(), resolve_legacy_survey_photos_dir()):
        for ext, mime in (("jpg", "image/jpeg"), ("png", "image/png"), ("webp", "image/webp")):
            fp = base_dir / f"{clean_id}_{idx}.{ext}"
            if fp.is_file():
                return fp.read_bytes(), mime
    return None


def derive_category_from_faults(fault_codes: list[str], fault_labels: list[str]) -> str:
    for code in fault_codes:
        mapped = FAULT_CODE_TO_CATEGORY.get(str(code).upper())
        if mapped:
            return mapped
    joined = " ".join(str(x) for x in fault_labels)
    if "占位" in joined:
        return "occupied"
    if "计费" in joined or "电价" in joined:
        return "price_issue"
    if "位置" in joined or "定位" in joined:
        return "location_error"
    if "离线" in joined or "断网" in joined:
        return "offline"
    return "device_fault"


def is_task_row_id(ref: str) -> bool:
    """仅把 PostgreSQL SERIAL 范围内的 ASCII 数字当作行号，其余按业务编号查找。"""
    return len(ref) <= 10 and ref.isascii() and ref.isdigit() and 0 < int(ref) <= 2_147_483_647


def normalize_stage_and_status(
    *,
    status: str | None = None,
    dispatch_stage: str | None = None,
) -> tuple[str | None, str | None]:
    """同步状态机：dispatch_stage (OPEN/ACKED/DISPATCHED/RESOLVED) <-> status (pending/processing/resolved)。"""
    clean_stage = dispatch_stage.strip().upper() if isinstance(dispatch_stage, str) and dispatch_stage.strip() else None
    clean_status = status.strip().lower() if isinstance(status, str) and status.strip() else None

    if clean_stage and clean_stage in VALID_DISPATCH_STAGES:
        derived_status = STAGE_TO_STATUS[clean_stage]
        return clean_status or derived_status, clean_stage

    if clean_status and clean_status in STATUS_TO_DEFAULT_STAGE:
        return clean_status, STATUS_TO_DEFAULT_STAGE[clean_status]

    return clean_status, clean_stage


def to_cl_proto_ticket(report: dict[str, Any]) -> dict[str, Any]:
    """将统一报错单对象转换为 CL-PROTO/1.0 兼容载荷（供手机端进度同步与 SSE 广播）。"""
    stage = str(report.get("dispatch_stage") or STATUS_TO_DEFAULT_STAGE.get(report.get("status", "pending"), "OPEN")).upper()
    if stage not in VALID_DISPATCH_STAGES:
        stage = "OPEN"
    ticket_id = str(report.get("ticket_code") or f"CL-{report.get('id')}")
    lng = report.get("lng")
    lat = report.get("lat")
    location = (
        {"coord_sys": "WGS84", "lng": lng, "lat": lat}
        if lng is not None and lat is not None
        else None
    )
    fault_labels = list(report.get("fault_labels") or [])
    if not fault_labels:
        fault_labels = [str(report.get("category") or "现场异常")]
    return {
        "protocol": PROTOCOL_VERSION,
        "id": report.get("id"),
        "ticket_id": ticket_id,
        "client_msg_id": report.get("client_msg_id") or "",
        "status": stage,
        "bay_sealed": bool(report.get("bay_sealed")) and stage != "RESOLVED",
        "desktop_status": report.get("status") or "pending",
        "is_read": bool(report.get("is_read")),
        "station_id": report.get("station_id") or "",
        "station_name": report.get("station_name") or "",
        "bay_id": report.get("bay_id") or "",
        "alt_bay": report.get("alt_bay") or "",
        "fault_codes": list(report.get("fault_codes") or []),
        "fault_labels": fault_labels,
        "severity": report.get("severity") or "medium",
        "note": report.get("description") or "",
        "photo_urls": list(report.get("photo_urls") or []),
        "after_photo_urls": list(report.get("after_photo_urls") or []),
        "reporter_role": report.get("reporter_role"),
        "repair_note": report.get("repair_note"),
        "repair_submitted_at": report.get("repair_submitted_at"),
        "repair_submitted_by": report.get("repair_submitted_by"),
        "repair_reject_reason": report.get("repair_reject_reason"),
        "repair_actions": list(report.get("repair_actions") or []),
        "operator_id": str(report.get("operator_id") or ""),
        "assignee_staff_id": str(report.get("assignee_staff_id") or ""),
        "location": location,
        "scenario": report.get("scenario") or "",
        "device": report.get("device_info") or {},
        "reward_kwh": int(report.get("reward_kwh") or 10),
        "pc_remark": report.get("handle_note") or "",
        "received_at": report.get("created_at") or "",
        "updated_at": report.get("updated_at") or "",
    }


def publish_sse_event(event_name: str, data: dict[str, Any]) -> dict[str, Any]:
    """向全部在线 SSE 订阅者广播实时事件，并写入有限长度补拉缓冲区。"""
    global _next_event_id
    with _state_lock:
        evt_id = _next_event_id
        _next_event_id += 1
        evt = {
            "protocol": PROTOCOL_VERSION,
            "event": event_name,
            "event_id": evt_id,
            "ts": now_iso(),
            "data": data,
        }
        _event_history.append(evt)
        dead: list[tuple[asyncio.AbstractEventLoop, asyncio.Queue[dict[str, Any]]]] = []
        for sub in _sse_subscribers:
            loop, q = sub
            try:
                loop.call_soon_threadsafe(q.put_nowait, evt)
            except Exception:
                dead.append(sub)
        for sub in dead:
            if sub in _sse_subscribers:
                _sse_subscribers.remove(sub)
        return evt


def subscribe_sse(
    loop: asyncio.AbstractEventLoop, last_event_id: int | None = None
) -> tuple[asyncio.Queue[dict[str, Any] | None], list[dict[str, Any]]]:
    """注册 SSE 异步队列并返回断线期间错过的事件切片。"""
    q: asyncio.Queue[dict[str, Any] | None] = asyncio.Queue(maxsize=200)
    with _state_lock:
        _sse_subscribers.append((loop, q))
        missed = [
            ev
            for ev in _event_history
            if last_event_id is not None and int(ev["event_id"]) > last_event_id
        ]
    return q, missed


def unsubscribe_sse(loop: asyncio.AbstractEventLoop, q: asyncio.Queue[dict[str, Any] | None]) -> None:
    with _state_lock:
        pair = (loop, q)
        if pair in _sse_subscribers:
            _sse_subscribers.remove(pair)


def _enqueue_sse_sentinel(q: asyncio.Queue[dict[str, Any] | None]) -> None:
    """在对应事件循环中向满/空队列投递 None 哨兵，唤醒 SSE 生成器立即退出。"""
    if q.full():
        try:
            q.get_nowait()
        except asyncio.QueueEmpty:
            pass
    try:
        q.put_nowait(None)
    except asyncio.QueueFull:
        pass


def is_sse_shutting_down() -> bool:
    with _state_lock:
        return _sse_shutting_down


def reset_sse_shutdown() -> None:
    global _sse_shutting_down
    with _state_lock:
        _sse_shutting_down = False


def shutdown_sse_subscribers() -> None:
    """服务退出或热重载前唤醒全部 SSE 长连接，防止 uvicorn 等待连接关闭而僵死。"""
    global _sse_shutting_down
    with _state_lock:
        _sse_shutting_down = True
        subs = list(_sse_subscribers)
    for loop, q in subs:
        try:
            loop.call_soon_threadsafe(_enqueue_sse_sentinel, q)
        except Exception:
            pass


def active_sse_client_count() -> int:
    with _state_lock:
        return len(_sse_subscribers)


def clear_sse_state_for_test() -> None:
    global _next_event_id, _sse_shutting_down
    with _state_lock:
        _event_history.clear()
        _sse_subscribers.clear()
        _next_event_id = 1
        _sse_shutting_down = False
