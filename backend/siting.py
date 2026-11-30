"""新增选址最大覆盖贪心算法纯计算模块（L3 / L4 教学与业务核心）。

分层设计原因：
- 本文件不导入 FastAPI，只处理纯 Python 数据，便于手算核对、独立单测与离线批算复用。

核心业务口径：
1. 贪心是近似求解，不保证全局最优；一旦所有剩余候选都没有正增益或候选耗尽就提前停止，
   绝不为凑满 max_stations 强行选择无贡献点位。
2. 既有站已覆盖的网格与前几轮新覆盖的网格统一放入集合去重，绝不把重复覆盖计入新增覆盖。
3. 边际增益相同时采用确定性并列规则：优先新增覆盖网格数多者，再按 candidate_id 升序，
   保证相同输入在任何环境下复算结果完全一致。
4. 需求为 None 的网格单独列在 missing_demand_grid_ids，不进入分母；分母为 0 时覆盖率返回 None。
"""
from dataclasses import dataclass


@dataclass(frozen=True)
class SitingGridInput:
    """选址模型中的单个需求网格及其既有覆盖基线。"""

    # 网格编号
    grid_id: str
    # 网格需求指数；None 表示需求缺失
    demand: float | None
    # 既有充电站到该网格的最短道路耗时（分钟）；None 表示既有站不可达
    baseline_travel_minutes: float | None


@dataclass(frozen=True)
class SitingCandidateInput:
    """单个候选建站点及其到各网格的道路耗时字典。"""

    # 候选点编号（如 C1、A）
    candidate_id: str
    # 映射：网格编号 -> 该候选点到该网格的耗时（分钟）；None 或缺键表示不可达
    travel_minutes_by_grid: dict[str, float | None]


def solve_greedy_max_coverage(
    grids: list[SitingGridInput],
    candidates: list[SitingCandidateInput],
    max_stations: int = 5,
    threshold_minutes: float = 10.0,
) -> dict:
    """逐轮挑选边际新增覆盖需求最大的候选点，输出前后覆盖对比与每轮贡献明细。"""
    # 独立调用纯函数时的基础参数保护
    if threshold_minutes <= 0:
        raise ValueError("车程阈值 threshold_minutes 必须大于 0")
    if max_stations <= 0:
        raise ValueError("最多新增站数 max_stations 必须大于 0")

    # 第一步：整理有效网格需求表，并标记既有充电站本来就已经覆盖到的网格集合（基线）
    valid_demand_by_grid: dict[str, float] = {}
    missing_demand_grid_ids: list[str] = []
    # covered_grid_ids 用来持续维护“当前已被覆盖的网格并集”，保证后续轮次绝不重复记功
    covered_grid_ids: set[str] = set()

    for grid in grids:
        # 需求缺失的网格不进分母，单独列明
        if grid.demand is None:
            missing_demand_grid_ids.append(grid.grid_id)
            continue
        if grid.demand < 0:
            raise ValueError(f"网格 {grid.grid_id} 的需求值不能为负数")
        if grid.baseline_travel_minutes is not None and grid.baseline_travel_minutes < 0:
            raise ValueError(f"网格 {grid.grid_id} 的基线耗时不能为负数")

        valid_demand_by_grid[grid.grid_id] = grid.demand
        # 既有站已在阈值内覆盖的网格先放进并集，后续新站点再覆盖到它们不算“新增覆盖”
        if (
            grid.baseline_travel_minutes is not None
            and grid.baseline_travel_minutes <= threshold_minutes
        ):
            covered_grid_ids.add(grid.grid_id)

    # 计算建站前的基线总需求、基线已覆盖需求与基线覆盖率
    total_valid_demand = sum(valid_demand_by_grid.values())
    baseline_covered_demand = sum(valid_demand_by_grid[gid] for gid in covered_grid_ids)
    baseline_coverage_rate = (
        round(baseline_covered_demand / total_valid_demand, 6)
        if total_valid_demand > 0
        else None
    )

    # 第二步：预处理每个候选点在阈值内能够覆盖到的有效网格集合，避免每轮重复遍历耗时字典
    candidate_cover_sets: dict[str, set[str]] = {}
    for cand in candidates:
        coverable: set[str] = set()
        for grid_id, minutes in cand.travel_minutes_by_grid.items():
            # 忽略不在有效网格表里或不可达的记录
            if grid_id not in valid_demand_by_grid:
                continue
            if minutes is None:
                continue
            if minutes < 0:
                raise ValueError(f"候选点 {cand.candidate_id} 到网格 {grid_id} 的耗时不能为负数")
            if minutes <= threshold_minutes:
                coverable.add(grid_id)
        candidate_cover_sets[cand.candidate_id] = coverable

    # 第三步：按预算逐轮贪心选点，最多执行 max_stations 轮
    remaining_candidate_ids = [cand.candidate_id for cand in candidates]
    selected_candidate_ids: list[str] = []
    rounds: list[dict] = []
    current_covered_demand = baseline_covered_demand
    # 默认停止原因为“达到预算上限”；若中途因无候选或零增益退出则改写此值
    stop_reason = "budget_reached"

    for round_index in range(1, max_stations + 1):
        # 提前停止条件 A：候选点已经全部选完
        if not remaining_candidate_ids:
            stop_reason = "no_candidates_left"
            break

        # 统计本轮所有剩余候选点的边际新增覆盖需求（严格扣除已覆盖集合）
        round_scores: list[dict] = []
        # best_choice 保存当前最优候选：(边际增益, 新增网格数, 候选ID, 新增网格列表)
        best_choice: tuple[float, int, str, list[str]] | None = None

        for cid in remaining_candidate_ids:
            # 用集合差集一次性扣除“既有站已覆盖 + 前几轮已覆盖”的网格，实现并集去重
            newly_covered_ids = sorted(candidate_cover_sets[cid] - covered_grid_ids)
            marginal_gain = sum(valid_demand_by_grid[gid] for gid in newly_covered_ids)
            round_scores.append(
                {
                    "candidate_id": cid,
                    "marginal_gain": round(marginal_gain, 4),
                    "newly_covered_grid_ids": newly_covered_ids,
                }
            )

            # 确定性并列比较：边际增益大优先 -> 新增覆盖格数多优先 -> candidate_id 字典序小优先
            if best_choice is None:
                best_choice = (marginal_gain, len(newly_covered_ids), cid, newly_covered_ids)
            else:
                best_gain, best_count, best_id, _ = best_choice
                is_better = (
                    marginal_gain > best_gain
                    or (marginal_gain == best_gain and len(newly_covered_ids) > best_count)
                    or (
                        marginal_gain == best_gain
                        and len(newly_covered_ids) == best_count
                        and cid < best_id
                    )
                )
                if is_better:
                    best_choice = (marginal_gain, len(newly_covered_ids), cid, newly_covered_ids)

        # 提前停止条件 B：即使还有预算，但所有剩余候选的新增覆盖都 <= 0，不为了凑数硬选
        if best_choice is None or best_choice[0] <= 0:
            stop_reason = "no_positive_gain"
            break

        # 锁定本轮胜出候选：把新覆盖网格并入全局已覆盖集合，并更新累计覆盖量
        chosen_gain, _, chosen_id, chosen_new_grids = best_choice
        covered_grid_ids.update(chosen_new_grids)
        current_covered_demand += chosen_gain
        selected_candidate_ids.append(chosen_id)
        remaining_candidate_ids.remove(chosen_id)

        cumulative_rate = (
            round(current_covered_demand / total_valid_demand, 6)
            if total_valid_demand > 0
            else None
        )
        # 记录本轮完整明细（含全部候选得分），便于复核“为什么下一轮其他候选得分变小了”
        rounds.append(
            {
                "round": round_index,
                "selected_candidate_id": chosen_id,
                "marginal_gain": round(chosen_gain, 4),
                "newly_covered_grid_ids": chosen_new_grids,
                "cumulative_covered_demand": round(current_covered_demand, 4),
                "cumulative_coverage_rate": cumulative_rate,
                "remaining_uncovered_demand": round(total_valid_demand - current_covered_demand, 4),
                "candidate_scores": round_scores,
            }
        )

    # 第四步：汇总建站前后的同口径对比指标与最终剩余缺口
    final_coverage_rate = (
        round(current_covered_demand / total_valid_demand, 6)
        if total_valid_demand > 0
        else None
    )
    added_covered_demand = current_covered_demand - baseline_covered_demand
    remaining_uncovered_grid_ids = sorted(set(valid_demand_by_grid.keys()) - covered_grid_ids)

    return {
        "method": "greedy_max_coverage_approx",
        "threshold_minutes": threshold_minutes,
        "max_stations": max_stations,
        "total_valid_demand": round(total_valid_demand, 4),
        "baseline_covered_demand": round(baseline_covered_demand, 4),
        "baseline_coverage_rate": baseline_coverage_rate,
        "final_covered_demand": round(current_covered_demand, 4),
        "final_coverage_rate": final_coverage_rate,
        "added_covered_demand": round(added_covered_demand, 4),
        "remaining_uncovered_demand": round(total_valid_demand - current_covered_demand, 4),
        "selected_candidate_ids": selected_candidate_ids,
        "stop_reason": stop_reason,
        "rounds": rounds,
        "remaining_uncovered_grid_ids": remaining_uncovered_grid_ids,
        "missing_demand_grid_ids": missing_demand_grid_ids,
    }
