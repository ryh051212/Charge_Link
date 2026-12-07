import assert from 'node:assert/strict'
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
    assert.equal(result.reply, '已定位到许昌学院')
    assert.equal(result.actions.length, 1)
    assert.equal(result.actions[0].type, 'fly_to')
  } finally {
    globalThis.fetch = originalFetch
  }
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
