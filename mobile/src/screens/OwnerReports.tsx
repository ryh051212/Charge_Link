import { useEffect, useRef, useState } from 'react'
import { AlertTriangle, Ban, Camera, ChevronRight, Lock, MapPin, MapPinPlus } from 'lucide-react'
import { CameraCaptureSlot } from '@/components/CameraCaptureSlot'
import { HomeBarOnly, NavHeader, StatusBar, useMobileRuntime } from '@/components/PhoneChrome'
import { useChargeLinkLive } from '@/data/appState'
import { WEIDU_STATIONS } from '@/data/stations'
import { SiteSuggestions } from './SiteSuggestions'
import './ownerReports.css'

const issues = [
  { title: '桩体故障', code: 'CANNOT_START', Icon: AlertTriangle },
  { title: '油车占位', code: 'ICE_OCCUPIED', Icon: Ban },
  { title: '地锁失灵', code: 'LOCK_MALFUNCTION', Icon: Lock },
]
const emptyPhotos = () => [{ url: '', kb: 0 }, { url: '', kb: 0 }]

export function Screen07Crowd({ onJump }: { onJump: (screen: string) => void }) {
  const { bridge, lockedGuns, faultDrafts, saveFaultDraft, sendFaultDraft } = useChargeLinkLive()
  const { faultReportTarget: target } = useMobileRuntime()
  const [tab, setTab] = useState<'fault' | 'site'>('fault')
  const [stationId, setStationId] = useState(target?.stationId || WEIDU_STATIONS[0].id)
  const station = WEIDU_STATIONS.find(s => s.id === stationId) ?? WEIDU_STATIONS[0]
  const [bay, setBay] = useState(target?.bay || '全站')
  const [issue, setIssue] = useState(issues.find(i => i.title === target?.issue) ?? issues[0])
  const [note, setNote] = useState('')
  const [photos, setPhotos] = useState(emptyPhotos)
  const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState('')
  const [draftId, setDraftId] = useState('')
  const [online, setOnline] = useState(navigator.onLine)
  const scroll = useRef<HTMLDivElement>(null)
  const busy = useRef(false)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    const sync = () => setOnline(navigator.onLine)
    window.addEventListener('online', sync)
    window.addEventListener('offline', sync)
    return () => {
      mounted.current = false
      window.removeEventListener('online', sync)
      window.removeEventListener('offline', sync)
    }
  }, [])
  useEffect(() => { if (scroll.current) scroll.current.scrollTop = 0 }, [tab])
  const local = !online || !bridge.connected || !!target?.local
  const lockId = station.id === 'tesla' ? 'hotel' : station.id
  const locked = lockedGuns.some(g => g.stationId === lockId && g.gunId === bay)
  const bays = ['全站']
  for (const [letter, total] of [['D', station.dcTotal], ['A', station.acTotal]] as const) {
    for (let i = 1; i <= total; i++) bays.push(letter + String(i).padStart(2, '0'))
  }
  if (!bays.includes(bay)) bays.push(bay)

  async function submit() {
    if (busy.current || draftId) return
    busy.current = true
    setSaving(true)
    setNotice('')
    try {
      // 先存入原有草稿队列，失败后沿用同一草稿编号补传。
      const payload = {
        station_id: station.id, station_name: station.name, bay_id: bay,
        fault_codes: [issue.code], fault_labels: [issue.title],
        severity: 'medium' as const, note: note.trim() || issue.title,
        photos: photos.map(p => p.url).filter(Boolean),
        location: { coord_sys: 'GCJ-02', lng: station.lngLat[0], lat: station.lngLat[1] },
      }
      const draft = await saveFaultDraft(payload)
      if (!mounted.current) return
      setDraftId(draft.id)
      if (local) {
        setNotice('已存入本机草稿，连接 PC 后可在草稿箱提交')
        return
      }
      try {
        const ticket = await sendFaultDraft(draft)
        if (!mounted.current) return
        setNotice('PC 已收到 · ' + ticket.ticket_id)
        setDraftId('')
        setNote('')
        setPhotos(emptyPhotos())
      } catch {
        if (mounted.current) setNotice('PC 未确认，已保留草稿，请在草稿箱重试')
      }
    } catch {
      if (mounted.current) setNotice('草稿保存失败，请检查设备存储空间后重试')
    } finally {
      busy.current = false
      if (mounted.current) setSaving(false)
    }
  }

  return (
    <>
      <StatusBar />
      <NavHeader title="上报与建议" right={<button className="report-drafts" disabled={saving} onClick={() => onJump('s_fault_drafts')}>
        草稿箱{faultDrafts.length ? ' ' + faultDrafts.length : ''}
      </button>} />
      <div className="report-tabs" role="group" aria-label="上报模式">
        <button aria-pressed={tab === 'fault'} onClick={() => setTab('fault')}><AlertTriangle size={16} />故障上报</button>
        <button aria-pressed={tab === 'site'} onClick={() => setTab('site')}><MapPinPlus size={16} />建站建议</button>
      </div>
      <div ref={scroll} className="p-scroll report-body">
        {tab === 'site' ? <SiteSuggestions /> : (
          <section className="report-form">
            <fieldset disabled={saving || !!draftId}>
              <div className="cl-sheet report-card">
                <label><span><MapPin size={16} />充电站</span>
                  <select value={station.id} onChange={e => { setStationId(e.target.value); setBay('全站'); setNotice('') }}>
                    {WEIDU_STATIONS.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
                  </select>
                </label>
                <label><span>故障位置</span>
                  <select value={bay} onChange={e => { setBay(e.target.value); setNotice('') }}>
                    {bays.map(b => <option key={b} value={b}>{b === '全站' ? b : b + ' 枪'}</option>)}
                  </select>
                </label>
                {!local && locked && <small>该枪位已封锁，仍可补充现场情况</small>}
              </div>
              <div className="cl-sheet report-card">
                <h2>遇到了什么问题？</h2>
                <div className="report-types">
                  {issues.map(item => <button key={item.code} type="button" aria-pressed={item.code === issue.code}
                    onClick={() => { setIssue(item); setNotice('') }}><item.Icon size={19} />{item.title}</button>)}
                </div>
                <textarea rows={2} aria-label="故障描述" value={note} maxLength={240}
                  placeholder="补充说明，例如插枪后屏幕黑屏（选填）" onChange={e => { setNote(e.target.value); setNotice('') }} />
                <h2><Camera size={16} />现场照片 <small>{photos.filter(p => p.url).length} / 2</small></h2>
                <div className="grid grid-cols-2 gap-2">
                  {photos.map((photo, index) => <CameraCaptureSlot key={index} label={index ? '故障细节' : '桩体近景'}
                    badgePrefix={index ? '细节' : '桩位'} value={photo.url || null} sizeKb={photo.kb} heightClass="h-[88px]"
                    inputTestId={'owner-fault-photo-' + (index + 1)}
                    onChange={(url, kb) => setPhotos(prev => prev.map((p, i) => index === i ? { url: url || '', kb } : p))} />)}
                </div>
              </div>
            </fieldset>
            {notice && <p role="status" className="wish-message">{notice}</p>}
            {draftId && !saving ? <>
              <button className="ev-primary w-full" onClick={() => onJump('s_fault_drafts')}>查看草稿<ChevronRight size={17} /></button>
              <button className="report-drafts" onClick={() => { setDraftId(''); setNote(''); setPhotos(emptyPhotos()); setNotice('') }}>再报一条</button>
            </> : <button type="button" className="ev-primary w-full" disabled={saving} onClick={submit}>
              {saving ? '保存中…' : local ? '保存故障草稿' : '提交故障'}
            </button>}
          </section>
        )}
      </div>
      <HomeBarOnly />
    </>
  )
}
