"""免配对扫码入口与登录后可用的桌面端回流接口。"""
import base64
import json
import re
from typing import Annotated, Literal
from urllib.parse import urlsplit

from fastapi import APIRouter, Depends, Header, HTTPException, Path, Query, Request, Response
from pydantic import AliasChoices, BaseModel, ConfigDict, Field, field_validator

from backend.operations import public_h5 as h5
from backend.db import DatabaseUnavailableError, get_db_connection
from backend.operations.error_reports import (
    count_unread_error_reports, create_error_report, ensure_error_reports_table,
    get_error_report_by_client_msg_id, update_error_report,
)
from backend.operations.error_reports_bridge import (
    derive_category_from_faults, publish_sse_event, save_fault_photos, to_cl_proto_ticket,
)
from backend.operations.qr_svg import make_qr_svg
from backend.operations import site_suggestions
from backend.routers.auth import require_auth

router = APIRouter(prefix='/api/v1/public', tags=['public-h5'])
pc_router = APIRouter(prefix='/api', dependencies=[Depends(require_auth)], tags=['public-reflow'])
StationId = Annotated[str, Path(min_length=1, max_length=120, pattern=r'^[^\x00-\x1f]+$')]
Text = Annotated[str, Field(max_length=80, pattern=r'^[^\x00]*$')]


class CrowdSample(BaseModel):
    station_id: Text = Field(min_length=1)
    crowd_level: Literal['none', 'short_1_2', 'long_3_plus']
    ice_occupied: bool = Field(strict=True)
    device_id: Text = ''


class PublicSuggestion(site_suggestions.Suggestion):
    scene_tag: Literal['old_community', 'mall', 'office', 'ride_hailing', 'township', ''] = ''
    time_pref: Literal['night_slow', 'day_fast', 'both', ''] = ''


class ProgressUpdate(BaseModel):
    progress_stage: Literal['collected', 'survey_dispatched', 'shortlisted', 'planned']
    public_reply: str | None = Field(None, max_length=500, pattern=r'^[^\x00]*$')


class EntranceUpdate(BaseModel):
    model_config = ConfigDict(extra='forbid', str_strip_whitespace=True, allow_inf_nan=False)
    height_limit_m: float | None = Field(None, gt=0, le=100)
    free_parking_min: int | None = Field(None, ge=0, le=2147483647)
    parking_fee_per_hour: float | None = Field(None, ge=0)
    gate_note: str | None = Field(None, max_length=500, pattern=r'^[^\x00]*$')
    wechat_short_link: str | None = Field(None, max_length=1024)

    @field_validator('wechat_short_link')
    @classmethod
    def check_link(cls, link):
        if not link:
            return None
        parsed = urlsplit(link)
        if (parsed.scheme != 'https' or not parsed.hostname or parsed.username is not None
                or re.search(r'[\s\x00-\x1f\\]', link)):
            raise ValueError('导视短链必须为 HTTPS 地址')
        return link


class FaultReport(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, allow_inf_nan=False)
    station_id: Text = Field(min_length=1)
    station_name: str = Field('', max_length=120, pattern=r'^[^\x00]*$')
    bay_id: str = Field('', max_length=30, pattern=r'^[^\x00]*$', validation_alias=AliasChoices('bay_id', 'bay'))
    device_id: Text = ''
    description: str = Field('', max_length=600, pattern=r'^[^\x00]*$', validation_alias=AliasChoices('description', 'note'))
    severity: Literal['high', 'medium', 'low'] = 'medium'
    fault_codes: list[Text] = Field(default_factory=list, max_length=12)
    fault_labels: list[Text] = Field(default_factory=list, max_length=12, validation_alias=AliasChoices('fault_labels', 'faults'))
    lng: float | None = Field(None, ge=-180, le=180)
    lat: float | None = Field(None, ge=-90, le=90)
    photos: list[str | dict] = Field(default_factory=list, max_length=4)

    @field_validator('photos')
    @classmethod
    def check_photos(cls, photos):
        for photo in photos:
            url = photo if isinstance(photo, str) else photo.get('data_url') or photo.get('dataUrl')
            if not isinstance(url, str) or len(url) > 5592440:
                raise ValueError('照片格式错误或单张超过 4 MB')
            header, _, data = url.partition(',')
            if not re.fullmatch(r'data:image/(png|jpeg|jpg|webp);base64', header, re.I):
                raise ValueError('照片仅支持 PNG、JPEG 或 WebP')
            raw = base64.b64decode(data, validate=True)
            if not raw or len(raw) > 4 * 1024 * 1024:
                raise ValueError('照片为空或单张超过 4 MB')
        return photos


def _limit_device(request, device, limit):
    ip = request.client.host if request.client else ''
    key = h5.anonymous_key(ip, device)
    h5.check_rate_limit(request.method + request.url.path, key, limit)
    return key


@router.get('/stations/{station_id}/scan-context')
def scan_context(station_id: StationId, bay: str = Query('', max_length=30, pattern=r'^[^\x00]*$')):
    station, candidates, defaults = h5.station_context(station_id)
    ticket = None
    with get_db_connection() as conn, conn.cursor() as cur:
        if bay:
            ensure_error_reports_table(conn)
            cur.execute("""
                SELECT bay_sealed,ticket_code FROM mobile_error_reports WHERE station_id=%s AND bay_id=%s
                    AND dispatch_stage <> 'RESOLVED' AND status <> 'resolved'
                ORDER BY bay_sealed DESC, created_at DESC LIMIT 1
            """, (station_id, bay))
            ticket = cur.fetchone()
        h5.ensure_tables(cur)
        entrance = h5.entrance_meta(cur, station_id, defaults)
        summary = h5.crowd_summary(station_id, cur)
    return {'station': station, 'entrance_meta': entrance, 'transfer_candidates': candidates,
            'bay': {'bay_id': bay, 'bay_sealed': bool(ticket and ticket[0]), 'open_ticket_code': ticket[1] if ticket else None},
            'crowd_summary': {**summary, 'counts': summary['counts_7d']}, 'data_notice': h5.DATA_NOTICE}


@router.post('/fault-reports', status_code=201)
def public_fault_report(body: FaultReport, request: Request, response: Response,
                        idempotency_key: str = Header('', alias='X-Idempotency-Key', max_length=200)):
    device = _limit_device(request, body.device_id, 6)
    key = idempotency_key.strip()
    # 与配对协议分隔幂等键空间；重复上报不写照片、不重复推送。
    msg_id = 'h5_' + h5.anonymous_key(body.station_id, key) if key else ''
    with get_db_connection() as conn, conn.cursor() as cur:
        ensure_error_reports_table(conn)
        if msg_id:
            cur.execute('SELECT pg_advisory_xact_lock(2930021, hashtext(%s))', (msg_id,))
            existing = get_error_report_by_client_msg_id(conn, msg_id)
            if existing:
                response.status_code = 200
                return {'ok': True, 'duplicate': True, 'ticket_id': existing['ticket_code']}
        station = h5.station_catalog(body.station_id).get(body.station_id)
        name = station['props'].get('name') if station else body.station_name
        if not name:
            raise HTTPException(404, '未找到充电站')
        report = create_error_report(
            conn, station_id=body.station_id, station_name=name[:120], bay_id=body.bay_id,
            source='wechat_scan', reporter_role='owner', bay_sealed=False, dispatch_stage='OPEN',
            client_msg_id=msg_id, device_id=device, severity=body.severity, lng=body.lng, lat=body.lat,
            category=derive_category_from_faults(body.fault_codes, body.fault_labels),
            fault_codes=body.fault_codes, fault_labels=body.fault_labels,
            description=body.description or '、'.join(body.fault_labels) or '扫码上报桩体异常',
        )
        if body.photos:
            urls = save_fault_photos(report['ticket_code'], body.photos)
            report = update_error_report(conn, report['id'], {'photo_urls_json': json.dumps(urls)})
        unread = count_unread_error_reports(conn)
    publish_sse_event('fault.created', {'report': report, 'ticket': to_cl_proto_ticket(report), 'unread_count': unread})
    return {'ok': True, 'duplicate': False, 'ticket_id': report['ticket_code']}


@router.post('/crowd-samples', status_code=201)
def submit_crowd_sample(body: CrowdSample, request: Request):
    device = _limit_device(request, body.device_id, 10)
    with h5.crowd_cooldown(body.station_id, device), get_db_connection() as conn, conn.cursor() as cur:
        h5.ensure_tables(cur)
        h5.record_crowd_sample(cur, body.station_id, device, body.crowd_level, body.ice_occupied)
        return h5.crowd_summary(body.station_id, cur)


@router.get('/site-suggestions')
def public_suggestions(request: Request, device: str = Query('', max_length=160)):
    _limit_device(request, device, 30)
    with get_db_connection() as conn, conn.cursor() as cur:
        h5.ensure_tables(cur)
        return h5.suggestion_snapshot(cur, device)


@router.post('/site-suggestions')
def add_public_suggestion(body: PublicSuggestion, request: Request):
    _limit_device(request, body.device, 5)
    with get_db_connection() as conn, conn.cursor() as cur:
        h5.ensure_tables(cur)
        added = site_suggestions.insert_suggestion(cur, body, public=True)
        return {**h5.suggestion_snapshot(cur, body.device), 'duplicate': not added}


@pc_router.get('/stations/{station_id}/crowd-summary')
def station_crowd_summary(station_id: StationId):
    try:
        with get_db_connection() as conn, conn.cursor() as cur:
            h5.ensure_tables(cur)
            return h5.crowd_summary(station_id, cur)
    except DatabaseUnavailableError:
        return h5.crowd_summary(station_id)


@pc_router.get('/collab/stations/{station_id}/entrance-meta')
def get_entrance_meta(station_id: StationId):
    defaults = h5.parking_defaults(h5.station_catalog(station_id).get(station_id))
    with get_db_connection() as conn, conn.cursor() as cur:
        h5.ensure_tables(cur)
        return h5.entrance_meta(cur, station_id, defaults)


@pc_router.patch('/collab/stations/{station_id}/entrance-meta')
def patch_entrance_meta(station_id: StationId, body: EntranceUpdate):
    changes = body.model_dump(exclude_unset=True)
    if not changes:
        raise HTTPException(422, '请至少修改一个入口字段')
    # 首次保存带上站点原值；后续只改显式提交的字段，允许用 null 清空。
    values = {**h5.parking_defaults(h5.station_catalog(station_id).get(station_id)), **changes}
    columns = ','.join(values)
    placeholders = ','.join(['%s'] * len(values))
    assignments = ','.join(f'{field}=EXCLUDED.{field}' for field in changes)
    with get_db_connection() as conn, conn.cursor() as cur:
        h5.ensure_tables(cur)
        cur.execute(f"""
            INSERT INTO station_entrance_meta(station_id,{columns}) VALUES (%s,{placeholders})
            ON CONFLICT(station_id) DO UPDATE SET {assignments},updated_at=NOW()
        """, (station_id, *values.values()))
        return h5.entrance_meta(cur, station_id)


@pc_router.get('/collab/site-suggestions')
def collab_site_suggestions():
    with get_db_connection() as conn, conn.cursor() as cur:
        h5.ensure_tables(cur)
        return h5.suggestion_snapshot(cur)


@pc_router.patch('/collab/site-suggestions/{suggestion_id}/progress')
def update_progress(suggestion_id: int, body: ProgressUpdate):
    with get_db_connection() as conn, conn.cursor() as cur:
        h5.ensure_tables(cur)
        fields = ('id', 'name', 'lng', 'lat', 'radius', 'scene_tag', 'time_pref', 'channel',
                  'progress_stage', 'public_reply', 'created')
        cur.execute(f"""
            UPDATE mobile_site_suggestions SET progress_stage=%s,public_reply=COALESCE(%s,public_reply)
            WHERE id=%s RETURNING {','.join(fields)}
        """, (body.progress_stage, body.public_reply, suggestion_id))
        row = cur.fetchone()
        if not row:
            raise HTTPException(404, '未找到建站建议')
        item = dict(zip(fields, row))
        if item['lng'] is not None and item['lat'] is not None:
            item['wgs84_lng'], item['wgs84_lat'] = h5.gcj02_to_wgs84(item['lng'], item['lat'])
        return item


@pc_router.get('/collab/stations/{station_id}/qr-pack')
def station_qr_pack(station_id: StationId, bays: str = Query('', max_length=4000), base_url: str = Query('', max_length=2048)):
    bay_ids = list(dict.fromkeys(bay.strip() for bay in bays.split(',') if bay.strip()))
    if len(bay_ids) > 128 or any(len(bay) > 30 or not bay.isprintable() for bay in bay_ids):
        raise HTTPException(422, '最多导出 128 个枪位，每个编号不超过 30 字符')
    items = []
    for bay in ['', *bay_ids]:
        url = h5.scan_url(station_id, bay, base_url)
        try:
            svg = make_qr_svg(url)
        except ValueError as exc:
            raise HTTPException(422, str(exc)) from exc
        items.append({'kind': 'bay' if bay else 'guide', 'bay_id': bay, 'url': url, 'svg': svg})
    return {'station_id': station_id, 'items': items}
