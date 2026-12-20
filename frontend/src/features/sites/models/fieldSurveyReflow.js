// 外业硬核踏勘（N6/N7）纯函数模型：零 Vue / DOM 依赖，可独立单测。
// 约定：null !== 0 —— 定位偏移 0m 是有效值，增容附加 0 万元是有效值，缺失则不覆盖。

export const GEOFENCE_LIMIT_M = 25

export const SURVEY_REJECT_TAGS = [
  '误传封面',
  'GPS偏移超25m',
  '入口实拍不清晰',
  '踏勘信息不完整',
]

export const REPAIR_REJECT_TAGS = [
  '修后实拍不清晰',
  '缺少维修动作',
  '未核验枪位编号',
  '故障尚未排除',
]

const PLOT_MATCH_RADIUS_M = 150
const EARTH_RADIUS_M = 6371000
const TASK_TYPE_CANDIDATE_PLOT = 'candidate_plot'
const TASK_TYPE_EPC_QUICK = 'epc_quick'

/** 判定 GPS 定位偏移是否超出 25m 围栏；0m 属于围栏内，缺失不判定超限。 */
export function evaluateGeofence(gpsOffsetM) {
  if (gpsOffsetM === null || gpsOffsetM === undefined || gpsOffsetM === '') {
    return { exceeded: false, label: '未上报定位偏移' }
  }
  const offset = Number(gpsOffsetM)
  if (!Number.isFinite(offset)) {
    return { exceeded: false, label: '未上报定位偏移' }
  }
  if (offset > GEOFENCE_LIMIT_M) {
    return { exceeded: true, label: '超 25m 围栏' }
  }
  return { exceeded: false, label: '围栏内' }
}

function toFiniteNumberOrNull(value) {
  if (value === null || value === undefined || value === '' || typeof value === 'boolean') {
    return null
  }
  const num = Number(value)
  return Number.isFinite(num) ? num : null
}

function parsePlotSurvey(survey) {
  const raw = survey?.plot_survey ?? survey?.plotSurvey
  if (raw && typeof raw === 'object') return raw
  if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = JSON.parse(raw)
      return parsed && typeof parsed === 'object' ? parsed : {}
    } catch {
      return {}
    }
  }
  return {}
}

/** 从踏勘记录提取财务/配置回填建议；仅输出存在且非空的值，缺失不覆盖。 */
export function buildFinancePatchFromSurvey(survey) {
  const plot = parsePlotSurvey(survey)
  const patch = {}

  const gridUpgradeExtraWan = toFiniteNumberOrNull(plot.grid_upgrade_extra_wan)
  if (gridUpgradeExtraWan !== null && gridUpgradeExtraWan >= 0) {
    patch.gridUpgradeExtraWan = gridUpgradeExtraWan
  }

  const dcGuns = toFiniteNumberOrNull(plot.est_dc_bays)
  if (dcGuns !== null && dcGuns >= 0) {
    patch.dcGuns = dcGuns
  }

  const acGuns = toFiniteNumberOrNull(plot.est_ac_bays)
  if (acGuns !== null && acGuns >= 0) {
    patch.acGuns = acGuns
  }

  const propertyTypeRaw = plot.property_type
  const propertyType = typeof propertyTypeRaw === 'string' ? propertyTypeRaw.trim() : ''
  if (propertyType) {
    patch.propertyType = propertyType
  }

  return patch
}

function normalizeCoordinates(lng, lat) {
  const x = toFiniteNumberOrNull(lng)
  const y = toFiniteNumberOrNull(lat)
  if (x === null || y === null) return null
  return [x, y]
}

function candidateCoordinates(candidate) {
  if (!candidate || typeof candidate !== 'object') return null
  if (Array.isArray(candidate.coordinates) && candidate.coordinates.length >= 2) {
    return normalizeCoordinates(candidate.coordinates[0], candidate.coordinates[1])
  }
  return normalizeCoordinates(candidate.lng, candidate.lat)
}

function surveyCoordinates(survey) {
  if (!survey || typeof survey !== 'object') return null
  return normalizeCoordinates(survey.lng, survey.lat)
}

function distanceMeters(a, b) {
  const toRad = deg => (deg * Math.PI) / 180
  const dLat = toRad(b[1] - a[1])
  const dLng = toRad(b[0] - a[0])
  const lat1 = toRad(a[1])
  const lat2 = toRad(b[1])
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)))
}

function isCandidatePlotSurvey(survey) {
  return String(survey?.task_type || '').trim().toLowerCase() === TASK_TYPE_CANDIDATE_PLOT
}

/** 匹配候选点的 candidate_plot 踏勘记录：优先 station_id，其次坐标 150m 内最近一条。 */
export function matchCandidatePlotSurvey(candidate, surveys) {
  if (!candidate || !Array.isArray(surveys) || surveys.length === 0) return null
  const plotSurveys = surveys.filter(isCandidatePlotSurvey)
  if (plotSurveys.length === 0) return null

  const stationId = String(candidate.station_id || candidate.stationId || candidate.id || '').trim()
  if (stationId) {
    const stationHit = plotSurveys.find(item => String(item?.station_id || '').trim() === stationId)
    if (stationHit) return stationHit
  }

  const origin = candidateCoordinates(candidate)
  if (!origin) return null
  let nearest = null
  let nearestDist = Infinity
  for (const survey of plotSurveys) {
    const point = surveyCoordinates(survey)
    if (!point) continue
    const dist = distanceMeters(origin, point)
    if (dist <= PLOT_MATCH_RADIUS_M && dist < nearestDist) {
      nearest = survey
      nearestDist = dist
    }
  }
  return nearest
}

/** 筛选待审 EPC 速勘：epc_quick 且未驳回、未转候选（APPROVED）。 */
export function extractPendingEpcSurveys(surveys) {
  if (!Array.isArray(surveys)) return []
  return surveys.filter((survey) => {
    if (!survey || typeof survey !== 'object') return false
    const taskType = String(survey.task_type || '').trim().toLowerCase()
    if (taskType !== TASK_TYPE_EPC_QUICK) return false
    const status = String(survey.status || '').trim().toUpperCase()
    if (status === 'REJECTED' || status === 'APPROVED') return false
    return true
  })
}
