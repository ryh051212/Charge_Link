import test from 'node:test'
import assert from 'node:assert/strict'
import {
  DILATE, HANDOFF, MAX_VELOCITY, SPRING_MOMENTUM, SPRING_RELAX, SPRING_UI,
  computeDilateTargets, cubicBezierEaseOut, cubicBezierSlope,
  nearestSlot, project, rubber, stepSpring, velocityOf,
} from '../../frontend/src/shared/components/rubberSegmentPhysics.js'

test('橡胶阻尼左右对称，超出量渐近于槽宽', () => {
  assert.equal(rubber(0, 60), 0)
  assert.equal(rubber(40, 0), 0)
  assert.equal(rubber(-40, 60), -rubber(40, 60))
  assert.ok(rubber(40, 60) < 40)
  assert.ok(rubber(1e6, 60) < 60)
  assert.ok(rubber(1e6, 60) > 59)
})

test('惯性投影保留方向，滑行参数越大距离越远', () => {
  assert.equal(project(0, 75), 0)
  assert.ok(Math.abs(project(1000, 0) - 9) < 1e-10)
  assert.ok(project(500, 75) > project(500, 25))
  assert.equal(project(-500, 75), -project(500, 75))
})

test('速度只取最近 100ms，拒绝不足 8ms 的采样并限速', () => {
  const hist = [{ t: 0, x: -300 }, { t: 20, x: 20 }, { t: 120, x: 70 }]
  assert.equal(velocityOf(hist, 120), 500)
  assert.equal(velocityOf(hist, 121), 0)
  assert.equal(velocityOf(hist, 300), 0)
  assert.equal(velocityOf([], 0), 0)
  assert.equal(velocityOf([{ t: 0, x: 30 }, { t: 7, x: 0 }], 7), 0)
  assert.equal(velocityOf([{ t: 0, x: 30 }, { t: 8, x: 0 }], 8), -MAX_VELOCITY)
})

test('不等宽槽按中心选取，禁用项不参与吸附', () => {
  const slots = [{ left: 0, right: 20 }, { left: 22, right: 82 }, { left: 84, right: 124 }]
  assert.equal(nearestSlot(slots, 60), 1)
  assert.equal(nearestSlot(slots, 60, [false, true]), 2)
  assert.equal(nearestSlot(slots, 120, [false, false, true]), 1)
  assert.equal(nearestSlot(slots, 0, [true, true, true]), -1)
  assert.equal(nearestSlot([], 0), -1)
})

test('贝塞尔按时间反解横坐标，而非直接使用参数作为时间', () => {
  assert.equal(cubicBezierEaseOut(0), 0)
  assert.equal(cubicBezierEaseOut(1), 1)
  assert.ok(Math.abs(cubicBezierEaseOut(0.33125) - 0.875) < 1e-10)
})

test('向左右点击时后沿黏住原槽，交接前滑块宽于原槽', () => {
  const from = { left: 62, right: 122 }
  const progress = cubicBezierEaseOut(HANDOFF / 2 / DILATE)
  for (const target of [{ left: 0, right: 60 }, { left: 124, right: 184 }]) {
    const peak = computeDilateTargets(from, target, 1)
    const left = from.left + (peak.left - from.left) * progress
    const right = from.right + (peak.right - from.right) * progress
    assert.ok(right - left > from.right - from.left)
    if (target.left < from.left) assert.equal(right, from.right)
    else assert.equal(left, from.left)
  }
})

test('交接处贝塞尔瞬时速度与位移差分一致', () => {
  const position = time => 62 * cubicBezierEaseOut(time / DILATE)
  const dt = 1e-6
  const measured = (position(HANDOFF + dt) - position(HANDOFF - dt)) / (2 * dt)
  const velocity = 62 * cubicBezierSlope(HANDOFF / DILATE) / DILATE
  assert.ok(velocity > 0 && Math.abs(velocity - measured) < 1e-5)
})

test('临界阻尼单调收敛，惯性弹簧轻微过冲，任意帧率均能落定', () => {
  for (const spring of [SPRING_UI, SPRING_RELAX, SPRING_MOMENTUM]) {
    assert.deepEqual(stepSpring(10, 70, 150, spring, 0), { value: 10, velocity: 150, done: false })
    for (const fps of [30, 60, 144]) {
      let max = 10
      for (let frame = 1; frame < fps * spring.duration; frame++) {
        const point = stepSpring(10, 70, 0, spring, frame / fps)
        assert.ok(Number.isFinite(point.velocity))
        if (!spring.bounce) assert.ok(point.value >= max && point.value <= 70)
        max = Math.max(max, point.value)
      }
      if (spring.bounce) assert.ok(max > 70 && max < 72)
    }
    assert.deepEqual(stepSpring(10, 70, 150, spring, spring.duration), { value: 70, velocity: 0, done: true })
  }
})
