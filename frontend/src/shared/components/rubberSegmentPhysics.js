export const DILATE = 0.19
export const HANDOFF = 0.105
export const FLICK = 110
export const MAX_VELOCITY = 2000
export const DEADZONE = 4
export const SLOP = 10
export const RUBBER = 0.55
export const SPRING_UI = { duration: 0.3, bounce: 0 }
export const SPRING_MOMENTUM = { duration: 0.4, bounce: 0.2 }
export const SPRING_RELAX = { duration: 0.16, bounce: 0 }

export function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value))
}

export function rubber(over, dim) {
  if (dim <= 0) return 0
  return (over * dim * RUBBER) / (dim + RUBBER * Math.abs(over))
}

export function project(v, glide) {
  const d = 1 - 0.1 * Math.pow(0.05, glide / 100)
  return ((v / 1000) * d) / (1 - d)
}

// 采样时间单位为毫秒，返回像素/秒。停住再松手不能沿用旧速度。
export function velocityOf(hist, now) {
  const first = hist.find(point => now - point.t <= 100)
  const last = hist.at(-1)
  if (!first || last.t - first.t < 8) return 0
  const speed = 1000 * (last.x - first.x) / (last.t - first.t)
  return clamp(speed, -MAX_VELOCITY, MAX_VELOCITY)
}

export function nearestSlot(slots, x, disabledMask = []) {
  let nearest = -1
  let distance = Infinity
  slots.forEach(({ left, right }, index) => {
    if (disabledMask[index]) return
    const delta = Math.abs(x - (left + right) / 2)
    if (delta < distance) {
      nearest = index
      distance = delta
    }
  })
  return nearest
}

export function computeDilateTargets(fromSlot, target, stretch) {
  return {
    left: target.left + (Math.min(fromSlot.left, target.left) - target.left) * stretch,
    right: target.right + (Math.max(fromSlot.right, target.right) - target.right) * stretch,
  }
}

// 反求曲线 (0.23, 1, 0.32, 1) 的横坐标参数，位置和交接速度共用。
function bezierParameter(t) {
  if (t <= 0 || t >= 1) return clamp(t, 0, 1)
  let u = t
  for (let i = 0; i < 6; i++) {
    const x = u * (0.69 + u * (-0.42 + 0.73 * u))
    u -= (x - t) / (0.69 - 0.84 * u + 2.19 * u * u)
  }
  return u
}

export function cubicBezierEaseOut(t) {
  return 1 - (1 - bezierParameter(t)) ** 3
}

export function cubicBezierSlope(t) {
  const u = bezierParameter(t)
  return 3 * (1 - u) ** 2 / (0.69 - 0.84 * u + 2.19 * u * u)
}

// 临界阻尼的 (1 + x)e^-x = 0.001；欠阻尼则按同一阈值求振幅包络。
// 直接从初始位移和速度求绝对时刻的解，不累积帧间积分误差。
export function stepSpring(from, to, velocity, { duration, bounce }, elapsedSec) {
  if (elapsedSec >= duration) return { value: to, velocity: 0, done: true }
  if (elapsedSec <= 0) return { value: from, velocity, done: false }
  const zeta = clamp(1 - bounce, 0.05, 1)
  const ratio = Math.sqrt(1 - zeta * zeta)
  const decay = (ratio ? -Math.log(0.001 * ratio) : 9.233413476) / duration
  const frequency = decay * ratio / zeta
  const t = elapsedSec
  const offset = from - to
  const slope = velocity + decay * offset
  const cos = Math.cos(frequency * t)
  const sin = frequency ? Math.sin(frequency * t) / frequency : t
  const envelope = Math.exp(-decay * t)
  const displacement = envelope * (offset * cos + slope * sin)
  return {
    value: to + displacement,
    velocity: envelope * (slope * cos - offset * frequency ** 2 * sin) - decay * displacement,
    done: false,
  }
}
