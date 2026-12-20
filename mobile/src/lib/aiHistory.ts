import type { AiMessage } from './mobileAi'
import type { LocalReply } from './offlineAssistant'

export type ChatMessage = AiMessage & Partial<LocalReply> & { bridgeUrl?: string }

// 每次只保存完整的一问一答，避免把中断的字幕当成下一次的上下文。
export const HISTORY_LIMIT = 100

export function readHistory(key: string): ChatMessage[] {
  const raw = localStorage.getItem(key)
  if (!raw) return []
  const items = JSON.parse(raw)
  if (!Array.isArray(items) || items.length % 2 !== 0) throw Error('对话记录格式异常')
  const messages = items.slice(-HISTORY_LIMIT)
  for (const [index, message] of messages.entries()) {
    const role = index % 2 === 0 ? 'user' : 'assistant'
    if (message?.role !== role || typeof message.content !== 'string') throw Error('消息格式异常')
    if (message.stations && !Array.isArray(message.stations)) throw Error('站点记录异常')
    const action = message.action
    if (action && action.kind !== 'entrance' && !(action.kind === 'fault' &&
      typeof action.stationId === 'string' && typeof action.bay === 'string')) {
      throw Error('快捷操作异常')
    }
  }
  return messages
}

export function chatContext(messages: ChatMessage[], bridgeUrl: string, text: string): AiMessage[] {
  // 仅向当前配对地址发送最近五轮在线对话。本机查询及其他地址的历史只供回看。
  const recent = messages.filter(item => item.bridgeUrl === bridgeUrl).slice(-10)
  const context: AiMessage[] = []
  let bytes = 0
  const encoder = new TextEncoder()
  for (let i = recent.length - 2; i >= 0; i -= 2) {
    const pair = recent.slice(i, i + 2).map(({ role, content }) => ({ role, content: content.slice(0, 1800) }))
    bytes += encoder.encode(JSON.stringify(pair)).length
    // PC 桥接限制请求体为 40 KiB，给本次问题和站点选项留出空间。
    if (bytes > 26 * 1024) break
    context.unshift(...pair)
  }
  return [...context, { role: 'user', content: text }]
}
