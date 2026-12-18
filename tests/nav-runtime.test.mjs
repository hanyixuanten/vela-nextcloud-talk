// Runtime behaviour of nav.js with a fake router and a fake clock.
//
// The static suite pins the shape; this one proves the order: a working push
// keeps the source page (no replace), a dropped push retries push, reports
// failure and still never replaces the source. back() is verified and only a
// dropped back falls through to replace with the fallback params.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'

const source = readFileSync(new URL('../src/common/scripts/nav.js', import.meta.url), 'utf8')
  .replace(/^import router from .*$/m, '')
  .replace(/^import prompt from .*$/m, '')
  .replace(/^export function /gm, 'function ')
  .replace(/^export default[\s\S]*$/m, '')
  + '\nreturn { navigate: navigate, leave: leave, reset: reset }'

function harness(initial) {
  const state = Object.assign({ index: 0, path: 'pages/index', name: 'index' }, initial)
  const calls = []
  const toasts = []
  const timers = new Map()
  let now = 0
  let nextId = 0
  const router = {
    getState: () => ({ index: state.index, path: state.path, name: state.name }),
    push(target) {
      calls.push({ type: 'push', target })
      if (router.mode === 'dropPush') return
      state.index += 1
      state.path = target.uri
      state.name = target.uri.split('/').pop()
    },
    replace(target) {
      calls.push({ type: 'replace', target })
      if (router.mode === 'dropReplace') return
      state.path = target.uri
      state.name = target.uri.split('/').pop()
    },
    back() {
      calls.push({ type: 'back' })
      if (router.mode === 'dropBack') return
      if (state.index > 0) state.index -= 1
      state.path = state.index === 0 ? 'pages/index' : 'pages/message'
      state.name = state.path.split('/').pop()
    },
    clear() {
      calls.push({ type: 'clear' })
      state.index = 0
    },
    mode: 'work'
  }
  const prompt = { showToast: ({ message }) => toasts.push(message) }
  const api = runInNewContext('(function () {\n' + source + '\n})()', {
    router,
    prompt,
    console: { log() {} },
    setTimeout: (fn, delay) => {
      const id = ++nextId
      timers.set(id, { fn, at: now + (delay || 0) })
      return id
    },
    clearTimeout: (id) => timers.delete(id)
  })
  const advance = (ms) => {
    const until = now + ms
    for (;;) {
      let pick = null
      for (const [id, timer] of timers) {
        if (timer.at <= until && (!pick || timer.at < pick.timer.at)) pick = { id, timer }
      }
      if (!pick) break
      timers.delete(pick.id)
      now = pick.timer.at
      pick.timer.fn()
    }
    now = until
  }
  return { api, router, state, calls, toasts, advance }
}

const plain = (value) => JSON.parse(JSON.stringify(value))

let passed = 0
const test = (name, fn) => {
  fn()
  passed += 1
  console.log('  ok   ' + name)
}

test('a working push lands without replacing the source page', () => {
  const h = harness()
  const vm = { leftPage: false }
  let failed = false
  h.api.navigate(vm, 'pages/chat', { token: 'tokA' }, 'fail', () => { failed = true })
  h.advance(2600)
  assert.deepEqual(plain(h.calls), [{ type: 'push', target: { uri: 'pages/chat', params: { token: 'tokA' } } }])
  assert.equal(h.state.path, 'pages/chat')
  assert.equal(failed, false)
  assert.equal(h.toasts.length, 0)
  assert.equal(vm.navigating, false)
})

test('a dropped push retries push, reports failure and never replaces', () => {
  const h = harness()
  h.router.mode = 'dropPush'
  const vm = { leftPage: false }
  let detail = null
  h.api.navigate(vm, 'pages/message', { text: 'x' }, '打不开', (d) => { detail = d })
  h.advance(2600)
  assert.equal(h.calls.filter((c) => c.type === 'push').length, 3, 'three deferred pushes')
  assert.equal(h.calls.some((c) => c.type === 'replace'), false, 'the source page is never replaced')
  assert.equal(h.toasts.at(-1), '打不开')
  assert.ok(detail, 'onFail gets the router detail')
  assert.equal(h.state.path, 'pages/index', 'still on the source page')
  assert.equal(vm.navigating, false)
})

test('leave uses back when stack depth > 0 and keeps the pushed page', () => {
  const h = harness({ index: 1, path: 'pages/message', name: 'message' })
  // The page underneath is chat, so back() should land there.
  h.router.back = () => {
    h.calls.push({ type: 'back' })
    h.state.index = 0
    h.state.path = 'pages/chat'
    h.state.name = 'chat'
  }
  let failed = false
  h.api.leave('pages/chat', { token: 'tokA' }, () => { failed = true })
  h.advance(1200)
  assert.equal(h.calls.some((c) => c.type === 'back'), true)
  assert.equal(h.calls.some((c) => c.type === 'replace'), false)
  assert.equal(failed, false)
})

test('a dropped back falls back to replace(chat, params) with the token', () => {
  const h = harness({ index: 1, path: 'pages/message', name: 'message' })
  h.router.mode = 'dropBack'
  let failed = false
  h.api.leave('pages/chat', { token: 'tokA', name: 'Room' }, () => { failed = true }, 'back failed')
  h.advance(2000)
  const replace = h.calls.find((c) => c.type === 'replace')
  assert.ok(replace, 'replace fallback ran')
  assert.deepEqual(plain(replace.target), { uri: 'pages/chat', params: { token: 'tokA', name: 'Room' } })
  assert.equal(failed, false, 'the fallback landed')
})

test('leave at depth 0 replaces directly and verifies the target', () => {
  const h = harness({ index: 0, path: 'pages/message', name: 'message' })
  let failed = false
  h.api.leave('pages/home', null, () => { failed = true })
  h.advance(1200)
  assert.equal(h.calls.some((c) => c.type === 'back'), false)
  assert.equal(h.calls.some((c) => c.type === 'replace'), true)
  assert.equal(failed, false)
})

test('a completely dropped leave calls onFail', () => {
  const h = harness({ index: 1, path: 'pages/message', name: 'message' })
  h.router.mode = 'dropBack'
  h.router.replace = (target) => h.calls.push({ type: 'replace', target })
  let failed = false
  h.api.leave('pages/chat', null, () => { failed = true })
  h.advance(2200)
  assert.equal(failed, true)
})

test('reset clears before replacing', () => {
  const h = harness()
  h.api.reset('pages/index')
  h.advance(100)
  assert.deepEqual(plain(h.calls.map((c) => c.type)), ['clear', 'replace'])
  assert.equal(h.state.path, 'pages/index')
})

console.log('\n' + passed + ' passed, 0 failed')
