// 用隔离的浏览器和模拟音频验证生产包，不访问真实桥接或调用付费模型。
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve, sep } from 'node:path'

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright')
const dist = resolve('.tmp/cl-apk/dist')
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH })
try {
  const page = await browser.newPage({
    viewport: { width: 360, height: 740 }, isMobile: true, hasTouch: true,
    reducedMotion: 'reduce', serviceWorkers: 'block',
  })
  page.setDefaultTimeout(5000)
  const errors = []
  const requests = []
  let holdReply = false
  page.on('pageerror', error => errors.push(error.message))
  await page.route('**/*', route => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.origin !== 'http://localhost') return route.abort()
    const file = resolve(dist, '.' + (url.pathname === '/' ? '/index.html' : url.pathname))
    if (file.startsWith(dist + sep) && existsSync(file)) return route.fulfill({ path: file })
    if (url.pathname.endsWith('/chat-start')) {
      requests.push(request.postDataJSON().messages)
      return route.fulfill({ status: 202, json: { id: String(requests.length) } })
    }
    if (url.pathname.endsWith('/chat-progress')) {
      return route.fulfill({ json: { text: '模拟回答' + request.postDataJSON().id, done: !holdReply } })
    }
    if (url.pathname.endsWith('/transcribe')) return route.fulfill({ json: { text: '语音提问' } })
    if (url.pathname.endsWith('/speak')) return route.fulfill({ json: { wav: 'AQID' } })
    return route.fulfill({ json: { ok: true, items: [], dispatch: null } })
  })
  await page.addInitScript(() => {
    localStorage.setItem('chargelink.ai.address', 'http://localhost')
    localStorage.setItem('chargelink.ai.pair.http://localhost', 'mock')
    navigator.mediaDevices.getUserMedia = async () => ({ getTracks: () => [] })
    const node = { connect() {}, disconnect() {} }
    window.AudioWorkletNode = class {
      constructor() {
        this.port = { close() {} }
        queueMicrotask(() => this.port.onmessage({ data: new Int16Array(14400).fill(2000) }))
      }
      connect() {}
      disconnect() {}
    }
    window.AudioContext = class {
      sampleRate = 48000
      audioWorklet = { addModule: async () => {} }
      createMediaStreamSource() { return node }
      async resume() {}
      async close() {}
      async decodeAudioData() { return {} }
      // 故意不触发 onended，模拟朗读未结束的情形。
      createBufferSource() {
        return { ...node, start() {}, stop() { window.audioStopped = true } }
      }
    }
  })

  const tap = name => page.getByRole('button', { name, exact: true }).tap()
  const field = page.getByLabel('输入消息', { exact: true })
  const log = page.getByRole('log', { name: '对话字幕' })
  await page.goto('http://localhost/?mode=app&api=http://localhost')
  await tap('打开 AI 语音聊天')
  const cdp = await page.context().newCDPSession(page)
  const compose = text => cdp.send('Input.imeSetComposition', {
    text, selectionStart: text.length, selectionEnd: text.length,
  })
  const expectSent = async text => {
    await log.getByText(text).first().waitFor()
    await page.getByRole('button', { name: '开始语音输入' }).waitFor()
    assert.equal(requests.at(-1)?.at(-1).content, text)
    assert.equal(await field.inputValue(), '')
  }
  await field.tap()
  await page.keyboard.type('123')
  await tap('发送消息')
  await expectSent('123')
  console.log('数字点击发送通过')
  await field.tap()
  await page.keyboard.type('abc')
  await tap('发送消息')
  await expectSent('abc')
  console.log('逐键英文发送通过')
  await field.tap()
  await compose('nihao')
  await compose('你好')
  await cdp.send('Input.insertText', { text: '你好' })
  await tap('发送消息')
  await expectSent('你好')
  console.log('拼音选词后发送通过')
  await field.tap()
  await compose('充电')
  assert.equal(await field.inputValue(), '充电')
  await tap('发送消息')
  await expectSent('充电')
  console.log('仍在组词时触摸发送通过')
  await field.tap()
  await field.dispatchEvent('compositionstart', { data: '输入' })
  await page.keyboard.insertText('发送中文A1')
  await field.press('Enter')
  assert.equal(requests.length, 4)
  await page.locator('.cl-ai-send').evaluate(button => button.click())
  await expectSent('发送中文A1')
  console.log('输入法未结束组词时直接点击通过')
  await field.tap()
  await page.keyboard.type('D02')
  await compose('chongdian')
  await cdp.send('Input.insertText', { text: '充电' })
  await field.press('Enter')
  await expectSent('D02充电')
  assert.equal(requests.length, 6)
  console.log('混合文字回车发送一次通过')
  await tap('清空聊天记录')
  await tap('确认清空')
  requests.length = 0
  const mic = page.locator('.cl-ai-compose .cl-ai-mic')
  const assertStop = async label => {
    await page.getByRole('button', { name: label, exact: true }).waitFor()
    assert.equal(await mic.getAttribute('aria-label'), label)
    assert.equal(await mic.locator('svg.lucide-square').count(), 1)
    assert.equal(await page.locator('.cl-ai-header').getByText('停止').count(), 0)
    const left = await mic.boundingBox()
    const input = await field.boundingBox()
    assert.ok(left.x < input.x && Math.abs(left.y - input.y) < 3)
  }
  await tap('开始语音输入')
  await assertStop('结束并发送录音')
  await mic.tap()
  await assertStop('停止朗读')
  await mic.tap()
  assert.equal(await page.evaluate(() => window.audioStopped), true)
  await page.evaluate(() => { window.audioStopped = false })
  holdReply = true
  await field.tap()
  await page.keyboard.insertText('取消等待')
  await tap('发送消息')
  await assertStop('停止当前任务')
  await log.locator('[data-streaming]').waitFor()
  await mic.tap()
  assert.equal(await field.inputValue(), '取消等待')
  await field.press('Control+a')
  await field.press('Backspace')
  holdReply = false
  await tap('清空聊天记录')
  await tap('确认清空')
  requests.length = 0
  console.log('左下角结束录音、停止朗读、停止生成并恢复输入通过')
  await tap('开始语音输入')
  await tap('结束并发送录音')
  await page.getByText('AI 正在朗读', { exact: true }).waitFor()
  await field.tap()
  await page.keyboard.insertText('打断朗读')
  await field.press('Enter')
  await log.getByText(/模拟回答2/).waitFor()
  assert.equal(await page.evaluate(() => window.audioStopped), true)
  await page.keyboard.insertText('点击发送')
  await tap('发送消息')
  await log.getByText(/模拟回答3/).waitFor()
  assert.deepEqual(requests.map(turn => turn.at(-1).content), ['语音提问', '打断朗读', '点击发送'])

  await tap('关闭 AI 对话')
  await tap('我的')
  await tap('打开 AI 语音聊天')
  await log.getByText(/点击发送/).waitFor()
  await page.reload()
  await tap('打开 AI 语音聊天')
  await log.getByText(/模拟回答3/).waitFor()
  assert.equal(await log.locator('.cl-ai-bubble').count(), 6)
  await tap('清空聊天记录')
  await tap('确认清空')
  await page.reload()
  await tap('打开 AI 语音聊天')
  await field.waitFor()
  assert.equal(await log.locator('.cl-ai-bubble').count(), 0)
  assert.deepEqual(errors, [])
  console.log('通过：朗读中回车、点击发送、切页、重新加载、确认清空')
} finally {
  await browser.close()
}
