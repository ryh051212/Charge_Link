import { watch } from 'vue'
import { toMapCoordinate } from '../config/basemaps.js'

function escapeHtml(text) {
  return String(text ?? '').replace(/[&<>"']/g, ch => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[ch]))
}

function buildArcPathWgs84(start, end, steps = 24) {
  const [x1, y1] = start
  const [x2, y2] = end
  const dx = x2 - x1
  const dy = y2 - y1
  const dist = Math.hypot(dx, dy)
  if (!Number.isFinite(dist) || dist < 1e-6) return [start, end]
  const mx = (x1 + x2) / 2
  const my = (y1 + y2) / 2
  const bend = Math.min(0.01, Math.max(0.002, dist * 0.22))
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

// 服务图标注即时降容，选址图只标长期低可靠站。
export function useOperationalImpactOverlay({
  getMap,
  getAMap,
  isUnmounted,
  activeTab,
  is3DMode,
  darkTheme,
  operationalImpact,
  onSelectStation,
  onFocusCoords,
}) {
  let overlays = []

  function clearOverlays() {
    const map = getMap()
    if (overlays.length > 0) {
      for (const ov of overlays) {
        try {
          ov?.setMap?.(null)
        } catch {
          // 忽略已销毁覆盖物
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

  function renderOverlays() {
    clearOverlays()
    if (isUnmounted() || is3DMode.value) return
    const map = getMap()
    const AMap = getAMap()
    if (!map || !AMap) return

    const tab = activeTab()
    if (tab !== 'monitoring' && tab !== 'sites') return
    const impact = operationalImpact()
    if (!impact || !impact.hasAnyImpact) return

    const dark = Boolean(darkTheme())
    const nextOverlays = []

    // 1. 服务分析：标注 10 分钟覆盖收缩圈 + 封锁状态胶囊 + 溢出接管弧线
    if (tab === 'monitoring') {
      const list = (impact.serviceAffectedStations || []).slice(0, 10)
      for (const st of list) {
        if (!Number.isFinite(st.lng) || !Number.isFinite(st.lat)) continue
        const center = toMapCoordinate([st.lng, st.lat], 'street')
        const isOutage = st.serviceLevel === 'outage'

        nextOverlays.push(new AMap.Circle({
          center,
          radius: st.fullStationSealed ? 920 : (isOutage ? 680 : 420),
          fillColor: isOutage ? '#ef4444' : '#f59e0b',
          fillOpacity: dark ? (isOutage ? 0.14 : 0.10) : (isOutage ? 0.10 : 0.07),
          strokeColor: isOutage ? '#dc2626' : '#d97706',
          strokeOpacity: 0.82,
          strokeWeight: isOutage ? 2 : 1.5,
          strokeStyle: 'dashed',
          zIndex: 28,
          bubble: true,
        }))

        const labelText = st.fullStationSealed ? '全站封锁' : '有效能力 ' + st.capacityLabel
        const tipDetail = '停用 ' + st.sealedGuns + '/' + st.totalGuns + ' 枪 · 设备分 ' + st.reliability.equipment.toFixed(1)

        // 锚定在站点下方，与上方移动端红标（! DC-XX 封锁）上下分离防重叠，且胶囊仅显示简短状态不展示站名
        const marker = new AMap.Marker({
          position: center,
          anchor: 'top-center',
          offset: new AMap.Pixel(0, 12),
          zIndex: isOutage ? 158 : 148,
          cursor: 'pointer',
          bubble: false,
          content: `
            <div class="cl-ops-map-tag ${isOutage ? 'is-outage' : 'is-degraded'}" title="${escapeHtml(st.stationName)} · ${escapeHtml(tipDetail)}">
              <span class="cl-ops-tag-dot"></span>
              <span>${escapeHtml(labelText)}</span>
            </div>
          `,
        })
        marker.on('click', (ev) => {
          ev?.originEvent?.stopPropagation?.()
          onSelectStation?.(st)
        })
        nextOverlays.push(marker)

        // 重度封锁站绘制邻站承接建议线至最近空闲接管站
        if (isOutage && st.reliefStation?.station) {
          const toSt = st.reliefStation.station
          if (Number.isFinite(toSt.lng) && Number.isFinite(toSt.lat)) {
            const path = buildArcPathWgs84([st.lng, st.lat], [toSt.lng, toSt.lat])
              .map(pt => toMapCoordinate(pt, 'street'))
            nextOverlays.push(new AMap.Polyline({
              path,
              strokeColor: '#059669',
              strokeOpacity: 0.85,
              strokeWeight: 2.6,
              strokeStyle: 'dashed',
              strokeDasharray: [7, 5],
              showDir: true,
              zIndex: 126,
            }))
          }
        }
      }
    }

    if (tab === 'sites') {
      for (const st of impact.longTermStations) {
        if (!Number.isFinite(st.lng) || !Number.isFinite(st.lat)) continue
        const center = toMapCoordinate([st.lng, st.lat], 'street')
        const tagLabel = '长期可靠系数 ' + st.reliability.longFactor.toFixed(2)
        const tipLabel = '先比较旧站整改与新建成本，并检查可达备用站'
        const marker = new AMap.Marker({
          position: center,
          anchor: 'bottom-center',
          offset: new AMap.Pixel(0, -14),
          zIndex: 152,
          cursor: 'pointer',
          bubble: false,
          content: `
            <div class="cl-ops-map-tag is-sites" title="${escapeHtml(st.stationName)} · ${escapeHtml(tipLabel)}">
              <span class="cl-ops-tag-dot"></span>
              <span>${escapeHtml(tagLabel)}</span>
            </div>
          `,
        })
        marker.on('click', (ev) => {
          ev?.originEvent?.stopPropagation?.()
          onFocusCoords?.({ lng: st.lng, lat: st.lat, zoom: 15.2 })
        })
        nextOverlays.push(marker)
      }
    }

    if (nextOverlays.length > 0) {
      map.add(nextOverlays)
      overlays = nextOverlays
    }
  }

  watch(
    [() => activeTab(), () => is3DMode.value, () => darkTheme(), () => operationalImpact()],
    () => {
      renderOverlays()
    },
    { deep: false },
  )

  return {
    renderOverlays,
    clearOverlays,
  }
}
