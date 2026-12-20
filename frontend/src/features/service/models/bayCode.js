// 纯模型工具：统一枪位编号归一化，避免引用协同状态 composable 时把不需要的状态与接口拖入公共 chunk。
export function normalizeBayCode(raw) {
  const s = String(raw || '').trim().toUpperCase().replace(/\s+/g, '')
  if (!s) return ''
  const m = s.match(/^(DC|AC|D|A)[-_]?0*(\d+)$/)
  if (!m) return s
  const kind = m[1].startsWith('A') ? 'AC' : 'DC'
  const num = String(Number.parseInt(m[2], 10)).padStart(2, '0')
  return `${kind}-${num}`
}
