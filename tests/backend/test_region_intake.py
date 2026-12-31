"""新地区资料导入、官方渠道配置、规则模拟补齐与一键多城市 ETL 构建测试（闭环 A）。"""
from __future__ import annotations

import json
from pathlib import Path

from fastapi.testclient import TestClient
import pytest

from backend.routers.auth import require_auth
from backend.main import app

client = TestClient(app)


@pytest.fixture()
def authed_temp_asset_root(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    """隔离资产根目录至临时目录，并临时放行鉴权依赖，确保绝不触碰真实 Cl资产整理。"""
    monkeypatch.setenv("CHARGELINK_ASSET_ROOT", str(tmp_path))
    monkeypatch.setenv("AMAP_WEB_SERVICE_KEY", "dummy-test-key-never-echo")
    app.dependency_overrides[require_auth] = lambda: {"username": "admin"}
    try:
        yield tmp_path
    finally:
        app.dependency_overrides.pop(require_auth, None)


def _sample_boundary_geojson() -> str:
    return json.dumps(
        {
            "type": "FeatureCollection",
            "features": [
                {
                    "type": "Feature",
                    "properties": {"region_id": "luoyang_luolong", "name": "洛阳市洛龙区"},
                    "geometry": {
                        "type": "Polygon",
                        "coordinates": [[
                            [112.440, 34.610],
                            [112.475, 34.610],
                            [112.475, 34.640],
                            [112.440, 34.640],
                            [112.440, 34.610],
                        ]],
                    },
                }
            ],
        },
        ensure_ascii=False,
    )


def _sample_roads_geojson() -> str:
    # 构造覆盖边界内外的连通 4×4 路网，确保 validate-region.mjs 与 import-region.mjs 正常建图求解
    features = []
    osm_id = 5000
    lats = [34.615, 34.622, 34.629, 34.636]
    lngs = [112.445, 112.453, 112.461, 112.470]
    for lat in lats:
        osm_id += 1
        features.append(
            {
                "type": "Feature",
                "properties": {"osmId": osm_id, "name": f"东西主干道{osm_id}", "highway": "primary", "oneway": "no", "lanes": 4},
                "geometry": {"type": "LineString", "coordinates": [[lng, lat] for lng in lngs]},
            }
        )
    for lng in lngs:
        osm_id += 1
        features.append(
            {
                "type": "Feature",
                "properties": {"osmId": osm_id, "name": f"南北主干道{osm_id}", "highway": "secondary", "oneway": "no", "lanes": 4},
                "geometry": {"type": "LineString", "coordinates": [[lng, lat] for lat in lats]},
            }
        )
    return json.dumps({"type": "FeatureCollection", "features": features}, ensure_ascii=False)


def test_source_profile_requires_auth_and_hides_raw_secrets(authed_temp_asset_root: Path):
    # 验证密钥仅以布尔就绪状态返回，绝不泄露明文
    res = client.get("/api/region-intake/source-profile")
    assert res.status_code == 200
    body = res.json()
    assert body["secrets_status"]["amap_web_service_key_configured"] is True
    assert "dummy-test-key-never-echo" not in res.text

    # 保存自定义官方域名与网站来源
    put_res = client.put(
        "/api/region-intake/source-profile",
        json={
            "official_domains": ["gov.cn", "ly.gov.cn"],
            "custom_sources": [
                {
                    "name": "洛阳发改委公开电价",
                    "url": "https://fgw.ly.gov.cn/price",
                    "category": "region_meta",
                    "enabled": True,
                }
            ],
        },
    )
    assert put_res.status_code == 200
    saved = put_res.json()
    assert "ly.gov.cn" in saved["official_domains"]
    assert len(saved["custom_sources"]) == 1
    assert saved["custom_sources"][0]["url"] == "https://fgw.ly.gov.cn/price"

    # 非法 URL 应被 422 拦截
    bad_res = client.put(
        "/api/region-intake/source-profile",
        json={"custom_sources": [{"name": "非法", "url": "javascript:alert(1)", "category": "pois"}]},
    )
    assert bad_res.status_code == 422


def test_end_to_end_draft_upload_simulate_validate_and_build(authed_temp_asset_root: Path):
    # 1. 创建草稿
    create_res = client.post("/api/region-intake/drafts", json={"region_query": "洛阳市洛龙区"})
    assert create_res.status_code == 201
    draft = create_res.json()
    draft_id = draft["draft_id"]
    assert draft["region_id"] == "luoyang_luolong"
    assert draft["city"] == "洛阳市"
    assert draft["district"] == "洛龙区"
    assert draft["can_build"] is False

    # 2. 边界与路网禁止盲目模拟（返回 422）
    for blocked_key in ("boundary", "roads"):
        sim_bad = client.post(f"/api/region-intake/drafts/{draft_id}/items/{blocked_key}/simulate", json={})
        assert sim_bad.status_code == 422

    # 3. 手动上传边界与路网
    up_b = client.post(
        f"/api/region-intake/drafts/{draft_id}/items/boundary/upload",
        json={"filename": "boundary.geojson", "content": _sample_boundary_geojson()},
    )
    assert up_b.status_code == 200
    assert up_b.json()["items"]["boundary"]["status"] == "ready"

    up_r = client.post(
        f"/api/region-intake/drafts/{draft_id}/items/roads/upload",
        json={"filename": "roads.geojson", "content": _sample_roads_geojson()},
    )
    assert up_r.status_code == 200
    assert up_r.json()["items"]["roads"]["status"] == "ready"

    # 4. 模拟补齐元信息、五类 POI、既有充电站与变电站，并跳过其余可选层
    sim_meta = client.post(
        f"/api/region-intake/drafts/{draft_id}/items/region_meta/simulate",
        json={"mode": "city_ratio", "city_ev_total": 100000, "district_share_ratio": 0.15, "seed": 42},
    )
    assert sim_meta.status_code == 200
    assert sim_meta.json()["region_meta_values"]["ev_total_vehicles"] == 15000.0

    sim_pois = client.post(
        f"/api/region-intake/drafts/{draft_id}/items/pois/simulate",
        json={"profile": "campus", "count": 45, "seed": 42},
    )
    assert sim_pois.status_code == 200
    assert sim_pois.json()["items"]["pois"]["status"] == "simulated"
    assert sim_pois.json()["items"]["pois"]["record_count"] == 45

    sim_sta = client.post(
        f"/api/region-intake/drafts/{draft_id}/items/stations/simulate",
        json={"mode": "generate_from_scratch", "strategy": "road_arterial", "tier": "baseline", "station_count": 5, "seed": 42},
    )
    assert sim_sta.status_code == 200
    assert sim_sta.json()["items"]["stations"]["status"] == "simulated"
    assert sim_sta.json()["can_build"] is True
    assert sim_sta.json()["is_simulated"] is True

    sim_sub = client.post(
        f"/api/region-intake/drafts/{draft_id}/items/substations/simulate",
        json={"count": 2, "seed": 42},
    )
    assert sim_sub.status_code == 200
    assert sim_sub.json()["items"]["substations"]["record_count"] == 2

    skip_b = client.post(f"/api/region-intake/drafts/{draft_id}/items/buildings/skip")
    assert skip_b.status_code == 200
    assert skip_b.json()["items"]["buildings"]["status"] == "skipped"

    # 5. 调用 validate-region.mjs 深度体检
    val_res = client.post(f"/api/region-intake/drafts/{draft_id}/validate")
    assert val_res.status_code == 200
    assert val_res.json()["ok"] is True

    # 6. 一键运行 import-region.mjs 构建并注册到 regions.json
    build_res = client.post(f"/api/region-intake/drafts/{draft_id}/build", json={"sync_postgis": False})
    assert build_res.status_code == 200
    built = build_res.json()
    assert built["ok"] is True
    assert built["region_id"] == "luoyang_luolong"
    assert built["is_simulated"] is True

    # 验证 provenance.json 已随正式目录落盘，且 GET /api/regions 立即可见新地区
    out_dir = authed_temp_asset_root / built["output_rel_dir"]
    assert (out_dir / "provenance.json").is_file()

    regions_res = client.get("/api/regions")
    assert regions_res.status_code == 200
    region_ids = [r["id"] for r in regions_res.json()["regions"]]
    assert "luoyang_luolong" in region_ids


def test_stations_fill_missing_fields_preserves_known_values(authed_temp_asset_root: Path):
    draft = client.post("/api/region-intake/drafts", json={"region_query": "郑州示范区"}).json()
    draft_id = draft["draft_id"]

    client.post(
        f"/api/region-intake/drafts/{draft_id}/items/boundary/upload",
        json={"filename": "boundary.geojson", "content": _sample_boundary_geojson()},
    )
    partial_csv = (
        "id,name,lng,lat,coord_system,dc_guns,dc_gun_rated_kw,ac_guns,ac_gun_rated_kw,opening_hours,daily_open_hours,elec_fee_flat_cny_kwh,service_fee_cny_kwh\n"
        "s1,实测完整站,112.455,34.622,WGS84,20,180,0,,00:00-24:00,24,0.55,0.30\n"
        "s2,缺属性站,112.460,34.626,WGS84,,,,,,,,\n"
    )
    up_res = client.post(
        f"/api/region-intake/drafts/{draft_id}/items/stations/upload",
        json={"filename": "stations.csv", "content": partial_csv},
    )
    assert up_res.status_code == 200
    assert up_res.json()["items"]["stations"]["status"] == "partial"

    fill_res = client.post(
        f"/api/region-intake/drafts/{draft_id}/items/stations/simulate",
        json={"mode": "fill_missing_fields", "tier": "baseline"},
    )
    assert fill_res.status_code == 200
    filled_text = (authed_temp_asset_root / "99_新数据待整理/_intake_drafts" / draft_id / "stations.csv").read_text(encoding="utf-8")
    # 实测站原有 20 枪 / 0.55 电价不被覆盖，缺属性站按 baseline 补齐并标 is_simulated=true
    assert "s1,实测完整站,112.455,34.622,WGS84,20,180" in filled_text
    assert "s2,缺属性站,112.460,34.626,WGS84,10,120,4,7,00:00-24:00,24,0.68,0.42,true" in filled_text


def test_template_downloads_work(authed_temp_asset_root: Path):
    for key in ("region_meta", "boundary", "roads", "pois", "stations"):
        res = client.get(f"/api/region-intake/templates/{key}")
        assert res.status_code == 200
        assert len(res.text) > 20


def test_gcj02_wgs84_roundtrip_accuracy():
    from backend.regions.region_collectors import gcj02_to_wgs84
    from backend.geodata.traffic_live import _wgs84_to_gcj02

    for w_lng, w_lat in [(113.82456, 34.04952), (113.79500, 34.78600), (112.45800, 34.62400)]:
        g_lng, g_lat = _wgs84_to_gcj02(w_lng, w_lat)
        back_lng, back_lat = gcj02_to_wgs84(g_lng, g_lat)
        assert abs(back_lng - w_lng) < 1e-5
        assert abs(back_lat - w_lat) < 1e-5


def test_official_gis_collect_orchestration_with_mocked_apis(
    authed_temp_asset_root: Path,
    monkeypatch: pytest.MonkeyPatch,
):
    from backend.regions import region_collectors as collectors
    from backend.geodata.traffic_live import _wgs84_to_gcj02

    inside_g_lng, inside_g_lat = _wgs84_to_gcj02(112.458, 34.624)
    outside_g_lng, outside_g_lat = _wgs84_to_gcj02(113.999, 35.999)

    def fake_get_json(url: str, *, params=None, timeout: float = 15.0):
        if "config/district" in url:
            return {
                "status": "1",
                "districts": [
                    {
                        "name": "洛龙区",
                        "adcode": "410311",
                        "center": f"{inside_g_lng:.6f},{inside_g_lat:.6f}",
                        "polyline": "",
                    }
                ],
            }
        if "geo.datav.aliyun.com" in url:
            return json.loads(_sample_boundary_geojson())
        if "place/polygon" in url:
            if params and params.get("types") == "011100":
                return {
                    "status": "1",
                    "pois": [
                        {"id": "S1", "name": "特来电洛龙中心充电站", "address": "开元大道1号", "location": f"{inside_g_lng:.6f},{inside_g_lat:.6f}"},
                        {"id": "S2", "name": "蔚来换电站(应剔除)", "address": "开元大道2号", "location": f"{inside_g_lng:.6f},{inside_g_lat:.6f}"},
                        {"id": "S3", "name": "越界站(应剔除)", "address": "远方", "location": f"{outside_g_lng:.6f},{outside_g_lat:.6f}"},
                    ],
                }
            return {
                "status": "1",
                "pois": [
                    {"id": f"P-{params.get('types')}", "name": "测试设施", "address": "洛龙区", "location": f"{inside_g_lng:.6f},{inside_g_lat:.6f}", "type": "测试"},
                    {"id": f"OUT-{params.get('types')}", "name": "越界设施", "address": "外地", "location": f"{outside_g_lng:.6f},{outside_g_lat:.6f}", "type": "测试"},
                ],
            }
        raise AssertionError(f"Unexpected URL: {url}")

    def fake_overpass(query: str, *, timeout: float = 28.0):
        if '"highway"' in query:
            return {
                "elements": [
                    {
                        "type": "way",
                        "id": 9001,
                        "tags": {"name": "开元大道", "highway": "primary", "oneway": "no", "lanes": "6"},
                        "geometry": [
                            {"lon": 112.445, "lat": 34.624},
                            {"lon": 112.470, "lat": 34.624},
                        ],
                    }
                ]
            }
        if '"power"="substation"' in query:
            return {
                "elements": [
                    {"type": "node", "id": 8801, "lon": 112.460, "lat": 34.628, "tags": {"name": "洛龙110kV变电站", "voltage": "110000"}},
                ]
            }
        return {"elements": []}

    monkeypatch.setattr(collectors, "_http_get_json", fake_get_json)
    monkeypatch.setattr(collectors, "_http_post_overpass", fake_overpass)

    # 验证 geocode 接口
    geo_res = client.get("/api/region-intake/geocode", params={"query": "洛阳市洛龙区"})
    assert geo_res.status_code == 200
    assert geo_res.json()["found"] is True
    assert geo_res.json()["adcode"] == "410311"

    # 创建草稿并一键官方通道采集
    draft = client.post("/api/region-intake/drafts", json={"region_query": "洛阳市洛龙区"}).json()
    draft_id = draft["draft_id"]

    col_res = client.post(
        f"/api/region-intake/drafts/{draft_id}/collect",
        json={"items": ["boundary", "roads", "pois", "stations", "substations"], "overwrite": False},
    )
    assert col_res.status_code == 200
    body = col_res.json()
    items = body["draft"]["items"]

    assert items["boundary"]["status"] == "ready"
    assert items["roads"]["status"] == "ready"
    assert items["roads"]["record_count"] == 1
    assert items["pois"]["status"] == "ready"
    assert items["pois"]["record_count"] == 5  # 5 类各命中 1 条边界内，越界全部剔除
    assert items["stations"]["status"] == "partial"  # 高德公开不含枪数，按规范标 partial 并留空 null
    assert items["stations"]["record_count"] == 1  # 剔除了换电站与越界站
    assert items["substations"]["status"] == "ready"
    assert items["substations"]["record_count"] == 1

    # 校验 stations.csv 严格留空枪数（绝不填 0）
    sta_csv = (authed_temp_asset_root / "99_新数据待整理/_intake_drafts" / draft_id / "stations.csv").read_text(encoding="utf-8")
    assert "特来电洛龙中心充电站" in sta_csv
    assert "蔚来换电站" not in sta_csv
    assert ",true,,,,,,,,,false," in sta_csv

    # 补充元信息后，即使 stations 保持 partial（保留未知 null）也应允许构建
    meta_res = client.put(
        f"/api/region-intake/drafts/{draft_id}/region-meta",
        json={"ev_total_vehicles": 24000},
    )
    assert meta_res.status_code == 200
    assert meta_res.json()["can_build"] is True


def test_ai_extract_meta_enforces_whitelist_ssrf_captcha_and_evidence_url(
    authed_temp_asset_root: Path,
    monkeypatch: pytest.MonkeyPatch,
):
    from backend.regions import region_ai_intake as ai_intake

    draft = client.post("/api/region-intake/drafts", json={"region_query": "洛阳市洛龙区"}).json()
    draft_id = draft["draft_id"]

    # 1. Mock 网页抓取（一个正常官方公报页、一个登录墙页）并关闭真实 DNS 依赖
    monkeypatch.setattr(ai_intake, "_is_host_public_safe", lambda host: host not in ("127.0.0.1", "localhost"))

    def fake_fetch(url: str, *, timeout: float = 14.0):
        if "captcha.gov.cn" in url:
            return 200, "text/html", "<html><body>请先登录并输入验证码完成安全验证</body></html>"
        return (
            200,
            "text/html",
            "<html><body><h1>洛龙区2025年统计公报</h1>"
            "<p>全区新能源汽车保有量达 3.2 万辆，公共设施用地基准地价 2100 元/平方米，"
            "平段电价 0.66 元/千瓦时，充电服务费上限 0.40 元/千瓦时。</p></body></html>",
        )

    monkeypatch.setattr(ai_intake, "_http_fetch_public_page", fake_fetch)

    # Mock AI 返回：故意在 service_fee 塞入伪造的 source_url 验证防幻觉过滤是否生效
    monkeypatch.setenv("AI_API_KEY", "dummy-ai-key")
    monkeypatch.setattr(
        ai_intake,
        "_call_ai_json_completion",
        lambda sys_p, usr_p: {
            "ev_total_vehicles": 32000,
            "base_land_price_per_m2": 2100,
            "electricity_price_yuan_kwh": 0.66,
            "service_fee_yuan_kwh": 0.40,
            "publish_date": "2026-03-01",
            "evidence": [
                {"field": "ev_total_vehicles", "value": 32000, "quote": "新能源汽车保有量达 3.2 万辆", "source_url": "https://tjj.ly.gov.cn/2025.html"},
                {"field": "base_land_price_per_m2", "value": 2100, "quote": "基准地价 2100 元/平方米", "source_url": "https://tjj.ly.gov.cn/2025.html"},
                {"field": "electricity_price_yuan_kwh", "value": 0.66, "quote": "平段电价 0.66 元/千瓦时", "source_url": "https://tjj.ly.gov.cn/2025.html"},
                {"field": "service_fee_yuan_kwh", "value": 0.40, "quote": "编造出处测试", "source_url": "https://fake-hallucinated.gov.cn/nope"},
            ],
        },
    )

    res = client.post(
        f"/api/region-intake/drafts/{draft_id}/ai-extract-meta",
        json={
            "urls": [
                "http://127.0.0.1:8000/secret",
                "https://unlisted.example.com/page",
                "https://captcha.gov.cn/login",
                "https://tjj.ly.gov.cn/2025.html",
            ]
        },
    )
    assert res.status_code == 200
    body = res.json()
    assert body["ok"] is True
    assert body["method"] == "ai_llm"
    assert body["extracted"]["ev_total_vehicles"] == 32000
    assert body["extracted"]["base_land_price_per_m2"] == 2100
    assert body["extracted"]["electricity_price_yuan_kwh"] == 0.66
    # 伪造 URL 的字段必须被后端强制剔除为 None
    assert body["extracted"]["service_fee_yuan_kwh"] is None
    # SSRF、非白名单域名、验证码页均被明确拦截并记录到 blocked_sources
    assert len(body["blocked_sources"]) == 3


def test_ai_parse_sim_requirement_rule_fallback(
    authed_temp_asset_root: Path,
    monkeypatch: pytest.MonkeyPatch,
):
    monkeypatch.delenv("AI_API_KEY", raising=False)
    draft = client.post("/api/region-intake/drafts", json={"region_query": "郑州经开区"}).json()
    draft_id = draft["draft_id"]

    res_sta = client.post(
        f"/api/region-intake/drafts/{draft_id}/items/stations/ai-parse-sim",
        json={"requirement": "按县域保守水平生成 22 座主干道快充站，平均 8 枪"},
    )
    assert res_sta.status_code == 200
    p = res_sta.json()["params"]
    assert p["tier"] == "conservative"
    assert p["station_count"] == 22
    assert p["dc_guns_avg"] == 8

    res_poi = client.post(
        f"/api/region-intake/drafts/{draft_id}/items/pois/ai-parse-sim",
        json={"requirement": "高校科教片区，生成 180 条 POI"},
    )
    assert res_poi.status_code == 200
    assert res_poi.json()["params"]["profile"] == "campus"
    assert res_poi.json()["params"]["count"] == 180


def test_managed_regions_and_progressive_replace_workflow(authed_temp_asset_root: Path, monkeypatch):
    from backend.planning import demand
    from backend.paths import REGIONS_MANIFEST_REL_PATH
    # 先快速构建一个含模拟项的研究区，再验证渐进替换草稿派生与基准区 weidu 保护
    draft = client.post("/api/region-intake/drafts", json={"region_query": "洛阳市洛龙区"}).json()
    draft_id = draft["draft_id"]
    client.post(f"/api/region-intake/drafts/{draft_id}/items/boundary/upload", json={"filename": "boundary.geojson", "content": _sample_boundary_geojson()})
    client.post(f"/api/region-intake/drafts/{draft_id}/items/roads/upload", json={"filename": "roads.geojson", "content": _sample_roads_geojson()})
    client.post(f"/api/region-intake/drafts/{draft_id}/items/region_meta/simulate", json={"mode": "city_ratio", "city_ev_total": 80000, "district_share_ratio": 0.2})
    client.post(f"/api/region-intake/drafts/{draft_id}/items/pois/simulate", json={"profile": "balanced", "count": 30})
    client.post(f"/api/region-intake/drafts/{draft_id}/items/stations/simulate", json={"mode": "generate_from_scratch", "station_count": 4})
    assert client.post(f"/api/region-intake/drafts/{draft_id}/build", json={"sync_postgis": False}).status_code == 200

    # 列出已注册研究区
    list_res = client.get("/api/region-intake/managed-regions")
    assert list_res.status_code == 200
    reg_map = {r["id"]: r for r in list_res.json()["regions"]}
    assert reg_map["weidu"]["replaceable"] is False
    assert reg_map["luoyang_luolong"]["replaceable"] is True
    assert reg_map["luoyang_luolong"]["is_simulated"] is True

    # 基准区 weidu 受保护禁止覆写
    assert client.post("/api/region-intake/managed-regions/weidu/prepare-replace").status_code == 422

    # 派生替换草稿：原有边界/路网/POI/站点均自动继承，用户可仅替换其中 1 项并原地重算
    rep_res = client.post("/api/region-intake/managed-regions/luoyang_luolong/prepare-replace")
    assert rep_res.status_code == 201
    rep_draft = rep_res.json()
    rep_id = rep_draft["draft_id"]
    assert rep_draft["region_id"] == "luoyang_luolong"
    assert rep_draft["can_build"] is True
    assert rep_draft["items"]["boundary"]["status"] == "ready"
    assert rep_draft["items"]["stations"]["status"] == "simulated"

    # 用真实 stations.csv 覆盖原模拟站并原地重新执行 ETL 构建，验证全链路可二次重算无报错
    real_stations_csv = (
        "id,name,address,lng,lat,coord_system,operator,public_access,dc_guns,dc_gun_rated_kw,ac_guns,ac_gun_rated_kw,opening_hours,daily_open_hours,elec_fee_flat_cny_kwh,service_fee_cny_kwh,is_simulated,notes\n"
        "real-1,洛龙实测1号站,开元大道1号,112.453,34.622,WGS84,特来电,true,12,120,4,7,00:00-24:00,24,0.65,0.40,false,实测替换\n"
        "real-2,洛龙实测2号站,开元大道2号,112.461,34.629,WGS84,国家电网,true,10,120,4,7,00:00-24:00,24,0.62,0.38,false,实测替换\n"
    )
    up_real = client.post(
        f"/api/region-intake/drafts/{rep_id}/items/stations/upload",
        json={"filename": "stations.csv", "content": real_stations_csv},
    )
    assert up_real.status_code == 200
    assert up_real.json()["items"]["stations"]["status"] == "ready"
    assert up_real.json()["items"]["stations"]["source_type"] == "user_upload"

    manifest_path = authed_temp_asset_root / REGIONS_MANIFEST_REL_PATH
    old_manifest = manifest_path.read_bytes()
    old_region = json.loads(old_manifest)["regions"]["luoyang_luolong"]
    before = demand.get_scenario_demand_snapshot("weekday_morning", "luoyang_luolong")
    assert before["ok"]
    endpoint = f"/api/region-intake/drafts/{rep_id}/build"
    # 在 ETL 已完成、正式清单切换前模拟发布失败。
    with monkeypatch.context() as patch:
        def fail_publish(self, target):
            raise OSError("模拟发布失败")

        patch.setattr(Path, "replace", fail_publish)
        assert client.post(endpoint, json={}).status_code == 500
    assert manifest_path.read_bytes() == old_manifest
    assert demand.get_scenario_demand_snapshot("weekday_morning", "luoyang_luolong") is before

    rebuild_res = client.post(endpoint, json={"sync_postgis": False})
    assert rebuild_res.status_code == 200
    assert rebuild_res.json()["ok"] is True
    assert rebuild_res.json()["region_id"] == "luoyang_luolong"
    new_region = json.loads(manifest_path.read_bytes())["regions"]["luoyang_luolong"]
    assert new_region["asset_version"] != old_region["asset_version"]
    assert new_region["assets"]["stations"] != old_region["assets"]["stations"]
    assert demand.get_scenario_demand_snapshot("weekday_morning", "luoyang_luolong") is not before


