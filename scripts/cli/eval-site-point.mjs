// 常驻 JSONL 计算工作进程：复用经过全量单测验证的 site-selection-router.mjs，
// 避免每次 HTTP 请求都重复加载 OSM 路网与 S05 建筑索引。
import readline from 'node:readline'
import {
  evaluateCustomSitePoint,
  evaluateDistrictBuildableOverview,
} from '../lib/site-selection-router.mjs'

const rl = readline.createInterface({
  input: process.stdin,
  crlfDelay: Infinity,
})

rl.on('line', (line) => {
  const trimmed = line.trim()
  if (!trimmed) return

  let reqId = null
  try {
    const msg = JSON.parse(trimmed)
    reqId = msg.id ?? null
    const result = msg.action === 'district_buildable'
      ? evaluateDistrictBuildableOverview(msg.params || {})
      : evaluateCustomSitePoint(msg.params || {})
    process.stdout.write(`${JSON.stringify({ id: reqId, ok: true, result })}\n`)
  } catch (error) {
    process.stdout.write(
      `${JSON.stringify({ id: reqId, ok: false, error: error?.message || '选点实时判别失败' })}\n`,
    )
  }
})
