"""需求覆盖率纯计算模块（S4 教学与业务核心）。

分层设计原因：
- 本文件完全不导入 FastAPI，只接收普通 Python 数据、返回普通字典；
- 这样公式逻辑不绑死在 Web 接口上，命令行脚本、单元测试都能直接复用。

核心业务口径：
1. 到站耗时 <= threshold_minutes 判定为“该代表点已覆盖”；
2. travel_minutes 为 None 表示道路不可达：属于未覆盖，但它的有效需求仍留在分母中；
3. demand 为 None 表示需求缺失：不进入分母，单列在 missing_demand_grid_ids，不偷偷填成 0；
4. 有效需求分母为 0 时，coverage_rate 返回 None（不适用），避免除以 0 或输出误导性百分比。
"""
from dataclasses import dataclass
import math


@dataclass(frozen=True)
class GridCoverageInput:
    """单个网格的覆盖率计算输入（frozen=True 表示只读不可变，防止计算中途被意外篡改）。"""

    # 网格唯一编号（如 G1、H150）
    grid_id: str
    # 网格充电需求指数；None 代表数据缺失，0 代表已知零需求
    demand: float | None
    # 网格代表点到最近可用充电站的道路耗时（分钟）；None 代表道路不可达
    travel_minutes: float | None


def calculate_demand_coverage(
    grids: list[GridCoverageInput],
    threshold_minutes: float = 10.0,
) -> dict:
    """按给定车程阈值计算加权需求覆盖率与未覆盖缺口明细。"""
    # 即使外部直接调用纯函数（不经过 FastAPI Pydantic 校验），也要守住阈值必须为正有限数的底线
    if not math.isfinite(threshold_minutes) or threshold_minutes <= 0:
        raise ValueError("车程阈值 threshold_minutes 必须为正有限数值")

    # 累计三项核心需求指标：有效总分母、已覆盖分子、未覆盖缺口
    total_valid_demand = 0.0
    covered_demand = 0.0
    uncovered_demand = 0.0

    # 分组记录各类网格 ID，便于前端高亮或人工复核
    covered_grid_ids: list[str] = []
    uncovered_grid_ids: list[str] = []
    unreachable_grid_ids: list[str] = []
    missing_demand_grid_ids: list[str] = []

    for item in grids:
        # 情况 1：需求本身缺失 -> 不参与分母计算，单独登记，避免静默丢弃或误当 0 处理
        if item.demand is None:
            missing_demand_grid_ids.append(item.grid_id)
            continue

        # 兜底校验：需求和道路耗时都必须为非负有限数值
        if not math.isfinite(item.demand) or item.demand < 0:
            raise ValueError(f"网格 {item.grid_id} 的需求值必须为非负有限数值")
        if item.travel_minutes is not None and (
            not math.isfinite(item.travel_minutes) or item.travel_minutes < 0
        ):
            raise ValueError(f"网格 {item.grid_id} 的到站时间必须为非负有限数值")

        # 只要需求有效（包括已知为 0），就计入有效总需求分母
        total_valid_demand += item.demand

        # 情况 2：道路不可达 -> 计入未覆盖缺口，同时记入不可达清单
        if item.travel_minutes is None:
            uncovered_demand += item.demand
            uncovered_grid_ids.append(item.grid_id)
            unreachable_grid_ids.append(item.grid_id)
            continue

        # 情况 3：道路可达 -> 按是否超过车程阈值归入已覆盖或未覆盖
        if item.travel_minutes <= threshold_minutes:
            covered_demand += item.demand
            covered_grid_ids.append(item.grid_id)
        else:
            uncovered_demand += item.demand
            uncovered_grid_ids.append(item.grid_id)

    # 零需求分母保护：有效总需求为 0 时返回 None（JSON 中的 null），不输出误导性的 0% 或 100%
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
