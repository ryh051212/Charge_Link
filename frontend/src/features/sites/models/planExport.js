// 选址方案纯前端导出工具（A1）：
// 将 PostgreSQL 返回的方案对象与 snapshot 快照序列化为结构化 JSON 或 Excel 兼容的 UTF-8 BOM CSV。

import { coverageLabel, coverageReportRows, formatGain } from './planCoverage.js'

const CSV_HEADERS = [
  '方案ID',
  '方案名称',
  '情景',
  '车程阈值(分钟)',
  '预算站数',
  '覆盖率',
  '站点ID',
  '站点名称',
  '站点类型',
  '经度',
  '纬度',
  '备注',
  '覆盖口径',
  '建前 / 建后 / 总量与增益',
  '所属研究区',
]

function formatCoverageText(rate) {
  if (rate == null || !Number.isFinite(Number(rate))) return '未计算'
  return `${(Number(rate) * 100).toFixed(1)}%`
}

function escapeCsvCell(value) {
  const text = value == null ? '' : String(value)
  // 包含逗号、双引号或换行时用双引号包裹，并将内部双引号双写转义
  if (/[",\r\n]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`
  }
  return text
}

// 统一整理导出用的站点清单：优先读取 snapshot.candidates 的坐标与站型，缺省时用 selected_candidate_ids 兜底
function normalizePlanCandidates(plan) {
  const snapshot = plan?.snapshot && typeof plan.snapshot === 'object' ? plan.snapshot : {}
  const snapCandidates = Array.isArray(snapshot.candidates) ? snapshot.candidates : []
  const byId = new Map(
    snapCandidates
      .filter(item => item && item.id)
      .map(item => [String(item.id), item]),
  )

  const selectedIds = Array.isArray(plan?.selected_candidate_ids) ? plan.selected_candidate_ids : []
  const orderedIds = selectedIds.length > 0
    ? selectedIds.map(id => String(id))
    : [...byId.keys()]

  return orderedIds.map((id) => {
    const detail = byId.get(id) || {}
    const coords = Array.isArray(detail.coordinates) && detail.coordinates.length >= 2
      ? detail.coordinates
      : null
    const cfg = detail.stationConfig || snapshot.stationConfig || null
    const tierLabel = cfg?.tierLabel
      || (cfg?.tier === 'super' || cfg?.tier === 'hub'
        ? '超充站'
        : cfg?.tier === 'standard'
          ? '快充站'
          : cfg?.tier === 'micro'
            ? '微型站'
            : (cfg?.tier || (detail.isCustom ? '自定义站点' : '预设候选点')))

    return {
      id,
      name: detail.name || id,
      type: detail.isCustom ? `自定义(${tierLabel})` : tierLabel,
      lng: coords ? Number(coords[0]).toFixed(6) : '',
      lat: coords ? Number(coords[1]).toFixed(6) : '',
      gunCount: cfg?.gunCount ?? null,
      gunPowerKw: cfg?.gunPowerKw ?? null,
    }
  })
}

export function buildPlanExportPayload(plan) {
  const candidates = normalizePlanCandidates(plan)
  return {
    exported_at: new Date().toISOString(),
    id: plan?.id ?? null,
    region: plan?.region || '',
    name: plan?.name || '',
    scenario: plan?.scenario || '',
    threshold_minutes: plan?.threshold_minutes ?? 10,
    max_stations: plan?.max_stations ?? 5,
    coverage_rate: plan?.coverage_rate ?? null,
    coverage_pct: formatCoverageText(plan?.coverage_rate),
    selected_candidate_ids: Array.isArray(plan?.selected_candidate_ids) ? plan.selected_candidate_ids : [],
    candidates,
    note: plan?.note || '',
    created_at: plan?.created_at || '',
    snapshot: plan?.snapshot && typeof plan.snapshot === 'object' ? plan.snapshot : {},
  }
}

export function serializePlanToJson(plan) {
  return JSON.stringify(buildPlanExportPayload(plan), null, 2)
}

export function serializePlanToCsv(plan) {
  const payload = buildPlanExportPayload(plan)
  const rows = payload.candidates.length > 0
    ? payload.candidates
    : [{ id: '', name: '', type: '', lng: '', lat: '' }]

  const coverage = payload.snapshot.coverage
  const details = coverageReportRows(coverage, {}).map(row =>
    `${row.label}：${row.detail}（${formatGain(row.gain)}）`).join('；')
  const lines = [
    CSV_HEADERS.map(escapeCsvCell).join(','),
    ...rows.map((cand) => [
      payload.id ?? '',
      payload.name,
      payload.scenario,
      payload.threshold_minutes,
      payload.max_stations,
      payload.coverage_pct,
      cand.id,
      cand.name,
      cand.type,
      cand.lng,
      cand.lat,
      payload.note,
      coverageLabel(coverage?.basis),
      details,
      payload.region,
    ].map(escapeCsvCell).join(',')),
  ]

  // 前置 UTF-8 BOM，防止 Windows Excel 直接打开中文列名与备注时乱码
  return `\uFEFF${lines.join('\r\n')}`
}

export function sanitizeExportFilename(name, ext) {
  const safeBase = String(name || 'chargelink-plan')
    .trim()
    .replace(/[\\/:*?"<>|]+/g, '_')
    .slice(0, 60) || 'chargelink-plan'
  return `${safeBase}.${ext}`
}

export function downloadPlanReport(plan, format) {
  const isCsv = format === 'csv'
  const content = isCsv ? serializePlanToCsv(plan) : serializePlanToJson(plan)
  const mimeType = isCsv ? 'text/csv;charset=utf-8;' : 'application/json;charset=utf-8;'
  const filename = sanitizeExportFilename(`plan_${plan?.id ?? 'draft'}_${plan?.name || '方案'}`, isCsv ? 'csv' : 'json')

  const blob = new Blob([content], { type: mimeType })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
  URL.revokeObjectURL(url)
}
