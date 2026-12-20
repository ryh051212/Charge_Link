// 车主上报列表的三个固定短编号与魏都区 S04 对照，避免同一商场多座站串单。
const ownerStationIds = new Map([
  ['heneng', 'amap:B0MBTCD0LN'],
  ['xpeng', 'amap:B0IAFZ7NQR'],
  ['tesla', 'amap:B0I1NS8N4O'],
])

export function canonicalStationId(value) {
  const id = String(value ?? '').trim()
  return ownerStationIds.get(id) ?? id
}
