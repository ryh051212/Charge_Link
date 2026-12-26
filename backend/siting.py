"""新增选址最大覆盖贪心算法纯计算模块（L3 / L4 教学与业务核心）。

分层设计原因：
- 本文件不导入 FastAPI，只处理纯 Python 数据，便于手算核对、独立单测与离线批算复用。

核心业务口径：
1. 贪心是近似求解，不保证全局最优；一旦所有剩余候选都没有正增益或候选耗尽就提前停止，
   绝不为凑满 max_stations 强行选择无贡献点位。
2. 潜在需求固定。阈值内既有站取最大长期可靠度托底，新站只补剩余缺口，重复覆盖不再计分。
3. 边际增益相同时采用确定性并列规则：优先新增覆盖网格数多者，再按 candidate_id 升序，
   保证相同输入在任何环境下复算结果完全一致。
4. 需求为 None 的网格单独列在 missing_demand_grid_ids，不进入分母；分母为 0 时覆盖率返回 None。
"""
from dataclasses import dataclass, field
import math
import time


@dataclass(frozen=True)
class SitingGridInput:
    """选址模型中的单个需求网格及其既有覆盖基线。"""

    # 网格编号
    grid_id: str
    # 网格估算充电需求（辆/时段）；None 表示需求缺失
    demand: float | None
    # 既有充电站到该网格的最短道路耗时（分钟）；None 表示既有站不可达
    baseline_travel_minutes: float | None
    # 仅列阈值内的既有站，未达长期折减门槛的站取 1，缺省保留几何覆盖口径。
    reachable_reliability_by_station: dict[str, float] = field(default_factory=dict)
    # 可选（capacity_gap 模式）：E2SFCA 既有保障率 Sat_i ∈ [0, 1]；None 表示未提供或缺失
    baseline_satisfaction: float | None = None
    # 可选（capacity_gap 模式）：是否 10 分钟无可达在服站（纯盲区）
    is_blind: bool | None = None
    # 可选（capacity_gap 双通道匹配）：快充 DC / 慢充 AC 独立缺口与通道盲区标记（辆/时段）
    dc_gap: float | None = None
    ac_gap: float | None = None
    dc_is_blind: bool | None = None
    ac_is_blind: bool | None = None


@dataclass(frozen=True)
class SitingCandidateInput:
    """单个候选建站点及其到各网格的道路耗时与工程约束属性。"""

    # 候选点编号（如 C1、A）
    candidate_id: str
    # 映射：网格编号 -> 该候选点到该网格的耗时（分钟）；None 或缺键表示不可达
    travel_minutes_by_grid: dict[str, float | None]
    # 可选：单站估算建设投资（万元），用于预算总额约束
    capex_wan: float | None = None
    # 可选：单站需占用的配变负荷（kVA），用于配变容量约束
    transformer_load_kva: float | None = None
    # 可选：接入台区/站点可用配变容量上限（kVA）
    transformer_capacity_kva: float | None = None
    # 可选：单站估算高峰平均排队时长（分钟）
    estimated_queue_minutes: float | None = None
    # 可选（capacity_gap 模式）：拟建单站有效服务能力 S_c（辆/时段）；None 表示容量待核（字段显式传入时）或未启用有限容量（字段省略时）
    service_capacity_vehicles: float | None = None
    # 可选（capacity_gap 双通道匹配）：拟建单站快充 DC / 慢充 AC 有效服务能力（辆/时段）
    dc_service_capacity_vehicles: float | None = None
    ac_service_capacity_vehicles: float | None = None
    # 标记调用方是否显式声明了容量字段（用于区分「全员省略容量字段的兼容模式」与「全员容量缺失 None 的有限容量模式」）
    capacity_field_provided: bool = False


@dataclass(frozen=True)
class SitingConstraints:
    """新增选址求解器的工程硬约束配置（任一项为 None 表示不限制）。"""

    # 建设预算总额上限（万元）
    max_budget_wan: float | None = None
    # 全方案新增配变总负荷上限（kVA）
    max_total_transformer_kva: float | None = None
    # 单站可接受高峰排队时长上限（分钟）
    max_queue_minutes: float | None = None


def _validate_optional_non_negative(value: float | None, label: str) -> float | None:
    if value is None:
        return None
    if not math.isfinite(value) or value < 0:
        raise ValueError(f"{label} 必须为非负有限数值")
    return float(value)


def _e2sfca_decay_weight(minutes: float, threshold_minutes: float) -> float:
    """E2SFCA 三档距离衰减权重（0–30%: 1.00 / 30–60%: 0.70 / 60–100%: 0.35 / >100%: 0）。"""
    if not math.isfinite(minutes) or minutes < 0 or minutes > threshold_minutes + 1e-9:
        return 0.0
    ratio = minutes / threshold_minutes
    if ratio <= 0.3 + 1e-9:
        return 1.0
    if ratio <= 0.6 + 1e-9:
        return 0.7
    return 0.35


def _prepare_siting_inputs(
    grids: list[SitingGridInput],
    candidates: list[SitingCandidateInput],
    max_stations: int,
    threshold_minutes: float,
    constraints: SitingConstraints | None = None,
    mode: str = "geometry_reliability",
) -> dict:
    """校验选址输入，构建基线覆盖集合、位掩码与约束配置。"""
    if mode not in ("geometry_reliability", "capacity_gap"):
        raise ValueError(f"不支持的选址缺口口径 mode：{mode}")
    if not math.isfinite(threshold_minutes) or threshold_minutes <= 0:
        raise ValueError("车程阈值 threshold_minutes 必须为正有限数值")
    if max_stations <= 0:
        raise ValueError("最多新增站数 max_stations 必须大于 0")

    safe_constraints = constraints or SitingConstraints()
    _validate_optional_non_negative(safe_constraints.max_budget_wan, "预算上限 max_budget_wan")
    _validate_optional_non_negative(safe_constraints.max_total_transformer_kva, "配变总容量上限 max_total_transformer_kva")
    _validate_optional_non_negative(safe_constraints.max_queue_minutes, "排队上限 max_queue_minutes")

    gap_by_grid: dict[str, float] = {}
    dc_gap_by_grid: dict[str, float] = {}
    ac_gap_by_grid: dict[str, float] = {}
    has_grid_channel_gaps = False
    blind_grid_ids: set[str] = set()
    dc_blind_grid_ids: set[str] = set()
    ac_blind_grid_ids: set[str] = set()
    blind_share_by_grid: dict[str, float] = {}
    total_valid_demand = 0.0
    baseline_covered_demand = 0.0
    missing_demand_grid_ids: list[str] = []
    seen_grid_ids: set[str] = set()

    for grid in grids:
        if grid.grid_id in seen_grid_ids:
            raise ValueError(f"网格编号重复：{grid.grid_id}")
        seen_grid_ids.add(grid.grid_id)
        if grid.demand is None:
            missing_demand_grid_ids.append(grid.grid_id)
            continue
        if not math.isfinite(grid.demand) or grid.demand < 0:
            raise ValueError(f"网格 {grid.grid_id} 的需求值必须为非负有限数值")
        if grid.baseline_travel_minutes is not None and (
            not math.isfinite(grid.baseline_travel_minutes) or grid.baseline_travel_minutes < 0
        ):
            raise ValueError(f"网格 {grid.grid_id} 的基线耗时必须为非负有限数值")
        if grid.baseline_satisfaction is not None and (
            isinstance(grid.baseline_satisfaction, bool)
            or not isinstance(grid.baseline_satisfaction, (int, float))
            or not math.isfinite(grid.baseline_satisfaction)
            or not 0.0 <= grid.baseline_satisfaction <= 1.0
        ):
            raise ValueError(f"网格 {grid.grid_id} 的保障率 baseline_satisfaction 必须在 0 到 1 之间")
        dc_gap_val = _validate_optional_non_negative(grid.dc_gap, f"网格 {grid.grid_id} 快充缺口 dc_gap")
        ac_gap_val = _validate_optional_non_negative(grid.ac_gap, f"网格 {grid.grid_id} 慢充缺口 ac_gap")
        if dc_gap_val is not None or ac_gap_val is not None:
            has_grid_channel_gaps = True

        factors = grid.reachable_reliability_by_station.values()
        for factor in factors:
            if isinstance(factor, bool) or not isinstance(factor, (int, float)) or not 0.2 <= factor <= 1:
                raise ValueError(f"网格 {grid.grid_id} 的长期可靠度必须在 0.2 到 1 之间")

        total_valid_demand += grid.demand

        if mode == "capacity_gap" and (
            grid.baseline_satisfaction is not None or dc_gap_val is not None or ac_gap_val is not None
        ):
            has_explicit_channel_gaps = dc_gap_val is not None and ac_gap_val is not None
            raw_dc = float(dc_gap_val or 0.0)
            raw_ac = float(ac_gap_val or 0.0)
            raw_sum = raw_dc + raw_ac
            if grid.baseline_satisfaction is not None:
                sat = float(grid.baseline_satisfaction)
                sat_gap = grid.demand * (1.0 - sat)
                # 严禁把更小的显式单通道缺口（如 dc_gap=20, ac_gap=0）反向放大到总需求缺口
                if has_explicit_channel_gaps and raw_sum < sat_gap - 1e-4:
                    gap = min(grid.demand, raw_sum)
                    sat = (1.0 - gap / grid.demand) if grid.demand > 1e-9 else 1.0
                else:
                    gap = sat_gap
            else:
                gap = min(grid.demand, raw_sum)
                sat = (1.0 - gap / grid.demand) if grid.demand > 1e-9 else 1.0
            is_blind = (
                bool(grid.is_blind)
                if grid.is_blind is not None
                else (
                    sat <= 1e-9
                    and (
                        grid.baseline_travel_minutes is None
                        or grid.baseline_travel_minutes > threshold_minutes
                    )
                )
            )
            dc_is_blind = bool(grid.dc_is_blind) if grid.dc_is_blind is not None else is_blind
            ac_is_blind = bool(grid.ac_is_blind) if grid.ac_is_blind is not None else is_blind
            if is_blind:
                blind_grid_ids.add(grid.grid_id)
            if dc_is_blind:
                dc_blind_grid_ids.add(grid.grid_id)
            if ac_is_blind:
                ac_blind_grid_ids.add(grid.grid_id)
            baseline_covered_demand += grid.demand * sat
            if gap > 1e-9 or is_blind:
                gap_by_grid[grid.grid_id] = gap
            if dc_gap_val is not None or ac_gap_val is not None:
                if raw_sum > 1e-9 and raw_sum > gap + 1e-4 and gap > 1e-9:
                    scale = gap / raw_sum
                    dc_gap_by_grid[grid.grid_id] = raw_dc * scale
                    ac_gap_by_grid[grid.grid_id] = raw_ac * scale
                else:
                    dc_gap_by_grid[grid.grid_id] = raw_dc
                    ac_gap_by_grid[grid.grid_id] = raw_ac
                eff_dc = dc_gap_by_grid[grid.grid_id]
                eff_ac = ac_gap_by_grid[grid.grid_id]
                eff_sum = eff_dc + eff_ac
                if eff_sum > 1e-9:
                    blind_part = (eff_dc if dc_is_blind else 0.0) + (eff_ac if ac_is_blind else 0.0)
                    blind_share_by_grid[grid.grid_id] = max(0.0, min(1.0, blind_part / eff_sum))
                else:
                    blind_share_by_grid[grid.grid_id] = 1.0 if is_blind else 0.0
            else:
                blind_share_by_grid[grid.grid_id] = 1.0 if is_blind else 0.0
            continue

        if grid.baseline_travel_minutes is None or grid.baseline_travel_minutes > threshold_minutes:
            blind_grid_ids.add(grid.grid_id)
            gap_by_grid[grid.grid_id] = grid.demand
            continue

        # L01 的路网可达判定优先。已覆盖但缺少可靠度数据时，不凭空制造替代收益。
        best_factor = max(factors, default=1.0)
        baseline_covered_demand += grid.demand * best_factor
        if best_factor < 1 and grid.demand > 0:
            gap_by_grid[grid.grid_id] = grid.demand * (1 - best_factor)

    baseline_coverage_rate = (
        round(baseline_covered_demand / total_valid_demand, 6)
        if total_valid_demand > 0
        else None
    )

    # 纯盲区和能力/可靠性缺口共用位索引，确保两种求解器按同一缺口求并集。
    uncovered_grid_list = sorted(gap_by_grid)
    bit_by_grid = {gid: idx for idx, gid in enumerate(uncovered_grid_list)}

    candidate_cover_sets: dict[str, set[str]] = {}
    candidate_masks: dict[str, int] = {}
    candidate_by_id: dict[str, SitingCandidateInput] = {}
    has_bounded_capacity = False
    has_candidate_channel_caps = False

    for cand in candidates:
        if cand.candidate_id in candidate_cover_sets:
            raise ValueError(f"候选点编号重复：{cand.candidate_id}")
        _validate_optional_non_negative(cand.capex_wan, f"候选点 {cand.candidate_id} 投资 capex_wan")
        _validate_optional_non_negative(cand.transformer_load_kva, f"候选点 {cand.candidate_id} 配变负荷")
        _validate_optional_non_negative(cand.transformer_capacity_kva, f"候选点 {cand.candidate_id} 配变上限")
        _validate_optional_non_negative(cand.estimated_queue_minutes, f"候选点 {cand.candidate_id} 排队时长")
        cap_val = _validate_optional_non_negative(
            cand.service_capacity_vehicles, f"候选点 {cand.candidate_id} 服务能力 service_capacity_vehicles"
        )
        dc_cap_val = _validate_optional_non_negative(
            cand.dc_service_capacity_vehicles, f"候选点 {cand.candidate_id} 快充能力 dc_service_capacity_vehicles"
        )
        ac_cap_val = _validate_optional_non_negative(
            cand.ac_service_capacity_vehicles, f"候选点 {cand.candidate_id} 慢充能力 ac_service_capacity_vehicles"
        )
        if cap_val is not None or dc_cap_val is not None or ac_cap_val is not None or cand.capacity_field_provided:
            has_bounded_capacity = True
        if dc_cap_val is not None or ac_cap_val is not None:
            has_candidate_channel_caps = True

        coverable: set[str] = set()
        mask = 0
        for grid_id, minutes in cand.travel_minutes_by_grid.items():
            if minutes is None:
                continue
            if not math.isfinite(minutes) or minutes < 0:
                raise ValueError(f"候选点 {cand.candidate_id} 到网格 {grid_id} 的耗时必须为非负有限数值")
            if minutes <= threshold_minutes and grid_id in bit_by_grid:
                coverable.add(grid_id)
                mask |= 1 << bit_by_grid[grid_id]

        candidate_cover_sets[cand.candidate_id] = coverable
        candidate_masks[cand.candidate_id] = mask
        candidate_by_id[cand.candidate_id] = cand

    bounded_active = has_bounded_capacity and mode == "capacity_gap"
    channel_matching_active = bounded_active and has_grid_channel_gaps and has_candidate_channel_caps

    return {
        "mode": mode,
        "has_bounded_capacity": bounded_active,
        "has_channel_matching": channel_matching_active,
        "constraints": safe_constraints,
        "gap_by_grid": gap_by_grid,
        "dc_gap_by_grid": dc_gap_by_grid,
        "ac_gap_by_grid": ac_gap_by_grid,
        "blind_grid_ids": blind_grid_ids,
        "dc_blind_grid_ids": dc_blind_grid_ids,
        "ac_blind_grid_ids": ac_blind_grid_ids,
        "blind_share_by_grid": blind_share_by_grid,
        "missing_demand_grid_ids": missing_demand_grid_ids,
        "total_valid_demand": total_valid_demand,
        "baseline_covered_demand": baseline_covered_demand,
        "baseline_coverage_rate": baseline_coverage_rate,
        "uncovered_grid_list": uncovered_grid_list,
        "candidate_cover_sets": candidate_cover_sets,
        "candidate_masks": candidate_masks,
        "candidate_by_id": candidate_by_id,
    }


def _candidate_has_known_capacity(cand: SitingCandidateInput) -> bool:
    return (
        cand.service_capacity_vehicles is not None
        or (cand.dc_service_capacity_vehicles is not None and cand.ac_service_capacity_vehicles is not None)
    )


def _check_single_candidate_feasibility(
    cand: SitingCandidateInput,
    constraints: SitingConstraints,
    *,
    require_service_capacity: bool = False,
) -> list[str]:
    """检查单个候选站是否满足单站配变容量、排队时长、有限容量完整度及总限额。"""
    reasons: list[str] = []
    if require_service_capacity and not _candidate_has_known_capacity(cand):
        reasons.append("missing_service_capacity")
    if (
        cand.transformer_load_kva is not None
        and cand.transformer_capacity_kva is not None
        and cand.transformer_load_kva > cand.transformer_capacity_kva + 1e-6
    ):
        reasons.append("transformer_capacity_exceeded")
    if (
        constraints.max_queue_minutes is not None
        and cand.estimated_queue_minutes is not None
        and cand.estimated_queue_minutes > constraints.max_queue_minutes + 1e-6
    ):
        reasons.append("queue_limit_exceeded")
    if constraints.max_budget_wan is not None:
        if cand.capex_wan is None:
            reasons.append("missing_capex_for_budget")
        elif cand.capex_wan > constraints.max_budget_wan + 1e-6:
            reasons.append("budget_exceeded")
    if constraints.max_total_transformer_kva is not None:
        if cand.transformer_load_kva is None:
            reasons.append("missing_transformer_load")
        elif cand.transformer_load_kva > constraints.max_total_transformer_kva + 1e-6:
            reasons.append("total_transformer_exceeded")
    return reasons


def _summarize_resource_usage(
    selected_ids: list[str],
    candidate_by_id: dict[str, SitingCandidateInput],
    constraints: SitingConstraints,
) -> dict:
    capex_vals = [candidate_by_id[cid].capex_wan for cid in selected_ids]
    kva_vals = [candidate_by_id[cid].transformer_load_kva for cid in selected_ids]
    all_capex_known = all(v is not None for v in capex_vals)
    all_kva_known = all(v is not None for v in kva_vals)
    total_capex = round(sum(float(v) for v in capex_vals), 2) if all_capex_known else None
    total_kva = round(sum(float(v) for v in kva_vals), 2) if all_kva_known else None
    max_queue = max(
        (
            float(candidate_by_id[cid].estimated_queue_minutes)
            for cid in selected_ids
            if candidate_by_id[cid].estimated_queue_minutes is not None
        ),
        default=None,
    )
    return {
        "station_count": len(selected_ids),
        "total_capex_wan": total_capex,
        "max_budget_wan": constraints.max_budget_wan,
        "total_transformer_kva": total_kva,
        "max_total_transformer_kva": constraints.max_total_transformer_kva,
        "max_station_queue_minutes": round(max_queue, 2) if max_queue is not None else None,
        "max_queue_minutes": constraints.max_queue_minutes,
    }


def _split_gain(
    grid_ids: list[str],
    gain_by_grid: dict[str, float],
    blind_grid_ids: set[str],
    mode: str = "geometry_reliability",
    *,
    dc_gain_by_grid: dict[str, float] | None = None,
    ac_gain_by_grid: dict[str, float] | None = None,
    dc_blind_grid_ids: set[str] | None = None,
    ac_blind_grid_ids: set[str] | None = None,
    blind_share_by_grid: dict[str, float] | None = None,
) -> dict[str, float]:
    """按网格建前状态（含双通道盲区归属）拆分纯盲区收益与能力缺口/长期替代收益，不对后续轮次重复计分。"""
    blind = 0.0
    non_blind = 0.0
    use_channel_split = (
        mode == "capacity_gap"
        and dc_gain_by_grid is not None
        and ac_gain_by_grid is not None
        and (bool(dc_gain_by_grid) or bool(ac_gain_by_grid))
    )
    for gid in grid_ids:
        val = gain_by_grid.get(gid, 0.0)
        if use_channel_split:
            dg = dc_gain_by_grid.get(gid, 0.0)
            ag = ac_gain_by_grid.get(gid, 0.0)
            dc_is_b = gid in (dc_blind_grid_ids if dc_blind_grid_ids is not None else blind_grid_ids)
            ac_is_b = gid in (ac_blind_grid_ids if ac_blind_grid_ids is not None else blind_grid_ids)
            b_part = (dg if dc_is_b else 0.0) + (ag if ac_is_b else 0.0)
            b_part = min(val, max(0.0, b_part))
            blind += b_part
            non_blind += max(0.0, val - b_part)
        elif mode == "capacity_gap" and blind_share_by_grid is not None and gid in blind_share_by_grid:
            share = blind_share_by_grid[gid]
            b_part = val * share
            blind += b_part
            non_blind += max(0.0, val - b_part)
        elif gid in blind_grid_ids:
            blind += val
        else:
            non_blind += val
    if mode == "capacity_gap":
        return {
            "blind_gain": round(blind, 4),
            "capacity_gap_gain": round(non_blind, 4),
            "replacement_gain": 0.0,
        }
    return {
        "blind_gain": round(blind, 4),
        "capacity_gap_gain": 0.0,
        "replacement_gain": round(non_blind, 4),
    }


def _compute_single_channel_reduction(
    cand: SitingCandidateInput,
    active_ids: list[str],
    remaining_channel_gap: dict[str, float],
    cap: float | None,
    threshold_minutes: float,
) -> tuple[dict[str, float], float]:
    """单通道 E2SFCA 边际消减：单站总消减严格 <= cap，每格消减严格 <= 剩余通道缺口。"""
    if cap is None or cap <= 1e-9:
        return {}, 0.0
    weights: dict[str, float] = {}
    weighted_gap_sum = 0.0
    for gid in active_ids:
        rem = remaining_channel_gap.get(gid, 0.0)
        if rem <= 1e-9:
            continue
        minutes = cand.travel_minutes_by_grid.get(gid)
        if minutes is None:
            continue
        w = _e2sfca_decay_weight(float(minutes), threshold_minutes)
        if w <= 0.0:
            continue
        weights[gid] = w
        weighted_gap_sum += rem * w

    if weighted_gap_sum <= 1e-9:
        return {}, 0.0

    ratio = min(1.0, float(cap) / weighted_gap_sum)
    gains: dict[str, float] = {}
    total_gain = 0.0
    for gid, w in weights.items():
        delta = remaining_channel_gap[gid] * min(1.0, ratio * w)
        if delta > 1e-9:
            gains[gid] = delta
            total_gain += delta
    return gains, total_gain


def _compute_candidate_marginal_reduction(
    cand: SitingCandidateInput,
    coverable_ids: set[str],
    remaining_gap_by_grid: dict[str, float],
    threshold_minutes: float,
    mode: str,
    *,
    has_bounded_capacity: bool = False,
    has_channel_matching: bool = False,
    remaining_dc_gap_by_grid: dict[str, float] | None = None,
    remaining_ac_gap_by_grid: dict[str, float] | None = None,
) -> tuple[list[str], dict[str, float], float, dict[str, float], dict[str, float]]:
    """计算单个候选站在当前剩余缺口上的边际消减明细，支持 capacity_gap 下的 S_c 容量守恒与快慢充双通道匹配。"""
    active_ids = sorted(gid for gid in coverable_ids if remaining_gap_by_grid.get(gid, 0.0) > 1e-9)
    if not active_ids:
        return [], {}, 0.0, {}, {}

    if mode == "capacity_gap" and has_bounded_capacity and not _candidate_has_known_capacity(cand):
        # 有限容量模式下缺容量候选不得靠隐式无限容量获取收益
        return [], {}, 0.0, {}, {}

    if (
        mode == "capacity_gap"
        and has_channel_matching
        and remaining_dc_gap_by_grid is not None
        and remaining_ac_gap_by_grid is not None
        and (cand.dc_service_capacity_vehicles is not None or cand.ac_service_capacity_vehicles is not None)
    ):
        dc_cap = float(cand.dc_service_capacity_vehicles or 0.0)
        ac_cap = float(cand.ac_service_capacity_vehicles or 0.0)
        dc_gains, _ = _compute_single_channel_reduction(
            cand, active_ids, remaining_dc_gap_by_grid, dc_cap, threshold_minutes
        )
        ac_gains, _ = _compute_single_channel_reduction(
            cand, active_ids, remaining_ac_gap_by_grid, ac_cap, threshold_minutes
        )
        gains: dict[str, float] = {}
        clamped_dc: dict[str, float] = {}
        clamped_ac: dict[str, float] = {}
        improved_ids: list[str] = []
        total_gain = 0.0
        for gid in active_ids:
            dg = dc_gains.get(gid, 0.0)
            ag = ac_gains.get(gid, 0.0)
            raw_sum = dg + ag
            if raw_sum <= 1e-9:
                continue
            rem_total = remaining_gap_by_grid.get(gid, 0.0)
            if raw_sum > rem_total and raw_sum > 1e-9:
                scale = rem_total / raw_sum
                dg *= scale
                ag *= scale
                raw_sum = dg + ag
            if raw_sum > 1e-9:
                gains[gid] = raw_sum
                if dg > 1e-9:
                    clamped_dc[gid] = dg
                if ag > 1e-9:
                    clamped_ac[gid] = ag
                improved_ids.append(gid)
                total_gain += raw_sum
        return sorted(improved_ids), gains, total_gain, clamped_dc, clamped_ac

    total_cap = cand.service_capacity_vehicles
    if total_cap is None and cand.dc_service_capacity_vehicles is not None and cand.ac_service_capacity_vehicles is not None:
        total_cap = float(cand.dc_service_capacity_vehicles) + float(cand.ac_service_capacity_vehicles)

    if mode != "capacity_gap" or total_cap is None:
        gains = {gid: remaining_gap_by_grid[gid] for gid in active_ids}
        return active_ids, gains, sum(gains.values()), {}, {}

    gains, total_gain = _compute_single_channel_reduction(
        cand, active_ids, remaining_gap_by_grid, float(total_cap), threshold_minutes
    )
    return sorted(gains.keys()), gains, total_gain, {}, {}


def _decode_mask_grids(mask: int, uncovered_grid_list: list[str], gap_by_grid: dict[str, float]) -> tuple[list[str], float]:
    """把位掩码还原为新增覆盖网格列表与总新增需求。"""
    grid_ids: list[str] = []
    gain = 0.0
    m = mask
    while m:
        lsb = m & -m
        idx = lsb.bit_length() - 1
        gid = uncovered_grid_list[idx]
        grid_ids.append(gid)
        gain += gap_by_grid[gid]
        m ^= lsb
    return grid_ids, gain


def solve_greedy_max_coverage(
    grids: list[SitingGridInput],
    candidates: list[SitingCandidateInput],
    max_stations: int = 5,
    threshold_minutes: float = 10.0,
    mode: str = "geometry_reliability",
) -> dict:
    """逐轮挑选边际新增覆盖需求最大的候选点（无预算/配变/排队约束基础版），输出前后覆盖对比与每轮贡献明细。"""
    return solve_constrained_greedy_max_coverage(
        grids=grids,
        candidates=candidates,
        max_stations=max_stations,
        threshold_minutes=threshold_minutes,
        constraints=None,
        mode=mode,
        _method_name="greedy_max_coverage_approx",
    )


def solve_constrained_greedy_max_coverage(
    grids: list[SitingGridInput],
    candidates: list[SitingCandidateInput],
    max_stations: int = 5,
    threshold_minutes: float = 10.0,
    constraints: SitingConstraints | None = None,
    mode: str = "geometry_reliability",
    *,
    _method_name: str = "constrained_greedy_max_coverage",
) -> dict:
    """在站数、建设预算、配变容量与排队上限约束下执行贪心最大覆盖选址。"""
    prep = _prepare_siting_inputs(
        grids=grids,
        candidates=candidates,
        max_stations=max_stations,
        threshold_minutes=threshold_minutes,
        constraints=constraints,
        mode=mode,
    )
    resolved_mode: str = prep["mode"]
    has_bounded_capacity: bool = prep["has_bounded_capacity"]
    has_channel_matching: bool = prep["has_channel_matching"]
    safe_constraints: SitingConstraints = prep["constraints"]
    gap_by_grid: dict[str, float] = prep["gap_by_grid"]
    dc_gap_by_grid: dict[str, float] = prep["dc_gap_by_grid"]
    ac_gap_by_grid: dict[str, float] = prep["ac_gap_by_grid"]
    blind_grid_ids: set[str] = prep["blind_grid_ids"]
    dc_blind_grid_ids: set[str] = prep["dc_blind_grid_ids"]
    ac_blind_grid_ids: set[str] = prep["ac_blind_grid_ids"]
    blind_share_by_grid: dict[str, float] = prep["blind_share_by_grid"]
    missing_demand_grid_ids: list[str] = prep["missing_demand_grid_ids"]
    total_valid_demand: float = prep["total_valid_demand"]
    baseline_covered_demand: float = prep["baseline_covered_demand"]
    baseline_coverage_rate: float | None = prep["baseline_coverage_rate"]
    candidate_cover_sets: dict[str, set[str]] = prep["candidate_cover_sets"]
    candidate_by_id: dict[str, SitingCandidateInput] = prep["candidate_by_id"]

    # 第一步：筛除单站即违反配变容量/排队上限/有限容量缺失/总限额的候选点，保留淘汰原因用于前端与报告解释
    rejected_candidates: list[dict] = []
    remaining_candidate_ids: list[str] = []
    for cand in candidates:
        reasons = _check_single_candidate_feasibility(
            cand, safe_constraints, require_service_capacity=has_bounded_capacity
        )
        if reasons:
            rejected_candidates.append({"candidate_id": cand.candidate_id, "reasons": reasons})
        else:
            remaining_candidate_ids.append(cand.candidate_id)

    has_resource_cap = (
        safe_constraints.max_budget_wan is not None
        or safe_constraints.max_total_transformer_kva is not None
    )

    def _run_greedy_pass(strategy: str) -> dict:
        covered_ids: set[str] = set()
        remaining_gap: dict[str, float] = dict(gap_by_grid)
        remaining_dc_gap: dict[str, float] = dict(dc_gap_by_grid)
        remaining_ac_gap: dict[str, float] = dict(ac_gap_by_grid)
        accumulated_gain_by_grid: dict[str, float] = {}
        accumulated_dc_gain_by_grid: dict[str, float] = {}
        accumulated_ac_gain_by_grid: dict[str, float] = {}
        total_dc_gain = 0.0
        total_ac_gain = 0.0
        remaining_ids = list(remaining_candidate_ids)
        selected_ids: list[str] = []
        rounds_log: list[dict] = []
        covered_demand = baseline_covered_demand
        used_budget = 0.0
        used_kva = 0.0
        pass_stop_reason = "budget_reached"

        for round_index in range(1, max_stations + 1):
            if not remaining_ids:
                pass_stop_reason = "no_candidates_left"
                break

            # 过滤出本轮满足剩余预算和配变容量的候选点
            round_feasible_ids: list[str] = []
            for cid in remaining_ids:
                cand = candidate_by_id[cid]
                cost = float(cand.capex_wan or 0.0)
                load_kva = float(cand.transformer_load_kva or 0.0)
                if (
                    safe_constraints.max_budget_wan is not None
                    and used_budget + cost > safe_constraints.max_budget_wan + 1e-6
                ):
                    continue
                if (
                    safe_constraints.max_total_transformer_kva is not None
                    and used_kva + load_kva > safe_constraints.max_total_transformer_kva + 1e-6
                ):
                    continue
                round_feasible_ids.append(cid)

            if not round_feasible_ids:
                pass_stop_reason = "resource_limit_reached"
                break

            round_scores: list[dict] = []
            # (主评分, 绝对边际增益, 新增格数, 候选ID, 新增网格列表, 网格增量映射, DC增量映射, AC增量映射)
            best_choice: tuple[float, float, int, str, list[str], dict[str, float], dict[str, float], dict[str, float]] | None = None

            for cid in round_feasible_ids:
                cand = candidate_by_id[cid]
                if has_bounded_capacity:
                    newly_covered_ids, gains_map, marginal_gain, dc_gains_map, ac_gains_map = (
                        _compute_candidate_marginal_reduction(
                            cand,
                            candidate_cover_sets[cid],
                            remaining_gap,
                            threshold_minutes,
                            resolved_mode,
                            has_bounded_capacity=True,
                            has_channel_matching=has_channel_matching,
                            remaining_dc_gap_by_grid=remaining_dc_gap if has_channel_matching else None,
                            remaining_ac_gap_by_grid=remaining_ac_gap if has_channel_matching else None,
                        )
                    )
                else:
                    newly_covered_ids = sorted(candidate_cover_sets[cid] - covered_ids)
                    gains_map = {gid: gap_by_grid[gid] for gid in newly_covered_ids}
                    dc_gains_map = {}
                    ac_gains_map = {}
                    marginal_gain = sum(gains_map.values())

                round_scores.append(
                    {
                        "candidate_id": cid,
                        "marginal_gain": round(marginal_gain, 4),
                        **_split_gain(
                            newly_covered_ids,
                            gains_map,
                            blind_grid_ids,
                            resolved_mode,
                            dc_gain_by_grid=dc_gains_map if has_channel_matching else None,
                            ac_gain_by_grid=ac_gains_map if has_channel_matching else None,
                            dc_blind_grid_ids=dc_blind_grid_ids,
                            ac_blind_grid_ids=ac_blind_grid_ids,
                            blind_share_by_grid=blind_share_by_grid,
                        ),
                        "newly_covered_grid_ids": newly_covered_ids,
                    }
                )
                if marginal_gain <= 1e-9:
                    continue

                if strategy == "density":
                    cost = float(cand.capex_wan or 0.0)
                    load_kva = float(cand.transformer_load_kva or 0.0)
                    cost_ratio = 0.0
                    if safe_constraints.max_budget_wan is not None and safe_constraints.max_budget_wan > 0:
                        cost_ratio = max(cost_ratio, cost / safe_constraints.max_budget_wan)
                    if (
                        safe_constraints.max_total_transformer_kva is not None
                        and safe_constraints.max_total_transformer_kva > 0
                    ):
                        cost_ratio = max(cost_ratio, load_kva / safe_constraints.max_total_transformer_kva)
                    rank_score = math.inf if cost_ratio <= 1e-9 else marginal_gain / cost_ratio
                else:
                    rank_score = marginal_gain

                if best_choice is None:
                    best_choice = (
                        rank_score,
                        marginal_gain,
                        len(newly_covered_ids),
                        cid,
                        newly_covered_ids,
                        gains_map,
                        dc_gains_map,
                        ac_gains_map,
                    )
                else:
                    best_score, best_gain, best_count, best_id, _, _, _, _ = best_choice
                    # 统一采用 1e-9 浮点容差破平，防止不同求和顺序导致并列比较失效
                    same_score = (
                        (math.isinf(rank_score) and math.isinf(best_score))
                        or abs(rank_score - best_score) <= 1e-9
                    )
                    same_gain = abs(marginal_gain - best_gain) <= 1e-9
                    is_better = (
                        (not same_score and rank_score > best_score)
                        or (same_score and not same_gain and marginal_gain > best_gain)
                        or (same_score and same_gain and len(newly_covered_ids) > best_count)
                        or (
                            same_score
                            and same_gain
                            and len(newly_covered_ids) == best_count
                            and cid < best_id
                        )
                    )
                    if is_better:
                        best_choice = (
                            rank_score,
                            marginal_gain,
                            len(newly_covered_ids),
                            cid,
                            newly_covered_ids,
                            gains_map,
                            dc_gains_map,
                            ac_gains_map,
                        )

            if best_choice is None or best_choice[1] <= 1e-9:
                pass_stop_reason = "no_positive_gain"
                break

            _, chosen_gain, _, chosen_id, chosen_new_grids, chosen_gains_map, chosen_dc_map, chosen_ac_map = best_choice
            chosen_cand = candidate_by_id[chosen_id]
            for gid, delta in chosen_gains_map.items():
                accumulated_gain_by_grid[gid] = accumulated_gain_by_grid.get(gid, 0.0) + delta
                remaining_gap[gid] = max(0.0, remaining_gap.get(gid, 0.0) - delta)
                if remaining_gap[gid] <= 1e-9:
                    covered_ids.add(gid)
            if has_channel_matching:
                for gid, dg in chosen_dc_map.items():
                    accumulated_dc_gain_by_grid[gid] = accumulated_dc_gain_by_grid.get(gid, 0.0) + dg
                    remaining_dc_gap[gid] = max(0.0, remaining_dc_gap.get(gid, 0.0) - dg)
                    total_dc_gain += dg
                for gid, ag in chosen_ac_map.items():
                    accumulated_ac_gain_by_grid[gid] = accumulated_ac_gain_by_grid.get(gid, 0.0) + ag
                    remaining_ac_gap[gid] = max(0.0, remaining_ac_gap.get(gid, 0.0) - ag)
                    total_ac_gain += ag
            if not has_bounded_capacity:
                covered_ids.update(chosen_new_grids)
            covered_demand += chosen_gain
            used_budget += float(chosen_cand.capex_wan or 0.0)
            used_kva += float(chosen_cand.transformer_load_kva or 0.0)
            selected_ids.append(chosen_id)
            remaining_ids.remove(chosen_id)

            cumulative_rate = (
                round(covered_demand / total_valid_demand, 6)
                if total_valid_demand > 0
                else None
            )
            rounds_log.append(
                {
                    "round": round_index,
                    "selected_candidate_id": chosen_id,
                    "marginal_gain": round(chosen_gain, 4),
                    **_split_gain(
                        chosen_new_grids,
                        chosen_gains_map,
                        blind_grid_ids,
                        resolved_mode,
                        dc_gain_by_grid=chosen_dc_map if has_channel_matching else None,
                        ac_gain_by_grid=chosen_ac_map if has_channel_matching else None,
                        dc_blind_grid_ids=dc_blind_grid_ids,
                        ac_blind_grid_ids=ac_blind_grid_ids,
                        blind_share_by_grid=blind_share_by_grid,
                    ),
                    "newly_covered_grid_ids": chosen_new_grids,
                    "cumulative_covered_demand": round(covered_demand, 4),
                    "cumulative_coverage_rate": cumulative_rate,
                    "remaining_uncovered_demand": round(max(0.0, total_valid_demand - covered_demand), 4),
                    "candidate_scores": round_scores,
                }
            )

        return {
            "covered_ids": covered_ids,
            "remaining_gap": remaining_gap,
            "accumulated_gain_by_grid": accumulated_gain_by_grid,
            "accumulated_dc_gain_by_grid": accumulated_dc_gain_by_grid,
            "accumulated_ac_gain_by_grid": accumulated_ac_gain_by_grid,
            "total_dc_gain": total_dc_gain,
            "total_ac_gain": total_ac_gain,
            "covered_demand": covered_demand,
            "selected_ids": selected_ids,
            "rounds": rounds_log,
            "stop_reason": pass_stop_reason,
        }

    chosen_pass = _run_greedy_pass("gain")
    if has_resource_cap:
        # 带预算/配变背包约束时同步评估「单位资源性价比贪心」，两路取优避免单座高价站堵死预算
        density_pass = _run_greedy_pass("density")
        gain_diff = density_pass["covered_demand"] - chosen_pass["covered_demand"]
        density_better = (
            gain_diff > 1e-9
            or (
                abs(gain_diff) <= 1e-9
                and len(density_pass["covered_ids"]) > len(chosen_pass["covered_ids"])
            )
            or (
                abs(gain_diff) <= 1e-9
                and len(density_pass["covered_ids"]) == len(chosen_pass["covered_ids"])
                and len(density_pass["selected_ids"]) < len(chosen_pass["selected_ids"])
            )
        )
        if density_better:
            chosen_pass = density_pass

    covered_grid_ids = chosen_pass["covered_ids"]
    accumulated_gain_by_grid = chosen_pass["accumulated_gain_by_grid"]
    current_covered_demand = chosen_pass["covered_demand"]
    selected_candidate_ids = chosen_pass["selected_ids"]
    rounds = chosen_pass["rounds"]
    stop_reason = chosen_pass["stop_reason"]

    final_coverage_rate = (
        round(current_covered_demand / total_valid_demand, 6)
        if total_valid_demand > 0
        else None
    )
    added_covered_demand = current_covered_demand - baseline_covered_demand
    remaining_uncovered_grid_ids = (
        sorted(gid for gid, rem in chosen_pass["remaining_gap"].items() if rem > 1e-9)
        if has_bounded_capacity
        else sorted(gap_by_grid.keys() - covered_grid_ids)
    )
    split_total = (
        _split_gain(
            sorted(accumulated_gain_by_grid.keys()),
            accumulated_gain_by_grid,
            blind_grid_ids,
            resolved_mode,
            dc_gain_by_grid=chosen_pass["accumulated_dc_gain_by_grid"] if has_channel_matching else None,
            ac_gain_by_grid=chosen_pass["accumulated_ac_gain_by_grid"] if has_channel_matching else None,
            dc_blind_grid_ids=dc_blind_grid_ids,
            ac_blind_grid_ids=ac_blind_grid_ids,
            blind_share_by_grid=blind_share_by_grid,
        )
        if has_bounded_capacity
        else _split_gain(
            sorted(covered_grid_ids),
            gap_by_grid,
            blind_grid_ids,
            resolved_mode,
            dc_blind_grid_ids=dc_blind_grid_ids,
            ac_blind_grid_ids=ac_blind_grid_ids,
            blind_share_by_grid=blind_share_by_grid,
        )
    )

    return {
        "mode": resolved_mode,
        "method": _method_name,
        "channel_matched": has_channel_matching,
        "dc_gain": round(chosen_pass["total_dc_gain"], 4),
        "ac_gain": round(chosen_pass["total_ac_gain"], 4),
        "threshold_minutes": threshold_minutes,
        "max_stations": max_stations,
        "total_valid_demand": round(total_valid_demand, 4),
        "baseline_covered_demand": round(baseline_covered_demand, 4),
        "baseline_coverage_rate": baseline_coverage_rate,
        "final_covered_demand": round(current_covered_demand, 4),
        "final_coverage_rate": final_coverage_rate,
        "added_covered_demand": round(added_covered_demand, 4),
        **split_total,
        "remaining_uncovered_demand": round(max(0.0, total_valid_demand - current_covered_demand), 4),
        "selected_candidate_ids": selected_candidate_ids,
        "stop_reason": stop_reason,
        "rounds": rounds,
        "remaining_uncovered_grid_ids": remaining_uncovered_grid_ids,
        "missing_demand_grid_ids": missing_demand_grid_ids,
        "rejected_candidates": rejected_candidates,
        "resource_usage": _summarize_resource_usage(selected_candidate_ids, candidate_by_id, safe_constraints),
    }


def solve_exact_max_coverage(
    grids: list[SitingGridInput],
    candidates: list[SitingCandidateInput],
    max_stations: int = 5,
    threshold_minutes: float = 10.0,
    constraints: SitingConstraints | None = None,
    node_limit: int = 250_000,
    mode: str = "geometry_reliability",
) -> dict:
    """零依赖精确分支定界（Branch-and-Bound）全局求解器，在等价约束下与 MILP 同解。

    用贪心可行解作为初始下界，结合位掩码并集与“剩余可用名额下的乐观边际增益上界”剪枝，
    正常规模下可毫秒内严格证明全局最优，用于衡量贪心解的 Optimality Gap。
    """
    started_at = time.perf_counter()
    prep = _prepare_siting_inputs(
        grids=grids,
        candidates=candidates,
        max_stations=max_stations,
        threshold_minutes=threshold_minutes,
        constraints=constraints,
        mode=mode,
    )
    resolved_mode: str = prep["mode"]
    safe_constraints: SitingConstraints = prep["constraints"]
    gap_by_grid: dict[str, float] = prep["gap_by_grid"]
    missing_demand_grid_ids: list[str] = prep["missing_demand_grid_ids"]
    total_valid_demand: float = prep["total_valid_demand"]
    baseline_covered_demand: float = prep["baseline_covered_demand"]
    baseline_coverage_rate: float | None = prep["baseline_coverage_rate"]
    uncovered_grid_list: list[str] = prep["uncovered_grid_list"]
    candidate_masks: dict[str, int] = prep["candidate_masks"]
    candidate_by_id: dict[str, SitingCandidateInput] = prep["candidate_by_id"]

    # 先以同约束贪心得到高质量可行下界，显著压缩分支定界搜索空间
    greedy_seed = solve_constrained_greedy_max_coverage(
        grids=grids,
        candidates=candidates,
        max_stations=max_stations,
        threshold_minutes=threshold_minutes,
        constraints=safe_constraints,
        mode=resolved_mode,
    )
    if prep["has_bounded_capacity"]:
        # 带单站容量上限的连续分配问题返回贪心可行解并显式标明 optimal=False，避免位掩码高估容量。
        elapsed_ms = round((time.perf_counter() - started_at) * 1000, 2)
        newly_covered_ids = sorted(
            gid for r in greedy_seed["rounds"] for gid in r.get("newly_covered_grid_ids", [])
        )
        return {
            "mode": resolved_mode,
            "method": "bounded_capacity_greedy",
            "optimal": False,
            "nodes_explored": 0,
            "solver_ms": elapsed_ms,
            "threshold_minutes": threshold_minutes,
            "max_stations": max_stations,
            "total_valid_demand": greedy_seed["total_valid_demand"],
            "baseline_covered_demand": greedy_seed["baseline_covered_demand"],
            "baseline_coverage_rate": greedy_seed["baseline_coverage_rate"],
            "final_covered_demand": greedy_seed["final_covered_demand"],
            "final_coverage_rate": greedy_seed["final_coverage_rate"],
            "added_covered_demand": greedy_seed["added_covered_demand"],
            "blind_gain": greedy_seed["blind_gain"],
            "capacity_gap_gain": greedy_seed["capacity_gap_gain"],
            "replacement_gain": greedy_seed["replacement_gain"],
            "remaining_uncovered_demand": greedy_seed["remaining_uncovered_demand"],
            "selected_candidate_ids": list(greedy_seed["selected_candidate_ids"]),
            "newly_covered_grid_ids": newly_covered_ids,
            "remaining_uncovered_grid_ids": list(greedy_seed["remaining_uncovered_grid_ids"]),
            "missing_demand_grid_ids": missing_demand_grid_ids,
            "rejected_candidates": greedy_seed["rejected_candidates"],
            "resource_usage": greedy_seed["resource_usage"],
        }
    seed_ids = sorted(greedy_seed["selected_candidate_ids"])
    seed_mask = 0
    for cid in seed_ids:
        seed_mask |= candidate_masks[cid]
    seed_grids, seed_gain = _decode_mask_grids(seed_mask, uncovered_grid_list, gap_by_grid)

    best_state = {
        "gain": seed_gain,
        "grid_count": len(seed_grids),
        "ids": tuple(seed_ids),
        "mask": seed_mask,
    }

    # 预处理可行且对未覆盖区域存在正覆盖的候选点，按单站增益降序排列以更快找到最优解
    feasible_items: list[tuple[str, int, float, int, float, float]] = []
    for cand in candidates:
        if _check_single_candidate_feasibility(cand, safe_constraints):
            continue
        mask = candidate_masks[cand.candidate_id]
        if mask == 0:
            continue
        grid_ids, solo_gain = _decode_mask_grids(mask, uncovered_grid_list, gap_by_grid)
        if solo_gain <= 0:
            continue
        feasible_items.append(
            (
                cand.candidate_id,
                mask,
                solo_gain,
                len(grid_ids),
                float(cand.capex_wan or 0.0),
                float(cand.transformer_load_kva or 0.0),
            )
        )

    feasible_items.sort(key=lambda item: (-item[2], -item[3], item[0]))
    n_items = len(feasible_items)

    def is_better_solution(gain: float, grid_count: int, ids_tuple: tuple[str, ...]) -> bool:
        if gain > best_state["gain"] + 1e-9:
            return True
        if abs(gain - best_state["gain"]) > 1e-9:
            return False
        if grid_count != best_state["grid_count"]:
            return grid_count > best_state["grid_count"]
        # 同增益同格数时优先站数更少，若站数也相同按字典序确定性破平
        if len(ids_tuple) != len(best_state["ids"]):
            return len(ids_tuple) < len(best_state["ids"])
        return ids_tuple < best_state["ids"]

    nodes_explored = 0
    truncated = False

    def dfs(
        start_idx: int,
        current_mask: int,
        chosen_ids: list[str],
        used_budget: float,
        used_kva: float,
        current_gain: float,
        current_grid_count: int,
    ) -> None:
        nonlocal nodes_explored, truncated
        if nodes_explored >= node_limit:
            truncated = True
            return
        nodes_explored += 1

        sorted_ids = tuple(sorted(chosen_ids))
        if is_better_solution(current_gain, current_grid_count, sorted_ids):
            best_state["gain"] = current_gain
            best_state["grid_count"] = current_grid_count
            best_state["ids"] = sorted_ids
            best_state["mask"] = current_mask

        slots_left = max_stations - len(chosen_ids)
        if slots_left <= 0 or start_idx >= n_items:
            return

        # 在剩余预算/容量约束下计算“每个剩余候选的新增覆盖”，按次模上界对搜索树剪枝
        branch_candidates: list[tuple[float, int, str, int, float, float, int]] = []
        for idx in range(start_idx, n_items):
            cid, mask, _, _, cost, kva = feasible_items[idx]
            if (
                safe_constraints.max_budget_wan is not None
                and used_budget + cost > safe_constraints.max_budget_wan + 1e-6
            ):
                continue
            if (
                safe_constraints.max_total_transformer_kva is not None
                and used_kva + kva > safe_constraints.max_total_transformer_kva + 1e-6
            ):
                continue
            new_mask = mask & ~current_mask
            if new_mask == 0:
                continue
            new_grids, m_gain = _decode_mask_grids(new_mask, uncovered_grid_list, gap_by_grid)
            if m_gain <= 0:
                continue
            branch_candidates.append((m_gain, len(new_grids), cid, mask, cost, kva, idx))

        if not branch_candidates:
            return

        branch_candidates.sort(key=lambda item: (-item[0], -item[1], item[2]))
        optimistic_bound = current_gain + sum(item[0] for item in branch_candidates[:slots_left])
        if optimistic_bound < best_state["gain"] - 1e-9:
            return

        for m_gain, m_cnt, cid, mask, cost, kva, orig_idx in branch_candidates:
            if truncated:
                break
            chosen_ids.append(cid)
            dfs(
                start_idx=orig_idx + 1,
                current_mask=current_mask | mask,
                chosen_ids=chosen_ids,
                used_budget=used_budget + cost,
                used_kva=used_kva + kva,
                current_gain=current_gain + m_gain,
                current_grid_count=current_grid_count + m_cnt,
            )
            chosen_ids.pop()

    dfs(0, 0, [], 0.0, 0.0, 0.0, 0)

    best_ids = list(best_state["ids"])
    newly_covered_grid_ids, added_demand = _decode_mask_grids(
        best_state["mask"], uncovered_grid_list, gap_by_grid
    )
    final_covered_demand = baseline_covered_demand + added_demand
    final_coverage_rate = (
        round(final_covered_demand / total_valid_demand, 6)
        if total_valid_demand > 0
        else None
    )
    remaining_uncovered_grid_ids = sorted(gap_by_grid.keys() - set(newly_covered_grid_ids))
    elapsed_ms = round((time.perf_counter() - started_at) * 1000, 2)

    return {
        "mode": resolved_mode,
        "method": "exact_branch_and_bound",
        "optimal": not truncated,
        "nodes_explored": nodes_explored,
        "solver_ms": elapsed_ms,
        "threshold_minutes": threshold_minutes,
        "max_stations": max_stations,
        "total_valid_demand": round(total_valid_demand, 4),
        "baseline_covered_demand": round(baseline_covered_demand, 4),
        "baseline_coverage_rate": baseline_coverage_rate,
        "final_covered_demand": round(final_covered_demand, 4),
        "final_coverage_rate": final_coverage_rate,
        "added_covered_demand": round(added_demand, 4),
        **_split_gain(
            newly_covered_grid_ids,
            gap_by_grid,
            prep["blind_grid_ids"],
            resolved_mode,
            dc_blind_grid_ids=prep["dc_blind_grid_ids"],
            ac_blind_grid_ids=prep["ac_blind_grid_ids"],
            blind_share_by_grid=prep["blind_share_by_grid"],
        ),
        "remaining_uncovered_demand": round(max(0.0, total_valid_demand - final_covered_demand), 4),
        "selected_candidate_ids": best_ids,
        "newly_covered_grid_ids": sorted(newly_covered_grid_ids),
        "remaining_uncovered_grid_ids": remaining_uncovered_grid_ids,
        "missing_demand_grid_ids": missing_demand_grid_ids,
        "rejected_candidates": greedy_seed["rejected_candidates"],
        "resource_usage": _summarize_resource_usage(best_ids, candidate_by_id, safe_constraints),
    }


def compare_greedy_and_exact_siting(
    grids: list[SitingGridInput],
    candidates: list[SitingCandidateInput],
    max_stations: int = 5,
    threshold_minutes: float = 10.0,
    constraints: SitingConstraints | None = None,
    include_exact_comparison: bool = True,
    mode: str = "geometry_reliability",
) -> dict:
    """在统一工程约束下运行贪心近似与全局精确对照，输出 Optimality Gap 与被淘汰候选说明。"""
    greedy_result = solve_constrained_greedy_max_coverage(
        grids=grids,
        candidates=candidates,
        max_stations=max_stations,
        threshold_minutes=threshold_minutes,
        constraints=constraints,
        mode=mode,
    )
    exact_result = (
        solve_exact_max_coverage(
            grids=grids,
            candidates=candidates,
            max_stations=max_stations,
            threshold_minutes=threshold_minutes,
            constraints=constraints,
            mode=mode,
        )
        if include_exact_comparison
        else None
    )

    comparison = None
    if exact_result is not None:
        gap_demand = round(
            max(0.0, exact_result["added_covered_demand"] - greedy_result["added_covered_demand"]),
            4,
        )
        greedy_rate = greedy_result["final_coverage_rate"]
        exact_rate = exact_result["final_coverage_rate"]
        gap_rate_pct = (
            round(max(0.0, (exact_rate - greedy_rate) * 100), 2)
            if greedy_rate is not None and exact_rate is not None
            else 0.0
        )
        exact_added = exact_result["added_covered_demand"]
        optimality_gap_pct = (
            round((gap_demand / exact_added) * 100, 2)
            if exact_added > 1e-9
            else 0.0
        )
        comparison = {
            "is_greedy_optimal": bool(exact_result["optimal"]) and gap_demand <= 1e-4,
            "optimality_gap_demand": gap_demand,
            "optimality_gap_rate_pct": gap_rate_pct,
            "optimality_gap_pct": optimality_gap_pct,
            "exact_proven_optimal": exact_result["optimal"],
            "solver_ms": exact_result["solver_ms"],
        }

    return {
        "greedy": greedy_result,
        "exact": exact_result,
        "comparison": comparison,
        "rejected_candidates": greedy_result["rejected_candidates"],
    }
