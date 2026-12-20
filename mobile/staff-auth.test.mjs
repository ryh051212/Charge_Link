import test from 'node:test'
import assert from 'node:assert/strict'

import {
  extractErrorMessage,
  fetchStaffMe,
  loadStaffSession,
  loginStaff,
  logoutStaff,
  normalizeBridgeOrigin,
  registerStaff,
  saveStaffSession,
  staffHeaders,
  StaffRequestError,
  validateStaffPassword,
  validateStaffPhone,
  validateStaffUsername,
} from './src/lib/staffAuth.ts'

test('账号/密码/电话前端校验与后端规则对齐', () => {
  assert.equal(validateStaffUsername('张三_01'), null)
  assert.equal(validateStaffUsername('ops-a2'), null)
  assert.match(validateStaffUsername('a') || '', /2–24/)
  assert.match(validateStaffUsername('x'.repeat(25)) || '', /2–24/)
  assert.match(validateStaffUsername('bad name') || '', /2–24/)

  assert.equal(validateStaffPassword('test-only-123'), null)
  assert.match(validateStaffPassword('1234567') || '', /8–128/)
  assert.match(validateStaffPassword('        ') || '', /8–128/)

  assert.equal(validateStaffPhone(''), null)
  assert.equal(validateStaffPhone('+86 138-0013-8000'), null)
  assert.match(validateStaffPhone('138abc0000') || '', /数字/)
})

test('会话按 PC origin 隔离读写并生成 X-Staff-Token 头', () => {
  const store = new Map()
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(k, String(v)) },
    removeItem: (k) => { store.delete(k) },
  }
  const sessionA = {
    staff: { staff_id: 'stf_a', username: 'u1', display_name: '运维一', role: 'ops', team: '', phone_masked: '', status: 'pending' },
    token: 'tok-a',
  }
  saveStaffSession('http://192.168.1.10:8000/extra', sessionA)
  assert.equal(normalizeBridgeOrigin('http://192.168.1.10:8000/extra'), 'http://192.168.1.10:8000')
  assert.deepEqual(loadStaffSession('http://192.168.1.10:8000'), sessionA)
  assert.equal(loadStaffSession('http://192.168.1.11:8000'), null)
  assert.deepEqual(staffHeaders('http://192.168.1.10:8000'), { 'X-Staff-Token': 'tok-a' })
  assert.deepEqual(staffHeaders('http://192.168.1.11:8000'), {})
  saveStaffSession('http://192.168.1.10:8000', null)
  assert.equal(loadStaffSession('http://192.168.1.10:8000'), null)
  delete globalThis.localStorage
})

test('extractErrorMessage 兼容 FastAPI detail 与自定义 error', () => {
  assert.equal(extractErrorMessage({ detail: '账号已存在' }, 409).message, '账号已存在')
  assert.equal(extractErrorMessage({ error: 'PAIR_TOKEN_INVALID', message: '配对码无效' }, 401).message, '配对码无效')
  assert.match(extractErrorMessage(null, 403).message, /无权限|停用/)
})

test('register/login/me/logout 正确携带配对码、外业 token 与 no-store', async () => {
  const calls = []
  const origFetch = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init })
    if (String(url).endsWith('/register')) {
      return { ok: true, status: 201, json: async () => ({ ok: true, staff: { staff_id: 'stf_1', status: 'pending' }, token: 't1' }) }
    }
    if (String(url).endsWith('/login')) {
      return { ok: false, status: 403, json: async () => ({ detail: '账号已停用：离职' }) }
    }
    if (String(url).endsWith('/me')) {
      return { ok: true, status: 200, json: async () => ({ ok: true, staff: { staff_id: 'stf_1', status: 'active' } }) }
    }
    return { ok: true, status: 200, json: async () => ({ ok: true }) }
  }
  try {
    const reg = await registerStaff('http://127.0.0.1:8000', 'ab12cd', {
      username: '  ops1 ', password: 'test-only-123', role: 'ops', display_name: ' 测试 ', team: ' 一组 ', phone: ' 13800138000 ',
    })
    assert.equal(reg.token, 't1')
    assert.equal(calls[0].init.headers['X-Pair-Token'], 'AB12CD')
    assert.equal(calls[0].init.cache, 'no-store')
    assert.deepEqual(JSON.parse(calls[0].init.body).username, 'ops1')

    await assert.rejects(
      () => loginStaff('http://127.0.0.1:8000', 'ab12cd', { username: 'ops1', password: 'test-only-123' }),
      (err) => err instanceof StaffRequestError && err.status === 403 && err.message === '账号已停用：离职',
    )

    const me = await fetchStaffMe('http://127.0.0.1:8000', 'ab12cd', 't1')
    assert.equal(me.staff.status, 'active')
    assert.equal(calls[2].init.headers['X-Staff-Token'], 't1')

    const out = await logoutStaff('http://127.0.0.1:8000', 'ab12cd', 't1')
    assert.equal(out.ok, true)
    assert.equal(calls[3].init.method, 'POST')

    await assert.rejects(
      () => fetchStaffMe('http://127.0.0.1:8000', '   ', 't1'),
      (err) => err instanceof StaffRequestError && err.status === 401,
    )
  } finally {
    globalThis.fetch = origFetch
  }
})
