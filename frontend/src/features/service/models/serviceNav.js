// 服务监控顶栏情景参数模型（纯数据与纯函数，无 DOM 副作用）：
// 集中管理固定研究车程阈值、代表时刻前缀与分时路网情景标签，供 TopNavBar 与后续服务分析模块共享。

// 固定研究车程阈值（分钟）：遵循项目学习约定，当前版本固定为 10 分钟研究情景基线，非地方强制标准
export const DEFAULT_TRAVEL_TIME_MIN = 10

// 四时段代表钟点：仅在「服务监控」激活节点前展示（如「09:00 · 上午」），保持非激活节点简洁不拥挤
export const TIME_PERIOD_CLOCK_MAP = {
  early_morning: '02:00',
  morning: '09:00',
  afternoon: '15:00',
  night: '20:00',
}

// 数据口径徽标常量：显式标明服务监控使用研究情景参数，避免将模型/情景误读为实时遥测
export const SERVICE_DATA_SCOPE = {
  label: '情景数据',
  note: '当前服务监控使用研究情景参数（固定 10 分钟车程与分时路况假设），非实时设备遥测或实时路况。',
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

// 格式化服务监控时间滑动条的节点文案：激活节点带代表时刻前缀（如「09:00 · 上午」），其余保持简短
export function formatServiceTimeLabel(periodValue, periodLabel, isActive) {
  const safeLabel = typeof periodLabel === 'string' ? periodLabel : ''
  if (!isActive) return safeLabel
  const clock = TIME_PERIOD_CLOCK_MAP[periodValue]
  if (!clock) return safeLabel
  return `${clock} · ${safeLabel}`
}

// 根据日型与时段解析当前路网情景状态胶囊内容；未知输入回退至工作日上午情景，避免界面出现空标签
export function resolveRoadTrafficScenario(dayType, timePeriod) {
  const dayTable = ROAD_SCENARIO_TABLE[dayType] || ROAD_SCENARIO_TABLE.weekday
  return dayTable[timePeriod] || dayTable.morning
}
