"""外业人员注册、审批与派单。数据库用例只访问本次启动的临时 PostgreSQL。"""
import asyncio
from contextlib import contextmanager
import hashlib
import os
import secrets
import shutil
import socket
import subprocess

from fastapi.testclient import TestClient
import psycopg2
import pytest

from backend.operations import error_reports_bridge as bridge, staff
from backend.main import app
from backend.routers import auth, error_reports as routes


PAIR = {"X-Pair-Token": "TEST-PAIR"}
ADMIN = {"X-Test-Admin": "yes"}
REGISTER = "/api/v1/staff/register"
ROSTER = "/api/collab/staff"
SURVEY = "/api/collab/surveys/dispatch"
CREATE = "/api/mobile/error-reports"
REPORT = {"station_name": "测试站", "description": "测试报修"}
ACCOUNT = {"username": "tester", "password": "test-only-123", "role": "ops"}
PRIVATE = {"password", "password_hash", "password_salt", "token_hash", "username_norm", "device_id", "phone"}


@pytest.fixture
def client(monkeypatch):
    def session(request):
        if request.headers.get("X-Test-Admin") == "yes":
            return {"username": "reviewer"}
        return None

    monkeypatch.setattr(routes, "load_or_create_pair_token", lambda: "TEST-PAIR")
    monkeypatch.setattr(auth, "read_session_from_request", session)
    monkeypatch.setattr(routes, "read_session_from_request", session)
    return TestClient(app)


@pytest.mark.parametrize("change", [
    {"username": "a"}, {"username": "x" * 25}, {"username": "test name"},
    {"password": "1234567"}, {"password": " " * 8}, {"role": "owner"},
    {"role": "admin"}, {"status": "active"},
])
def test_reject_invalid_registration(client, change):
    body = {**ACCOUNT, **change}
    response = client.post(REGISTER, headers=PAIR, json=body)
    assert response.status_code == 422
    assert response.headers["cache-control"] == "no-store"
    assert body["password"] not in response.text


def test_auth_boundaries(client):
    assert client.post(REGISTER, json=ACCOUNT).status_code == 401
    assert client.post(REGISTER, headers=ADMIN, json=ACCOUNT).status_code == 401
    headers = {**PAIR, "X-Staff-Token": "not-an-admin"}
    assert client.get(ROSTER, headers=headers).status_code == 401
    assert client.patch(ROSTER + "/x", headers=headers, json={"status": "active"}).status_code == 401
    assert client.post(CREATE, headers=headers, json={**REPORT, "source": " pc_dispatch "}).status_code == 401
    assert client.post(CREATE, json={**REPORT, "assignee_staff_id": "x"}).status_code == 422
    assert client.post(SURVEY, headers=ADMIN, json={"station_name": "测试站"}).status_code == 422
    assert "X-Staff-Token" in client.options(REGISTER).headers["access-control-allow-headers"]


def test_no_event_when_commit_fails(client, monkeypatch):
    @contextmanager
    def failing_conn():
        yield object()
        raise RuntimeError("模拟提交失败")

    events = []
    monkeypatch.setattr(routes, "get_db_connection", failing_conn)
    monkeypatch.setattr(staff, "register", lambda *a, **kw: ({"status": "pending"}, "secret"))
    monkeypatch.setattr(staff, "counts", lambda conn: {"pending": 1, "active": 0})
    monkeypatch.setattr(routes, "publish_sse_event", lambda *args: events.append(args))
    with pytest.raises(RuntimeError, match="模拟提交失败"):
        client.post(REGISTER, headers=PAIR, json=ACCOUNT)
    assert events == []


@pytest.fixture(scope="module")
def pg_config(tmp_path_factory):
    # 不读取项目连接配置；只有本机安装了 PostgreSQL 工具时才启动隔离实例。
    bin_dir = os.environ.get("CHARGELINK_TEST_PG_BIN")
    initdb = shutil.which("initdb", path=bin_dir)
    ctl = shutil.which("pg_ctl", path=bin_dir)
    if not initdb or not ctl:
        pytest.skip("设置 CHARGELINK_TEST_PG_BIN 到本机 PostgreSQL bin 目录可运行隔离集成测试")
    root = tmp_path_factory.mktemp("staff_pg")
    data = root / "data"
    password = secrets.token_hex(20)
    pwfile = root / "init.pw"
    pwfile.write_text(password, encoding="ascii")
    try:
        subprocess.run([initdb, "-D", data, "-U", "tester", "--no-locale", "-E", "UTF8",
                        "-A", "scram-sha-256", "--pwfile", pwfile], check=True, timeout=45)
    finally:
        pwfile.unlink(missing_ok=True)
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    try:
        subprocess.run([ctl, "-D", data, "-l", root / "postgres.log", "-o",
                        f"-h 127.0.0.1 -p {port}", "-w", "start"], check=True, timeout=45)
        yield dict(host="127.0.0.1", port=port, user="tester", password=password, dbname="postgres")
    finally:
        if (data / "postmaster.pid").exists():
            subprocess.run([ctl, "-D", data, "-m", "fast", "-w", "stop"], check=True, timeout=45)
        shutil.rmtree(data, ignore_errors=True)


@pytest.fixture
def db(pg_config, monkeypatch):
    @contextmanager
    def connect():
        conn = psycopg2.connect(**pg_config)
        try:
            with conn:
                yield conn
        finally:
            conn.close()

    with connect() as conn, conn.cursor() as cur:
        staff.ensure_staff_tables(conn)
        cur.execute("TRUNCATE mobile_staff_users CASCADE")
    monkeypatch.setattr(routes, "get_db_connection", connect)
    return connect


@pytest.fixture
def events(monkeypatch):
    received = []
    monkeypatch.setattr(routes, "publish_sse_event", lambda name, data: received.append((name, data)))
    return received


def register(client, username, role, *, active=False):
    response = client.post(REGISTER, headers=PAIR, json={
        **ACCOUNT, "username": username, "role": role, "phone": "12345678901", "display_name": username + "员",
    })
    assert response.status_code == 201, response.text
    result = response.json()
    assert result["staff"]["status"] == "pending"
    assert not PRIVATE.intersection(result["staff"])
    staff_id = result["staff"]["staff_id"]
    if active:
        assert client.patch(f"{ROSTER}/{staff_id}", headers=ADMIN, json={"status": "active"}).status_code == 200
    return staff_id, {**PAIR, "X-Staff-Token": result["token"]}


def test_registration_login_and_review(client, db, events):
    uid, headers = register(client, "Ab", "ops")
    assert events[0][0] == "staff.registered"
    assert events[0][1]["pending_count"] == 1
    assert not PRIVATE.intersection(events[0][1]["staff"])
    assert events[0][1]["staff"]["phone_masked"] == "***8901"
    assert client.post(REGISTER, headers=PAIR, json={**ACCOUNT, "username": " ab "}).status_code == 409
    assert len(events) == 1
    token = headers["X-Staff-Token"]
    with db() as conn, conn.cursor() as cur:
        cur.execute("SELECT password_salt, password_hash FROM mobile_staff_users")
        salt, digest = cur.fetchone()
        assert digest == hashlib.pbkdf2_hmac("sha256", ACCOUNT["password"].encode(), bytes.fromhex(salt), 120000).hex()
        cur.execute("SELECT token_hash FROM mobile_staff_sessions")
        assert cur.fetchone()[0] == hashlib.sha256(token.encode()).hexdigest()
    login = "/api/v1/staff/login"
    me = "/api/v1/staff/me"
    creds = {"username": "ab", "password": ACCOUNT["password"]}
    assert client.post(login, headers=PAIR, json={**creds, "password": "not-correct"}).status_code == 401
    pending = client.post(login, headers=PAIR, json=creds)
    assert "等待" in pending.json()["message"]
    assert client.get("/api/v1/fault-reports?mine=1", headers=headers).status_code == 403
    assert client.get("/api/v1/surveys?mine=0", headers=headers).status_code == 200
    assert client.get(me, headers=PAIR).status_code == 401
    assert client.get(me, headers=headers).json()["staff"]["status"] == "pending"
    path = f"{ROSTER}/{uid}"
    for changes in ({}, {"status": "pending"}, {"status": "disabled"}, {"role": "survey"}, {"display_name": "  "}):
        assert client.patch(path, headers=ADMIN, json=changes).status_code == 422
    assert len(events) == 1
    for status in ("rejected", "active", "disabled", "active"):
        result = client.patch(path, headers=ADMIN, json={"status": status, "team": "测试组", "review_note": "审核"})
        assert result.status_code == 200
        assert result.json()["staff"]["approved_by"] == "reviewer"
        assert result.json()["counts"]["by_role"]["ops"][status] == 1
        assert events[-1][0] == "staff.updated" and events[-1][1]["staff"]["status"] == status
        assert client.patch(path, headers=ADMIN, json={"status": status}).status_code == 422
        if status != "active":
            assert client.post(login, headers=PAIR, json=creds).status_code == 403
    assert client.get(me, headers=headers).status_code == 401
    active = client.post(login, headers=PAIR, json=creds).json()
    auth_headers = {**PAIR, "X-Staff-Token": active["token"]}
    assert client.get(me, headers=auth_headers).json()["staff"]["status"] == "active"
    assert client.post("/api/v1/staff/logout", headers=auth_headers).status_code == 200
    assert client.get(me, headers=auth_headers).status_code == 401
    assert client.patch(ROSTER + "/missing", headers=ADMIN, json={"status": "active"}).status_code == 404
    assert len(client.get(ROSTER + "?role=ops&status=active", headers=ADMIN).json()["items"]) == 1


def test_sse_replay_and_expired_token(client, db):
    class Disconnected:
        headers = {}

        async def is_disconnected(self):
            return True

    async def replay(desktop):
        response = await routes._build_sse_response(Disconnected(), "0", desktop=desktop)
        return "".join([chunk async for chunk in response.body_iterator])

    bridge.clear_sse_state_for_test()
    try:
        uid, headers = register(client, "survey3", "survey", active=True)
        stream = asyncio.run(replay(True))
        assert "event: staff.registered" in stream and "event: staff.updated" in stream
        assert uid in stream and headers["X-Staff-Token"] not in stream
        assert "password_hash" not in stream and "password_salt" not in stream
        assert uid not in asyncio.run(replay(False))
        assert bridge.active_sse_client_count() == 0
        with db() as conn, conn.cursor() as cur:
            cur.execute("UPDATE mobile_staff_sessions SET expires_epoch = 0 WHERE staff_id = %s", (uid,))
        assert client.get("/api/v1/staff/me", headers=headers).status_code == 401
    finally:
        bridge.clear_sse_state_for_test()


def test_dispatch_guards_and_owner_binding(client, db, events):
    ops, ops_headers = register(client, "ops1", "ops", active=True)
    _, other_ops = register(client, "ops2", "ops", active=True)
    survey, survey_headers = register(client, "survey1", "survey", active=True)
    _, other_survey = register(client, "survey2", "survey", active=True)
    pending, _ = register(client, "pending", "ops")
    pending_survey, _ = register(client, "pending_survey", "survey")
    direct = {**REPORT, "source": "pc_dispatch"}
    ticket = client.post(CREATE, json=REPORT).json()
    patch = f"/api/error-reports/{ticket['id']}"
    mobile_ref = f"/api/v1/fault-reports/{ticket['ticket_code']}"
    for stage in ("DISPATCHED", "ACKED"):
        assert client.patch(mobile_ref, headers=ops_headers, json={"status": stage}).status_code == 403
    for ref in ("²", "9" * 60):
        assert client.patch(f"/api/v1/fault-reports/{ref}", headers=ops_headers, json={"status": "ACKED"}).status_code == 404
    for invalid in (" ", "unknown", pending, survey):
        assert client.post(CREATE, headers=ADMIN, json={**direct, "assignee_staff_id": invalid}).status_code == 422
        assert client.patch(patch, headers=ADMIN, json={"assignee_staff_id": invalid}).status_code == 422
    for body in ({"dispatch_stage": "DISPATCHED"}, {"status": "processing"}, {"assignee_staff_id": None}):
        assert client.patch(patch, headers=ADMIN, json=body).status_code == 422
    for invalid in (" ", "unknown", ops, pending_survey):
        assert client.post(SURVEY, headers=ADMIN, json={"station_name": "测试站", "assignee_staff_id": invalid}).status_code == 422
    assert events[-1][0] == "fault.created"
    result = client.patch(patch, headers=ADMIN, json={"dispatch_stage": "DISPATCHED", "assignee_staff_id": ops})
    assert result.json()["operator_id"] == "ops1员"
    assert events[-1][0] == "fault.updated" and events[-1][1]["ticket"]["assignee_staff_id"] == ops
    pushed = client.post(CREATE, headers=ADMIN, json={**direct, "assignee_staff_id": ops}).json()
    assert pushed["dispatch_stage"] == "DISPATCHED" and pushed["operator_id"] == "ops1员"
    for changes in ({"status": "processing"}, {"dispatch_stage": "DISPATCHED"}):
        edited = client.patch(patch, headers=ADMIN, json={**changes, "handle_note": "补充说明"})
        assert edited.status_code == 200 and edited.json()["assignee_staff_id"] == ops
    faults = "/api/v1/fault-reports"
    assert len(client.get(faults + "?mine=0", headers=other_ops).json()["items"]) == 2
    assert len(client.get(faults + "?mine=1", headers=ops_headers).json()["items"]) == 2
    assert client.get(faults + "?mine=1", headers=other_ops).json()["items"] == []
    assert client.get(faults + "?mine=1", headers=PAIR).status_code == 401
    mobile_patch = faults + "/" + pushed["ticket_code"]
    body = {"status": "ACKED", "operator_id": "伪造"}
    assert client.patch(mobile_patch, headers=ADMIN, json={"status": "DISPATCHED"}).status_code == 200
    assert client.patch(mobile_patch, headers=ops_headers, json={"status": "DISPATCHED"}).status_code == 403
    assert client.patch(mobile_patch, headers=survey_headers, json=body).status_code == 403
    assert client.patch(mobile_patch, headers=other_ops, json=body).status_code == 403
    assert client.patch(mobile_patch, headers=PAIR, json=body).status_code == 401
    assert client.patch(mobile_patch, headers=ops_headers, json=body).json()["item"]["operator_id"] == "ops1员"
    assigned = client.post(SURVEY, headers=ADMIN, json={"station_name": "实勘", "assignee_staff_id": survey}).json()["item"]
    assert assigned["surveyor_id"] == "survey1员" and events[-1][0] == "survey.dispatched"
    surveys = "/api/v1/surveys"
    assert len(client.get(surveys + "?mine=1", headers=survey_headers).json()["items"]) == 1
    assert client.get(surveys + "?mine=1", headers=other_survey).json()["items"] == []
    reply = f"{surveys}/{assigned['survey_id']}/reply"
    assert client.post(reply, headers=other_survey, json={}).status_code == 403
    assert client.post(reply, headers=PAIR, json={}).status_code == 401
    returned = client.post(reply, headers=survey_headers, json={"surveyor_id": "伪造"}).json()["item"]
    assert returned["assignee_staff_id"] == survey and returned["surveyor_id"] == "survey1员"
    assert client.patch(f"{ROSTER}/{ops}", headers=ADMIN, json={"status": "disabled"}).status_code == 200
    assert client.post(CREATE, headers=ADMIN, json={**direct, "assignee_staff_id": ops}).status_code == 422


def test_sealed_reports_require_individual_acceptance(client, db, events, monkeypatch):
    """同一枪位两张封枪单，验收第一张不得解封第二张。"""
    body = {**REPORT, "source": "pc_seal", "bay_id": "D04", "station_id": "sealed-test"}
    assert client.post(CREATE, json=body).status_code in (401, 403)
    first = client.post(CREATE, headers=ADMIN, json=body).json()
    second = client.post(CREATE, headers=ADMIN, json=body).json()
    assert first["bay_sealed"] and second["bay_sealed"]
    url = f"/api/error-reports/{first['id']}"
    close = {"dispatch_stage": "RESOLVED"}
    assert client.patch(url, headers=ADMIN, json=close).status_code == 409
    assert client.delete(url, headers=ADMIN).status_code == 409
    monkeypatch.setattr(routes, "save_fault_photos", lambda *args, **kwargs: ["/after-photos/0"])
    ops, headers = register(client, "repair", "ops", active=True)
    assert client.patch(url, headers=ADMIN, json={"dispatch_stage": "DISPATCHED", "assignee_staff_id": ops}).is_success
    ref = f"/api/v1/fault-reports/{first['ticket_code']}"
    photo = {"status": "ACKED", "after_photos": [{"data_url": "test"}]}
    assert client.patch(ref, headers=headers, json=photo).status_code == 422
    repair = client.patch(ref, headers=headers, json={**photo, "repair_note": "复测"})
    assert repair.status_code == 200, repair.text
    assert repair.json()["item"]["repair_submitted_at"]
    rejected = client.patch(url, headers=ADMIN, json={"repair_reject_reason": "重拍"})
    assert rejected.json()["bay_sealed"] and not rejected.json()["repair_submitted_at"]
    assert client.patch(url, headers=ADMIN, json=close).status_code == 409
    assert client.patch(ref, headers=headers, json={**photo, "repair_actions": ["重启"]}).is_success
    accepted = client.patch(url, headers=ADMIN, json=close)
    assert accepted.status_code == 200, accepted.text
    assert not accepted.json()["bay_sealed"]
    other = f"/api/error-reports/{second['id']}"
    assert client.patch(other, headers=ADMIN, json=close).status_code == 409

    def history():
        response = client.get("/api/error-reports/reliability-history", headers=ADMIN)
        assert response.is_success, response.text
        return [item for item in response.json() if item["station_id"] == "sealed-test"]

    repaired, pending = history()
    assert repaired["verified"] and repaired["resolved"] and repaired["accepted_at"]
    assert pending["verified"] and not pending["resolved"] and pending["accepted_at"] is None
    assert client.patch(url, headers=ADMIN, json={"handle_note": "补充备注"}).is_success
    assert client.patch(url, headers=ADMIN, json=close).is_success
    assert history() == [repaired, pending]

@pytest.mark.parametrize("category", ["occupied", "price_issue", "location_error", "other"])
def test_non_equipment_reports(client, db, category):
    body = {**REPORT, "category": category}
    assert client.post(CREATE, headers=ADMIN, json={**body, "source": "pc_seal"}).status_code == 409
    ticket = client.post(CREATE, json=body).json()
    assert client.patch(f"/api/error-reports/{ticket['id']}", headers=ADMIN, json={"bay_sealed": True}).status_code == 409
    survey = {"station_name": "测试站", "linked_task_id": ticket["ticket_code"], "assignee_staff_id": "survey"}
    assert client.post(SURVEY, headers=ADMIN, json=survey).status_code == 422


def test_targeted_decisions(client, db, events):
    from backend.operations.error_reports import create_error_report
    base = "/api/v1/dispatch/"
    task_ids = []
    for device in ["a", "b", "a"]:
        with db() as conn:
            report = create_error_report(conn, **REPORT, device_id=device, bay_id="D01", category="occupied", severity="low")
        body = dict(target_device_id=device, linked_task_id=report["ticket_code"], bay_id="D01",
                    dispatch_kind="ARRIVAL_DECISION", from_station="测试站", to_station="邻站",
                    decision_payload={"stay": {"wait": 12}, "transfer": {"name": "邻站"}, "recommended": "stay"})
        result = client.post(base+"push", headers=ADMIN, json=body)
        assert result.status_code == 201, result.text
        task_ids.append(result.json()["dispatch"]["id"])
    assert client.post(base+"push", headers=ADMIN, json={**body, "dispatch_kind": "REROUTE"}).status_code == 422
    assert not client.get(base+"active").json()["dispatch"]["active"]
    assert client.get(base+"active?device_id=b", headers=PAIR).json()["dispatch"]["id"] == task_ids[1]
    ack = {"device_id": "a", "chosen_option": "transfer"}
    for task in task_ids[:2]:
        assert client.post(base+"ack", headers=PAIR, json={**ack, "task_id": task}).status_code == 409
    ack["task_id"] = task_ids[2]
    assert client.post(base+"ack", headers=PAIR, json=ack).json()["dispatch"]["chosen_option"] == "transfer"
    assert client.post(base+"ack", headers=PAIR, json=ack).status_code == 409
    assert client.patch("/api/v1/fault-reports/"+report["ticket_code"], headers=ADMIN, json={"status":"RESOLVED"}).is_success
    assert not client.get(base+"active?device_id=a", headers=PAIR).json()["dispatch"]["active"]


def test_different_reports_on_same_bay(client, db):
    reports = [client.post(CREATE, json={**REPORT, "category": kind, "bay_id": "D02"}).json()
               for kind in ("occupied", "occupied", "device_fault", "price_issue")]
    for report in reports:
        assert report["reporter_role"] == "owner"
    close = {"dispatch_stage": "RESOLVED"}
    base = "/api/error-reports/"
    assert client.patch(base+str(reports[0]["id"]), headers=ADMIN, json=close).is_success
    assert client.patch(base+str(reports[3]["id"]), headers=ADMIN, json=close).status_code == 409
    from backend.operations.error_reports import get_error_report
    with db() as conn:
        stages = [get_error_report(conn, r["id"])["dispatch_stage"] for r in reports]
    assert stages == ["RESOLVED", "RESOLVED", "OPEN", "OPEN"]
