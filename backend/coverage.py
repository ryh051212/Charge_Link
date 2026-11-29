"""需求覆盖率纯计算模块（S4 教学与业务核心）。

设计原则：
- 本文件完全不导入 FastAPI，只接收普通 Python 数据、返回普通字典，方便手算核对与单独单测。
- 严格遵守口径：
  1. travel_minutes <= threshold_minutes 视为该代表点被覆盖；travel_minutes 为 None 表示道路不可达（未覆盖，但仍计入有效分母）。
  2. demand 为 None 表示需求缺失，不计入有效分母，单独列在 missing_demand_grid_ids 中，不悄悄丢弃也不填成 0。
  3. 有效需求总和为 0 时，coverage_rate 返回 None（不适用），不输出误导性百分比。
"""
from dataclasses import dataclass


@dataclass(frozen=True)
class GridCoverageInput:
    """单个网格的覆盖率计算输入。"""

    grid_id: str
    demand: float | None
    travel_minutes: float | None


def calculate_demand_coverage(
    grids: list[GridCoverageInput],
    threshold_minutes: float = 10.0,
) -> dict:
    """按给定车程阈值计算加权需求覆盖率与缺口明细。"""
    if threshold_minutes <= 0:
        raise ValueError("车程阈值 threshold_minutes 必须大于 0")

    total_valid_demand = 0.0
    covered_demand = 0.0
    uncovered_demand = 0.0

    covered_grid_ids: list[str] = []
    uncovered_grid_ids: list[str] = []
    unreachable_grid_ids: list[str] = []
    missing_demand_grid_ids: list[str] = []

    for item in grids:
        if item.demand is None:
            missing_demand_grid_ids.append(item.grid_id)
            continue

        if item.demand < 0:
            raise ValueError(f"网格 {item.grid_id} 的需求值不能为负数")
        if item.travel_minutes is not None and item.travel_minutes < 0:
            raise ValueError(f"网格 {item.grid_id} 的到站时间不能为负数")

        total_valid_demand += item.demand

        if item.travel_minutes is None:
            uncovered_demand += item.demand
            uncovered_grid_ids.append(item.grid_id)
            unreachable_grid_ids.append(item.grid_id)
            continue

        if item.travel_minutes <= threshold_minutes:
            covered_demand += item.demand
            covered_grid_ids.append(item.grid_id)
        else:
            uncovered_demand += item.demand
            uncovered_grid_ids.append(item.grid_id)

    # 分母为 0 时返回 None（不适用），避免除以 0 或输出误导性 0% / 100%
    coverage_rate = (
        round(covered_demand / total_valid_demand, 6)
        if total_valid_demand > 0
        else None
    )

    return {
        "threshold_minutes": threshold_minutes,
        "total_valid_demand": round(total_valid_demand, 4),
        "covered_demand": round(covered_demand, 4),
        "uncovered_demand": round(uncovered_demand, 4),
        "coverage_rate": coverage_rate,
        "covered_grid_ids": covered_grid_ids,
        "uncovered_grid_ids": uncovered_grid_ids,
        "unreachable_grid_ids": unreachable_grid_ids,
        "missing_demand_grid_ids": missing_demand_grid_ids,
    }
