"""配对设备的建站建议接口。"""
from fastapi import APIRouter, Depends, HTTPException, Request, Response

from backend.db import get_db_connection
from backend.operations.error_reports_bridge import load_or_create_pair_token
from backend.operations.site_suggestions import Suggestion, ensure_tables, insert_suggestion, snapshot
from backend.routers.auth import read_session_from_request


def require_pair(request: Request, response: Response):
    response.headers["Cache-Control"] = "no-store"
    token = request.headers.get("X-Pair-Token", "").strip().upper()
    if token and token == load_or_create_pair_token():
        return
    if not read_session_from_request(request):
        raise HTTPException(403, "请先配对 PC")


router = APIRouter(prefix="/api/v1/site-suggestions", dependencies=[Depends(require_pair)])


@router.get("")
def list_suggestions(device: str = ""):
    with get_db_connection() as conn, conn.cursor() as cur:
        ensure_tables(cur)
        return snapshot(cur, device)


@router.post("")
def create_suggestion(body: Suggestion):
    with get_db_connection() as conn, conn.cursor() as cur:
        ensure_tables(cur)
        added = insert_suggestion(cur, body)
        return {**snapshot(cur, body.device), "duplicate": not added}
