import { watch } from 'vue'
import { toMapCoordinate } from '../config/basemaps.js'
import {
  extractStationCoord,
  findStationInList,
  normalizeBayCode,
} from '../../service/models/mobileCollabHelpers.js'
import { escapeHtml } from '../../../shared/utils/html.js'
import { buildArcPathWgs84 as buildSharedArcPathWgs84 } from '../../../shared/utils/geoArc.js'

function buildArcPathWgs84(start, end, steps = 28) {
  return buildSharedArcPathWgs84(start, end, { steps, bendRatio: 0.24, minBend: 0.0022, maxBend: 0.012 })
}

/**
 * 主地图与协同台 2D「双端实时协同态势层」：
 * 1. 移动端已确认封枪红标脉冲点 + 未封枪待确认上报琥珀标记（点击聚焦站点）；
 * 2. 车主预约锁桩与外业勘察回传标记；
 * 3. PC -> 车主活跃到站决策飞线（原站 -> 目标站绿色虚线弧线 + 中点回执胶囊）。
 * 带有 is_virtual 标记的预览数据会显式加注「虚拟」，与真实后端记录区分。
 */
export function useCollabMapOverlay({
  getMap,
  getAMap,
  isUnmounted,
  isMonitoringTab,
  isInboxTab = null,
  isSitesTab = null,
  isDemandTab = null,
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
    const showCollab = Boolean(
      isMonitoringTab.value
      || isInboxTab?.value
      || isSitesTab?.value
      || isDemandTab?.value,
    )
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

    // 1. 按站点聚合未解决的故障上报（已封枪与待确认合并为单个红色 ! 圆标，hover 浮层展示完整状态）
    const alertByKey = new Map()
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
      const sealed = rep.bay_sealed === true
      const rawLabel = Array.isArray(rep.fault_labels) && rep.fault_labels.length > 0
        ? rep.fault_labels.join(' · ')
        : (rep.title || rep.description || '现场异常上报')
      if (!alertByKey.has(key)) {
        alertByKey.set(key, {
          station: matchedStation,
          coord,
          stationName: matchedStation?.name || rep.station_name || '告警站点',
          sealedBays: [],
          pendingBays: [],
          details: [],
          isVirtual: false,
        })
      }
      const entry = alertByKey.get(key)
      const bayList = sealed ? entry.sealedBays : entry.pendingBays
      if (!bayList.includes(bay)) bayList.push(bay)
      if (rep.is_virtual) entry.isVirtual = true
      entry.details.push({
        sealed,
        bay,
        label: rawLabel,
        ticketCode: rep.ticket_code || (rep.id != null ? `ER-${rep.id}` : ''),
        isVirtual: Boolean(rep.is_virtual),
      })
    }

    for (const item of alertByKey.values()) {
      const mapCoord = toMapCoordinate(item.coord)
      const hasSealed = item.sealedBays.length > 0
      const baseZ = hasSealed ? 165 : 163
      const summaryParts = []
      if (item.sealedBays.length > 0) summaryParts.push(`已封枪 ${item.sealedBays.join(' / ')}`)
      if (item.pendingBays.length > 0) summaryParts.push(`待确认 ${item.pendingBays.join(' / ')}`)
      const badgeTag = hasSealed ? '已封枪' : '待确认'
      const detailRowsHtml = item.details.slice(0, 4).map(d => `
        <div class="cl-map-alert-tip-row">
          <span class="cl-map-alert-tip-state ${d.sealed ? 'is-sealed' : 'is-pending'}">${d.sealed ? '封枪' : '待核'}</span>
          <span class="cl-map-alert-tip-text">${escapeHtml(d.bay)} · ${escapeHtml(d.label)}</span>
        </div>
      `).join('')
      const extraCount = item.details.length - 4
      const extraHtml = extraCount > 0 ? `<div class="cl-map-alert-tip-more">另有 ${extraCount} 条上报</div>` : ''
      const virtualTag = item.isVirtual ? '<span class="cl-map-alert-tip-virt">虚拟</span>' : ''
      const marker = new AMap.Marker({
        position: mapCoord,
        anchor: 'bottom-center',
        offset: new AMap.Pixel(0, -14),
        zIndex: baseZ,
        cursor: 'pointer',
        bubble: false,
        content: `
          <div class="cl-map-alert-pin${hasSealed ? ' is-sealed' : ' is-pending'}${item.isVirtual ? ' is-virtual' : ''}" role="img" aria-label="${escapeHtml(item.stationName)} ${escapeHtml(summaryParts.join('、'))}">
            <span class="cl-map-alert-ring" aria-hidden="true"></span>
            <span class="cl-map-alert-bang" aria-hidden="true">!</span>
            <div class="cl-map-alert-tip" role="tooltip">
              <div class="cl-map-alert-tip-head">
                <span class="cl-map-alert-tip-badge ${hasSealed ? 'is-sealed' : 'is-pending'}">${badgeTag}</span>
                ${virtualTag}
                <strong class="cl-map-alert-tip-title">${escapeHtml(item.stationName)}</strong>
              </div>
              ${detailRowsHtml}
              ${extraHtml}
              <div class="cl-map-alert-tip-foot">${escapeHtml(summaryParts.join(' · '))} · 点击定位</div>
            </div>
          </div>
        `,
      })
      marker.on('mouseover', () => { marker.setzIndex?.(260) })
      marker.on('mouseout', () => { marker.setzIndex?.(baseZ) })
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
      const prefix = lk.is_virtual ? '虚拟 · ' : ''
      const lockMarker = new AMap.Marker({
        position: toMapCoordinate(coord),
        anchor: 'bottom-center',
        offset: new AMap.Pixel(0, -14),
        zIndex: 164,
        cursor: 'pointer',
        bubble: false,
        content: `
          <div style="display:inline-flex;align-items:center;gap:4px;padding:3px 8px;border-radius:999px;background:#fffbeb;border:1.5px ${lk.is_virtual ? 'dashed' : 'solid'} #d97706;color:#b45309;font-size:11px;font-weight:700;box-shadow:0 4px 12px rgba(180,83,9,0.22);white-space:nowrap;" title="${escapeHtml(prefix)}车主预约锁桩：${escapeHtml(lk.station_name)} ${escapeHtml(lk.bay_id)}（${escapeHtml(lk.plate)}）">
            <span>${escapeHtml(prefix)}锁 ${escapeHtml(normalizeBayCode(lk.bay_id))}</span>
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
      const prefix = sv.is_virtual ? '虚拟 · ' : ''
      const labelText = isReturned ? `${prefix}勘察已回传 · ${sv.survey_id}` : `${prefix}外派核验中 · ${sv.survey_id}`
      const svMarker = new AMap.Marker({
        position: toMapCoordinate([lng, lat]),
        anchor: 'bottom-center',
        offset: new AMap.Pixel(0, -10),
        zIndex: 162,
        cursor: 'pointer',
        bubble: false,
        content: `
          <div style="display:inline-flex;align-items:center;gap:4px;padding:3px 8px;border-radius:999px;background:${bgCol};border:1.5px ${sv.is_virtual ? 'dashed' : 'solid'} ${borderCol};color:${borderCol};font-size:11px;font-weight:700;box-shadow:0 4px 12px rgba(8,145,178,0.18);white-space:nowrap;">
            <span>${escapeHtml(labelText)}</span>
          </div>
        `,
      })
      nextOverlays.push(svMarker)
    }

    // 2. 绘制活跃的 PC -> 车主到站决策飞线（原过载/故障站 -> 推荐空闲站）
    if (activeDispatch?.active && activeDispatch.dispatch_kind === 'ARRIVAL_DECISION' && activeDispatch.decision_payload?.transfer && activeDispatch.from_station && activeDispatch.to_station) {
      const fromStation = findStationInList(stations, { station_name: activeDispatch.from_station })
      const toStation = findStationInList(stations, { station_name: activeDispatch.to_station })
      const fromWgs = extractStationCoord(fromStation)
      const toWgs = extractStationCoord(toStation)
      if (fromWgs && toWgs) {
        const arcWgs = buildArcPathWgs84(fromWgs, toWgs, 28)
        const arcMap = arcWgs.map(pt => toMapCoordinate(pt))
        const prefix = activeDispatch.is_virtual ? '虚拟 · ' : ''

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
            <div class="cl-map-reroute-dest" title="${escapeHtml(prefix)}到站决策推荐目标站：${escapeHtml(activeDispatch.to_station)}">
              <span class="cl-map-dest-dot"></span>
              <span>${escapeHtml(prefix)}邻站 · 预计 ${Number(activeDispatch.decision_payload.transfer.total)} 分</span>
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
        const acked = activeDispatch.chosen_option === 'transfer'
        const statusText = acked ? '车主已选转站' : '待车主选择'
        const midMarker = new AMap.Marker({
          position: midCoord,
          anchor: 'center',
          zIndex: 168,
          content: `
            <div class="cl-map-dispatch-pill ${acked ? 'is-acked' : ''}">
              <strong>${escapeHtml(prefix)}到站决策</strong>
              <span>${escapeHtml(statusText)}</span>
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
      Boolean(isSitesTab?.value),
      Boolean(isDemandTab?.value),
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
