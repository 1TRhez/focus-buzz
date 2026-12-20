// Run the page script itself with a small fake Vela host. No real time or device needed.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')
const { transformSync } = require('@babel/core')

function compile(file) {
  const src = fs.readFileSync(file, 'utf8')
  const script = file.endsWith('.ux') ? src.match(/<script>([\s\S]*?)<\/script>/)[1] : src
  return new vm.Script(transformSync(script, {
    babelrc: false, configFile: false, plugins: ['@babel/plugin-transform-modules-commonjs']
  }).code, { filename: file })
}

const settings = compile('src/common/settings.js')
const page = compile('src/pages/index/index.ux')
const key = 'focus_buzz_settings_v3'

function boot(storage) {
  const screen = []
  const buzz = []
  let now = 100000
  let timer = null
  const modules = {
    '@system.storage': storage,
    '@system.device': { getInfo: () => ({ windowWidth: 192 }) },
    '@system.brightness': { setKeepScreenOn: arg => screen.push(arg.keepScreenOn) },
    '../../common/vibrate': {
      buzzOnce: () => buzz.push('work'), buzzTwice: () => buzz.push('break'), buzzDone: () => buzz.push('done')
    }
  }
  function load(script) {
    const exports = {}
    script.runInNewContext({
      exports, require: name => modules[name], Date: { now: () => now },
      setInterval: cb => { timer = cb; return 1 }, clearInterval: () => { timer = null },
      clearTimeout: () => {}, setTimeout: cb => { cb(); return 2 }
    })
    return exports
  }
  modules['../../common/settings'] = load(settings)
  const spec = load(page).default
  const p = Object.assign({}, spec, spec.private)
  p.onInit()
  p.onShow()
  return { p, screen, buzz, advance(ms) { now += ms; if (timer) timer() } }
}

function memory(value = '') {
  return {
    writes: 0, reads: 0,
    get(req) { this.reads++; assert.equal(req.key, key); req.success(value) },
    set(req) { this.writes++; assert.equal(req.key, key); value = req.value; req.success() }
  }
}

function config(p) { return [p.sessionMin, p.minGapMin, p.maxGapMin, p.keepAwake] }

test('fresh install, empty or corrupted data: 45:00 / 2–5, no implicit write', () => {
  for (const value of ['', '{bad', null, '{}', { value: '' }]) {
    const storage = memory(value)
    const { p } = boot(storage)
    assert.deepEqual(config(p), [45, 2, 5, true])
    assert.equal(p.clockText, '45:00')
    assert.equal(p.tipText, '每 2-5 分钟随机提醒')
    p.openSettings(); p.closeSettings(); p.onHide(); p.onShow(); p.onDestroy()
    assert.equal(storage.reads, 1)
    assert.equal(storage.writes, 0)
  }
})

test('new page restores all four edits, not a running countdown', () => {
  const storage = memory()
  const { p, advance } = boot(storage)
  p.openSettings(); p.incSession(); p.incMinGap(); p.incMaxGap(); p.onAwakeChange({ checked: false }); p.closeSettings()
  p.onMainTap(); advance(65000); p.onHide(); p.onDestroy()
  const next = boot(storage).p
  assert.deepEqual(config(next), [50, 3, 6, false])
  assert.equal(next.clockText, '50:00')
  assert.equal(next.mainText, '开始')
  assert.equal(next.trackColor, '#374151')
})

test('old v3 raw and wrapped values take priority, including an explicit false', () => {
  const data = JSON.stringify({ sessionMin: 60, minGap: 5, maxGap: 15, keepAwake: false })
  for (const value of [data, { value: data }, JSON.parse(data)]) {
    const { p } = boot(memory(value))
    assert.deepEqual(config(p), [60, 5, 15, false])
    assert.equal(p.clockText, '1:00:00')
  }
})

test('slow read cannot race a fresh edit; failed writes stay retryable', () => {
  let read
  const pending = []
  const { p } = boot({ get(req) { read = req }, set(req) { pending.push(req) } })
  p.openSettings(); p.onMainTap()
  assert.equal(p.running || p.settingsOpen, false)
  read.success('')
  p.openSettings(); p.incSession(); p.incSession(); p.incMaxGap(); p.closeSettings()
  assert.equal(pending.length, 1)
  pending.shift().success()
  assert.equal(pending.length, 1)
  assert.deepEqual(JSON.parse(pending[0].value), { sessionMin: 55, minGap: 2, maxGap: 6, keepAwake: true })
  pending.shift().fail(null, 1)
  assert.equal(p.settingsOpen, true)
  assert.match(p.saveText, /重试/)
  p.closeSettings(); pending.shift().success()
  assert.equal(p.settingsOpen, false)
})

test('long press coalesces writes and flushes the last value even on hide', () => {
  const storage = memory()
  const { p, advance } = boot(storage)
  p.openSettings(); p.holdMinPlus(); advance(90); advance(90); advance(90); advance(90)
  assert.equal(storage.writes, 0)
  p.onHide(); p.onDestroy()
  assert.equal(storage.writes, 1)
  assert.deepEqual(config(boot(storage).p), [45, 6, 7, true])
})

test('unavailable storage does not trap the user in settings or prevent timing', () => {
  const { p } = boot({ get(req) { req.fail(null, 1) }, set() { throw new Error('unavailable') } })
  p.openSettings(); p.incSession(); p.closeSettings()
  assert.match(p.saveText, /重试/)
  p.backFromSettings(); p.onMainTap()
  assert.equal(p.settingsOpen, false)
  assert.equal(p.running, true)
  assert.equal(p.clockText, '50:00')
})

test('viewing settings preserves the reminder; pause releases the screen and timer', () => {
  const { p, screen, buzz, advance } = boot(memory())
  p.onMainTap()
  const gap = p.nextAt - p.startedAt
  assert.ok([2, 3, 4, 5].includes(gap / 60000))
  advance(1000); p.openSettings(); p.closeSettings()
  assert.equal(p.nextAt - p.startedAt, gap)
  advance(gap - 1000); advance(10000)
  assert.deepEqual(buzz, ['break', 'work'])
  p.pause(); const left = p.clockText
  advance(10000); assert.equal(p.clockText, left)
  assert.equal(p.showReset, true)
  p.start(); advance(p.sessionMs - p.elapsedMs - 1)
  assert.equal(p.clockText, '00:01')
  advance(1); assert.equal(p.clockText, '00:00')
  assert.equal(p.mainText, '再来一轮')
  assert.deepEqual(screen, [true, false, true, false])
})

test('browser preview restores its independent local settings after reload', () => {
  const html = fs.readFileSync('preview/index.html', 'utf8')
  const script = new vm.Script(html.match(/<script>([\s\S]*?)<\/script>/)[1])
  const stored = new Map()
  function reload() {
    const elements = {}
    for (const [, id] of html.matchAll(/id="(\w+)"/g)) {
      elements[id] = {
        style: {}, classList: { add() {}, remove() {}, toggle(name, on) { this[name] = on } },
        addEventListener(type, fn) { this[type] = fn }
      }
    }
    const plus = ['session', 'minGap', 'maxGap'].map(k => ({
      dataset: { k, d: '1' }, addEventListener(type, fn) { this[type] = fn }
    }))
    script.runInNewContext({
      document: { getElementById: id => elements[id], querySelectorAll: () => plus },
      localStorage: { getItem: k => stored.get(k) || null, setItem: (k, v) => stored.set(k, v) },
      setInterval: () => 1
    })
    return { elements, plus }
  }
  const { elements, plus } = reload()
  assert.equal(elements.clock.textContent, '45:00')
  assert.equal(elements.tip.textContent, '每 2-5 分钟随机提醒')
  elements.openSet.click(); plus.forEach(el => el.click()); elements.switch.click(); elements.saveBtn.click()
  const restored = reload().elements
  assert.equal(restored.clock.textContent, '50:00')
  assert.equal(restored.tip.textContent, '每 3-6 分钟随机提醒')
  assert.equal(restored.switch.classList.on, false)
})
