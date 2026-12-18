// Navigation invariants.
//
// Child views are opened with a verified push so the page underneath (chat,
// settings, index) stays alive and keeps its scroll position. A dropped push
// must never fall back to replace — that would destroy the source page. Back
// verifies router.back() and only then replaces the target with fallback params.
import assert from 'node:assert/strict'
import { readFileSync, statSync } from 'node:fs'
import { readdirSync } from 'node:fs'

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8')
const nav = read('../src/common/scripts/nav.js')
const index = read('../src/pages/index/index.ux')
const chat = read('../src/pages/chat/chat.ux')
const message = read('../src/pages/message/message.ux')
const settings = read('../src/pages/settings/settings.ux')
const setup = read('../src/pages/setup/setup.ux')
const login = read('../src/pages/login/login.ux')
const about = read('../src/pages/about/about.ux')
const splash = read('../src/pages/splash/splash.ux')
const offline = read('../src/pages/offline/offline.ux')
const manifest = JSON.parse(read('../src/manifest.json'))

const test = (name, fn) => {
  fn()
  console.log('  ok   ' + name)
}

const scriptOf = (page) => page.split('<script>')[1].split('</script>')[0]
const methodOf = (page, name) => {
  const script = scriptOf(page)
  const start = script.indexOf('  ' + name + '(')
  assert.ok(start >= 0, `no ${name}() in the page script`)
  const rest = script.slice(start)
  const end = rest.indexOf('\n  }')
  assert.ok(end > 0, `${name}() has no closing brace`)
  return rest.slice(0, end + 4)
}

test('no page navigates with a bare router.push any more', () => {
  for (const [name, page] of [['index', index], ['chat', chat], ['settings', settings], ['setup', setup], ['login', login]]) {
    assert.ok(!/router\.push\s*\(/.test(page), `pages/${name} still calls router.push`)
  }
})

test('forward navigation is one deferred push, never a replace or retry ladder', () => {
  const navigate = nav.slice(nav.indexOf('export function navigate'), nav.indexOf('export function leave'))
  assert.equal((navigate.match(/setTimeout\(/g) || []).length, 1, 'a single deferred transition')
  assert.match(navigate, /router\.push\(targetOf\(uri, params\)\)/, 'the forward transition is push')
  assert.ok(navigate.indexOf('setTimeout(') < navigate.indexOf('router.push('), 'the push is deferred out of the tap callback')
  assert.ok(!/router\.replace/.test(navigate), 'a failed push must not replace the source page')
  assert.ok(!/PUSH_LADDER|PUSH_VERIFY|PUSH_GIVE_UP|scheduleRetry/.test(nav), 'no delayed retry ladder')
  assert.match(navigate, /onFail/, 'a throwing push still reports itself')
})

test('leaving is one deferred back or replace, with no verification retry', () => {
  const leave = nav.slice(nav.indexOf('export function leave'), nav.indexOf('export function reset'))
  assert.equal((leave.match(/setTimeout\(/g) || []).length, 1, 'a single deferred transition')
  assert.ok(/router\.back\(\)/.test(leave), 'back() is still the first choice')
  assert.ok(/targetOf\(target, params\)/.test(leave), 'the replace fallback carries fallback params')
  assert.ok(/setTimeout/.test(leave.slice(0, leave.indexOf('router.back()'))), 'back is deferred too')
  assert.ok(!/movedTo|scheduleReplace|LEAVE_VERIFY_MS/.test(nav), 'no delayed verification or replace ladder')
  assert.ok(/onFail/.test(leave), 'a throwing transition still tells the page')
  assert.ok(/failMessage/.test(leave), 'and the toast text can be page specific')
})

test('reset clears the stack before replacing after auth/configuration', () => {
  const reset = nav.slice(nav.indexOf('export function reset'))
  assert.equal((reset.match(/setTimeout\(/g) || []).length, 1, 'one deferred transition, no 900ms retry')
  assert.match(reset, /router\.clear\(\)/, 'old settings/login pages must not stay behind home')
  assert.match(reset, /router\.replace\(targetOf\(target, params\)\)/, 'then replace the target')
  assert.ok(reset.indexOf('router.clear()') < reset.indexOf('router.replace('), 'clear happens before replace')
})

test('auth success and settings clear leave no stale page in the stack', () => {
  assert.equal((login.match(/nav\.reset\(ROUTE\.home\)/g) || []).length, 2, 'both login modes reset to home')
  assert.ok(/nav\.reset\(ROUTE\.home\)/.test(scriptOf(setup)), 'setup success resets to home')
  assert.ok(/nav\.reset\(ROUTE\.setup\)/.test(scriptOf(settings)), 'clearing settings resets to setup')
})

test('child pages consume system back; root pages leave it to the system', () => {
  for (const [name, page] of [['chat', chat], ['message', message], ['settings', settings], ['login', login], ['setup', setup], ['about', about]]) {
    const handler = methodOf(page, 'onBackPress')
    assert.match(handler, /return true/, `pages/${name} must consume onBackPress`)
    assert.ok(!/async\s+onBackPress/.test(scriptOf(page)), `pages/${name} onBackPress must stay synchronous`)
  }
  for (const [name, page] of [['index', index], ['splash', splash], ['offline', offline]]) {
    assert.equal(/onBackPress\s*\(/.test(scriptOf(page)), false, `root page ${name} must let the system exit`)
  }
})

test('chat back unwinds keyboard/actions first', () => {
  const handler = methodOf(chat, 'onBackPress')
  assert.match(handler, /if \(this\.editing\)[\s\S]*?this\.stopEdit\(\)[\s\S]*?return true/, 'editing closes the keyboard first')
  assert.match(handler, /this\.actionId > 0[\s\S]*?this\.closeActions\(\)/, 'action sheet closes before leaving')
  assert.match(handler, /this\.replyId > 0[\s\S]*?this\.clearReply\(\)/, 'pending reply clears first')
  assert.match(handler, /this\.goBack\(\)/)
})

test('opening a message pushes one snapshot for both ways back', () => {
  const openDetail = methodOf(chat, 'openDetail')
  assert.match(openDetail, /nav\.navigate\(/, 'forward navigation keeps chat mounted via push')
  assert.match(openDetail, /token: this\.token/, 'fallback params carry the room token')
  assert.match(openDetail, /shared\.chatSnapshot = \{/, 'the chat window is snapshotted')
  for (const field of ['messages:', 'olderCursor:', 'forwardCursor:', 'scrollY:']) {
    assert.ok(openDetail.includes(field), `snapshot missing ${field}`)
  }
  assert.match(openDetail, /this\.visible = true/, 'a dropped push cannot leave chat hidden')
  const back = methodOf(message, 'goBack')
  assert.match(back, /nav\.leave\(ROUTE\.chat, params/, 'detail returns to chat, not home')
  assert.match(back, /token: this\.token/, 'fallback params contain token')
  assert.match(back, /this\.leaving/, 'double back taps are ignored')
})

test('chat restores its snapshot only when rebuilt by the fallback', () => {
  const onInit = methodOf(chat, 'onInit')
  assert.match(onInit, /shared\.chatSnapshot/, 'onInit checks the shared snapshot')
  assert.match(onInit, /this\.messages = Array\.isArray\(snapshot\.messages\)/, 'rows are restored')
  assert.match(onInit, /this\.pendingRestoreScroll =/, 'scroll offset is restored')
  const onShow = methodOf(chat, 'onShow')
  assert.match(onShow, /if \(this\.restoredFromDetail\)[\s\S]*?this\.scrollToOffset\(offset\)/, 'restored page jumps back to its offset')
  assert.match(onShow, /if \(this\.loading \|\| \(!this\.initialised && !this\.receiving\)\) this\.loadInitial\(\)/, 'a normal return does not reload')
  const onChatScroll = methodOf(chat, 'onChatScroll')
  assert.match(onChatScroll, /detail\.scrollY/, 'scroll offset is tracked from the scroll event')
  assert.match(chat, /<scroll id="chat-scroll"[^>]*@scroll="onChatScroll"/, 'the chat list reports scroll events')
  const onBack = methodOf(message, 'onBackPress')
  assert.match(onBack, /this\.goBack\(\)/)
  assert.match(message, /protected: \{[\s\S]*?token: ''[\s\S]*?name: ''/, 'detail page receives fallback token/name')
})

test('no stale navigation generation or cancel wiring remains', () => {
  assert.ok(!/navEpoch|export function (cancel|leaving)|pendingNavigations/.test(nav), 'no legacy cancel/epoch API')
  for (const [name, page] of [['index', index], ['chat', chat], ['settings', settings], ['message', message], ['about', about], ['login', login], ['setup', setup]]) {
    assert.ok(!/nav\.(cancel|leaving)\(/.test(scriptOf(page)), `pages/${name} has no stale ladder wiring`)
  }
})

test('settings, about and login all have a way back and forward through push', () => {
  assert.match(methodOf(index, 'openRoom'), /nav\.navigate\(/)
  assert.match(methodOf(index, 'openSettings'), /nav\.navigate\(/)
  assert.match(methodOf(settings, 'openAbout'), /nav\.navigate\(this, ROUTE\.about/)
  assert.ok(!/prompt\.showToast[\s\S]*Vela Nextcloud Talk/.test(methodOf(settings, 'openAbout')), 'about is a page now, not a toast')
  assert.match(methodOf(settings, 'goBack'), /nav\.leave\(ROUTE\.home\)/)
  assert.match(methodOf(about, 'goBack'), /nav\.leave\(ROUTE\.settings\)/)
  assert.match(methodOf(login, 'goBack'), /nav\.leave\(ROUTE\.home\)/)
  assert.match(scriptOf(login), /this\.stopEdit\(\)/, 'system back in login closes the keyboard first')
  assert.ok(manifest.router.pages['pages/about'], 'about route registered')
})

test('the chat page hands unread + common read to the list, and message count is pageSize', () => {
  const openRoom = methodOf(index, 'openRoom')
  assert.match(openRoom, /token: room\.token, name: room\.name/)
  assert.match(openRoom, /lastCommonRead: room\.lastCommonRead/)
  assert.match(scriptOf(index), /lastCommonReadMessage/, 'room view keeps lastCommonReadMessage')
  const receive = methodOf(chat, 'receive')
  assert.match(receive, /limit: this\.pageSize/, 'limit is configured, not hard coded')
  assert.match(receive, /lastCommonReadId:/, 'common read opt-in parameter is sent')
})

test('the page VM guard still holds for the new About page', () => {
  const keys = new Set([...scriptOf(about).matchAll(/^ {2}([A-Za-z_$][\w$]*)\s*:/gm)].map((match) => match[1]))
  assert.ok(!keys.has('data') || !['protected', 'private', 'public'].some((key) => keys.has(key)), 'about must not mix data and protected/private')
  const pagesDir = new URL('../src/pages/', import.meta.url)
  const dirs = readdirSync(pagesDir).filter((name) => statSync(new URL(name + '/', pagesDir)).isDirectory())
  assert.ok(dirs.includes('about'), 'about page exists')
})

console.log('navigation checks passed')
