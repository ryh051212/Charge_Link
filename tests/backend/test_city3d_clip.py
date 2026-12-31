"""B12 局部 3D 城市建模裁剪与 FastAPI /api/city3d/local-scene 接口测试。"""
import json
from pathlib import Path

from fastapi.testclient import TestClient

from backend.geodata.city3d_clip import clip_local_city3d_scene, reset_city3d_index_cache
from backend.main import app
from backend.paths import ASSET_FILES

client = TestClient(app)


def _write_geojson(root: Path, asset_key: str, features: list[dict]) -> None:
    target = root / ASSET_FILES[asset_key]
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(
        json.dumps({"type": "FeatureCollection", "features": features}, ensure_ascii=False),
        encoding="utf-8",
    )


def _rect_polygon(c_lng: float, c_lat: float, half_deg: float = 0.0005) -> dict:
    return {
        "type": "Polygon",
        "coordinates": [[
            [c_lng - half_deg, c_lat - half_deg],
            [c_lng + half_deg, c_lat - half_deg],
            [c_lng + half_deg, c_lat + half_deg],
            [c_lng - half_deg, c_lat + half_deg],
            [c_lng - half_deg, c_lat - half_deg],
        ]],
    }


def test_clip_local_city3d_scene_hand_calculated_example(tmp_path, monkeypatch):
    """用 2 栋圈内楼 + 1 栋圈外楼手算样例验证裁剪与高度/密度统计口径。"""
    monkeypatch.setenv("CHARGELINK_ASSET_ROOT", str(tmp_path))
    reset_city3d_index_cache()

    _write_geojson(
        tmp_path,
        "city3dBuildings",
        [
            {
                "type": "Feature",
                "properties": {"h": 10, "a": 1000, "n": "楼A"},
                "geometry": _rect_polygon(113.826, 34.028),
            },
            {
                "type": "Feature",
                "properties": {"h": 20, "a": 2000, "n": "楼B"},
                "geometry": _rect_polygon(113.827, 34.0285),
            },
            {
                # 约在 3km 外，应被裁剪剔除
                "type": "Feature",
                "properties": {"h": 80, "a": 9000, "n": "圈外高楼"},
                "geometry": _rect_polygon(113.860, 34.055),
            },
        ],
    )
    _write_geojson(
        tmp_path,
        "city3dLandmarks",
        [
            {
                "type": "Feature",
                "properties": {"name": "许都大剧院"},
                "geometry": _rect_polygon(113.835, 34.028),
            }
        ],
    )
    _write_geojson(tmp_path, "city3dRoads", [])
    _write_geojson(tmp_path, "city3dWater", [])
    _write_geojson(tmp_path, "city3dLanduse", [])

    scene = clip_local_city3d_scene(lng=113.826, lat=34.028, radius_m=1000)
    stats = scene["stats"]
    assert scene["radiusM"] == 1000
    assert stats["buildingCount"] == 2
    assert stats["namedBuildingCount"] == 2
    assert stats["avgHeightM"] == 15.0
    assert stats["maxHeightM"] == 20.0
    assert stats["tallestName"] == "楼B"
    assert stats["buildingDensityPct"] == 0.1
    assert stats["landmarkCount"] == 1
    assert stats["landmarkNames"] == ["许都大剧院"]


def test_local_city3d_scene_http_endpoint_and_validation(tmp_path, monkeypatch):
    """验证 /api/city3d/local-scene 接口的 200 返回、半径夹紧与 422 参数校验。"""
    monkeypatch.setenv("CHARGELINK_ASSET_ROOT", str(tmp_path))
    reset_city3d_index_cache()
    _write_geojson(tmp_path, "city3dBuildings", [])

    ok_resp = client.get(
        "/api/city3d/local-scene",
        params={"lng": 113.826, "lat": 34.028, "radiusM": 5000},
    )
    assert ok_resp.status_code == 200
    body = ok_resp.json()
    assert body["radiusM"] == 1600
    assert body["stats"]["buildingCount"] == 0

    bad_resp = client.get("/api/city3d/local-scene", params={"lng": 999, "lat": 34.028})
    assert bad_resp.status_code == 422

    nan_resp = client.get("/api/city3d/local-scene", params={"lng": 113.826, "lat": 34.028, "radiusM": "nan"})
    assert nan_resp.status_code == 422
    assert "error" in nan_resp.json()

    inf_resp = client.get("/api/city3d/local-scene", params={"lng": 113.826, "lat": 34.028, "radiusM": "inf"})
    assert inf_resp.status_code == 422
