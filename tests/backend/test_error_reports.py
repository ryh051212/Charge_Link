"""移动端报错单路由测试（含免登录上报、CL-PROTO/1.0 鉴权与幂等去重、照片预览、配对二维码与权限校验）。"""
import base64
from contextlib import contextmanager
from unittest.mock import patch

from fastapi.testclient import TestClient

from backend.error_reports_bridge import clear_sse_state_for_test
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
