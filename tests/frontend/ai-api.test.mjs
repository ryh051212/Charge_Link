import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

import { sendAiChat } from '../../frontend/src/features/ai/api/aiApi.js'

test('sendAiChat returns reply and actions on 200', async () => {
  const originalFetch = globalThis.fetch
  let capturedRequest = null

  globalThis.fetch = async (url, options) => {
    capturedRequest = { url, options }
    return new Response(
      JSON.stringify({
        reply: '已定位到许昌学院',
        actions: [{ type: 'fly_to', name: '许昌学院', lng: 113.88, lat: 34.03, zoom: 16 }],
        model: 'deepseek-chat',
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    )
  }

  try {
    const result = await sendAiChat({
      message: '飞到许昌学院',
      history: [{ role: 'user', content: '你好' }],
    })
    assert.equal(capturedRequest.url, '/api/ai/chat')
    assert.equal(capturedRequest.options.method, 'POST')
    assert.equal(capturedRequest.options.credentials, 'same-origin')
    assert.deepEqual(JSON.parse(capturedRequest.options.body), {
      message: '飞到许昌学院', history: [{ role: 'user', content: '你好' }],
    })
    assert.equal(result.reply, '已定位到许昌学院')
    assert.equal(result.actions.length, 1)
    assert.equal(result.actions[0].type, 'fly_to')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('sendAiChat 只传非空页签且保留研究区参数', async (t) => {
  const bodies = []
  t.mock.method(globalThis, 'fetch', async (_, options) => {
    bodies.push(JSON.parse(options.body))
    return new Response('{}', { status: 200 })
  })
  const params = { message: '查看高需求盲区', region: 'weidu' }
  for (const contextTab of ['sites', ' inbox ', '  ', null, 0]) {
    await sendAiChat({ ...params, contextTab })
  }
  const base = { ...params, history: [] }
  assert.deepEqual(bodies, [{ ...base, context_tab: 'sites' }, { ...base, context_tab: 'inbox' }, base, base, base])
})

test('AI 面板默认突出规划提问，保留按需查障卡片', () => {
  const panel = readFileSync(new URL('../../frontend/src/features/ai/components/AiAssistantPanel.vue', import.meta.url), 'utf8')
  const prompts = panel.match(/const quickPrompts = computed\([\s\S]*?\n\}\)/)?.[0] ?? ''
  assert.match(prompts, /预算250万内优化选址并看最优Gap/)
  assert.match(prompts, /工作日上午有哪些10分钟高需求盲区/)
  assert.match(prompts, /对比已注册研究区的覆盖与补盲效益/)
  assert.match(prompts, /帮我出个工作日上午2站选址方案并看覆盖提升/)
  assert.match(prompts, /查大学城附近充电站/)
  assert.doesNotMatch(prompts, /故障|封枪|运维|工单/)
  assert.ok(panel.includes('contextTab: props.activeTab'))
  assert.ok(panel.includes('station_ops'))
})

test('sendAiChat throws readable error on 503', async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () => new Response(
    JSON.stringify({ error: 'AI 服务尚未配置密钥' }),
    { status: 503, headers: { 'Content-Type': 'application/json' } },
  )

  try {
    await assert.rejects(
      () => sendAiChat({ message: '飞到许昌学院' }),
      err => err.status === 503 && err.message.includes('密钥'),
    )
  } finally {
    globalThis.fetch = originalFetch
  }
})
