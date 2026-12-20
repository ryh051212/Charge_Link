import { RefreshCw } from 'lucide-react'
import { useChargeLinkLive } from '@/data/appState'

// 在运维 / 勘探工作台顶部展示真实外业待确认状态或免登录演示态标注，避免误以为已可接收真实委派。
export function StaffStatusBanner() {
  const { currentRole, staffSession, staffSync, refreshStaff } = useChargeLinkLive()
  if (currentRole !== 'ops' && currentRole !== 'survey') return null

  if (!staffSession) {
    return (
      <div
        role="status"
        className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--p-line)] bg-[var(--p-warn-soft)] px-3.5 py-2 text-xs font-medium text-[var(--p-warn)]"
      >
        <span>演示态 · 不会出现在 PC 人员库、不可接收真实委派</span>
      </div>
    )
  }

  if (staffSession.staff.status === 'pending') {
    return (
      <div
        role="status"
        aria-live="polite"
        className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--p-line)] bg-[var(--p-warn-soft)] px-3.5 py-2 text-xs text-[var(--p-warn)]"
      >
        <span className="min-w-0 leading-snug">
          账号已注册，等待 PC 端管理员确认后即可接收委派任务
        </span>
        <button
          type="button"
          disabled={staffSync === 'checking'}
          onClick={() => { void refreshStaff() }}
          className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-current/30 px-2.5 py-1 text-xs font-semibold disabled:opacity-50"
        >
          <RefreshCw className={`size-3 ${staffSync === 'checking' ? 'animate-spin' : ''}`} />
          {staffSync === 'checking' ? '检查中' : '刷新'}
        </button>
      </div>
    )
  }

  return null
}
