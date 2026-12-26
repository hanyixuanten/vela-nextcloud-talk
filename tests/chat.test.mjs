// Run the chat page with a controllable server and Vela timers.
//
// Ordering note (1.0.15): the list is oldest-first, so the newest message is the
// last array element and sits next to the input bar. Every expectation below is
// written in that order; the previous revision was newest-first.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { setImmediate } from 'node:timers/promises'
import fmt from './.build/format.mjs'
import preview from './.build/preview.mjs'
import { labelKeyOf, renderText } from './.build/emoji.mjs'
import {
  splitRows, countRows, tailRows, clipDisplay, trimLastChar, FONT_METRICS
} from './.build/textlayout.mjs'

const script = readFileSync(new URL('../src/pages/chat/chat.ux', import.meta.url), 'utf8')
  .split('<script>')[1].split('</script>')[0]
  // Multi-line `import { a, b } from '...'` blocks included: the page imports
  // the text-layout helpers, and a half-removed import is a SyntaxError.
  .replace(/^import[\s\S]*?from\s+['"][^'"]+['"];?$/gm, '')
  .replace('export default', 'globalThis.page =')
const requests = []
const read = []
const sends = []
const toasts = []
const shared = {}
const navigations = []
let sendFailure = false
// The id the fake server gives the next sent message; 0 keeps the historical
// behaviour (100 for a plain send, 114 for a reply).
let nextSentId = 0
const mutations = []
const mutate = (counts) => mutations.at(-1).resolve(counts)
const edits = []
const deletes = []
const timers = new Map()
let timerId = 0
// The page defers one scroll-to-bottom retry per load (SCROLL_RETRY_MS). It is
// not a poll, so the helpers below keep it out of the poll accounting instead of
// teaching every assertion about it.
const SCROLL_RETRY_MS = 200
const message = (id) => ({ id, message: '文字', timestamp: 100, isReplyable: true })
const ids = (high, low) => Array.from({ length: high - low + 1 }, (_, i) => high - i)
const ascending = (high, low) => ids(high, low).reverse()
const ctx = {
  fmt,
  preview,
  previewPlatform: { createAdapter: () => ({}) },
  // the page's emoji import is stripped with the other import lines
  labelKeyOf,
  renderText,
  splitRows,
  countRows,
  tailRows,
  clipDisplay,
  trimLastChar,
  FONT_METRICS,
  // The page logs its layout probe and its stale-read releases; on the watch
  // those go to the device log, here they would only pollute the test output.
  console: { log() {} },
  state: {},
  // No $app in this sandbox, so sharedOf() falls back to the page-local cache,
  // exactly as it does on a firmware without $def.
  sharedOf: () => shared,
  nav: {
    leave(target, params, onFail, failMessage) {
      if (typeof params === 'function') { onFail = params; params = null }
      navigations.push({ type: 'leave', target, params, failMessage })
    },
    navigate(vm, uri, params, failMessage, onFail) { navigations.push({ uri, params }) },
    reset() {}
  },
  ROUTE: { home: 'pages/index', chat: 'pages/chat', message: 'pages/message' },
  prompt: { showToast: ({ message }) => toasts.push(message) },
  store: {
    load: async () => ({ user: 'alice' }),
    normalizePageSize: (value) => ([8, 12, 16, 24].indexOf(Number(value)) >= 0 ? Number(value) : 12)
  },
  api: {
    REQUEST_TIMEOUT_MS: 20000,
    configure() {},
    getMessages: (token, query) => new Promise((resolve, reject) => requests.push({ token, query, resolve, reject })),
    sendMessage: async (token, text, replyTo) => {
      sends.push({ token, text, replyTo })
      if (sendFailure) throw new Error('offline')
      return message(nextSentId || (replyTo ? 114 : 100))
    },
    setReaction: (token, id, emoji, active) => new Promise((resolve, reject) =>
      mutations.push({ args: [token, id, emoji, active], resolve, reject })),
    editMessage: (token, id, text) => new Promise((resolve, reject) =>
      edits.push({ args: [token, id, text], resolve, reject })),
    deleteMessage: (token, id) => new Promise((resolve, reject) =>
      deletes.push({ args: [token, id], resolve, reject })),
    markRead: async (token, id) => read.push(id)
  },
  setTimeout: (fn, delay) => (timers.set(++timerId, { fn, delay }), timerId),
  clearTimeout: (id) => timers.delete(id)
}
runInNewContext(script, ctx)
const scrollOffsets = []
// Whether the list node exists right now. Sending a message destroys and
// rebuilds the `.main` block (both page states are `if`), so the <scroll> a
// jump was aimed at is gone by the time the answer arrives; the page has to
// survive `$element` returning nothing.
let scrollNodePresent = true
// The page declares its state under `private`, not `data`: a page VM may not
// carry `data` and `protected` at the same time (see chat.ux), and `protected`
// is how the room arrives.
// Just enough i18n to keep the assertions readable: emoji render as names
// (the watch font has no pictographs) and the quote prefix interpolates.
const STRINGS = {
  'emoji.grin': '微笑', 'emoji.joy': '笑哭', 'emoji.like': '赞', 'emoji.heart': '心',
  'emoji.zzz': '睡', 'emoji.other': '表情',
  'chat.quoting': '回复 {name}', 'chat.quotingDeleted': '回复已删除的消息', 'chat.reply': '回复',
  'chat.edit': '编辑', 'chat.editing': '编辑消息', 'chat.save': '保存', 'chat.edited': '已编辑',
  'chat.recall': '撤回', 'chat.confirmRecall': '确认撤回', 'chat.deleted': '消息已删除',
  'chat.recallError': '撤回失败，请重试', 'chat.editError': '编辑失败，请重试',
  'chat.actionExpired': '消息已超过可编辑或撤回的时间', 'chat.actionForbidden': '没有权限操作这条消息',
  'chat.messageGone': '消息不存在或已被删除', 'chat.actionUnsupported': '这条消息不支持该操作',
  'chat.file': '文件', 'chat.loadImage': '点击加载图片', 'chat.imageLoading': '图片加载中…',
  'index.loading': '正在加载…'
}
fmt.setTranslator((key) => STRINGS[key] || key)
const page = Object.assign(ctx.page, ctx.page.private, {
  token: 'tokA',
  $t: (key) => STRINGS[key] || key,
  // The page only ever reaches for the scroll container (scrollTo when it jumps
  // to the newest message or back to the top of history). Anything else is a bug
  // in the page, not a stub to fill in, so it stays undefined.
  $element: (id) => (id === 'chat-scroll' && scrollNodePresent
    ? { scrollTo: ({ top }) => scrollOffsets.push(top) }
    : undefined)
})
const current = () => Array.from(page.messages, (row) => row.id)
const respond = (list, lastGiven = 0, notModified = false, lastCommonRead) => {
  const result = { messages: list.map((item) => (item && typeof item === 'object' ? item : message(item))), lastGiven, notModified }
  if (lastCommonRead !== undefined) result.lastCommonRead = lastCommonRead
  return requests.at(-1).resolve(result)
}
const pollTimers = () => [...timers.entries()].filter(([, timer]) => timer.delay !== SCROLL_RETRY_MS)
// Deferred scroll attempts, which the page chains after every jump.
const scrollTimers = () => [...timers.entries()].filter(([, timer]) => timer.delay === SCROLL_RETRY_MS)
const runScrollTimers = () => {
  for (let round = 0; round < 6; round += 1) {
    const pending = scrollTimers()
    if (!pending.length) return
    for (const [id, { fn }] of pending) {
      timers.delete(id)
      fn()
    }
  }
}
const tick = () => {
  const pending = pollTimers()
  assert.equal(pending.length, 1, 'exactly one poll timer')
  const [id, { fn }] = pending[0]
  timers.delete(id)
  fn()
}

// Each page is its own bundle: app.ux's setTranslator cannot reach this page's
// copy of format.js, so onInit has to wire it.
fmt.setTranslator((key) => key)
page.onInit()
assert.equal(fmt.renderMessage({ message: '👍', messageParameters: {} }), '[赞]',
  'the chat page wires its own format translator')
page.onShow()
await setImmediate()
assert.equal(requests[0].query.limit, 12)
respond(ascending(60, 49), 49)
await setImmediate()
// Oldest first: 49 … 60, with 60 closest to the input bar.
assert.deepEqual(current(), ascending(60, 49))
assert.deepEqual(read, [60])
assert.equal(scrollOffsets.at(-1), 100000, 'a latest load jumps to the bottom of the list')

const older = page.loadOlder()
assert.equal(requests.at(-1).query.lastKnownMessageId, 49, 'prefer the server cursor over a visible ID')
assert.equal(pollTimers().length, 0)
assert.equal(page.loadOlder(), undefined, 'suppress a second read while pending')
respond(ids(48, 37), 37)
await older
assert.equal(pollTimers().length, 0, 'pause polls while browsing history')
// 12 fetched + 12 already on screen, but the window keeps the OLDEST 16 rows.
assert.equal(page.messages.length, 16)
assert.deepEqual(current(), ascending(52, 37))
const more = page.loadOlder()
respond(ids(36, 25)) // fall back to the minimum id if headers are unavailable
await more
assert.deepEqual(current(), ascending(40, 25))
assert.equal(page.olderCursor, 25)
const fail = page.loadOlder()
requests.at(-1).reject(new Error('offline'))
await fail
assert.equal(page.error, 'offline')
assert.equal(page.olderCursor, 25)
const end = page.loadOlder()
respond([], 0, true)
await end
assert.equal(page.olderCursor, 0)
assert.deepEqual(read, [60], 'history does not update read markers')

const latest = page.loadInitial()
respond(ids(60, 49), 49)
await latest
assert.equal(scrollOffsets.at(-1), 100000, 'back to latest scrolls to the newest row')
assert.equal(page.browsingHistory, false)
page.setDraft('hello')
await page.send()
assert.equal(current().at(-1), 100, 'a sent message is the last (newest) row')
tick()
assert.equal(requests.at(-1).query.lastKnownMessageId, 60)
assert.equal(requests.at(-1).query.lookIntoFuture, true)
assert.equal(pollTimers().length, 0, 'no next poll timer until the active request finishes')
respond([61, 62, 100], 100)
await setImmediate()
assert.deepEqual(current().slice(-4), [60, 61, 62, 100])
assert.equal(current().filter((id) => id === 100).length, 1)
tick()
respond(ids(112, 101), 112)
await setImmediate()
assert.equal(current().length, 16)
assert.equal(page.olderCursor, current()[0], 'recompute the history cursor after evicting old rows')
// The 2000-character limit applies to what is *drawn* now: the emoji became
// 「[表情]」 first, and a clip inside a label drops the orphaned 「[」.
assert.equal(page.toView({ ...message(113), message: 'a'.repeat(1999) + '🙂' }).text, 'a'.repeat(1999) + '…')

tick()
page.onHide()
respond([113], 113)
await setImmediate()
assert.equal(pollTimers().length, 0)
assert.equal(current().at(-1), 112)
assert.deepEqual(read, [60, 60, 100, 112], 'late replies after hide do not mark read')
console.log('  ok   chat page bounds history, resumes polling, and ignores background replies')
assert.deepEqual(sends, [{ token: 'tokA', text: 'hello', replyTo: undefined }])

page.onShow()
await setImmediate()
const replyHistory = page.loadOlder()
requests.at(-1).resolve({ messages: [
  { ...message(48), message: '  first\n' + 'x'.repeat(41) + '🙂tail' },
  { ...message(47), isReplyable: false },
  { ...message(46), systemMessage: 'user_added' }
], lastGiven: 46 })
await replyHistory
for (const id of [999, 47, 46]) page.selectReply(id)
assert.equal(page.replyId, 0)
page.selectReply(48)
assert.equal(page.replySummary, 'first ' + 'x'.repeat(41) + '…')
assert.equal(page.editing, false, 'long press selects without opening the keyboard')
page.startReply()
page.setDraft(' got it ')
page.clearReply()
assert.equal(page.replySummary, '')
assert.equal(page.draft, ' got it ')
assert.equal(page.editing, false, 'canceling the quote returns to read-only history')
page.selectReply(48)
page.startReply()
sendFailure = true
const failedReply = page.send()
page.clearReply()
assert.equal(page.send(), undefined, 'ignore a second tap while sending')
await failedReply
assert.deepEqual(toasts, ['offline'])
assert.equal(page.replyId, 48)
assert.equal(page.draft, ' got it ')
assert.equal(page.editing, true)
assert.equal(sends.length, 2, 'failed replies are not automatically resent')
sendFailure = false
await page.send()
assert.equal(page.replyId, 0)
assert.equal(page.draft, '')
assert.deepEqual(sends.slice(1), [
  { token: 'tokA', text: 'got it', replyTo: 48 },
  { token: 'tokA', text: 'got it', replyTo: 48 }
])
assert.equal(requests.at(-1).query.lastKnownMessageId, 0, 'a successful history reply returns to the latest page')
respond([114, 112], 112)
await setImmediate()
assert.deepEqual(current(), [112, 114])
assert.equal(page.browsingHistory, false)
console.log('  ok   quote selection is bounded and reply failures preserve the draft for manual retry')

const visibleRow = () => page.messages.find((row) => row.id === 114)
page.selectMessage(114)
assert.equal(page.actionId, 114)
assert.equal(page.replyId, 0, 'long press opens actions but does not select a reply')
page.openPicker()
assert.deepEqual(Array.from(page.pickerChoices, (item) => item.label), ['赞', '心', '笑哭'])
assert.equal(page.toggleReaction('💤'), undefined)
const add = page.toggleReaction('👍')
assert.deepEqual(mutations.at(-1).args, ['tokA', 114, '👍', true])
assert.equal(page.pollOnce(), undefined, 'no concurrent read during a reaction mutation')
assert.equal(page.toggleReaction('👍'), undefined)
mutate({ '👍': 100, '💤': 400 })
await add
// Every emoji the server reports is displayed, not just the three this watch
// can send, sorted by count — 💤 came from another client and used to vanish.
assert.equal(visibleRow().reactionSummary, '睡99+  赞•99+')
assert.deepEqual(Array.from(visibleRow().reactionSelf), ['👍'])
assert.equal(pollTimers().length, 1)
page.selectMessage(114)
page.openPicker()
assert.equal(page.pickerChoices[0].label, '赞 -')
const remove = page.toggleReaction('👍')
assert.deepEqual(mutations.at(-1).args, ['tokA', 114, '👍', false])
mutations.at(-1).reject(new Error('read only'))
await remove
assert.equal(visibleRow().reactionSummary, '睡99+  赞•99+')
assert.equal(toasts.at(-1), 'read only')
page.selectMessage(114)
page.openPicker()
const retry = page.toggleReaction('👍')
mutate({})
await retry
assert.equal(visibleRow().reactionSummary, '')
assert.equal(visibleRow().reactionMask, 0)

const before = current()
const readsBefore = read.length
const pollReactions = page.pollOnce()
requests.at(-1).resolve({ messages: [
  { id: 116, systemMessage: 'reaction_revoked', parent: { id: 114, reactions: { '❤️': 2 } } },
  { id: 115, systemMessage: 'reaction', parent: { id: 114, reactions: { '👍': 1 }, reactionsSelf: ['👍'] } },
  { id: 117, systemMessage: 'reaction_deleted', parent: { id: 999, deleted: true } }
], lastGiven: 117 })
await pollReactions
assert.deepEqual(current(), before, 'reaction events do not occupy message slots')
assert.equal(read.length, readsBefore)
assert.equal(visibleRow().reactionSummary, '心2')
assert.equal(visibleRow().text, '文字')
tick()
assert.equal(requests.at(-1).query.lastKnownMessageId, 117)
respond([], 0, true)
await setImmediate()
page.selectMessage(114)
page.replyToSelection()
assert.equal(page.replyId, 114)
assert.equal(page.editing, true)
page.onHide()
console.log('  ok   watch adds, removes and syncs bounded reactions without inserting event rows')

// ------------------------------------------------ long messages: preview + detail
// The bubble is a four-row preview; anything longer gets a 展开全文 line that
// opens pages/message with the full text. The split is estimated, so these are
// the properties that matter: never an empty array, no row wildly over budget,
// newlines preserved, four rows max with an ellipsis, and a `more` flag exactly
// when the text needs more rows than the preview shows.
const CJK = '字'
const latin = 'abcdefghij'
// Rows come from the page's VM realm, so compare copies, not the arrays.
const rowsOf = (text) => Array.from(page.toView({ id: 900, message: text, timestamp: 1 }).rows)
const moreOf = (text) => page.toView({ id: 900, message: text, timestamp: 1 }).more

const short = rowsOf('文字')
assert.equal(short.length, 1, 'a short message is one row')
assert.equal(short[0], '文字')
assert.equal(moreOf('文字'), false, 'a short message needs no 展开全文')

const long = rowsOf(CJK.repeat(120))
assert.ok(long.length > 1, 'a 120-glyph message wraps')
assert.ok(long.length <= 4, 'no message previews more than 4 rows (four template slots)')
for (const row of long) assert.ok(Array.from(row).length <= 16, `row too wide: ${row}`)
assert.equal(moreOf(CJK.repeat(120)), true, 'a long message offers 展开全文')

const latinRows = rowsOf(latin.repeat(10))
assert.ok(latinRows.length > 1, 'latin text wraps too')

const newlines = rowsOf('第一行\n第二行')
assert.deepEqual(newlines, ['第一行', '第二行'], 'an explicit newline starts a new row')

const capped = rowsOf(CJK.repeat(400))
assert.equal(capped.length, 4, 'a huge message is capped at 4 preview rows')
assert.ok(capped[3].endsWith('…'), 'the capped row says it was cut')
console.log('  ok   the message body is a four-row preview with a 展开全文 affordance')

// The detail page is opened from that line and must receive the full text (not
// the preview), plus the shared fallback the params-less ladder rung needs.
page.onShow()
await setImmediate()
page.selectMessage(114)
page.openDetail(114)
const nav = navigations.at(-1)
assert.equal(nav.uri, 'pages/message')
assert.equal(nav.params.text, '文字')
assert.equal(typeof nav.params.meta, 'string')
console.log('  ok   the 展开全文 line opens pages/message with the full text')

// ------------------------------------------------------- quote replies, on screen
// A reply renders the original inside its bubble. Talk hands the full parent
// over with the message; a deleted original arrives as a stub.
const quoteOf = (view) => ({ quoted: view.quoted, meta: view.quoteMeta, text: view.quoteText })
assert.deepEqual(
  quoteOf(page.toView({
    id: 300,
    message: '收到',
    timestamp: 5,
    parent: { id: 114, message: '原文', actorDisplayName: 'Bob', timestamp: 1 }
  })),
  { quoted: true, meta: '回复 Bob', text: '原文' }
)
assert.deepEqual(
  quoteOf(page.toView({ id: 301, message: '收到', timestamp: 5, parent: { id: 114, deleted: true } })),
  { quoted: true, meta: '回复已删除的消息', text: '' },
  'a deleted original still marks the bubble as a reply'
)
assert.equal(page.toView({ id: 302, message: 'hi', timestamp: 5 }).quoted, false, 'a plain message has no quote box')
console.log('  ok   a reply displays the quoted original, deleted originals included')

// Sending a reply: draft and target are cleared, the new row carries the quote
// even when the send response omits `parent` (filled in from the row replied
// to), and the list ends up at the newest row.
page.onHide()
page.visible = true
page.setDraft('收到')
page.selectReply(114)
assert.equal(page.replyId, 114)
nextSentId = 200
scrollNodePresent = false // the send rebuilds `.main`; the old node is gone
await page.send()
const sentRow = page.messages.find((row) => row.id === 200)
assert.ok(sentRow, 'the sent message is inserted')
assert.equal(sentRow.quoteText, '文字', 'the quote falls back to the row that was replied to')
assert.equal(page.replyId, 0)
assert.equal(page.draft, '')
assert.equal(scrollOffsets.at(-1) === 100000, true, 'the jump happened before the list was rebuilt')
const jumpsBefore = scrollOffsets.length
scrollNodePresent = true
runScrollTimers()
assert.ok(scrollOffsets.length > jumpsBefore, 'the rebuild is followed by another jump')
assert.equal(scrollOffsets.at(-1), 100000, 'the retries land on the newest row, not the oldest')
nextSentId = 0
page.onHide()
page.visible = true
console.log('  ok   sending scrolls to the newest row even though the list node is rebuilt')

// ------------------------------------------------------------- emoji on the watch
// The keyboard has no emoji keys, so the sheet is the only way to send one; the
// inserted glyph goes through setDraft, i.e. the same path as a keypress.
page.startEdit()
assert.equal(page.emojiOpen, false, 'the keyboard wins by default')
page.toggleEmoji()
assert.equal(page.emojiOpen, true)
assert.equal(page.emojiPage, 0)
page.emojiPageNext()
assert.equal(page.emojiPage, 1)
assert.equal(page.emojiPageLabel, '2/4')
page.emojiPagePrev()
page.emojiPagePrev()
assert.equal(page.emojiPage, 3, 'paging wraps backwards')
page.emojiPageNext()
assert.equal(page.emojiPage, 0, 'paging wraps forwards')
page.insertEmoji('👍')
page.insertEmoji('❤️')
assert.equal(page.draft, '👍❤️')
// The codepoints stay in the draft (they are what the server stores); only the
// preview is spelled out, because the watch font draws a box for both.
assert.equal(page.draftView, '[赞][心]')
page.toggleEmoji()
assert.equal(page.emojiOpen, false, 'the same button brings the keyboard back')
page.stopEdit()
assert.equal(page.emojiOpen, false, 'closing the editor closes the sheet')
assert.equal(page.draft, '👍❤️', 'the draft survives closing the editor')
// Emoji are two units wide, like a CJK glyph: a row of them must wrap, not
// overflow the 362px text box (this is what glyphCost() is for).
// A pictograph in a message is drawn as its name, so a phone's 😀 is not an
// empty box on the watch — in the bubble, the quote and the list preview alike.
assert.equal(page.toView({ id: 910, message: '好的👍', timestamp: 5 }).text, '好的[赞]')
assert.equal(
  page.toView({ id: 911, message: '收到', timestamp: 5, parent: { id: 114, message: '好😀', actorDisplayName: 'Bob' } }).quoteText,
  '好[微笑]',
  'the quoted original is spelled out too'
)
const emojiRows = splitRows('🙂'.repeat(40), 23)
assert.ok(emojiRows.length > 1, 'a run of emoji wraps')
for (const row of emojiRows) assert.ok(Array.from(row).length <= 16, `row too wide: ${row}`)
assert.deepEqual(Array.from(splitRows('a🙂b', 23)), ['a🙂b'], 'a variation selector does not cost a slot')
console.log('  ok   the emoji sheet feeds the draft and emoji are measured as wide glyphs')

// --------------------------------------------------------- read state: display
// The count the room arrived with is shown in the header and cleared as soon as
// the read marker is accepted, so the list badge cannot stay stale.
page.onShow()
await setImmediate()
page.unread = 3
const readClear = page.loadInitial()
respond(ascending(215, 204), 204)
await readClear
assert.equal(page.unread, 0, 'an accepted read marker clears the header count')
assert.equal(read.at(-1), 215)
console.log('  ok   the unread count shows on arrival and drops when the read marker lands')

// ------------------------------------------- configurable page size + preview
// The configured number of messages per request is also the window floor:
// asking for 24 must not leave only the old 16-row window on screen.
page.pageSize = 24
const bigPage = page.loadInitial()
assert.equal(requests.at(-1).query.limit, 24, 'the request uses the configured page size')
respond(ascending(20, 1), 1)
await bigPage
assert.equal(page.messages.length, 20, 'the window grows to keep the larger page')
page.pageSize = 12
page.onHide()
page.visible = true
console.log('  ok   the configured message count drives the request limit and the window')

// -------------------------------------------------------- composer preview
page.startEdit()
page.setDraft('第一行信息\n第二行信息\n第三行信息最新内容')
assert.equal(page.draftRows.length, 2, 'only the last two visual rows are previewed')
assert.equal(page.draftRows[0].startsWith('…'), true, 'omitted older text is marked at the front')
assert.equal(page.draftRows[1], '第三行信息最新内容', 'the newest line is visible in full')
assert.equal(page.draftView, page.draftRows.join('\n'))
page.setDraft('x'.repeat(100) + 'LATEST')
assert.equal(page.draftRows.length, 2)
assert.equal(page.draftRows[1].includes('LATEST'), true, 'the tail of a long wrapped line stays visible')
assert.equal(page.draftRows[0].startsWith('…'), true)
page.setDraft('')
assert.deepEqual(Array.from(page.draftRows), [], 'empty draft shows the placeholder again')
page.stopEdit()
console.log('  ok   the composer preview shows the latest two visual rows with a leading ellipsis')

// ------------------------------------------------------- common read status
const selfMessage = (id, text) => ({
  id,
  message: text,
  timestamp: 1,
  actorId: 'alice',
  actorDisplayName: 'Alice',
  messageType: 'comment',
  isReplyable: true
})
const otherMessage = (id, text) => ({
  id,
  message: text,
  timestamp: 1,
  actorId: 'bob',
  actorDisplayName: 'Bob',
  messageType: 'comment',
  isReplyable: true
})
assert.equal(page.toView(selfMessage(500, 'hidden')).showRead, false, 'no read line before a header proved support')
page.commonReadKnown = false
page.commonReadId = 0
const withReads = page.loadInitial()
assert.equal(requests.at(-1).query.lastCommonReadId, 0, 'first request opts in with 0')
respond([selfMessage(230, 'mine new'), otherMessage(229, 'theirs'), selfMessage(228, 'mine old')], 230, false, 228)
await withReads
assert.equal(page.commonReadKnown, true, 'a header enables the read line')
assert.equal(page.commonReadId, 228)
const ownNew = page.messages.find((row) => row.id === 230)
const ownOld = page.messages.find((row) => row.id === 228)
const theirs = page.messages.find((row) => row.id === 229)
assert.equal(ownNew.showRead, true)
assert.equal(ownNew.read, false, 'a message past the common read marker is unread')
assert.equal(ownOld.read, true, 'an own message at/before the marker is read')
assert.equal(theirs.showRead, false, 'other people messages never get the own-read line')
const updateReads = page.pollOnce()
assert.equal(requests.at(-1).query.lastCommonReadId, 228, 'later polls send the last seen common read id')
respond([], 0, true, 230)
await updateReads
assert.equal(page.messages.find((row) => row.id === 230).read, true, 'a newer common-read header advances own rows')
assert.equal(page.commonReadKnown, true)
console.log('  ok   common read header marks own messages read/unread and opts in on every request')

// ------------------------------------------------- detail snapshot before push
page.visible = true
page.editing = false
page.messages = [page.toView(selfMessage(300, 'a long message'))]
page.lastScrollY = 137
page.openDetail(300)
assert.equal(shared.chatSnapshot.token, 'tokA')
assert.equal(shared.chatSnapshot.messages.length, 1)
assert.equal(shared.chatSnapshot.scrollY, 137)
const detailNav = navigations.at(-1)
assert.equal(detailNav.uri, 'pages/message')
assert.equal(detailNav.params.token, 'tokA')
assert.equal(!navigations.some((entry) => entry.params && entry.params.token === ''), true)
console.log('  ok   opening a detail page snapshots the chat window and carries room params')

// A new chat VM restores the shared snapshot when the detail page had to fall
// back to replace(chat, params): no message request, same rows, same offset.
const restoreTimers = new Map()
const restoreRequests = []
const restoreScrolls = []
const restoreShared = { chatSnapshot: shared.chatSnapshot }
const restoreCtx = Object.assign({}, ctx, {
  state: {},
  sharedOf: () => restoreShared,
  api: {
    REQUEST_TIMEOUT_MS: 20000,
    configure() {},
    getMessages: (token, query) => {
      restoreRequests.push({ token, query })
      return Promise.reject(new Error('restore must not reload'))
    },
    sendMessage: async () => { throw new Error('unexpected send') },
    setReaction: async () => { throw new Error('unexpected reaction') },
    markRead: async () => undefined
  },
  setTimeout: (fn, delay) => (restoreTimers.set(++timerId, { fn, delay }), timerId),
  clearTimeout: (id) => restoreTimers.delete(id)
})
const restoredPage = runInNewContext(script, restoreCtx)
const page2 = Object.assign(restoredPage, restoredPage.private, {
  token: 'tokA',
  name: 'Room',
  $t: (key) => STRINGS[key] || key,
  $element: (id) => (id === 'chat-scroll' ? { scrollTo: ({ top }) => restoreScrolls.push(top) } : undefined)
})
shared.chatSnapshot = null
page2.onInit()
page2.onShow()
await setImmediate()
await setImmediate()
assert.equal(restoreRequests.length, 0, 'a restored chat does not call getMessages')
assert.deepEqual(Array.from(page2.messages, (row) => row.id), [300])
assert.equal(page2.olderCursor, 230, 'history cursor is restored')
assert.equal(page2.browsingHistory, false)
assert.ok(restoreScrolls.includes(137), 'the saved scroll offset is reapplied')
assert.equal(restoreShared.chatSnapshot, null, 'the snapshot is consumed once')
assert.equal(Array.from(restoreTimers.values()).some((timer) => timer.delay === 15000), true, 'polling resumes')
console.log('  ok   a replace-fallback chat restores the snapshot rows and scroll offset without reloading')

// ------------------------------------------------------- recall and edit
const ownRaw = {
  id: 400,
  actorId: 'alice',
  actorDisplayName: 'Alice',
  message: '👍 原句',
  timestamp: 100,
  messageType: 'comment',
  isReplyable: true
}
const resetMain = () => {
  page.onHide()
  page.visible = true
  page.initialised = true
  page.browsingHistory = false
  page.editing = false
  page.editId = 0
  page.deleting = false
  page.sending = false
  page.receiving = false
  page.reacting = false
  page.error = ''
  page.closeActions()
  page.setDraft('')
  page.messages = []
  page.draftBeforeEdit = ''
  page.scrollBeforeEdit = 0
  page.forwardCursor = 0
}

resetMain()
const ownView = page.toView(ownRaw)
assert.equal(ownView.mine, true)
assert.equal(ownView.editable, true)
assert.equal(ownView.deletable, true)
assert.equal(ownView.editText, '👍 原句', 'editing keeps the raw codepoints, not the rendered emoji name')
assert.equal(ownView.text, '[赞] 原句')
assert.equal(ownView.edited, false)
for (const [label, raw] of [
  ['someone else', { ...ownRaw, actorId: 'bob', actorDisplayName: 'Bob' }],
  ['a system row', { ...ownRaw, systemMessage: 'user_added' }],
  ['a deleted row', { ...ownRaw, messageType: 'comment_deleted', message: '{}' }],
  ['a rich-object share', { ...ownRaw, message: '{file}', messageParameters: { file: { name: 'a.pdf' } } }],
  ['a message over the window', { ...ownRaw, message: 'x'.repeat(2001) }]
]) {
  const view = page.toView(raw)
  assert.equal(view.editable, false, label + ' is not editable')
}
const otherView = page.toView({ ...ownRaw, actorId: 'bob', actorDisplayName: 'Bob' })
assert.equal(otherView.deletable, false, 'only own messages can be recalled')
const historyEdited = page.toView({ ...ownRaw, lastEditTimestamp: 195 })
assert.equal(historyEdited.edited, true)
assert.ok(historyEdited.meta.includes('已编辑'), 'edited messages carry a marker in the meta line')
const historyDeleted = page.toView({ ...ownRaw, messageType: 'comment_deleted', message: '{}' })
assert.equal(historyDeleted.text, '消息已删除')
assert.equal(historyDeleted.editable, false)
assert.equal(historyDeleted.deletable, false)
assert.equal(historyDeleted.replyable, false)
assert.equal(historyDeleted.reactable, false)
assert.equal(historyDeleted.showRead, false, 'deleted own rows never show the read marker')
assert.equal(page.actionError({ status: 400, message: 'Bad Request' }, 'chat.editError'), '消息已超过可编辑或撤回的时间')
assert.equal(page.actionError({ status: 405, message: 'Method Not Allowed' }, 'chat.recallError'), '这条消息不支持该操作')
assert.equal(page.actionError(new Error('offline'), 'chat.editError'), 'offline')
console.log('  ok   own plain messages expose edit/recall; rich, deleted and foreign rows do not')

resetMain()
page.messages = [page.toView(ownRaw)]
page.lastScrollY = 42
page.setDraft('原来的草稿')
page.selectMessage(400)
assert.equal(page.actionId, 400)
assert.equal(page.actionEditable, true)
assert.equal(page.actionDeletable, true)
page.editSelection()
assert.equal(page.actionId, 0, 'choosing edit closes the action bar')
assert.equal(page.editing, true)
assert.equal(page.editId, 400)
assert.equal(page.replyId, 0)
assert.equal(page.draft, '👍 原句')
assert.equal(page.draftBeforeEdit, '原来的草稿')
assert.ok(page.draftView.includes('[赞] 原句'), 'the composer preview names emoji while the draft keeps the source')
page.setDraft('改后的内容')
const beforeEdit = edits.length
const saving = page.send()
assert.equal(edits.length, beforeEdit + 1)
assert.deepEqual(edits.at(-1).args, ['tokA', 400, '改后的内容'])
assert.equal(page.send(), undefined, 'a second tap is ignored while saving')
edits.at(-1).resolve({
  id: 500,
  systemMessage: 'message_edited',
  parent: { ...ownRaw, message: '改后的内容', lastEditTimestamp: 1700000000 }
})
await saving
const editedRow = page.messages.find((row) => row.id === 400)
assert.equal(editedRow.text, '改后的内容')
assert.equal(editedRow.edited, true)
assert.ok(editedRow.meta.includes('已编辑'))
assert.equal(page.editing, false)
assert.equal(page.editId, 0)
assert.equal(page.draft, '')
assert.equal(page.messages.length, 1, 'an edit updates the row instead of inserting the system event')
assert.equal(scrollOffsets.at(-1), 42, 'finishing an edit returns to the pre-edit scroll offset')
console.log('  ok   editing prefills the raw message, saves through PUT, and updates the row in place')

resetMain()
page.messages = [page.toView({ ...ownRaw, id: 401, message: '原文' })]
page.lastScrollY = 77
page.setDraft('要保留的草稿')
page.selectMessage(401)
page.editSelection()
assert.equal(page.draft, '原文')
page.setDraft('改了一半')
const failingEdit = page.send()
edits.at(-1).reject(new Error('offline'))
await failingEdit
assert.equal(page.editing, true, 'a failed edit keeps the composer open')
assert.equal(page.editId, 401)
assert.equal(page.draft, '改了一半', 'a failed edit keeps the draft for retry')
assert.equal(page.messages[0].text, '原文', 'the row is untouched when the edit fails')
assert.equal(toasts.at(-1), 'offline')
page.stopEdit()
assert.equal(page.editing, false)
assert.equal(page.editId, 0)
assert.equal(page.draft, '要保留的草稿', 'canceling an edit restores the pre-edit draft')
assert.equal(scrollOffsets.at(-1), 77, 'canceling an edit restores the pre-edit scroll offset')
console.log('  ok   a failed edit is retryable and canceling restores the draft and scroll position')

resetMain()
page.messages = [page.toView(ownRaw)]
page.selectMessage(400)
const beforeDelete = deletes.length
assert.equal(page.deleteSelection(), undefined, 'recall needs the confirmation tap first')
assert.equal(deletes.length, beforeDelete)
page.armDelete()
assert.equal(page.actionConfirmDelete, true)
assert.equal(page.actionId, 400)
const recalling = page.deleteSelection()
assert.equal(deletes.length, beforeDelete + 1)
assert.deepEqual(deletes.at(-1).args, ['tokA', 400])
assert.equal(page.actionId, 0, 'sending the recall closes the action bar')
deletes.at(-1).resolve({
  id: 501,
  systemMessage: 'message_deleted',
  parent: { ...ownRaw, messageType: 'comment_deleted', message: '{}' }
})
await recalling
const recalledRow = page.messages.find((row) => row.id === 400)
assert.equal(recalledRow.text, '消息已删除')
assert.equal(recalledRow.editable, false)
assert.equal(recalledRow.deletable, false)
assert.equal(recalledRow.reactable, false)
assert.equal(recalledRow.replyable, false)
assert.equal(recalledRow.reactionSummary, '')
assert.equal(page.messages.length, 1, 'recall keeps a deleted placeholder instead of adding an event row')
assert.equal(page.deleting, false)
console.log('  ok   recall requires a confirmation tap, then replaces the row with the deleted placeholder')

resetMain()
page.messages = [page.toView(ownRaw)]
page.selectMessage(400)
page.armDelete()
const failingDelete = page.deleteSelection()
deletes.at(-1).reject(new Error('read only'))
await failingDelete
assert.equal(page.messages[0].text, '[赞] 原句', 'a failed recall leaves the message untouched')
assert.equal(page.messages[0].deletable, true)
assert.equal(toasts.at(-1), 'read only')
assert.equal(page.deleting, false)
console.log('  ok   a failed recall surfaces the error and keeps the message')

resetMain()
page.messages = [
  page.toView(ownRaw),
  page.toView({ ...ownRaw, id: 402, message: '第二条' })
]
page.forwardCursor = 402
page.selectMessage(402)
const readsBeforeSync = read.length
const syncing = page.pollOnce()
requests.at(-1).resolve({
  messages: [
    { id: 600, systemMessage: 'message_edited', parent: { ...ownRaw, message: '同步改', lastEditTimestamp: 1700000001 } },
    { id: 601, systemMessage: 'message_deleted', parent: { ...ownRaw, id: 402, messageType: 'comment_deleted' } }
  ],
  lastGiven: 601
})
await syncing
assert.deepEqual(current(), [400, 402], 'edit/delete events do not occupy timeline rows')
const syncedEdit = page.messages.find((row) => row.id === 400)
assert.equal(syncedEdit.text, '同步改')
assert.equal(syncedEdit.edited, true)
assert.ok(syncedEdit.meta.includes('已编辑'))
assert.equal(page.messages.find((row) => row.id === 402).text, '消息已删除')
assert.equal(read.length, readsBeforeSync, 'edit/delete events do not advance the read marker')
assert.equal(page.forwardCursor, 601)
assert.equal(page.actionId, 0, 'polling a deletion closes the action bar for that row')
console.log('  ok   polled edit/delete events update existing rows without inserting events or advancing read state')
