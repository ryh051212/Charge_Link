// 本机演练账号只影响工作台显示，不改变 PC 配对凭证或工单权限。
async function digest(password: string, salt: string) {
  const encoder = new TextEncoder()
  const material = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, ['deriveBits'])
  const bits = await crypto.subtle.deriveBits({
    name: 'PBKDF2', hash: 'SHA-256', salt: encoder.encode(salt), iterations: 600000,
  }, material, 256)
  return btoa(String.fromCharCode(...new Uint8Array(bits)))
}

export async function accessAccount(register: boolean, username: string, password: string) {
  const name = username.trim()
  if (!/^[\p{L}\p{N}_-]{2,24}$/u.test(name)) throw Error('账号请用 2–24 位文字、数字、下划线或短横线')
  if (password.trim().length < 8 || password.length > 128) throw Error('密码需为 8–128 位')
  if (!crypto.subtle) throw Error('当前环境不支持本机登录，请使用身份体验')
  const key = 'chargelink.device.account.' + name.toLowerCase()
  const existing = localStorage.getItem(key)
  if (register) {
    if (existing) throw Error('本机已有该账号，请登录')
    const salt = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16))))
    const hash = await digest(password, salt)
    if (localStorage.getItem(key)) throw Error('本机已有该账号，请登录')
    localStorage.setItem(key, JSON.stringify({ name, salt, hash }))
    return name
  }
  const record = existing && JSON.parse(existing)
  if (!record || await digest(password, record.salt) !== record.hash) throw Error('账号或密码不正确')
  return record.name as string
}
