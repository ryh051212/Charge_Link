"""移动端报错单路由测试（含免登录上报、CL-PROTO/1.0 鉴权与幂等去重、照片预览、配对二维码与权限校验）。"""
import base64
import json
from contextlib import contextmanager
from datetime import datetime, timezone
from unittest.mock import MagicMock, patch

from fastapi.testclient import TestClient

from backend.operations.error_reports_bridge import clear_sse_state_for_test
from backend.main import app
from backend.routers.auth import require_auth

client = TestClient(app)

_TINY_PNG_B64 = base64.b64encode(
    b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01\x08\x06\x00\x00\x00\x1f\x15c4"
    b"\x00\x00\x00\nIDATx\x9cc\x00\x01\x00\x00\x05\x00\x01\r\n-\xb4\x00\x00\x00\x00IEND\xaeB`\x82"
).decode("ascii")


def _sample_report(
    report_id: int = 1,
    *,
    is_read: bool = False,
    status: str = "pending",
    dispatch_stage: str = "OPEN",
    ticket_code: str = "CL-1206-001",
    client_msg_id: str = "msg_test_001",
    photo_urls: list[str] | None = None,
) -> dict:
    return {
        "id": report_id,
        "ticket_code": ticket_code,
        "client_msg_id": client_msg_id,
        "station_id": "st_01",
        "station_name": "银都国际便民充电站",
        "bay_id": "D01",
        "alt_bay": "D02",
        "category": "device_fault",
        "severity": "high",
        "fault_codes": ["CANNOT_START"],
        "fault_labels": ["无法启动"],
        "photo_urls": list(photo_urls or []),
        "device_id": "dev_iqoo_12",
        "device_info": {"device_id": "dev_iqoo_12", "client": "android-apk", "model": "iQOO 12"},
        "scenario": "weekday_afternoon",
        "reward_kwh": 10,
        "description": "3号快充枪屏幕黑屏无法扫码启动",
        "reporter_name": "车主李先生",
        "reporter_phone": "13800138000",
        "source": "mobile",
        "lng": 113.825,
        "lat": 34.036,
        "status": status,
        "dispatch_stage": dispatch_stage,
        "is_read": is_read,
        "handle_note": "",
        "created_at": "2026-12-06T12:00:00+08:00",
        "updated_at": "2026-12-06T12:00:00+08:00",
    }


@contextmanager
def _fake_conn():
    yield object()


def test_mobile_submit_error_report_succeeds_without_desktop_auth():
    clear_sse_state_for_test()
    with patch("backend.routers.error_reports.get_db_connection", _fake_conn), patch(
        "backend.routers.error_reports.create_error_report",
        return_value=_sample_report(101),
    ) as mock_create:
        res = client.post(
            "/api/mobile/error-reports",
            json={
                "station_name": "银都国际便民充电站",
                "category": "device_fault",
                "severity": "high",
                "description": "3号快充枪屏幕黑屏无法扫码启动",
                "reporter_name": "车主李先生",
                "lng": 113.825,
                "lat": 34.036,
            },
        )
        assert res.status_code == 201
        body = res.json()
        assert body["id"] == 101
        assert body["is_read"] is False
        assert body["status"] == "pending"
        assert res.headers.get("access-control-allow-origin") == "*"
        mock_create.assert_called_once()


def test_error_reports_list_and_unread_require_auth():
    res_list = client.get("/api/error-reports")
    res_unread = client.get("/api/error-reports/unread-count")
    res_pair = client.get("/api/error-reports/pair-info")
    assert res_list.status_code in (401, 503)
    assert res_unread.status_code in (401, 503)
    assert res_pair.status_code in (401, 503)
    assert client.get("/api/error-reports/reliability-history").status_code in (401, 503)


def test_reliability_history_is_anonymous_and_not_truncated(monkeypatch):
    monkeypatch.setitem(app.dependency_overrides, require_auth, lambda: {"username": "tester"})
    conn = MagicMock()
    cursor = conn.cursor.return_value.__enter__.return_value
    created = datetime(2026, 12, 17, 1, tzinfo=timezone.utc)
    accepted = datetime(2026, 12, 17, 3, tzinfo=timezone.utc)
    row = ("st", "站", "D01", "device_fault", "private-device", created)
    cursor.fetchall.return_value = [
        (*row, True, False, None, False, "[]"),
        (*row, False, True, accepted, True, "[]"),
        (*row, False, True, None, True, "[]"),
        (*row, False, True, None, False, '["WRONG_BAY"]'),
        (*row, False, True, None, False, '["false_alarm"]'),
        ("st", "站", "A01", "occupied", "", created, False, False, None, False, "[]"),
        *[("st", "站", "D01", "offline", f"device-{i}", created, False, False, None, False, "[]")
          for i in range(100)],
    ]
    with patch("backend.routers.error_reports.get_db_connection") as factory, patch(
        "backend.operations.error_reports.ensure_error_reports_table",
    ):
        factory.return_value.__enter__.return_value = conn
        response = client.get("/api/error-reports/reliability-history")
    assert response.status_code == 200
    assert "LIMIT" not in cursor.execute.call_args.args[0].upper()
    assert "private-device" not in response.text
    items = response.json()
    assert len(items) == 104
    assert items[0] == {
        "station_id": "st", "station_name": "站", "bay_id": "D01", "category": "device_fault",
        "created_at": created.isoformat(), "device_key": 1, "verified": True,
        "accepted_at": None, "resolved": False,
    }
    assert items[1]["device_key"] == items[0]["device_key"]
    assert items[1]["verified"] and items[1]["accepted_at"] == accepted.isoformat()
    assert items[2]["verified"] and items[2]["resolved"] and items[2]["accepted_at"] is None
    assert items[3]["device_key"] is None and not items[3]["verified"]
    assert len({item["device_key"] for item in items[4:]}) == 100


def test_authenticated_error_reports_crud_flow():
    app.dependency_overrides[require_auth] = lambda: {"username": "admin"}
    try:
        with patch("backend.routers.error_reports.get_db_connection", _fake_conn), patch(
            "backend.routers.error_reports.count_unread_error_reports",
            return_value=3,
        ):
            r_cnt = client.get("/api/error-reports/unread-count")
            assert r_cnt.status_code == 200
            assert r_cnt.json() == {"unread_count": 3}

        with patch("backend.routers.error_reports.get_db_connection", _fake_conn), patch(
            "backend.routers.error_reports.list_error_reports",
            return_value={"items": [_sample_report(1)], "total": 1, "unread_count": 1, "limit": 20, "offset": 0},
        ):
            r_list = client.get("/api/error-reports?status=pending")
            assert r_list.status_code == 200
            assert r_list.json()["unread_count"] == 1
            assert len(r_list.json()["items"]) == 1

        with patch("backend.routers.error_reports.get_db_connection", _fake_conn), patch(
            "backend.routers.error_reports.update_error_report",
            return_value=_sample_report(1, is_read=True, status="processing", dispatch_stage="ACKED"),
        ) as mock_update:
            r_patch = client.patch(
                "/api/error-reports/1",
                json={"dispatch_stage": "ACKED", "handle_note": "已确认收到"},
            )
            assert r_patch.status_code == 200
            assert r_patch.json()["is_read"] is True
            assert r_patch.json()["dispatch_stage"] == "ACKED"
            assert mock_update.call_args[0][2]["is_read"] is True

        with patch("backend.routers.error_reports.get_db_connection", _fake_conn), patch(
            "backend.routers.error_reports.mark_all_error_reports_read",
            return_value=2,
        ):
            r_read = client.post("/api/error-reports/mark-all-read")
            assert r_read.status_code == 200
            assert r_read.json() == {"marked_count": 2, "unread_count": 0}

        with patch("backend.routers.error_reports.get_db_connection", _fake_conn), patch(
            "backend.routers.error_reports.get_error_report_by_ref", return_value=_sample_report(1),
        ), patch(
            "backend.routers.error_reports.cancel_dispatches_for_station", return_value=[],
        ), patch(
            "backend.routers.error_reports.delete_error_report",
            return_value=True,
        ):
            r_del = client.delete("/api/error-reports/1")
            assert r_del.status_code == 200
            assert r_del.json() == {"deleted": True, "id": 1}
    finally:
        app.dependency_overrides.pop(require_auth, None)


def test_cl_proto_v1_health_pair_qr_and_fault_report_flow(tmp_path, monkeypatch):
    monkeypatch.setenv("CHARGELINK_BRIDGE_STATE_DIR", str(tmp_path / "bridge"))
    monkeypatch.setenv("CHARGELINK_PAIR_TOKEN", "CL9988")
    monkeypatch.setenv("CHARGELINK_LAN_IP", "10.250.1.117")

    # 1. CORS 预检与 /api/v1/health
    r_opt = client.options("/api/v1/fault-reports")
    assert r_opt.status_code == 204
    assert "X-Pair-Token" in r_opt.headers.get("access-control-allow-headers", "")

    with patch("backend.routers.error_reports.get_db_connection", _fake_conn), patch(
        "backend.routers.error_reports.count_error_report_stats",
        return_value={"total_tickets": 2, "open_tickets": 1, "unread_count": 1},
    ):
        r_health = client.get("/api/v1/health")
        assert r_health.status_code == 200
        h_body = r_health.json()
        assert h_body["protocol"] == "cl-proto/1.0"
        assert h_body["lan_ip"] == "10.250.1.117"
        assert h_body["open_tickets"] == 1

    # 2. 错误配对码拦截 401
    r_bad_tok = client.post(
        "/api/v1/fault-reports",
        headers={"X-Pair-Token": "WRONG1"},
        json={"payload": {"station_name": "测试站"}},
    )
    assert r_bad_tok.status_code == 401
    assert r_bad_tok.json()["error"] == "PAIR_TOKEN_INVALID"

    # 3. 合法配对码 + 现场照片上传 + 幂等去重
    sample_created = _sample_report(105, ticket_code="CL-1206-105", client_msg_id="msg_idem_105")
    sample_with_photo = _sample_report(
        105,
        ticket_code="CL-1206-105",
        client_msg_id="msg_idem_105",
        photo_urls=["/api/v1/fault-reports/CL-1206-105/photos/0"],
    )
    envelope = {
        "protocol": "cl-proto/1.0",
        "client_msg_id": "msg_idem_105",
        "device": {"device_id": "dev_iqoo_12", "client": "android-apk", "model": "iQOO 12"},
        "payload": {
            "station_id": "amap:B0MBTCD0LN",
            "station_name": "何能超充 · 胖东来时代广场",
            "bay_id": "D01",
            "alt_bay": "D02",
            "fault_codes": ["CANNOT_START"],
            "fault_labels": ["无法启动"],
            "note": "屏幕黑屏",
            "photos": [{"slot": "bay_qr", "mime": "image/png", "data_url": f"data:image/png;base64,{_TINY_PNG_B64}"}],
            "location": {"coord_sys": "WGS84", "lng": 113.8255, "lat": 34.0275},
        },
    }
    with patch("backend.routers.error_reports.get_db_connection", _fake_conn), patch(
        "backend.routers.error_reports.get_error_report_by_client_msg_id",
        return_value=None,
    ), patch(
        "backend.routers.error_reports.create_error_report",
        return_value=sample_created,
    ), patch(
        "backend.routers.error_reports.update_error_report",
        return_value=sample_with_photo,
    ):
        r_post = client.post(
            "/api/v1/fault-reports",
            headers={"X-Pair-Token": "CL9988", "X-Idempotency-Key": "msg_idem_105"},
            json=envelope,
        )
        assert r_post.status_code == 201
        body = r_post.json()
        assert body["ok"] is True
        assert body["deduplicated"] is False
        assert body["ticket_id"] == "CL-1206-105"
        assert body["photo_urls"] == ["/api/v1/fault-reports/CL-1206-105/photos/0"]

    # 4. 现场照片读取与防穿越
    r_photo = client.get("/api/v1/fault-reports/CL-1206-105/photos/0")
    assert r_photo.status_code == 200
    assert r_photo.headers["content-type"].startswith("image/png")

    r_photo_miss = client.get("/api/v1/fault-reports/CL-1206-105/photos/9")
    assert r_photo_miss.status_code == 404

    # 5. 相同幂等键重试返回 200 deduplicated=True
    with patch("backend.routers.error_reports.get_db_connection", _fake_conn), patch(
        "backend.routers.error_reports.get_error_report_by_client_msg_id",
        return_value=sample_with_photo,
    ):
        r_dup = client.post(
            "/api/v1/fault-reports",
            headers={"X-Pair-Token": "CL9988", "X-Idempotency-Key": "msg_idem_105"},
            json=envelope,
        )
        assert r_dup.status_code == 200
        assert r_dup.json()["deduplicated"] is True

    # 6. 手机端拉取近期上报进度
    with patch("backend.routers.error_reports.get_db_connection", _fake_conn), patch(
        "backend.routers.error_reports.list_error_reports",
        return_value={"items": [sample_with_photo], "total": 1, "unread_count": 1, "limit": 80, "offset": 0},
    ):
        r_mob_list = client.get("/api/v1/fault-reports?device_id=dev_iqoo_12")
        assert r_mob_list.status_code == 200
        assert r_mob_list.json()["items"][0]["ticket_id"] == "CL-1206-105"

    # 7. 桌面端读取配对信息与二维码 SVG
    app.dependency_overrides[require_auth] = lambda: {"username": "admin"}
    try:
        r_pair = client.get("/api/error-reports/pair-info")
        assert r_pair.status_code == 200
        assert r_pair.json()["pair_token"] == "CL9988"
        r_qr = client.get("/api/error-reports/pair-qr.svg")
        assert r_qr.status_code == 200
        assert r_qr.headers["content-type"].startswith("image/svg+xml")
        assert "<svg " in r_qr.text

        # 回归：PATCH 显式传 null 不得撞 NOT NULL 约束崩 500，应返回 422
        r_null = client.patch("/api/error-reports/105", json={"status": None})
        assert r_null.status_code == 422
        assert "不能为空值" in r_null.json().get("error", "")
    finally:
        app.dependency_overrides.pop(require_auth, None)


def test_ops_after_photos_dispatch_and_surveys_collab_flow(tmp_path, monkeypatch):
    """覆盖运维端修后照闭环、动态改道调度推/接/撤、外业勘察上传与 PC 审核入库全链路。"""
    clear_sse_state_for_test()
    monkeypatch.setenv("CHARGELINK_BRIDGE_STATE_DIR", str(tmp_path / "bridge_collab"))
    monkeypatch.setenv("CHARGELINK_PAIR_TOKEN", "CL7766")

    # 1. 手机只能上报修后照片与处置动作，工单和封锁仍待 PC 确认
    reported = {
        **_sample_report(108, is_read=True, status="processing", dispatch_stage="DISPATCHED", ticket_code="CL-1208-108"),
        "bay_sealed": True,
        "after_photo_urls": ["/api/v1/fault-reports/CL-1208-108/after-photos/0"],
        "repair_actions": ["重启充电桩", "更换枪头锁扣"],
        "operator_id": "ops_weidu_01",
    }
    with patch("backend.routers.error_reports.get_db_connection", _fake_conn), patch(
        "backend.routers.error_reports.get_error_report_by_ref",
        return_value={**reported, "assignee_staff_id": "ops"},
    ), patch("backend.routers.error_reports._mobile_actor", return_value={"staff_id": "ops", "display_name": "运维"}), patch(
        "backend.routers.error_reports.update_error_report",
        return_value=reported,
    ) as mock_upd, patch(
        "backend.routers.error_reports.resolve_sibling_bay_reports",
        return_value=[],
    ) as mock_siblings:
        denied = client.patch(
            "/api/v1/fault-reports/CL-1208-108",
            headers={"X-Pair-Token": "CL7766"},
            json={"status": "RESOLVED"},
        )
        assert denied.status_code == 403
        assert denied.json()["error"] == "PC_CONFIRMATION_REQUIRED"
        mock_upd.assert_not_called()
        r_patch = client.patch(
            "/api/v1/fault-reports/CL-1208-108",
            headers={"X-Pair-Token": "CL7766"},
            json={
                "status": "ACKED",
                "pc_remark": "现场已更换锁扣并通电复测",
                "after_photos": [{"data_url": f"data:image/png;base64,{_TINY_PNG_B64}"}],
                "repair_actions": ["重启充电桩", "更换枪头锁扣"],
                "operator_id": "ops_weidu_01",
            },
        )
        assert r_patch.status_code == 200
        body = r_patch.json()
        item = body["item"]
        assert item["after_photo_urls"] == ["/api/v1/fault-reports/CL-1208-108/after-photos/0"]
        assert item["repair_actions"] == ["重启充电桩", "更换枪头锁扣"]
        assert item["operator_id"] == "ops_weidu_01"
        proof_url = json.loads(mock_upd.call_args[0][2]["after_photo_urls_json"])[0]
        assert proof_url.startswith("/api/v1/fault-reports/CL-1208-108-")
        assert "dispatch_stage" not in mock_upd.call_args[0][2]
        # 手机端不得替 PC 消除未读红点，也不得让调用方误以为状态已推进
        assert "is_read" not in mock_upd.call_args[0][2]
        assert body["stage_applied"] is False
        assert body["pending_pc_confirmation"] is True
        assert body["requested_status"] == "ACKED"
        assert item["bay_sealed"] is True
        mock_siblings.assert_not_called()

        # 桌面端会话调用时才真正推进流转阶段并标为已读
        with patch(
            "backend.routers.error_reports.read_session_from_request",
            return_value={"username": "admin"},
        ):
            r_desktop = client.patch(
                "/api/v1/fault-reports/CL-1208-108",
                headers={"X-Pair-Token": "CL7766"},
                json={"status": "ACKED"},
            )
        assert r_desktop.status_code == 200
        assert r_desktop.json()["stage_applied"] is True
        assert r_desktop.json()["pending_pc_confirmation"] is False
        assert mock_upd.call_args[0][2]["dispatch_stage"] == "ACKED"
        assert mock_upd.call_args[0][2]["is_read"] is True

    r_after = client.get(proof_url)
    assert r_after.status_code == 200
    assert r_after.headers["content-type"].startswith("image/png")

    # 2. 动态改道调度：推送 -> 拉取 -> 车主领券回执 -> PC 端历史查询 & 撤销
    sample_dispatch = {
        "protocol": "cl-proto/1.0",
        "id": 9,
        "active": True,
        "ticket_ref": "SSE-1620",
        "from_station": "何能超充 · 胖东来时代广场",
        "to_station": "小鹏超充 · 亨源通世纪广场",
        "bay_id": "D04",
        "load_pct": 95,
        "wait_min": 24,
        "save_min": 18,
        "voucher_yuan": 8,
        "reason": "D04 封锁且晚高峰负荷 95%",
        "operator": "PC 调度中心",
        "pushed_at": "2026-12-08T16:20:00+08:00",
        "updated_at": "2026-12-08T16:20:00+08:00",
        "driver_ack": None,
    }
    acked_dispatch = {
        **sample_dispatch,
        "driver_ack": {"action": "accepted", "driver_id": "owner_1388821", "acked_at": "2026-12-08T16:21:00+08:00"},
    }
    cancelled_dispatch = {**acked_dispatch, "active": False}

    # 未携带配对码/会话时禁止推送
    r_unauth_push = client.post(
        "/api/v1/dispatch/push",
        json={"from_station": "A站", "to_station": "B站"},
    )
    assert r_unauth_push.status_code == 401

    with patch("backend.routers.error_reports.get_db_connection", _fake_conn), patch(
        "backend.routers.error_reports.create_dispatch_task",
        return_value=sample_dispatch,
    ), patch(
        "backend.routers.error_reports.get_latest_dispatch",
        return_value=sample_dispatch,
    ), patch(
        "backend.routers.error_reports.ack_active_dispatch",
        return_value=acked_dispatch,
    ), patch(
        "backend.routers.error_reports.cancel_dispatch_task",
        return_value=cancelled_dispatch,
    ), patch(
        "backend.routers.error_reports.list_dispatch_history",
        return_value=[acked_dispatch],
    ):
        r_push = client.post(
            "/api/v1/dispatch/push",
            headers={"X-Pair-Token": "CL7766"},
            json={
                "from_station": "何能超充 · 胖东来时代广场",
                "to_station": "小鹏超充 · 亨源通世纪广场",
                "bay_id": "D04",
                "voucher_yuan": 8,
            },
        )
        assert r_push.status_code == 201
        assert r_push.json()["dispatch"]["ticket_ref"] == "SSE-1620"

        r_active = client.get("/api/v1/dispatch/active")
        assert r_active.status_code == 200
        assert r_active.json()["dispatch"]["active"] is True

        r_ack = client.post("/api/v1/dispatch/ack", json={"action": "accepted", "driver_id": "owner_1388821"})
        assert r_ack.status_code == 200
        assert r_ack.json()["dispatch"]["driver_ack"]["action"] == "accepted"

        app.dependency_overrides[require_auth] = lambda: {"username": "admin"}
        try:
            r_hist = client.get("/api/collab/dispatch")
            assert r_hist.status_code == 200
            assert len(r_hist.json()["history"]) == 1

            with patch("backend.routers.error_reports.read_session_from_request", return_value={"username": "admin"}):
                r_cancel = client.post("/api/v1/dispatch/cancel?task_id=9", headers={"X-Pair-Token": "CL7766"})
            assert r_cancel.status_code == 200
            assert r_cancel.json()["dispatch"]["active"] is False
        finally:
            app.dependency_overrides.pop(require_auth, None)

    # 3. 外业勘察：上传水印图 -> 读取水印图 -> PC 端审核入库
    sample_survey = {
        "protocol": "cl-proto/1.0",
        "id": 21,
        "survey_id": "SV-1208-021",
        "station_id": "amap:B0MBTCD0LN",
        "station_name": "何能超充 · 胖东来时代广场",
        "lng": 113.8255,
        "lat": 34.0275,
        "dc_count": 18,
        "ac_count": 4,
        "s08_dc": 16,
        "s08_ac": 4,
        "tags": ["地面开放", "免停60分"],
        "note": "新增 2 根快充枪",
        "surveyor_id": "survey_weidu_03",
        "photo_urls": ["/api/v1/surveys/SV-1208-021/photos/0"],
        "status": "SUBMITTED",
        "review_note": "",
        "reviewed_by": "",
        "reviewed_at": "",
        "created_at": "2026-12-08T16:25:00+08:00",
        "updated_at": "2026-12-08T16:25:00+08:00",
    }
    approved_survey = {**sample_survey, "status": "APPROVED", "review_note": "核验无误，已入库", "reviewed_by": "admin"}

    with patch("backend.routers.error_reports.get_db_connection", _fake_conn), patch(
        "backend.routers.error_reports.create_field_survey",
        return_value={**sample_survey, "photo_urls": []},
    ), patch(
        "backend.routers.error_reports.update_field_survey_photos",
        return_value=sample_survey,
    ), patch(
        "backend.routers.error_reports.count_pending_field_surveys",
        return_value=1,
    ), patch(
        "backend.routers.error_reports.list_field_surveys",
        return_value={"items": [sample_survey], "total": 1, "pending_count": 1, "limit": 50, "offset": 0},
    ), patch(
        "backend.routers.error_reports.review_field_survey",
        return_value=approved_survey,
    ):
        r_sv_post = client.post(
            "/api/v1/surveys",
            headers={"X-Pair-Token": "CL7766"},
            json={
                "station_id": "amap:B0MBTCD0LN",
                "station_name": "何能超充 · 胖东来时代广场",
                "lng": 113.8255,
                "lat": 34.0275,
                "dc_count": 18,
                "ac_count": 4,
                "s08_dc": 16,
                "s08_ac": 4,
                "tags": ["地面开放", "免停60分"],
                "note": "新增 2 根快充枪",
                "photos": [{"data_url": f"data:image/png;base64,{_TINY_PNG_B64}"}],
            },
        )
        assert r_sv_post.status_code == 201
        assert r_sv_post.json()["item"]["photo_urls"] == ["/api/v1/surveys/SV-1208-021/photos/0"]

        r_sv_photo = client.get("/api/v1/surveys/SV-1208-021/photos/0")
        assert r_sv_photo.status_code == 200
        assert r_sv_photo.headers["content-type"].startswith("image/png")

        app.dependency_overrides[require_auth] = lambda: {"username": "admin"}
        try:
            r_sv_list = client.get("/api/collab/surveys")
            assert r_sv_list.status_code == 200
            assert r_sv_list.json()["pending_count"] == 1

            r_sv_rev = client.patch(
                "/api/collab/surveys/SV-1208-021",
                json={"status": "APPROVED", "review_note": "核验无误，已入库"},
            )
            assert r_sv_rev.status_code == 200
            assert r_sv_rev.json()["status"] == "APPROVED"
        finally:
            app.dependency_overrides.pop(require_auth, None)


def test_sealed_bay_requires_repair_photo_and_desktop_acceptance():
    sealed = {**_sample_report(), "bay_sealed": True, "after_photo_urls": [" "]}
    app.dependency_overrides[require_auth] = lambda: {"username": "tester"}
    try:
        with patch("backend.routers.error_reports.get_db_connection", _fake_conn), patch(
            "backend.routers.error_reports.get_error_report_by_ref", return_value=sealed,
        ) as lookup, patch("backend.routers.error_reports.update_error_report") as update, patch(
            "backend.routers.error_reports.delete_error_report",
        ) as delete, patch("backend.routers.error_reports.cancel_dispatches_for_station", return_value=[]), patch("backend.routers.error_reports.resolve_sibling_bay_reports", return_value=[]), patch(
            "backend.routers.error_reports.read_session_from_request", return_value={"username": "tester"},
        ):
            url = "/api/error-reports/1"
            for payload in ({"status": "resolved"}, {"dispatch_stage": "RESOLVED"}, {"bay_sealed": False}):
                assert client.patch(url, json=payload).status_code == 409
            assert client.delete(url).status_code == 409
            assert client.patch("/api/v1/fault-reports/1", json={"status": "RESOLVED"}).status_code == 409
            assert lookup.call_args.kwargs["for_update"]
            update.assert_not_called()
            delete.assert_not_called()
            sealed["after_photo_urls"] = ["/after-photos/0"]
            assert client.patch(url, json={"bay_sealed": False}).status_code == 409
            assert client.patch(url, json={"dispatch_stage": "RESOLVED"}).status_code == 409
            sealed.update(repair_note="复测", repair_submitted_at="2026-12-17")
            update.return_value = _sample_report(status="resolved", dispatch_stage="RESOLVED")
            assert client.patch(url, json={"dispatch_stage": "RESOLVED"}).status_code == 200
            assert update.call_args.args[2]["status"] == "resolved"
            assert update.call_args.args[2]["repair_accepted_at"].tzinfo is timezone.utc
            sealed.update(dispatch_stage="RESOLVED", status="resolved", bay_sealed=False)
            assert client.patch(url, json={"dispatch_stage": "RESOLVED"}).status_code == 200
            assert "repair_accepted_at" not in update.call_args.args[2]
    finally:
        app.dependency_overrides.pop(require_auth, None)
