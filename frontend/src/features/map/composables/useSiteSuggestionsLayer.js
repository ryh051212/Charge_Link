import { watch } from 'vue'
import { toMapCoordinate } from '../config/basemaps.js'

// 市民建站建议「民意参考层」：仅使用后端转换输出的 WGS84 坐标绘制，
// 原始 GCJ-02 坐标不直接上屏，也不参与选址模型评分。

const SUGGESTION_COLOR = '#e11d48'
const CONSENSUS_COLOR = '#d97706'
const MAX_SUGGESTION_RADIUS_M = 1000

function escapeHtml(text) {
  return String(text ?? '').replace(/[&<>"']/g, ch => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[ch]))
}

// 严格读取后端转换后的 WGS84 经纬度，拒绝 null / 空串 / 布尔值与越界数值。
function readWgs84Coord(record) {
  const rawLng = record?.wgs84_lng
  const rawLat = record?.wgs84_lat
  if (rawLng == null || rawLat == null || rawLng === '' || rawLat === '') return null
  if (typeof rawLng === 'boolean' || typeof rawLat === 'boolean') return null
  const lng = Number(rawLng)
  const lat = Number(rawLat)
  if (!Number.isFinite(lng) || !Number.isFinite(lat)) return null
  if (lng < -180 || lng > 180 || lat < -90 || lat > 90) return null
  return [lng, lat]
}

function readRadiusMeters(record) {
  const raw = record?.radius
  if (raw == null || raw === '' || typeof raw === 'boolean') return 0
  const value = Number(raw)
  if (!Number.isFinite(value) || value <= 0) return 0
  return Math.min(MAX_SUGGESTION_RADIUS_M, value)
}

function normalizeSnapshot(value) {
  if (Array.isArray(value)) {
    return { items: value, references: [], hotClusters: [] }
  }
  if (!value || typeof value !== 'object') {
    return { items: [], references: [], hotClusters: [] }
  }
  return {
    items: Array.isArray(value.items) ? value.items : [],
    references: Array.isArray(value.references) ? value.references : [],
    hotClusters: Array.isArray(value.hot_clusters) ? value.hot_clusters : [],
  }
}

// 合并 hot_clusters 与 references 得到去重后的共识点，并关联到建议记录供点击回调。
function collectConsensusPoints({ references, hotClusters }, itemsById) {
  const byKey = new Map()
  const remember = (coord, ids, count) => {
    if (!coord) return
    const key = `${coord[0].toFixed(6)},${coord[1].toFixed(6)}`
    const exists = byKey.get(key)
    const entry = exists || { lng: coord[0], lat: coord[1], ids: new Set(), count: 0 }
    for (const id of ids) {
      if (id != null) entry.ids.add(String(id))
    }
    if (Number.isFinite(count) && count > entry.count) entry.count = count
    byKey.set(key, entry)
  }

  for (const cluster of hotClusters) {
    const coord = readWgs84Coord(cluster)
    if (!coord) continue
    const ids = Array.isArray(cluster.ids) ? cluster.ids : []
    remember(coord, ids, Number(cluster.count))
  }
  for (const reference of references) {
    const coord = readWgs84Coord(reference)
    if (!coord) continue
    remember(coord, [reference.a, reference.b], 0)
  }

  const points = []
  for (const entry of byKey.values()) {
    const sources = new Set()
    for (const id of entry.ids) {
      const item = itemsById.get(id)
      sources.add(item?.source ?? id)
    }
    // 与后端 hot_clusters 口径一致：同一来源多个建议只计一次共识人数。
    const count = Math.max(entry.count, sources.size)
    if (count < 2) continue
    const linkedItem = [...entry.ids]
      .map(id => itemsById.get(id))
      .find(Boolean) || null
    points.push({ lng: entry.lng, lat: entry.lat, count, linkedItem })
  }
  return points
}

/**
 * 在 2D 地图上渲染市民建站建议圆圈、建议点与共识点参考层。
 * 主地图使用高德 JS API（GCJ-02 底图），因此先把后端输出的 WGS84 经 toMapCoordinate 纠偏后上屏；
 * 所有覆盖物统一登记并在隐藏、切页、卸载时安全移除。
 */
export function useSiteSuggestionsLayer({
  getMap,
  getAMap,
  isUnmounted,
  activeTab,
  is3DMode,
  mapReady,
  visible,
  suggestions,
  onSelectSuggestion,
}) {
  let overlays = []
  let disposed = false

  function clearSiteSuggestions() {
    const map = getMap()
    if (overlays.length > 0) {
      for (const overlay of overlays) {
        try {
          overlay?.setMap?.(null)
        } catch {
          // 地图销毁期间忽略已失效覆盖物
        }
      }
      if (map) {
        try {
          map.remove(overlays)
        } catch {
          // 地图销毁期间静默忽略
        }
      }
    }
    overlays = []
  }

  function handleSelect(item, event) {
    event?.originEvent?.stopPropagation?.()
    if (item) onSelectSuggestion?.(item)
  }

  function renderSiteSuggestions() {
    clearSiteSuggestions()
    if (disposed || isUnmounted?.()) return
    if (activeTab && activeTab() !== 'sites') return
    if (visible && !visible()) return
    if (is3DMode?.value) return
    if (mapReady && !mapReady()) return

    const map = getMap()
    const AMapRef = getAMap()
    if (!map || !AMapRef) return

    const snapshot = normalizeSnapshot(suggestions?.())
    const items = snapshot.items.filter(item => item && readWgs84Coord(item))
    if (items.length === 0) return

    const itemsById = new Map()
    for (const item of items) {
      if (item.id != null) itemsById.set(String(item.id), item)
    }

    const nextOverlays = []
    for (const item of items) {
      const coord = readWgs84Coord(item)
      const center = toMapCoordinate(coord, 'street')
      const radius = readRadiusMeters(item)

      if (radius > 0) {
        const circle = new AMapRef.Circle({
          center,
          radius,
          fillColor: SUGGESTION_COLOR,
          fillOpacity: 0.12,
          strokeColor: SUGGESTION_COLOR,
          strokeOpacity: 0.78,
          strokeWeight: 1.5,
          strokeStyle: 'dashed',
          zIndex: 128,
          bubble: true,
        })
        circle.on('click', event => handleSelect(item, event))
        nextOverlays.push(circle)
      }

      const name = String(item.name || '').trim() || '未命名建议'
      const othersRaw = Number(item.others)
      const others = Number.isFinite(othersRaw) && othersRaw > 0 ? othersRaw : 0
      const consensusText = others > 0 ? ` ×${others}` : ''
      const marker = new AMapRef.Marker({
        position: center,
        anchor: 'bottom-center',
        offset: new AMapRef.Pixel(0, -8),
        zIndex: 142,
        cursor: 'pointer',
        bubble: false,
        content: `
          <div title="${escapeHtml(`${name} · 民意参考层（GCJ-02 原始坐标经后端转换为 WGS84 显示）`)}" style="display:inline-flex;align-items:center;gap:3px;max-width:176px;padding:2px 7px;border-radius:999px;background:#fff1f2;border:1.2px solid ${SUGGESTION_COLOR};color:#be123c;font-size:10.5px;font-weight:700;box-shadow:0 3px 10px rgba(225,29,72,0.16);white-space:nowrap;">
            <span style="flex-shrink:0;opacity:.78;">民意</span>
            <span style="overflow:hidden;text-overflow:ellipsis;">${escapeHtml(name)}${consensusText}</span>
          </div>
        `,
      })
      marker.on('click', event => handleSelect(item, event))
      nextOverlays.push(marker)
    }

    for (const point of collectConsensusPoints(snapshot, itemsById)) {
      const marker = new AMapRef.Marker({
        position: toMapCoordinate([point.lng, point.lat], 'street'),
        anchor: 'center',
        zIndex: 150,
        cursor: point.linkedItem ? 'pointer' : 'default',
        bubble: false,
        content: `
          <div title="共识点 ×${point.count} · 民意参考层" style="display:inline-flex;align-items:center;gap:3px;padding:2px 7px;border-radius:999px;background:#fffbeb;border:1.2px solid ${CONSENSUS_COLOR};color:#b45309;font-family:inherit;font-size:10.5px;font-weight:700;box-shadow:0 3px 10px rgba(180,83,9,0.18);white-space:nowrap;">
            <span aria-hidden="true">◆</span>
            <span>共识 ×${point.count}</span>
          </div>
        `,
      })
      if (point.linkedItem) {
        marker.on('click', event => handleSelect(point.linkedItem, event))
      }
      nextOverlays.push(marker)
    }

    if (nextOverlays.length > 0) {
      map.add(nextOverlays)
      overlays = nextOverlays
    }
  }

  watch(
    () => [
      visible?.() ?? true,
      activeTab ? activeTab() : 'sites',
      Boolean(is3DMode?.value),
      mapReady ? mapReady() : true,
      suggestions?.(),
    ],
    () => {
      renderSiteSuggestions()
    },
    { deep: true },
  )

  function dispose() {
    disposed = true
    clearSiteSuggestions()
  }

  return {
    renderSiteSuggestions,
    clearSiteSuggestions,
    dispose,
  }
}
