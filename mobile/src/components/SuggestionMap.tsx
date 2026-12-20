import { useEffect, useRef, useState } from 'react'
import { MapPin, Scan, Undo2 } from 'lucide-react'
import { loadAMap } from '@/lib/amap'
import { distanceM } from '@/lib/suggestionGeometry'
import type { Place, Suggestion } from '@/lib/siteSuggestions'

export type SearchPlaces = (term: string, area?: Place) => Promise<Place[]>
type Props = {
  selected: Place | null
  nearby: Suggestion[]
  references: Place[]
  onSelect: (point: Place) => void
  onSearchReady: (search: SearchPlaces | null) => void
}

function readPoint(pos: any) {
  return { lng: pos.getLng(), lat: pos.getLat() }
}

export function SuggestionMap({ selected, nearby, references, onSelect, onSearchReady }: Props) {
  const container = useRef<HTMLDivElement>(null)
  const map = useRef<any>(null)
  const api = useRef<any>(null)
  const [status, setStatus] = useState('loading')
  const [retry, setRetry] = useState(0)
  const [drawing, setDrawing] = useState(false)
  const [gesture, setGesture] = useState<{ x: number; y: number; size: number } | null>(null)
  const start = useRef<{ x: number; y: number; id: number } | null>(null)
  const select = useRef(onSelect)
  select.current = onSelect

  useEffect(() => {
    let disposed = false
    setStatus('loading')
    const timer = window.setTimeout(() => { if (!disposed && !map.current) setStatus('error') }, 10000)
    loadAMap().then(AMap => {
      if (disposed || !container.current) return
      api.current = AMap
      const instance = new AMap.Map(container.current, {
        zoom: 14, center: [113.833, 34.027], viewMode: '2D', rotateEnable: false, pitchEnable: false,
      })
      map.current = instance
      setStatus('ready')
      instance.on('click', (event: any) => {
        if (!disposed) select.current({ name: '地图选点', ...readPoint(event.lnglat), radius: 0 })
      })
      AMap.plugin('AMap.PlaceSearch', () => {
        if (disposed) return
        const search: SearchPlaces = (term, area) => new Promise(resolve => {
          if (disposed) return resolve([])
          const engine = new AMap.PlaceSearch({ city: '许昌', citylimit: true, pageSize: 15, extensions: 'base' })
          const finish = (state: string, result: any) => {
            if (disposed || state !== 'complete') return resolve([])
            const list: Place[] = []
            for (const poi of result?.poiList?.pois || []) {
              if (!poi.location || !poi.name) continue
              const place = { name: String(poi.name).slice(0, 80), ...readPoint(poi.location), radius: 0 }
              if (!area || distanceM(area, place) <= area.radius) list.push(place)
            }
            resolve(list)
          }
          if (area) engine.searchNearBy(term, [area.lng, area.lat], area.radius, finish)
          else engine.search(term, finish)
        })
        onSearchReady(search)
      })
    }).catch(() => { if (!disposed) setStatus('error') })
    return () => {
      disposed = true
      window.clearTimeout(timer)
      onSearchReady(null)
      map.current?.destroy()
      map.current = null
    }
  }, [retry, onSearchReady])

  useEffect(() => {
    const instance = map.current
    if (!instance || !selected || status !== 'ready') return
    instance.setZoomAndCenter(selected.radius > 600 ? 13 : selected.radius > 250 ? 14 : 16,
      [selected.lng, selected.lat], true)
  }, [status, selected?.lng, selected?.lat, selected?.radius])

  useEffect(() => {
    const instance = map.current
    const AMap = api.current
    if (!instance || status !== 'ready') return
    const overlays: any[] = []
    function add(place: Place, color: string, zIndex: number) {
      const options = {
        center: [place.lng, place.lat], fillColor: color, strokeColor: color, zIndex, bubble: true,
        strokeWeight: 2, fillOpacity: place.radius ? 0.14 : 0.92,
      }
      overlays.push(place.radius ? new AMap.Circle({ ...options, radius: place.radius }) :
        new AMap.CircleMarker({ ...options, radius: zIndex === 90 ? 8 : 5, strokeColor: '#fff' }))
    }
    for (const place of nearby) add(place, '#64748b', 20)
    if (selected) add(selected, '#1765de', 60)
    for (const point of references) add(point, '#008766', 90)
    if (overlays.length) instance.add(overlays)
    return () => { if (map.current === instance && overlays.length) instance.remove(overlays) }
  }, [nearby, references, selected, status])

  function offset(event: React.PointerEvent<HTMLDivElement>) {
    const rect = event.currentTarget.getBoundingClientRect()
    return { x: event.clientX - rect.left, y: event.clientY - rect.top }
  }

  function finishCircle(event: React.PointerEvent<HTMLDivElement>) {
    const center = start.current
    if (!center || center.id !== event.pointerId || !map.current) return
    const end = offset(event)
    const toPosition = (p: { x: number; y: number }) =>
      readPoint(map.current.containerToLngLat(new api.current.Pixel(p.x, p.y)))
    const point = toPosition(center)
    const distance = distanceM(point, toPosition(end))
    const radius = distance < 10 ? 300 : Math.max(100, Math.min(1000, Math.round(distance / 10) * 10))
    start.current = null
    setGesture(null)
    setDrawing(false)
    onSelect({ ...point, name: '地图圈选', radius })
  }

  return (
    <div className="wish-map">
      <div className="absolute inset-0 z-0" ref={container} />
      {status === 'ready' ? (
        <>
          {drawing && <div className="absolute inset-0 z-10 touch-none" aria-label="从圆心拖到范围边缘"
            onPointerDown={event => {
              if (!event.isPrimary) return
              event.currentTarget.setPointerCapture(event.pointerId)
              start.current = { ...offset(event), id: event.pointerId }
            }}
            onPointerMove={event => {
              const p = start.current
              if (!p || p.id !== event.pointerId) return
              const q = offset(event)
              setGesture({ x: p.x, y: p.y, size: Math.hypot(p.x - q.x, p.y - q.y) })
            }}
            onPointerCancel={() => { start.current = null; setGesture(null) }}
            onPointerUp={finishCircle}>
            {gesture && <div className="absolute rounded-full border-2 border-blue-600 bg-blue-500/15"
              style={{ left: gesture.x - gesture.size, top: gesture.y - gesture.size, width: 2 * gesture.size, height: 2 * gesture.size }} />}
          </div>}
          <button type="button" className="wish-draw" aria-pressed={drawing} onClick={() => setDrawing(value => !value)}>
            {drawing ? <Undo2 size={16} /> : <Scan size={16} />}{drawing ? '取消圈画' : '圈画范围'}
          </button>
          <span className="wish-hint">{drawing ? '从圆心向外拖动' : '轻点选址 · 绿色为共同位置'}</span>
        </>
      ) : <div className="absolute inset-0 grid place-content-center justify-items-center gap-2 text-sm">
        <MapPin size={22} />
        {status === 'error' ? <button onClick={() => setRetry(n => n + 1)}>地图暂不可用 · 重试</button> : '加载地图…'}
      </div>}
    </div>
  )
}
