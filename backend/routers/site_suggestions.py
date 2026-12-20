"""车主建站建议。高德坐标仅用于近距离比较与展示，不能直接作为选址模型的 WGS84 输入。"""
from collections import defaultdict
from hashlib import sha256
from math import asin, cos, radians, sin, sqrt

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel, Field

from backend.db import get_db_connection
from backend.error_reports_bridge import load_or_create_pair_token
from backend.routers.auth import read_session_from_request


def require_pair(request: Request, response: Response):
    response.headers["Cache-Control"] = "no-store"
    token = request.headers.get("X-Pair-Token", "").strip().upper()
    if token and token == load_or_create_pair_token():
        return
    if not read_session_from_request(request):
        raise HTTPException(403, "请先配对 PC")


router = APIRouter(prefix="/api/v1/site-suggestions", dependencies=[Depends(require_pair)])
POINT_DISTANCE_M = 60


class Suggestion(BaseModel):
    device: str = Field(min_length=8, max_length=160, pattern=r"^[a-zA-Z0-9_.:-]+$")
    name: str = Field(min_length=1, max_length=80)
    lng: float = Field(gt=0, le=180, allow_inf_nan=False)
    lat: float = Field(gt=0, le=90, allow_inf_nan=False)
    radius: int = Field(ge=0, le=1000)


def distance_m(a, b):
    lat1, lat2 = radians(a["lat"]), radians(b["lat"])
    dlon = radians(a["lng"] - b["lng"])
    h = sin((lat1 - lat2) / 2) ** 2 + cos(lat1) * cos(lat2) * sin(dlon / 2) ** 2
    return 12742000 * asin(min(1, sqrt(h)))


def common_point(a, b):
    """点与圈必须真包含；两个圆以心连线上位于交集内的点作为参考。"""
    r1, r2 = a["radius"], b["radius"]
    distance = distance_m(a, b)
    if distance > (r1 + r2 or POINT_DISTANCE_M):
        return None
    weight = r1 / (r1 + r2) if r1 + r2 else 0.5
    return tuple(a[key] + (b[key] - a[key]) * weight for key in ("lng", "lat"))


def ensure_tables(cur):
    cur.execute("SELECT to_regclass('mobile_site_suggestions'), to_regclass('mobile_site_references')")
    if all(cur.fetchone()):
        return
    cur.execute("SELECT pg_advisory_xact_lock(2930018)")
    cur.execute("""
        CREATE TABLE IF NOT EXISTS mobile_site_suggestions (
            id BIGSERIAL PRIMARY KEY, owner TEXT NOT NULL, name TEXT NOT NULL,
            lng DOUBLE PRECISION NOT NULL, lat DOUBLE PRECISION NOT NULL,
            radius INTEGER NOT NULL CHECK (radius BETWEEN 0 AND 1000),
            created TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            UNIQUE(owner,lng,lat,radius)
        );
        CREATE TABLE IF NOT EXISTS mobile_site_references (
            a BIGINT REFERENCES mobile_site_suggestions ON DELETE CASCADE,
            b BIGINT REFERENCES mobile_site_suggestions ON DELETE CASCADE,
            lng DOUBLE PRECISION NOT NULL, lat DOUBLE PRECISION NOT NULL,
            PRIMARY KEY(a,b), CHECK(a < b)
        );
    """)


def device_key(device):
    return sha256(device.encode()).hexdigest()


def snapshot(cur, device, *, extended=False):
    # 同一份快照中的标识只用于区分来源，不向其他车主公开设备号或账号。
    extra = ("scene_tag", "time_pref", "channel", "progress_stage", "public_reply") if extended else ()
    fields = ",".join(("id", "owner", "name", "lng", "lat", "radius", "created", *extra))
    cur.execute(f"SELECT {fields} FROM mobile_site_suggestions ORDER BY id DESC")
    rows = cur.fetchall()
    owners = {row[0]: row[1] for row in rows}
    contacts = defaultdict(set)
    refs = []
    cur.execute("SELECT a,b,lng,lat FROM mobile_site_references ORDER BY b DESC,a DESC")
    for a, b, lng, lat in cur.fetchall():
        if a not in owners or b not in owners:
            continue
        contacts[a].add(owners[b])
        contacts[b].add(owners[a])
        refs.append({"a": a, "b": b, "lng": lng, "lat": lat})
    me = device_key(device)
    aliases = {}
    items = []
    for sid, owner, name, lng, lat, radius, created, *metadata in rows:
        items.append({
            **dict(zip(extra, metadata)),
            "id": sid, "name": name, "lng": lng, "lat": lat, "radius": radius,
            "mine": me == owner, "source": aliases.setdefault(owner, len(aliases) + 1),
            "created": created.isoformat(), "others": len(contacts[sid]),
        })
    return {"items": items, "references": refs, "coord_sys": "GCJ-02", "point_distance_m": POINT_DISTANCE_M}


@router.get("")
def list_suggestions(device: str = ""):
    with get_db_connection() as conn, conn.cursor() as cur:
        ensure_tables(cur)
        return snapshot(cur, device)


def insert_suggestion(cur, body: Suggestion, *, public=False):
    if not body.name.strip() or "\x00" in body.name or 0 < body.radius < 100:
        raise HTTPException(422, "请填写地点，圈选半径为 100 至 1000 米")
    owner = device_key(body.device)
    lng, lat = round(body.lng, 6), round(body.lat, 6)
    current = {"lng": lng, "lat": lat, "radius": body.radius}
    # 串行处理新增，避免两台手机同时提交时都看不到对方。
    cur.execute("SELECT pg_advisory_xact_lock(2930019)")
    fields = 'owner,name,lng,lat,radius'
    values = [owner, body.name.strip(), lng, lat, body.radius]
    if public:
        fields += ',scene_tag,time_pref,channel,progress_stage'
        values.extend([body.scene_tag, body.time_pref, 'wechat_mp', 'collected'])
    placeholders = ','.join(['%s'] * len(values))
    cur.execute(f"""
        INSERT INTO mobile_site_suggestions({fields}) VALUES ({placeholders})
        ON CONFLICT(owner,lng,lat,radius) DO NOTHING RETURNING id
    """, values)
    added = cur.fetchone()
    if not added:
        return None
    cur.execute("""
        SELECT id,lng,lat,radius FROM mobile_site_suggestions
        WHERE owner <> %s AND lat BETWEEN %s AND %s
    """, (owner, lat - 0.019, lat + 0.019))
    matches = []
    for sid, x, y, radius in cur.fetchall():
        point = common_point({"lng": x, "lat": y, "radius": radius}, current)
        if point is not None:
            matches.append((sid, added[0], *point))
    if matches:
        cur.executemany("INSERT INTO mobile_site_references(a,b,lng,lat) VALUES (%s,%s,%s,%s)", matches)
    return added[0]


@router.post("")
def create_suggestion(body: Suggestion):
    with get_db_connection() as conn, conn.cursor() as cur:
        ensure_tables(cur)
        added = insert_suggestion(cur, body)
        return {**snapshot(cur, body.device), "duplicate": not added}

