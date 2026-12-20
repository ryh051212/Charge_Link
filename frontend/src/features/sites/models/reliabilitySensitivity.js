import { scoreNetwork } from '../../inbox/models/stationReliability.js'

const scenarios = [
  ['先验分 75', { prior: 75 }], ['先验分 85', { prior: 85 }],
  ['平滑项 2', { smoothing: 2 }], ['平滑项 8', { smoothing: 8 }],
  ['半衰期 15 天', { halfLifeDays: 15 }], ['半衰期 60 天', { halfLifeDays: 60 }],
]

// 按设备分降序，同分共享名次，避免将输入顺序变化误判为排名变化。
function ranking(stations, reports, now, options) {
  const scores = scoreNetwork(stations, reports, now, options)
  const rows = stations.map(({ id, name }) => ({ id, name, ...scores[id] }))
    .sort((a, b) => b.equipment - a.equipment)
  for (const [index, row] of rows.entries()) {
    const prev = rows[index - 1]
    row.rank = prev?.equipment === row.equipment ? prev.rank : index + 1
  }
  return rows
}

export function compareReliability(stations, reports, now) {
  const baseline = ranking(stations, reports, now, {})
  const byId = new Map(baseline.map(row => [row.id, row]))
  const rows = scenarios.map(([label, options]) => {
    const ranked = ranking(stations, reports, now, options)
    let changed = 0
    let maxShift = 0
    let example = ''
    let delta = 0
    for (const row of ranked) {
      const base = byId.get(row.id)
      delta += row.equipment - base.equipment
      const shift = Math.abs(row.rank - base.rank)
      if (shift) changed++
      if (shift > maxShift) {
        maxShift = shift
        example = row.name + ' · ' + base.rank + ' → ' + row.rank
      }
    }
    return { label, changed, maxShift, example, meanDelta: ranked.length ? delta / ranked.length : null }
  })
  return { rows, total: baseline.length, sampled: baseline.filter(row => !row.insufficient).length }
}
