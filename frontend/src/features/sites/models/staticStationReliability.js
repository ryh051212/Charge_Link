// 老旧低效站静态标定双轨模型（纯函数，零 Vue / DOM 依赖）：
// 1. 人工或 CSV 静态标定的健康度分数（0–100）按 reliabilityFactor 折算长期可靠系数；
// 2. 与实时工单历史计算出的 longFactor 合并时，静态标定显式覆盖同站实时值；
// 3. 0 分是有效标定值，缺失分数必须与 0 分严格区分（null !== 0）。

import { reliabilityFactor } from '../../inbox/models/stationReliability.js'

const MIN_SCORE = 0
const MAX_SCORE = 100

export const STATIC_RELIABILITY_PRESETS = Object.freeze([
  Object.freeze({ key: 'severe', label: '严重老化', score: 45 }),
  Object.freeze({ key: 'frequent', label: '频繁故障', score: 58 }),
  Object.freeze({ key: 'mild', label: '轻度衰减', score: 64 }),
])

export const STATIC_RELIABILITY_CSV_TEMPLATE = [
  'station_id,station_name,score,note',
  'ST001,示例充电站,58,频繁故障',
  '',
].join('\n')

// 表头别名统一去掉空格、下划线与连字符后再匹配，兼容中英文与大小写。
const HEADER_ALIASES = {
  station_id: ['stationid', 'id', '站点id', '站点编号', '站号'],
  station_name: ['stationname', 'name', '站名', '站点名称', '站点名'],
  score: ['score', 'health', '健康度', '健康分', '分数', '评分'],
  note: ['note', 'remark', '备注', '说明'],
}

function normalizeHeader(text) {
  return String(text ?? '')
    .replace(/^\uFEFF/, '')
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, '')
}

function splitDelimitedLine(line, delimiter) {
  const cells = []
  let current = ''
  let quoted = false
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]
    if (quoted) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          current += '"'
          i += 1
        } else {
          quoted = false
        }
      } else {
        current += ch
      }
      continue
    }
    if (ch === '"') {
      quoted = true
    } else if (ch === delimiter) {
      cells.push(current)
      current = ''
    } else {
      current += ch
    }
  }
  cells.push(current)
  return cells.map(cell => cell.trim())
}

function resolveColumns(headerCells) {
  const columns = {}
  headerCells.forEach((cell, index) => {
    const key = normalizeHeader(cell)
    for (const [field, aliases] of Object.entries(HEADER_ALIASES)) {
      if (columns[field] === undefined && aliases.includes(key)) {
        columns[field] = index
      }
    }
  })
  return columns
}

/**
 * 解析静态标定 CSV：支持 UTF-8 BOM、逗号/制表符分隔、中英文表头与带引号单元格。
 * 站点匹配按 station_id 精确优先，其次按 station_name；score=0 为有效分数。
 */
export function parseStaticReliabilityCsv(csvText, stations = []) {
  const result = { matched: [], unmatched: [] }
  const lines = String(csvText ?? '').replace(/^\uFEFF/, '').split(/\r?\n/)
  const headerIndex = lines.findIndex(line => line.trim() !== '')
  if (headerIndex === -1) return result

  const headerLine = lines[headerIndex]
  const delimiter = headerLine.includes('\t') ? '\t' : ','
  const columns = resolveColumns(splitDelimitedLine(headerLine, delimiter))
  const hasStationColumn = columns.station_id !== undefined || columns.station_name !== undefined
  if (!hasStationColumn || columns.score === undefined) {
    result.unmatched.push({ line: headerIndex + 1, raw: headerLine, reason: '表头缺少站点标识或分数字段' })
    return result
  }

  const stationList = Array.isArray(stations) ? stations : []
  const byId = new Map()
  const byName = new Map()
  for (const station of stationList) {
    if (!station || station.id === undefined || station.id === null) continue
    byId.set(String(station.id), station)
    const name = String(station.name ?? '').trim()
    if (name && !byName.has(name)) byName.set(name, station)
  }

  for (let index = headerIndex + 1; index < lines.length; index += 1) {
    const raw = lines[index]
    if (!raw || raw.trim() === '') continue
    const cells = splitDelimitedLine(raw, delimiter)
    const read = field => (columns[field] !== undefined ? (cells[columns[field]] ?? '') : '')
    const csvId = read('station_id').trim()
    const csvName = read('station_name').trim()
    const scoreText = read('score').trim()
    const note = read('note').trim()
    const lineNumber = index + 1

    if (!csvId && !csvName) {
      result.unmatched.push({ line: lineNumber, raw, reason: '缺少站点标识' })
      continue
    }
    if (scoreText === '') {
      result.unmatched.push({ line: lineNumber, raw, reason: '缺少健康度分数' })
      continue
    }
    const score = Number(scoreText)
    if (!Number.isFinite(score)) {
      result.unmatched.push({ line: lineNumber, raw, reason: '健康度分数无效' })
      continue
    }
    if (score < MIN_SCORE || score > MAX_SCORE) {
      result.unmatched.push({ line: lineNumber, raw, reason: '健康度分数超出 0–100 范围' })
      continue
    }

    let station = csvId ? byId.get(csvId) : undefined
    if (!station && csvName) station = byName.get(csvName)
    if (!station) {
      result.unmatched.push({ line: lineNumber, raw, reason: '未匹配到当前站点集合' })
      continue
    }

    result.matched.push({
      stationId: String(station.id),
      stationName: String(station.name ?? csvName ?? station.id),
      score,
      factor: reliabilityFactor(score),
      note,
      source: 'csv',
    })
  }
  return result
}

function readManualScore(entry) {
  if (entry === null || entry === undefined) return null
  const raw = typeof entry === 'object' ? entry.score : entry
  if (raw === '' || raw === null || raw === undefined) return null
  const score = Number(raw)
  if (!Number.isFinite(score) || score < MIN_SCORE || score > MAX_SCORE) return null
  return score
}

/**
 * 合并两类长期可靠系数：
 * - liveScores[id].longFactor < 1：实时工单历史计算出的折减；
 * - manualById[id]：人工/CSV 静态标定，显式覆盖同站实时值（标定为健康分时移除实时折减）。
 */
export function mergeLongReliabilityFactors(liveScores = {}, manualById = {}) {
  const factorsById = {}
  let historyCount = 0
  const live = liveScores && typeof liveScores === 'object' ? liveScores : {}
  for (const [id, score] of Object.entries(live)) {
    const factor = score?.longFactor
    if (typeof factor === 'number' && Number.isFinite(factor) && factor < 1) {
      factorsById[id] = factor
      historyCount += 1
    }
  }

  let manualCount = 0
  const manual = manualById && typeof manualById === 'object' ? manualById : {}
  for (const [id, entry] of Object.entries(manual)) {
    const score = readManualScore(entry)
    if (score === null) continue
    const factor = reliabilityFactor(score)
    if (factor < 1) {
      factorsById[id] = factor
      manualCount += 1
    } else {
      delete factorsById[id]
    }
  }

  return {
    factorsById,
    counts: {
      history: historyCount,
      manual: manualCount,
      total: Object.keys(factorsById).length,
    },
  }
}
