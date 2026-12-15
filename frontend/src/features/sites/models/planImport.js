// 选址方案 JSON 导入解析（纯函数，无 Vue / DOM 依赖）：
// 把 planExport.js 导出的方案 JSON 校验并整理成 POST /api/plans 的请求体，字段非法时抛出中文错误。

const DEFAULT_SCENARIO = 'weekday_night'
const DEFAULT_THRESHOLD_MINUTES = 10
const MAX_NAME_LENGTH = 100
const MAX_NOTE_LENGTH = 500
const MAX_STATIONS_LIMIT = 20

function readText(value) {
  return typeof value === 'string' ? value.trim() : ''
}

// 解析导入文件文本，返回可直接入库的方案请求体与需要提示用户的告警列表
export function parsePlanImportJson(text) {
  let raw = null
  try {
    raw = JSON.parse(text)
  } catch {
    throw new Error('文件不是合法的 JSON，无法导入')
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('方案文件内容无效：顶层必须是对象')
  }

  const name = readText(raw.name)
  if (!name) {
    throw new Error('方案文件缺少方案名称（name）')
  }
  if (name.length > MAX_NAME_LENGTH) {
    throw new Error(`方案名称超过 ${MAX_NAME_LENGTH} 字，无法导入`)
  }

  const warnings = []

  const scenario = readText(raw.scenario)
  if (!scenario) {
    warnings.push(`文件未包含情景键，已按 ${DEFAULT_SCENARIO} 处理`)
  }

  const rawThreshold = Number(raw.threshold_minutes)
  let thresholdMinutes = DEFAULT_THRESHOLD_MINUTES
  if (Number.isFinite(rawThreshold) && rawThreshold > 0) {
    thresholdMinutes = rawThreshold
  } else if (raw.threshold_minutes != null) {
    warnings.push(`车程阈值无效，已按 ${DEFAULT_THRESHOLD_MINUTES} 分钟处理`)
  }

  const rawMaxStations = Number(raw.max_stations)
  let maxStations = 5
  if (Number.isFinite(rawMaxStations) && rawMaxStations >= 1) {
    maxStations = Math.min(MAX_STATIONS_LIMIT, Math.round(rawMaxStations))
    if (maxStations !== rawMaxStations) {
      warnings.push(`预算站数已收敛到 1–${MAX_STATIONS_LIMIT} 站范围内`)
    }
  } else if (raw.max_stations != null) {
    warnings.push('预算站数无效，已按 5 站处理')
  }

  const selectedCandidateIds = Array.isArray(raw.selected_candidate_ids)
    ? raw.selected_candidate_ids
      .filter(id => id !== null && id !== undefined)
      .map(id => String(id).trim())
      .filter(Boolean)
    : []

  const rawCoverage = raw.coverage_rate
  let coverageRate = null
  if (rawCoverage != null) {
    const num = Number(rawCoverage)
    if (Number.isFinite(num) && num >= 0 && num <= 1) {
      coverageRate = num
    } else {
      warnings.push('覆盖率不在 0–1 之间，已按未计算处理')
    }
  }

  let note = typeof raw.note === 'string' ? raw.note.trim() : ''
  if (note.length > MAX_NOTE_LENGTH) {
    note = note.slice(0, MAX_NOTE_LENGTH)
    warnings.push(`备注超过 ${MAX_NOTE_LENGTH} 字，已截断`)
  }

  const snapshot = raw.snapshot && typeof raw.snapshot === 'object' && !Array.isArray(raw.snapshot)
    ? raw.snapshot
    : {}

  return {
    plan: {
      region: readText(raw.region),
      name,
      scenario: scenario || DEFAULT_SCENARIO,
      threshold_minutes: thresholdMinutes,
      max_stations: maxStations,
      selected_candidate_ids: selectedCandidateIds,
      coverage_rate: coverageRate,
      note,
      snapshot,
    },
    warnings,
  }
}
