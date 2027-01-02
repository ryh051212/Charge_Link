// 3D 勘探信息复制与派人实地核验纯数据拼装模块（零 DOM / Vue 依赖，便于单元测试与复用）

export const SITE_3D_SURVEY_CHECKLIST_OPTIONS = [
  '场地尺寸与车位实测',
  '用地权属与物业对接',
  '配电箱变与接入容量',
  '出入口动线与车流实拍',
  '周边既有充电站核验',
]

function toFiniteNumber(value) {
  if (value === null || value === undefined || value === '') return null
  const num = Number(value)
  return Number.isFinite(num) ? num : null
}

function resolveTargetCoordinates(candidate, cameraState) {
  const candCoords = candidate?.coordinates
  if (Array.isArray(candCoords) && candCoords.length >= 2) {
    const lng = toFiniteNumber(candCoords[0])
    const lat = toFiniteNumber(candCoords[1])
    if (lng !== null && lat !== null) return [lng, lat]
  }
  const camLng = toFiniteNumber(cameraState?.lng)
  const camLat = toFiniteNumber(cameraState?.lat)
  if (camLng !== null && camLat !== null) return [camLng, camLat]
  return null
}

function resolvePlannedGuns(stationConfig) {
  const gunCount = Math.max(1, Math.min(200, Math.round(Number(stationConfig?.gunCount) || 10)))
  const gunPowerKw = Math.max(7, Math.round(Number(stationConfig?.gunPowerKw) || 120))
  const mode = String(stationConfig?.chargeMode || '').toLowerCase()
  const acDc = String(stationConfig?.acDcType || '').toUpperCase()
  const isAc = mode === 'ac' || (!mode && acDc === 'AC')
  const isMixed = mode === 'mixed'
  let plannedDc = isAc ? 0 : gunCount
  let plannedAc = isAc ? gunCount : 0
  if (isMixed) {
    const rawDc = toFiniteNumber(stationConfig?.dcGuns)
    const rawAc = toFiniteNumber(stationConfig?.acGuns)
    if (rawDc !== null && rawAc !== null && rawDc >= 0 && rawAc >= 0 && (rawDc + rawAc) > 0) {
      plannedDc = Math.round(rawDc)
      plannedAc = Math.round(rawAc)
    } else {
      plannedDc = Math.max(1, Math.floor(gunCount / 2))
      plannedAc = Math.max(1, gunCount - plannedDc)
    }
  }
  return {
    gunCount,
    gunPowerKw,
    isAc,
    isMixed,
    tier: typeof stationConfig?.tier === 'string' ? stationConfig.tier : null,
    tierLabel: typeof stationConfig?.tierLabel === 'string' ? stationConfig.tierLabel : null,
    plannedDc,
    plannedAc,
  }
}

function normalizeStaffName(staff) {
  const raw = typeof staff === 'string' ? staff : (staff?.display_name || staff?.name || '')
  return String(raw).replace(/（.*?）/, '').trim()
}

/**
 * 组装提交给 POST /api/collab/surveys/dispatch 的外业实地核验请求体，
 * 保留当前 3D 镜头机位快照，方便协同台与手机勘察端回看同视角。
 */
export function buildSite3dDispatchPayload({
  candidate = null,
  stationConfig = null,
  cameraState = null,
  radiusM = 1000,
  headingDeg = 12,
  symbologyMode = 'fzone',
  landMode = null,
  maxBudgetWan = null,
  maxTransformerKva = null,
  maxQueueMinutes = null,
  staff = null,
  checklist = [],
  dueMin = 60,
  note = '',
  drawSummaries = [],
  regionId = 'weidu',
} = {}) {
  const coords = resolveTargetCoordinates(candidate, cameraState)
  const { plannedDc, plannedAc, gunCount, gunPowerKw, tier, tierLabel } = resolvePlannedGuns(stationConfig)
  const code = String(candidate?.code || 'P1').trim()
  const rawName = String(candidate?.shortName || candidate?.name || '拟建充电站').trim()
  const stationName = rawName.startsWith(code) ? rawName : `${code} · ${rawName}`
  const staffId = staff?.staff_id?.trim()
  if (!staffId || staff.role !== 'survey' || staff.status !== 'active') {
    throw new Error('请选择已启用的勘探人员')
  }
  const cleanStaff = staff.display_name || staff.username
  const cleanChecks = Array.isArray(checklist) && checklist.length > 0
    ? checklist.map(item => String(item).trim()).filter(Boolean)
    : ['场地尺寸与车位实测', '配电箱变与接入容量']
  const safeDueMin = Math.max(15, Math.min(240, Math.round(Number(dueMin) || 60)))

  const budgetCap = toFiniteNumber(maxBudgetWan)
  const transformerCap = toFiniteNumber(maxTransformerKva)
  const queueCap = toFiniteNumber(maxQueueMinutes)

  const noteParts = [`要求 ${safeDueMin} 分钟内到场`, `拟建 ${tierLabel ? `${tierLabel} ` : ''}${gunCount}枪×${gunPowerKw}kW`]
  if (budgetCap !== null) noteParts.push(`预算≤${budgetCap}万`)
  if (transformerCap !== null) noteParts.push(`配变≤${transformerCap}kVA`)
  if (queueCap !== null) noteParts.push(`排队≤${queueCap}分`)
  const trimmedNote = String(note || '').trim()
  if (trimmedNote) noteParts.push(trimmedNote)
  if (Array.isArray(drawSummaries) && drawSummaries.length > 0) {
    noteParts.push(`3D标注：${drawSummaries.slice(0, 3).join('；')}`)
  }

  const camLng = toFiniteNumber(cameraState?.lng) ?? coords?.[0] ?? null
  const camLat = toFiniteNumber(cameraState?.lat) ?? coords?.[1] ?? null
  const camZoom = toFiniteNumber(cameraState?.zoom)
  const camPitch = toFiniteNumber(cameraState?.pitch)
  const camBearing = toFiniteNumber(cameraState?.bearing)

  return {
    station_id: String(candidate?.id || candidate?.gridId || code).slice(0, 80),
    station_name: stationName.slice(0, 120),
    lng: coords ? Number(coords[0].toFixed(6)) : null,
    lat: coords ? Number(coords[1].toFixed(6)) : null,
    planned_dc: plannedDc,
    planned_ac: plannedAc,
    checklist: cleanChecks,
    pc_note: noteParts.join(' · ').slice(0, 500),
    assignee_staff_id: staffId,
    surveyor_id: cleanStaff.slice(0, 60),
    linked_task_id: '',
    spatial_snapshot: {
      source: 'site_local_3d',
      regionId: String(regionId || 'weidu'),
      candidateId: String(candidate?.id || ''),
      candidateCode: code,
      gridId: String(candidate?.gridId || ''),
      radiusM: Math.round(Number(radiusM) || 1000),
      headingDeg: Math.round(Number(headingDeg) || 0),
      symbologyMode: String(symbologyMode || 'fzone'),
      stationTier: tier,
      stationTierLabel: tierLabel,
      gunPowerKw,
      landMode: typeof landMode === 'string' && landMode.trim() ? landMode.trim() : null,
      maxBudgetWan: budgetCap,
      maxTransformerKva: transformerCap,
      maxQueueMinutes: queueCap,
      lng: camLng !== null ? Number(camLng.toFixed(6)) : null,
      lat: camLat !== null ? Number(camLat.toFixed(6)) : null,
      zoom: camZoom !== null ? Number(camZoom.toFixed(2)) : null,
      pitch: camPitch !== null ? Math.round(camPitch) : null,
      bearing: camBearing !== null ? Math.round(camBearing) : null,
      drawCount: Array.isArray(drawSummaries) ? drawSummaries.length : 0,
    },
  }
}

/**
 * 生成一键复制到剪贴板的 3D 勘探区域核验信息文本，便于直接转发给外业人员或项目群。
 */
export function buildSite3dExplorationCopyText({
  candidate = null,
  localImpact = null,
  stationConfig = null,
  cameraState = null,
  radiusM = 1000,
  staff = null,
  checklist = [],
  dueMin = 60,
  note = '',
  drawSummaries = [],
  surveyId = '',
} = {}) {
  const coords = resolveTargetCoordinates(candidate, cameraState)
  const { gunCount, gunPowerKw, isAc } = resolvePlannedGuns(stationConfig)
  const code = String(candidate?.code || localImpact?.anchorCode || 'P1').trim()
  const name = String(candidate?.shortName || candidate?.name || '拟建充电站').trim()
  const gridId = String(localImpact?.anchorGridId || candidate?.gridId || '').trim()
  const cleanStaff = staff
    ? (typeof staff === 'string'
        ? normalizeStaffName(staff)
        : `${normalizeStaffName(staff)}${staff.team ? `（${staff.team}）` : ''}`)
    : '待指派'
  const safeDueMin = Math.max(15, Math.min(240, Math.round(Number(dueMin) || 60)))
  const cleanChecks = Array.isArray(checklist) && checklist.length > 0
    ? checklist.join('、')
    : '场地尺寸与车位实测、配电箱变与接入容量'

  const lines = [
    '【ChargeLink 3D 勘探核验单】',
    `目标区域：${code} · ${name}${gridId ? `（网格 ${gridId} · ${Math.round(Number(radiusM) || 1000)}m 实景圈）` : ''}`,
    `中心坐标：${coords ? `${coords[0].toFixed(6)}, ${coords[1].toFixed(6)}（WGS84）` : '待定位'}`,
  ]

  const camZoom = toFiniteNumber(cameraState?.zoom)
  const camPitch = toFiniteNumber(cameraState?.pitch)
  const camBearing = toFiniteNumber(cameraState?.bearing)
  if (camZoom !== null || camPitch !== null || camBearing !== null) {
    const hdg = camBearing !== null ? `${Math.round(((camBearing % 360) + 360) % 360)}°` : '—'
    const pitch = camPitch !== null ? `${Math.round(camPitch)}°` : '—'
    const zoom = camZoom !== null ? `${camZoom.toFixed(1)}x` : '—'
    lines.push(`3D 机位：HDG ${hdg} · PITCH ${pitch} · ZOOM ${zoom}`)
  }

  lines.push(`拟建配置：${gunCount} 枪 × ${gunPowerKw}kW ${isAc ? '交流慢充' : '直流快充'}（总功率 ${gunCount * gunPowerKw}kW）`)
  lines.push(`派驻人员：${cleanStaff} · 要求 ${safeDueMin} 分钟内到场核验`)
  lines.push(`核验要点：${cleanChecks}`)

  const trimmedNote = String(note || '').trim()
  if (trimmedNote) {
    lines.push(`补充说明：${trimmedNote}`)
  }
  if (Array.isArray(drawSummaries) && drawSummaries.length > 0) {
    lines.push(`3D 标注测量：${drawSummaries.join('；')}`)
  }
  if (surveyId) {
    lines.push(`派单编号：${surveyId}`)
  }

  return lines.join('\n')
}
