// 局部米制原点与 Blender 导出文件一致，使用 WGS84，不能重复加偏。
export const XCU_CENTER = [113.86325, 34.04525]
export const XCU_VIEWS = [
  { name: '全校', lng: XCU_CENTER[0], lat: 34.04474, zoom: 15.85, pitch: 46, bearing: -12 },
  { name: '逸夫图书馆', lng: 113.86308, lat: 34.04427, zoom: 18.43, pitch: 65, bearing: -17 },
  { name: '羽飞运动场', lng: 113.86726, lat: 34.04312, zoom: 17.55, pitch: 52, bearing: 24 },
  { name: '闻理路', lng: 113.86332, lat: 34.04521, zoom: 18.16, pitch: 60, bearing: 72 },
]

export function campusInView(bounds, zoom) {
  if (!bounds || zoom < 15.25) return false
  return bounds.getWest() < 113.86913 && bounds.getEast() > 113.85747
    && bounds.getSouth() < 34.04879 && bounds.getNorth() > 34.04166
}

// 立面仅携带建筑 id，必须对主体、投影和窗带应用相同的排除条件。
export function campusBuildingIds(buildings) {
  const ids = []
  for (const { properties } of buildings.features) {
    if (properties.cat === 'xcu_preserved' && properties.cl === '许昌学院') {
      ids.push(properties.id)
    }
  }
  return ids
}
