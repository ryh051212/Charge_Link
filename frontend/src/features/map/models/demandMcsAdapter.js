// GFA + 跨边平滑 + 重力马尔可夫 + SOC 蒙特卡洛纯需求快照适配器（P4，纯 JS 零依赖）
// 职责：
// 1. 严守模块边界：只消费纯潜在需求产物（demand_gfa_mcs_{scenario}.json），不含任何充电站供给逻辑；
// 2. 强制核验 gridVersion 与 (dayType, timePeriod) 一致性，防止跨边长/跨情景混用 Hxxx 编号；
// 3. 输出完全兼容 gridDemand.js / twoStepAccess.js（服务分析 & 新增选址）的 demandSnapshot 契约，
//    保证 estimatedChargingVehicles / dcDemandVehicles / acDemandVehicles 同源守恒（DC + AC === Total）。

function toFiniteOrNull(value) {
  if (value === null || value === undefined || value === '' || typeof value === 'boolean') return null
  const num = Number(value)
  return Number.isFinite(num) ? num : null
}

/**
 * 校验 MCS 需求文件与当前基准网格版本及情景是否严格一致。
 */
export function isMcsPayloadCompatible(mcsPayload, { gridVersion = '', dayType = '', timePeriod = '' } = {}) {
  if (!mcsPayload || mcsPayload.method !== 'gfa_mcs' || !Array.isArray(mcsPayload.grids) || !mcsPayload.grids.length) {
    return false
  }
  if (gridVersion && mcsPayload.gridVersion && mcsPayload.gridVersion !== gridVersion) {
    return false
  }
  if (dayType && mcsPayload.dayType && mcsPayload.dayType !== dayType) {
    return false
  }
  if (timePeriod && mcsPayload.timePeriod && mcsPayload.timePeriod !== timePeriod) {
    return false
  }
  return true
}

/**
 * 将纯需求 GFA-MCS 快照合流进现有 baseSnapshot，供需求分析、服务分析与新增选址统一消费。
 * - quantile = 'p50'（默认基准）或 'p90'（偏忙高峰保守档）；
 * - 严守 null ≠ 0：未匹配的网格或缺失字段保持 null，绝不静默填成 0；
 * - 版本不匹配时返回 null，由调用方诚实降级回 POI/S04 基线口径。
 */
export function mergeMcsDemandIntoSnapshot(
  baseSnapshot,
  mcsPayload,
  { quantile = 'p50', gridVersion = '' } = {},
) {
  if (!baseSnapshot || !(baseSnapshot.detailsByGridId instanceof Map)) return null
  const compatible = isMcsPayloadCompatible(mcsPayload, {
    gridVersion,
    dayType: baseSnapshot.dayType,
    timePeriod: baseSnapshot.timePeriod,
  })
  if (!compatible) return null

  const useP90 = quantile === 'p90'
  const mcsById = new Map()
  let maxMatchedP90 = 0
  for (const row of mcsPayload.grids) {
    if (row && typeof row.gridId === 'string' && row.gridId.trim()) {
      const id = row.gridId.trim()
      mcsById.set(id, row)
      if (useP90 && baseSnapshot.detailsByGridId.has(id)) {
        const p90Val = toFiniteOrNull(row.p90Vehicles)
        if (p90Val !== null && p90Val > maxMatchedP90) maxMatchedP90 = p90Val
      }
    }
  }

  // P90 档优先使用全局 P90 峰值（缺失时回退匹配网格 P90 最大值），避免分母错用 P50 导致热度指数突破 100
  const globalPeak = useP90
    ? (toFiniteOrNull(mcsPayload.globalPeakP90) ?? (maxMatchedP90 > 0 ? maxMatchedP90 : toFiniteOrNull(mcsPayload.globalPeakP50)))
    : toFiniteOrNull(mcsPayload.globalPeakP50)
  const nextDetails = new Map()
  const rankItems = []

  for (const [gridId, detail] of baseSnapshot.detailsByGridId.entries()) {
    const row = mcsById.get(gridId)
    if (!row) {
      nextDetails.set(gridId, {
        ...detail,
        demandMethod: 'gfa_mcs',
        demandQuantile: useP90 ? 'p90' : 'p50',
        estimatedChargingVehicles: null,
        dcDemandVehicles: null,
        acDemandVehicles: null,
        demandIndex: null,
        demandRank: null,
        mcsMeta: null,
      })
      continue
    }

    const total = toFiniteOrNull(useP90 ? row.p90Vehicles : row.estimatedChargingVehicles)
    let dc = toFiniteOrNull(useP90 ? row.p90DcVehicles : row.dcDemandVehicles)
    let ac = toFiniteOrNull(useP90 ? row.p90AcVehicles : row.acDemandVehicles)
    if (total !== null && dc !== null && ac !== null) {
      // 强制钳制并保持浮点舍入后 DC + AC 严格等于 Total，杜绝出现负值或超出总量
      dc = Number(Math.max(0, Math.min(total, dc)).toFixed(4))
      ac = Number(Math.max(0, total - dc).toFixed(4))
    }

    const demandIndex = (total !== null && globalPeak !== null && globalPeak > 0)
      ? Number(((total / globalPeak) * 100).toFixed(2))
      : null

    const merged = {
      ...detail,
      demandMethod: 'gfa_mcs',
      demandQuantile: useP90 ? 'p90' : 'p50',
      estimatedChargingVehicles: total,
      dcDemandVehicles: dc,
      acDemandVehicles: ac,
      dcDemandSharePct: total !== null && total > 0 && dc !== null ? Number(((dc / total) * 100).toFixed(1)) : null,
      acDemandSharePct: total !== null && total > 0 && ac !== null ? Number(((ac / total) * 100).toFixed(1)) : null,
      demandIndex,
      demandRank: null,
      mcsMeta: {
        meanVehicles: toFiniteOrNull(row.meanVehicles),
        p10Vehicles: toFiniteOrNull(row.p10Vehicles),
        p50Vehicles: toFiniteOrNull(row.p50Vehicles),
        p90Vehicles: toFiniteOrNull(row.p90Vehicles),
        privateChargingVehiclesP50: toFiniteOrNull(row.privateChargingVehiclesP50),
        stayVehiclesP50: toFiniteOrNull(row.stayVehiclesP50),
        energyKwhP50: toFiniteOrNull(row.energyKwhP50),
        energyKwhP90: toFiniteOrNull(row.energyKwhP90),
        gunMinutesP50: toFiniteOrNull(row.gunMinutesP50),
        gunMinutesP90: toFiniteOrNull(row.gunMinutesP90),
        totalGfa: toFiniteOrNull(row.totalGfa),
        gfaShares: row.gfaShares || null,
      },
    }
    nextDetails.set(gridId, merged)
    if (total !== null) rankItems.push(merged)
  }

  rankItems.sort((a, b) => b.estimatedChargingVehicles - a.estimatedChargingVehicles || a.gridId.localeCompare(b.gridId))
  let rank = 0
  let prevVal = null
  for (let i = 0; i < rankItems.length; i += 1) {
    if (rankItems[i].estimatedChargingVehicles !== prevVal) {
      rank = i + 1
      prevVal = rankItems[i].estimatedChargingVehicles
    }
    rankItems[i].demandRank = rank
  }

  const validIdx = rankItems.filter(item => item.demandIndex !== null)
  const districtMeanIndex = validIdx.length > 0
    ? Number((validIdx.reduce((sum, item) => sum + item.demandIndex, 0) / validIdx.length).toFixed(1))
    : null

  for (const item of nextDetails.values()) {
    item.districtMeanIndex = districtMeanIndex
  }

  return {
    ...baseSnapshot,
    demandMethod: 'gfa_mcs',
    demandQuantile: useP90 ? 'p90' : 'p50',
    demandVersion: mcsPayload.version || 'D01_gfa_mcs',
    isPureLatentDemand: true,
    globalPeak,
    districtMeanIndex,
    mcsTotals: mcsPayload.totals || null,
    detailsByGridId: nextDetails,
  }
}
