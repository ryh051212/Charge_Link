// 小范围 GCJ-02 同坐标比较。该距离只用于建议预览，最终状态由服务端返回。
export function distanceM(a, b) {
  const rad = Math.PI / 180
  const h = Math.sin((a.lat - b.lat) * rad / 2) ** 2
    + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin((a.lng - b.lng) * rad / 2) ** 2
  return 12742000 * Math.asin(Math.min(1, Math.sqrt(h)))
}

export function inspectArea(area, items, threshold = 60) {
  const others = new Set()
  const included = []
  const matches = []
  for (const item of items) {
    const metres = distanceM(area, item)
    if (area.radius && metres <= area.radius) included.push(item)
    if (item.mine || metres > (area.radius + item.radius || threshold)) continue
    matches.push(item)
    others.add(item.source)
  }
  return { matches, included, count: others.size }
}

export function uniqueReferences(data) {
  const byId = new Map(data.items.map(item => [item.id, item]))
  const points = new Map()
  for (const ref of data.references) {
    const a = byId.get(ref.a)
    const b = byId.get(ref.b)
    if (!a || !b || a.source === b.source) continue
    const key = ref.lng.toFixed(6) + ',' + ref.lat.toFixed(6)
    if (!points.has(key)) {
      points.set(key, { lng: ref.lng, lat: ref.lat, radius: 0, name: a.radius && !b.radius ? b.name : a.name, sources: new Set() })
    }
    const point = points.get(key)
    point.sources.add(a.source)
    point.sources.add(b.source)
  }
  return [...points.values()].map(({ sources, ...point }) => ({ ...point, count: sources.size }))
    .sort((a, b) => b.count - a.count)
}
