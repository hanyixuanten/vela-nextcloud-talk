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
// Current model: one deferred transition, never a retry ladder.
//   - Forward navigation is a single `push` deferred out of the touch callback.
//     The page underneath stays alive, like HyperBilibili's reply list ->
//     textdetail. A failed push never falls back to `replace`: that would
//     destroy the page the user is on and lose its state.
//   - Leaving is a single `back()` when there is a page underneath, otherwise a
//     single `replace(target, params)`. The params let a recreated page restore
//     its snapshot.
//   - Auth success uses `reset()`: clear the stack, then replace once.
//   - No delayed retry is left behind. A retry still armed after the user has
//     returned from a child would reopen that child (the reported "返回父页后
//    又被重定向到子页" loop); one transition is all the app asks for.

import router from '@system.router'
import prompt from '@system.prompt'

const REDIRECT_DELAY_MS = 30

function targetOf(uri, params) {
  return params ? { uri: uri, params: params } : { uri: uri }
}

function reportFailure(action, target, err, failMessage, onFail) {
  const message = (err && err.message) || String(err)
  console.log(action + ' failed: ' + message + ' -> ' + target)
  if (failMessage && typeof prompt.showToast === 'function') {
    prompt.showToast({ message: failMessage, duration: 2000 })
  }
  if (typeof onFail === 'function') {
    try {
      onFail({ uri: target, thrown: [message] })
    } catch (callbackError) {
      console.log(action + ': onFail handler threw: ' + ((callbackError && callbackError.message) || callbackError))
    }
  }
}

export function navigate(vm, uri, params, failMessage, onFail) {
  if (!vm || vm.navigating) return
  vm.navigating = true
  vm.leftPage = false
  setTimeout(() => {
    vm.navigating = false
    try {
      router.push(targetOf(uri, params))
    } catch (err) {
      reportFailure('navigate', uri, err, failMessage, onFail)
    }
  }, REDIRECT_DELAY_MS)
}

/**
 * Return to a page that may have been installed with replace() rather than
 * push(). `params` are the fallback arguments for the target when only a
 * replace can land; a page rebuilt that way can use them (plus its snapshot).
 *
 * `leave(target, onFail)` is kept as a shorthand for `leave(target, null, onFail)`.
 */
export function leave(target, params, onFail, failMessage) {
  if (typeof params === 'function') {
    failMessage = onFail
    onFail = params
    params = null
  }

  setTimeout(() => {
    let depth = 0
    try {
      const info = typeof router.getState === 'function' ? router.getState() : null
      if (info && typeof info.index === 'number') depth = info.index
    } catch (err) {
      depth = 0
    }
    try {
      if (depth > 0 && typeof router.back === 'function') router.back()
      else router.replace(targetOf(target, params))
    } catch (err) {
      reportFailure('leave', target, err, failMessage, onFail)
    }
  }, REDIRECT_DELAY_MS)
}

/**
 * Replace the whole stack with `target` after an auth/configuration flow. A
 * pushed settings -> login page must not remain behind the home page.
 */
export function reset(target, params) {
  setTimeout(() => {
    try {
      if (typeof router.clear === 'function') router.clear()
    } catch (err) {
      console.log('reset: clear threw: ' + ((err && err.message) || err))
    }
    try {
      router.replace(targetOf(target, params))
    } catch (err) {
      console.log('reset: replace threw: ' + ((err && err.message) || err) + ' -> ' + target)
    }
  }, REDIRECT_DELAY_MS)
}

export default {
  navigate: navigate,
  leave: leave,
  reset: reset
}
