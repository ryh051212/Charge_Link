"""第五批后端测试：S08 能力加权泰森离线对照接口（/api/service-voronoi?mode=capability）与字段审计。"""
import json
from pathlib import Path

from fastapi.testclient import TestClient

from backend.main import app
from backend.paths import resolve_asset_file

client = TestClient(app)


def test_service_voronoi_capability_mode_audits_15min_metadata():
    """S08 资产存在时，mode=capability 返回 200 且修正误导性的 coveredCells10Min 字段并标注 15 分钟含排队离线估算。"""
    s08_file = resolve_asset_file("serviceVoronoiCapability_weekday_morning")
    if s08_file is None or not s08_file.is_file():
        return

    resp = client.get("/api/service-voronoi", params={"scenario": "weekday_morning", "mode": "capability"})
    assert resp.status_code == 200
    payload = resp.json()
    meta = payload["metadata"]
    assert meta["mode"] == "capability"
    assert meta["travelTimeLimitMin"] == 15
    assert meta["queueTimeIncluded"] is True
    assert meta["offlineEstimate"] is True
    assert meta["thresholdLabel"] == "15 分钟、含排队、离线估算"
    assert "coveredCells10Min" not in meta
    assert isinstance(meta.get("coveredCells15Min"), int)
    assert meta["coveredCellsInThreshold"] == meta["coveredCells15Min"]


def test_service_voronoi_rejects_invalid_mode_and_returns_404_when_missing(monkeypatch, tmp_path: Path):
    """未知 mode 返回 400；研究区未配置 S08 资产时返回 404，不影响默认 S07 travel_time 接口。"""
    bad = client.get("/api/service-voronoi", params={"scenario": "weekday_morning", "mode": "invalid"})
    assert bad.status_code == 400

    # 构造仅含 S07 而不含 S08 的临时资产根目录
    s07_rel = "99_新数据待整理/魏都区路网泰森分区与10分钟范围_S07_20261124/service_voronoi_10min_weekday_morning.json"
    s07_path = tmp_path / s07_rel
    s07_path.parent.mkdir(parents=True, exist_ok=True)
    s07_path.write_text(
        json.dumps({"metadata": {"version": "S07", "travelTimeLimitMin": 10}, "voronoi": {"features": []}}),
        encoding="utf-8",
    )
    monkeypatch.setenv("CHARGELINK_ASSET_ROOT", str(tmp_path))

    ok_s07 = client.get("/api/service-voronoi", params={"scenario": "weekday_morning"})
    assert ok_s07.status_code == 200
    assert ok_s07.json()["metadata"]["travelTimeLimitMin"] == 10

    missing_s08 = client.get("/api/service-voronoi", params={"scenario": "weekday_morning", "mode": "capability"})
    assert missing_s08.status_code == 404
