// 服务监控顶栏情景参数模型（纯数据与纯函数，无 DOM 副作用）：
// 集中管理研究车程阈值、分时路网标签与数据口径。

import { getTimePeriodHourRange, TIME_PERIOD_LABELS } from '../../map/models/gridDemand.js'

// 固定研究车程阈值（分钟）：遵循项目学习约定，当前版本固定为 10 分钟研究情景基线，非地方强制标准
export const DEFAULT_TRAVEL_TIME_MIN = 10

// 数据口径徽标常量：显式标明服务监控使用研究情景参数，避免将模型/情景误读为实时遥测
export const SERVICE_DATA_SCOPE = {
  label: '情景估算',
  note: '负荷、枪位占用、排队和路况按所选情景估算。服务区仅计车程，排队时间单独估算。',
}

export function formatServiceAreaCoverage(coveragePct, travelTimeMinutes = DEFAULT_TRAVEL_TIME_MIN) {
  const value = Number.isFinite(coveragePct) ? `${coveragePct}%` : '—'
  return `${travelTimeMinutes} 分钟车程面积覆盖 ${value}`
}

// 按「日型 × 时段」映射的研究情景路况字典：
// tone 仅用于区分视觉语义（clear=畅通蓝绿，steady=平峰青蓝，peak=高峰暖琥珀）
const ROAD_SCENARIO_TABLE = {
  weekday: {
    early_morning: {
      key: 'weekday_early_morning',
      label: '凌晨路网畅通',
      tone: 'clear',
      note: '工作日凌晨情景假设：干道通行阻力较低，非实时路况。',
    },
    morning: {
      key: 'weekday_morning',
      label: '路网早高峰',
      tone: 'peak',
      note: '工作日上午情景假设：通勤早高峰通行速度偏低，非实时路况。',
    },
    afternoon: {
      key: 'weekday_afternoon',
      label: '午后路网平峰',
      tone: 'steady',
      note: '工作日下午情景假设：城区道路保持常规平峰通行速度，非实时路况。',
    },
    night: {
      key: 'weekday_night',
      label: '路网晚高峰',
      tone: 'peak',
      note: '工作日夜间情景假设：下班及夜间补能车流叠加，非实时路况。',
    },
  },
  weekend: {
    early_morning: {
      key: 'weekend_early_morning',
      label: '周末凌晨畅通',
      tone: 'clear',
      note: '周末凌晨情景假设：路网整体畅通，非实时路况。',
    },
    morning: {
      key: 'weekend_morning',
      label: '周末早间平峰',
      tone: 'steady',
      note: '周末上午情景假设：无明显通勤早高峰，道路通行相对平稳，非实时路况。',
    },
    afternoon: {
      key: 'weekend_afternoon',
      label: '周末出行高峰',
      tone: 'peak',
      note: '周末下午情景假设：商圈与休闲出行集中，局部路网压力上升，非实时路况。',
    },
    night: {
      key: 'weekend_night',
      label: '周末晚间平峰',
      tone: 'steady',
      note: '周末夜间情景假设：晚间返程平稳，非实时路况。',
    },
  },
}

// 路网与选址按整段情景计算，节点显示时段范围以区别于曲线选中的单个小时。
export function formatAnalysisPeriodLabel(periodValue, periodLabel, isActive) {
  if (!isActive || !Object.hasOwn(TIME_PERIOD_LABELS, periodValue)) return periodLabel
  const { startHour, endHour } = getTimePeriodHourRange(periodValue)
  const start = String(startHour).padStart(2, '0')
  const end = String(endHour + 1).padStart(2, '0')
  return `${periodLabel} ${start}:00–${end}:00`
}

// 根据日型与时段解析当前路网情景状态胶囊内容；未知输入回退至工作日上午情景，避免界面出现空标签
export function resolveRoadTrafficScenario(dayType, timePeriod) {
  const dayTable = ROAD_SCENARIO_TABLE[dayType] || ROAD_SCENARIO_TABLE.weekday
  return dayTable[timePeriod] || dayTable.morning
}
