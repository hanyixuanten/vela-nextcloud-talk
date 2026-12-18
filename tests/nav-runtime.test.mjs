// Runtime behaviour of nav.js with a fake router and a fake clock.
//
// Current model: exactly one deferred transition per navigation action. There
// is no verify/retry ladder, so nothing stays armed after the user returns from
// a child page.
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
      if (router.mode === 'throwPush') throw new Error('push boom')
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
  return { api, router, state, calls, toasts, advance, timerCount: () => timers.size }
}

const plain = (value) => JSON.parse(JSON.stringify(value))

let passed = 0
const test = (name, fn) => {
  fn()
  passed += 1
  console.log('  ok   ' + name)
}

test('a forward tap issues one deferred push and keeps the source page', () => {
  const h = harness()
  const vm = { leftPage: false }
  let failed = false
  h.api.navigate(vm, 'pages/chat', { token: 'tokA' }, 'fail', () => { failed = true })
  assert.equal(h.calls.length, 0, 'the transition is deferred out of the tap callback')
  assert.equal(vm.navigating, true)
  h.advance(29)
  assert.equal(h.calls.length, 0)
  h.advance(1)
  assert.deepEqual(plain(h.calls), [{ type: 'push', target: { uri: 'pages/chat', params: { token: 'tokA' } } }])
  assert.equal(h.state.path, 'pages/chat')
  assert.equal(failed, false)
  assert.equal(h.toasts.length, 0)
  assert.equal(vm.navigating, false)
  assert.equal(h.timerCount(), 0, 'no retry timer stays armed')
})

test('a second tap while the deferred push is pending is ignored', () => {
  const h = harness()
  const vm = { leftPage: false }
  h.api.navigate(vm, 'pages/chat', { token: 'tokA' }, 'fail')
  h.api.navigate(vm, 'pages/settings', null, 'fail')
  h.advance(3000)
  assert.deepEqual(plain(h.calls.map((c) => c.type)), ['push'])
  assert.equal(h.state.path, 'pages/chat')
  assert.equal(h.timerCount(), 0)
})

test('a dropped push is not retried and never falls back to replace', () => {
  const h = harness()
  h.router.mode = 'dropPush'
  const vm = { leftPage: false }
  let failed = false
  h.api.navigate(vm, 'pages/message', { text: 'x' }, '打不开', () => { failed = true })
  h.advance(5000)
  assert.deepEqual(plain(h.calls.map((c) => c.type)), ['push'], 'exactly one transition attempt')
  assert.equal(h.state.path, 'pages/index', 'still on the source page')
  assert.equal(vm.navigating, false)
  assert.equal(failed, false, 'there is no delayed verify timer to report a silent drop')
  assert.equal(h.toasts.length, 0)
  assert.equal(h.timerCount(), 0)
})

test('a throwing push reports failure once and releases the page', () => {
  const h = harness()
  h.router.mode = 'throwPush'
  const vm = { leftPage: false }
  let detail = null
  h.api.navigate(vm, 'pages/chat', { token: 'tokA' }, '打不开', (d) => { detail = d })
  h.advance(3000)
  assert.deepEqual(plain(h.calls.map((c) => c.type)), ['push'])
  assert.equal(h.toasts.at(-1), '打不开')
  assert.ok(detail && detail.thrown[0].includes('push boom'))
  assert.equal(vm.navigating, false)
  assert.equal(h.timerCount(), 0)
})

test('leaving at depth > 0 issues exactly one back()', () => {
  const h = harness({ index: 1, path: 'pages/message', name: 'message' })
  let failed = false
  h.api.leave('pages/index', { token: 'tokA' }, () => { failed = true })
  assert.equal(h.calls.length, 0, 'back is deferred too')
  h.advance(50)
  assert.deepEqual(plain(h.calls.map((c) => c.type)), ['back'])
  assert.equal(h.state.path, 'pages/index')
  assert.equal(failed, false)
  assert.equal(h.timerCount(), 0)
})

test('leaving at depth 0 issues exactly one replace with the fallback params', () => {
  const h = harness({ index: 0, path: 'pages/message', name: 'message' })
  let failed = false
  h.api.leave('pages/chat', { token: 'tokA', name: 'Room' }, () => { failed = true }, 'back failed')
  h.advance(50)
  assert.equal(h.calls.some((c) => c.type === 'back'), false)
  const replace = h.calls.find((c) => c.type === 'replace')
  assert.ok(replace)
  assert.deepEqual(plain(replace.target), { uri: 'pages/chat', params: { token: 'tokA', name: 'Room' } })
  assert.equal(h.state.path, 'pages/chat')
  assert.equal(failed, false)
  assert.equal(h.calls.length, 1, 'no verification or retry transition follows')
  assert.equal(h.timerCount(), 0)
})

test('a dropped back is not retried and has no replace fallback', () => {
  const h = harness({ index: 1, path: 'pages/message', name: 'message' })
  h.router.mode = 'dropBack'
  let failed = false
  h.api.leave('pages/chat', null, () => { failed = true }, 'back failed')
  h.advance(5000)
  assert.deepEqual(plain(h.calls.map((c) => c.type)), ['back'], 'only the one redirect')
  assert.equal(h.state.path, 'pages/message', 'the page stays put')
  assert.equal(failed, false, 'no delayed verification remains')
  assert.equal(h.toasts.length, 0)
  assert.equal(h.timerCount(), 0)
})

test('returning from a child cannot reopen it: no ladder is armed', () => {
  const h = harness()
  const vm = { leftPage: false }
  h.api.navigate(vm, 'pages/chat', { token: 'tokA' }, 'fail')
  h.advance(50)
  assert.equal(h.state.path, 'pages/chat')
  h.api.leave('pages/index', null)
  h.advance(3000)
  assert.deepEqual(plain(h.calls.map((c) => c.type)), ['push', 'back'])
  assert.equal(h.state.path, 'pages/index')
  assert.equal(h.toasts.length, 0)
  assert.equal(h.timerCount(), 0)
})

test('reset clears then replaces once, with no late retry', () => {
  const h = harness()
  h.api.reset('pages/index')
  h.advance(100)
  assert.deepEqual(plain(h.calls.map((c) => c.type)), ['clear', 'replace'])
  assert.equal(h.state.path, 'pages/index')
  h.advance(5000)
  assert.deepEqual(plain(h.calls.map((c) => c.type)), ['clear', 'replace'], 'no 900ms retry')
  assert.equal(h.timerCount(), 0)
})

console.log('\n' + passed + ' passed, 0 failed')
