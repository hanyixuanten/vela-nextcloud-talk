// Chat thumbnail orchestration and the pages/image viewer.
//
// The real preview manager runs against a fake platform adapter: no network,
// no watch. Chat and image pages are executed from their <script> blocks in a
// Node VM with the same injection style as tests/chat.test.mjs.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import fmt from './.build/format.mjs'
import preview from './.build/preview.mjs'
import previewPlatform from './.build/preview-platform.mjs'
import { labelKeyOf, renderText } from './.build/emoji.mjs'
import {
  splitRows, countRows, tailRows, clipDisplay, trimLastChar, FONT_METRICS
} from './.build/textlayout.mjs'

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8')
const scriptOf = (path) => read(path)
  .split('<script>')[1].split('</script>')[0]
  .replace(/^import[\s\S]*?from\s+['"][^'"]+['"];?$/gm, '')
  .replace('export default', 'globalThis.page =')

let passed = 0
let failed = 0
async function test(name, fn) {
  try {
    await fn()
    passed += 1
    console.log('  ok   ' + name)
  } catch (err) {
    failed += 1
    console.log('  FAIL ' + name)
    console.log('       ' + ((err && err.stack) || err))
  }
}

const flush = async (rounds = 6) => {
  for (let i = 0; i < rounds; i += 1) await new Promise((resolve) => setImmediate(resolve))
}

const STRINGS = {
  'chat.deleted': '消息已删除',
  'chat.file': '文件',
  'chat.loadImage': '点击加载图片',
  'chat.imageLoading': '图片加载中…',
  'chat.quoting': '回复 {name}',
  'chat.quotingDeleted': '回复已删除的消息',
  'chat.edited': '已编辑',
  'chat.backfailed': '返回失败，请重试',
  'chat.reply': '回复',
  'common.openFailed': '打不开，请重试',
  'image.title': '图片预览',
  'image.loading': '正在加载图片…',
  'image.failed': '图片预览加载失败',
  'image.unsupported': '暂不支持该图片格式',
  'image.tooLarge': '图片预览过大',
  'index.loading': '正在加载…'
}
fmt.setTranslator((key) => STRINGS[key] || key)

const SETTINGS = {
  mode: 'account',
  baseUrl: 'https://cloud.example.com',
  user: 'alice',
  appPassword: 'app-pass-word'
}

function deferred() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

function makeAdapter() {
  const calls = { fetch: [], ensureDir: [], copy: [], remove: [], size: [], cleanup: [] }
  const sizes = Object.create(null)
  const pending = []
  let inFlight = 0
  let maxInFlight = 0
  const adapter = {
    calls,
    pending,
    sizes,
    get inFlight() { return inFlight },
    get maxInFlight() { return maxInFlight },
    fetchFile(options) {
      calls.fetch.push(options)
      inFlight += 1
      maxInFlight = Math.max(maxInFlight, inFlight)
      const d = deferred()
      pending.push({ options, d })
      return d.promise
    },
    ensureDir(uri) {
      calls.ensureDir.push(uri)
      return Promise.resolve()
    },
    copyFile(src, dst) {
      calls.copy.push({ src, dst })
      sizes[dst] = sizes[src] || 40
      return Promise.resolve(dst)
    },
    removeFile(uri) {
      calls.remove.push(uri)
      delete sizes[uri]
      return Promise.resolve(true)
    },
    fileSize(uri) {
      calls.size.push(uri)
      return Promise.resolve(sizes[uri] || 0)
    },
    cleanupDir(uri) {
      calls.cleanup.push(uri)
      return Promise.resolve(true)
    },
    resolve(index, response, tempSize) {
      const record = pending[index]
      assert.ok(record, 'pending fetch ' + index)
      if (response && response.uri && tempSize !== undefined) sizes[response.uri] = tempSize
      inFlight = Math.max(0, inFlight - 1)
      record.d.resolve(response)
    },
    reject(index, err) {
      const record = pending[index]
      assert.ok(record, 'pending fetch ' + index)
      inFlight = Math.max(0, inFlight - 1)
      record.d.reject(err)
    }
  }
  return adapter
}

const okResponse = (uri, over) => ({
  code: 200,
  headers: { 'Content-Type': 'image/png', 'Content-Length': '40' },
  uri: uri,
  ...(over || {})
})

const fileParam = (id, over) => Object.assign({
  type: 'file',
  id: id,
  name: 'img' + id + '.png',
  mimetype: 'image/png',
  size: 1000 + id,
  path: '/Photos/img' + id + '.png',
  link: 'https://cloud.example.com/s/Share' + id,
  etag: 'e' + id,
  'preview-available': 'yes',
  width: 120,
  height: 80
}, over || {})

const message = (id, text, params, over) => Object.assign({
  id: id,
  actorId: 'bob',
  actorDisplayName: 'Bob',
  message: text,
  messageParameters: params || {},
  messageType: 'comment',
  timestamp: 100 + id,
  isReplyable: true
}, over || {})

const imageMessage = (id) => message(id, '{file}', { file: fileParam(id) })

function makeChatContext(adapter, settings, shared) {
  const requests = []
  const navigations = []
  const timers = new Map()
  let timerId = 0
  const ctx = {
    fmt,
    preview,
    previewPlatform: { createAdapter: () => adapter },
    labelKeyOf,
    renderText,
    splitRows,
    countRows,
    tailRows,
    clipDisplay,
    trimLastChar,
    FONT_METRICS,
    console: { log() {} },
    state: {},
    sharedOf: () => shared,
    nav: {
      leave(target, params, onFail, failMessage) {
        if (typeof params === 'function') { onFail = params; params = null }
        navigations.push({ type: 'leave', target, params, failMessage })
      },
      navigate(vm, uri, params, failMessage, onFail) {
        navigations.push({ type: 'navigate', target: uri, params, failMessage })
      },
      reset() {}
    },
    ROUTE: { home: 'pages/index', chat: 'pages/chat', message: 'pages/message', image: 'pages/image' },
    prompt: { showToast: ({ message }) => { throw new Error('unexpected toast: ' + message) } },
    store: {
      load: async () => settings,
      normalizePageSize: (value) => ([8, 12, 16, 24].indexOf(Number(value)) >= 0 ? Number(value) : 12)
    },
    api: {
      REQUEST_TIMEOUT_MS: 20000,
      configure() {},
      getMessages(token, query) {
        return new Promise((resolve, reject) => requests.push({ token, query, resolve, reject }))
      },
      sendMessage: async () => { throw new Error('unexpected send') },
      setReaction: async () => { throw new Error('unexpected reaction') },
      editMessage: async () => { throw new Error('unexpected edit') },
      deleteMessage: async () => { throw new Error('unexpected delete') },
      markRead: async () => undefined
    },
    setTimeout: (fn, delay) => {
      timers.set(++timerId, { fn, delay })
      return timerId
    },
    clearTimeout: (id) => timers.delete(id)
  }
  runInNewContext(scriptOf('../src/pages/chat/chat.ux'), ctx)
  const page = Object.assign(ctx.page, ctx.page.private, {
    token: 'tokA',
    $t: (key) => STRINGS[key] || key,
    $element: () => undefined
  })
  return { page, requests, navigations, timers }
}

// ---------------------------------------------------------------- chat page
await test('chat shows file names/captions, auto-loads only newest 4 with concurrency 2, and falls back on errors', async () => {
  const adapter = makeAdapter()
  const shared = {}
  const { page, requests, navigations } = makeChatContext(adapter, SETTINGS, shared)
  page.onInit()
  page.onShow()
  await flush()
  assert.equal(requests.length, 1, 'first page load is requested')
  const rowOf = (id) => page.messages.find((row) => row.id === id)

  const list = []
  for (let id = 1; id <= 6; id += 1) list.push(imageMessage(id))
  list.push(message(7, '{file}', { file: fileParam(70, { name: 'doc.pdf', mimetype: 'application/pdf' }) }))
  list.push(message(8, '看这张', { file: fileParam(80, { name: 'cap.png', etag: 'e80', path: '/Photos/cap.png', link: 'https://cloud.example.com/s/Share80' }) }))
  list.push(message(9, '两张图', {
    file: fileParam(90, { name: 'multi1.png' }),
    'file-1': fileParam(91, { name: 'multi2.png' })
  }))
  for (let id = 10; id <= 13; id += 1) list.push(imageMessage(id))
  requests[0].resolve({ messages: list, lastGiven: 13 })
  await flush(10)

  // View shape: captions separate from the filename line; non-image stays text.
  assert.equal(rowOf(13).fileLine, 'img13.png')
  assert.equal(rowOf(13).text, 'img13.png')
  assert.equal(rowOf(13).hasImage, true)
  assert.equal(rowOf(7).fileLine, 'doc.pdf')
  assert.equal(rowOf(7).text, 'doc.pdf')
  assert.equal(rowOf(7).hasImage, false)
  assert.equal(rowOf(7).thumbState, 'none')
  assert.equal(rowOf(7).imageFile, null)
  assert.equal(rowOf(8).fileLine, 'cap.png')
  assert.equal(rowOf(8).text, 'cap.png 看这张')
  assert.deepEqual(Array.from(rowOf(8).rows), ['看这张'])
  assert.equal(rowOf(9).fileLine, 'multi1.png +1')
  assert.equal(rowOf(9).text, 'multi1.png +1 两张图')
  assert.deepEqual(Array.from(rowOf(9).rows), ['两张图'])
  assert.equal(rowOf(9).imageFile.id, 90)
  // The view holds only metadata/state/URI, no credentials or binary fields.
  assert.equal(JSON.stringify(rowOf(13).imageFile).indexOf('app-pass-word'), -1)
  assert.equal(rowOf(13).thumbUri, '')

  // Newest four images auto-load; older images and the multi-file one stay idle.
  for (const id of [13, 12, 11, 10]) assert.equal(rowOf(id).thumbState, 'loading', 'newest image ' + id + ' is loading')
  for (const id of [9, 8, 6, 5, 4, 3, 2, 1]) {
    const row = rowOf(id)
    if (row.hasImage) assert.equal(row.thumbState, 'idle', 'older image ' + id + ' waits for a tap')
  }
  assert.equal(adapter.calls.fetch.length, 2, 'only two downloads in flight')
  assert.equal(adapter.inFlight, 2)
  assert.equal(adapter.maxInFlight, 2)
  assert.equal(page.preview.getStats().active, 2)
  assert.equal(page.preview.getStats().queued, 2)
  assert.match(adapter.calls.fetch[0].url, /fileId=13&x=-1&y=160/)
  assert.match(adapter.calls.fetch[1].url, /fileId=12&x=-1&y=160/)
  assert.equal(
    adapter.calls.fetch[0].headers.Authorization,
    'Basic ' + Buffer.from('alice:app-pass-word').toString('base64')
  )
  assert.equal(adapter.calls.fetch[0].url.indexOf('alice'), -1)

  // Resolve the two active downloads; each completion starts one queued one.
  adapter.resolve(0, okResponse('internal://tmp/t13'), 40)
  await flush()
  assert.equal(rowOf(13).thumbState, 'ready')
  assert.ok(rowOf(13).thumbUri.indexOf('internal://cache/nctalk-preview/') === 0)
  assert.equal(adapter.calls.fetch.length, 3)
  assert.match(adapter.calls.fetch[2].url, /fileId=11/)
  adapter.resolve(1, okResponse('internal://tmp/t12'), 40)
  await flush()
  assert.equal(rowOf(12).thumbState, 'ready')
  assert.equal(adapter.calls.fetch.length, 4)
  assert.match(adapter.calls.fetch[3].url, /fileId=10/)
  adapter.resolve(2, okResponse('internal://tmp/t11'), 40)
  adapter.resolve(3, okResponse('internal://tmp/t10'), 40)
  await flush(10)
  for (const id of [13, 12, 11, 10]) assert.equal(rowOf(id).thumbState, 'ready', 'image ' + id + ' ready')
  assert.equal(adapter.calls.fetch.length, 4)
  assert.equal(adapter.maxInFlight, 2, 'never more than two concurrent preview downloads')
  assert.equal(page.preview.getStats().entries, 4)
  assert.equal(adapter.calls.cleanup.length, 0)

  // <image> complete -> shown; <image> error -> failed and cache dropped.
  const uri12 = rowOf(12).thumbUri
  page.onThumbComplete(13)
  assert.equal(rowOf(13).thumbState, 'shown')
  page.onThumbError(12)
  assert.equal(rowOf(12).thumbState, 'failed')
  assert.equal(rowOf(12).thumbUri, '')
  assert.equal(rowOf(12).text, 'img12.png')
  assert.ok(adapter.calls.remove.includes(uri12), 'undecodable image cache file removed')

  // Tapping an older multi-file image loads it on demand; unsupported response
  // falls back to its filename text and does not copy anything.
  page.loadThumb(9)
  await flush(2)
  assert.equal(rowOf(9).thumbState, 'loading')
  assert.equal(adapter.calls.fetch.length, 5)
  const copiesBeforeWebp = adapter.calls.copy.length
  adapter.resolve(4, okResponse('internal://tmp/webp9', {
    headers: { 'Content-Type': 'image/webp', 'Content-Length': '40' }
  }), 40)
  await flush()
  assert.equal(rowOf(9).thumbState, 'failed')
  assert.equal(rowOf(9).thumbUri, '')
  assert.equal(rowOf(9).fileLine, 'multi1.png +1')
  assert.equal(adapter.calls.copy.length, copiesBeforeWebp)
  assert.ok(adapter.calls.remove.includes('internal://tmp/webp9'))

  // Valid on-demand image (caption share): ready, then tap opens the viewer.
  page.loadThumb(8)
  await flush(2)
  assert.equal(adapter.calls.fetch.length, 6)
  adapter.resolve(5, okResponse('internal://tmp/t8'), 40)
  await flush()
  assert.equal(rowOf(8).thumbState, 'ready')
  const uri8 = rowOf(8).thumbUri
  const navBefore = navigations.length
  page.openImage(9) // failed row: no navigation
  page.openImage(1) // idle row: no navigation
  assert.equal(navigations.length, navBefore)
  page.openImage(8)
  const nav = navigations.at(-1)
  assert.equal(nav.type, 'navigate')
  assert.equal(nav.target, 'pages/image')
  assert.equal(nav.params.fileId, '80')
  assert.equal(nav.params.fileMime, 'image/png')
  assert.equal(nav.params.fileName, 'cap.png')
  assert.equal(nav.params.filePath, '/Photos/cap.png')
  assert.equal(nav.params.fileEtag, 'e80')
  assert.equal(nav.params.fileLabel, 'cap.png')
  assert.equal(nav.params.token, 'tokA')
  assert.equal(nav.params.name, 'Talk')
  assert.ok(shared.pendingImage && shared.pendingImage.fileId === '80')
  assert.ok(shared.chatSnapshot && shared.chatSnapshot.token === 'tokA')
  assert.equal(shared.chatSnapshot.messages.length, 13, 'snapshot keeps the full message window')
  assert.equal(typeof shared.chatSnapshot.scrollY, 'number')

  // Recall removes the thumbnail state immediately and prunes its cache file.
  const uri13 = rowOf(13).thumbUri
  page.applyRecalled(13)
  const recalled = rowOf(13)
  assert.equal(recalled.text, '消息已删除')
  assert.deepEqual(Array.from(recalled.rows), ['消息已删除'])
  assert.equal(recalled.fileLine, '')
  assert.equal(recalled.hasImage, false)
  assert.equal(recalled.imageFile, null)
  assert.equal(recalled.thumbState, 'none')
  assert.equal(recalled.thumbUri, '')
  assert.ok(adapter.calls.remove.includes(uri13), 'recalled row cache file removed')

  // Recalling a row whose download is still in flight wins over the late answer.
  page.loadThumb(6)
  await flush(2)
  assert.equal(rowOf(6).thumbState, 'loading')
  assert.equal(adapter.calls.fetch.length, 7)
  page.applyRecalled(6)
  const copiesBeforeLate = adapter.calls.copy.length
  adapter.resolve(6, okResponse('internal://tmp/late6'), 40)
  await flush()
  assert.equal(rowOf(6).fileLine, '')
  assert.equal(rowOf(6).hasImage, false)
  assert.equal(rowOf(6).thumbState, 'none')
  assert.equal(adapter.calls.copy.length, copiesBeforeLate, 'cancelled download is not copied')
  assert.ok(adapter.calls.remove.includes('internal://tmp/late6'))

  // A history reload of a deleted image message never has a thumbnail either.
  const deleted = page.toView(message(50, '{}', { file: fileParam(500) }, { messageType: 'comment_deleted' }))
  assert.equal(deleted.hasImage, false)
  assert.equal(deleted.fileLine, '')
  assert.equal(deleted.thumbState, 'none')
  assert.equal(deleted.text, '消息已删除')

  // Disposing the page deletes every remaining cache file and the directory.
  const remaining = [uri8, rowOf(10).thumbUri, rowOf(11).thumbUri]
  page.onDestroy()
  assert.equal(adapter.calls.cleanup.includes(preview.PREVIEW_CACHE_DIR), true)
  for (const uri of remaining) assert.ok(adapter.calls.remove.includes(uri), 'cache file left behind: ' + uri)
  assert.equal(page.messages.length, 0)
  assert.equal(page.preview, null)
})

// ---------------------------------------------------------------- image page
function makeImageContext(adapter, settings, shared) {
  const navigations = []
  const ctx = {
    preview,
    previewPlatform: { createAdapter: () => adapter },
    store: { load: async () => settings },
    state: {},
    sharedOf: () => shared,
    ROUTE: { chat: 'pages/chat', image: 'pages/image' },
    nav: {
      leave(target, params, onFail, failMessage) {
        if (typeof params === 'function') { onFail = params; params = null }
        navigations.push({ target, params, failMessage })
      }
    },
    console: { log() {} }
  }
  runInNewContext(scriptOf('../src/pages/image/image.ux'), ctx)
  const page = Object.assign(ctx.page, ctx.page.private, {
    $t: (key) => STRINGS[key] || key
  })
  return { page, navigations }
}

await test('image page loads a larger preview from route params, handles events, back and destroy', async () => {
  const adapter = makeAdapter()
  const shared = {}
  const { page, navigations } = makeImageContext(adapter, SETTINGS, shared)
  Object.assign(page, {
    token: 'tokA',
    name: 'Room',
    fileId: '80',
    fileEtag: 'e80',
    fileLink: 'https://cloud.example.com/s/Share80',
    filePath: '/Photos/cap.png',
    fileMime: 'image/png',
    fileName: 'cap.png',
    fileSize: 180,
    fileLabel: 'cap.png',
    meta: 'Bob · 12:00'
  })
  page.onInit()
  page.onShow()
  await flush()
  assert.equal(adapter.calls.fetch.length, 1)
  assert.equal(
    adapter.calls.fetch[0].url,
    'https://cloud.example.com/index.php/core/preview?fileId=80&x=-1&y=320&a=true&etag=e80'
  )
  assert.equal(page.label, 'cap.png')
  assert.equal(page.status, 'loading')
  adapter.resolve(0, okResponse('internal://tmp/d80'), 60)
  await flush()
  assert.equal(page.status, 'ready')
  assert.ok(page.uri.indexOf('internal://cache/nctalk-preview/') === 0)
  assert.equal(page.errorText, '')
  page.onImageComplete()
  assert.equal(page.status, 'shown')
  const uri = page.uri
  page.onImageError()
  assert.equal(page.status, 'failed')
  assert.equal(page.uri, '')
  assert.equal(page.errorText, '图片预览加载失败')
  assert.ok(adapter.calls.remove.includes(uri))

  assert.equal(page.onBackPress(), true)
  assert.equal(navigations.length, 1)
  assert.equal(navigations[0].target, 'pages/chat')
  assert.equal(navigations[0].params.token, 'tokA')
  assert.equal(navigations[0].params.name, 'Room')
  page.onBackPress()
  assert.equal(navigations.length, 1, 'double back is ignored while leaving')

  page.onDestroy()
  assert.equal(adapter.calls.cleanup.includes(preview.PREVIEW_CACHE_DIR), true)
  assert.equal(page.preview, null)
  assert.equal(page.uri, '')
  assert.equal(page.file, null)
  assert.equal(page.label, '')
})

await test('image page reads the shared pending fallback and falls back to text on unsupported format', async () => {
  const adapter = makeAdapter()
  const shared = {
    pendingImage: {
      fileId: '81',
      fileEtag: 'e81',
      fileLink: 'https://cloud.example.com/s/Share81',
      filePath: '/Photos/x.webp',
      fileMime: 'image/webp',
      fileName: 'x.webp',
      fileSize: 90,
      fileLabel: 'x.webp',
      meta: 'Bob · 12:01',
      token: 'tokB',
      name: 'RoomB'
    }
  }
  const { page, navigations } = makeImageContext(adapter, SETTINGS, shared)
  page.onInit()
  assert.equal(shared.pendingImage, null, 'pending fallback is consumed once')
  page.onShow()
  await flush()
  assert.equal(adapter.calls.fetch.length, 1)
  assert.match(adapter.calls.fetch[0].url, /fileId=81&x=-1&y=320/)
  assert.equal(page.label, 'x.webp')
  const copiesBefore = adapter.calls.copy.length
  adapter.resolve(0, okResponse('internal://tmp/webp81', {
    headers: { 'Content-Type': 'image/webp', 'Content-Length': '40' }
  }), 40)
  await flush()
  assert.equal(page.status, 'failed')
  assert.equal(page.uri, '')
  assert.equal(page.errorText, '暂不支持该图片格式')
  assert.equal(page.label, 'x.webp', 'filename text remains as the fallback')
  assert.equal(adapter.calls.copy.length, copiesBefore)
  assert.ok(adapter.calls.remove.includes('internal://tmp/webp81'))
  assert.equal(page.onBackPress(), true)
  assert.equal(navigations[0].params.token, 'tokB')
  assert.equal(navigations[0].params.name, 'RoomB')
  page.onDestroy()
})

await test('image page destroyed mid-download cleans up and ignores the late temp URI', async () => {
  const adapter = makeAdapter()
  const { page } = makeImageContext(adapter, SETTINGS, {})
  Object.assign(page, {
    token: 'tokA',
    name: 'Room',
    fileId: '82',
    fileEtag: 'e82',
    fileLink: 'https://cloud.example.com/s/Share82',
    filePath: '/Photos/late.png',
    fileMime: 'image/png',
    fileName: 'late.png',
    fileSize: 180,
    fileLabel: 'late.png',
    meta: 'Bob'
  })
  page.onInit()
  page.onShow()
  await flush()
  assert.equal(adapter.calls.fetch.length, 1)
  page.onDestroy()
  assert.equal(adapter.calls.cleanup.includes(preview.PREVIEW_CACHE_DIR), true)
  assert.equal(page.preview, null)
  adapter.resolve(0, okResponse('internal://tmp/late82'), 60)
  await flush()
  assert.ok(adapter.calls.remove.includes('internal://tmp/late82'), 'late temp file removed after destroy')
  assert.equal(adapter.calls.copy.length, 0)
  assert.equal(page.uri, '')
})

console.log('\n' + passed + ' passed, ' + failed + ' failed')
if (failed > 0) process.exitCode = 1
