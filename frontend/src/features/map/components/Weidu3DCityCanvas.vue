<script setup>
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { Map as MapLibreMap, Marker, setWorkerUrl } from 'maplibre-gl'
import maplibreWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url'
import 'maplibre-gl/dist/maplibre-gl.css'
import {
  buildLiveChargingStations3D,
  buildSiteBuffer3DGeoJSON,
  deduplicateNearbyStationsFor3D,
  STATION_3D_POWER_BANDS,
} from '../models/city3dStations.js'
import { buildStationModelPlacements, STATION_BAYS_PER_PAGE, STATION_DETAIL_ZOOM } from '../models/city3dPlacement.js'
import {
  buildMapLibreBuildingColorExpression,
  clamp3DViewportBounds,
  createDefault3DConfig,
  merge3DConfig,
  tagBuildingsWithHexGridId,
} from '../models/map3dStyle.js'
import { WEIDU_CENTER_WGS84 } from '../config/basemaps.js'

// MapLibre GL v6 将渲染 Worker 拆分为独立 ESM 文件，在 Vite 预构建与生产打包下显式指定其静态 URL
setWorkerUrl(maplibreWorkerUrl)

// 魏都城市沙盘承接 2D 视角，在近景联动充电站车位、室内剖视与选址。
const props = defineProps({
  active: {
    type: Boolean,
    default: false,
  },
  activeTab: {
    type: String,
    default: 'demand',
  },
  dayType: {
    type: String,
    default: 'weekday',
  },
  activeHour: {
    type: Number,
    default: 9,
  },
  stations: {
    type: Array,
    default: () => [],
  },
  selectedStationId: {
    type: String,
    default: '',
  },
  hexGridGeojson: {
    type: Object,
    default: null,
  },
  demandZoneSectorsGeojson: {
    type: Object,
    default: null,
  },
  selectedGridId: {
    type: String,
    default: '',
  },
  demandGridOrigin: { type: Object, default: null },
  voronoiGeojson: {
    type: Object,
    default: null,
  },
  siteSelectionContext: {
    type: Object,
    default: null,
  },
  initialCamera: {
    type: Object,
    default: null,
  },
  darkMode: {
    type: Boolean,
    default: false,
  },
  map3dConfig: {
    type: Object,
    default: () => createDefault3DConfig(),
  },
})

const emit = defineEmits([
  'bearing-change',
  'pitch-change',
  'zoom-change',
  'camera-change',
  'select-station',
  'select-grid-at',
  'pick-site-point',
  'place-site-in-buffer',
  'select-site-candidate',
])

const containerRef = ref(null)
const ready = ref(false)
const loading = ref(false)
const hoveredStationId = ref('')
const hoveredIndoorId = ref('')
const focusedDetail = ref(null)
const selectedItemId = ref('')
const placementGeometry = shallowRef(null)
const detailBounds = shallowRef([])

let map = null
let initialized = false
let pulseRafId = null
let cameraEmitRafId = null
let pendingCameraTarget = null
let floatingStationMarkers = []
let gridOriginMarker = null
let lastTaggedBuildingsKey = ''

const EMPTY_FC = { type: 'FeatureCollection', features: [] }

function syncGridOriginMarker() {
  const grid = props.demandGridOrigin
  if (!map || !grid) {
    gridOriginMarker?.remove()
    gridOriginMarker = null
    return
  }

  if (!gridOriginMarker) {
    const element = document.createElement('div')
    element.className = 'city-grid-origin-marker'
    element.setAttribute('aria-hidden', 'true')
    gridOriginMarker = new Marker({ element })
  }
  gridOriginMarker.setLngLat([grid.centerLng, grid.centerLat]).addTo(map)
}

// 当前拟建新站（优先展示用户已落点的自选 P1，其次高亮候选站）
const proposedStationTarget = computed(() => {
  if (props.activeTab !== 'sites') return null
  const ctx = props.siteSelectionContext
  if (!ctx) return null
  const custom = Array.isArray(ctx.candidates)
    ? ctx.candidates.find(c => c?.isCustom && Array.isArray(c.coordinates))
    : null
  if (custom) return custom
  if (ctx.selectedCandidateId && Array.isArray(ctx.candidates)) {
    const selected = ctx.candidates.find(c => c?.id === ctx.selectedCandidateId && Array.isArray(c.coordinates))
    if (selected) return selected
  }
  return null
})

const physicalStations = computed(() => deduplicateNearbyStationsFor3D(props.stations))
const stationPlacements = computed(() => {
  if (!placementGeometry.value) return null
  const stations = [...physicalStations.value]
  const proposal = proposedStationTarget.value
  if (proposal) {
    stations.push({
      ...proposal,
      id: proposal.id || 'proposed_p1',
      gunCount: Number(props.siteSelectionContext?.stationConfig?.gunCount) || 10,
      isProposed: true,
    })
  }
  return buildStationModelPlacements({ stations, ...placementGeometry.value })
})

// 单站点击锁定剖视，悬停只临时打开已匹配的建筑。
const cutawayStationId = computed(() => {
  const focus = focusedDetail.value?.stationId
  const placement = stationPlacements.value?.placements.get(focus)
  if (placement?.indoor) return focus
  return hoveredIndoorId.value
})

const liveStations3D = computed(() => buildLiveChargingStations3D({
  stations: props.stations,
  physicalStations: physicalStations.value,
  dayType: props.dayType,
  activeHour: props.activeHour,
  selectedStationId: props.selectedStationId,
  proposedStation: proposedStationTarget.value,
  stationConfig: props.siteSelectionContext?.stationConfig || null,
  placements: stationPlacements.value?.placements,
  detailBounds: detailBounds.value,
  cutawayStationId: cutawayStationId.value,
  focusedDetail: focusedDetail.value,
}))
const stationPointsById = computed(() => new Map(liveStations3D.value.stationPoints.features.map(feature => [feature.properties.stationId, feature])))
const focusedStation = computed(() => stationPointsById.value.get(focusedDetail.value?.stationId)?.properties)
const visibleStation = computed(() => focusedStation.value || stationPointsById.value.get(hoveredStationId.value)?.properties)
const selectedItem = computed(() => liveStations3D.value.details.find(item => (
  item.stationId === focusedDetail.value?.stationId && item.itemId === selectedItemId.value
)))
const focusedBayCount = computed(() => liveStations3D.value.details.filter(item => (
  item.stationId === focusedDetail.value?.stationId && item.bayNumber
)).length)
const focusedFirstBay = computed(() => (focusedDetail.value?.page || 0) * STATION_BAYS_PER_PAGE + 1)
const focusedLastBay = computed(() => focusedFirstBay.value + focusedBayCount.value - 1)

// 新增选址缓冲区（暖橙 3D 光幕）与待建设蓝区（3D 台地）GeoJSON
const siteBuffer3D = computed(() => {
  if (props.activeTab !== 'sites') {
    return { bufferFill: EMPTY_FC, bufferWall: EMPTY_FC, buildableZones: EMPTY_FC }
  }
  const ctx = props.siteSelectionContext
  return buildSiteBuffer3DGeoJSON({
    bufferZone: ctx?.bufferZone || ctx?.bufferCandidate || null,
    selectedContourRegionId: ctx?.selectedContourRegion?.regionId || ctx?.selectedContourRegionId || '',
    districtBuildable: ctx?.showDistrictBuildable ? ctx?.districtBuildable : null,
  })
})

// 新增选址建后老站分流弧线 GeoJSON
const siteReliefLinesGeoJSON = computed(() => {
  if (props.activeTab !== 'sites') return EMPTY_FC
  const origin = proposedStationTarget.value?.coordinates
  const relieved = props.siteSelectionContext?.relievedStations || []
  if (!Array.isArray(origin) || origin.length < 2 || relieved.length === 0) return EMPTY_FC

  const tierColors = { strong: '#059669', medium: '#0284c7', mild: '#64748b' }
  const features = []
  for (const item of relieved) {
    const coords = item?.coordinates || (typeof item?.lng === 'number' && typeof item?.lat === 'number' ? [item.lng, item.lat] : null)
    if (!Array.isArray(coords) || coords.length < 2) continue
    features.push({
      type: 'Feature',
      properties: {
        tier: item.impactTier || 'mild',
        color: tierColors[item.impactTier] || '#64748b',
      },
      geometry: {
        type: 'LineString',
        coordinates: [origin, coords],
      },
    })
  }
  return { type: 'FeatureCollection', features }
})

// 需求分析六边形底面热力（仅需求页显示）
const demandHexOverlayGeoJSON = computed(() => {
  if (props.activeTab !== 'demand' || !props.hexGridGeojson?.features?.length) return EMPTY_FC
  return props.hexGridGeojson
})

// 需求分析六边形地面功能区扇形拼盘与选中饼盘发光外环（仅需求页显示）
const demandZoneSectorsOverlay = computed(() => {
  if (props.activeTab !== 'demand' || !props.demandZoneSectorsGeojson) {
    return { sectors: EMPTY_FC, selectedHalo: EMPTY_FC }
  }
  if (props.demandZoneSectorsGeojson.sectors) {
    return {
      sectors: props.demandZoneSectorsGeojson.sectors || EMPTY_FC,
      selectedHalo: props.demandZoneSectorsGeojson.selectedHalo || EMPTY_FC,
    }
  }
  return { sectors: props.demandZoneSectorsGeojson, selectedHalo: EMPTY_FC }
})

// 服务监控泰森多边形底面（仅服务监控页显示）
const monitoringVoronoiGeoJSON = computed(() => {
  if (props.activeTab !== 'monitoring' || !props.voronoiGeojson?.features?.length) return EMPTY_FC
  return props.voronoiGeojson
})

function buildWeiduLightGrey3DStyle() {
  return {
    version: 8,
    glyphs: '/api/city3d/glyphs/{fontstack}/{range}.pbf',
    // 复刻 8772 柔和暖白定向日光，让浅灰建筑产生清晰雕塑级顶面/侧面明暗分层
    light: {
      anchor: 'viewport',
      color: '#fffdf7',
      intensity: 0.46,
      position: [1.35, 195, 38],
    },
    sources: {
      landuse: { type: 'geojson', data: '/api/city3d/layer?name=landuse' },
      water: { type: 'geojson', data: '/api/city3d/layer?name=water' },
      roads: { type: 'geojson', data: '/api/city3d/layer?name=roads' },
      road_labels: { type: 'geojson', data: '/api/city3d/layer?name=road_labels' },
      water_labels: { type: 'geojson', data: '/api/city3d/layer?name=water_labels' },
      weidu_mask: { type: 'geojson', data: '/api/city3d/layer?name=mask' },
      boundary: { type: 'geojson', data: '/api/city3d/layer?name=boundary' },
      buildings: { type: 'geojson', data: '/api/city3d/layer?name=buildings', tolerance: 0.45 },
      hero_3d: { type: 'geojson', data: '/api/city3d/layer?name=landmarks' },
      demand_hex: { type: 'geojson', data: demandHexOverlayGeoJSON.value },
      demand_zone_sectors: { type: 'geojson', data: demandZoneSectorsOverlay.value.sectors },
      demand_zone_selected_halo: { type: 'geojson', data: demandZoneSectorsOverlay.value.selectedHalo },
      voronoi_overlay: { type: 'geojson', data: monitoringVoronoiGeoJSON.value },
      site_buffer_fill: { type: 'geojson', data: siteBuffer3D.value.bufferFill },
      site_buffer_wall: { type: 'geojson', data: siteBuffer3D.value.bufferWall },
      site_buildable_3d: { type: 'geojson', data: siteBuffer3D.value.buildableZones },
      site_relief_lines: { type: 'geojson', data: siteReliefLinesGeoJSON.value },
      indoor_building_hits: { type: 'geojson', data: stationPlacements.value?.indoorHits || EMPTY_FC },
      stations_points: { type: 'geojson', data: liveStations3D.value.stationPoints },
      stations_structures: { type: 'geojson', data: liveStations3D.value.stationStructures },
      stations_vehicles: { type: 'geojson', data: liveStations3D.value.liveVehicles },
      stations_pulse: { type: 'geojson', data: liveStations3D.value.chargePulse },
      station_bay_labels: { type: 'geojson', data: liveStations3D.value.bayLabels },
    },
    layers: [
      { id: 'bg', type: 'background', paint: { 'background-color': '#f1f4f8' } },
      {
        id: 'landuse-fill',
        type: 'fill',
        source: 'landuse',
        paint: {
          'fill-color': [
            'match', ['get', 'kind'],
            'park', '#dff0e2',
            'forest', '#d2e8d7',
            'green', '#dff0e2',
            'school', '#eaedf6',
            'commercial', '#f3efee',
            '#ebeff5',
          ],
          'fill-opacity': 0.9,
        },
      },
      {
        id: 'water-fill',
        type: 'fill',
        source: 'water',
        filter: ['==', ['geometry-type'], 'Polygon'],
        paint: { 'fill-color': '#b5dff5', 'fill-opacity': 0.92 },
      },
      {
        id: 'water-line',
        type: 'line',
        source: 'water',
        filter: ['==', ['geometry-type'], 'LineString'],
        paint: {
          'line-color': '#6ab8e6',
          'line-width': ['interpolate', ['linear'], ['zoom'], 12, 1.6, 16, 6],
        },
      },
      // 需求分析六边形底面热力（铺在浅灰建筑底层，柔和透出不喧宾夺主）
      {
        id: 'demand-hex-fill',
        type: 'fill',
        source: 'demand_hex',
        paint: {
          'fill-color': [
            'case',
            ['==', ['get', 'demandIndex'], null], 'rgba(148, 163, 184, 0.14)',
            ['interpolate', ['linear'], ['coalesce', ['get', 'demandIndex'], 0],
              0, '#a7f3d0',
              30, '#6ee7b7',
              55, '#fde047',
              78, '#fb923c',
              100, '#f97316',
            ],
          ],
          'fill-opacity': 0.28,
        },
      },
      // 需求分析地面功能区柔和扇形拼盘（半径映射需求大小，扇形角度映射五类功能占比，位于建筑下方零穿模）
      {
        id: 'demand-zone-sectors-fill',
        type: 'fill',
        source: 'demand_zone_sectors',
        layout: {
          visibility: 'none',
        },
        paint: {
          'fill-color': ['coalesce', ['get', 'color'], '#94a3b8'],
          'fill-opacity': 0.28,
        },
      },
      {
        id: 'demand-zone-sectors-selected-fill',
        type: 'fill',
        source: 'demand_zone_sectors',
        filter: ['==', ['get', 'isSelected'], true],
        layout: {
          visibility: 'none',
        },
        paint: {
          'fill-color': ['coalesce', ['get', 'color'], '#2563eb'],
          'fill-opacity': 0.72,
        },
      },
      {
        id: 'demand-zone-sectors-outline',
        type: 'line',
        source: 'demand_zone_sectors',
        layout: {
          visibility: 'none',
        },
        paint: {
          'line-color': 'rgba(255, 255, 255, 0.72)',
          'line-width': 0.8,
          'line-opacity': 0.65,
        },
      },
      {
        id: 'demand-zone-sectors-selected-glow',
        type: 'line',
        source: 'demand_zone_selected_halo',
        layout: {
          visibility: 'none',
        },
        paint: {
          'line-color': '#2563eb',
          'line-width': 7,
          'line-blur': 4,
          'line-opacity': 0.36,
        },
      },
      {
        id: 'demand-zone-sectors-selected-halo',
        type: 'line',
        source: 'demand_zone_selected_halo',
        layout: {
          visibility: 'none',
        },
        paint: {
          'line-color': '#2563eb',
          'line-width': 2.8,
          'line-opacity': 0.96,
        },
      },
      {
        id: 'demand-hex-line',
        type: 'line',
        source: 'demand_hex',
        paint: {
          'line-color': [
            'case',
            ['==', ['get', 'gridId'], props.selectedGridId || '__none__'], '#4f46e5',
            'rgba(100, 116, 139, 0.34)',
          ],
          'line-width': [
            'case',
            ['==', ['get', 'gridId'], props.selectedGridId || '__none__'], 2.6,
            0.9,
          ],
        },
      },
      // 服务监控泰森分区底面
      {
        id: 'voronoi-overlay-fill',
        type: 'fill',
        source: 'voronoi_overlay',
        paint: {
          'fill-color': ['coalesce', ['get', 'fillColor'], '#ddd6fe'],
          'fill-opacity': 0.24,
        },
      },
      {
        id: 'voronoi-overlay-line',
        type: 'line',
        source: 'voronoi_overlay',
        paint: {
          'line-color': ['coalesce', ['get', 'strokeColor'], '#7c3aed'],
          'line-width': 1.6,
          'line-opacity': 0.65,
        },
      },
      // Atlas 双层白底浅灰描边路网
      {
        id: 'roads-casing',
        type: 'line',
        source: 'roads',
        filter: ['!=', ['get', 'cls'], 'standard_gauge'],
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: {
          'line-color': '#cbd5e1',
          'line-width': [
            'interpolate', ['linear'], ['zoom'],
            12, ['match', ['get', 'cls'], ['trunk', 'primary'], 3.2, ['secondary'], 2.0, 0.8],
            16, ['match', ['get', 'cls'], ['trunk', 'primary'], 12, ['secondary'], 8.5, ['tertiary'], 6, 3.5],
          ],
        },
      },
      {
        id: 'roads-main',
        type: 'line',
        source: 'roads',
        filter: ['!=', ['get', 'cls'], 'standard_gauge'],
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: {
          'line-color': ['match', ['get', 'cls'], ['trunk', 'primary', 'secondary'], '#ffffff', '#f8fafc'],
          'line-width': [
            'interpolate', ['linear'], ['zoom'],
            12, ['match', ['get', 'cls'], ['trunk', 'primary'], 2.0, ['secondary'], 1.2, 0.4],
            16, ['match', ['get', 'cls'], ['trunk', 'primary'], 9.2, ['secondary'], 6.2, ['tertiary'], 4.2, 2.2],
          ],
        },
      },
      {
        id: 'rail-line',
        type: 'line',
        source: 'roads',
        filter: ['==', ['get', 'cls'], 'standard_gauge'],
        paint: { 'line-color': '#94a3b8', 'line-width': 2.0, 'line-dasharray': [4, 3] },
      },
      // 魏都区外围柔灰聚焦遮罩与石墨灰行政边界
      {
        id: 'weidu-mask-fill',
        type: 'fill',
        source: 'weidu_mask',
        paint: { 'fill-color': '#e2e8f0', 'fill-opacity': 0.56 },
      },
      {
        id: 'weidu-boundary-glow',
        type: 'line',
        source: 'boundary',
        paint: { 'line-color': '#334155', 'line-width': 6, 'line-opacity': 0.1, 'line-blur': 3 },
      },
      {
        id: 'weidu-boundary-line',
        type: 'line',
        source: 'boundary',
        paint: { 'line-color': '#334155', 'line-width': 2.2, 'line-dasharray': [4, 2.5], 'line-opacity': 0.78 },
      },
      // 原生离线 WebGL 中文路名与河湖注记
      {
        id: 'road-labels',
        type: 'symbol',
        source: 'road_labels',
        minzoom: 13.2,
        layout: {
          'symbol-placement': 'line',
          'symbol-spacing': 320,
          'text-field': ['get', 'n'],
          'text-size': ['interpolate', ['linear'], ['zoom'], 13.2, 10.5, 16, 13],
          'text-max-angle': 32,
          'text-padding': 4,
          'symbol-sort-key': ['get', 'p'],
        },
        paint: {
          'text-color': '#475569',
          'text-halo-color': '#ffffff',
          'text-halo-width': 1.8,
          'text-halo-blur': 0.4,
        },
      },
      {
        id: 'water-labels',
        type: 'symbol',
        source: 'water_labels',
        minzoom: 12.8,
        layout: {
          'symbol-placement': 'point',
          'text-field': ['get', 'n'],
          'text-size': ['interpolate', ['linear'], ['zoom'], 12.8, 11, 16, 13],
          'text-padding': 8,
        },
        paint: {
          'text-color': '#0369a1',
          'text-halo-color': '#f0f9ff',
          'text-halo-width': 1.8,
        },
      },
      // 新增选址：暖橙缓冲区地面光晕 + 虚线轮廓 + 蓝色待建设区描边
      {
        id: 'site-buffer-aura',
        type: 'fill',
        source: 'site_buffer_fill',
        paint: {
          'fill-color': '#f97316',
          'fill-opacity': 0.085,
        },
      },
      {
        id: 'site-buffer-outline',
        type: 'line',
        source: 'site_buffer_fill',
        paint: {
          'line-color': '#ea580c',
          'line-width': 2.6,
          'line-opacity': 0.88,
        },
      },
      {
        id: 'site-buildable-outline',
        type: 'line',
        source: 'site_buildable_3d',
        paint: {
          'line-color': ['case', ['get', 'isSelected'], '#1d4ed8', '#2563eb'],
          'line-width': ['case', ['get', 'isSelected'], 2.8, 1.9],
          'line-opacity': 0.92,
        },
      },
      {
        id: 'site-relief-lines-layer',
        type: 'line',
        source: 'site_relief_lines',
        paint: {
          'line-color': ['get', 'color'],
          'line-width': ['match', ['get', 'tier'], 'strong', 3.4, 'medium', 2.4, 1.6],
          'line-dasharray': [2.5, 1.6],
          'line-opacity': 0.88,
        },
      },
      // 新增选址 3D 待建设区（矢车菊蓝半透明立体台地，精准嵌入浅灰建筑空地间）
      {
        id: 'site-buildable-plinth-3d',
        type: 'fill-extrusion',
        source: 'site_buildable_3d',
        paint: {
          'fill-extrusion-color': ['case', ['get', 'isSelected'], '#1d4ed8', '#3b82f6'],
          'fill-extrusion-base': 0,
          'fill-extrusion-height': ['coalesce', ['get', 'height'], 2.2],
          'fill-extrusion-opacity': 0.44,
          'fill-extrusion-vertical-gradient': true,
        },
      },
      // 全城 37,071 栋实测建筑（优化为高雅建筑浅灰色阶 Light Architectural Clay）
      {
        id: 'city-buildings-3d',
        type: 'fill-extrusion',
        source: 'buildings',
        minzoom: 11.8,
        paint: {
          'fill-extrusion-color': [
            'interpolate', ['linear'], ['coalesce', ['get', 'h'], 10],
            4, '#d7dee7',
            16, '#e2e8f0',
            30, '#ebeff5',
            56, '#f4f7fb',
          ],
          'fill-extrusion-height': ['coalesce', ['get', 'h'], 10],
          'fill-extrusion-base': 0,
          'fill-extrusion-opacity': 0.92,
          'fill-extrusion-vertical-gradient': true,
        },
      },
      // 14 处分层精模地标（统一协调为浅灰银色雕塑质感，保留阶梯层次而不抢彩色充电站焦点）
      {
        id: 'hero-landmarks-3d',
        type: 'fill-extrusion',
        source: 'hero_3d',
        paint: {
          'fill-extrusion-color': [
            'interpolate', ['linear'], ['coalesce', ['get', 'height'], 18],
            6, '#cdd6e2',
            24, '#dde4ee',
            48, '#edf2f7',
          ],
          'fill-extrusion-base': ['coalesce', ['get', 'base'], 0],
          'fill-extrusion-height': ['coalesce', ['get', 'height'], 18],
          'fill-extrusion-opacity': 0.95,
          'fill-extrusion-vertical-gradient': true,
        },
      },
      // 保留完整建筑的命中体，开剖后指针仍可在原屋顶和暴露车位间移动。
      {
        id: 'indoor-building-hit',
        type: 'fill-extrusion',
        source: 'indoor_building_hits',
        minzoom: 14,
        paint: {
          'fill-extrusion-base': ['get', 'base'],
          'fill-extrusion-height': ['get', 'height'],
          'fill-extrusion-opacity': 0,
        },
      },
      {
        id: 'indoor-building-outline',
        type: 'line',
        source: 'indoor_building_hits',
        minzoom: 14,
        filter: ['==', ['get', 'stationId'], ''],
        paint: { 'line-color': '#4f84a6', 'line-width': 2, 'line-dasharray': [2, 1.5] },
      },
      // 新增选址 3D 暖橙缓冲区立体光幕围栏（0→16m 半透明环墙）
      {
        id: 'site-buffer-wall-3d',
        type: 'fill-extrusion',
        source: 'site_buffer_wall',
        paint: {
          'fill-extrusion-color': '#f97316',
          'fill-extrusion-base': 0,
          'fill-extrusion-height': ['coalesce', ['get', 'height'], 16],
          'fill-extrusion-opacity': 0.24,
          'fill-extrusion-vertical-gradient': true,
        },
      },
      // 充电站 3D 建筑体块（地坪 / 后置悬臂光伏雨棚 / 实时负荷能量塔 / 直流桩 / 屋顶地库灯塔 / 箱变）
      {
        id: 'stations-structures-3d',
        type: 'fill-extrusion',
        source: 'stations_structures',
        minzoom: 14,
        paint: {
          'fill-extrusion-color': ['get', 'color'],
          'fill-extrusion-base': ['coalesce', ['get', 'base'], 0],
          'fill-extrusion-height': ['coalesce', ['get', 'height'], 4],
          'fill-extrusion-opacity': 0.96,
          'fill-extrusion-vertical-gradient': true,
        },
      },
      // 充电站敞开式车位与 3D 实时在充/排队新能源车及车顶 SOC 电量槽
      {
        id: 'stations-vehicles-3d',
        type: 'fill-extrusion',
        source: 'stations_vehicles',
        minzoom: 14,
        paint: {
          'fill-extrusion-color': ['get', 'color'],
          'fill-extrusion-base': ['coalesce', ['get', 'base'], 0.3],
          'fill-extrusion-height': ['coalesce', ['get', 'height'], 1.5],
          'fill-extrusion-opacity': 0.98,
          'fill-extrusion-vertical-gradient': true,
        },
      },
      // 实时充电能量脉冲枪线、SOC 发光电芯与能量塔脉冲顶冠（轻量呼吸动画）
      {
        id: 'stations-pulse-3d',
        type: 'fill-extrusion',
        source: 'stations_pulse',
        minzoom: 14,
        paint: {
          'fill-extrusion-color': ['get', 'color'],
          'fill-extrusion-base': ['coalesce', ['get', 'base'], 0.44],
          'fill-extrusion-height': ['coalesce', ['get', 'height'], 1.1],
          'fill-extrusion-opacity': 0.92,
        },
      },
      {
        id: 'station-bay-numbers',
        type: 'symbol',
        source: 'station_bay_labels',
        minzoom: STATION_DETAIL_ZOOM,
        layout: {
          'icon-image': ['concat', 'bay-number-', ['get', 'label']],
          'icon-size': ['interpolate', ['linear'], ['zoom'], 17, 0.7, 19.5, 1],
          'icon-padding': 0,
          'icon-ignore-placement': true,
        },
      },
      // 中远景充电站发光状态环与点标（选中态统一琥珀橙高亮反馈）。
      {
        id: 'stations-point-halo',
        type: 'circle',
        source: 'stations_points',
        paint: {
          'circle-radius': [
            'interpolate', ['linear'], ['zoom'],
            11.5, ['case', ['get', 'isProposed'], 11, ['case', ['get', 'isSelected'], 13, 5.5]],
            14.5, ['case', ['get', 'isProposed'], 16, ['case', ['get', 'isSelected'], 18, 9.5]],
            16.5, ['case', ['get', 'isProposed'], 12, ['case', ['get', 'isSelected'], 16, 4]],
          ],
          'circle-color': ['case', ['get', 'isSelected'], '#f59e0b', ['get', 'color']],
          'circle-opacity': ['interpolate', ['linear'], ['zoom'], 12, ['case', ['get', 'isSelected'], 0.45, 0.28], 15.5, ['case', ['get', 'isSelected'], 0.45, 0.22], 16.8, ['case', ['get', 'isSelected'], 0.36, 0.04]],
          'circle-stroke-width': ['case', ['get', 'isSelected'], 2.2, 0],
          'circle-stroke-color': '#f59e0b',
        },
      },
      {
        id: 'stations-point-dot',
        type: 'circle',
        source: 'stations_points',
        paint: {
          'circle-radius': [
            'interpolate', ['linear'], ['zoom'],
            11.5, ['case', ['get', 'isProposed'], 6.5, ['case', ['get', 'isSelected'], 6.5, 3.2]],
            14.8, ['case', ['get', 'isProposed'], 8, ['case', ['get', 'isSelected'], 8.2, 5]],
            16.8, ['case', ['get', 'isProposed'], 5, ['case', ['get', 'isSelected'], 6.4, 2]],
          ],
          'circle-color': ['case', ['get', 'isSelected'], '#f59e0b', ['get', 'color']],
          'circle-stroke-width': ['case', ['get', 'isSelected'], 2.6, 1.8],
          'circle-stroke-color': '#ffffff',
          'circle-opacity': ['interpolate', ['linear'], ['zoom'], 12, 0.96, 15.6, 0.92, 16.8, ['case', ['get', 'isSelected'], 0.94, 0.15]],
          'circle-stroke-opacity': ['interpolate', ['linear'], ['zoom'], 12, 0.96, 15.6, 0.92, 16.8, ['case', ['get', 'isSelected'], 0.94, 0.15]],
        },
      },
    ],
  }
}

function updateGeoJSONSource(sourceId, data) {
  if (!map || !ready.value) return
  const src = map.getSource(sourceId)
  if (src && typeof src.setData === 'function') {
    src.setData(data || EMPTY_FC)
  }
}

function syncChargingSources() {
  if (!map || !ready.value) return
  const { bayLabels } = liveStations3D.value
  // 城市字库接口只提供中文本地注记。车位号码按需生成离线图标。
  let drawing = null
  for (const feature of bayLabels.features) {
    const label = feature.properties.label
    const imageId = 'bay-number-' + label
    if (map.hasImage(imageId)) continue
    if (!drawing) {
      const canvas = document.createElement('canvas')
      canvas.width = 44
      canvas.height = 28
      drawing = canvas.getContext('2d')
      if (!drawing) break
      drawing.font = 'bold 20px sans-serif'
      drawing.textAlign = 'center'
      drawing.textBaseline = 'middle'
    }
    drawing.clearRect(0, 0, 44, 28)
    drawing.fillStyle = '#26374b'
    drawing.fillRect(2, 2, 40, 24)
    drawing.fillStyle = '#f7fbff'
    drawing.fillText(label, 22, 14)
    map.addImage(imageId, drawing.getImageData(0, 0, 44, 28), { pixelRatio: 2 })
  }
  updateGeoJSONSource('stations_points', liveStations3D.value.stationPoints)
  updateGeoJSONSource('stations_structures', liveStations3D.value.stationStructures)
  updateGeoJSONSource('stations_vehicles', liveStations3D.value.liveVehicles)
  updateGeoJSONSource('stations_pulse', liveStations3D.value.chargePulse)
  updateGeoJSONSource('station_bay_labels', bayLabels)
}

function syncDynamicSources() {
  if (!map || !ready.value) return
  updateGeoJSONSource('site_buffer_fill', siteBuffer3D.value.bufferFill)
  updateGeoJSONSource('site_buffer_wall', siteBuffer3D.value.bufferWall)
  updateGeoJSONSource('site_buildable_3d', siteBuffer3D.value.buildableZones)
  updateGeoJSONSource('site_relief_lines', siteReliefLinesGeoJSON.value)
  updateGeoJSONSource('demand_hex', demandHexOverlayGeoJSON.value)
  updateGeoJSONSource('demand_zone_sectors', demandZoneSectorsOverlay.value.sectors)
  updateGeoJSONSource('demand_zone_selected_halo', demandZoneSectorsOverlay.value.selectedHalo)
  updateGeoJSONSource('voronoi_overlay', monitoringVoronoiGeoJSON.value)

  if (map.getLayer('demand-hex-line')) {
    const sel = props.selectedGridId || '__none__'
    map.setPaintProperty('demand-hex-line', 'line-color', [
      'case', ['==', ['get', 'gridId'], sel], '#4f46e5', 'rgba(100, 116, 139, 0.34)',
    ])
    map.setPaintProperty('demand-hex-line', 'line-width', [
      'case', ['==', ['get', 'gridId'], sel], 2.6, 0.9,
    ])
  }
}

function updateDetailBounds() {
  if (!map || map.getZoom() < STATION_DETAIL_ZOOM) {
    if (detailBounds.value.length) {
      detailBounds.value = []
      closeStationDetail()
    }
    return
  }
  const b = map.getBounds()
  const margin = 0.00022
  detailBounds.value = [b.getWest() - margin, b.getSouth() - margin, b.getEast() + margin, b.getNorth() + margin]
}

async function loadStationPlacement() {
  const scene = map
  const sources = ['buildings', 'hero_3d', 'roads'].map(id => scene.getSource(id))
  const [buildings, landmarks, roads] = await Promise.allSettled(sources.map(source => source.getData()))
  if (map !== scene) return
  if (buildings.status === 'fulfilled') {
    placementGeometry.value = {
      buildings: buildings.value,
      landmarks: landmarks.status === 'fulfilled' ? landmarks.value : null,
      roads: roads.status === 'fulfilled' ? roads.value : null,
    }
  }
}

function syncCutaway() {
  if (!map || !ready.value) return
  const model = stationPlacements.value?.placements.get(cutawayStationId.value)
  const hostIds = model?.hostIds || []
  const landmarkKey = model?.landmarkKey
  map.setFilter('city-buildings-3d', hostIds.length
    ? ['!', ['in', ['get', 'id'], ['literal', hostIds]]]
    : null)
  map.setFilter('hero-landmarks-3d', landmarkKey
    ? ['!=', ['get', 'key'], landmarkKey]
    : null)
  map.setFilter('indoor-building-outline', ['all',
    ['==', ['get', 'stationId'], cutawayStationId.value],
    ['==', ['get', 'base'], 0],
  ])
}

function highlightSelectedBay() {
  if (!map || !ready.value) return
  map.setPaintProperty('stations-vehicles-3d', 'fill-extrusion-color', [
    'case',
    ['all',
      ['==', ['get', 'part'], 'bay_outline'],
      ['==', ['get', 'stationId'], focusedDetail.value?.stationId || ''],
      ['==', ['get', 'itemId'], selectedItemId.value],
    ],
    '#ffffff',
    ['get', 'color'],
  ])
}

const stationHitLayers = ['stations-vehicles-3d', 'stations-pulse-3d', 'stations-structures-3d', 'station-bay-numbers', 'stations-point-dot', 'stations-point-halo']
const bayBoardLabels = { charging: '充电中', free: '空闲', closed: '停用', queue: '排队等候' }

function getStationHits(point) {
  return map.queryRenderedFeatures(point, { layers: stationHitLayers })
}

function getIndoorHit(point) {
  return map.queryRenderedFeatures(point, { layers: ['indoor-building-hit'] })[0]?.properties.stationId || ''
}

function clearHover() {
  hoveredStationId.value = ''
  hoveredIndoorId.value = ''
  if (map) map.getCanvas().style.cursor = ''
}

function inspectStation(id, { itemId = '', move = false } = {}) {
  const point = stationPointsById.value.get(id)
  if (!point) return
  if (focusedDetail.value?.stationId !== id) {
    focusedDetail.value = { stationId: id, page: 0 }
  }
  selectedItemId.value = itemId
  if (!move) return
  const [lng, lat] = stationPlacements.value?.placements.get(id)?.center || point.geometry.coordinates
  flyToLocation({ lng, lat, zoom: 19.2, pitch: 51, bearing: map.getBearing() })
}

function selectStationFromMap(id) {
  const point = stationPointsById.value.get(id)
  if (!point) return
  if (point.properties.isProposed) {
    emit('select-site-candidate', id)
  } else {
    emit('select-station', id)
  }
  inspectStation(id, { move: true })
}

function closeStationDetail() {
  focusedDetail.value = null
  selectedItemId.value = ''
  clearHover()
}

function changeBayPage(offset) {
  if (!focusedDetail.value) return
  const next = focusedDetail.value.page + offset
  if (next < 0 || next * STATION_BAYS_PER_PAGE >= focusedStation.value.totalGuns) return
  focusedDetail.value = { ...focusedDetail.value, page: next }
  selectedItemId.value = ''
}

function setStationTopView() {
  if (!map || !focusedDetail.value) return
  const id = focusedDetail.value.stationId
  const point = stationPointsById.value.get(id)
  if (!point) return
  const model = stationPlacements.value?.placements.get(id)
  map.easeTo({
    center: model?.center || point.geometry.coordinates,
    zoom: 19.6,
    pitch: 0,
    bearing: model ? -model.headingRad * 180 / Math.PI : 0,
    duration: 450,
  })
}

function handleMapPointer(event) {
  if (!ready.value || !props.active || map.isMoving()) return
  const stationId = getStationHits(event.point)[0]?.properties.stationId || ''
  const indoorId = getIndoorHit(event.point)
  const keepCutaway = stationId && stationId === hoveredIndoorId.value
  hoveredIndoorId.value = indoorId || (keepCutaway ? stationId : '')
  hoveredStationId.value = hoveredIndoorId.value || stationId
  map.getCanvas().style.cursor = hoveredStationId.value ? 'pointer' : ''
}

function handleMapClick(event) {
  if (!props.active || !ready.value) return
  const hits = getStationHits(event.point)
  const item = hits.find(hit => hit.properties.itemId)?.properties
  if (item) {
    inspectStation(item.stationId, { itemId: item.itemId })
    return
  }
  const stationId = hits[0]?.properties.stationId || getIndoorHit(event.point)
  if (stationId) {
    selectStationFromMap(stationId)
    return
  }
  closeStationDetail()
  const coords = { lng: Number(event.lngLat.lng.toFixed(6)), lat: Number(event.lngLat.lat.toFixed(6)) }
  const canBuild = map.queryRenderedFeatures(event.point, { layers: ['site-buildable-plinth-3d'] }).length > 0
  if (props.activeTab === 'sites') {
    emit(canBuild ? 'place-site-in-buffer' : 'pick-site-point', coords)
  } else if (props.activeTab === 'demand' || props.activeTab === 'monitoring') {
    emit('select-grid-at', coords)
  }
}

function clearFloatingStationMarkers() {
  for (const m of floatingStationMarkers) {
    m.remove()
  }
  floatingStationMarkers = []
}

// 视口裁剪的 3D 悬浮实时充电状态牌（zoom >= 14.2 时最多渲染视口内距中心最近的 12 座站，一眼看清在充车数与负荷条）
function syncFloatingStationMarkers() {
  clearFloatingStationMarkers()
  if (!props.active || !map || !ready.value) return
  if (props.map3dConfig?.modelLayers?.stations3D === false) return
  const zoom = map.getZoom()
  if (zoom < 14.2) return

  const bounds = map.getBounds()
  const center = map.getCenter()
  const feats = liveStations3D.value.stationPoints?.features || []
  const candidates = []

  for (const feat of feats) {
    const coords = feat?.geometry?.coordinates
    const p = feat?.properties
    if (!Array.isArray(coords) || coords.length < 2 || !p) continue
    if (zoom >= STATION_DETAIL_ZOOM && (p.placementType !== 'underground_or_indoor' || p.hasHost)) continue
    if (!bounds.contains(coords)) continue
    const d2 = (coords[0] - center.lng) ** 2 + (coords[1] - center.lat) ** 2
    const priority = (p.isProposed ? -100 : 0) + (p.isSelected ? -50 : 0) + (p.stateKey === 'closed' ? 10 : 0)
    candidates.push({ feat, coords, p, score: priority, d2 })
  }

  candidates.sort((a, b) => (a.score !== b.score ? a.score - b.score : a.d2 - b.d2))
  const maxVisible = zoom >= 16.4 ? 14 : 10

  for (const item of candidates.slice(0, maxVisible)) {
    const { coords, p } = item
    const el = document.createElement('button')
    el.type = 'button'
    el.className = `city3d-station-pill${p.isProposed ? ' is-proposed' : ''}${p.isSelected ? ' is-selected' : ''}`
    el.title = `${p.name} · 点击查看充电情景`
    el.dataset.stationId = p.stationId

    const topRow = document.createElement('div')
    topRow.className = 'csp-row'

    const dot = document.createElement('span')
    dot.className = 'csp-dot'
    dot.style.backgroundColor = p.color || '#10b981'
    topRow.appendChild(dot)

    if (p.isProposed) {
      const badge = document.createElement('span')
      badge.className = 'csp-tag is-blue'
      badge.textContent = '拟建'
      topRow.appendChild(badge)
    } else if (p.placementType === 'underground_or_indoor') {
      const badge = document.createElement('span')
      badge.className = 'csp-tag'
      badge.textContent = '室内'
      topRow.appendChild(badge)
    }

    const mainVal = document.createElement('strong')
    mainVal.className = 'csp-val'
    mainVal.textContent = p.stateKey === 'closed'
      ? '闭站'
      : `${p.occupiedGuns}/${p.totalGuns}车`
    topRow.appendChild(mainVal)

    if (p.stateKey !== 'closed') {
      const pct = document.createElement('span')
      pct.className = 'csp-pct'
      pct.textContent = `${Math.round(Number(p.loadPct) || 0)}%`
      topRow.appendChild(pct)
    }

    if (Number(p.queueVehicles) > 0) {
      const qTag = document.createElement('span')
      qTag.className = 'csp-tag is-warn'
      qTag.textContent = `排${p.queueVehicles}`
      topRow.appendChild(qTag)
    }

    el.appendChild(topRow)

    const barTrack = document.createElement('div')
    barTrack.className = 'csp-bar-track'
    const barFill = document.createElement('div')
    barFill.className = 'csp-bar-fill'
    barFill.style.width = `${p.stateKey === 'closed' ? 0 : Math.max(4, Math.min(100, Number(p.loadPct) || 0))}%`
    barFill.style.backgroundColor = p.color || '#10b981'
    barTrack.appendChild(barFill)
    el.appendChild(barTrack)

    el.addEventListener('click', (ev) => {
      ev.stopPropagation()
      selectStationFromMap(p.stationId)
    })

    const marker = new Marker({ element: el, anchor: 'bottom', offset: [0, -14] })
      .setLngLat(coords)
      .addTo(map)
    floatingStationMarkers.push(marker)
  }
}

// 一键飞览最近的一座露天在充充电站（zoom 18.1, pitch 62°），直观欣赏车位、在充车辆与实时电量条
function focusNearestActiveStation() {
  if (!map || !ready.value) return
  const feats = liveStations3D.value.stationPoints?.features || []
  if (feats.length === 0) return

  const center = map.getCenter()
  let best = null
  let bestScore = Infinity

  for (const feat of feats) {
    const coords = feat?.geometry?.coordinates
    const p = feat?.properties
    if (!Array.isArray(coords) || !p) continue
    if (p.stateKey === 'closed') continue
    const dist = Math.hypot(coords[0] - center.lng, coords[1] - center.lat)
    // 优先拟建站 / 选中站，其次距离当前视口中心最近的露天大中型在充站
    const bonus = (p.isProposed ? -10 : 0)
      + (p.isSelected ? -5 : 0)
      + (p.placementType === 'outdoor_canopy' ? -0.5 : 0)
      + ((Number(p.occupiedGuns) || 0) >= 6 ? -0.05 : 0)
    const score = bonus + dist
    if (score < bestScore) {
      bestScore = score
      best = feat
    }
  }

  if (best) selectStationFromMap(best.properties.stationId)
}

function startPulseLoop() {
  stopPulseLoop()
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
  const tick = (now) => {
    if (!props.active || !map || !ready.value) {
      pulseRafId = null
      return
    }
    if (!document.hidden && liveStations3D.value.chargePulse.features.length && map.getLayer('stations-pulse-3d')) {
      const wave = 0.55 + 0.45 * (0.5 + 0.5 * Math.sin(now * 0.0042))
      map.setPaintProperty('stations-pulse-3d', 'fill-extrusion-opacity', Number(wave.toFixed(2)))
    }
    pulseRafId = window.requestAnimationFrame(tick)
  }
  pulseRafId = window.requestAnimationFrame(tick)
}

function stopPulseLoop() {
  if (pulseRafId !== null) {
    window.cancelAnimationFrame(pulseRafId)
    pulseRafId = null
  }
}

function ensureMapInitialized(startCamera = null) {
  if (initialized || !containerRef.value) return
  initialized = true
  loading.value = true

  const cam = startCamera || props.initialCamera || {
    lng: WEIDU_CENTER_WGS84[0],
    lat: WEIDU_CENTER_WGS84[1],
    zoom: 13.8,
  }

  map = new MapLibreMap({
    container: containerRef.value,
    style: buildWeiduLightGrey3DStyle(),
    center: [cam.lng, cam.lat],
    zoom: cam.zoom,
    pitch: 0,
    bearing: 0,
    maxPitch: 75,
    minZoom: 11.6,
    maxZoom: 20.2,
    antialias: true,
    attributionControl: false,
    localIdeographFontFamily: "'PingFang SC', 'Microsoft YaHei', 'Noto Sans SC', sans-serif",
  })

  map.scrollZoom.setWheelZoomRate(1 / 190)

  function emitCameraSnapshot() {
    if (!map) return
    const c = map.getCenter()
    const zoom = map.getZoom()
    const b = map.getBounds?.()
    const rawBounds = b ? [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()] : null
    const bounds = clamp3DViewportBounds(rawBounds, [c.lng, c.lat], zoom)
    emit('camera-change', {
      lng: c.lng,
      lat: c.lat,
      zoom,
      pitch: map.getPitch(),
      bearing: map.getBearing(),
      bounds,
    })
  }

  function scheduleCameraEmit() {
    if (cameraEmitRafId !== null) return
    cameraEmitRafId = window.requestAnimationFrame(() => {
      cameraEmitRafId = null
      emitCameraSnapshot()
    })
  }

  map.on('move', scheduleCameraEmit)

  map.on('rotate', () => {
    if (!map) return
    emit('bearing-change', map.getBearing())
    scheduleCameraEmit()
  })

  map.on('pitch', () => {
    if (!map) return
    emit('pitch-change', map.getPitch())
    scheduleCameraEmit()
  })

  map.on('zoom', () => {
    if (!map) return
    emit('zoom-change', map.getZoom())
  })

  map.on('moveend', () => {
    if (map) {
      emit('zoom-change', map.getZoom())
      emitCameraSnapshot()
    }
    updateDetailBounds()
    syncFloatingStationMarkers()
    syncGridOriginMarker()
  })

  map.on('error', () => {
    loading.value = false
  })

  map.on('load', () => {
    ready.value = true
    loading.value = false
    emit('zoom-change', map.getZoom())
    emit('pitch-change', map.getPitch())
    emitCameraSnapshot()
    apply3DThemePalette()
    updateDetailBounds()
    syncDynamicSources()
    sync3DVisualConfig()
    syncChargingSources()
    syncFloatingStationMarkers()
    void loadStationPlacement()

    if (pendingCameraTarget) {
      const target = pendingCameraTarget
      pendingCameraTarget = null
      apply3DTransition(target)
    }
    if (props.active) {
      startPulseLoop()
    }
  })

  map.on('mousemove', handleMapPointer)
  map.on('mouseout', clearHover)
  map.on('dragstart', clearHover)
  map.on('click', handleMapClick)

}

function apply3DTransition({ lng, lat, zoom, pitch = 56, bearing = -14, duration = 920 } = {}) {
  if (!map) return
  map.resize()
  const safeLng = Number.isFinite(lng) ? lng : WEIDU_CENTER_WGS84[0]
  const safeLat = Number.isFinite(lat) ? lat : WEIDU_CENTER_WGS84[1]
  const startZoom = Number.isFinite(zoom) ? zoom : 13.8
  // 立即对齐 2D 平面视角，再平滑仰起推进成 3D 城市透视
  map.jumpTo({ center: [safeLng, safeLat], zoom: startZoom, pitch: 0, bearing: 0 })
  const targetZoom = Math.max(startZoom, 15.2)
  window.requestAnimationFrame(() => {
    if (!map || !props.active) return
    map.easeTo({
      center: [safeLng, safeLat],
      zoom: targetZoom,
      pitch,
      bearing,
      duration,
    })
  })
}

// 供父组件 DemandMapCard 在点击 3D 时传入当前高德 2D 相机并丝滑仰起为 3D
function enterFrom2DCamera({ lng, lat, zoom, pitch = 56, bearing = -14 } = {}) {
  const target = { lng, lat, zoom, pitch, bearing }
  if (!initialized) {
    pendingCameraTarget = target
    ensureMapInitialized(target)
    return
  }
  if (!ready.value) {
    pendingCameraTarget = target
    return
  }
  apply3DTransition(target)
  startPulseLoop()
}

function getCameraState() {
  if (!map) return null
  const c = map.getCenter()
  return {
    lng: c.lng,
    lat: c.lat,
    zoom: map.getZoom(),
    pitch: map.getPitch(),
    bearing: map.getBearing(),
  }
}

function easeToFlatForExit() {
  stopPulseLoop()
  clearFloatingStationMarkers()
  closeStationDetail()
  if (!map) return null
  const state = getCameraState()
  map.easeTo({ pitch: 0, bearing: 0, duration: 360 })
  return state
}

function flyToLocation({ lng, lat, zoom = 16.4, pitch = 58, bearing } = {}) {
  if (!Number.isFinite(lng) || !Number.isFinite(lat)) return
  if (!map || !ready.value) {
    pendingCameraTarget = { lng, lat, zoom, pitch, bearing: bearing ?? -16 }
    if (!initialized) ensureMapInitialized({ lng, lat, zoom })
    return
  }
  map.easeTo({
    center: [lng, lat],
    zoom,
    pitch,
    bearing: bearing !== undefined ? bearing : map.getBearing(),
    duration: 720,
  })
}

function resetNorth() {
  map?.easeTo?.({ bearing: 0, duration: 420 })
}

function resetDistrict() {
  map?.easeTo?.({
    center: WEIDU_CENTER_WGS84,
    zoom: 13.8,
    pitch: 54,
    bearing: -12,
    duration: 720,
  })
}

function zoomIn() {
  map?.zoomIn?.({ duration: 240 })
}

function zoomOut() {
  map?.zoomOut?.({ duration: 240 })
}

function resize() {
  map?.resize?.()
}

watch(
  () => props.active,
  (isActive) => {
    if (isActive) {
      if (initialized && ready.value) {
        map?.resize?.()
        apply3DThemePalette()
        startPulseLoop()
        syncFloatingStationMarkers()
      }
    } else {
      stopPulseLoop()
      clearFloatingStationMarkers()
      closeStationDetail()
    }
  },
)

// 动态切换 3D 城市场景的浅灰建筑白模 ⇄ Atlas 纯炭灰暗黑城市（保持红偏紫充电站与薄荷绿需求热力高对比凸显）
function apply3DThemePalette() {
  if (!map || !ready.value) return
  const dark = Boolean(props.darkMode)
  if (map.getLayer('bg')) {
    map.setPaintProperty('bg', 'background-color', dark ? '#0c0c0e' : '#f1f4f8')
  }
  if (map.getLayer('landuse-fill')) {
    map.setPaintProperty('landuse-fill', 'fill-color', dark
      ? [
          'match', ['get', 'kind'],
          'park', '#13221c',
          'forest', '#111f19',
          'green', '#13221c',
          'school', '#161619',
          'commercial', '#1a191d',
          '#141417',
        ]
      : [
          'match', ['get', 'kind'],
          'park', '#dff0e2',
          'forest', '#d2e8d7',
          'green', '#dff0e2',
          'school', '#eaedf6',
          'commercial', '#f3efee',
          '#ebeff5',
        ])
  }
  if (map.getLayer('water-fill')) {
    map.setPaintProperty('water-fill', 'fill-color', dark ? '#111e24' : '#b5dff5')
  }
  if (map.getLayer('water-line')) {
    map.setPaintProperty('water-line', 'line-color', dark ? '#1f4b57' : '#6ab8e6')
  }
  if (map.getLayer('demand-hex-fill')) {
    map.setPaintProperty('demand-hex-fill', 'fill-color', dark
      ? [
          'case',
          ['==', ['get', 'demandIndex'], null], 'rgba(39, 39, 42, 0.2)',
          ['interpolate', ['linear'], ['coalesce', ['get', 'demandIndex'], 0],
            0, '#102e26',
            30, '#0f5641',
            55, '#0e8a62',
            78, '#10b981',
            100, '#10e8a0',
          ],
        ]
      : [
          'case',
          ['==', ['get', 'demandIndex'], null], 'rgba(148, 163, 184, 0.14)',
          ['interpolate', ['linear'], ['coalesce', ['get', 'demandIndex'], 0],
            0, '#a7f3d0',
            30, '#6ee7b7',
            55, '#fde047',
            78, '#fb923c',
            100, '#f97316',
          ],
        ])
  }
  if (map.getLayer('roads-casing')) {
    map.setPaintProperty('roads-casing', 'line-color', dark ? '#0a0a0c' : '#cbd5e1')
  }
  if (map.getLayer('roads-main')) {
    map.setPaintProperty('roads-main', 'line-color', dark
      ? ['match', ['get', 'cls'], ['trunk', 'primary', 'secondary'], '#2b2b30', '#1e1e22']
      : ['match', ['get', 'cls'], ['trunk', 'primary', 'secondary'], '#ffffff', '#f8fafc'])
  }
  if (map.getLayer('weidu-mask-fill')) {
    map.setPaintProperty('weidu-mask-fill', 'fill-color', dark ? '#070709' : '#e2e8f0')
  }
  if (map.getLayer('weidu-boundary-line')) {
    map.setPaintProperty('weidu-boundary-line', 'line-color', dark ? '#71717a' : '#334155')
  }
  if (map.getLayer('road-labels')) {
    map.setPaintProperty('road-labels', 'text-color', dark ? '#a1a1aa' : '#475569')
    map.setPaintProperty('road-labels', 'text-halo-color', dark ? '#0c0c0e' : '#ffffff')
  }
  if (map.getLayer('water-labels')) {
    map.setPaintProperty('water-labels', 'text-color', dark ? '#10e8a0' : '#0369a1')
    map.setPaintProperty('water-labels', 'text-halo-color', dark ? '#0c0c0e' : '#f0f9ff')
  }
  if (map.getLayer('city-buildings-3d')) {
    map.setPaintProperty('city-buildings-3d', 'fill-extrusion-color', dark
      ? [
          'interpolate', ['linear'], ['coalesce', ['get', 'h'], 10],
          4, '#1a1a1e',
          16, '#232328',
          30, '#2c2c33',
          56, '#383842',
        ]
      : [
          'interpolate', ['linear'], ['coalesce', ['get', 'h'], 10],
          4, '#d7dee7',
          16, '#e2e8f0',
          30, '#ebeff5',
          56, '#f4f7fb',
        ])
  }
  if (map.getLayer('hero-landmarks-3d')) {
    map.setPaintProperty('hero-landmarks-3d', 'fill-extrusion-color', dark
      ? [
          'interpolate', ['linear'], ['coalesce', ['get', 'height'], 18],
          6, '#26262c',
          24, '#32323a',
          48, '#40404a',
        ]
      : [
          'interpolate', ['linear'], ['coalesce', ['get', 'height'], 18],
          6, '#cdd6e2',
          24, '#dde4ee',
          48, '#edf2f7',
        ])
  }
  if (map.getLayer('stations-point-dot')) {
    map.setPaintProperty('stations-point-dot', 'circle-color', [
      'case',
      ['get', 'isSelected'], '#f59e0b',
      dark ? '#d91b6b' : ['coalesce', ['get', 'color'], '#2563eb'],
    ])
  }
  sync3DVisualConfig()
}

watch(
  () => props.darkMode,
  () => {
    apply3DThemePalette()
  },
)

watch(
  [siteBuffer3D, siteReliefLinesGeoJSON, demandHexOverlayGeoJSON, monitoringVoronoiGeoJSON, () => props.selectedGridId],
  () => {
    syncDynamicSources()
  },
)

function setLayerGroupVisibility(layerIds, visible) {
  if (!map) return
  const value = visible ? 'visible' : 'none'
  for (const id of layerIds) {
    if (map.getLayer(id)) {
      map.setLayoutProperty(id, 'visibility', value)
    }
  }
}

function sync3DVisualConfig() {
  if (!map || !ready.value) return
  const cfg = merge3DConfig(props.map3dConfig)
  const ml = cfg.modelLayers
  const dark = Boolean(props.darkMode)

  // 1. 为全城建筑打上所属六边形 gridId（仅在建筑数据和六边形网格就绪或网格变更时执行一次）
  if (placementGeometry.value?.buildings && props.hexGridGeojson?.features?.length) {
    const firstFeat = props.hexGridGeojson.features[0]?.properties || {}
    const tagKey = `${props.hexGridGeojson.features.length}_${firstFeat.sideLengthM || ''}`
    if (lastTaggedBuildingsKey !== tagKey) {
      const tagged = tagBuildingsWithHexGridId(placementGeometry.value.buildings, props.hexGridGeojson)
      updateGeoJSONSource('buildings', tagged)
      lastTaggedBuildingsKey = tagKey
    }
  }

  // 2. 同步 08_魏都区3D城市建模 全套建模文件图层开关
  setLayerGroupVisibility(['city-buildings-3d'], Boolean(ml.buildings))
  setLayerGroupVisibility(['hero-landmarks-3d'], Boolean(ml.landmarks))
  setLayerGroupVisibility(['roads-casing', 'roads-main', 'rail-line'], Boolean(ml.roads))
  setLayerGroupVisibility(['road-labels'], Boolean(ml.roadLabels))
  setLayerGroupVisibility(['water-fill', 'water-line', 'water-labels'], Boolean(ml.water))
  setLayerGroupVisibility(['landuse-fill'], Boolean(ml.landuse))
  setLayerGroupVisibility(['weidu-mask-fill', 'weidu-boundary-glow', 'weidu-boundary-line'], Boolean(ml.maskBoundary))
  setLayerGroupVisibility(
    ['stations-structures-3d', 'stations-vehicles-3d', 'stations-pulse-3d', 'station-bay-numbers', 'stations-point-halo', 'stations-point-dot'],
    Boolean(ml.stations3D),
  )
  syncFloatingStationMarkers()

  // 3. 更新全城 3D 建筑外观（建模分区 fz / 需求融色 / 素雅白模 / 自定义色 + 楼高倍率 + 透明度）
  if (map.getLayer('city-buildings-3d')) {
    const heightFactor = Math.max(0.4, Math.min(2.6, Number(cfg.buildingHeightFactor) || 1.0))
    const opacity = Math.max(0.2, Math.min(1, Number(cfg.buildingOpacity) || 0.92))
    map.setPaintProperty('city-buildings-3d', 'fill-extrusion-height', [
      '*',
      ['coalesce', ['get', 'h'], 10],
      heightFactor,
    ])
    map.setPaintProperty('city-buildings-3d', 'fill-extrusion-opacity', opacity)
    const colorExpr = buildMapLibreBuildingColorExpression(
      props.hexGridGeojson,
      cfg.buildingColorMode,
      cfg.buildingCustomColor,
      { darkMode: dark, highlightedZoneId: cfg.highlightedZoneId },
    )
    map.setPaintProperty('city-buildings-3d', 'fill-extrusion-color', colorExpr)
  }

  // 4. 更新 14 座魏都区特色分层地标外观（支持建模原色 / 随主题银灰）
  if (map.getLayer('hero-landmarks-3d')) {
    const heightFactor = Math.max(0.4, Math.min(2.6, Number(cfg.buildingHeightFactor) || 1.0))
    map.setPaintProperty('hero-landmarks-3d', 'fill-extrusion-height', [
      '*',
      ['coalesce', ['get', 'height'], 18],
      heightFactor,
    ])
    map.setPaintProperty('hero-landmarks-3d', 'fill-extrusion-base', [
      '*',
      ['coalesce', ['get', 'base'], 0],
      heightFactor,
    ])
    if (cfg.landmarkOriginalColor) {
      map.setPaintProperty('hero-landmarks-3d', 'fill-extrusion-color', [
        'coalesce', ['get', 'color'], dark ? '#383d4a' : '#dde4ee',
      ])
    } else {
      map.setPaintProperty(
        'hero-landmarks-3d',
        'fill-extrusion-color',
        dark
          ? ['interpolate', ['linear'], ['coalesce', ['get', 'height'], 18], 6, '#26262c', 24, '#32323a', 48, '#40404a']
          : ['interpolate', ['linear'], ['coalesce', ['get', 'height'], 18], 6, '#cdd6e2', 24, '#dde4ee', 48, '#edf2f7'],
      )
    }
  }

  // 5. 更新日照光照方向
  const azimuth = Math.max(0, Math.min(360, Number(cfg.sunAzimuth) || 195))
  if (typeof map.setLight === 'function') {
    map.setLight({
      anchor: 'viewport',
      color: dark ? '#dce8ff' : '#fffdf7',
      intensity: dark ? 0.5 : 0.48,
      position: [1.35, azimuth, 38],
    })
  }

  // 6. 更新需求分析地面功能区饼盘、点击单饼盘高亮与点击功能区色标全城高亮
  const sectorsData = demandZoneSectorsOverlay.value.sectors
  const haloData = demandZoneSectorsOverlay.value.selectedHalo
  const showSectors = props.activeTab === 'demand'
    && Boolean(cfg.groundSectorsVisible)
    && Boolean(sectorsData?.features?.length)

  updateGeoJSONSource('demand_zone_sectors', sectorsData)
  updateGeoJSONSource('demand_zone_selected_halo', haloData)

  const baseOpacity = Math.max(0.12, Math.min(0.65, Number(cfg.groundSectorsOpacity) || 0.28))
  const hasZoneFocus = Boolean(cfg.highlightedZoneId)

  setLayerGroupVisibility(
    [
      'demand-zone-sectors-fill',
      'demand-zone-sectors-selected-fill',
      'demand-zone-sectors-outline',
      'demand-zone-sectors-selected-glow',
      'demand-zone-sectors-selected-halo',
    ],
    showSectors,
  )

  if (showSectors && map.getLayer('demand-zone-sectors-fill')) {
    map.setPaintProperty(
      'demand-zone-sectors-fill',
      'fill-opacity',
      hasZoneFocus
        ? [
            'case',
            ['==', ['get', 'isZoneHit'], true], Math.min(0.88, baseOpacity + 0.52),
            0.08,
          ]
        : baseOpacity,
    )
  }
  if (showSectors && map.getLayer('demand-zone-sectors-selected-fill')) {
    map.setPaintProperty(
      'demand-zone-sectors-selected-fill',
      'fill-opacity',
      hasZoneFocus
        ? [
            'case',
            ['==', ['get', 'isZoneHit'], true], 0.9,
            0.22,
          ]
        : Math.min(0.84, baseOpacity + 0.44),
    )
  }
  if (showSectors && map.getLayer('demand-zone-sectors-outline')) {
    map.setPaintProperty(
      'demand-zone-sectors-outline',
      'line-color',
      dark ? 'rgba(15, 23, 42, 0.52)' : 'rgba(255, 255, 255, 0.82)',
    )
  }
  if (map.getLayer('demand-hex-fill')) {
    map.setPaintProperty('demand-hex-fill', 'fill-opacity', showSectors ? 0.05 : 0.26)
  }
}

function jumpToFrom2DMiniMap({ lng, lat } = {}) {
  if (!Number.isFinite(lng) || !Number.isFinite(lat)) return
  if (!map || !ready.value) {
    pendingCameraTarget = { lng, lat, zoom: 15.8, pitch: 56, bearing: -14 }
    if (!initialized) ensureMapInitialized({ lng, lat, zoom: 15.8 })
    return
  }
  const cur = map.getCenter()
  const approxMeters = Math.hypot((lng - cur.lng) * 92000, (lat - cur.lat) * 111320)
  const targetZoom = Math.max(15.2, Math.min(16.8, map.getZoom() < 14.2 ? 15.8 : map.getZoom()))
  const targetPitch = Math.max(46, map.getPitch())

  // 参考谷歌地图 2D→3D 跳转：近距离平滑滑行，跨街区采用先拉升再俯冲落地的抛物线 flyTo
  if (approxMeters < 650) {
    map.easeTo({
      center: [lng, lat],
      zoom: targetZoom,
      pitch: targetPitch,
      duration: 650,
      essential: true,
    })
    return
  }

  map.flyTo({
    center: [lng, lat],
    zoom: targetZoom,
    pitch: targetPitch,
    curve: 1.42,
    speed: 1.28,
    minZoom: 12.6,
    essential: true,
  })
}

function setPitch(pitchVal) {
  if (!map) return
  const safe = Math.max(20, Math.min(75, Number(pitchVal) || 56))
  map.setPitch(safe)
}

function applyCameraPreset(preset) {
  if (!map) return
  if (preset === 'overview') {
    map.easeTo({
      center: WEIDU_CENTER_WGS84,
      zoom: 12.6,
      pitch: 50,
      bearing: -16,
      duration: 600,
    })
    return
  }
  if (preset === 'north') {
    map.easeTo({ bearing: 0, duration: 450 })
    return
  }
  map.easeTo({
    zoom: 15.6,
    pitch: 58,
    bearing: -16,
    duration: 600,
  })
}

watch(
  [() => props.map3dConfig, () => props.hexGridGeojson, demandZoneSectorsOverlay, () => props.activeTab, placementGeometry],
  () => {
    sync3DVisualConfig()
  },
  { deep: true },
)

watch(liveStations3D, syncChargingSources)
watch([() => props.activeHour, () => props.dayType, () => props.selectedStationId, stationPlacements, proposedStationTarget], syncFloatingStationMarkers)
watch(stationPlacements, placement => {
  updateGeoJSONSource('indoor_building_hits', placement?.indoorHits)
})
watch([cutawayStationId, stationPlacements], syncCutaway)
watch([selectedItemId, focusedDetail], highlightSelectedBay)
watch(() => props.activeTab, closeStationDetail)
watch(() => props.demandGridOrigin, syncGridOriginMarker)


onBeforeUnmount(() => {
  stopPulseLoop()
  if (cameraEmitRafId !== null) {
    window.cancelAnimationFrame(cameraEmitRafId)
    cameraEmitRafId = null
  }
  clearFloatingStationMarkers()
  gridOriginMarker?.remove()
  gridOriginMarker = null
  if (map) {
    map.remove()
    map = null
  }
  initialized = false
  ready.value = false
})

function focusStationFrom2D(station) {
  if (!station) return
  const id = String(station.id ?? station.stationId ?? '')
  const lng = Number(station.lng ?? station.coordinates?.[0])
  const lat = Number(station.lat ?? station.coordinates?.[1])
  if (Number.isFinite(lng) && Number.isFinite(lat)) {
    jumpToFrom2DMiniMap({ lng, lat })
  }
  if (id && stationPointsById.value.has(id)) {
    focusedDetail.value = { stationId: id, page: 0 }
    selectedItemId.value = ''
  }
}

defineExpose({
  enterFrom2DCamera,
  easeToFlatForExit,
  getCameraState,
  flyToLocation,
  jumpToFrom2DMiniMap,
  focusStationFrom2D,
  setPitch,
  applyCameraPreset,
  resetNorth,
  resetDistrict,
  zoomIn,
  zoomOut,
  resize,
})
</script>

<template>
  <div
    class="weidu-3d-stage"
    :class="{ 'is-active': props.active, 'is-inspecting-station': focusedStation }"
    :aria-hidden="!props.active"
  >
    <div ref="containerRef" class="weidu-3d-canvas"></div>

    <!-- 首次加载 37,071 栋浅灰 3D 城市资产时的轻量状态提示 -->
    <div v-if="props.active && loading" class="city3d-loading-pill" role="status">
      <span class="city3d-spinner" aria-hidden="true"></span>
      <span>{{ props.darkMode ? '正在切换至魏都区暗夜 3D 实景模型…' : '正在切换至魏都区浅灰 3D 实景模型…' }}</span>
    </div>

    <!-- 顶部居中轻量实时在充车辆态势徽标（不遮挡已有左右浮岛，支持一键近景飞览在充站） -->
    <div v-if="props.active && ready" class="city3d-live-badge" aria-label="3D 充电情景概况">
      <span class="live-dot" aria-hidden="true"></span>
      <span>去重 {{ liveStations3D.summary.insidePhysicalCount || liveStations3D.summary.physicalStationCount }} 实体站 · 情景 {{ liveStations3D.summary.hourLabel }}</span>
      <strong>{{ liveStations3D.summary.totalChargingVehicles }} 辆在充</strong>
      <span v-if="liveStations3D.summary.totalQueueVehicles > 0" class="live-queue">
        排队 {{ liveStations3D.summary.totalQueueVehicles }} 辆
      </span>
      <button
        type="button"
        class="live-closeup-btn"
        title="近景查看车位、车辆与情景电量"
        @click="focusNearestActiveStation"
      >
        近景看站
      </button>
    </div>

    <div
      v-if="props.active && visibleStation"
      class="city3d-hover-card"
      :class="{ 'is-inspecting': focusedStation, 'is-dark': props.darkMode }"
    >
      <div class="hc-head">
        <span class="hc-dot" :style="{ backgroundColor: visibleStation.color }" aria-hidden="true"></span>
        <strong class="hc-name">{{ visibleStation.name }}</strong>
        <span class="hc-tag">{{ visibleStation.statusLabel }}</span>
        <span v-if="visibleStation.placementType === 'underground_or_indoor'" class="hc-tag is-indoor">
          {{ cutawayStationId === visibleStation.stationId ? '室内剖视' : '地库 / 室内' }}
        </span>
        <button v-if="focusedStation" type="button" class="hc-action hc-close" aria-label="关闭站点近景" @click="closeStationDetail">×</button>
      </div>
      <div class="hc-metrics">
        <span>在充 <strong>{{ visibleStation.occupiedGuns }} / {{ visibleStation.totalGuns }}</strong></span>
        <span>情景负荷 <strong>{{ Math.round(visibleStation.loadPct) }}%</strong></span>
        <span v-if="visibleStation.queueVehicles > 0" class="is-warn">排队 <strong>{{ visibleStation.queueVehicles }} 辆</strong></span>
      </div>
      <div v-if="visibleStation.placementType === 'underground_or_indoor'" class="hc-submeta">
        <span>{{ visibleStation.hostBuildingName }}</span>
        <span v-if="cutawayStationId === visibleStation.stationId">室内车位示意</span>
      </div>
      <div v-if="focusedStation" class="hc-controls">
        <span v-if="focusedBayCount">车位 {{ focusedFirstBay }}–{{ focusedLastBay }} / {{ focusedStation.totalGuns }}</span>
        <span v-else-if="focusedStation.totalGuns === 0">待补枪位资料</span>
        <span v-else>现场位置待核实</span>
        <button v-if="focusedFirstBay > 1" type="button" class="hc-action" @click="changeBayPage(-1)">上一组</button>
        <button v-if="focusedBayCount && focusedLastBay < focusedStation.totalGuns" type="button" class="hc-action" @click="changeBayPage(1)">下一组</button>
        <button type="button" class="hc-action" @click="setStationTopView">正俯视</button>
        <button
          v-if="cutawayStationId === focusedStation.stationId && focusedStation.hasHost"
          type="button"
          class="hc-action"
          @click="closeStationDetail"
        >还原建筑</button>
      </div>
      <div v-if="selectedItem" class="hc-vehicle" role="status">
        <div class="hc-vehicle-head">
          <strong>{{ selectedItem.bayNumber ? String(selectedItem.bayNumber).padStart(2, '0') + ' 号车位' : '候充车辆 ' + selectedItem.queueNumber }}</strong>
          <span class="hc-tag" :class="'is-' + selectedItem.bayState">{{ bayBoardLabels[selectedItem.bayState] }}</span>
          <span class="hc-sim-label">情景模拟 · {{ liveStations3D.summary.hourLabel }}</span>
        </div>
        <div class="hc-metrics">
          <span v-if="selectedItem.bayNumber">{{ selectedItem.gunType || '枪型待补' }} · {{ selectedItem.ratedPowerKw ? selectedItem.ratedPowerKw + ' kW 额定' : '额定功率待补' }}</span>
          <span v-if="selectedItem.socPercent != null">电量 <strong>{{ selectedItem.socPercent }}%</strong></span>
          <span v-if="selectedItem.waitMinutes != null">本站预计等待 <strong>{{ selectedItem.waitMinutes }} 分钟</strong></span>
        </div>
        <progress v-if="selectedItem.socPercent != null" :value="selectedItem.socPercent" max="100" aria-label="情景车辆电量"></progress>
      </div>
      <span v-else-if="focusedBayCount" class="hc-submeta">点击车身或车位查看充电状态</span>
      <div v-if="focusedBayCount" class="hc-power-key" aria-label="车位色带表示额定功率">
        <span>功率色带（kW）</span>
        <span v-for="[upper, color] in STATION_3D_POWER_BANDS" :key="color">
          <i :style="{ backgroundColor: color }"></i>{{ Number.isFinite(upper) ? '≤' + upper : '>250' }}
        </span>
      </div>
    </div>
  </div>
</template>

<style scoped>
:global(.city-grid-origin-marker) {
  width: 24px;
  height: 24px;
  border: 3px solid #6d28d9;
  border-radius: 50%;
  background: rgba(167, 139, 250, 0.36);
  pointer-events: none;
}
.weidu-3d-stage {
  position: absolute;
  inset: 0;
  z-index: 4;
  opacity: 0;
  pointer-events: none;
  transition: opacity 320ms ease;
  background: #f1f4f8;
}

.weidu-3d-stage.is-active {
  opacity: 1;
  pointer-events: auto;
}

.weidu-3d-stage.is-inspecting-station :deep(.city3d-station-pill) {
  visibility: hidden;
}

.weidu-3d-canvas {
  width: 100%;
  height: 100%;
}

.city3d-loading-pill {
  position: absolute;
  top: 118px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 12;
  padding: 7px 14px;
  border-radius: 999px;
  border: 1px solid rgba(15, 23, 42, 0.085);
  background: rgba(252, 253, 255, 0.88);
  backdrop-filter: blur(18px);
  box-shadow: 0 8px 24px rgba(15, 23, 42, 0.12);
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 11.5px;
  font-weight: 600;
  color: #1e293b;
}

.city3d-spinner {
  width: 13px;
  height: 13px;
  border-radius: 50%;
  border: 2px solid rgba(37, 99, 235, 0.22);
  border-top-color: #2563eb;
  animation: city3dSpin 0.72s linear infinite;
}

@keyframes city3dSpin {
  to { transform: rotate(360deg); }
}

.city3d-live-badge {
  position: absolute;
  top: 116px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 10;
  padding: 4px 11px;
  border-radius: 999px;
  border: 1px solid rgba(15, 23, 42, 0.085);
  background: rgba(252, 253, 255, 0.84);
  backdrop-filter: blur(16px);
  box-shadow: 0 4px 14px rgba(15, 23, 42, 0.08);
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font-size: 10.6px;
  color: #475569;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
  pointer-events: auto;
}

.live-closeup-btn {
  height: 20px;
  padding: 0 8px;
  border-radius: 999px;
  border: 1px solid rgba(37, 99, 235, 0.28);
  background: rgba(37, 99, 235, 0.1);
  color: #1d4ed8;
  font-size: 10px;
  font-weight: 700;
  cursor: pointer;
  transition: background-color 140ms ease, border-color 140ms ease;
}

.live-closeup-btn:hover {
  background: rgba(37, 99, 235, 0.2);
  border-color: rgba(37, 99, 235, 0.5);
}

:deep(.city3d-station-pill) {
  appearance: none;
  padding: 3px 7px 4px;
  border-radius: 9px;
  border: 1px solid rgba(15, 23, 42, 0.12);
  background: rgba(255, 255, 255, 0.9);
  backdrop-filter: blur(12px);
  box-shadow: 0 4px 12px rgba(15, 23, 42, 0.14);
  display: flex;
  flex-direction: column;
  gap: 2.5px;
  cursor: pointer;
  font-family: var(--font-sans, sans-serif);
  font-variant-numeric: tabular-nums;
  transition: transform 140ms ease, box-shadow 140ms ease, border-color 140ms ease;
}

:deep(.city3d-station-pill:hover),
:deep(.city3d-station-pill.is-selected) {
  transform: translateY(-1px) scale(1.04);
  border-color: rgba(37, 99, 235, 0.5);
  box-shadow: 0 6px 16px rgba(37, 99, 235, 0.2);
}

:deep(.city3d-station-pill.is-proposed) {
  border-color: rgba(37, 99, 235, 0.65);
  background: rgba(239, 246, 255, 0.96);
}

:deep(.city3d-station-pill .csp-row) {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  white-space: nowrap;
  line-height: 1.1;
}

:deep(.city3d-station-pill .csp-dot) {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  flex-shrink: 0;
}

:deep(.city3d-station-pill .csp-val) {
  font-size: 10.5px;
  font-weight: 700;
  color: #0f172a;
}

:deep(.city3d-station-pill .csp-pct) {
  font-size: 9.8px;
  font-weight: 600;
  color: #475569;
}

:deep(.city3d-station-pill .csp-tag) {
  padding: 0 4px;
  border-radius: 4px;
  background: rgba(15, 23, 42, 0.07);
  font-size: 9px;
  font-weight: 700;
  color: #334155;
}

:deep(.city3d-station-pill .csp-tag.is-blue) {
  background: rgba(37, 99, 235, 0.14);
  color: #1d4ed8;
}

:deep(.city3d-station-pill .csp-tag.is-warn) {
  background: rgba(245, 158, 11, 0.18);
  color: #b45309;
}

:deep(.city3d-station-pill .csp-bar-track) {
  width: 100%;
  min-width: 54px;
  height: 3px;
  border-radius: 999px;
  background: rgba(15, 23, 42, 0.1);
  overflow: hidden;
}

:deep(.city3d-station-pill .csp-bar-fill) {
  height: 100%;
  border-radius: 999px;
}

.city3d-live-badge strong {
  color: #059669;
  font-weight: 700;
}

.live-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #10b981;
  box-shadow: 0 0 0 3px rgba(16, 185, 129, 0.22);
}

.live-queue {
  padding: 1px 6px;
  border-radius: 999px;
  background: rgba(245, 158, 11, 0.14);
  color: #b45309;
  font-weight: 600;
}

.city3d-hover-card {
  position: absolute;
  top: 148px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 14;
  padding: 9px 13px;
  border-radius: 12px;
  border: 1px solid rgba(15, 23, 42, 0.1);
  background: rgba(252, 253, 255, 0.9);
  backdrop-filter: blur(20px);
  box-shadow: 0 10px 26px rgba(15, 23, 42, 0.12);
  display: flex;
  flex-direction: column;
  gap: 5px;
  pointer-events: none;
}

.hc-head {
  display: flex;
  align-items: center;
  gap: 6px;
}

.hc-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  flex-shrink: 0;
}

.hc-name {
  font-size: 12px;
  font-weight: 700;
  color: #0f172a;
}

.hc-tag {
  padding: 1px 6px;
  border-radius: 999px;
  background: rgba(15, 23, 42, 0.06);
  font-size: 10px;
  font-weight: 600;
  color: #475569;
}

.hc-tag.is-indoor {
  background: rgba(37, 99, 235, 0.1);
  color: #1d4ed8;
}

.hc-submeta {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  padding-top: 4px;
  border-top: 1px solid rgba(15, 23, 42, 0.06);
  font-size: 10px;
  color: #64748b;
}

.hc-metrics {
  display: flex;
  align-items: center;
  gap: 12px;
  font-size: 11px;
  color: #475569;
  font-variant-numeric: tabular-nums;
}

.hc-metrics strong {
  color: #0f172a;
  font-weight: 700;
}

.hc-metrics .is-warn strong {
  color: #dc2626;
}

.city3d-hover-card.is-inspecting {
  pointer-events: auto;
  min-width: 280px;
  max-width: min(460px, calc(100% - 48px));
}

.hc-close { margin-left: auto; }
.hc-controls, .hc-vehicle-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 5px 8px;
  font-size: 11px;
  color: #475569;
}
.hc-controls { border-top: 1px solid #e1e9f0; padding-top: 5px; }
.hc-action {
  border: 1px solid #d7e1eb;
  border-radius: 6px;
  padding: 2px 6px;
  background: white;
  color: #244b72;
  font: inherit;
  cursor: pointer;
}
.hc-action:hover, .hc-action:focus-visible { border-color: #4288bd; }
.hc-vehicle {
  display: grid;
  gap: 5px;
  border-radius: 8px;
  background: #edf4f8;
  padding: 6px 8px;
}
.hc-vehicle-head strong { color: #132840; }
.hc-vehicle progress { width: 100%; max-height: 6px; accent-color: #0c9672; }
.hc-tag.is-charging { background: #d1fae5; color: #087657; }
.hc-tag.is-queue { background: #fef3c7; color: #92400e; }
.hc-sim-label { margin-left: auto; color: #567088; font-size: 10px; }
.hc-power-key {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px 8px;
  color: #526578;
  font-size: 10px;
}
.hc-power-key i { display: inline-block; width: 8px; height: 3px; margin-right: 3px; vertical-align: middle; }
.city3d-hover-card.is-dark { background: rgba(31, 37, 43, 0.96); border-color: #405063; }
.is-dark .hc-name, .is-dark .hc-metrics strong, .is-dark .hc-vehicle-head strong { color: #edf6ff; }
.is-dark .hc-metrics, .is-dark .hc-submeta, .is-dark .hc-controls, .is-dark .hc-sim-label, .is-dark .hc-power-key { color: #b7c5d3; }
.is-dark .hc-tag { background: #374556; color: #dce7f4; }
.is-dark .hc-controls { border-color: #425063; }
.is-dark .hc-action, .is-dark .hc-vehicle { background: #2a3743; color: #dce7f4; border-color: #526578; }
</style>
