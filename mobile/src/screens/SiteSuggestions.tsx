import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ChevronRight, LocateFixed, RefreshCw, Search, X } from 'lucide-react'
import { SuggestionMap, type SearchPlaces } from '@/components/SuggestionMap'
import { useChargeLinkLive } from '@/data/appState'
import { WEIDU_STATIONS } from '@/data/stations'
import { inspectArea, uniqueReferences } from '@/lib/suggestionGeometry'
import { requestSuggestions, suggestionEndpoint, type Feed, type Place } from '@/lib/siteSuggestions'

const EMPTY: Feed = { items: [], references: [], point_distance_m: 60 }
const draftKey = 'chargelink.site.draft.v1'

function loadDraft(): Place | null {
  try {
    const draft = JSON.parse(localStorage.getItem(draftKey) || 'null')
    if (draft && typeof draft.name === 'string' && Number.isFinite(draft.lng) &&
        Number.isFinite(draft.lat) && Number.isFinite(draft.radius)) return draft
  } catch {
    // 本机存储不可读时仍可查看共享建议。
  }
  return null
}

function describe(p: Place) {
  return (p.radius ? '半径 ' + p.radius + ' 米' : '选点') + ' · ' + p.lng.toFixed(5) + ', ' + p.lat.toFixed(5)
}

export function SiteSuggestions() {
  const { bridge } = useChargeLinkLive()
  const endpoint = suggestionEndpoint(bridge.baseUrl)
  const [feed, setFeed] = useState<Feed>(EMPTY)
  const [selected, setSelected] = useState<Place | null>(loadDraft)
  const [filter, setFilter] = useState<'all' | 'other' | 'common'>('all')
  const [query, setQuery] = useState('')
  const [places, setPlaces] = useState<Place[]>([])
  const [inside, setInside] = useState<Place[]>([])
  const [search, setSearch] = useState<SearchPlaces | null>(null)
  const onReady = useCallback((fn: SearchPlaces | null) => setSearch(() => fn), [])
  const [saving, setSaving] = useState(false)
  const [connection, setConnection] = useState('同步中')
  const [message, setMessage] = useState(() => selected ? '已恢复本机草稿，尚未提交' : '')
  const active = useRef<AbortController | null>(null)
  const top = useRef<HTMLDivElement>(null)

  const update = useCallback(async (place?: Place) => {
    if (active.current) {
      if (!place) return
      active.current.abort()
    }
    const ctrl = new AbortController()
    active.current = ctrl
    const timeout = window.setTimeout(() => ctrl.abort(), 7000)
    if (place) setSaving(true)
    try {
      if (!endpoint || !navigator.onLine) throw Error('等待连接 PC')
      const next = await requestSuggestions(endpoint, bridge.pairToken, ctrl.signal, place)
      if (active.current !== ctrl) return
      setFeed(next)
      setConnection('已同步')
      if (place) {
        setMessage(next.duplicate ? '这处建议已记录，无需重复提交' : '建议已提交，可在下方查看状态')
        try { localStorage.removeItem(draftKey) } catch { /* 回执已确认 */ }
      }
    } catch (error) {
      if (active.current !== ctrl) return
      setConnection(error instanceof Error && error.constructor === Error ? error.message : '同步失败，等待重试')
      if (place) {
        try {
          localStorage.setItem(draftKey, JSON.stringify(place))
          setMessage('未确认提交，已保存一条本机草稿。联网后可重试')
        } catch {
          setMessage('提交未确认且无法保存，请保留页面后重试')
        }
      }
    } finally {
      window.clearTimeout(timeout)
      if (active.current === ctrl) {
        active.current = null
        setSaving(false)
      }
    }
  }, [endpoint, bridge.pairToken])

  useEffect(() => {
    setFeed(EMPTY)
    setSaving(false)
    const refresh = () => { if (!document.hidden) void update() }
    refresh()
    const timer = window.setInterval(refresh, 30000)
    window.addEventListener('online', refresh)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('online', refresh)
      document.removeEventListener('visibilitychange', refresh)
      active.current?.abort()
      active.current = null
    }
  }, [update])

  useEffect(() => {
    let ignore = false
    const term = query.trim()
    setPlaces([])
    if (!term) return
    const timer = window.setTimeout(async () => {
      const results = search ? await search(term).catch(() => []) : []
      if (!ignore) setPlaces(results)
    }, 300)
    return () => { ignore = true; window.clearTimeout(timer) }
  }, [query, search])

  useEffect(() => {
    let ignore = false
    setInside([])
    if (!selected?.radius || !search) return
    const timer = window.setTimeout(async () => {
      const results = await search('停车场', selected).catch(() => [])
      if (!ignore) setInside(results)
    }, 350)
    return () => { ignore = true; window.clearTimeout(timer) }
  }, [selected?.lng, selected?.lat, selected?.radius, search])

  const references = useMemo(() => uniqueReferences(feed) as (Place & { count: number })[], [feed])
  const others = useMemo(() => feed.items.filter(item => !item.mine), [feed])
  const matches = selected ? inspectArea(selected, feed.items, feed.point_distance_m) : null
  const term = query.trim().toLowerCase()
  const results = useMemo(() => {
    if (!term) return []
    const local: Place[] = WEIDU_STATIONS.map(p => ({
      name: p.name, lng: p.lngLat[0], lat: p.lngLat[1], radius: 0,
    }))
    return [...places, ...[...feed.items, ...local].filter(p => p.name.toLowerCase().includes(term))].slice(0, 10)
  }, [term, feed.items, places])

  function choose(p: Place) {
    if (saving) return
    setMessage('')
    setQuery('')
    setSelected({ name: p.name, lng: p.lng, lat: p.lat, radius: p.radius })
    top.current?.scrollIntoView({ block: 'start' })
  }

  const rows = filter === 'other' ? others : feed.items
  return (
    <section className="wish-panel" ref={top}>
      <div className="wish-search">
        <Search size={17} />
        <input aria-label="搜索建议地点" placeholder="搜许昌的街道、小区、停车场" value={query}
          onChange={e => setQuery(e.target.value)} />
        {query && <button aria-label="清空搜索" onClick={() => setQuery('')}><X size={17} /></button>}
      </div>
      {term && <div className="wish-results cl-sheet">
        {results.length ? results.map((p, i) => <button key={i} onClick={() => choose(p)}>
          <span><strong>{p.name}</strong><small>{describe(p)}</small></span><ChevronRight size={16} />
        </button>) : <p className="p-3 text-sm">暂无匹配结果，可直接在地图点选或圈画</p>}
      </div>}
      <SuggestionMap selected={selected} nearby={others} references={references} onSelect={choose} onSearchReady={onReady} />
      <div className="wish-sync">
        <span>{connection}{connection !== '已同步' && feed.items.length > 0 ? ' · 上次同步结果' : ''}</span>
        <button disabled={saving} onClick={() => void update()}><RefreshCw size={14} />刷新</button>
      </div>
      {selected && <div className="cl-sheet wish-editor">
        <div className="flex items-center gap-2">
          <LocateFixed size={18} />
          <input aria-label="建议地点名称" maxLength={80} value={selected.name} disabled={saving}
            onChange={e => { setSelected({ ...selected, name: e.target.value }); setMessage('') }} />
        </div>
        <small>{describe(selected)}</small>
        <div className="wish-tools">
          <button aria-pressed={!selected.radius} onClick={() => choose({ ...selected, radius: 0 })}>单点</button>
          <button aria-pressed={!!selected.radius} onClick={() => choose({ ...selected, radius: selected.radius || 300 })}>圈选</button>
          {selected.radius > 0 && <input aria-label="圈选半径（米）" type="range" min={100} max={1000} step={10}
            disabled={saving} value={selected.radius} onChange={e => { setSelected({ ...selected, radius: +e.target.value }); setMessage('') }} />}
        </div>
        {matches && <p className="text-sm">
          {selected.radius > 0 && '圈内建议中心 ' + matches.included.length + ' 处 · '}
          {connection === '已同步' ? '与 ' + matches.count + ' 位其他车主重叠' : '重叠结果待同步'}
        </p>}
        {!!selected.radius && matches && matches.included.length > 0 && <div className="wish-pois">
          <small>圈内已有建议 · 点击定位</small>
          {matches.included.slice(0, 6).map((p: Place, i: number) => <button key={i} onClick={() => choose(p)}>{p.name}</button>)}
        </div>}
        {inside.length > 0 && <div className="wish-pois">
          <small>圈内停车场 · 点选改为单点</small>
          {inside.slice(0, 5).map((p, i) => <button key={i} onClick={() => choose(p)}>{p.name}</button>)}
        </div>}
        <button className="ev-primary w-full" disabled={saving || !selected.name.trim()}
          onClick={() => void update({ ...selected, name: selected.name.trim() })}>{saving ? '提交中…' : '提交建站建议'}</button>
      </div>}
      {message && <p role="status" className="wish-message">{message}</p>}
      <div className="wish-tools">
        <button onClick={() => setFilter('all')} aria-pressed={filter === 'all'}>全部建议</button>
        <button onClick={() => setFilter('other')} aria-pressed={filter === 'other'}>其他车主</button>
        <button onClick={() => setFilter('common')} aria-pressed={filter === 'common'}>共同位置 {references.length}</button>
      </div>
      <div className="cl-sheet wish-results">
        {filter === 'common' ? references.map((ref, i) => <button key={i} onClick={() => choose({ ...ref, name: '共同位置' })}>
          <span><strong>{ref.name}附近</strong><small>{describe(ref)}</small></span>
          <b>{ref.count} 位 · 选址参考</b>
        </button>) : rows.map(p => <button key={p.id} onClick={() => choose(p)}>
          <span><strong>{p.name}</strong><small>{p.mine ? '我' : '其他车主'} · {p.radius ? p.radius + ' 米圈选' : '单点'} · {p.created.slice(5, 10)}</small></span>
          <b>{p.others ? '已重叠 · 另 ' + p.others + ' 位' : '已收录'}</b>
        </button>)}
        {!(filter === 'common' ? references : rows).length && <p className="p-3 text-center text-sm">
          {connection !== '已同步' ? '连接 PC 后查看共享建议' : filter === 'common' ? '暂无不同设备的重叠位置' : '暂无建议'}
        </p>}
      </div>
      <small>按设备去重。单点相距 {feed.point_distance_m} 米以内、点落入圈内或两圈相交时保留参考位置。建议不代表已批准建站。</small>
    </section>
  )
}
