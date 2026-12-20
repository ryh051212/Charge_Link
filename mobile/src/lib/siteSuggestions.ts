export type Place = { name: string; lng: number; lat: number; radius: number }
export type Suggestion = Place & { id: number; source: number; mine: boolean; created: string; others: number }
export type Feed = {
  items: Suggestion[]
  references: { a: number; b: number; lng: number; lat: number }[]
  point_distance_m: number
  duplicate?: boolean
}

export function suggestionEndpoint(base: string) {
  if (!base) return ''
  try {
    const url = new URL(base)
    if (!['http:', 'https:'].includes(url.protocol)) return ''
    // 8090 旧桥接不转发新 POST 路由，建议直接走同机 FastAPI。
    if (url.port === '8090') url.port = '8000'
    return url.origin + '/api/v1/site-suggestions'
  } catch {
    return ''
  }
}

function deviceId() {
  const key = 'chargelink.site.device'
  const saved = localStorage.getItem(key)
  if (saved) return saved
  const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), value => value.toString(16).padStart(2, '0')).join('')
  localStorage.setItem(key, id)
  return id
}

export async function requestSuggestions(endpoint: string, token: string, signal: AbortSignal, place?: Place): Promise<Feed> {
  const device = deviceId()
  const url = place ? endpoint : endpoint + '?device=' + encodeURIComponent(device)
  const res = await fetch(url, {
    method: place ? 'POST' : 'GET', signal, cache: 'no-store',
    headers: { 'X-Pair-Token': token, 'Content-Type': 'application/json' },
    body: place ? JSON.stringify({ device, name: place.name, lng: place.lng, lat: place.lat, radius: place.radius }) : undefined,
  })
  if (res.status === 403) throw Error('配对码无效，请在个人信息中重新配对')
  if (!res.ok) throw Error('建议服务暂不可用，请检查 PC 后端')
  const data = await res.json()
  if (data.coord_sys !== 'GCJ-02' || !Array.isArray(data.items) || !Array.isArray(data.references)) {
    throw Error('PC 尚未安装建站建议接口')
  }
  return data
}
