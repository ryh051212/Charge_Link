"""多城市 / 多研究区注册表与 ?region= 受控资产路由测试。"""
import json
from pathlib import Path

from fastapi.testclient import TestClient

from backend.ai import inspect_grid_demand_for_ai, search_local_places
from backend.geodata.city3d_clip import clip_local_city3d_scene, reset_city3d_index_cache
from backend.planning.demand import DEFAULT_EV_TOTAL_VEHICLES, get_scenario_demand_snapshot
from backend.main import app
from backend.paths import (
    DEFAULT_REGION_ID,
    REGIONS_MANIFEST_REL_PATH,
    resolve_region_asset_file,
)
from backend.geodata.spatial import find_nearby_stations, import_stations_from_geojson

client = TestClient(app)


def _write_json(target: Path, payload: dict) -> None:
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")


def test_list_regions_falls_back_to_builtin_weidu_without_manifest(tmp_path, monkeypatch):
    """未配置 regions.json 时，GET /api/regions 仍应安全回退内置 weidu 摘要。"""
    monkeypatch.setenv("CHARGELINK_ASSET_ROOT", str(tmp_path))

    resp = client.get("/api/regions")

    assert resp.status_code == 200
    payload = resp.json()
    assert payload["default_region"] == DEFAULT_REGION_ID
    assert len(payload["regions"]) == 1
    assert payload["regions"][0]["id"] == "weidu"
    assert payload["regions"][0]["is_default"] is True
    assert payload["regions"][0]["capabilities"]["has_boundary"] is False


def test_regions_manifest_supports_multiple_regions_and_query_routing(tmp_path, monkeypatch):
    """配置 regions.json 后，?region= 应正确命中第二研究区，且不串用默认区文件。"""
    weidu_boundary = {"type": "FeatureCollection", "features": [{"id": "weidu"}]}
    demo_boundary = {"type": "FeatureCollection", "features": [{"id": "demo_zone"}]}
    demo_voronoi = {"scenario": "weekend_afternoon", "region": "demo_zone"}

    _write_json(tmp_path / "02_研究区基础数据/boundary/weidu_boundary.geojson", weidu_boundary)
    _write_json(tmp_path / "99_新数据待整理/demo_zone/boundary.geojson", demo_boundary)
    _write_json(
        tmp_path / "99_新数据待整理/demo_zone/voronoi_weekend_afternoon.json",
        demo_voronoi,
    )
    _write_json(
        tmp_path / REGIONS_MANIFEST_REL_PATH,
        {
            "version": "1.0",
            "default_region": "weidu",
            "regions": {
                "weidu": {
                    "name": "魏都区",
                    "assets": {
                        "boundary": "02_研究区基础数据/boundary/weidu_boundary.geojson",
                    },
                },
                "demo_zone": {
                    "name": "示例科创园",
                    "city": "示例市",
                    "center_wgs84": [113.84, 34.035],
                    "default_zoom": 13,
                    "ev_total_vehicles": 3500,
                    "is_simulated": True,
                    "assets": {
                        "boundary": "99_新数据待整理/demo_zone/boundary.geojson",
                        "serviceVoronoiPattern": "99_新数据待整理/demo_zone/voronoi_{scenario}.json",
                    },
                },
            },
        },
    )
    monkeypatch.setenv("CHARGELINK_ASSET_ROOT", str(tmp_path))

    regions_resp = client.get("/api/regions")
    assert regions_resp.status_code == 200
    regions = {item["id"]: item for item in regions_resp.json()["regions"]}
    assert set(regions.keys()) == {"weidu", "demo_zone"}
    assert regions["weidu"]["capabilities"]["has_boundary"] is True
    assert regions["demo_zone"]["capabilities"]["has_boundary"] is True
    assert regions["demo_zone"]["capabilities"]["has_pois"] is False

    # 不传 ?region= 时命中默认 weidu
    default_resp = client.get("/api/boundary")
    assert default_resp.status_code == 200
    assert default_resp.json() == weidu_boundary

    # 传入 ?region=demo_zone 时命中示例区边界与通配情景文件
    demo_resp = client.get("/api/boundary", params={"region": "demo_zone"})
    assert demo_resp.status_code == 200
    assert demo_resp.json() == demo_boundary

    voronoi_resp = client.get(
        "/api/service-voronoi",
        params={"region": "demo_zone", "scenario": "weekend_afternoon"},
    )
    assert voronoi_resp.status_code == 200
    assert voronoi_resp.json() == demo_voronoi


def test_region_routing_blocks_unknown_region_and_path_traversal(tmp_path, monkeypatch):
    """传入未注册研究区、越权路径或 manifest 内越界路径时必须拦截并返回 404。"""
    _write_json(
        tmp_path / REGIONS_MANIFEST_REL_PATH,
        {
            "default_region": "weidu",
            "regions": {
                "evil_zone": {
                    "name": "越界测试区",
                    "assets": {
                        "boundary": "../../Windows/System32/drivers/etc/hosts",
                    },
                },
            },
        },
    )
    monkeypatch.setenv("CHARGELINK_ASSET_ROOT", str(tmp_path))

    # 1) 未注册区域 -> 404，不回退偷用默认魏都区数据
    resp_unknown = client.get("/api/boundary", params={"region": "shanghai_demo"})
    assert resp_unknown.status_code == 404
    assert "未注册的研究区" in resp_unknown.json()["error"]

    # 2) 非法路径穿越字符 -> 404 拦截
    resp_traversal = client.get("/api/boundary", params={"region": "../etc"})
    assert resp_traversal.status_code == 404
    assert "未注册的研究区" in resp_traversal.json()["error"]

    # 3) manifest 自身条目试图越出 asset_root -> resolve_region_asset_file 返回 None 且接口返回 404
    assert resolve_region_asset_file("evil_zone", "boundary") is None
    resp_evil = client.get("/api/boundary", params={"region": "evil_zone"})
    assert resp_evil.status_code == 404
    assert "越界" in resp_evil.json()["error"]


def test_demand_and_ai_isolate_cache_and_scale_by_region(tmp_path, monkeypatch):
    """闭环 2：不同研究区应按各自的 ev_total_vehicles 缩放车主规模，且需求与 AI 检索缓存互不串味。"""
    weidu_boundary = {
        "type": "FeatureCollection",
        "features": [{
            "type": "Feature",
            "geometry": {"type": "Polygon", "coordinates": [[[113.80, 34.02], [113.82, 34.02], [113.82, 34.04], [113.80, 34.04], [113.80, 34.02]]]},
        }],
    }
    weidu_pois = {
        "type": "FeatureCollection",
        "features": [{
            "type": "Feature",
            "properties": {"name": "魏都测试商圈", "category": "commercial"},
            "geometry": {"type": "Point", "coordinates": [113.81, 34.03]},
        }],
    }
    demo_boundary = {
        "type": "FeatureCollection",
        "features": [{
            "type": "Feature",
            "geometry": {"type": "Polygon", "coordinates": [[[116.39, 39.90], [116.41, 39.90], [116.41, 39.92], [116.39, 39.92], [116.39, 39.90]]]},
        }],
    }
    demo_pois = {
        "type": "FeatureCollection",
        "features": [{
            "type": "Feature",
            "properties": {"name": "北方示范园区", "category": "commercial"},
            "geometry": {"type": "Point", "coordinates": [116.40, 39.91]},
        }],
    }

    _write_json(tmp_path / "02_研究区基础数据/boundary/weidu_boundary.geojson", weidu_boundary)
    _write_json(tmp_path / "02_研究区基础数据/pois/pois.geojson", weidu_pois)
    _write_json(tmp_path / "99_新数据待整理/beijing_demo/boundary.geojson", demo_boundary)
    _write_json(tmp_path / "99_新数据待整理/beijing_demo/pois.geojson", demo_pois)

    demo_ev = round(DEFAULT_EV_TOTAL_VEHICLES * 0.25, 4)
    _write_json(
        tmp_path / REGIONS_MANIFEST_REL_PATH,
        {
            "default_region": "weidu",
            "regions": {
                "weidu": {
                    "name": "魏都区",
                    "ev_total_vehicles": DEFAULT_EV_TOTAL_VEHICLES,
                    "assets": {
                        "boundary": "02_研究区基础数据/boundary/weidu_boundary.geojson",
                        "pois": "02_研究区基础数据/pois/pois.geojson",
                    },
                },
                "beijing_demo": {
                    "name": "北方示例区",
                    "ev_total_vehicles": demo_ev,
                    "assets": {
                        "boundary": "99_新数据待整理/beijing_demo/boundary.geojson",
                        "pois": "99_新数据待整理/beijing_demo/pois.geojson",
                    },
                },
            },
        },
    )
    monkeypatch.setenv("CHARGELINK_ASSET_ROOT", str(tmp_path))

    weidu_snap = get_scenario_demand_snapshot("weekday_morning", region="weidu")
    demo_snap = get_scenario_demand_snapshot("weekday_morning", region="beijing_demo")

    assert weidu_snap["ok"] is True
    assert demo_snap["ok"] is True
    weidu_total_owners = sum(g["estimated_owner_scale"] for g in weidu_snap["details_by_grid_id"].values())
    demo_total_owners = sum(g["estimated_owner_scale"] for g in demo_snap["details_by_grid_id"].values())
    assert weidu_total_owners > 0
    assert abs((demo_total_owners / weidu_total_owners) - 0.25) < 0.01

    assert len(search_local_places("魏都测试", region="weidu")) == 1
    assert len(search_local_places("魏都测试", region="beijing_demo")) == 0
    assert len(search_local_places("北方示范", region="beijing_demo")) == 1

    ai_demo_grid = inspect_grid_demand_for_ai(
        scenario="weekday_morning",
        keyword="北方示范园区",
        region="beijing_demo",
    )
    assert ai_demo_grid["ok"] is True
    assert ai_demo_grid["mode"] == "single_grid"
    assert ai_demo_grid["grids"][0]["poi_count"] == 1


def test_regions_compare_and_optional_city3d_fallback(tmp_path, monkeypatch):
    """闭环 4：/api/regions/compare 应汇总跨区指标，且非 weidu 区的可选 3D 装饰图层应安全返回空集合。"""
    weidu_boundary = {
        "type": "FeatureCollection",
        "features": [{
            "type": "Feature",
            "geometry": {"type": "Polygon", "coordinates": [[[113.80, 34.02], [113.82, 34.02], [113.82, 34.04], [113.80, 34.04], [113.80, 34.02]]]},
        }],
    }
    demo_boundary = {
        "type": "FeatureCollection",
        "features": [{
            "type": "Feature",
            "geometry": {"type": "Polygon", "coordinates": [[[113.78, 34.78], [113.81, 34.78], [113.81, 34.81], [113.78, 34.81], [113.78, 34.78]]]},
        }],
    }
    demo_voronoi = {
        "metadata": {"totalBoundaryAreaKm2": 9.5, "coveredAreaPct": 88.2},
        "features": [],
    }
    demo_site = {
        "metadata": {"totalGridCount": 2, "baselineBlindGridCount": 1, "selectedCandidateCount": 1},
        "gridBaselines": {
            "G1": {"baselineCovered": True, "baselineMinutes": 5.0},
            "G2": {"baselineCovered": False, "baselineMinutes": None},
        },
        "candidates": [
            {"id": "cand_1", "shortName": "大学城东站", "feasible": True},
        ],
        "candidateTravelMinutes": {
            "cand_1": {"G1": 4.0, "G2": 6.5},
        },
    }

    _write_json(tmp_path / "02_研究区基础数据/boundary/weidu_boundary.geojson", weidu_boundary)
    _write_json(tmp_path / "99_新数据待整理/zz_demo/boundary.geojson", demo_boundary)
    _write_json(tmp_path / "99_新数据待整理/zz_demo/voronoi_weekday_morning.json", demo_voronoi)
    _write_json(tmp_path / "99_新数据待整理/zz_demo/site_weekday_morning.json", demo_site)
    _write_json(
        tmp_path / REGIONS_MANIFEST_REL_PATH,
        {
            "default_region": "weidu",
            "regions": {
                "weidu": {
                    "name": "魏都区",
                    "city": "许昌市",
                    "district": "魏都区",
                    "assets": {
                        "boundary": "02_研究区基础数据/boundary/weidu_boundary.geojson",
                    },
                },
                "zz_demo": {
                    "name": "龙子湖示范区",
                    "city": "郑州市",
                    "district": "郑东新区",
                    "ev_total_vehicles": 3200,
                    "is_simulated": True,
                    "assets": {
                        "boundary": "99_新数据待整理/zz_demo/boundary.geojson",
                        "serviceVoronoiPattern": "99_新数据待整理/zz_demo/voronoi_{scenario}.json",
                        "siteSelectionPattern": "99_新数据待整理/zz_demo/site_{scenario}.json",
                    },
                },
            },
        },
    )
    monkeypatch.setenv("CHARGELINK_ASSET_ROOT", str(tmp_path))

    compare_resp = client.get("/api/regions/compare", params={"scenario": "weekday_morning"})
    assert compare_resp.status_code == 200
    payload = compare_resp.json()
    assert payload["scenario"] == "weekday_morning"
    by_id = {item["id"]: item for item in payload["regions"]}
    assert set(by_id.keys()) == {"weidu", "zz_demo"}
    zz = by_id["zz_demo"]
    assert zz["area_km2"] == 9.5
    assert zz["voronoi_area_coverage_pct"] == 88.2
    assert zz["demand_coverage_baseline_pct"] == 50.0
    assert zz["demand_coverage_after_2_pct"] == 100.0
    assert zz["two_station_gain_pct"] == 50.0
    assert zz["recommended_2_sites"] == ["大学城东站"]

    # 可选 3D 装饰图层（如 landmarks）在已注册的非 weidu 研究区缺失时返回 200 空 FeatureCollection
    landmarks_resp = client.get("/api/city3d/layer", params={"name": "landmarks", "region": "zz_demo"})
    assert landmarks_resp.status_code == 200
    assert landmarks_resp.json() == {"type": "FeatureCollection", "features": []}

    # 未注册区域仍应返回 404
    unknown_resp = client.get("/api/city3d/layer", params={"name": "landmarks", "region": "unknown_zone"})
    assert unknown_resp.status_code == 404

    # 非法 scenario 时，compare 应同时把 serviceVoronoi 与 siteSelection 回退到同一默认情景 weekday_morning
    invalid_cmp = client.get("/api/regions/compare", params={"scenario": "bad_scenario"})
    assert invalid_cmp.status_code == 200
    assert invalid_cmp.json()["scenario"] == "weekday_morning"
    zz_invalid = next(item for item in invalid_cmp.json()["regions"] if item["id"] == "zz_demo")
    assert zz_invalid["demand_coverage_baseline_pct"] == 50.0

    # 非默认区的 /api/stations/nearby 应按该区受控 GeoJSON 站点返回，未注册区返回 404
    zz_stations = {
        "type": "FeatureCollection",
        "features": [{
            "type": "Feature",
            "properties": {"id": "ZZ_ST_1", "name": "龙子湖示范站", "public_access": True, "inside_boundary": True},
            "geometry": {"type": "Point", "coordinates": [113.796, 34.788]},
        }],
    }
    _write_json(tmp_path / "99_新数据待整理/zz_demo/stations.geojson", zz_stations)
    manifest_path = tmp_path / REGIONS_MANIFEST_REL_PATH
    manifest_obj = json.loads(manifest_path.read_text(encoding="utf-8"))
    manifest_obj["regions"]["zz_demo"]["assets"]["stations"] = "99_新数据待整理/zz_demo/stations.geojson"
    _write_json(manifest_path, manifest_obj)

    nearby_zz = client.get(
        "/api/stations/nearby",
        params={"lng": 113.796, "lat": 34.788, "radius_m": 500, "region": "zz_demo"},
    )
    assert nearby_zz.status_code == 200
    assert nearby_zz.json()["total"] == 1
    assert nearby_zz.json()["items"][0]["station_id"] == "ZZ_ST_1"

    nearby_bad = client.get(
        "/api/stations/nearby",
        params={"lng": 113.796, "lat": 34.788, "region": "unknown_zone"},
    )
    assert nearby_bad.status_code == 404



def test_megacity_bbox_clipping_fast_summary_compare_and_large_grid_demand(tmp_path, monkeypatch):
    """验证大城市 ?bbox= 视口裁剪、region_summary.json 极速跨区对比、1000m 自适应需求网格与 3D 空间桶裁剪。"""
    reset_city3d_index_cache()
    mega_boundary = {
        "type": "FeatureCollection",
        "features": [{
            "type": "Feature",
            "geometry": {
                "type": "Polygon",
                "coordinates": [[[114.00, 30.50], [114.12, 30.50], [114.12, 30.60], [114.00, 30.60], [114.00, 30.50]]],
            },
        }],
    }
    mega_pois = {
        "type": "FeatureCollection",
        "features": [
            {
                "type": "Feature",
                "properties": {"id": "p_in", "name": "视口内商圈", "category": "commercial"},
                "geometry": {"type": "Point", "coordinates": [114.05, 30.55]},
            },
            {
                "type": "Feature",
                "properties": {"id": "p_out", "name": "视口外小区", "category": "residential"},
                "geometry": {"type": "Point", "coordinates": [114.11, 30.59]},
            },
        ],
    }
    mega_buildings = {
        "type": "FeatureCollection",
        "features": [
            {
                "type": "Feature",
                "properties": {"name": "中心塔楼", "height": 90},
                "geometry": {
                    "type": "Polygon",
                    "coordinates": [[[114.05, 30.55], [114.051, 30.55], [114.051, 30.551], [114.05, 30.551], [114.05, 30.55]]],
                },
            },
            {
                "type": "Feature",
                "properties": {"name": "远郊仓库", "height": 12},
                "geometry": {
                    "type": "Polygon",
                    "coordinates": [[[114.11, 30.59], [114.111, 30.59], [114.111, 30.591], [114.11, 30.591], [114.11, 30.59]]],
                },
            },
        ],
    }
    mega_summary = {
        "version": "1.0",
        "region_id": "mega_city",
        "area_km2": 128.4,
        "grid_count": 56,
        "poi_count": 2,
        "station_count": 88,
        "scenarios": {
            "weekday_morning": {
                "voronoi_area_coverage_pct": 81.5,
                "blind_grid_count": 9,
                "candidate_count": 18,
                "demand_coverage_baseline_pct": 76.2,
                "demand_coverage_after_2_pct": 85.4,
                "two_station_gain_pct": 9.2,
                "recommended_2_sites": ["主干道A", "东环枢纽B"],
            },
        },
    }

    _write_json(tmp_path / "99_新数据待整理/mega_city/boundary.geojson", mega_boundary)
    _write_json(tmp_path / "99_新数据待整理/mega_city/pois.geojson", mega_pois)
    _write_json(tmp_path / "99_新数据待整理/mega_city/buildings.geojson", mega_buildings)
    _write_json(tmp_path / "99_新数据待整理/mega_city/region_summary.json", mega_summary)
    _write_json(
        tmp_path / REGIONS_MANIFEST_REL_PATH,
        {
            "default_region": "weidu",
            "regions": {
                "weidu": {"name": "魏都区", "assets": {}},
                "mega_city": {
                    "name": "大城市测试区",
                    "city": "测试市",
                    "scale_tier": "city",
                    "is_large_city": True,
                    "analysis_grid_side_m": 1000,
                    "ev_total_vehicles": 60000,
                    "assets": {
                        "boundary": "99_新数据待整理/mega_city/boundary.geojson",
                        "pois": "99_新数据待整理/mega_city/pois.geojson",
                        "city3dBuildings": "99_新数据待整理/mega_city/buildings.geojson",
                        "regionSummary": "99_新数据待整理/mega_city/region_summary.json",
                    },
                },
            },
        },
    )
    monkeypatch.setenv("CHARGELINK_ASSET_ROOT", str(tmp_path))

    # 1) /api/regions 透出大城市尺度字段
    reg_list = {r["id"]: r for r in client.get("/api/regions").json()["regions"]}
    assert reg_list["mega_city"]["is_large_city"] is True
    assert reg_list["mega_city"]["analysis_grid_side_m"] == 1000
    assert reg_list["mega_city"]["capabilities"]["has_region_summary"] is True

    # 2) /api/pois 与 /api/city3d/layer 支持 ?bbox= 裁剪，非法 bbox 返回 422
    poi_clip = client.get("/api/pois", params={"region": "mega_city", "bbox": "114.04,30.54,114.06,30.56"})
    assert poi_clip.status_code == 200
    assert [f["properties"]["id"] for f in poi_clip.json()["features"]] == ["p_in"]

    bld_clip = client.get("/api/city3d/layer", params={"name": "buildings", "region": "mega_city", "bbox": "114.04,30.54,114.06,30.56"})
    assert bld_clip.status_code == 200
    assert [f["properties"]["name"] for f in bld_clip.json()["features"]] == ["中心塔楼"]

    bad_bbox = client.get("/api/pois", params={"region": "mega_city", "bbox": "114.1,30.5,114.0,30.6"})
    assert bad_bbox.status_code == 422

    # 3) /api/regions/compare 命中预生成 region_summary.json（即使没有 siteSelection 文件也能毫秒返回）
    cmp_resp = client.get("/api/regions/compare", params={"scenario": "weekday_morning"})
    assert cmp_resp.status_code == 200
    mega_cmp = next(item for item in cmp_resp.json()["regions"] if item["id"] == "mega_city")
    assert mega_cmp["area_km2"] == 128.4
    assert mega_cmp["station_count"] == 88
    assert mega_cmp["two_station_gain_pct"] == 9.2
    assert mega_cmp["recommended_2_sites"] == ["主干道A", "东环枢纽B"]

    # 4) demand.py 按 analysis_grid_side_m = 1000 生成网格并用空间桶正确归入 2 条 POI
    snap = get_scenario_demand_snapshot("weekday_morning", region="mega_city")
    assert snap["ok"] is True
    assert snap["hex_side_length_m"] == 1000.0
    total_pois = sum(item["poi_count"] for item in snap["details_by_grid_id"].values())
    assert total_pois == 2

    # 5) city3d_clip.py 空间桶裁剪仅命中中心塔楼
    scene = clip_local_city3d_scene(lng=114.05, lat=30.55, radius_m=800, region="mega_city")
    assert scene["stats"]["buildingCount"] == 1
    assert scene["stats"]["tallestName"] == "中心塔楼"


def test_spatial_postgis_supports_region_id_isolation():
    """验证 PostGIS 充电站入库与查询 SQL 正确携带 region_id 参数，实现多城市隔离。"""
    executed: list[tuple[str, tuple | None]] = []

    class _FakeCursor:
        def __enter__(self):
            return self

        def __exit__(self, *_args):
            return False

        def execute(self, sql, params=None):
            executed.append((sql, params))

        def fetchall(self):
            return []

    class _FakeConn:
        dsn = ""

        def cursor(self):
            return _FakeCursor()

    conn = _FakeConn()
    geojson = {
        "type": "FeatureCollection",
        "features": [{
            "type": "Feature",
            "properties": {"id": "mc_st_1", "name": "大城超充站", "public_access": True},
            "geometry": {"type": "Point", "coordinates": [114.05, 30.55]},
        }],
    }
    count = import_stations_from_geojson(conn, geojson, region_id="mega_city")
    assert count == 1
    insert_calls = [item for item in executed if "INSERT INTO charging_stations" in item[0]]
    assert len(insert_calls) == 1
    assert insert_calls[0][1][0] == "mc_st_1"
    assert insert_calls[0][1][1] == "mega_city"

    executed.clear()
    find_nearby_stations(conn, lng=114.05, lat=30.55, radius_m=1000, limit=10, region_id="mega_city")
    select_calls = [item for item in executed if "FROM charging_stations" in item[0]]
    assert len(select_calls) == 1
    assert "AND region_id = %s" in select_calls[0][0]
    assert "mega_city" in select_calls[0][1]
