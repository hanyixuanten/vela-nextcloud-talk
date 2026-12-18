// Page navigation on a firmware that can drop a transition without a word.
//
// History, in order — each report narrowed the next guess:
//
//   1.0.0 — tapping a conversation card and tapping 设置 did nothing. The two
//           handlers were the only `router.push` call sites; every transition
//           that landed used `router.replace`, so push looked dropped.
//   1.0.3 — a ladder of replace/push still did nothing. The page VM could not
//           be constructed (`data` next to `protected` on pages/chat), so the
//           form and timing were never the problem.
//   1.0.4+ — the VM was fixed, but navigation kept using `replace` as the first
//           rung. That is fine for a door that replaces the app, and wrong for
//           every child view: replacing pages/chat with pages/message destroys
//           the chat list, its scroll offset and its room token.
//
// Current model:
//   - Forward navigation is a deferred, verified `push`. The page underneath
//     stays alive, exactly like HyperBilibili's reply list -> textdetail.
//   - A failed push never falls back to `replace`: that would destroy the page
//     the user is on and lose its state. The caller gets onFail and stays put.
//   - Leaving tries a verified `back()` and only then replaces the target,
//     passing fallback params so a recreated page can restore its snapshot.
//   - Auth success uses `reset()` so settings/login/setup cannot remain in the
//     stack behind the home page.

import router from '@system.router'
import prompt from '@system.prompt'

// Absolute ms after the tap. Each rung is deferred out of the touch callback,
// and each one is preceded by a router snapshot: only the router can witness
// that a transition landed (a dropped request may still fire onHide).
const PUSH_LADDER = [30, 800, 1600]
const PUSH_GIVE_UP_AT = 2400

const LEAVE_DELAY_MS = 30
// Long enough for a chat -> detail -> chat transition to paint, and for the
// replace fallback to settle before we call it a failure.
const LEAVE_VERIFY_MS = 700

function snapshot() {
  try {
    const info = typeof router.getState === 'function' ? router.getState() : null
    if (!info) return null
    return {
      index: info.index,
      path: info.path || info.uri || '',
      name: info.name || ''
    }
  } catch (err) {
    return null
  }
}

function routeOf(now) {
  return String((now && (now.path || now.name)) || '')
}

function movedTo(uri, before) {
  const now = snapshot()
  if (!now) return false
  const current = routeOf(now)
  if (uri && current.indexOf(uri) >= 0) return true
  if (!before) return false
  return now.index !== before.index || now.path !== before.path || now.name !== before.name
}

function targetOf(uri, params) {
  return params ? { uri: uri, params: params } : { uri: uri }
}

export function navigate(vm, uri, params, failMessage, onFail) {
  if (!vm || vm.navigating) return
  vm.navigating = true
  vm.leftPage = false

  const before = snapshot()
  const timers = []
  const thrown = []
  let settled = false

  const settle = (arrived) => {
    if (settled) return
    settled = true
    timers.forEach((id) => clearTimeout(id))
    vm.navigating = false
    if (arrived) return
    prompt.showToast({ message: failMessage || '打不开，请重试', duration: 2500 })
    if (typeof onFail === 'function') {
      try {
        onFail({ uri: uri, thrown: thrown, before: before, after: snapshot() })
      } catch (err) {
        console.log('navigate: onFail handler threw: ' + ((err && err.message) || err))
      }
    }
  }

  PUSH_LADDER.forEach((at) => {
    timers.push(setTimeout(() => {
      if (settled) return
      if (movedTo(uri, before)) {
        settle(true)
        return
      }
      try {
        router.push(targetOf(uri, params))
      } catch (err) {
        const message = (err && err.message) || String(err)
        thrown.push('+' + at + 'ms push: ' + message)
        console.log('navigate: push threw at +' + at + 'ms: ' + message + ' -> ' + uri)
      }
    }, at))
  })

  timers.push(setTimeout(() => {
    settle(movedTo(uri, before))
  }, PUSH_GIVE_UP_AT))
}

/**
 * Return to a page that may have been installed with replace() rather than
 * push(). `params` are the fallback arguments for the target when back() is
 * dropped; a page rebuilt by that fallback can use them (plus its snapshot).
 *
 * `leave(target, onFail)` is kept as a shorthand for `leave(target, null, onFail)`.
 */
export function leave(target, params, onFail, failMessage) {
  if (typeof params === 'function') {
    failMessage = onFail
    onFail = params
    params = null
  }

  const before = snapshot()
  const depth = before && typeof before.index === 'number' ? before.index : 0
  const timers = []
  let settled = false
  let replacing = false

  const settle = (arrived) => {
    if (settled) return
    settled = true
    timers.forEach((id) => clearTimeout(id))
    if (arrived) return
    console.log('leave: still on the page after back() and replace() -> ' + target)
    if (typeof onFail === 'function') {
      try {
        onFail()
      } catch (err) {
        console.log('leave: onFail handler threw: ' + ((err && err.message) || err))
      }
    }
  }

  const scheduleReplace = (delay) => {
    if (replacing) return
    replacing = true
    timers.push(setTimeout(() => {
      try {
        router.replace(targetOf(target, params))
      } catch (err) {
        console.log('leave: replace threw: ' + ((err && err.message) || err) + ' -> ' + target)
      }
      timers.push(setTimeout(() => {
        if (movedTo(target, before)) {
          settle(true)
        } else if (failMessage && typeof prompt.showToast === 'function') {
          prompt.showToast({ message: failMessage, duration: 2000 })
          settle(false)
        } else {
          settle(false)
        }
      }, LEAVE_VERIFY_MS))
    }, delay))
  }

  if (depth > 0 && typeof router.back === 'function') {
    timers.push(setTimeout(() => {
      try {
        router.back()
      } catch (err) {
        console.log('leave: back threw: ' + ((err && err.message) || err))
        scheduleReplace(30)
        return
      }
      timers.push(setTimeout(() => {
        if (movedTo(target, before)) {
          settle(true)
          return
        }
        scheduleReplace(30)
      }, LEAVE_VERIFY_MS))
    }, LEAVE_DELAY_MS))
    return
  }

  scheduleReplace(LEAVE_DELAY_MS)
}

/**
 * Replace the whole stack with `target` after an auth/configuration flow. A
 * pushed settings -> login page must not remain behind the home page.
 */
export function reset(target, params) {
  try {
    if (typeof router.clear === 'function') router.clear()
  } catch (err) {
    console.log('reset: clear threw: ' + ((err && err.message) || err))
  }
  const replaceNow = () => {
    try {
      router.replace(targetOf(target, params))
    } catch (err) {
      console.log('reset: replace threw: ' + ((err && err.message) || err) + ' -> ' + target)
    }
  }
  setTimeout(replaceNow, 30)
  // The first replace after clear can be dropped on fast boots; retry once
  // when the router still reports the old page.
  setTimeout(() => {
    if (!movedTo(target, snapshot())) replaceNow()
  }, 900)
}

export default {
  navigate: navigate,
  leave: leave,
  reset: reset
}
