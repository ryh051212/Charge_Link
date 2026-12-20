import { useEffect, useRef, useState } from 'react'
import { ArrowUpRight, Bell, MapPin, Route, Ticket, X } from 'lucide-react'
import type { PcDispatchPush } from '@/data/appState'
import type { ArrivalChoice } from '@/lib/clProto'
import { dispatchView } from '@/lib/dispatch'

export function DispatchCard({ item, onClose, onOpen, onChoose }: {
  item: PcDispatchPush
  onChoose?: (choice: ArrivalChoice) => Promise<void>
  onClose?: () => void
  onOpen?: () => void
}) {
  const { title, name, reroute, coupon, action } = dispatchView(item)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const decision = item.decision
  const transfer = decision?.transfer
  async function choose(option: ArrivalChoice) {
    if (!onChoose || busy) return
    setBusy(true)
    try {
      await onChoose(option)
    } catch {
      setError('回执未确认，请检查连接和工单状态后重试')
    } finally {
      setBusy(false)
    }
  }
  const Icon = reroute ? Route : coupon ? Ticket : Bell
  const source = [item.fromStation, item.bayId && item.bayId + ' 枪'].filter(Boolean).join(' · ')
  return (
    <section className="pc-card" data-tone={item.kind}>
      <header className="flex items-center gap-3">
        <span className="pc-symbol"><Icon size={21} /></span>
        <div className="min-w-0 flex-1">
          <p className="cl-caption truncate">{item.demo ? '本机演练' : item.operator}</p>
          <h2 className="mt-0.5 text-lg font-bold">{title}</h2>
        </div>
        {onClose && !decision && <button aria-label="稍后查看" className="pc-close" onClick={onClose}><X size={18} /></button>}
      </header>
      {decision ? <>
        <p>{source} · {item.reason}</p>
        <div className="pc-location">
          <strong>留在本站 · {decision.stay.wait == null ? '暂无释放时间' : decision.stay.wait + ' 分钟'}</strong>
          {decision.recommended === 'stay' && <b> · 值班台推荐</b>}
          {decision.stay.freeBay && <p>可换至 {decision.stay.freeBay}</p>}
          {decision.stay.fastest?.map(g => <p key={g.bayCode}>{g.bayCode} · {g.soc ?? '—'}% · {g.kw} kW · 剩 {g.remainingMinutes} 分钟</p>)}
        </div>
        {transfer ? <div className="pc-location">
          <strong>前往{transfer.name} · {transfer.total} 分钟</strong>
          {decision.recommended === 'transfer' && <b> · 值班台推荐</b>}
          <p>车程 {transfer.drive} + 等待 {transfer.wait} 分钟</p>
          <p>现空 {transfer.idle} ＋ 释放 {transfer.released} − 排队 {transfer.queue} − 预计来车 {transfer.background + transfer.guided}</p>
          <strong>预计余 {transfer.net} 枪 · {{ low: '低风险', medium: '余位偏紧', high: '高风险，可能排队' }[transfer.risk]}</strong>
        </div> : <p>周边 5 km 内暂无可用替代站</p>}
        <p className="cl-caption">{decision.notice}</p>
        {error && <p role="alert">{error}</p>}
        {onChoose && <>
          <button disabled={busy} className="ev-primary w-full" onClick={() => void choose('stay')}>留在本站等待</button>
          {transfer && <button disabled={busy} className="ev-primary w-full" onClick={() => void choose('transfer')}>前往推荐站</button>}
          <button disabled={busy} className="min-h-11 w-full" onClick={() => void choose('dismissed')}>稍后再看</button>
        </>}
      </> : <>
      <div className="pc-location">
        <div className="flex items-start gap-1.5">
          <MapPin aria-hidden className="mt-0.5 shrink-0" size={17} />
          <strong>{name || '未指定站点'}{!reroute && item.bayId && ' · ' + item.bayId + ' 枪'}</strong>
        </div>
        {coupon && <div className="pc-benefits">
          {item.voucherYuan > 0 && <span>¥{item.voucherYuan} 充电券</span>}
        </div>}
      </div>
      {item.reason && <p className="text-sm leading-relaxed text-[var(--p-sub)]">{item.reason}</p>}
      {onOpen && <button className="ev-primary w-full" onClick={onOpen}>{action}<ArrowUpRight size={18} /></button>}
      </>}
    </section>
  )
}

export function DispatchDialog({ item, onClose, onOpen, onChoose }: {
  item: PcDispatchPush
  onChoose?: (choice: ArrivalChoice) => Promise<void>
  onClose: () => void
  onOpen: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const node = dialog.current!
    node.showModal()
    return () => node.close()
  }, [])
  return (
    <dialog ref={dialog} data-cl-dispatch="" className="pc-dialog" aria-label={dispatchView(item).title}
      onCancel={event => { event.preventDefault(); onClose() }} onClick={event => { if (!item.decision && event.target === event.currentTarget) onClose() }}>
      <DispatchCard item={item} onClose={onClose} onOpen={onOpen} onChoose={onChoose} />
    </dialog>
  )
}
