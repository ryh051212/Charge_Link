"""前后端使用同一份输入，逐情景核对 S04 参数、分解、热力与排名。"""
import json
from pathlib import Path
import subprocess

import pytest

from backend.planning import demand


BOUNDARY = {"type": "Polygon", "coordinates": [[
    [113.8, 34], [113.84, 34], [113.84, 34.05], [113.8, 34.05], [113.8, 34],
]]}
POIS = {"type": "FeatureCollection", "features": [
    {
        "type": "Feature", "properties": {"category": category},
        "geometry": {"type": "Point", "coordinates": coords},
    }
    for i, category in enumerate(demand.CATEGORY_IDS)
    for coords in [[113.82, 34.03]] * (i + 1) + [[113.81, 34.01]]
]}


def test_s04_matches_js_all_scenarios():
    script = """
      import fs from 'node:fs'
      import { generateWeiduHexGrid } from './frontend/src/features/map/models/hexGrid.js'
      import * as model from './frontend/src/features/map/models/gridDemand.js'
      const { boundary, pois, ev } = JSON.parse(fs.readFileSync(0, 'utf8'))
      const spatial = model.spatialIndexPointsToHexGrid(generateWeiduHexGrid(boundary, 500), pois, null)
      const scenarios = {}
      const curvePeriodTotals = {}
      const radarPeriodTotals = {}
      const curveCatTotals = {}
      for (const day of Object.keys(model.DAY_TYPE_LABELS)) {
        const curve = model.getDistrictHourlyDemandCurve(day, { evTotalVehicles: ev })
        const radar = model.getDistrictChargingDemandRadarData(day, { evTotalVehicles: ev })
        for (const period of Object.keys(model.TIME_PERIOD_LABELS)) {
          const key = `${day}_${period}`
          const snapshot = model.buildGridDemandSnapshot(spatial, day, period, { evTotalVehicles: ev })
          scenarios[key] = [...snapshot.detailsByGridId.values()].map(d => [
            d.gridId, d.estimatedChargingVehicles, d.demandIndex, d.demandRank,
            d.demandDecomposition.map(c => [c.id, c.vehicles, c.sharePercent]),
          ])
          const periodHours = curve.hours.filter(h => h.periodId === period)
          curvePeriodTotals[key] = periodHours.reduce((sum, h) => sum + h.totalVehicles, 0)
          const radarSeries = radar.series.find(s => s.id === period)
          radarPeriodTotals[key] = radarSeries ? radarSeries.totalHundreds * radar.unitScale : null
          curveCatTotals[key] = {}
          for (const h of periodHours) {
            for (const layer of h.layers) {
              curveCatTotals[key][layer.categoryId] = (curveCatTotals[key][layer.categoryId] || 0) + layer.vehicles
            }
          }
        }
      }
      console.log(JSON.stringify({
        defaultEv: model.DEFAULT_EV_TOTAL_VEHICLES,
        ownerScale: model.PERIOD_EV_OWNER_SCALE,
        hourlyShare: model.HOURLY_CHARGING_SHARE,
        params: model.PERIOD_CHARGING_DEMAND_VEHICLES,
        scenarios,
        curvePeriodTotals,
        radarPeriodTotals,
        curveCatTotals,
      }))
    """
    ev = demand.DEFAULT_EV_TOTAL_VEHICLES * 1.75
    output = subprocess.run(
        ["node", "--input-type=module", "-e", script], cwd=Path(__file__).resolve().parents[2],
        input=json.dumps({"boundary": BOUNDARY, "pois": POIS, "ev": ev}),
        text=True, capture_output=True, check=True, timeout=30,
    )
    expected = json.loads(output.stdout)
    assert expected["defaultEv"] == demand.DEFAULT_EV_TOTAL_VEHICLES
    assert expected["params"] == demand.PERIOD_CHARGING_DEMAND_VEHICLES
    assert expected["ownerScale"] == demand.PERIOD_EV_OWNER_SCALE
    assert set(expected["hourlyShare"].keys()) == set(demand.CATEGORY_IDS)
    for cat, by_day in expected["hourlyShare"].items():
        assert set(by_day.keys()) == set(demand.DAY_TYPES)
        for day, weights in by_day.items():
            assert len(weights) == 24
            assert all(w >= 0 for w in weights)
            assert sum(weights) == pytest.approx(1.0, abs=1e-4)

    assert len(expected["scenarios"]) == 8
    for scenario, entries in expected["scenarios"].items():
        day, period = demand.parse_scenario_key(scenario)
        snapshot = demand.build_grid_demand_snapshot(
            BOUNDARY, POIS, day_type=day, time_period=period, ev_total_vehicles=ev,
        )
        grids = snapshot["details_by_grid_id"]
        assert len(entries) == len(grids) > 0
        total = sum(row[day][period] for row in expected["params"].values()) * 1.75
        backend_sum = sum(g["estimated_charging_vehicles"] for g in grids.values())
        assert backend_sum == pytest.approx(total)
        # 跨端守恒：后端全区 ΣD_i 与前端 24h 曲线/雷达图同期总量误差 < 0.1 辆
        assert abs(backend_sum - expected["curvePeriodTotals"][scenario]) < 0.1
        assert expected["radarPeriodTotals"][scenario] is not None
        assert abs(backend_sum - expected["radarPeriodTotals"][scenario]) < 0.1
        for gid, vehicles, score, rank, parts in entries:
            grid = grids[gid]
            assert grid["estimated_charging_vehicles"] == pytest.approx(vehicles)
            assert grid["demand_index"] == pytest.approx(score)
            assert grid["demand_rank"] == rank
            assert len(parts) == len(grid["demand_decomposition"]) == 5
            for (category, value, share), item in zip(parts, grid["demand_decomposition"]):
                assert item["id"] == category
                assert item["vehicles"] == pytest.approx(value)
                assert item["share_percent"] == pytest.approx(share)

    # 关键点趋势一致性：购物工作日凌晨 / 工作工作日上午 / 居住工作日夜间
    for cat, day, period in (
        ("commercial", "weekday", "early_morning"),
        ("work", "weekday", "morning"),
        ("residential", "weekday", "night"),
    ):
        key = f"{day}_{period}"
        snap = demand.build_grid_demand_snapshot(
            BOUNDARY, POIS, day_type=day, time_period=period, ev_total_vehicles=ev,
        )
        cat_sum = sum(
            next(c["vehicles"] for c in g["demand_decomposition"] if c["id"] == cat)
            for g in snap["details_by_grid_id"].values()
        )
        assert cat_sum > 0
        assert abs(cat_sum - expected["curveCatTotals"][key][cat]) < 0.1

    # 居住工作日夜间 vs 下午比例须严格对应 PERIOD_CHARGING_DEMAND_VEHICLES（不再出现 A×START_PCT 放大）
    res_wd = demand.PERIOD_CHARGING_DEMAND_VEHICLES["residential"]["weekday"]
    snap_aft = demand.build_grid_demand_snapshot(
        BOUNDARY, POIS, day_type="weekday", time_period="afternoon", ev_total_vehicles=ev,
    )
    snap_nit = demand.build_grid_demand_snapshot(
        BOUNDARY, POIS, day_type="weekday", time_period="night", ev_total_vehicles=ev,
    )
    res_aft = sum(next(c["vehicles"] for c in g["demand_decomposition"] if c["id"] == "residential") for g in snap_aft["details_by_grid_id"].values())
    res_nit = sum(next(c["vehicles"] for c in g["demand_decomposition"] if c["id"] == "residential") for g in snap_nit["details_by_grid_id"].values())
    assert res_nit / res_aft == pytest.approx(res_wd["night"] / res_wd["afternoon"], rel=1e-4)


def test_lookup_reuses_requested_scenario_buckets(monkeypatch):
    snapshot = demand.build_grid_demand_snapshot(BOUNDARY, POIS, day_type="weekend", time_period="night")
    grid = next(g for g in snapshot["details_by_grid_id"].values() if g["poi_count"])

    def get_snapshot(scenario, region):
        assert (scenario, region) == ("weekend_night", "demo")
        return snapshot

    monkeypatch.setattr(demand, "get_scenario_demand_snapshot", get_snapshot)
    monkeypatch.setattr(demand, "_build_grid_spatial_buckets", lambda _: pytest.fail("查询不应重建空间桶"))
    assert demand.find_grid_containing_point(grid["lng"], grid["lat"], "weekend_night", "demo") == grid["grid_id"]
    for lng in (0, None, float("nan"), float("inf")):
        assert demand.find_grid_containing_point(lng, grid["lat"], "weekend_night", "demo") is None
    assert "spatial_buckets" not in json.dumps(snapshot)


def test_missing_pois_are_not_known_zero():
    missing = demand.build_grid_demand_snapshot(BOUNDARY, None)
    assert not missing["ok"] and not missing["details_by_grid_id"]
    empty = demand.build_grid_demand_snapshot(BOUNDARY, {"type": "FeatureCollection", "features": []})
    assert empty["ok"] and empty["global_peak"] == 0
    for grid in empty["details_by_grid_id"].values():
        assert grid["estimated_charging_vehicles"] == grid["demand_index"] == 0
        assert grid["demand_rank"] == 1
