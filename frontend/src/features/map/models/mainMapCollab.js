import { buildOperationalImpactSnapshot } from '../../inbox/models/operationalImpactStandard.js'
import { extractStationCoord, getStationLockedBays } from '../../service/models/mobileCollabHelpers.js'

const VIRTUAL_PREFIX = 'virtual-'

function resolveTotalGuns(station) {
  const dc = Number(station?.dcGuns) || 0
  const ac = Number(station?.acGuns) || 0
  if (dc + ac > 0) return dc + ac
  const fallback = Number(station?.totalGuns ?? station?.gunCount) || 0
  return Math.max(0, fallback)
}

function haversineApproxM(a, b) {
  const lngDiff = (b[0] - a[0]) * 92000
  const latDiff = (b[1] - a[1]) * 111320
  return Math.hypot(lngDiff, latDiff)
}

function pickScenarioStations(stations = []) {
  const valid = []
  for (const st of stations) {
    if (!st || st.publicAccess === false) continue
    const coord = extractStationCoord(st)
    if (!coord) continue
    valid.push({ station: st, coord, guns: resolveTotalGuns(st) })
  }
  if (!valid.length) return { sealed: null, relief: null, pending: null, locked: null, survey: null }

  // 优先选有枪的公开站作为主封锁站，再挑附近 0.3~6km 的另一座公开站作为改道目标站。
  const sortedByGuns = [...valid].sort((a, b) => b.guns - a.guns)
  const sealed = sortedByGuns[0]
  const rest = sortedByGuns.slice(1)
  const relief = rest.find((item) => {
    const dist = haversineApproxM(sealed.coord, item.coord)
    return dist >= 300 && dist <= 6000
  }) || rest[0] || null

  const usedIds = new Set([sealed.station.id, relief?.station?.id].filter(Boolean))
  const remaining = sortedByGuns.filter(item => !usedIds.has(item.station.id))
  const pending = remaining[0] || relief || sealed
  const locked = remaining[1] || remaining[0] || relief || sealed
  const survey = remaining[2] || remaining[0] || sealed
  return { sealed, relief, pending, locked, survey }
}

/**
 * 基于当前研究区真实站点生成一套仅供主地图预览的虚拟协同上报包（全部带 is_virtual 标记，不写入后端数据库）。
 * 覆盖：已封枪故障、待确认未封枪上报、预约锁桩、外业勘察回传与到站决策改道飞线。
 */
export function buildVirtualCollabScenario(stations = [], seed = 1) {
  const picked = pickScenarioStations(stations)
  if (!picked.sealed) {
    return {
      openFaultReports: [],
      bayLocks: [],
      fieldSurveys: [],
      activeDispatch: null,
    }
  }
  const nowIso = new Date().toISOString()
  const seq = Number.isFinite(Number(seed)) ? Math.max(1, Math.floor(Number(seed))) : 1
  const sealedSt = picked.sealed.station
  const sealedCoord = picked.sealed.coord
  const pendingSt = picked.pending.station
  const pendingCoord = picked.pending.coord
  const lockedSt = picked.locked.station
  const lockedCoord = picked.locked.coord
  const surveySt = picked.survey.station
  const surveyCoord = picked.survey.coord
  const reliefSt = picked.relief?.station || null

  const openFaultReports = [
    {
      id: `${VIRTUAL_PREFIX}sealed-${seq}`,
      ticket_code: `VM-${String(seq).padStart(2, '0')}01`,
      is_virtual: true,
      bay_sealed: true,
      status: 'pending',
      dispatch_stage: 'OPEN',
      category: 'device_fault',
      severity: 'high',
      station_id: sealedSt.id,
      station_name: sealedSt.name,
      bay_id: 'DC-02',
      lng: sealedCoord[0],
      lat: sealedCoord[1],
      fault_labels: ['急停触发（虚拟演练）'],
      description: '虚拟上报：模拟已确认封枪故障，用于核对主地图红标、覆盖收缩圈与 3D 封锁态。',
      created_at: nowIso,
    },
    {
      id: `${VIRTUAL_PREFIX}pending-${seq}`,
      ticket_code: `VM-${String(seq).padStart(2, '0')}02`,
      is_virtual: true,
      bay_sealed: false,
      status: 'pending',
      dispatch_stage: 'OPEN',
      category: 'device_fault',
      severity: 'medium',
      station_id: pendingSt.id,
      station_name: pendingSt.name,
      bay_id: 'DC-01',
      lng: pendingCoord[0],
      lat: pendingCoord[1],
      fault_labels: ['屏幕黑屏（待确认）'],
      description: '虚拟上报：模拟未封枪的待确认故障上报，用于核对主地图琥珀色待确认标记。',
      created_at: nowIso,
    },
  ]

  const bayLocks = [
    {
      id: `${VIRTUAL_PREFIX}lock-${seq}`,
      lock_code: `VMLK-${String(seq).padStart(2, '0')}`,
      is_virtual: true,
      status: 'ACTIVE',
      station_id: lockedSt.id,
      station_name: lockedSt.name,
      bay_id: 'DC-03',
      plate: '豫K·D88612',
      remain_min: 15,
      spatial_snapshot: { lng: lockedCoord[0], lat: lockedCoord[1] },
      created_at: nowIso,
    },
  ]

  const fieldSurveys = [
    {
      id: `${VIRTUAL_PREFIX}survey-${seq}`,
      survey_id: `VMSV-${String(seq).padStart(2, '0')}`,
      is_virtual: true,
      status: 'SUBMITTED',
      station_id: surveySt.id,
      station_name: surveySt.name,
      lng: surveyCoord[0],
      lat: surveyCoord[1],
      dc_count: picked.survey.guns || 8,
      ac_count: 2,
      spatial_snapshot: { lng: surveyCoord[0], lat: surveyCoord[1] },
      created_at: nowIso,
    },
  ]

  const activeDispatch = reliefSt
    ? {
        id: `${VIRTUAL_PREFIX}dispatch-${seq}`,
        is_virtual: true,
        active: true,
        dispatch_kind: 'ARRIVAL_DECISION',
        from_station: sealedSt.name,
        to_station: reliefSt.name,
        chosen_option: '',
        decision_payload: {
          transfer: { total: 8 },
        },
        created_at: nowIso,
      }
    : null

  return { openFaultReports, bayLocks, fieldSurveys, activeDispatch }
}

/**
 * 合并真实后端协同态与主地图虚拟上报预览包。
 * 虚拟数据单独叠加在渲染层，不改写原始列表或写入数据库。
 */
export function mergeCollabOverlayPayload(realPayload, virtualPayload) {
  const real = realPayload || {}
  const virt = virtualPayload || {}
  const realFaults = Array.isArray(real.openFaultReports) ? real.openFaultReports : []
  const virtFaults = Array.isArray(virt.openFaultReports) ? virt.openFaultReports : []
  const realLocks = Array.isArray(real.bayLocks) ? real.bayLocks : []
  const virtLocks = Array.isArray(virt.bayLocks) ? virt.bayLocks : []
  const realSurveys = Array.isArray(real.fieldSurveys) ? real.fieldSurveys : []
  const virtSurveys = Array.isArray(virt.fieldSurveys) ? virt.fieldSurveys : []

  return {
    openFaultReports: [...virtFaults, ...realFaults],
    bayLocks: [...virtLocks, ...realLocks],
    fieldSurveys: [...virtSurveys, ...realSurveys],
    activeDispatch: real.activeDispatch || virt.activeDispatch || null,
  }
}

/**
 * 主地图轻量化运营影响快照：仅基于真实或显式预览的已封枪工单与可靠度历史计算，
 * 不依赖运维台内存态的本地枪位覆写，也不触发重量级 stationTwinSim 全站仿真。
 */
export function buildMainMapOperationalImpact({
  stations = [],
  openFaultReports = [],
  scores = {},
  voronoiPayload = null,
  historyStatus = 'ready',
} = {}) {
  const list = Array.isArray(stations) ? stations : []
  const allSnapshots = list.map((station) => {
    const locked = getStationLockedBays(station, openFaultReports)
    const totalGuns = resolveTotalGuns(station)
    const rawIdle = Number(station?.availableGuns ?? station?.idleGuns)
    const idle = Number.isFinite(rawIdle)
      ? Math.max(0, rawIdle - locked.length)
      : Math.max(0, totalGuns - locked.length)
    return {
      station: { ...station, totalGuns },
      bays: [],
      fault: locked.length,
      offline: 0,
      blocked: 0,
      idle,
      queue: Number(station?.queueVehicles) || 0,
      stationClosed: false,
    }
  })

  return buildOperationalImpactSnapshot({
    allSnapshots,
    scores: scores || {},
    voronoiPayload,
    historyStatus,
  })
}
