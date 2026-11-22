// POI 分类字典与筛选模型（纯 JS 模块，零 Vue/DOM 依赖）：
// 与 Cl资产整理/02_研究区基础数据/pois/pois.geojson 中的 5 个标准 category 字段一一对应。

export const POI_CATEGORIES = [
  { id: 'residential', label: '居住', color: '#7c6bd6' },
  { id: 'work', label: '工作', color: '#377bc1' },
  { id: 'commercial', label: '购物', color: '#e48a32' },
  { id: 'leisure', label: '休闲', color: '#209c83' },
  { id: 'public_service', label: '公共服务', color: '#cf6388' },
]

// 统计各分类 POI 数量；缺少或未知 category 不静默归入已知类别，单独记入 unknown
export function countPoiCategories(poiGeoJSON) {
  const counts = Object.fromEntries(POI_CATEGORIES.map(cat => [cat.id, 0]))
  let total = 0
  let unknown = 0

  const features = Array.isArray(poiGeoJSON?.features) ? poiGeoJSON.features : []
  for (const feature of features) {
    total += 1
    const category = feature?.properties?.category
    if (typeof category === 'string' && Object.hasOwn(counts, category)) {
      counts[category] += 1
    } else {
      unknown += 1
    }
  }

  return { counts, total, unknown }
}

// 生成 MapLibre 图层过滤表达式：仅展示当前已勾选的 POI 分类（全不选时返回空列表过滤隐藏全部点）
export function buildPoiCategoryFilter(enabledCategoryIds) {
  const safeIds = Array.isArray(enabledCategoryIds)
    ? enabledCategoryIds.filter(id => typeof id === 'string' && id.length > 0)
    : []
  return ['in', ['get', 'category'], ['literal', safeIds]]
}
