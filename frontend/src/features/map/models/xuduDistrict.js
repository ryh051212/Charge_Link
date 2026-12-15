// 剧院基座确定方位，公开尺寸约束外包络。所有细部仅用于展示。
export const THEATER_KEY = 'xudu_theater'
export const DISTRICT_RADIUS_M = 500
const LAT_M = 111200

function buildTheaterBlocks() {
  const blocks = []
  function block(part, x, y, width, depth, base, height, color) {
    blocks.push({ part, x, y, width, depth, base, height, color })
  }

  block('podium', 0, 0, 152, 90, 0, 0.12, '#adb6bb')
  block('plinth', 0, 0, 152, 84, 0.12, 0.6, '#c8c4bb')
  block('hall', 0, 0, 140, 72, 0.6, 22, '#548d93')
  // 两翼逐层内收，保留中央通透门厅。镜头从北侧广场望向正立面。
  for (const side of [-1, 1]) {
    for (let i = 0; i < 10; i++) {
      const stone = i % 2 ? '#c2b9aa' : '#cec5b5'
      block('terrace', side * 53, 0, 46 - i * 0.95, 84 - i * 1.15, 0.6 + 2 * i, 2.6 + 2 * i, stone)
    }
    block('cornice', side * 53, 0, 41, 77, 20.6, 21.5, '#475865')
    block('wingRoof', side * 53, 0, 42, 78, 21.5, 22.2, '#d1dadb')
    block('roofInset', side * 53, 0, 37, 73, 22.2, 22.5, '#91a5ae')
    for (let x = -28; x <= 28; x += 4) {
      block('mullion', x, side * 36, 0.48, 0.85, 0.6, 22, '#c0d8dc')
    }
    for (const z of [6, 12, 18]) {
      block('transom', 0, side * 36, 68, 0.65, z, z + 0.35, '#304f59')
    }
    for (let step = 0; step < 3; step++) {
      block('step', 0, side * (44.5 - step), 46, 1, 0.12, 0.24 + step * 0.12, '#dcd8cf')
    }
    block('portico', 0, side * 39, 45, 8, 5.6, 6.2, '#e5e1d9')
    for (const x of [-20, -12, 12, 20]) {
      block('column', x, side * 41, 0.95, 0.95, 0.6, 5.6, '#efeade')
    }
  }
  block('roof', 0, 0, 68, 76, 22, 23, '#d9e3e6')
  block('skylight', 0, 0, 49, 56, 23, 23.6, '#527984')
  for (let x = -24; x <= 24; x += 4) {
    block('rib', x, 0, 0.55, 57, 23.6, 24, '#cedee1')
  }
  return blocks
}

export function buildXuduDistrict({ landmarks, buildings } = {}) {
  const anchor = landmarks?.features?.find(f => f.properties?.key === THEATER_KEY && f.properties.role === 'plinth')
  const ring = anchor?.geometry?.coordinates?.[0]
  if (!buildings?.features?.length || ring?.length !== 5) return null
  if (!ring.every(p => Number.isFinite(p?.[0]) && Number.isFinite(p?.[1]))) return null
  const [west, east, opposite] = ring
  const center = [(west[0] + opposite[0]) / 2, (west[1] + opposite[1]) / 2]
  const lngM = LAT_M * Math.cos(center[1] * Math.PI / 180)
  const distance = (a, b = center) => Math.hypot((a[0] - b[0]) * lngM, (a[1] - b[1]) * LAT_M)
  if (distance(east, west) < 100) return null
  const angle = Math.atan2((east[1] - west[1]) * LAT_M, (east[0] - west[0]) * lngM)
  const cos = Math.cos(angle)
  const sin = Math.sin(angle)
  const toGeo = (x, y) => [
    center[0] + (x * cos - y * sin) / lngM,
    center[1] + (x * sin + y * cos) / LAT_M,
  ]
  // 两套渲染共用一份米制尺寸，供地图回退与碰撞检测的轮廓保持一致。
  const theaterBlocks = buildTheaterBlocks()
  const theater = theaterBlocks.map(({ part, x, y, width, depth, base, height, color }) => {
    const w = width / 2
    const d = depth / 2
    const ring = [
      toGeo(x - w, y - d), toGeo(x + w, y - d),
      toGeo(x + w, y + d), toGeo(x - w, y + d),
    ]
    ring.push(ring[0])
    return {
      type: 'Feature',
      properties: { key: THEATER_KEY, part, base, height, color },
      geometry: { type: 'Polygon', coordinates: [ring] },
    }
  })
  return {
    center,
    headingRad: angle,
    theaterBlocks,
    distance,
    footprint: theater[0],
    theater: { type: 'FeatureCollection', features: theater },
  }
}
