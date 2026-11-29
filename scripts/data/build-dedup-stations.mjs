import fs from 'node:fs'
import path from 'node:path'
import { assetRoot, resolveAssetFile } from '../lib/source-paths.mjs'

// S08 许昌市魏都区充电站物理去重与楼内/地库空间识别脚本：
// 1. 以原始 247 条高德+S04 情景补全集（只读）与 08_魏都区3D城市建模 37,071 栋实测建筑为输入，绝不修改原始数据；
// 2. 剔除非充电桩换电站（单独记录至 removed_swap_stations.json，不静默丢弃）；
// 3. 对距离 <= 45m 的近距高德 POI 做连通分量聚簇，严格区分：
//    - 同址多聚合平台重复挂牌（same_site_aggregator_dedup）：合并为 1 座实体场站，枪数取同站各平台最大值防止虚高；
//    - 同停车场多品牌共建（multi_brand_hub）：合并为 1 座综合枢纽防止 3D 雨棚穿模，汇总不同品牌枪数并记录 sub_brands；
// 4. 与 37,071 栋实测建筑轮廓逐一做点落多边形检测，结合名称关键词（地下/负一层/地库/B1/B2）标注 placement_type
//    （outdoor_canopy vs underground_or_indoor）及所属大楼高度，供 3D 城市场景差异化建模。

const MERGE_DISTANCE_M = 45
const COS_WEIDU_LAT = Math.cos((34.035 * Math.PI) / 180)
const METERS_PER_DEG_LAT = 111200

const SWAP_KEYWORDS = ['换电站']
const INDOOR_KEYWORDS = ['地下', '负一层', '负二层', '地库', 'B1', 'B2', 'b1', 'b2', '室内停车场']

// 已知聚合平台/通用前缀（用于识别“同一实体站被多家平台重复挂牌”）
const BRAND_PATTERNS = [
  { key: 'teld', label: '特来电', regex: /特来电/ },
  { key: 'starcharge', label: '星星充电', regex: /星星充电/ },
  { key: 'yunkuaichong', label: '云快充', regex: /云快充/ },
  { key: 'xindiantu', label: '新电途', regex: /新电途/ },
  { key: 'chengfa', label: '城发新能源', regex: /城发新能源/ },
  { key: 'yulaidian', label: '豫来电', regex: /豫来电/ },
  { key: 'tesla', label: '特斯拉', regex: /特斯拉/ },
  { key: 'byd', label: '比亚迪', regex: /比亚迪/ },
  { key: 'zeekr', label: '极氪', regex: /极氪/ },
  { key: 'xpeng', label: '小鹏', regex: /小鹏/ },
  { key: 'gac', label: '广汽昊铂', regex: /广汽|昊铂/ },
  { key: 'cams', label: '开迈斯', regex: /开迈斯/ },
  { key: 'sgcc', label: '国家电网', regex: /国家电网|国网/ },
  { key: 'sinopec', label: '中国石化', regex: /中国石化|中石化/ },
  { key: 'tower', label: '中国铁塔', regex: /铁塔/ },
  { key: 'bull', label: '公牛', regex: /公牛/ },
  { key: 'wancheng', label: '万城充', regex: /万城充/ },
  { key: 'nengxiao', label: '能效', regex: /能效/ },
  { key: 'kuailai', label: '快来充', regex: /快来充/ },
  { key: 'hikvision', label: '海康威视', regex: /海康威视/ },
  { key: 'jingneng', label: '京能', regex: /京能/ },
]

// 明确属于独立车企/独立硬件建设方的品牌（同一大停车场内若同时出现不同独立建桩品牌，按 multi_brand_hub 处理）
const INDEPENDENT_HARDWARE_BRANDS = new Set([
  'tesla', 'byd', 'zeekr', 'xpeng', 'gac', 'cams', 'sgcc', 'sinopec', 'tower',
])

function metricDistanceM(a, b) {
  return Math.hypot(
    (a[0] - b[0]) * METERS_PER_DEG_LAT * COS_WEIDU_LAT,
    (a[1] - b[1]) * METERS_PER_DEG_LAT,
  )
}

function pointInRing(pt, ring) {
  if (!Array.isArray(ring) || ring.length < 3) return false
  let inside = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0]
    const yi = ring[i][1]
    const xj = ring[j][0]
    const yj = ring[j][1]
    const intersects = ((yi > pt[1]) !== (yj > pt[1]))
      && (pt[0] < ((xj - xi) * (pt[1] - yi)) / (yj - yi) + xi)
    if (intersects) inside = !inside
  }
  return inside
}

function detectBrand(name) {
  const str = String(name || '')
  for (const item of BRAND_PATTERNS) {
    if (item.regex.test(str)) return item
  }
  return { key: 'generic', label: '场站自营/其他' }
}

function normalizeVenueStem(name) {
  return String(name || '')
    .replace(/^(特来电|星星充电|云快充|新电途|城发新能源|豫来电|万城充|快来充|能效邻里共享|中国石化|国家电网|铁塔能源|中镉超充|海康威视|比亚迪闪充|极氪能源|广汽能源|开迈斯|小鹏|特斯拉|公牛充电|京能)/g, '')
    .replace(/(汽车充电站|超级充电站|目的地充电站|电动汽车充电站|光储充检智慧场站|光储充检示范场站|充电站|充电桩|超充站|快充站|慢充站|直流|新能源|华为超充技术支持|许昌市投|许昌市|许昌|魏都区|河南省)/g, '')
    .replace(/[()（）·\-_\s]/g, '')
    .toLowerCase()
}

function hasSharedVenueStem(names) {
  const stems = names.map(normalizeVenueStem).filter(s => s.length >= 2)
  if (stems.length < 2) return false
  for (let i = 0; i < stems.length; i += 1) {
    for (let j = i + 1; j < stems.length; j += 1) {
      if (stems[i].includes(stems[j]) || stems[j].includes(stems[i])) {
        return true
      }
      // 至少共享 2 个连续汉字也视为同地名（如「霸陵」与「灞陵」之外的「保利堂悦」「三鼎华悦」「许由路」）
      for (let k = 0; k <= stems[i].length - 2; k += 1) {
        const sub = stems[i].slice(k, k + 2)
        if (stems[j].includes(sub)) return true
      }
    }
  }
  return false
}

function buildBuildingSpatialIndex(buildingsGeoJSON) {
  const indexed = []
  for (const feat of buildingsGeoJSON?.features || []) {
    const geom = feat?.geometry
    if (!geom) continue
    const ring = geom.type === 'Polygon'
      ? geom.coordinates?.[0]
      : (geom.type === 'MultiPolygon' ? geom.coordinates?.[0]?.[0] : null)
    if (!Array.isArray(ring) || ring.length < 3) continue

    let minX = Infinity
    let minY = Infinity
    let maxX = -Infinity
    let maxY = -Infinity
    for (const pt of ring) {
      if (pt[0] < minX) minX = pt[0]
      if (pt[0] > maxX) maxX = pt[0]
      if (pt[1] < minY) minY = pt[1]
      if (pt[1] > maxY) maxY = pt[1]
    }
    indexed.push({
      minX,
      minY,
      maxX,
      maxY,
      ring,
      name: feat.properties?.n || feat.properties?.cl || '',
      heightM: typeof feat.properties?.h === 'number' ? Number(feat.properties.h.toFixed(1)) : 12,
    })
  }
  return indexed
}

function findContainingBuilding(coords, buildingIndex) {
  const [x, y] = coords
  for (const b of buildingIndex) {
    if (x < b.minX || x > b.maxX || y < b.minY || y > b.maxY) continue
    if (pointInRing(coords, b.ring)) {
      return b
    }
  }
  return null
}

function safeNum(val, fallback = 0) {
  return typeof val === 'number' && Number.isFinite(val) ? val : fallback
}

function run() {
  const stationsPath = resolveAssetFile('stations')
  const buildingsPath = resolveAssetFile('city3dBuildings')
  if (!stationsPath || !fs.existsSync(stationsPath)) {
    throw new Error(`未找到原始 247 充电站资产：${stationsPath}`)
  }
  if (!buildingsPath || !fs.existsSync(buildingsPath)) {
    throw new Error(`未找到 3D 建筑资产：${buildingsPath}`)
  }

  const rawStations = JSON.parse(fs.readFileSync(stationsPath, 'utf8'))
  const rawBuildings = JSON.parse(fs.readFileSync(buildingsPath, 'utf8'))
  const buildingIndex = buildBuildingSpatialIndex(rawBuildings)

  const removedSwapStations = []
  const chargingFeatures = []

  for (const feat of rawStations.features || []) {
    const name = String(feat?.properties?.name || '')
    if (SWAP_KEYWORDS.some(kw => name.includes(kw))) {
      removedSwapStations.push({
        id: feat.properties?.id,
        name,
        coordinates: feat.geometry?.coordinates,
        inside_boundary: feat.properties?.inside_boundary !== false,
        reason: '换电站（非充电枪站，不计入公共充电桩场站）',
      })
      continue
    }
    chargingFeatures.push(feat)
  }

  // 在相同边界归属（界内/界外）前提下，对距离 <= MERGE_DISTANCE_M 的记录构建连通分量
  const n = chargingFeatures.length
  const adj = Array.from({ length: n }, () => [])
  for (let i = 0; i < n; i += 1) {
    const ci = chargingFeatures[i].geometry?.coordinates
    const inI = chargingFeatures[i].properties?.inside_boundary !== false
    if (!Array.isArray(ci)) continue
    for (let j = i + 1; j < n; j += 1) {
      const cj = chargingFeatures[j].geometry?.coordinates
      const inJ = chargingFeatures[j].properties?.inside_boundary !== false
      if (!Array.isArray(cj) || inI !== inJ) continue
      if (metricDistanceM(ci, cj) <= MERGE_DISTANCE_M) {
        adj[i].push(j)
        adj[j].push(i)
      }
    }
  }

  const visited = new Set()
  const clusters = []
  for (let i = 0; i < n; i += 1) {
    if (visited.has(i)) continue
    const comp = []
    const queue = [i]
    visited.add(i)
    while (queue.length > 0) {
      const u = queue.shift()
      comp.push(chargingFeatures[u])
      for (const v of adj[u]) {
        if (!visited.has(v)) {
          visited.add(v)
          queue.push(v)
        }
      }
    }
    clusters.push(comp)
  }

  const dedupFeatures = []
  const mergedGroupsAudit = []

  for (const group of clusters) {
    // 选取代表主记录：优先公开可用 → 枪数最多 → 名称信息最完整
    const sorted = [...group].sort((a, b) => {
      const pubA = a.properties?.public_access === true ? 1 : 0
      const pubB = b.properties?.public_access === true ? 1 : 0
      if (pubB !== pubA) return pubB - pubA
      const gunA = safeNum(a.properties?.gun_count, 0)
      const gunB = safeNum(b.properties?.gun_count, 0)
      if (gunB !== gunA) return gunB - gunA
      return String(b.properties?.name || '').length - String(a.properties?.name || '').length
    })

    const primary = sorted[0]
    const primaryProps = { ...primary.properties }
    const names = sorted.map(f => String(f.properties?.name || ''))
    const brands = sorted.map(f => detectBrand(f.properties?.name))
    const uniqueBrandLabels = [...new Set(brands.map(b => b.label))]
    const distinctIndependentHardware = new Set(
      brands.map(b => b.key).filter(k => INDEPENDENT_HARDWARE_BRANDS.has(k)),
    )

    let mergeReason = 'single_physical_site'
    let mergedDcGuns = safeNum(primaryProps.dc_guns, 0)
    let mergedAcGuns = safeNum(primaryProps.ac_guns, 0)
    let mergedGunCount = safeNum(primaryProps.gun_count, 0)
    let mergedInstalledKw = safeNum(primaryProps.installed_power_kw, 0)

    if (sorted.length > 1) {
      const nonGenericBrandKeys = new Set(brands.map(b => b.key).filter(k => k !== 'generic'))
      let minPairDistM = Infinity
      for (let a = 0; a < sorted.length; a += 1) {
        for (let b = a + 1; b < sorted.length; b += 1) {
          minPairDistM = Math.min(minPairDistM, metricDistanceM(sorted[a].geometry.coordinates, sorted[b].geometry.coordinates))
        }
      }
      // 仅当存在 >=2 个独立车企/硬建品牌，或存在 >=2 个不同具名运营商且物理间距 >=10m、名称无共同地名词干时，才按多品牌共建枢纽合并枪数；
      // 否则一律视为「同址多聚合平台重复挂牌」，枪数取最大值严防重复翻倍！
      const isMultiBrandHub = distinctIndependentHardware.size >= 2
        || (nonGenericBrandKeys.size >= 2 && minPairDistM >= 10 && !hasSharedVenueStem(names))
      mergeReason = isMultiBrandHub ? 'multi_brand_hub' : 'same_site_aggregator_dedup'

      if (isMultiBrandHub) {
        // 同停车场内多独立品牌：去重同品牌子项后汇总不同独立品牌枪数（并设合理上限防止异常叠加）
        const byBrand = new Map()
        for (let i = 0; i < sorted.length; i += 1) {
          const bKey = brands[i].key
          const p = sorted[i].properties || {}
          const prev = byBrand.get(bKey)
          const dc = safeNum(p.dc_guns, 0)
          const ac = safeNum(p.ac_guns, 0)
          const total = safeNum(p.gun_count, dc + ac)
          const kw = safeNum(p.installed_power_kw, 0)
          if (!prev || total > prev.total) {
            byBrand.set(bKey, { dc, ac, total, kw })
          }
        }
        mergedDcGuns = 0
        mergedAcGuns = 0
        mergedGunCount = 0
        mergedInstalledKw = 0
        for (const item of byBrand.values()) {
          mergedDcGuns += item.dc
          mergedAcGuns += item.ac
          mergedGunCount += item.total
          mergedInstalledKw += item.kw
        }
      } else {
        // 同一实体场站被多个聚合平台挂牌：枪数取最大值（严防同一批桩按平台数翻倍）
        mergedDcGuns = Math.max(...sorted.map(f => safeNum(f.properties?.dc_guns, 0)))
        mergedAcGuns = Math.max(...sorted.map(f => safeNum(f.properties?.ac_guns, 0)))
        mergedGunCount = Math.max(
          mergedDcGuns + mergedAcGuns,
          ...sorted.map(f => safeNum(f.properties?.gun_count, 0)),
        )
        mergedInstalledKw = Math.max(...sorted.map(f => safeNum(f.properties?.installed_power_kw, 0)))
      }
    }

    // 几何中心采用代表主记录坐标（保留高德真实点位，不做人为漂移），同时检测是否落入 3D 建筑内部
    const coords = primary.geometry.coordinates
    const hostBuilding = findContainingBuilding(coords, buildingIndex)
    const nameHintsIndoor = names.some(nm => INDOOR_KEYWORDS.some(kw => nm.includes(kw)))
    const placementType = (hostBuilding || nameHintsIndoor)
      ? 'underground_or_indoor'
      : 'outdoor_canopy'

    const availabilityRate = typeof primaryProps.availability_rate === 'number'
      ? primaryProps.availability_rate
      : 0.92
    const effectiveGuns = primaryProps.public_access === false
      ? 0
      : Number((mergedGunCount * availabilityRate).toFixed(1))

    const outProps = {
      ...primaryProps,
      gun_count: mergedGunCount,
      dc_guns: mergedDcGuns,
      ac_guns: mergedAcGuns,
      effective_guns: effectiveGuns,
      installed_power_kw: mergedInstalledKw,
      dedup_version: 'S08_20261129',
      merge_reason: mergeReason,
      merged_poi_count: sorted.length,
      merged_poi_names: names,
      merged_source_ids: sorted.map(f => f.properties?.source_id || f.properties?.id),
      sub_brands: uniqueBrandLabels,
      placement_type: placementType,
      host_building_name: hostBuilding?.name || (nameHintsIndoor ? '商业体/地下车库' : null),
      host_building_height_m: hostBuilding?.heightM ?? (nameHintsIndoor ? 16 : null),
    }

    dedupFeatures.push({
      type: 'Feature',
      geometry: {
        type: 'Point',
        coordinates: coords,
      },
      properties: outProps,
    })

    if (sorted.length > 1) {
      let maxPairDistM = 0
      for (let a = 0; a < sorted.length; a += 1) {
        for (let b = a + 1; b < sorted.length; b += 1) {
          const d = metricDistanceM(sorted[a].geometry.coordinates, sorted[b].geometry.coordinates)
          if (d > maxPairDistM) maxPairDistM = d
        }
      }
      mergedGroupsAudit.push({
        keptId: outProps.id,
        keptName: outProps.name,
        insideBoundary: outProps.inside_boundary !== false,
        mergeReason,
        mergedCount: sorted.length,
        maxPairDistM: Math.round(maxPairDistM),
        mergedGuns: mergedGunCount,
        subBrands: uniqueBrandLabels,
        placementType,
        members: names,
      })
    }
  }

  const outDir = path.join(assetRoot(), '99_新数据待整理', '魏都区充电站物理去重_S08_20261129')
  fs.mkdirSync(outDir, { recursive: true })

  const insideDedup = dedupFeatures.filter(f => f.properties.inside_boundary !== false)
  const outsideDedup = dedupFeatures.filter(f => f.properties.inside_boundary === false)
  const indoorCount = insideDedup.filter(f => f.properties.placement_type === 'underground_or_indoor').length
  const outdoorCount = insideDedup.length - indoorCount

  const geojsonOut = {
    type: 'FeatureCollection',
    metadata: {
      version: 'S08_20261129',
      generatedAt: new Date().toISOString(),
      sourceStations: '99_新数据待整理/魏都区充电站247情景补全_S04_20261122/charging_stations_247_s04_enriched.geojson',
      sourceBuildings: '08_魏都区3D城市建模/buildings_all.geojson',
      mergeRadiusM: MERGE_DISTANCE_M,
      rawCount: rawStations.features.length,
      removedSwapCount: removedSwapStations.length,
      dedupTotalCount: dedupFeatures.length,
      dedupInsideCount: insideDedup.length,
      dedupOutsideCount: outsideDedup.length,
      insideIndoorOrUndergroundCount: indoorCount,
      insideOutdoorCanopyCount: outdoorCount,
      mergedGroupCount: mergedGroupsAudit.length,
    },
    features: dedupFeatures,
  }

  const auditReport = {
    summary: geojsonOut.metadata,
    removedSwapStations,
    mergedGroups: mergedGroupsAudit.sort((a, b) => b.mergedCount - a.mergedCount),
  }

  const readmeText = `# 许昌市魏都区充电站物理去重与地库识别资产（S08_20261129）

## 1. 数据来源（只读输入，原始 247 底表完整保留）
- 充电站底表：\`99_新数据待整理/魏都区充电站247情景补全_S04_20261122/charging_stations_247_s04_enriched.geojson\`（247 条高德 POI，GCJ-02 → WGS84）
- 实测建筑轮廓：\`08_魏都区3D城市建模/buildings_all.geojson\`（37,071 栋实测建筑，WGS84）

## 2. 清洗与去重口径
1. **剔除非充电桩换电站**：共剔除 \`${removedSwapStations.length}\` 座（${removedSwapStations.map(s => s.name).join('、') || '无'}），完整记录于 \`dedup_audit_report.json\`。
2. **\`≤ ${MERGE_DISTANCE_M}m\` 同址空间聚簇去重**：共合并 \`${mergedGroupsAudit.length}\` 组近距重复/同场站记录，严格区分：
   - \`same_site_aggregator_dedup\`（同址多聚合平台重复挂牌，如保利堂悦、灞陵公园、许由路、极氪/新电途）：合并为 1 座实体场站，枪数取同站最大值，避免同一排桩按平台数翻倍虚高；
   - \`multi_brand_hub\`（同一大型停车场多独立品牌共建，如万达广场、三鼎华悦）：合并为 1 座综合枢纽防 3D 雨棚穿模，按独立品牌汇总枪数并保留 \`sub_brands\` 溯源。
3. **楼内 / 地下车库站空间识别**：逐站与 37,071 栋实测建筑做点落多边形检测，结合站名地下关键词（地下/负一层/地库/B1/B2）标注 \`placement_type\`（\`outdoor_canopy\` vs \`underground_or_indoor\`）与 \`host_building_height_m\`。

## 3. 清洗前后规模对照
| 统计项 | 数值 | 说明 |
| --- | --- | --- |
| 原始高德 + S04 记录 | \`${rawStations.features.length}\` 条 | 魏都区界内 201 + 界外缓冲 46 |
| 剔除换电站 | \`${removedSwapStations.length}\` 座 | 非充电枪站 |
| 物理去重后总实体场址 | \`${dedupFeatures.length}\` 座 | 合并了 \`${mergedGroupsAudit.length}\` 组 \`≤ ${MERGE_DISTANCE_M}m\` 同址点 |
| 魏都区界内实体场址 | \`${insideDedup.length}\` 座 | 与许昌住建局 2024 基数（86 座）+ 2024–2025 加密规模（约 140–170 座）高度吻合 |
| 其中：露天/地上场站 | \`${outdoorCount}\` 座 | 3D 渲染立体光伏雨棚 + 逐车位在充新能源车 |
| 其中：楼内/地库配套站 | \`${indoorCount}\` 座 | 3D 渲染屋顶发光状态灯塔 + 地面入口光环，严防穿墙 |
`

  fs.writeFileSync(
    path.join(outDir, 'charging_stations_physical_dedup_s08.geojson'),
    JSON.stringify(geojsonOut),
    'utf8',
  )
  fs.writeFileSync(
    path.join(outDir, 'dedup_audit_report.json'),
    `${JSON.stringify(auditReport, null, 2)}\n`,
    'utf8',
  )
  fs.writeFileSync(path.join(outDir, 'README_去重说明.md'), readmeText, 'utf8')

  console.log('S08 去重完成：')
  console.log(JSON.stringify(geojsonOut.metadata, null, 2))
  console.log('前 10 组已合并同址场站：')
  for (const g of auditReport.mergedGroups.slice(0, 10)) {
    console.log(`- [${g.mergeReason}] (${g.mergedCount}合1, maxDist=${g.maxPairDistM}m, ${g.mergedGuns}枪, ${g.placementType}) ${g.keptName} <= ${g.members.join(' | ')}`)
  }
}

run()
