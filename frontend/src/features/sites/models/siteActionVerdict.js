// 新增选址「需要新建 / 补充」单一 UI 筛选与编号标签口径（零数据修改、零 Vue 依赖）：
// 供左栏 SiteLeftIsland.vue 与地图 useSiteMapLayers.js 共用，保证列表与地图编号严格 1:1 一致。

export function deriveSiteActionVerdict(cand) {
  if (!cand || cand.feasible === false) {
    return { text: '不可建', tone: 'is-skip', actionable: false }
  }
  const gClass = cand.gClass
  const gains = cand.gains || {}
  const blindGain = Number(gains.blindGain) || 0
  const capGain = Number(gains.capacityGapGain) || 0
  const repGain = Number(gains.replacementGain) || 0

  if (gClass === 'G1' || blindGain > 0) {
    return { text: '补盲新建', tone: 'is-blind', actionable: true }
  }
  if (gClass === 'G2' || capGain > 0 || repGain > 0) {
    if (gClass === 'G2' && cand.substationAction?.action === 'expand_or_upgrade') {
      return { text: '原地加枪', tone: 'is-expand', actionable: true }
    }
    return { text: '新建分流', tone: 'is-new', actionable: true }
  }
  return { text: '无需新建', tone: 'is-skip', actionable: false }
}

// 统一提取地图与左栏共用的短落点编号（如 S01 → 01，自选 P1 → P1）
export function formatSitePinCode(cand) {
  const raw = String(cand?.code || '').trim()
  if (!raw) return String(cand?.id || '').trim()
  return raw.replace(/^S/i, '') || raw
}

// 从 E2SFCA 或缺口诊断快照中提取 G1/G2 优先缺口网格集合
export function extractPriorityGapGridIds(twoStepAccess = null, gapAnalysis = null) {
  const ids = new Set()
  if (twoStepAccess?.gridById instanceof Map) {
    for (const [gridId, acc] of twoStepAccess.gridById.entries()) {
      if (acc?.gClass === 'G1' || acc?.gClass === 'G2') ids.add(String(gridId))
    }
    return ids
  }
  const gapById = gapAnalysis?.gridGapById
  if (gapById && typeof gapById === 'object') {
    for (const [gridId, rec] of Object.entries(gapById)) {
      if (rec?.gClass === 'G1' || rec?.gClass === 'G2') ids.add(String(gridId))
    }
  }
  return ids
}

// 查找 10 分钟车程内覆盖指定缺口网格的可建候选落点（与左栏卡片、地图胶囊共用同一排序）
export function resolveGapGridCoveringCandidates(
  gridId,
  { candidates = [], travelMinutesMap = {}, limitMinutes = 10, actionableOnly = false } = {},
) {
  const targetId = String(gridId || '').trim()
  if (!targetId || !Array.isArray(candidates)) return []
  const matches = []
  for (const cand of candidates) {
    if (!cand || cand.feasible === false) continue
    if (actionableOnly && !deriveSiteActionVerdict(cand).actionable) continue
    const mins = travelMinutesMap?.[cand.id]?.[targetId]
    const validMin = typeof mins === 'number' && Number.isFinite(mins) && mins >= 0 && mins <= limitMinutes
    const isDirect = String(cand.gridId || '') === targetId
    if (!validMin && !isDirect) continue
    matches.push({
      cand,
      code: formatSitePinCode(cand),
      minutes: validMin ? mins : 0,
      isDirect,
    })
  }
  return matches.sort((a, b) => (
    Number(b.isDirect) - Number(a.isDirect)
    || a.minutes - b.minutes
    || a.code.localeCompare(b.code)
  ))
}

// 查找单个候选落点在 10 分钟车程内优先缓解的 G1/G2 缺口网格
export function resolveCandidateGapTargets(
  cand,
  { priorityGapGridIds = null, travelMinutesByGrid = null, limitMinutes = 10 } = {},
) {
  if (!cand || !priorityGapGridIds || priorityGapGridIds.size === 0) return []
  const times = travelMinutesByGrid && typeof travelMinutesByGrid === 'object' ? travelMinutesByGrid : {}
  const candGridId = String(cand.gridId || '')
  const targets = []
  for (const gid of priorityGapGridIds) {
    const mins = times[gid]
    const validMin = typeof mins === 'number' && Number.isFinite(mins) && mins >= 0 && mins <= limitMinutes
    const isDirect = candGridId === gid
    if (!validMin && !isDirect) continue
    targets.push({
      gridId: gid,
      minutes: validMin ? mins : 0,
      isDirect,
    })
  }
  return targets.sort((a, b) => (
    Number(b.isDirect) - Number(a.isDirect)
    || a.minutes - b.minutes
    || a.gridId.localeCompare(b.gridId)
  ))
}

// G1/G2 缺口区域双路径动作标签（推荐新增站点 / 改造升级）
export function classifyGapZoneAction({ gClass = null, reachableStations = [] } = {}) {
  if (gClass === 'G1') {
    return { type: 'new_site', label: '推荐新增站点', tone: 'is-new-site' }
  }
  const powerFactors = (Array.isArray(reachableStations) ? reachableStations : [])
    .map(s => s?.powerLimitFactor)
    .filter(v => typeof v === 'number' && Number.isFinite(v))
  const hasTransformerLimit = powerFactors.some(v => v < 0.95)
  if (hasTransformerLimit || powerFactors.length === 0) {
    return { type: 'new_site', label: '推荐新增站点', tone: 'is-new-site' }
  }
  return { type: 'upgrade', label: '改造升级', tone: 'is-upgrade' }
}

// 统一判断候选点是否应在「仅看 G1/G2」默认视图中显示（始终保留用户自选、已入方案与当前聚焦点）
export function isCandidateRelevantToPriorityGaps(
  cand,
  {
    priorityGapGridIds = null,
    travelMinutesByGrid = null,
    limitMinutes = 10,
    isStaged = false,
    isInPlan = false,
    isFocused = false,
  } = {},
) {
  if (!cand) return false
  if (cand.sourceType === 'custom_map_pick' || isStaged || isInPlan || isFocused) return true
  if (priorityGapGridIds && priorityGapGridIds.size > 0) {
    if (cand.feasible === false) return false
    return resolveCandidateGapTargets(cand, { priorityGapGridIds, travelMinutesByGrid, limitMinutes }).length > 0
  }
  return deriveSiteActionVerdict(cand).actionable
}

// 解析默认聚焦的 G1/G2 最大缺口格及其首推可达候选点（避免默认落到 G3 远郊 S02/H068）
export function resolveDefaultPriorityGapFocus({
  twoStepAccess = null,
  gapAnalysis = null,
  candidates = [],
  travelMinutesMap = {},
  limitMinutes = 10,
} = {}) {
  const accessMap = twoStepAccess?.gridById instanceof Map ? twoStepAccess.gridById : null
  const gapById = gapAnalysis?.gridGapById && typeof gapAnalysis.gridGapById === 'object'
    ? gapAnalysis.gridGapById
    : null
  const entries = []
  if (accessMap) {
    for (const [gridId, acc] of accessMap.entries()) {
      if (acc?.gClass !== 'G1' && acc?.gClass !== 'G2') continue
      entries.push({
        gridId: String(gridId),
        gClass: acc.gClass,
        gap: typeof acc.gapVehicles === 'number' && Number.isFinite(acc.gapVehicles) ? acc.gapVehicles : -1,
      })
    }
  } else if (gapById) {
    for (const [gridId, rec] of Object.entries(gapById)) {
      if (rec?.gClass !== 'G1' && rec?.gClass !== 'G2') continue
      entries.push({
        gridId: String(gridId),
        gClass: rec.gClass,
        gap: typeof rec.gapVehicles === 'number' && Number.isFinite(rec.gapVehicles) ? rec.gapVehicles : -1,
      })
    }
  }
  if (entries.length === 0) return { gridId: '', candidateId: '' }
  entries.sort((a, b) => (
    (a.gClass === 'G1' ? 0 : 1) - (b.gClass === 'G1' ? 0 : 1)
    || b.gap - a.gap
    || a.gridId.localeCompare(b.gridId)
  ))
  for (const entry of entries) {
    const covering = resolveGapGridCoveringCandidates(entry.gridId, {
      candidates,
      travelMinutesMap,
      limitMinutes,
      actionableOnly: false,
    })
    if (covering.length > 0) {
      return { gridId: entry.gridId, candidateId: covering[0].cand.id }
    }
  }
  return { gridId: entries[0].gridId, candidateId: '' }
}

// 地图圆点下方的简洁标签：区分「推荐」与「自选」，并标明辐射目标格
export function buildSitePinLabel(cand, targets = []) {
  const code = formatSitePinCode(cand)
  if (cand?.sourceType === 'custom_map_pick') {
    return code ? `自选 ${code}` : '自选'
  }
  if (Array.isArray(targets) && targets.length > 0) {
    const head = targets[0].gridId
    return `推荐 · ${targets.length > 1 ? `${head}+${targets.length - 1}` : head}`
  }
  const ownGrid = String(cand?.gridId || '').trim()
  return ownGrid ? `推荐 · ${ownGrid}` : '推荐'
}

// 左栏缺口卡片与地图提示共用的落点编号摘要（区分系统推荐与用户自选）
export function formatSiteGapPinsSummary(covering = []) {
  if (!Array.isArray(covering) || covering.length === 0) return '无推荐 · 点此圈选'
  const recCodes = []
  const customCodes = []
  for (const item of covering) {
    if (!item?.code) continue
    if (item.cand?.sourceType === 'custom_map_pick') customCodes.push(item.code)
    else recCodes.push(item.code)
  }
  const parts = []
  if (recCodes.length > 0) {
    parts.push(recCodes.length <= 2 ? `推荐 ${recCodes.join('·')}` : `推荐 ${recCodes.slice(0, 2).join('·')}等${recCodes.length}处`)
  }
  if (customCodes.length > 0) {
    parts.push(customCodes.length <= 2 ? `自选 ${customCodes.join('·')}` : `自选 ${customCodes.slice(0, 2).join('·')}+`)
  }
  return parts.join(' / ') || '无推荐 · 点此圈选'
}

function toFiniteNonNegOrNull(val) {
  if (val === null || val === undefined || val === '' || typeof val === 'boolean') return null
  const num = Number(val)
  return Number.isFinite(num) && num >= 0 ? num : null
}

// 为右侧目标缺口卡计算「真正要补的目标 G1/G2 缺口」与「三条满足标准 + 闭合进度」（严守 null ≠ 0）
export function evaluateTargetGapSatisfaction({
  candidate = null,
  activeGridId = '',
  twoStepAccess = null,
  travelMinutesByGrid = null,
  stationConfig = null,
  limitMinutes = 10,
} = {}) {
  if (!candidate) return null
  const accessMap = twoStepAccess?.gridById instanceof Map ? twoStepAccess.gridById : null
  const ownGridId = String(candidate.gridId || '').trim()
  const priorityIds = extractPriorityGapGridIds(twoStepAccess, null)
  const targets = resolveCandidateGapTargets(candidate, {
    priorityGapGridIds: priorityIds,
    travelMinutesByGrid,
    limitMinutes,
  })

  const activeTarget = activeGridId
    ? targets.find(t => t.gridId === String(activeGridId))
    : null
  const chosenTarget = activeTarget || targets[0] || null
  const targetGridId = chosenTarget?.gridId || ownGridId
  const targetMinutes = chosenTarget?.minutes ?? null
  const isRadiated = Boolean(targetGridId && ownGridId && targetGridId !== ownGridId)

  const targetAccess = targetGridId && accessMap ? (accessMap.get(targetGridId) || null) : null
  const ownAccess = ownGridId && accessMap ? (accessMap.get(ownGridId) || null) : null

  const demandVehicles = toFiniteNonNegOrNull(targetAccess?.demandVehicles)
  const servedVehicles = toFiniteNonNegOrNull(targetAccess?.servedVehicles)
  const gapTotal = toFiniteNonNegOrNull(targetAccess?.gapVehicles ?? (isRadiated ? null : candidate.gapVehicles))
  const gapDc = toFiniteNonNegOrNull(targetAccess?.gapDc ?? (isRadiated ? null : candidate.gapDc))
  const gapAc = toFiniteNonNegOrNull(targetAccess?.gapAc ?? (isRadiated ? null : candidate.gapAc))
  const gClass = targetAccess?.gClass || (isRadiated ? null : candidate.gClass) || null

  const totalCap = toFiniteNonNegOrNull(candidate.serviceCapacityVehicles)
  const dcCap = toFiniteNonNegOrNull(candidate.dcServiceCapacityVehicles)
  const acCap = toFiniteNonNegOrNull(candidate.acServiceCapacityVehicles)

  let remDc = null
  let remAc = null
  let coveredTotal = null
  let remTotal = null

  if (gapDc !== null && gapAc !== null && (dcCap !== null || acCap !== null)) {
    const effDcCap = dcCap ?? 0
    const effAcCap = acCap ?? 0
    const dcCovered = Math.min(gapDc, effDcCap)
    const acCovered = Math.min(gapAc, effAcCap)
    remDc = Math.max(0, gapDc - dcCovered)
    remAc = Math.max(0, gapAc - acCovered)
    if (gapTotal !== null) {
      coveredTotal = Math.min(gapTotal, dcCovered + acCovered)
      remTotal = Math.max(0, gapTotal - coveredTotal)
    }
  } else if (gapTotal !== null && totalCap !== null) {
    coveredTotal = Math.min(gapTotal, totalCap)
    remTotal = Math.max(0, gapTotal - coveredTotal)
  }

  // 标准 1：总缺口闭合
  let totalCheck
  if (gapTotal === null || coveredTotal === null) {
    totalCheck = { key: 'total_gap', label: '总缺口闭合', status: 'pending', detail: '缺口或站点能力待核' }
  } else if (remTotal <= 0.05) {
    totalCheck = { key: 'total_gap', label: '总缺口闭合', status: 'ok', detail: `已补足 ${gapTotal.toFixed(1)} 辆缺口` }
  } else {
    totalCheck = { key: 'total_gap', label: '总缺口闭合', status: 'warn', detail: `还差 ${remTotal.toFixed(1)} 辆未补上` }
  }

  // 标准 2：快慢充通道匹配
  let channelCheck
  if (gapDc === null || gapAc === null || (dcCap === null && acCap === null)) {
    channelCheck = { key: 'channel_match', label: '快慢充通道匹配', status: 'pending', detail: '快慢充细分能力待核' }
  } else if (remDc <= 0.05 && remAc <= 0.05) {
    channelCheck = { key: 'channel_match', label: '快慢充通道匹配', status: 'ok', detail: '快充与慢充短板均已补齐' }
  } else {
    const missingParts = []
    if (remDc > 0.05) missingParts.push(`快充 ${remDc.toFixed(1)} 辆`)
    if (remAc > 0.05) missingParts.push(`慢充 ${remAc.toFixed(1)} 辆`)
    const slowNote = remAc > 0.05 && (acCap ?? 0) <= 0.01 ? '（纯快充无法替代慢充刚需）' : ''
    channelCheck = {
      key: 'channel_match',
      label: '快慢充通道匹配',
      status: 'warn',
      detail: `缺 ${missingParts.join(' / ')}${slowNote}`,
    }
  }

  // 标准 3：10kV 配变容量
  const loadKva = toFiniteNonNegOrNull(candidate.transformerLoadKva ?? stationConfig?.transformerKva)
  const capKva = toFiniteNonNegOrNull(candidate.transformerCapacityKva)
  let powerCheck
  if (loadKva === null) {
    powerCheck = { key: 'transformer_cap', label: '10kV 配变容量', status: 'pending', detail: '配变负荷待核' }
  } else if (capKva !== null) {
    const ok = loadKva <= capKva + 1e-6
    powerCheck = {
      key: 'transformer_cap',
      label: '10kV 配变容量',
      status: ok ? 'ok' : 'warn',
      detail: `需 ${Math.round(loadKva)} kVA ${ok ? '≤' : '>'} 可用 ${Math.round(capKva)} kVA`,
    }
  } else {
    const ok = loadKva <= 1000
    powerCheck = {
      key: 'transformer_cap',
      label: '10kV 配变容量',
      status: ok ? 'ok' : 'warn',
      detail: `需 ${Math.round(loadKva)} kVA${ok ? '（常规台区参考 ≤1000 kVA）' : '（建议核验 10kV 增容）'}`,
    }
  }

  const checks = [totalCheck, channelCheck, powerCheck]
  const allSatisfied = checks.every(c => c.status === 'ok')
  const hasWarn = checks.some(c => c.status === 'warn')
  const overallStatus = allSatisfied ? 'ok' : (hasWarn ? 'warn' : 'pending')

  const closurePct = gapTotal !== null && gapTotal > 0 && coveredTotal !== null
    ? Math.min(100, Math.round((coveredTotal / gapTotal) * 100))
    : (gapTotal === 0 ? 100 : null)
  const coverageAfterPct = demandVehicles !== null && demandVehicles > 0 && servedVehicles !== null && coveredTotal !== null
    ? Math.min(100, Math.round(((servedVehicles + coveredTotal) / demandVehicles) * 100))
    : null

  const ownClassLabel = ownAccess?.gClass === 'G5'
    ? 'G5 充裕'
    : (ownAccess?.gClass === 'G4' ? 'G4 平衡' : (ownAccess?.gClass || ''))
  const note = isRadiated
    ? `落点 ${ownGridId}${ownClassLabel ? ` 本身 ${ownClassLabel}` : ''}，${targetMinutes != null ? `${targetMinutes.toFixed(1)} 分辐射补` : '辐射补'}目标缺口格 ${targetGridId}。`
    : ''

  return {
    targetGridId,
    ownGridId,
    targetMinutes,
    isRadiated,
    note,
    gClass,
    gLabel: gClass === 'G1' ? 'G1 高需盲区' : (gClass === 'G2' ? 'G2 高需低供' : (gClass === 'G3' ? 'G3 低需盲区' : (gClass === 'G4' ? 'G4 平衡' : (gClass === 'G5' ? 'G5 充裕' : '待核')))),
    demandVehicles,
    servedVehicles,
    gapTotal,
    gapDc,
    gapAc,
    coveredTotal,
    remTotal,
    remDc,
    remAc,
    checks,
    overallStatus,
    allSatisfied,
    closurePct,
    coverageAfterPct,
  }
}
