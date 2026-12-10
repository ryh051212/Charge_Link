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

/**
 * 主地图「CL-OPS-STD v1.0 运营封锁跨模块联动标注层」：
 * - 服务分析（monitoring）：在地图上标注受封锁站点的 10 分钟覆盖收缩圈、警示标签与溢出分流弧线；
 * - 需求分析（demand）：仅对「累计封锁 ≥ 3 次」频繁不可用站点绘制 800m 需求受抑范围圈与折损标注（偶发封锁不绘制）；
 * - 新增选址（sites）：绘制融合「服务收缩 + 常障需求折损」的优先补盲联动圈与双因子标识。
 */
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
    if (tab !== 'monitoring' && tab !== 'demand' && tab !== 'sites') return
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

        const labelText = st.fullStationSealed
          ? '全站封锁'
          : (isOutage ? `重度封锁 -${st.coverageLossPct}%` : `封枪 ${st.sealedGuns}/${st.totalGuns} · 降容`)
        const tipDetail = st.fullStationSealed
          ? '全站封锁 · 10 分钟覆盖归零'
          : (isOutage ? `重度封锁 · 覆盖 -${st.coverageLossPct}%` : `封枪 ${st.sealedGuns}/${st.totalGuns} · 降容`)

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

        // 重度封锁站绘制溢出分流建议线至最近空闲接管站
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

    // 2. 需求分析：仅对「累计封锁 ≥ 3 次」频繁不可用站绘制 800m 需求受抑范围与浮标
    if (tab === 'demand') {
      const list = (impact.chronicDemandStations || []).slice(0, 10)
      for (const st of list) {
        if (!Number.isFinite(st.lng) || !Number.isFinite(st.lat)) continue
        const center = toMapCoordinate([st.lng, st.lat], 'street')

        nextOverlays.push(new AMap.Circle({
          center,
          radius: st.demandRadiusM || 800,
          fillColor: '#c026d3',
          fillOpacity: dark ? 0.14 : 0.08,
          strokeColor: '#a21caf',
          strokeOpacity: 0.88,
          strokeWeight: 2,
          strokeStyle: 'dashed',
          zIndex: 32,
          bubble: true,
        }))

        const marker = new AMap.Marker({
          position: center,
          anchor: 'bottom-center',
          offset: new AMap.Pixel(0, -14),
          zIndex: 156,
          cursor: 'pointer',
          bubble: false,
          content: `
            <div class="cl-ops-map-tag is-chronic" title="${escapeHtml(st.stationName)} · ${escapeHtml(st.demandReason)}">
              <span class="cl-ops-tag-dot"></span>
              <span>常障${st.sealCount}次 · 需求-${st.demandSuppressionPct}%</span>
            </div>
          `,
        })
        marker.on('click', (ev) => {
          ev?.originEvent?.stopPropagation?.()
          onFocusCoords?.({ lng: st.lng, lat: st.lat, zoom: 15.6 })
        })
        nextOverlays.push(marker)
      }
    }

    // 3. 新增选址：叠加服务收缩与常障替代双因子优先补盲圈
    if (tab === 'sites') {
      const seen = new Set()
      const targets = [
        ...(impact.chronicDemandStations || []),
        ...(impact.outageStations || []),
      ].filter((st) => {
        if (!st || seen.has(st.stationId)) return false
        seen.add(st.stationId)
        return true
      }).slice(0, 8)

      for (const st of targets) {
        if (!Number.isFinite(st.lng) || !Number.isFinite(st.lat)) continue
        const center = toMapCoordinate([st.lng, st.lat], 'street')
        const isDual = st.siteTriggerType === 'dual'
        const radius = isDual ? 1050 : (st.serviceAffected ? 1200 : 1000)

        nextOverlays.push(new AMap.Circle({
          center,
          radius,
          fillColor: isDual ? '#ea580c' : '#f59e0b',
          fillOpacity: dark ? 0.11 : 0.065,
          strokeColor: isDual ? '#c2410c' : '#d97706',
          strokeOpacity: 0.82,
          strokeWeight: 1.8,
          strokeStyle: 'dashed',
          zIndex: 26,
          bubble: true,
        }))

        const tagLabel = isDual
          ? '双因子补盲'
          : (st.serviceAffected ? '覆盖收缩补盲' : '常障替代补盲')
        const tipLabel = isDual
          ? '双因子优先补盲区（覆盖收缩 + 常障替代）'
          : (st.serviceAffected ? '封锁覆盖收缩补盲区' : '常障站点替代补盲区')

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
