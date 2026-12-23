import { createStationTwinState } from '../../service/models/stationTwinSim.js'
import { normalizeHourIndex } from '../../service/models/serviceHourlyCurve.js'
import {
  extractStationCoord,
  findStationInList,
  getStationLatestSurvey,
  hasValidRepairReport,
  matchStationToRecord,
  normalizeBayCode,
} from '../../service/composables/useMobileCollabState.js'
import {
  deduplicateNearbyStationsFor3D,
  evaluateStationLiveChargingState,
} from '../../map/models/city3dStations.js'

// 站点回传协同台 v13 纯数据模型（无 DOM / Vue 副作用）：
// 1. 直接复用网页项目真实充电站列表（经 3D 同址去重口径保证卡片、2D 地图与 3D 沙盘站点 ID 完全一致）；
// 2. 复用 stationTwinSim.js 的确定性单站逐枪状态机生成真实枪位矩阵，再叠加后端移动端报错单、车主锁桩、外业勘察与 PC 人工纠偏；
// 3. 严格区分真实后端回传（PostgreSQL/SSE）与本地演练模拟回传，以及缺失值 null 与已知零值 0。

export const OWNER_REPORT_GATE = 1
export const DEFAULT_FENCE_MAX_OFFSET = 25

export const INBOX_ROLES = {
  pc: { name: '值班台', glyph: '台', side: '桌面端', hint: '人工建单' },
  owner: { name: '车主', glyph: '车', side: '车主端', hint: '锁桩 · 占位 · 现场报错' },
  ops: { name: '运维', glyph: '运', side: '运维端', hint: '封枪 · 检修 · 实况核验' },
  survey: { name: '勘察', glyph: '勘', side: '勘察端', hint: '实拍 · 围栏 · 选址核验' },
}

export const INBOX_RAIL_MODULES = [
  { id: 'stations', label: '站点', title: '站点实况', icon: 'grid' },
  { id: 'triage', label: '纠错', title: '回传与纠错', icon: 'shield' },
  { id: 'tasks', label: '工单', title: '协同工单', icon: 'activity' },
  { id: 'plots', label: '地块', title: '候选地块核验', icon: 'pin' },
  { id: 'review', label: '复盘', title: '值班复盘', icon: 'chart' },
]

export const INBOX_BRIDGE_MODULE = {
  id: 'bridge',
  label: '通道',
  title: '通道与规则',
  icon: 'radio',
}

export const INBOX_RECORD_STATUS = {
  unread: { label: '新到', dot: 'accent' },
  pending: { label: '待处置', dot: 'warn' },
  needmore: { label: '待补件', dot: 'danger' },
  awaiting: { label: '待回传', dot: '' },
  closed: { label: '已闭环', dot: 'ok' },
}

export const INBOX_BAY_LABEL = {
  charging: { label: '充电中', dot: 'sky', stroke: 'var(--ib-status-sky)' },
  full: { label: '已充满', dot: 'accent', stroke: 'var(--ib-accent)' },
  idle: { label: '空闲可锁', dot: 'ok', stroke: 'var(--ib-status-ok-fill)' },
  locked: { label: '预约锁桩', dot: 'warn', stroke: 'var(--ib-status-warn-dot)' },
  blocked: { label: '油车占位', dot: 'warn', stroke: 'var(--ib-status-warn)' },
  fault: { label: '故障封枪', dot: 'danger', stroke: 'var(--ib-status-danger-dot)' },
  offline: { label: '离线', dot: '', stroke: 'var(--ib-text-muted)' },
}

export const INBOX_BAY_STATE_ORDER = [
  'charging',
  'full',
  'idle',
  'locked',
  'blocked',
  'fault',
  'offline',
]

export const INBOX_FAULT_TYPES = [
  '油车占位',
  '枪头线缆破损',
  '地锁无法抬起',
  '屏幕无显示',
  '急停触发',
  '扫码无响应',
  '误报（现场正常）',
]

function reportActions(report, isOccupied) {
  if (report.bay_sealed === true) {
    if (!hasValidRepairReport(report)) return []
    return [{ key: 'unseal', label: '验收解封' }]
  }
  if (!['device_fault', 'offline', 'occupied'].includes(report.category)) {
    return [{ key: 'reply', label: '回复车主说明' }]
  }
  if (isOccupied) {
    return [
      { key: 'toOps', label: '通知运维清场', note: '生成运维现场清场单' },
      { key: 'reply', label: '回复车主进度', note: '标记已阅并回执' },
    ]
  }
  return [
    { key: 'seal', label: '确认封枪', note: '封锁此枪' },
    { key: 'needmore', label: '驳回补件', note: '要求补拍铭牌与故障码' },
  ]
}

export const INBOX_BAY_ACTIONS = {
  charging: [
    { key: 'pushProgress', role: 'owner', label: '推送进度', push: true },
    { key: 'stopCharge', role: 'ops', label: '远程停充', control: true },
  ],
  full: [
    { key: 'pushPickup', role: 'owner', label: '提醒取车', push: true },
    { key: 'pushCoupon', role: 'owner', label: '发安抚券', push: true },
    { key: 'dispatchMove', role: 'ops', label: '派挪车单', task: '占位车辆挪移' },
  ],
  idle: [
    { key: 'holdForOwner', role: 'owner', label: '代客锁桩', push: true },
    { key: 'markFault', role: 'ops', label: '标记故障', control: true },
  ],
  locked: [
    { key: 'extendLock', role: 'owner', label: '延锁 +10m', push: true },
    { key: 'guarantee', role: 'owner', label: '保底转锁', push: true },
    { key: 'releaseLock', role: 'ops', label: '释放枪位', control: true },
  ],
  fault: [
    { key: 'dispatchRepair', role: 'ops', label: '派修复单', task: '现场检修' },
  ],
  blocked: [
    { key: 'dispatchClear', role: 'ops', label: '派清场单', task: '占位清场' },
    { key: 'pushMoveOwner', role: 'owner', label: '提醒挪车', push: true },
  ],
  offline: [
    { key: 'dispatchInspect', role: 'ops', label: '离线巡检', task: '离线巡检' },
    { key: 'wake', role: 'ops', label: '远程唤醒', control: true },
  ],
}

export const INBOX_ACTION_ROLE = {
  seal: 'ops',
  unseal: 'ops',
  toOps: 'ops',
  clear: 'ops',
  release: 'ops',
  reopen: 'ops',
  revertCover: 'ops',
  adopt: 'survey',
  prospect: 'survey',
  needmore: 'owner',
  reply: 'owner',
  offpeak: 'owner',
  redeem: 'owner',
}



export const INBOX_TASK_STATUS_DOT = {
  待接单: 'warn',
  已接单: 'sky',
  待验收: 'violet',
  已完成: 'ok',
}

export const INBOX_TASK_RANK = {
  待接单: 0,
  待验收: 1,
  已接单: 2,
  已完成: 3,
}

// 设备故障上报在确认前进入核实队列，不改变枪位运行状态或可用容量。
export function isUnverifiedFault(record) {
  return record?.sourceKind === 'backend_fault'
    && record.status !== 'closed'
    && record.raw?.event === 'fault.reported'
    && record.raw.backend?.bay_sealed !== true
}

/**
 * 判定一条回传记录是否归入「回传处理单」模块及其细分桶：
 * - resolved：已解决 / 已闭环记录（含后端已结单、已验收、已入库与已释放记录）
 * - repair：情况修复回传（运维已提交修复报告单待验收）
 * - survey：勘察回传（外业站点/地块勘察与核验）
 * - aftersales：其他售后与纠错（价格/位置/服务反馈及枪号冲突、围栏漂移纠错）
 * - null：未解决的实时故障、占位与预约锁桩，统一归入右侧「移动端信息」侧边栏与单枪处置区
 */
export function classifyInboxTriageBucket(record) {
  if (!record) return null
  if (record.status === 'closed') return 'resolved'

  const backend = record.raw?.backend
  if (
    hasValidRepairReport(backend)
    || Boolean(backend?.repair_submitted_at)
    || (Array.isArray(record.flags) && record.flags.includes('待验收'))
    || (Array.isArray(record.actions) && record.actions.some(a => a.key === 'unseal'))
  ) {
    return 'repair'
  }

  if (
    record.sourceKind === 'backend_survey'
    || record.sourceKind === 'curated_plot'
    || record.role === 'survey'
  ) {
    return 'survey'
  }

  if (record.uploadIssue) return 'aftersales'

  if (record.sourceKind === 'backend_fault') {
    const cat = String(backend?.category || '').trim()
    if (cat && !['device_fault', 'offline', 'occupied'].includes(cat)) {
      return 'aftersales'
    }
  }

  return null
}

function hasOpenReport(snap) {
  return snap.unread > 0 || snap.pending > 0 || snap.needmore > 0
    || (Array.isArray(snap.reps) && snap.reps.some(r => r && r.status !== 'closed'))
}

export function isAbnormalStation(snap) {
  return snap.fault > 0 || snap.unverifiedFaults > 0 || snap.uploadIssues > 0
    || snap.blocked > 0 || snap.queue > 0 || snap.fullStationSealed || hasOpenReport(snap)
}

// 现场异常筛选（默认仅展示异常站点，不展示正常态；如需查看正常站可手动切至「全部站点」） × 处置进度筛选（3 项）
export const INBOX_FIELD_CHANNELS = [
  { id: 'abnormal', name: '异常站点', test: isAbnormalStation },
  { id: 'fault', name: '故障封枪', test: st => st.fault > 0 },
  { id: 'blocked', name: '油车占位', test: st => st.blocked > 0 },
  { id: 'issue', name: '枪号 / 围栏纠错', test: st => st.uploadIssues > 0 },
  { id: 'queue', name: '高峰排队', test: st => st.queue > 0 },
  { id: 'all', name: '全部站点', test: () => true },
]

export const INBOX_STAGE_FILTERS = [
  { id: 'pending', name: '待处置', test: st => st.pending > 0 },
  { id: 'needmore', name: '待补件', test: st => st.needmore > 0 },
  { id: 'closed', name: '已闭环', test: st => st.closed > 0 },
]

// 保持兼容导出：合并后的 8 项频道表
export const INBOX_NAV_CHANNELS = [
  ...INBOX_FIELD_CHANNELS,
  ...INBOX_STAGE_FILTERS,
]

export const DEMO_PLATES = [
  '豫K·D81203',
  '豫K·A55210',
  '豫K·F30911',
  '豫K·C70425',
  '豫K·B19386',
  '豫K·E62107',
  '豫K·D44812',
  '豫K·A90331',
]

export const FALLBACK_PHOTO_SVG = 'data:image/svg+xml;charset=UTF-8,' + encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 360"><defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#dce8fc"/><stop offset="100%" stop-color="#eef3fa"/></linearGradient></defs><rect width="640" height="360" fill="url(#g)"/><rect x="64" y="96" width="512" height="24" rx="8" fill="#bfd0ea"/><rect x="120" y="120" width="24" height="148" rx="6" fill="#94a3b8"/><rect x="308" y="120" width="24" height="148" rx="6" fill="#94a3b8"/><rect x="496" y="120" width="24" height="148" rx="6" fill="#94a3b8"/><rect x="0" y="264" width="640" height="96" fill="#dfe4ec"/><text x="320" y="320" text-anchor="middle" font-family="sans-serif" font-size="18" fill="#52525b">ChargeLink 移动端实拍快照</text></svg>',
)

export function formatClockNow(date = new Date()) {
  const hh = String(date.getHours()).padStart(2, '0')
  const mm = String(date.getMinutes()).padStart(2, '0')
  return `${hh}:${mm}`
}

export function formatClockFromIso(isoText) {
  if (!isoText) return ''
  const raw = String(isoText).trim()
  if (/^\d{2}:\d{2}$/.test(raw)) return raw
  const d = new Date(raw)
  if (Number.isNaN(d.getTime())) return ''
  return formatClockNow(d)
}

export function formatPlusMinutes(minutes, baseDate = new Date()) {
  const d = new Date(baseDate.getTime() + minutes * 60000)
  return formatClockNow(d)
}

export function shortStationName(name) {
  return String(name || '').replace(/(汽车充电站|超充站|快充站|充电站|站)$/, '').trim() || String(name || '')
}

function stableHash(str) {
  let h = 2166136261
  const text = String(str || '')
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

/**
 * 归一化网页项目真实站点列表，确保卡片墙、2D 高德地图、3D 魏都城市沙盘共用同一套实体站点集合。
 */
export function buildInboxStations(rawStations = []) {
  const deduped = deduplicateNearbyStationsFor3D(rawStations || [])
  const sourceList = deduped.length > 0 ? deduped : (Array.isArray(rawStations) ? rawStations : [])
  const out = []

  for (const st of sourceList) {
    const coord = extractStationCoord(st)
    if (!coord) continue
    const [lng, lat] = coord
    const dcGuns = Number.isFinite(Number(st.dcGuns)) ? Math.max(0, Math.round(Number(st.dcGuns))) : 0
    const acGuns = Number.isFinite(Number(st.acGuns)) ? Math.max(0, Math.round(Number(st.acGuns))) : 0
    const explicitTotal = Number.isFinite(Number(st.gunCount)) ? Math.max(0, Math.round(Number(st.gunCount))) : 0
    const totalGuns = (dcGuns + acGuns) > 0 ? (dcGuns + acGuns) : explicitTotal
    const maxKw = Number.isFinite(Number(st.maxGunPowerKw)) && Number(st.maxGunPowerKw) > 0
      ? Math.round(Number(st.maxGunPowerKw))
      : (Number.isFinite(Number(st.dcGunRatedKw)) && Number(st.dcGunRatedKw) > 0
        ? Math.round(Number(st.dcGunRatedKw))
        : null)
    const installedKw = Number.isFinite(Number(st.installedPowerKw)) && Number(st.installedPowerKw) > 0
      ? Math.round(Number(st.installedPowerKw))
      : (maxKw && totalGuns > 0 ? Math.round(maxKw * Math.min(totalGuns, 4)) : null)

    let kindLabel = '快充'
    let blueprintKind = 'fast'
    if (maxKw && maxKw >= 240) {
      kindLabel = '超充'
      blueprintKind = 'super'
    } else if (dcGuns === 0 && acGuns > 0) {
      kindLabel = '慢充'
      blueprintKind = 'slow'
    } else if (dcGuns > 0 && acGuns > 0) {
      kindLabel = '快慢混充'
      blueprintKind = 'fast'
    } else if (st.chargeType) {
      const rawType = String(st.chargeType).trim()
      const lowerType = rawType.toLowerCase()
      if (lowerType === 'super' || /超充/.test(rawType)) {
        kindLabel = '超充'
        blueprintKind = 'super'
      } else if (lowerType === 'slow' || lowerType === 'ac' || /慢充|交流/.test(rawType)) {
        kindLabel = '慢充'
        blueprintKind = 'slow'
      } else if (lowerType === 'mixed' || /混/.test(rawType)) {
        kindLabel = '快慢混充'
        blueprintKind = 'fast'
      } else if (lowerType === 'fast' || lowerType === 'dc' || /快充|直流/.test(rawType)) {
        kindLabel = '快充'
        blueprintKind = 'fast'
      } else {
        kindLabel = rawType
      }
    }

    const toneCycle = ['day', 'dusk', 'night']
    const tone = st.placementType === 'underground_or_indoor'
      ? 'night'
      : toneCycle[stableHash(st.id || st.name) % toneCycle.length]

    out.push({
      ...st,
      id: String(st.id),
      name: st.name || '未命名充电站',
      address: st.address || '许昌市魏都区（地址待核）',
      lng,
      lat,
      coordinates: [lng, lat],
      dcGuns,
      acGuns,
      totalGuns,
      kindLabel,
      blueprintKind,
      maxKw,
      installedKw,
      tone,
    })
  }

  return out
}

/**
 * 将后端报错单/锁桩记录里的枪号（如 D04 / DC-04 / 04）解析为本站车位序号（如 '04'）。
 */
export function resolveBayNoInBays(bays, rawBayId, { exactOnly = false } = {}) {
  if (!Array.isArray(bays) || bays.length === 0 || !rawBayId) return ''
  const raw = String(rawBayId).trim()
  if (/^\d+$/.test(raw)) {
    const padded = raw.padStart(2, '0')
    if (bays.some(b => b.no === padded)) return padded
  }
  const norm = normalizeBayCode(raw)
  const exactCode = bays.find(b => b.bayCode === norm)
  if (exactCode) return exactCode.no
  // 工单跳转不能把不存在的 AC-01 当作矩阵第一把枪。
  if (exactOnly) return ''
  const m = raw.match(/(\d+)/)
  if (m) {
    const idx = Number.parseInt(m[1], 10)
    if (idx >= 1 && idx <= bays.length) {
      return bays[idx - 1].no
    }
  }
  return ''
}

function parseBayNoFallback(rawBayId, totalGuns = 0) {
  if (!rawBayId) return ''
  const m = String(rawBayId).trim().match(/(\d+)/)
  if (!m) return ''
  const idx = Number.parseInt(m[1], 10)
  if (!Number.isFinite(idx) || idx < 1) return ''
  if (totalGuns > 0 && idx > totalGuns) return ''
  return String(idx).padStart(2, '0')
}

/**
 * 从真实单站数字孪生快照构建车位基线矩阵（无移动端叠加与人工修正）。
 */
export function buildBaselineInboxBays(station, { dayType = 'weekday', activeHour = 9, baseLoadPctOverride } = {}) {
  if (!station) return []
  const twin = createStationTwinState({ station, dayType, activeHour, baseLoadPctOverride })
  const guns = Array.isArray(twin.guns) ? twin.guns : []
  if (guns.length === 0) return []

  const hSeed = stableHash(station.id)
  return guns.map((gun, idx) => {
    const no = String(idx + 1).padStart(2, '0')
    const bayCode = normalizeBayCode(gun.code) || `${gun.kind === 'ac' ? 'AC' : 'DC'}-${no}`
    // 基线孪生遵循真实物理逻辑：
    // - 非营业或暂停开放站点统一标记为 offline（停运离线），绝不显示「空闲可锁」；
    // - 正常在服站点仅保留运营负载态（在充 / 充满 / 空闲），全部故障/封枪/占位均源自真实回传、精选样本与人工管控。
    let st = twin.stationOpen ? 'idle' : 'offline'
    if (twin.stationOpen) {
      if (gun.state === 'charging') st = 'charging'
      else if (gun.state === 'occupied') st = 'full'
    }

    const hasVehicle = st === 'charging' || st === 'full'
    const plate = hasVehicle ? DEMO_PLATES[(hSeed + idx * 3) % DEMO_PLATES.length] : ''
    const soc = st === 'charging'
      ? (typeof gun.socPct === 'number' ? Math.round(gun.socPct) : 52)
      : (st === 'full' ? 100 : null)
    const kw = st === 'charging' && typeof gun.actualPowerKw === 'number'
      ? Math.round(gun.actualPowerKw)
      : 0

    let note = ''
    if (st === 'full') note = '已充满 · 待取车'
    else if (st === 'offline' && !twin.stationOpen) note = twin.closedReason || '暂停开放'

    const err = ''
    const at = hasVehicle ? twin.clockLabel : ''

    return {
      no,
      bayIndex: idx,
      bayCode,
      kind: gun.kind === 'ac' ? 'ac' : 'dc',
      kindLabel: gun.kind === 'ac' ? '交流' : '直流',
      remainingMinutes: gun.remainingMinutes ?? null,
      targetSocPct: gun.targetSocPct ?? null,
      ratedKw: gun.ratedKw ?? null,
      vehicleLabel: gun.vehicleLabel || '',
      st,
      plate,
      soc,
      kw,
      err,
      note,
      at,
      rec: '',
      conflict: '',
    }
  })
}

function mapErrorReportStatus(rep) {
  const stage = String(rep?.dispatch_stage || '').toUpperCase()
  if (rep?.status === 'resolved' || stage === 'RESOLVED') return 'closed'
  if (rep?.is_read === false) return 'unread'
  return 'pending'
}

/**
 * 将后端真实移动端数据（报错单 / 车主锁桩 / 外业勘察）与本地模拟/改写记录融合为统一回传台条目。
 */
export function buildInboxRecords({
  stations = [],
  errorReports = [],
  bayLocks = [],
  fieldSurveys = [],
  localRecords = [],
  recordPatches = {},
} = {}) {
  const records = []

  // 1. 真实后端报错单（来自 /api/error-reports 与 SSE）
  for (const rep of (errorReports || [])) {
    if (!rep) continue
    const matched = findStationInList(stations, rep)
    const stationId = matched ? matched.id : ''
    const id = rep.ticket_code || `ER-${rep.id}`
    const patch = recordPatches[id] || {}
    const status = patch.status || mapErrorReportStatus(rep)
    const unread = patch.unread !== undefined ? patch.unread : (rep.is_read === false && status !== 'closed')
    const isOccupied = rep.category === 'occupied'
    const role = rep.reporter_role || 'owner'
    const equipment = ['device_fault', 'offline'].includes(rep.category)
    const recvAt = formatClockFromIso(rep.created_at) || formatClockNow()
    const labelsText = Array.isArray(rep.fault_labels) && rep.fault_labels.length > 0
      ? rep.fault_labels.join(' / ')
      : (rep.description || '移动端上报现场异常')
    const bayRaw = patch.bayRaw ?? rep.bay_id ?? ''
    const photos = Array.isArray(rep.photo_urls)
      ? rep.photo_urls.map((src, idx) => ({ label: `现场实拍 ${idx + 1}`, time: recvAt, src }))
      : []
    if (Array.isArray(rep.after_photo_urls)) {
      for (const [idx, src] of rep.after_photo_urls.entries()) {
        photos.push({ label: `修后实拍 ${idx + 1}`, src })
      }
    }

    records.push({
      id,
      sourceKind: 'backend_fault',
      backendId: rep.id,
      role,
      status,
      unread,
      prio: rep.severity === 'high' ? 'high' : 'mid',
      stationId: patch.stationId ?? stationId,
      stationName: matched?.name || rep.station_name || '未匹配站点',
      bayRaw,
      bayNo: patch.bayNo ?? parseBayNoFallback(bayRaw, matched?.totalGuns || 0),
      title: patch.title || `${matched?.name || rep.station_name || '充电站'} ${bayRaw ? `${bayRaw} ` : ''}${labelsText}`.trim(),
      desc: patch.desc || rep.description || `${role === 'owner' ? '车主' : '运维'}端直传工单 · ${rep.dispatch_stage || 'OPEN'}`,
      recvAt,
      flags: patch.flags || [rep.dispatch_stage || 'OPEN', ...(isOccupied ? ['车位占位'] : []), ...(equipment ? ['设备核查'] : []), ...(hasValidRepairReport(rep) ? ['待验收'] : [])],
      uploadIssue: patch.uploadIssue !== undefined ? patch.uploadIssue : null,
      origin: {
        device: INBOX_ROLES[role]?.side || '移动端',
        who: rep.reporter_name || (role === 'owner' ? '车主上报' : '运维人员'),
        gps: Number.isFinite(Number(rep.lng)) && Number.isFinite(Number(rep.lat))
          ? `${Number(rep.lng).toFixed(4)}, ${Number(rep.lat).toFixed(4)}`
          : '站内围栏已验',
      },
      compare: [
        { k: '工单阶段', old: '正常运营', neu: rep.dispatch_stage || 'OPEN', changed: status !== 'closed' },
        { k: '异常标签', old: '—', neu: labelsText, changed: true },
      ],
      shots: photos,
      events: patch.events || [{ t: recvAt, name: isOccupied ? 'owner.feedback' : 'fault.reported', note: `后端工单 ${id}` }],
      actions: reportActions(rep, isOccupied),
      raw: { event: isOccupied ? 'owner.feedback' : (equipment ? 'fault.reported' : 'report.feedback'), backend: rep },
    })
  }

  // 2. 真实后端车主预约锁桩（来自 /api/collab/bay-locks）
  for (const lk of (bayLocks || [])) {
    if (!lk) continue
    const matched = findStationInList(stations, lk)
    const id = lk.lock_code || `LK-${lk.id}`
    const patch = recordPatches[id] || {}
    const upper = String(lk.status || 'ACTIVE').toUpperCase()
    const expired = lk.expires_at && Date.parse(lk.expires_at) <= Date.now()
    const status = patch.status || (upper === 'ACTIVE' && !expired ? 'unread' : 'closed')
    const unread = patch.unread !== undefined ? patch.unread : (upper === 'ACTIVE')
    const recvAt = formatClockFromIso(lk.created_at) || formatClockNow()

    records.push({
      id,
      sourceKind: 'backend_lock',
      backendId: lk.lock_code || lk.id,
      role: 'owner',
      status,
      unread,
      prio: 'mid',
      stationId: patch.stationId ?? (matched ? matched.id : ''),
      stationName: matched?.name || lk.station_name || '充电站',
      bayRaw: patch.bayRaw ?? lk.bay_id ?? '',
      bayNo: patch.bayNo ?? parseBayNoFallback(patch.bayRaw ?? lk.bay_id, matched?.totalGuns || 0),
      title: patch.title || `车主预约锁桩 · ${lk.plate || '新能源车'}`,
      desc: patch.desc || `${matched?.name || lk.station_name || ''} ${lk.bay_id || ''} · 剩余 ${Number(lk.remain_min || 15)} 分钟`,
      recvAt,
      flags: patch.flags || [`锁 ${Number(lk.remain_min || 15)}m`, upper],
      uploadIssue: patch.uploadIssue !== undefined ? patch.uploadIssue : null,
      origin: {
        device: '车主端 · 预约锁桩',
        who: lk.plate || '车主',
        gps: '在途导航中',
      },
      compare: [
        { k: '锁桩枪位', old: '空闲可锁', neu: `${lk.bay_id || '01'}（${upper}）`, changed: upper === 'ACTIVE' },
      ],
      shots: [],
      events: patch.events || [{ t: recvAt, name: 'bay_lock.created', note: `后端锁桩 ${id}` }],
      actions: upper === 'ACTIVE'
        ? [
            { key: 'redeem', label: '确认核销入充', note: '到站核销并转充电中' },
            { key: 'release', label: '释放锁桩', note: '释放枪位恢复空闲' },
          ]
        : [{ key: 'reopen', label: '重新打开', note: '误核销时重开' }],
      raw: { event: upper === 'CHECKED_IN' ? 'bay_lock.redeemed' : 'bay_lock.created', backend: lk },
    })
  }

  // 3. 真实后端外业实景勘察（来自 /api/collab/surveys）
  for (const sv of (fieldSurveys || [])) {
    if (!sv) continue
    const matched = findStationInList(stations, sv)
    const id = sv.survey_id || `SV-${sv.id}`
    const patch = recordPatches[id] || {}
    const upper = String(sv.status || 'SUBMITTED').toUpperCase()
    const status = patch.status || (upper === 'APPROVED' ? 'closed' : upper === 'REJECTED' ? 'needmore' : 'pending')
    const unread = patch.unread !== undefined ? patch.unread : (upper === 'SUBMITTED')
    const recvAt = formatClockFromIso(sv.updated_at || sv.created_at) || formatClockNow()
    const photos = Array.isArray(sv.photo_urls)
      ? sv.photo_urls.map((src, idx) => ({ label: `勘察实景 ${idx + 1}`, time: recvAt, src }))
      : []

    records.push({
      id,
      sourceKind: 'backend_survey',
      backendId: sv.survey_id || sv.id,
      role: 'survey',
      status,
      unread,
      prio: 'mid',
      stationId: patch.stationId ?? (matched ? matched.id : ''),
      stationName: matched?.name || sv.station_name || '勘察点位',
      plot: patch.plot ?? (!matched ? (sv.survey_id || `P-${sv.id || '01'}`) : ''),
      lng: Number.isFinite(Number(sv.lng)) ? Number(sv.lng) : (matched?.lng ?? null),
      lat: Number.isFinite(Number(sv.lat)) ? Number(sv.lat) : (matched?.lat ?? null),
      bayRaw: '',
      bayNo: '',
      title: patch.title || `${matched?.name || sv.station_name || '外业点位'} · 实景勘察回传`,
      desc: patch.desc || `勘察员 ${sv.surveyor || sv.surveyor_id || '外业组'} · 实测直流 ${sv.dc_count ?? 0} / 交流 ${sv.ac_count ?? 0} 枪`,
      recvAt,
      flags: patch.flags || [upper, ...(photos.length ? [`${photos.length} 图`] : [])],
      uploadIssue: patch.uploadIssue !== undefined ? patch.uploadIssue : null,
      origin: {
        device: '勘察端 · 水印实拍',
        who: sv.surveyor || sv.surveyor_id || '外业勘察组',
        gps: Number.isFinite(Number(sv.lng)) && Number.isFinite(Number(sv.lat))
          ? `${Number(sv.lng).toFixed(4)}, ${Number(sv.lat).toFixed(4)}`
          : '定位已核验',
      },
      compare: [
        { k: '直流枪核验', old: `${sv.s08_dc ?? '—'} 枪`, neu: `${sv.dc_count ?? 0} 枪`, changed: sv.dc_count !== sv.s08_dc },
        { k: '交流枪核验', old: `${sv.s08_ac ?? '—'} 枪`, neu: `${sv.ac_count ?? 0} 枪`, changed: sv.ac_count !== sv.s08_ac },
      ],
      shots: photos,
      events: patch.events || [{ t: recvAt, name: 'survey.returned', note: `勘察记录 ${id}` }],
      actions: upper === 'APPROVED'
        ? []
        : [
            { key: 'adopt', label: '校准并人工采纳', note: '采纳实景照片并入库' },
            { key: 'needmore', label: '驳回重拍', note: '要求补拍站点全景' },
          ],
      raw: { event: 'survey.returned', backend: sv },
    })
  }

  // 4. 合并本地演练/模拟回传记录（置顶展示，便于交互演练与一键纠错）
  for (const local of (localRecords || [])) {
    records.unshift(local)
  }

  return records
}

/**
 * 构建克制且多类型的精选运营基线（总量控制在约 20 条，覆盖 10 种不同异常/协同类型），
 * 仅用于手动演练，对比多枪与单枪停服，不写入可靠度历史。
 */
export function buildCuratedInboxBaseline(stations = [], {
  entrancePhoto = '',
  topdownPhoto = '',
  maxTotal = 20,
  existingCount = 0,
} = {}) {
  const list = Array.isArray(stations) ? stations : []
  if (list.length === 0) {
    return { records: [], coverOverrides: {}, plots: [] }
  }

  // 优先挑选「公开在服且非暂停开放、枪数 >= 6」且空间分散的真实站点，避免给停运站分配「在充冲突/预约锁桩」等矛盾事件
  const isOperationalPublic = s => (
    s
    && s.publicAccess !== false
    && s.statusKey !== 'unavailable'
    && s.openingHours !== '暂停开放'
    && s.accessPolicy !== '暂停开放'
  )
  const openMultiGun = list.filter(s => isOperationalPublic(s) && (s.totalGuns || 0) >= 6)
  const openAny = list.filter(isOperationalPublic)
  const multiGun = list.filter(s => (s.totalGuns || 0) >= 6)
  const pool = openMultiGun.length >= 12
    ? openMultiGun
    : (openAny.length >= 12 ? openAny : (multiGun.length >= 12 ? multiGun : list))
  const stride = Math.max(1, Math.floor(pool.length / 13))
  const picked = []
  const usedIds = new Set()
  for (let i = 0; i < pool.length && picked.length < 13; i += stride) {
    const st = pool[i]
    if (!st || usedIds.has(st.id)) continue
    usedIds.add(st.id)
    picked.push(st)
  }
  for (const st of pool) {
    if (picked.length >= 13) break
    if (!usedIds.has(st.id)) {
      usedIds.add(st.id)
      picked.push(st)
    }
  }

  const pickAt = idx => picked[idx % picked.length]
  const bayFor = (st, desired) => {
    const cap = Math.max(1, Number(st?.totalGuns || 6))
    const num = Math.min(desired, cap)
    return String(num).padStart(2, '0')
  }

  const s0 = pickAt(0) // 故障封停 #1：高频常障站（累计封锁 4 次，联动服务能力收缩）
  const s1 = pickAt(1) // 故障封停 #2：偶发单枪故障站（累计 1 次 < 3 次门槛，仅服务降容、不影响需求）
  const s2 = pickAt(2) // 回传纠错 #1：枪号与在充遥测心跳冲突
  const s3 = pickAt(3) // 回传纠错 #2：封面实拍疑似误传
  const s4 = pickAt(4) // 占位排队 #1：油车占位达标 3/3 待派单
  const s5 = pickAt(5) // 占位排队 #2：车主预约锁桩

  const shotMain = entrancePhoto ? [{ label: '现场实拍', time: '09:12', src: entrancePhoto }] : []
  const shotTop = topdownPhoto ? [{ label: '站区俯拍', time: '09:05', src: topdownPhoto }] : []

  // 每类错误仅保留 2–3 处精简代表站点（叠加真实手机端上报），避免冗余假数据刷屏
  const allCurated = [
    // 封停与故障 #1：枪头线缆破损（s0 常障站第 1 枪）
    {
      id: 'CL-OP-01',
      sourceKind: 'curated_ops',
      role: 'ops',
      status: 'unread',
      unread: true,
      prio: 'high',
      stationId: s0.id,
      stationName: s0.name,
      bayRaw: bayFor(s0, 1),
      bayNo: bayFor(s0, 1),
      title: `${shortStationName(s0.name)} ${bayFor(s0, 1)} 枪 · 枪头线缆破损紧急封枪`,
      desc: '该站近 7 日已累计封锁 4 次，当前 2 枪停服，服务覆盖收缩，潜在需求不变',
      recvAt: '09:42',
      flags: ['高频常障', '枪头破损'],
      uploadIssue: null,
      origin: { device: '运维端 · 巡检终端', who: '运维 · 李工', gps: '站内围栏已验' },
      compare: [{ k: '枪位状态', old: '正常运营', neu: '故障封枪', changed: true }],
      shots: shotMain,
      events: [{ t: '09:42', name: 'fault.reported', note: '巡检发现枪头外皮开裂并立即封枪' }],
      actions: [
        { key: 'seal', label: '确认封枪并派修', note: '派运维更换枪线组件' },
      ],
      raw: { event: 'fault.reported', faultType: '枪头线缆破损' },
    },
    // 封停与故障 #1（同站第 2 枪）：功率模块过温
    {
      id: 'CL-OP-02',
      sourceKind: 'curated_ops',
      role: 'ops',
      status: 'pending',
      unread: false,
      prio: 'high',
      stationId: s0.id,
      stationName: s0.name,
      bayRaw: bayFor(s0, 2),
      bayNo: bayFor(s0, 2),
      title: `${shortStationName(s0.name)} ${bayFor(s0, 2)} 枪 · 功率模块过温停机`,
      desc: '整流模块温升告警自动保护停机，散热风扇异常',
      recvAt: '09:35',
      flags: ['过温保护'],
      uploadIssue: null,
      origin: { device: '桩体 BMS 直传', who: '运维 · 王工', gps: '站内围栏已验' },
      compare: [{ k: '模块温度', old: '48°C', neu: '84°C 过温保护', changed: true }],
      shots: shotTop,
      events: [{ t: '09:35', name: 'fault.reported', note: '功率模块触发过温保护' }],
      actions: [{ key: 'seal', label: '派运维清灰换扇', note: '生成现场检修单' }],
      raw: { event: 'fault.reported', faultType: '功率模块过温' },
    },
    // 封停与故障 #2：地锁无法抬起（s1 偶发单次站，不影响需求）
    {
      id: 'CL-OP-03',
      sourceKind: 'curated_ops',
      role: 'ops',
      status: 'unread',
      unread: true,
      prio: 'mid',
      stationId: s1.id,
      stationName: s1.name,
      bayRaw: bayFor(s1, 2),
      bayNo: bayFor(s1, 2),
      title: `${shortStationName(s1.name)} ${bayFor(s1, 2)} 枪 · 地锁卡滞无法抬起`,
      desc: '单枪故障仅折减服务容量，片区需求保持不变',
      recvAt: '09:11',
      flags: ['地锁故障', '偶发单次'],
      uploadIssue: null,
      origin: { device: '车主端 · 现场报修', who: '车主 豫K·A73105', gps: '距站 8m' },
      compare: [{ k: '智能地锁', old: '正常升降', neu: '半抬卡滞', changed: true }],
      shots: shotMain,
      events: [{ t: '09:11', name: 'fault.reported', note: '地锁电机卡滞' }],
      actions: [{ key: 'seal', label: '派运维检修地锁', note: '现场排查电机与限位' }],
      raw: { event: 'fault.reported', faultType: '地锁无法抬起' },
    },
    // 回传待纠错 #1：枪号冲突（s2）
    {
      id: 'CL-TR-04',
      sourceKind: 'curated_ops',
      role: 'ops',
      status: 'unread',
      unread: true,
      prio: 'high',
      stationId: s2.id,
      stationName: s2.name,
      bayRaw: bayFor(s2, 1),
      bayNo: bayFor(s2, 1),
      title: `${shortStationName(s2.name)} ${bayFor(s2, 1)} 枪 · 报修枪号与在充遥测冲突`,
      desc: `上报 ${bayFor(s2, 1)} 枪无法充电，但实时心跳显示该枪正在 86kW 稳定输出，疑似邻枪 ${bayFor(s2, 2)} 填错枪号`,
      recvAt: '09:40',
      flags: ['枪号冲突', '待纠错'],
      uploadIssue: {
        code: 'wrong_bay',
        label: `上报 ${bayFor(s2, 1)} 枪正在充电，建议改绑至 ${bayFor(s2, 2)} 枪`,
        suggestBay: bayFor(s2, 2),
      },
      origin: { device: '运维端 · 快捷报修', who: '运维 · 陈工', gps: '站内围栏已验' },
      compare: [
        { k: '申报枪号', old: `${bayFor(s2, 1)} 枪（实时在充）`, neu: `建议改绑 ${bayFor(s2, 2)} 枪`, changed: true },
      ],
      shots: shotMain,
      events: [{ t: '09:40', name: 'fault.reported', note: '系统拦截：与遥测电流心跳冲突' }],
      actions: [{ key: 'seal', label: '改绑正确枪号', note: '在纠错台一键修正枪号' }],
      raw: { event: 'fault.reported', faultType: '枪号填错' },
    },
    // 回传待纠错 #2：候选地块 GPS 围栏漂移
    {
      id: 'CL-SV-06',
      sourceKind: 'curated_ops',
      role: 'survey',
      status: 'unread',
      unread: true,
      prio: 'mid',
      stationId: '',
      stationName: '候选地块 P-08（文峰路南侧公共场）',
      plot: 'P-08',
      lng: 113.8358,
      lat: 34.0226,
      bayRaw: '',
      bayNo: '',
      title: '候选地块 P-08 · 勘察 GPS 偏移 ±38m 超出围栏',
      desc: '实拍定位偏移 38m（上限 25m），请在候选地块核验中校准后采纳或退回重采',
      recvAt: '09:26',
      flags: ['围栏漂移 ±38m'],
      uploadIssue: {
        code: 'gps_drift',
        label: 'GPS 定位漂移 ±38m（超出 ≤25m 围栏门槛）',
      },
      origin: { device: '勘察端 · 水印相机', who: '勘察 · 周工', gps: '113.8358, 34.0226' },
      compare: [{ k: '围栏偏移', old: '≤ 25m 合规', neu: '±38m 超限', changed: true }],
      shots: shotTop,
      events: [{ t: '09:26', name: 'survey.submitted', note: '候选地块围栏漂移拦截' }],
      actions: [{ key: 'adopt', label: '校准并人工采纳', note: '确认位置并入库候选池' }],
      raw: { event: 'survey.submitted' },
    },
    // 占位与排队 #1：油车占位（s4）
    {
      id: 'CL-OW-07',
      sourceKind: 'curated_ops',
      role: 'owner',
      status: 'unread',
      unread: true,
      prio: 'high',
      stationId: s4.id,
      stationName: s4.name,
      bayRaw: bayFor(s4, 1),
      bayNo: bayFor(s4, 1),
      title: `${shortStationName(s4.name)} ${bayFor(s4, 1)} 枪 · 非充电燃油车占位`,
      desc: '车主现场拍照回报燃油车占用快充位，可通知运维清场或推送邻站引导',
      recvAt: '09:38',
      flags: ['油车占位'],
      uploadIssue: null,
      origin: { device: '车主端 · 拍照举报', who: '车主 豫K·B55210', gps: '距站 6m' },
      compare: [{ k: '车位状态', old: '空闲可充', neu: '油车占位', changed: true }],
      shots: shotMain,
      events: [{ t: '09:38', name: 'owner.feedback', note: '车主核验占位拍照上报' }],
      actions: [
        { key: 'toOps', label: '通知运维清场', note: '立即派清场单' },
        { key: 'reply', label: '回复车主进度', note: '安抚并推送邻枪引导' },
      ],
      raw: { event: 'owner.feedback', faultType: '油车占位' },
    },
    // 占位与排队 #2：车主预约锁桩（s5）
    {
      id: 'CL-LK-08',
      sourceKind: 'curated_ops',
      role: 'owner',
      status: 'pending',
      unread: false,
      prio: 'mid',
      stationId: s5.id,
      stationName: s5.name,
      bayRaw: bayFor(s5, 1),
      bayNo: bayFor(s5, 1),
      title: `${shortStationName(s5.name)} ${bayFor(s5, 1)} 枪 · 豫K·D81203 预约锁桩 15 分钟`,
      desc: '车主已缴纳锁桩保证金，预计 6 分钟内进场插枪',
      recvAt: '09:31',
      flags: ['预约锁桩'],
      uploadIssue: null,
      origin: { device: '车主端 · 提前锁桩', who: '豫K·D81203', gps: '在途 1.2km' },
      compare: [{ k: '锁桩状态', old: '空闲', neu: '已锁止 15m', changed: true }],
      shots: [],
      events: [{ t: '09:31', name: 'bay_lock.created', note: '创建 15 分钟预约锁桩' }],
      actions: [
        { key: 'redeem', label: '核销入场充电', note: '转入充电中' },
        { key: 'release', label: '超时释放枪位', note: '恢复空闲' },
      ],
      raw: { event: 'bay_lock.created' },
    },
  ]

  const budget = Math.max(0, maxTotal - Math.max(0, existingCount))
  const curatedRecords = allCurated.slice(0, budget)
  const coverOverrides = {}

  const plots = [
    {
      id: 'P-08',
      sourceKind: 'curated_plot',
      recId: 'CL-SV-06',
      name: '文峰路南侧公共停车场 P-08',
      lng: 113.8358,
      lat: 34.0226,
      cab: '距配变 140m',
      estBays: 10,
      offsetM: 38,
      fenceStatus: 'drift_out',
      surveyor: '周工',
      at: '09:26',
      shot: topdownPhoto || '',
      note: '实拍定位漂移 ±38m，建议校准坐标或退回现场重测',
    },
    {
      id: 'P-09',
      sourceKind: 'curated_plot',
      recId: 'CL-SV-20',
      name: '颖昌路北侧辅道空地 P-09',
      lng: 113.8162,
      lat: 34.0341,
      cab: '距配变 95m',
      estBays: 8,
      offsetM: 9,
      fenceStatus: 'in_fence',
      surveyor: '林工',
      at: '08:58',
      shot: entrancePhoto || '',
      note: '围栏内精准定位（±9m），进出通道满足右进右出要求，可直接采纳入库',
    },
  ]

  return {
    records: curatedRecords,
    coverOverrides,
    plots,
  }
}

/**
 * 构建候选地块核验列表（v13 模块四）：融合真实后端外业勘察与本地模拟勘察地块，按围栏偏移阈值动态判定漂移状态。
 */
export function buildInboxPlots({
  stations = [],
  fieldSurveys = [],
  localPlots = [],
  plotPatches = {},
  fenceMaxOffset = DEFAULT_FENCE_MAX_OFFSET,
} = {}) {
  const out = []

  for (const sv of (fieldSurveys || [])) {
    if (!sv) continue
    const id = sv.survey_id || `SV-${sv.id}`
    const patch = plotPatches[id] || {}
    const matched = findStationInList(stations, sv)
    const lng = Number.isFinite(Number(sv.lng)) ? Number(sv.lng) : (matched?.lng ?? 113.8244)
    const lat = Number.isFinite(Number(sv.lat)) ? Number(sv.lat) : (matched?.lat ?? 34.0291)
    const upper = String(sv.status || 'SUBMITTED').toUpperCase()
    const rawOffset = patch.offsetM ?? Number(sv.spatial_snapshot?.gps_offset_m ?? (upper === 'REJECTED' ? 36 : 8))
    const offsetM = Number.isFinite(rawOffset) ? Math.max(0, Math.round(rawOffset)) : 8
    let fenceStatus = patch.fenceStatus
    if (!fenceStatus) {
      if (upper === 'APPROVED') fenceStatus = 'adopted'
      else if (upper === 'REJECTED' || offsetM > fenceMaxOffset) fenceStatus = 'drift_out'
      else fenceStatus = 'in_fence'
    }
    const shot = Array.isArray(sv.photo_urls) && sv.photo_urls[0] ? sv.photo_urls[0] : ''
    const totalGuns = (Number(sv.dc_count) || 0) + (Number(sv.ac_count) || 0)

    out.push({
      id,
      sourceKind: 'backend_survey',
      backendId: sv.survey_id || sv.id,
      recId: id,
      name: patch.name || sv.station_name || matched?.name || `勘察点 ${id}`,
      lng,
      lat,
      cab: patch.cab || (sv.spatial_snapshot?.cab_dist || '待核'),
      estBays: totalGuns > 0 ? totalGuns : 8,
      offsetM,
      fenceStatus,
      surveyor: sv.surveyor || sv.surveyor_id || '外业勘察组',
      at: formatClockFromIso(sv.updated_at || sv.created_at) || '实时',
      shot,
      note: patch.note || sv.note || '移动端实景勘察回传，请核验定位围栏与实拍图',
    })
  }

  for (const lp of (localPlots || [])) {
    if (!lp) continue
    const patch = plotPatches[lp.id] || {}
    const offsetM = patch.offsetM ?? lp.offsetM
    let fenceStatus = patch.fenceStatus ?? lp.fenceStatus
    if (fenceStatus !== 'adopted' && offsetM > fenceMaxOffset) {
      fenceStatus = 'drift_out'
    }
    out.unshift({
      ...lp,
      ...patch,
      offsetM,
      fenceStatus,
    })
  }

  return out
}

/**
 * 解析单站最终封面：优先本地封面纠错覆写，其次真实后端外业勘察照片，均无时返回 null（渲染默认建筑蓝图）。
 */
export function resolveStationCover(station, { fieldSurveys = [], coverOverrides = {} } = {}) {
  if (!station) return null
  if (Object.prototype.hasOwnProperty.call(coverOverrides, station.id)) {
    return coverOverrides[station.id]
  }
  const latestSurvey = getStationLatestSurvey(station, fieldSurveys)
  if (latestSurvey?.photoUrl) {
    return {
      src: latestSurvey.photoUrl,
      who: latestSurvey.survey?.surveyor || '勘察组',
      role: 'survey',
      device: '勘察端 · 实景直传',
      at: formatClockFromIso(latestSurvey.survey?.updated_at || latestSurvey.survey?.created_at) || '实时',
      gps: '站内围栏已验',
      issue: '',
      history: [],
    }
  }
  return null
}

/**
 * 计算单座真实充电站的完整实时态势（含车位矩阵、回传集合、各态计数、排队估算、封面与待纠错数）。
 */
export function computeInboxStationSnapshot(station, {
  serviceSeries = null,
  dayType = 'weekday',
  activeHour = 9,
  records = [],
  fieldSurveys = [],
  bayOverridesByStation = {},
  coverOverrides = {},
} = {}) {
  const safeHour = normalizeHourIndex(activeHour)
  const baseLoadPct = serviceSeries?.hours[safeHour]?.loadPct ?? undefined
  const live = evaluateStationLiveChargingState(station, { baseLoadPct, hourIndex: safeHour })
  const bays = buildBaselineInboxBays(station, { dayType, activeHour: safeHour, baseLoadPctOverride: baseLoadPct })
  const stationRecords = (records || []).filter(r => r.stationId === station.id)

  const sealedBays = new Map()
  // 将回传记录绑定到真实枪位并叠加车位状态（纯计算不修改外部 record 对象）
  for (const r of stationRecords) {
    if (r.status === 'closed') continue
    const bayNo = resolveBayNoInBays(bays, r.bayRaw) || r.bayNo
    if (!bayNo) continue
    const target = bays.find(b => b.no === bayNo)
    if (!target) continue

    if (r.uploadIssue && r.uploadIssue.code === 'wrong_bay') {
      target.rec = r.id
      target.conflict = r.id
      continue
    }

    // 历史工单可能缺少分类，已封枪标记仍须生效。
    if (r.raw?.backend?.bay_sealed === true) sealedBays.set(bayNo, r)
    if (r.raw?.event === 'report.feedback') continue
    target.rec = r.id
    if (r.recvAt) target.at = r.recvAt
    const ev = r.raw?.event
    if (r.sourceKind === 'backend_fault' && r.raw?.backend?.bay_sealed !== true && ev !== 'owner.feedback') {
      target.note = '现场上报 · 待核实'
      continue
    }
    if (ev === 'fault.reported') {
      target.st = 'fault'
      target.plate = ''
      target.soc = null
      target.kw = 0
      target.err = r.title.replace(/^.*?(?:枪|[DA]\d{1,2})\s*/, '').trim() || 'PC 确认封枪'
    } else if (ev === 'fault.repaired') {
      target.st = 'fault'
      target.plate = ''
      target.soc = null
      target.kw = 0
      target.err = ''
      target.note = '待验收'
    } else if (ev === 'bay_lock.created') {
      target.st = 'locked'
      target.soc = null
      target.kw = 0
      target.plate = (r.title.match(/豫[A-Z]·[A-Z0-9]+/) || [r.origin?.who || '已锁桩'])[0]
      target.note = '锁止 15 分钟'
    } else if (ev === 'bay_lock.redeemed') {
      target.st = 'charging'
      target.plate = (r.title.match(/豫[A-Z]·[A-Z0-9]+/) || ['豫K·D81203'])[0]
      target.soc = target.soc || 22
      target.kw = target.kw || 84
    } else if (ev === 'owner.feedback') {
      target.st = 'blocked'
      target.plate = ''
      target.soc = null
      target.kw = 0
      target.note = '非充电车占位'
    }
  }

  // 后端封枪优先于本地修正、预约与模拟回传。
  const stationOverrides = bayOverridesByStation[station.id] || {}
  for (const [bayNo, patch] of Object.entries(stationOverrides)) {
    const target = bays.find(b => b.no === bayNo)
    if (target && patch) {
      Object.assign(target, patch)
    }
  }

  // 本地空闲修正不能覆盖仍在生效的预约与占位。
  for (const r of stationRecords) {
    if (r.status === 'closed' || r.uploadIssue?.code === 'wrong_bay') continue
    const blocked = r.raw?.backend?.category === 'occupied'
    if (!blocked && r.sourceKind !== 'backend_lock') continue
    const no = resolveBayNoInBays(bays, r.bayRaw) || r.bayNo
    const bay = bays.find(b => b.no === no)
    if (bay && bay.st !== 'fault' && bay.st !== 'blocked') {
      bay.st = blocked ? 'blocked' : 'locked'
      bay.soc = null
      bay.kw = 0
      bay.rec = r.id
    }
  }

  for (const [no, record] of sealedBays) {
    const bay = bays.find(item => item.no === no)
    Object.assign(bay, {
      st: 'fault', plate: '', soc: null, kw: 0, rec: record.id,
      err: record.raw.backend.fault_labels?.join(' / ') || '故障封枪',
      note: '', stationHold: false,
    })
  }

  const cover = resolveStationCover(station, { fieldSurveys, coverOverrides })
  const count = stateKey => bays.filter(b => b.st === stateKey).length
  const faultCount = count('fault')
  const offlineCount = count('offline')
  const fullStationSealed = bays.length >= 2 && faultCount >= bays.length
  const stationClosed = bays.length > 0 && offlineCount >= bays.length
  const issueReps = stationRecords.filter(r => r.uploadIssue && r.status !== 'closed').length
  const coverIssue = cover && cover.issue ? 1 : 0
  const conflictCount = bays.filter(b => Boolean(b.conflict)).length

  return {
    station,
    bays,
    serviceSeries,
    reps: stationRecords,
    cover,
    loadPct: live.loadPct,
    isOpen: live.isOpen && !fullStationSealed && !stationClosed,
    fullStationSealed,
    stationClosed,
    charging: count('charging'),
    full: count('full'),
    idle: count('idle'),
    locked: count('locked'),
    blocked: count('blocked'),
    fault: faultCount,
    unverifiedFaults: stationRecords.filter(isUnverifiedFault).length,
    offline: offlineCount,
    conflictCount,
    queue: live.queueVehicles || 0,
    unread: stationRecords.filter(r => r.unread).length,
    pending: stationRecords.filter(r => r.status === 'pending' || r.status === 'unread' || r.status === 'awaiting').length,
    needmore: stationRecords.filter(r => r.status === 'needmore').length,
    closed: stationRecords.filter(r => r.status === 'closed').length,
    uploadIssues: issueReps + coverIssue,
    errorBays: bays.filter(b => b.st === 'fault' || b.st === 'blocked' || Boolean(b.conflict) || Boolean(b.err)),
    latest: stationRecords.slice().sort((a, b) => String(b.recvAt || '').localeCompare(String(a.recvAt || '')))[0] || null,
  }
}

/**
 * 为站点总览卡片生成单色微缩枪位条（v13 风格：黑=空闲，白=非空闲，柔粉斜纹+圆点=报错/冲突）。
 * 真实站点可能拥有 2~60 把枪：<=16 枪时 1:1 展示，>16 枪时按 16 槽等比保留全部报错枪位，避免超密窄线。
 */
export function buildStationMicroBar(bays = [], maxSlots = 16) {
  const list = Array.isArray(bays) ? bays : []
  if (list.length === 0) return []
  const toCell = (b) => {
    const isErr = Boolean(b.conflict || b.st === 'fault' || b.st === 'blocked' || b.err)
    const kind = isErr ? 'err' : (b.st === 'idle' ? 'idle' : 'busy')
    const tip = `${b.no} 枪 · ${isErr ? `报错：${b.err || (b.conflict ? '枪号冲突' : '异常不可充')}` : (b.st === 'idle' ? '空闲可充' : '非空闲')}`
    return { key: b.no, kind, tip }
  }
  if (list.length <= maxSlots) {
    return list.map(toCell)
  }

  const errList = list.filter(b => b.conflict || b.st === 'fault' || b.st === 'blocked' || b.err)
  const errSlots = Math.min(errList.length, Math.max(1, Math.floor(maxSlots / 2)))
  const remainingSlots = maxSlots - errSlots
  const healthyList = list.filter(b => !(b.conflict || b.st === 'fault' || b.st === 'blocked' || b.err))
  const idleCount = healthyList.filter(b => b.st === 'idle').length
  const idleSlots = healthyList.length > 0
    ? Math.round((idleCount / healthyList.length) * remainingSlots)
    : 0
  const busySlots = Math.max(0, remainingSlots - idleSlots)

  const cells = []
  for (let i = 0; i < errSlots; i += 1) {
    cells.push(toCell(errList[i]))
  }
  for (let i = 0; i < idleSlots; i += 1) {
    cells.push({ key: `idle-${i}`, kind: 'idle', tip: `空闲可充（全站共 ${idleCount}/${list.length} 枪空闲）` })
  }
  for (let i = 0; i < busySlots; i += 1) {
    cells.push({ key: `busy-${i}`, kind: 'busy', tip: `非空闲占用（共 ${list.length} 枪）` })
  }
  return cells
}

/**
 * v13 左侧栏「不能充电紧急速览」：筛选故障封枪、枪头破损、枪号冲突及油车占位等阻断充电回传，并按站:枪去重。
 */
export function getUrgentNoChargeRecords(records = []) {
  const seenKey = new Set()
  return (records || [])
    .filter((r) => {
      if (!r || r.status === 'closed') return false
      const ev = r.raw?.event
      if (ev === 'fault.repaired' || ev === 'bay_lock.created') return false
      const hay = `${r.title || ''} ${r.desc || ''} ${(r.flags || []).join(' ')}`
      return (
        ev === 'fault.reported'
        || r.uploadIssue?.code === 'wrong_bay'
        || /破损|无显示|故障|封枪|无输出|不能充|无法充|急停|油车占位|占位/.test(hay)
      )
    })
    .slice()
    .sort((a, b) => (
      (b.uploadIssue ? 1 : 0) - (a.uploadIssue ? 1 : 0)
      || (b.prio === 'high' ? 1 : 0) - (a.prio === 'high' ? 1 : 0)
      || String(b.recvAt || '').localeCompare(String(a.recvAt || ''))
    ))
    .filter((r) => {
      const k = `${r.stationId || r.plot || r.id}:${r.bayNo || ''}`
      if (seenKey.has(k)) return false
      seenKey.add(k)
      return true
    })
}

export function getOwnerFeedbacksForBay(records, stationId, bayNo) {
  return (records || []).filter(r => (
    r.role === 'owner'
    && r.stationId === stationId
    && r.bayNo === bayNo
    && r.status !== 'closed'
    && (!r.uploadIssue || r.uploadIssue.code !== 'wrong_bay')
    && r.raw?.event === 'owner.feedback'
  ))
}

/**
 * 依据枪位当前状态与可配置的车主上报门槛生成右侧「解决条件 / 运行条件」说明。
 */
export function buildBayConditionMeta(bay, fbCount = 0, ownerGate = OWNER_REPORT_GATE) {
  const gate = Math.max(1, Number(ownerGate) || OWNER_REPORT_GATE)
  if (!bay) {
    return {
      tone: '',
      title: '车位资料待核实',
      badge: '无枪位数据',
      desc: '该站暂无明确枪数记录，可通过 2D/3D 视图查看周边位置，地块核验请从 3D 新增选址发起。',
    }
  }
  const gateOn = fbCount >= gate
  if (bay.st === 'blocked') {
    return {
      tone: gateOn ? 'ready' : 'warn',
      title: '占位核实',
      badge: `上报 ${fbCount}/${gate} 条`,
      desc: '核实后可提醒挪车或派运维清场，无需封枪。',
    }
  }
  if (bay.st === 'fault') {
    return {
      tone: 'danger',
      title: '解决条件 · 故障封枪与解封验收',
      badge: bay.err ? '待修验收' : '已封枪',
      desc: '验收修后实拍并确认修复成功后解封。',
    }
  }
  if (bay.st === 'full') {
    return {
      tone: 'ready',
      title: '释放条件 · 已充满防超时占位',
      badge: 'SOC 100%',
      desc: '车辆已充满待驶离，可向车主推送取车提醒、发安抚券或直接派发挪车单。',
    }
  }
  if (bay.st === 'charging') {
    return {
      tone: '',
      title: '运行条件 · 实时供电遥测正常',
      badge: `${bay.soc ?? 0}% · ${bay.kw ?? 0} kW`,
      desc: '当前充电正常进行，支持一键推送实时进度或必要时远程停止充电。',
    }
  }
  if (bay.st === 'locked') {
    return {
      tone: 'warn',
      title: '锁桩条件 · 到站核销或超时释放',
      badge: '锁止中',
      desc: `${bay.note || '预约锁桩有效期内'}，可为车主延时、保底转锁或超时一键释放枪位。`,
    }
  }
  if (bay.st === 'offline') {
    return {
      tone: 'danger',
      title: '恢复条件 · 心跳中断需唤醒巡检',
      badge: '离线异常',
      desc: `${bay.note || '心跳中断超过阈值'}，建议先尝试远程唤醒，无效则直接派发离线巡检单。`,
    }
  }
  return {
    tone: '',
    title: '可用条件 · 空闲待命可立即调度',
    badge: '空闲可锁',
    desc: '枪位健康且无未闭环告警，支持直接代客预锁或人工标记故障封枪。',
  }
}

/**
 * 按现场异常频道 × 处置进度 × 角色 × 关键词筛选并排序站点快照列表。
 */
export function filterAndSortInboxSnapshots(snapshots, {
  channel = 'all',
  stageFilter = 'all',
  role = 'all',
  query = '',
  sort = 'fault',
} = {}) {
  const nav = INBOX_NAV_CHANNELS.find(n => n.id === channel) || INBOX_NAV_CHANNELS[0]
  const stageObj = stageFilter && stageFilter !== 'all'
    ? INBOX_STAGE_FILTERS.find(s => s.id === stageFilter)
    : null
  const q = String(query || '').trim().toLowerCase()

  const filtered = (snapshots || []).filter((snap) => {
    if (!nav.test(snap)) return false
    if (stageObj && !stageObj.test(snap)) return false
    if (role !== 'all' && !snap.reps.some(r => r.role === role)) return false
    if (!q) return true
    const hay = [
      snap.station.name,
      snap.station.address,
      snap.station.kindLabel,
      snap.station.id,
      ...snap.bays.map(b => `${b.no} ${b.bayCode} ${b.plate} ${b.err} ${b.note}`),
      ...snap.reps.map(r => `${r.id} ${r.title} ${r.desc} ${r.uploadIssue?.label || ''}`),
    ].join(' ').toLowerCase()
    return hay.includes(q)
  })

  const sorted = filtered.slice()
  if (sort === 'fault') {
    const openStations = new Set(filtered.filter(hasOpenReport))
    sorted.sort((a, b) => (
      Number(openStations.has(b)) - Number(openStations.has(a))
      || (b.fault * 3 + b.uploadIssues * 2 + b.blocked) - (a.fault * 3 + a.uploadIssues * 2 + a.blocked)
      || (b.unverifiedFaults ?? 0) - (a.unverifiedFaults ?? 0)
      || b.unread - a.unread
      || b.reps.length - a.reps.length
      || b.queue - a.queue
      || b.station.totalGuns - a.station.totalGuns
    ))
  } else if (sort === 'report') {
    sorted.sort((a, b) => b.reps.length - a.reps.length || b.unread - a.unread || b.station.totalGuns - a.station.totalGuns)
  } else if (sort === 'name') {
    sorted.sort((a, b) => a.station.name.localeCompare(b.station.name, 'zh-Hans-CN'))
  }
  return sorted
}

/**
 * 将站点回传台中的实时车位覆盖状态转换为 MapLibre 3D 沙盘可识别的逐枪覆盖映射（stationId -> bayCode -> state）。
 */
export function buildBayOverridesFor3D(snapshotsMap) {
  const out = {}
  if (!snapshotsMap) return out
  const entries = snapshotsMap instanceof Map ? snapshotsMap.entries() : Object.entries(snapshotsMap)
  for (const [stationId, snap] of entries) {
    if (!snap || !Array.isArray(snap.bays) || snap.bays.length === 0) continue
    const bayMap = {}
    for (const bay of snap.bays) {
      let state3d = 'idle'
      if (bay.st === 'charging') state3d = 'charging'
      else if (bay.st === 'full' || bay.st === 'blocked') state3d = 'occupied'
      else if (bay.st === 'locked') state3d = 'locked'
      else if (bay.st === 'fault') state3d = 'fault'
      else if (bay.st === 'offline') state3d = 'offline'
      bayMap[bay.bayCode] = {
        state: state3d,
        liveLocked: bay.st === 'fault' && Boolean(bay.rec),
        socPct: bay.soc,
        actualPowerKw: bay.kw || null,
        faultLabel: bay.conflict ? '上报与心跳冲突' : (bay.err || bay.note || ''),
      }
    }
    out[stationId] = bayMap
  }
  return out
}

// 通知只带站名，先核对全名。简称命中多座站时保留原文，避免跳错站。
function dispatchStationId(stations, name) {
  if (!name) return ''
  const exact = stations.filter(st => st.name === name)
  const matches = exact.length ? exact : stations.filter(st => matchStationToRecord(st, { station_name: name }))
  return matches.length === 1 ? matches[0].id : ''
}

function driverResponse(dispatch) {
  const choice = { stay: '留在本站', transfer: '前往邻站', dismissed: '稍后再看' }[dispatch.chosen_option]
  if (choice) return choice
  if (dispatch.driver_ack?.action === 'dismissed') return '稍后再看'
  if (dispatch.driver_ack) return '车主已响应'
  return dispatch.active ? '待车主确认' : '未收到回执'
}

/**
 * 将后端车主决策与通知历史与已派发外业勘察单转换为统一任务清单条目，与本地派发工单融合。
 */
export function buildInboxTasks({
  stations = [],
  dispatchHistory = [],
  fieldSurveys = [],
  localTasks = [],
} = {}) {
  const list = [...(localTasks || [])]

  for (const d of (dispatchHistory || [])) {
    if (!d) continue
    const arrival = d.dispatch_kind === 'ARRIVAL_DECISION'
    const destination = d.to_station && d.to_station !== d.from_station ? d.to_station : ''
    const summary = { ARRIVAL_DECISION: '到站决策', OFFPEAK: '错峰优惠', REROUTE: '分流通知' }[d.dispatch_kind]
    list.push({
      // SSE 编号可能重复，以后端主键区分展开行。
      key: `dispatch-${d.id ?? d.ticket_ref}`,
      id: arrival ? `DS-${d.id}` : d.ticket_ref || `DS-${d.id}`,
      to: 'owner',
      stationId: dispatchStationId(stations, d.from_station),
      stationName: d.from_station || '调度站点',
      destination,
      destinationId: dispatchStationId(stations, destination),
      bay: d.bay_id || '全站',
      summary: summary || '车主通知',
      title: [d.reason, d.decision_payload?.notice].filter(Boolean).join('\n') || '历史通知',
      source: d.linked_task_id || d.ticket_ref || 'PC 调度',
      who: driverResponse(d),
      pushedAt: formatClockFromIso(d.pushed_at),
      ackedAt: formatClockFromIso(d.driver_ack?.acked_at),
      operator: d.operator,
      status: d.active ? (d.driver_ack ? '已接单' : '待接单') : '已完成',
      readonlyBackend: true,
    })
  }

  for (const sv of (fieldSurveys || [])) {
    if (!sv) continue
    const upper = String(sv.status || '').toUpperCase()
    const matched = findStationInList(stations, sv)
    const id = sv.survey_id || `SV-${sv.id}`
    const statusMap = {
      DISPATCHED: '已接单',
      SUBMITTED: '待验收',
      APPROVED: '已完成',
      REJECTED: '待接单',
    }
    list.push({
      id,
      to: 'survey',
      stationId: matched?.id || '',
      stationName: matched?.name || sv.station_name || '勘察点位',
      bay: '现场',
      summary: '外业勘察',
      title: `外业实景勘察核验（DC ${sv.dc_count ?? '—'} / AC ${sv.ac_count ?? '—'}）`,
      source: id,
      who: sv.surveyor || sv.surveyor_id || '外业勘察组',
      updatedAt: formatClockFromIso(sv.updated_at || sv.created_at),
      status: statusMap[upper] || '待验收',
      readonlyBackend: true,
    })
  }

  return list
}

/**
 * 提取发件人头像首字（兼容导出）。
 */
export function getSenderInitial(who, role) {
  const cleaned = String(who || '').replace(/^移动端模拟\s*·\s*/, '').trim()
  if (!cleaned) return role && INBOX_ROLES[role] ? INBOX_ROLES[role].glyph : '端'
  if (cleaned.startsWith('车主')) return '车'
  return cleaned[0]
}

/**
 * 最大余数法百分比取整（v13 环形图核心算法：保证各段百分比合计恒等于 100%）。
 */
export function computeRoundedPercents(counts = []) {
  const total = counts.reduce((sum, n) => sum + (Number(n) || 0), 0)
  if (total <= 0) return counts.map(() => 0)
  const raw = counts.map((n, idx) => {
    const exact = ((Number(n) || 0) / total) * 100
    return { idx, floor: Math.floor(exact), rem: exact - Math.floor(exact) }
  })
  let diff = 100 - raw.reduce((sum, item) => sum + item.floor, 0)
  for (const item of raw.slice().sort((a, b) => b.rem - a.rem)) {
    if (diff <= 0) break
    item.floor += 1
    diff -= 1
  }
  const out = new Array(counts.length).fill(0)
  for (const item of raw) {
    out[item.idx] = item.floor
  }
  return out
}

/**
 * 计算单座真实充电站「当前小时 + 前 4 小时 = 5 小时」来车充电滚动柱状图数据。
 * 复用快照所属日型的全区分时供需比，返回 Y 轴顶值与中值辅助刻度。
 */
export function computeFiveHourArrivals(snapshot, {
  dayType = 'weekday',
  baseHour = new Date().getHours(),
  hourOffset = 0,
} = {}) {
  const station = snapshot?.station
  const series = snapshot?.serviceSeries
  const hours = series?.dayType === dayType ? series.hours : []
  const seed = stableHash(station?.id || station?.name || 'station')
  const totalGuns = Math.max(2, Number(station?.totalGuns || snapshot?.bays?.length || 8))
  const kwFactor = station?.installedKw
    ? Math.min(1.65, Math.max(0.65, 0.72 + (station.installedKw / 600) * 0.55))
    : Math.min(1.6, Math.max(0.65, 0.65 + (totalGuns / 16) * 0.6))

  const safeBase = normalizeHourIndex(baseHour)
  const curHour = ((safeBase + Math.trunc(Number(hourOffset) || 0)) % 24 + 24) % 24
  const slots = []

  for (let offset = -4; offset <= 0; offset += 1) {
    const h = (curHour + offset + 24) % 24
    const loadPct = Number(hours[h]?.loadPct ?? 45)
    const baseCars = Math.max(2, Math.round((loadPct / 100) * 20 * kwFactor))
    const stationBias = (((seed + h * 7) % 5) - 2)
    const liveBoost = offset === 0
      ? Math.round(((snapshot?.charging || 0) + (snapshot?.queue || 0)) * 0.45)
      : 0
    const val = Math.max(1, baseCars + stationBias + liveBoost)
    slots.push({
      hour: h,
      label: `${String(h).padStart(2, '0')}:00`,
      isNow: offset === 0,
      val,
    })
  }

  const maxVal = Math.max(...slots.map(s => s.val), 10)
  const domainMax = Math.ceil(maxVal / 5) * 5
  const midVal = Math.round(domainMax / 2)
  const totalCars = slots.reduce((acc, s) => acc + s.val, 0)

  return {
    slots: slots.map(slot => ({
      ...slot,
      pct: Math.max(6, Math.round((slot.val / domainMax) * 100)),
    })),
    domainMax,
    midVal,
    totalCars,
    currentSlot: slots[slots.length - 1],
  }
}

/**
 * 计算单站充电枪状态分布空心环形图分段（SVG 真实圆周数学 + 最大余数法 100% 合计）。
 */
export function buildDonutSegments(bays = [], radius = 56) {
  const list = Array.isArray(bays) ? bays : []
  const total = list.length
  if (total === 0) {
    return { total: 0, circumference: Number((2 * Math.PI * radius).toFixed(2)), segments: [] }
  }

  const rawSegments = INBOX_BAY_STATE_ORDER
    .map(key => ({
      key,
      label: INBOX_BAY_LABEL[key].label,
      dot: INBOX_BAY_LABEL[key].dot,
      stroke: INBOX_BAY_LABEL[key].stroke,
      count: list.filter(b => b.st === key).length,
    }))
    .filter(seg => seg.count > 0)

  const percents = computeRoundedPercents(rawSegments.map(s => s.count))
  const circumference = 2 * Math.PI * radius
  let accAngle = 0
  const segments = rawSegments.map((seg, idx) => {
    const frac = seg.count / total
    const gap = rawSegments.length > 1 ? 2.5 : 0
    const arcLen = Math.max(2, frac * circumference - gap)
    const rotate = -90 + accAngle
    accAngle += frac * 360
    return {
      ...seg,
      pct: percents[idx],
      arcLen: Number(arcLen.toFixed(2)),
      circumference: Number(circumference.toFixed(2)),
      rotate: Number(rotate.toFixed(2)),
    }
  })

  return {
    total,
    circumference: Number(circumference.toFixed(2)),
    segments,
  }
}

/**
 * 生成值班交接摘要纯文本（v13 模块五，使用真实全网充电站数量）。
 */
export function buildShiftSummaryText({
  stationCount = 0,
  records = [],
  tasks = [],
  lastSyncAt = '',
  rangeLabel = '当前班次',
} = {}) {
  const closed = records.filter(r => r.status === 'closed').length
  const openIssues = records.filter(r => r.uploadIssue && r.status !== 'closed')
  const openTasks = tasks.filter(t => t.status !== '已完成').length
  const issueLine = openIssues.map(r => r.title).slice(0, 4).join('；') || '无遗留纠错项'
  return [
    `ChargeLink 交接班摘要（${rangeLabel} · ${lastSyncAt || formatClockNow()}）`,
    `- 全网 ${stationCount} 座实测站 · 回传共 ${records.length} 条，已闭环 ${closed} 条`,
    `- 待纠错拦截 ${openIssues.length} 条，未闭环协同工单 ${openTasks} 张`,
    `- 重点遗留：${issueLine}`,
  ].join('\n')
}

/**
 * 为存在排队或故障的站点寻找距离最近的健康空闲站，用于在 2D 地图无活跃调度时提供建议分流弧线。
 */
export function findNearestIdleReliefStation(sourceStation, allSnapshots = []) {
  if (!sourceStation || !Number.isFinite(sourceStation.lng) || !Number.isFinite(sourceStation.lat)) {
    return null
  }
  let best = null
  let bestDist = Infinity

  for (const snap of (allSnapshots || [])) {
    const candidate = snap?.station
    if (!candidate || candidate.id === sourceStation.id) continue
    if (snap.idle < 2 || snap.fault > 0 || snap.queue > 0) continue
    const d = Math.hypot(
      (candidate.lng - sourceStation.lng) * 92000,
      (candidate.lat - sourceStation.lat) * 111320,
    )
    if (d < 80 || d > 6000) continue
    if (d < bestDist) {
      bestDist = d
      best = {
        station: candidate,
        idle: snap.idle,
        distanceM: Math.round(d),
      }
    }
  }
  return best
}

/**
 * 判断后端报错单是否仍处于未处理/处理中活动态（RESOLVED / resolved 均视为已处理完成）。
 */
export function isActiveBackendErrorReport(rep) {
  if (!rep) return false
  return rep.status !== 'resolved' && String(rep.dispatch_stage || '').toUpperCase() !== 'RESOLVED'
}

/**
 * 收集在「处理通过 / 验收通过 / 恢复空闲 / 标为误报 / 标记已解决」时应同步删除的关联回传记录与后端报错/锁桩 ID。
 */
export function collectInboxRecordsForCleanup({
  records = [],
  explicitRecords = [],
  stationId = '',
  bayNo = '',
  stations = [],
  backendReports = [],
} = {}) {
  const byId = new Map()
  for (const r of (explicitRecords || [])) {
    if (r?.id) byId.set(r.id, r)
  }

  const targetStationId = String(stationId || '').trim()
  const targetBayNo = String(bayNo || '').trim()
  if (targetStationId && targetBayNo) {
    for (const r of (records || [])) {
      if (!r?.id || r.sourceKind === 'backend_survey') continue
      if (r.stationId === targetStationId && r.bayNo === targetBayNo) {
        byId.set(r.id, r)
      }
    }
  }

  const matchedRecords = [...byId.values()]
  const backendFaultIds = new Set()
  const backendLockIds = new Set()
  const recordIds = []

  for (const r of matchedRecords) {
    recordIds.push(r.id)
    if (r.sourceKind === 'backend_fault' && r.backendId != null) {
      backendFaultIds.add(String(r.backendId))
    } else if (r.sourceKind === 'backend_lock' && r.backendId != null) {
      backendLockIds.add(String(r.backendId))
    }
  }

  if (targetStationId && targetBayNo && Array.isArray(backendReports) && backendReports.length > 0) {
    const station = (stations || []).find(s => s.id === targetStationId) || null
    for (const rep of backendReports) {
      if (!rep || rep.id == null) continue
      const matched = station
        ? matchStationToRecord(station, rep)
        : (String(rep.station_id || '').trim() === targetStationId)
      if (!matched) continue
      const repBayNo = parseBayNoFallback(rep.bay_id, station?.totalGuns || 0)
      if (repBayNo === targetBayNo) {
        backendFaultIds.add(String(rep.id))
      }
    }
  }

  return {
    matchedRecords,
    recordIds,
    backendFaultIds: [...backendFaultIds],
    backendLockIds: [...backendLockIds],
  }
}
