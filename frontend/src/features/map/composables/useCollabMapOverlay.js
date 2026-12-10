import { watch } from 'vue'
import { toMapCoordinate } from '../config/basemaps.js'
import {
  extractStationCoord,
  findStationInList,
  normalizeBayCode,
} from '../../service/composables/useMobileCollabState.js'

function escapeHtml(text) {
  return String(text ?? '').replace(/[&<>"']/g, ch => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[ch]))
}

/**
 * 计算两点间的优雅二阶贝塞尔曲线点串（用于在 2D 地图上绘制红站 -> 绿站动态改道飞线）。
 */
function buildArcPathWgs84(start, end, steps = 28) {
  const [x1, y1] = start
  const [x2, y2] = end
  const dx = x2 - x1
  const dy = y2 - y1
  const dist = Math.hypot(dx, dy)
  if (!Number.isFinite(dist) || dist < 1e-6) return [start, end]
  const mx = (x1 + x2) / 2
  const my = (y1 + y2) / 2
  const bend = Math.min(0.012, Math.max(0.0022, dist * 0.24))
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
 * 服务监控 2D 地图「双端实时协同态势层」：
 * 1. 移动端实况封枪告警脉冲点（点击直接聚焦站点并打开单站详情抽屉）；
 * 2. PC -> 车主活跃动态改道飞线（原站红点 -> 目标站绿点弧线 + 中点省时/削峰券/回执状态胶囊）。
 */
export function useCollabMapOverlay({
  getMap,
  getAMap,
  isUnmounted,
  isMonitoringTab,
  isInboxTab = null,
  is3DMode,
  stationsList,
  collabOverlay,
  onSelectStation,
}) {
  let overlays = []

  function clearOverlays() {
    const map = getMap()
    if (overlays.length > 0) {
      for (const ov of overlays) {
        try {
          ov?.setMap?.(null)
        } catch {
          // 忽略已卸载覆盖物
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
    if (isUnmounted()) return
    const showCollab = Boolean(isMonitoringTab.value || isInboxTab?.value)
    if (!showCollab || is3DMode.value) return
    const map = getMap()
    const AMap = getAMap()
    if (!map || !AMap) return

    const ctx = collabOverlay() || {}
    const openReports = Array.isArray(ctx.openFaultReports) ? ctx.openFaultReports : []
    const activeDispatch = ctx.activeDispatch || null
    const bayLocks = Array.isArray(ctx.bayLocks) ? ctx.bayLocks : []
    const fieldSurveys = Array.isArray(ctx.fieldSurveys) ? ctx.fieldSurveys : []
    const stations = stationsList.value || []
    const nextOverlays = []

    // 1. 聚合未解决的移动端封枪告警，按站点去重展示脉冲标记
    const faultByKey = new Map()
    for (const rep of openReports) {
      if (!rep || rep.status === 'resolved' || String(rep.dispatch_stage || '').toUpperCase() === 'RESOLVED') {
        continue
      }
      const matchedStation = findStationInList(stations, rep)
      const coord = extractStationCoord(matchedStation)
        || (Number.isFinite(Number(rep.lng)) && Number.isFinite(Number(rep.lat))
          ? [Number(rep.lng), Number(rep.lat)]
          : null)
      if (!coord) continue
      const key = matchedStation ? `st:${matchedStation.id}` : `pt:${coord[0].toFixed(4)},${coord[1].toFixed(4)}`
      const bay = normalizeBayCode(rep.bay_id || 'D01')
      if (!faultByKey.has(key)) {
        faultByKey.set(key, {
          station: matchedStation,
          coord,
          bays: [bay],
          stationName: matchedStation?.name || rep.station_name || '告警站点',
          ticketCode: rep.ticket_code || `#${rep.id}`,
        })
      } else {
        const entry = faultByKey.get(key)
        if (!entry.bays.includes(bay)) entry.bays.push(bay)
      }
    }

    for (const item of faultByKey.values()) {
      const mapCoord = toMapCoordinate(item.coord)
      const bayText = item.bays.length > 1 ? `${item.bays[0]} 等${item.bays.length}枪` : item.bays[0]
      const marker = new AMap.Marker({
        position: mapCoord,
        anchor: 'bottom-center',
        offset: new AMap.Pixel(0, -14),
        zIndex: 165,
        cursor: 'pointer',
        bubble: false,
        content: `
          <div class="cl-map-fault-pin" title="${escapeHtml(item.stationName)} · ${escapeHtml(bayText)} 移动端实况封锁（点击查看与解封）">
            <span class="cl-map-fault-pulse"></span>
            <span class="cl-map-fault-badge">! ${escapeHtml(bayText)} 封锁</span>
          </div>
        `,
      })
      marker.on('click', (ev) => {
        ev?.originEvent?.stopPropagation?.()
        if (item.station) {
          onSelectStation?.(item.station)
        }
      })
      nextOverlays.push(marker)
    }

    // 1.5 车主预约锁桩标记（琥珀色徽标，避免与运维红标视觉冲突）
    for (const lk of bayLocks) {
      if (!lk || String(lk.status || '').toUpperCase() !== 'ACTIVE') continue
      const matchedStation = findStationInList(stations, lk)
      const coord = extractStationCoord(matchedStation)
        || (Number.isFinite(Number(lk.spatial_snapshot?.lng)) && Number.isFinite(Number(lk.spatial_snapshot?.lat))
          ? [Number(lk.spatial_snapshot.lng), Number(lk.spatial_snapshot.lat)]
          : null)
      if (!coord) continue
      const lockMarker = new AMap.Marker({
        position: toMapCoordinate(coord),
        anchor: 'bottom-center',
        offset: new AMap.Pixel(0, -14),
        zIndex: 164,
        cursor: 'pointer',
        bubble: false,
        content: `
          <div style="display:inline-flex;align-items:center;gap:4px;padding:3px 8px;border-radius:999px;background:#fffbeb;border:1.5px solid #d97706;color:#b45309;font-size:11px;font-weight:700;box-shadow:0 4px 12px rgba(180,83,9,0.22);white-space:nowrap;" title="车主预约锁桩：${escapeHtml(lk.station_name)} ${escapeHtml(lk.bay_id)}（${escapeHtml(lk.plate)}）">
            <span>锁 ${escapeHtml(normalizeBayCode(lk.bay_id))}</span>
            <span style="opacity:.85;">${Number(lk.remain_min || 15)}m</span>
          </div>
        `,
      })
      lockMarker.on('click', (ev) => {
        ev?.originEvent?.stopPropagation?.()
        if (matchedStation) onSelectStation?.(matchedStation)
      })
      nextOverlays.push(lockMarker)
    }

    // 1.8 3D 选址勘探外派/回传点位标记
    for (const sv of fieldSurveys) {
      if (!sv || !['DISPATCHED', 'SUBMITTED'].includes(String(sv.status || '').toUpperCase())) continue
      const lng = Number(sv.lng ?? sv.spatial_snapshot?.lng)
      const lat = Number(sv.lat ?? sv.spatial_snapshot?.lat)
      if (!Number.isFinite(lng) || !Number.isFinite(lat)) continue
      const isReturned = String(sv.status).toUpperCase() === 'SUBMITTED'
      const borderCol = isReturned ? '#059669' : '#0891b2'
      const bgCol = isReturned ? '#ecfdf5' : '#ecfeff'
      const labelText = isReturned ? `勘察已回传 · ${sv.survey_id}` : `外派核验中 · ${sv.survey_id}`
      const svMarker = new AMap.Marker({
        position: toMapCoordinate([lng, lat]),
        anchor: 'bottom-center',
        offset: new AMap.Pixel(0, -10),
        zIndex: 162,
        cursor: 'pointer',
        bubble: false,
        content: `
          <div style="display:inline-flex;align-items:center;gap:4px;padding:3px 8px;border-radius:999px;background:${bgCol};border:1.5px solid ${borderCol};color:${borderCol};font-size:11px;font-weight:700;box-shadow:0 4px 12px rgba(8,145,178,0.18);white-space:nowrap;">
            <span>${escapeHtml(labelText)}</span>
          </div>
        `,
      })
      nextOverlays.push(svMarker)
    }

    // 2. 绘制活跃的 PC -> 车主动态改道飞线（原过载/故障站 -> 推荐空闲站）
    if (activeDispatch?.active && activeDispatch.from_station && activeDispatch.to_station) {
      const fromStation = findStationInList(stations, { station_name: activeDispatch.from_station })
      const toStation = findStationInList(stations, { station_name: activeDispatch.to_station })
      const fromWgs = extractStationCoord(fromStation)
      const toWgs = extractStationCoord(toStation)
      if (fromWgs && toWgs) {
        const arcWgs = buildArcPathWgs84(fromWgs, toWgs, 28)
        const arcMap = arcWgs.map(pt => toMapCoordinate(pt))

        // 外层光晕线
        const glowLine = new AMap.Polyline({
          path: arcMap,
          strokeColor: '#2563eb',
          strokeOpacity: 0.22,
          strokeWeight: 9,
          lineCap: 'round',
          lineJoin: 'round',
          zIndex: 150,
        })
        // 核心方向箭头线
        const coreLine = new AMap.Polyline({
          path: arcMap,
          strokeColor: '#16a34a',
          strokeOpacity: 0.94,
          strokeWeight: 4,
          strokeStyle: 'dashed',
          strokeDasharray: [10, 6],
          showDir: true,
          lineCap: 'round',
          lineJoin: 'round',
          zIndex: 155,
        })
        nextOverlays.push(glowLine, coreLine)

        // 目标推荐站绿色脉冲圈
        const destMarker = new AMap.Marker({
          position: toMapCoordinate(toWgs),
          anchor: 'bottom-center',
          offset: new AMap.Pixel(0, -14),
          zIndex: 166,
          cursor: 'pointer',
          bubble: false,
          content: `
            <div class="cl-map-reroute-dest" title="动态改道推荐目标站：${escapeHtml(activeDispatch.to_station)}">
              <span class="cl-map-dest-dot"></span>
              <span>分流目标 · 省 ${Number(activeDispatch.save_min || 15)} 分</span>
            </div>
          `,
        })
        destMarker.on('click', (ev) => {
          ev?.originEvent?.stopPropagation?.()
          if (toStation) onSelectStation?.(toStation)
        })
        nextOverlays.push(destMarker)

        // 弧线中点动态回执胶囊
        const midCoord = arcMap[Math.floor(arcMap.length / 2)]
        const acked = activeDispatch.driver_ack?.action === 'accepted'
        const statusText = acked
          ? '车主已领券改道'
          : activeDispatch.driver_ack?.action === 'dismissed'
            ? '车主已忽略'
            : '已推车主端'
        const midMarker = new AMap.Marker({
          position: midCoord,
          anchor: 'center',
          zIndex: 168,
          content: `
            <div class="cl-map-dispatch-pill ${acked ? 'is-acked' : ''}">
              <strong>改道调度</strong>
              <span>¥${Number(activeDispatch.voucher_yuan || 0)} 券 · ${escapeHtml(statusText)}</span>
            </div>
          `,
        })
        nextOverlays.push(midMarker)
      }
    }

    if (nextOverlays.length > 0) {
      map.add(nextOverlays)
      overlays = nextOverlays
    }
  }

  watch(
    () => [
      isMonitoringTab.value,
      Boolean(isInboxTab?.value),
      is3DMode.value,
      stationsList.value.length,
      collabOverlay(),
    ],
    () => {
      renderOverlays()
    },
    { deep: true },
  )

  return {
    renderCollabOverlays: renderOverlays,
    clearCollabOverlays: clearOverlays,
  }
}
