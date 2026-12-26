import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  resolveVoronoiLoadStyle,
  VORONOI_LOAD_TIERS,
} from '../../frontend/src/features/service/models/serviceRoadNetwork.js'

function readFrontend(relPath) {
  return readFileSync(new URL(`../../frontend/src/${relPath}`, import.meta.url), 'utf8')
}

test('resolveVoronoiLoadStyle 按 6h 负荷率分档且严守 null ≠ 0 与停摆/降级语义', () => {
  assert.deepEqual(
    VORONOI_LOAD_TIERS.map(t => t.key),
    ['normal', 'caution', 'warning', 'overload', 'unknown'],
  )

  // 无路网矩阵或负荷缺失：必须返回中性待核，不得伪装为宽裕或零负荷
  const noNetwork = resolveVoronoiLoadStyle({ loadPct: 30, hasNetworkSource: false })
  assert.equal(noNetwork.tier, 'unknown')
  assert.equal(noNetwork.strokeStyle, 'dashed')

  const missingLoad = resolveVoronoiLoadStyle({ loadPct: null, hasNetworkSource: true })
  assert.equal(missingLoad.tier, 'unknown')
  assert.equal(missingLoad.strokeStyle, 'dashed')

  // 真零负荷与各预警阈值边界（75 / 85 / 100）
  assert.equal(resolveVoronoiLoadStyle({ loadPct: 0, hasNetworkSource: true }).tier, 'normal')
  assert.equal(resolveVoronoiLoadStyle({ loadPct: 74.9, hasNetworkSource: true }).tier, 'normal')
  assert.equal(resolveVoronoiLoadStyle({ loadPct: 75, hasNetworkSource: true }).tier, 'caution')
  assert.equal(resolveVoronoiLoadStyle({ loadPct: 85, hasNetworkSource: true }).tier, 'warning')
  assert.equal(resolveVoronoiLoadStyle({ loadPct: 100, hasNetworkSource: true }).tier, 'warning')
  assert.equal(resolveVoronoiLoadStyle({ loadPct: 100.1, hasNetworkSource: true }).tier, 'overload')

  // 停摆优先级最高；降级在已知负荷下保留真实负荷填充 + 虚线描边
  const outage = resolveVoronoiLoadStyle({ loadPct: 20, serviceLevel: 'outage', hasNetworkSource: true })
  assert.equal(outage.tier, 'outage')
  assert.equal(outage.strokeStyle, 'dashed')

  const degradedOverload = resolveVoronoiLoadStyle({ loadPct: 120, serviceLevel: 'degraded', hasNetworkSource: true })
  assert.equal(degradedOverload.tier, 'overload')
  assert.equal(degradedOverload.strokeStyle, 'dashed')
  assert.equal(degradedOverload.strokeColor, '#d97706')

  const degradedUnknown = resolveVoronoiLoadStyle({ loadPct: null, serviceLevel: 'degraded', hasNetworkSource: true })
  assert.equal(degradedUnknown.tier, 'degraded')
  assert.equal(degradedUnknown.strokeStyle, 'dashed')
})

test('泰森承载压力数据链路已接通且移除随机哈希马卡龙色', () => {
  const appVue = readFrontend('App.vue')
  assert.ok(appVue.includes(':station-loads="stationLoads"'), 'App.vue 应向 DemandMapCard 透传 stationLoads')

  const layers = readFrontend('features/service/composables/useServiceMapLayers.js')
  assert.ok(!layers.includes('pickVoronoiPastelFill'), '应移除随机哈希马卡龙着色')
  assert.ok(!layers.includes('VORONOI_PASTEL_PALETTE'), '应移除无意义调色板常量')
  assert.ok(!layers.includes('#ddd6fe'), '单站态不应再硬编码紫色填充')
  assert.ok(layers.includes('syncSingleVoronoiPolygons'), '单站服务区应支持按负荷率更新多边形样式')

  const mapCard = readFrontend('features/map/components/DemandMapCard.vue')
  assert.ok(mapCard.includes('VORONOI_LOAD_TIERS'), '图例应复用统一承载压力分档常量')
  assert.ok(mapCard.includes('15 分钟含排队（离线）· 承载压力'), '切到含排队能力口径时图例不得误标仅计车程')

  const drawer = readFrontend('features/service/components/ServiceStationDrawer.vue')
  assert.ok(!drawer.includes('voronoi-cap-row'), '抽屉泰森区不应再重复展示第二套 6h 负荷摘要行')
  assert.ok(drawer.includes('· 分摊 '), '分摊需求应合入「有效服务能力明细」单行摘要，避免重复')
  assert.ok(drawer.includes('places-fold-btn'), '代表地标默认应折叠，减少抽屉视觉堆叠')
})
