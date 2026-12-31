// 计算两点间的二阶贝塞尔弧线点串（WGS84 坐标），供 2D 协同飞线与改道影响连线共用。

export function buildArcPathWgs84(start, end, stepsOrOptions = 26) {
  if (!Array.isArray(start) || !Array.isArray(end) || start.length < 2 || end.length < 2) {
    return []
  }
  const [x1, y1] = start
  const [x2, y2] = end
  const dx = x2 - x1
  const dy = y2 - y1
  const dist = Math.hypot(dx, dy)
  if (!Number.isFinite(dist) || dist < 1e-6) return [start, end]

  const isObj = typeof stepsOrOptions === 'object' && stepsOrOptions !== null
  const steps = Math.max(2, Math.floor(Number(isObj ? stepsOrOptions.steps : stepsOrOptions) || 26))
  const bendRatio = Number(isObj ? stepsOrOptions.bendRatio : undefined) || 0.24
  const minBend = Number(isObj ? stepsOrOptions.minBend : undefined) || 0.002
  const maxBend = Number(isObj ? stepsOrOptions.maxBend : undefined) || 0.01

  const mx = (x1 + x2) / 2
  const my = (y1 + y2) / 2
  const bend = Math.min(maxBend, Math.max(minBend, dist * bendRatio))
  const cx = mx - (dy / dist) * bend
  const cy = my + (dx / dist) * bend

  const pts = []
  for (let i = 0; i <= steps; i += 1) {
    const t = i / steps
    const inv = 1 - t
    pts.push([
      inv * inv * x1 + 2 * inv * t * cx + t * t * x2,
      inv * inv * y1 + 2 * inv * t * cy + t * t * y2,
    ])
  }
  return pts
}
