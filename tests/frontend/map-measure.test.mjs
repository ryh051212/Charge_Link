import assert from 'node:assert/strict'
import test from 'node:test'
import {
  MEASURE_TOOL_OPTIONS,
  computeCircleMetrics,
  computePolygonMetrics,
  computePolylineMetrics,
  findNearestStationFromCoord,
  formatMeasureArea,
  formatMeasureDistance,
  haversineDistanceM,
} from '../../frontend/src/features/map/models/mapMeasure.js'

test('MEASURE_TOOL_OPTIONS exposes Felt-style pin, line, polygon and circle tools', () => {
  assert.deepEqual(
    MEASURE_TOOL_OPTIONS.map(t => t.id),
    ['pin', 'line', 'polygon', 'circle'],
  )
})

test('haversineDistanceM and computePolylineMetrics compute accurate city-scale lengths', () => {
  // 魏都区约 0.01° 纬度 ≈ 1111.95 m
  const a = [113.85, 34.03]
  const b = [113.85, 34.04]
  const dist = haversineDistanceM(a, b)
  assert.ok(dist > 1105 && dist < 1120, `expected ~1112m, got ${dist}`)

  const line = computePolylineMetrics([a, b, [113.85, 34.045]])
  assert.equal(line.segmentLengthsM.length, 2)
  assert.ok(line.totalLengthM > 1660 && line.totalLengthM < 1680)
  assert.equal(line.formattedTotal, '1.67 km')
  assert.equal(formatMeasureDistance(420.4), '420 m')
})

test('computePolygonMetrics calculates square area and stations inside accurately', () => {
  // 构造约 1000m × 1000m 的矩形（34.035°N 处 1° 经度 ≈ 92.15 km，1° 纬度 ≈ 111.19 km）
  const dLat = 1000 / 111195
  const dLng = 1000 / (111195 * Math.cos((34.035 * Math.PI) / 180))
  const ring = [
    [113.85, 34.035],
    [113.85 + dLng, 34.035],
    [113.85 + dLng, 34.035 + dLat],
    [113.85, 34.035 + dLat],
  ]
  const stations = [
    { name: '站A', lng: 113.85 + dLng * 0.5, lat: 34.035 + dLat * 0.5 },
    { name: '站B', lng: 113.9, lat: 34.08 },
  ]
  const poly = computePolygonMetrics(ring, stations)
  assert.ok(poly.areaKm2 > 0.99 && poly.areaKm2 < 1.01, `expected ~1.0 km2, got ${poly.areaKm2}`)
  assert.equal(poly.stationsInsideCount, 1)
  assert.equal(formatMeasureArea(250000), '25.00 万㎡')
})

test('computeCircleMetrics and findNearestStationFromCoord count stations and distance accurately', () => {
  const center = [113.85, 34.035]
  const edge = [113.85, 34.035 + 500 / 111195] // 半径 500m
  const stations = [
    { name: '近站', lng: 113.85, lat: 34.035 + 200 / 111195 },
    { name: '远站', lng: 113.85, lat: 34.035 + 900 / 111195 },
  ]
  const circle = computeCircleMetrics(center, edge, stations)
  assert.ok(circle.radiusM > 495 && circle.radiusM < 505)
  assert.equal(circle.stationsInsideCount, 1)

  const nearest = findNearestStationFromCoord(center, stations)
  assert.equal(nearest.name, '近站')
  assert.ok(nearest.distanceM > 195 && nearest.distanceM < 205)
})

test('mapMeasure rejects null/empty coordinates and renders non-finite values as dash', () => {
  assert.equal(haversineDistanceM([null, null], [113.85, 34.035]), 0)
  assert.equal(haversineDistanceM(['', ''], [113.85, 34.035]), 0)
  assert.equal(formatMeasureDistance(NaN), '—')
  assert.equal(formatMeasureArea(Infinity), '—')
  assert.equal(formatMeasureArea(0), '0 ㎡')
})
