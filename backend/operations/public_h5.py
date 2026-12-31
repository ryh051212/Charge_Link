"""扫码回流的匿名限频、独立采样与民意参考层。原始坐标和订单数据均不改写。"""
from collections import Counter, OrderedDict, deque
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from functools import lru_cache
from hashlib import sha256
import json
import math
import os
from threading import Lock
from time import monotonic
from urllib.parse import urlencode, urlsplit

from fastapi import HTTPException

from backend.paths import load_regions_registry, resolve_region_asset_file
from backend.regions.region_collectors import gcj02_to_wgs84
from backend.operations import site_suggestions

DATA_NOTICE = '情景估算，实时空枪以现场为准'
CROWD_SOURCE = 'wechat_scan_crowd'
CROWD_LEVELS = ('none', 'short_1_2', 'long_3_plus')
ENTRANCE_FIELDS = ('height_limit_m', 'free_parking_min', 'parking_fee_per_hour', 'gate_note',
                   'wechat_short_link', 'photo_url', 'updated_at')
_rate_lock = Lock()
_windows = OrderedDict()


def anonymous_key(ip: str, device: str) -> str:
    return sha256(f'{ip}\0{device}'.encode()).hexdigest()


def check_rate_limit(scope: str, identity: str, limit: int) -> None:
    """进程内一分钟滑窗拦截突发请求，跨进程的同站冷却另由数据库保证。"""
    with _rate_lock:
        now = monotonic()
        key = (scope, identity)
        hits = _windows.setdefault(key, deque())
        _windows.move_to_end(key)
        while hits and hits[0] <= now - 60:
            hits.popleft()
        if len(hits) >= limit:
            raise HTTPException(429, '请求过于频繁，请稍后再试')
        hits.append(now)
        if len(_windows) > 10000:
            _windows.popitem(last=False)


def ensure_tables(cur):
    cur.execute("""
        SELECT to_regclass('mobile_crowd_samples'), to_regclass('station_entrance_meta'),
               to_regclass('mobile_site_references'), COUNT(*) = 5
        FROM pg_attribute WHERE attrelid = to_regclass('mobile_site_suggestions') AND NOT attisdropped
        AND attname IN ('scene_tag','time_pref','channel','progress_stage','public_reply')
    """)
    if all(cur.fetchone()):
        return
    cur.execute('SELECT pg_advisory_xact_lock(2930020)')
    site_suggestions.ensure_tables(cur)
    cur.execute("""
        ALTER TABLE mobile_site_suggestions
            ADD COLUMN IF NOT EXISTS scene_tag TEXT NOT NULL DEFAULT '',
            ADD COLUMN IF NOT EXISTS time_pref TEXT NOT NULL DEFAULT '',
            ADD COLUMN IF NOT EXISTS channel TEXT NOT NULL DEFAULT 'paired',
            ADD COLUMN IF NOT EXISTS progress_stage TEXT NOT NULL DEFAULT 'collected',
            ADD COLUMN IF NOT EXISTS public_reply TEXT NOT NULL DEFAULT '';
        CREATE TABLE IF NOT EXISTS mobile_crowd_samples (
            id BIGSERIAL PRIMARY KEY, station_id TEXT NOT NULL, anonymous_hash TEXT NOT NULL,
            crowd_level TEXT NOT NULL CHECK (crowd_level IN ('none','short_1_2','long_3_plus')),
            ice_occupied BOOLEAN NOT NULL, source TEXT NOT NULL DEFAULT 'wechat_scan_crowd',
            sampled_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE INDEX IF NOT EXISTS crowd_station_time ON mobile_crowd_samples(station_id, sampled_at DESC);
        CREATE TABLE IF NOT EXISTS station_entrance_meta (
            station_id TEXT PRIMARY KEY, height_limit_m DOUBLE PRECISION, free_parking_min INTEGER,
            parking_fee_per_hour DOUBLE PRECISION, gate_note TEXT, wechat_short_link TEXT, photo_url TEXT,
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
    """)


@contextmanager
def crowd_cooldown(station_id, anonymous_hash):
    """重复点击不占用数据库连接；仅在事务提交后开始计时。"""
    key = ('crowd', station_id, anonymous_hash)
    with _rate_lock:
        if key in _windows and monotonic() - _windows[key][0] < 900:
            raise HTTPException(429, '同一站点请间隔 15 分钟再反馈')
    yield
    with _rate_lock:
        _windows[key] = deque([monotonic()])
        _windows.move_to_end(key)
        if len(_windows) > 10000:
            _windows.popitem(last=False)


def record_crowd_sample(cur, station_id, anonymous_hash, crowd_level, ice_occupied):
    cur.execute('SELECT pg_advisory_xact_lock(hashtext(%s), hashtext(%s))', (station_id, anonymous_hash))
    cur.execute("""
        INSERT INTO mobile_crowd_samples(station_id,anonymous_hash,crowd_level,ice_occupied,source)
        SELECT %s,%s,%s,%s,%s WHERE NOT EXISTS (
            SELECT 1 FROM mobile_crowd_samples WHERE station_id=%s AND anonymous_hash=%s
            AND sampled_at > NOW() - INTERVAL '15 minutes'
        ) RETURNING id
    """, (station_id, anonymous_hash, crowd_level, ice_occupied, CROWD_SOURCE, station_id, anonymous_hash))
    if not cur.fetchone():
        raise HTTPException(429, '同一站点请间隔 15 分钟再反馈')


def crowd_summary(station_id, cur=None):
    counts = {days: dict.fromkeys((*CROWD_LEVELS, 'ice_occupied'), 0) for days in (7, 30)}
    last_sampled_at = None
    if cur is not None:
        cur.execute("""
            SELECT crowd_level, COUNT(*) FILTER (WHERE sampled_at >= NOW() - INTERVAL '7 days'),
                COUNT(*), COUNT(*) FILTER (WHERE ice_occupied AND sampled_at >= NOW() - INTERVAL '7 days'),
                COUNT(*) FILTER (WHERE ice_occupied), MAX(sampled_at)
            FROM mobile_crowd_samples WHERE station_id=%s AND source=%s
                AND sampled_at >= NOW() - INTERVAL '30 days' GROUP BY crowd_level
        """, (station_id, CROWD_SOURCE))
        for level, n7, n30, ice7, ice30, latest in cur.fetchall():
            counts[7][level] = n7
            counts[30][level] = n30
            counts[7]['ice_occupied'] += ice7
            counts[30]['ice_occupied'] += ice30
            if last_sampled_at is None or latest > last_sampled_at:
                last_sampled_at = latest
    result = {'station_id': station_id, 'source': CROWD_SOURCE, 'source_label': '扫码众包采样（非真实订单）',
              'last_sampled_at': last_sampled_at}
    for days, values in counts.items():
        result[f'counts_{days}d'] = values
        result[f'total_{days}d'] = sum(values[level] for level in CROWD_LEVELS)
    return result


def suggestion_snapshot(cur, device=''):
    data = site_suggestions.snapshot(cur, device, extended=True)
    items = data['items']
    for rows in (items, data['references']):
        for row in rows:
            row['wgs84_lng'], row['wgs84_lat'] = gcj02_to_wgs84(row['lng'], row['lat'])
    data['wgs84_converted'] = True
    for key in ('scene_tag', 'time_pref'):
        field = 'scene_breakdown' if key == 'scene_tag' else 'time_pref_breakdown'
        data[field] = Counter(item[key] for item in items if item[key])
    # 直接重合的不同设备计一次；避免把链式相邻误称为同一共识点。
    groups = {}
    for ref in data['references']:
        point = (ref['wgs84_lng'], ref['wgs84_lat'])
        groups.setdefault(point, set()).update((ref['a'], ref['b']))
    sources = {item['id']: item['source'] for item in items}
    clusters = [{'wgs84_lng': x, 'wgs84_lat': y, 'ids': sorted(ids), 'count': len({sources[i] for i in ids})}
                for (x, y), ids in groups.items()]
    data['hot_clusters'] = sorted(clusters, key=lambda c: c['count'], reverse=True)[:10]
    return data


def scan_url(station_id, bay='', base_url=''):
    base = (base_url or os.getenv('PUBLIC_H5_BASE_URL') or 'https://chargelink-weidu-app.netlify.app').strip().rstrip('/')
    try:
        parsed = urlsplit(base)
        if (parsed.scheme != 'https' or not parsed.hostname or parsed.username is not None
                or parsed.query or parsed.fragment or '\\' in base or any(c.isspace() for c in base)):
            raise ValueError
        _ = parsed.port
    except ValueError:
        raise HTTPException(422, '请提供有效的 HTTPS 站点根地址') from None
    query = {'station': station_id, **({'bay': bay} if bay else {'tab': 'guide'})}
    return f'{base}/public/scan?{urlencode(query)}'


def entrance_meta(cur, station_id, defaults=None):
    cur.execute(f"SELECT {','.join(ENTRANCE_FIELDS)} FROM station_entrance_meta WHERE station_id=%s", (station_id,))
    row = cur.fetchone()
    data = dict(zip(ENTRANCE_FIELDS, row)) if row else dict.fromkeys(ENTRANCE_FIELDS)
    if not row and defaults:
        data.update(defaults)
    if not data['wechat_short_link']:
        data['default_guide_url'] = scan_url(station_id)
    return data


def _number(value):
    if value is None or isinstance(value, bool):
        return None
    try:
        number = float(value)
    except (ValueError, TypeError):
        return None
    return number if math.isfinite(number) else None


@lru_cache(maxsize=8)
def _station_index(path, modified_ns):
    # 以文件更新时间作缓存键，研究区资产替换后无需重启。
    stations = {}
    for feature in json.loads(path.read_text(encoding='utf-8-sig')).get('features', []):
        props = feature.get('properties') or {}
        coords = (feature.get('geometry') or {}).get('coordinates') or []
        if len(coords) < 2:
            continue
        lng, lat = map(_number, coords[:2])
        if lng is None or lat is None:
            continue
        sid = str(props.get('id') or props.get('source_id') or f'{lng:.5f},{lat:.5f}')
        stations[sid] = {'id': sid, 'lng': lng, 'lat': lat, 'props': props}
    return stations


def station_catalog(station_id):
    default, regions = load_regions_registry()
    for region in dict.fromkeys([default, *regions]):
        path = resolve_region_asset_file(region, 'stations')
        if path and path.is_file():
            stations = _station_index(path, path.stat().st_mtime_ns)
            if station_id in stations:
                return stations
    return {}


def parking_defaults(station):
    props = station['props'] if station else {}
    return {'free_parking_min': _number(props.get('free_parking_minutes')),
            'parking_fee_per_hour': _number(props.get('parking_fee_cny_per_hour')),
            'height_limit_m': _number(props.get('height_limit_m'))}


def station_context(station_id):
    stations = station_catalog(station_id)
    if not stations:
        raise HTTPException(404, '未找到充电站')
    origin = stations[station_id]
    props = origin['props']
    hour = datetime.now(timezone(timedelta(hours=8))).hour
    period = ('early_morning', 'morning', 'afternoon', 'night')[hour // 6]
    prices = props.get('total_price_by_period') or {}
    station = {key: origin[key] for key in ('id', 'lng', 'lat')}
    station.update({key: props.get(key) for key in ('name', 'address', 'opening_hours')})
    station.update({key: _number(props.get(key)) for key in ('dc_guns', 'ac_guns')})
    station['current_price_yuan'] = _number(prices.get(period, props.get('current_price_yuan')))
    candidates = []
    for sid, other in stations.items():
        if sid == station_id or other['props'].get('public_access') is False:
            continue
        distance = round(site_suggestions.distance_m(origin, other))
        # 直线距离按 1.3 绕行系数、城区 25 km/h 估算，不宣称有实时空枪。
        candidates.append({'id': sid, 'name': other['props'].get('name'), 'distance_m': distance,
                           'est_drive_min': max(1, math.ceil(distance * 1.3 * 60 / 25000)), 'notice': DATA_NOTICE})
    return station, sorted(candidates, key=lambda item: item['distance_m'])[:3], parking_defaults(origin)
