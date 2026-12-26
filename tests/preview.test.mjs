// Image preview helpers, formatting fixes, and the bounded downloader.
//
// No watch, no emulator and no real network: the platform adapter is replaced
// by a controllable test double. The source modules are executed unmodified
// through tests/run.sh's import rewrites.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import preview from './.build/preview.mjs'
import previewPlatform from './.build/preview-platform.mjs'
import fmt from './.build/format.mjs'

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8')
const manifest = JSON.parse(read('../src/manifest.json'))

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

const STRINGS = {
  'chat.deleted': '消息已删除',
  'chat.file': '文件',
  'chat.loadImage': '点击加载图片',
  'emoji.grin': '微笑',
  'emoji.like': '赞',
  'emoji.heart': '心'
}
fmt.setTranslator((key) => STRINGS[key] || key)

const account = {
  mode: 'account',
  baseUrl: 'https://cloud.example.com',
  user: 'alice',
  appPassword: 'app-pass-word'
}
const publicSettings = {
  mode: 'public',
  baseUrl: 'https://cloud.example.com',
  sessionCookies: 'spreed-session=session-cookie'
}
const imageFile = (over) => Object.assign({
  type: 'file',
  id: 42,
  name: 'photo a&b.png',
  mimetype: 'image/png',
  size: 1234,
  path: '/Photos/photo a&b.png',
  link: 'https://cloud.example.com/f/42',
  etag: 'etag/+?',
  'preview-available': 'yes',
  width: 100,
  height: 80
}, over || {})

const fileMessage = (message, parameters) => ({
  id: 1,
  message: message,
  messageParameters: parameters,
  messageType: 'comment',
  timestamp: 100
})
const deferred = () => {
  let resolve
  let reject
  const promise = new Promise((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}
const tick = () => new Promise((resolve) => setImmediate(resolve))

function makeAdapter(overrides) {
  const calls = { fetch: [], ensureDir: [], copy: [], remove: [], size: [], cleanup: [] }
  const sizes = Object.create(null)
  const pending = []
  const adapter = {
    calls,
    pending,
    sizes,
    fetchFile(options) {
      calls.fetch.push(options)
      const d = deferred()
      const record = { options, d }
      pending.push(record)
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
    resolveFetch(index, response, tempSize) {
      const record = pending[index]
      assert.ok(record, 'pending fetch ' + index)
      if (response && response.uri && tempSize !== undefined) sizes[response.uri] = tempSize
      record.d.resolve(response)
    },
    rejectFetch(index, err) {
      const record = pending[index]
      assert.ok(record, 'pending fetch ' + index)
      record.d.reject(err)
    }
  }
  return Object.assign(adapter, overrides || {})
}

const okResponse = (uri, over) => ({
  code: 200,
  headers: { 'Content-Type': 'image/png', 'Content-Length': '40' },
  uri: uri || 'internal://tmp/preview-1',
  ...(over || {})
})

// -------------------------------------------------------------- URL builders
await test('file parameters only include rich objects of type file', () => {
  const message = fileMessage('{file}', {
    file: imageFile(),
    actor: { type: 'user', id: 'bob' }
  })
  assert.deepEqual(Array.from(preview.fileEntries(message), (entry) => entry.key), ['file'])
  assert.equal(preview.fileParameters(message).length, 1)
  assert.equal(preview.fileParameters({ message: 'x' }).length, 0)
})

await test('only image mimetypes with preview-available === yes are eligible', () => {
  assert.equal(preview.isEligibleImage(imageFile()), true)
  assert.equal(preview.isEligibleImage(imageFile({ mimetype: 'image/jpeg' })), true)
  assert.equal(preview.isEligibleImage(imageFile({ 'preview-available': 'no' })), false)
  assert.equal(preview.isEligibleImage(imageFile({ 'preview-available': undefined })), false)
  assert.equal(preview.isEligibleImage(imageFile({ mimetype: 'application/pdf' })), false)
  assert.equal(preview.isEligibleImage(imageFile({ mimetype: 'IMAGE/PNG' })), true)
  assert.equal(preview.isEligibleImage(imageFile({ id: '' })), false)
  assert.equal(preview.buildPreviewUrl(imageFile({ 'preview-available': 'no' }), account, 160), '')
  assert.equal(preview.buildPreviewUrl(imageFile({ mimetype: 'text/plain' }), account, 160), '')
})

await test('account preview URL encodes fileId/etag and keeps a subdirectory prefix', () => {
  const url = preview.buildPreviewUrl(imageFile(), account, 160)
  assert.equal(
    url,
    'https://cloud.example.com/index.php/core/preview?fileId=42&x=-1&y=160&a=true&etag=etag%2F%2B%3F'
  )
  const sub = preview.buildPreviewUrl(imageFile(), { ...account, baseUrl: 'https://cloud.example.com/nextcloud/' }, 160)
  assert.equal(
    sub,
    'https://cloud.example.com/nextcloud/index.php/core/preview?fileId=42&x=-1&y=160&a=true&etag=etag%2F%2B%3F'
  )
  assert.match(sub, /y=160&a=true/)
  assert.equal(preview.buildPreviewUrl(imageFile(), { ...account, baseUrl: 'http://cloud.example.com' }, 160), '')
  assert.equal(preview.buildPreviewUrl(imageFile({ link: 'https://other.example.net/f/42' }), account, 160), '')
  assert.equal(preview.buildPreviewUrl(imageFile({ link: 'http://cloud.example.com/f/42' }), account, 160), '')
  // A missing link is still previewable by fileId in account mode.
  assert.match(preview.buildPreviewUrl(imageFile({ link: '' }), account, 160), /\/index\.php\/core\/preview\?/)
})

await test('public preview URL uses the /s/ share token and path first-character rule', () => {
  const link = 'https://cloud.example.com/index.php/s/ShAreT0k3n'
  const url = preview.buildPreviewUrl(imageFile({ link }), publicSettings, 160)
  assert.equal(
    url,
    'https://cloud.example.com/index.php/apps/files_sharing/publicpreview/ShAreT0k3n' +
    '?file=%2FPhotos%2Fphoto%20a%26b.png&x=-1&y=160&a=true&etag=etag%2F%2B%3F'
  )
  assert.equal(url.indexOf('/core/preview'), -1, 'guests never use core/preview')

  const noSlash = preview.buildPreviewUrl(
    imageFile({ link, path: 'Photos/photo.png' }),
    publicSettings,
    320
  )
  assert.equal(
    noSlash,
    'https://cloud.example.com/index.php/apps/files_sharing/publicpreview/ShAreT0k3n' +
    '?file=&x=-1&y=320&a=true&etag=etag%2F%2B%3F'
  )
  const emptyPath = preview.buildPreviewUrl(imageFile({ link, path: '' }), publicSettings, 160)
  assert.match(emptyPath, /\?file=&x=-1&y=160/)

  const sub = preview.buildPreviewUrl(
    imageFile({ link: 'https://cloud.example.com/nextcloud/s/SubTok' }),
    { ...publicSettings, baseUrl: 'https://cloud.example.com/nextcloud' },
    160
  )
  assert.match(sub, /^https:\/\/cloud\.example\.com\/nextcloud\/index\.php\/apps\/files_sharing\/publicpreview\/SubTok\?/)

  assert.equal(preview.buildPreviewUrl(imageFile({ link: 'https://cloud.example.com/f/42' }), publicSettings, 160), '')
  assert.equal(preview.buildPreviewUrl(imageFile({ link: 'https://other.example.net/s/Tok' }), publicSettings, 160), '')
  assert.equal(preview.buildPreviewUrl(imageFile({ link: 'http://cloud.example.com/s/Tok' }), publicSettings, 160), '')
  assert.equal(preview.buildPreviewUrl(imageFile({ link: '' }), publicSettings, 160), '')
})

await test('preview headers carry Basic in account mode and Cookie in public mode, never in the URL', () => {
  const request = preview.buildPreviewRequest(imageFile(), account, 160)
  assert.ok(request)
  assert.equal(
    request.headers.Authorization,
    'Basic ' + Buffer.from('alice:app-pass-word', 'utf8').toString('base64')
  )
  assert.equal(request.url.indexOf('alice'), -1)
  assert.equal(request.url.indexOf('app-pass-word'), -1)
  assert.equal(preview.buildPreviewRequest(imageFile(), { ...account, appPassword: '' }, 160), null)
  assert.equal(preview.buildPreviewRequest(imageFile(), { ...account, user: '' }, 160), null)

  const pub = preview.buildPreviewRequest(imageFile({ link: 'https://cloud.example.com/s/Tok' }), publicSettings, 160)
  assert.equal(pub.headers.Authorization, undefined)
  assert.equal(pub.headers.Cookie, 'spreed-session=session-cookie')
  const noCookie = preview.buildPreviewRequest(
    imageFile({ link: 'https://cloud.example.com/s/Tok' }),
    { ...publicSettings, sessionCookies: '' },
    160
  )
  assert.deepEqual(noCookie.headers, {})
  assert.equal(noCookie.url.indexOf('session-cookie'), -1)
})

await test('cache key contains fileId + etag + preview height', () => {
  const base = preview.previewCacheKey(imageFile(), 160)
  assert.equal(base, '42:etag/+?:160')
  assert.notEqual(preview.previewCacheKey(imageFile(), 320), base)
  assert.notEqual(preview.previewCacheKey(imageFile({ etag: 'other' }), 160), base)
  assert.notEqual(preview.previewCacheKey(imageFile({ id: 43 }), 160), base)
})

// -------------------------------------------- file summaries and caption fix
await test('file summary shows first filename, +N and the first eligible image', () => {
  const single = preview.summarizeMessage(
    fileMessage('{file}', { file: imageFile() }),
    account,
    '文件'
  )
  assert.equal(single.count, 1)
  assert.equal(single.line, 'photo a&b.png')
  assert.equal(single.imageFile.id, 42)
  assert.equal(single.imageFile['preview-available'], 'yes')
  assert.equal(single.imageFile.mimetype, 'image/png')
  assert.equal(single.imageKey, preview.previewCacheKey(imageFile(), preview.THUMB_PREVIEW_HEIGHT))
  assert.equal(JSON.stringify(single.imageFile).indexOf('app-pass-word'), -1)
  assert.equal(JSON.stringify(single.imageFile).indexOf('Authorization'), -1)

  const multi = preview.summarizeMessage(
    fileMessage('{file}\n{file-1}', {
      file: imageFile({ id: 1, name: 'one.png' }),
      'file-1': imageFile({ id: 2, name: 'two.png', etag: 'e2' })
    }),
    account,
    '文件'
  )
  assert.equal(multi.count, 2)
  assert.equal(multi.line, 'one.png +1')
  assert.equal(multi.imageFile.id, 1)

  const pdf = preview.summarizeMessage(
    fileMessage('{file}', { file: imageFile({ mimetype: 'application/pdf', name: 'doc.pdf' }) }),
    account,
    '文件'
  )
  assert.equal(pdf.count, 1)
  assert.equal(pdf.line, 'doc.pdf')
  assert.equal(pdf.imageFile, null)

  const noPreview = preview.summarizeMessage(
    fileMessage('{file}', { file: imageFile({ 'preview-available': 'no' }) }),
    account,
    '文件'
  )
  assert.equal(noPreview.imageFile, null)

  const foreign = preview.summarizeMessage(
    fileMessage('{file}', { file: imageFile({ link: 'https://other.example/s/Tok' }) }),
    account,
    '文件'
  )
  assert.equal(foreign.imageFile, null)
})

await test('captioned file shares keep the filename while plain placeholders do not repeat it', () => {
  const params = { file: imageFile() }
  assert.equal(fmt.renderCaption(fileMessage('{file}', params)), '')
  assert.equal(fmt.renderMessage(fileMessage('{file}', params)), 'photo a&b.png')
  assert.equal(fmt.renderCaption(fileMessage('看这张', params)), '看这张')
  // The reported bug: Talk puts the caption in `message` without `{file}`, so
  // the old renderer showed only the caption and lost the filename.
  assert.equal(fmt.renderMessage(fileMessage('看这张', params)), 'photo a&b.png 看这张')
  assert.equal(fmt.preview(fileMessage('看这张', params)), 'photo a&b.png 看这张')
  assert.equal(
    fmt.renderMessage(fileMessage('{file} 看这张', params)),
    'photo a&b.png 看这张'
  )
  assert.equal(
    fmt.renderMessage(fileMessage('{actor} 看这张', { file: imageFile(), actor: { type: 'user', name: 'Bob' } })),
    'photo a&b.png Bob 看这张'
  )
  const multiParams = {
    file: imageFile({ id: 1, name: 'one.png' }),
    'file-1': imageFile({ id: 2, name: 'two.png' })
  }
  assert.equal(fmt.renderMessage(fileMessage('两张图', multiParams)), 'one.png +1 两张图')
  assert.equal(fmt.renderMessage(fileMessage('{file} {file-1}', multiParams)), 'one.png +1')
  assert.equal(
    fmt.renderMessage(fileMessage('{file}', { file: imageFile({ name: 'pic😀.png', mimetype: 'image/png' }) })),
    'pic[微笑].png'
  )
  assert.equal(
    fmt.renderMessage(fileMessage('{file}', { file: imageFile({ name: 'doc.pdf', mimetype: 'application/pdf' }) })),
    'doc.pdf'
  )
  assert.equal(fmt.renderMessage({ messageType: 'comment_deleted' }), '消息已删除')
})

// ------------------------------------------------------- response validation
await test('preview responses are gated by code, PNG/JPEG type and size ceiling', () => {
  assert.equal(preview.classifyPreviewResponse(okResponse('u'), 1000).ok, true)
  assert.equal(
    preview.classifyPreviewResponse(okResponse('u', { headers: { 'content-type': 'image/jpeg; charset=binary', 'content-length': '90' } }), 1000).ok,
    true
  )
  assert.equal(
    preview.classifyPreviewResponse(okResponse('u', { headers: { 'Content-Type': 'image/png' } }), 1000).ok,
    true
  )
  assert.deepEqual(
    preview.classifyPreviewResponse(okResponse('u', { code: 403 }), 1000),
    { ok: false, reason: 'status' }
  )
  assert.deepEqual(
    preview.classifyPreviewResponse(okResponse('u', { headers: { 'Content-Type': 'image/webp', 'Content-Length': '40' } }), 1000),
    { ok: false, reason: 'unsupported' }
  )
  assert.deepEqual(
    preview.classifyPreviewResponse(okResponse('u', { headers: { 'Content-Type': 'image/gif', 'Content-Length': '40' } }), 1000),
    { ok: false, reason: 'unsupported' }
  )
  assert.deepEqual(
    preview.classifyPreviewResponse(okResponse('u', { headers: { 'Content-Length': '40' } }), 1000),
    { ok: false, reason: 'type' }
  )
  assert.deepEqual(
    preview.classifyPreviewResponse(okResponse('u', { headers: { 'Content-Type': 'image/png', 'Content-Length': '1001' } }), 1000),
    { ok: false, reason: 'too-large' }
  )
  assert.deepEqual(
    preview.classifyPreviewResponse(okResponse('u', { headers: { 'Content-Type': 'image/png', 'Content-Length': 'abc' } }), 1000),
    { ok: false, reason: 'length' }
  )
  assert.equal(preview.MAX_PREVIEW_BYTES, 1024 * 1024)
})

// ---------------------------------------------------------- manager: success
await test('manager downloads once, copies into app cache, removes temp and reuses by cache key', async () => {
  const adapter = makeAdapter()
  const manager = preview.createManager({ adapter, settings: account, timeoutMs: 1000, maxEntries: 4 })
  const first = manager.load(imageFile(), preview.THUMB_PREVIEW_HEIGHT)
  await tick()
  assert.equal(adapter.calls.fetch.length, 1)
  assert.equal(adapter.calls.fetch[0].url, preview.buildPreviewUrl(imageFile(), account, 160))
  assert.equal(
    adapter.calls.fetch[0].headers.Authorization,
    'Basic ' + Buffer.from('alice:app-pass-word').toString('base64')
  )
  assert.equal(manager.getStats().active, 1)
  adapter.resolveFetch(0, okResponse('internal://tmp/preview-1'), 40)
  const result = await first
  assert.equal(result.ok, true)
  assert.equal(result.cached, false)
  assert.ok(result.uri.indexOf('internal://cache/nctalk-preview/') === 0)
  assert.ok(result.uri.indexOf('/tmp/') < 0, 'cache target must not be a tmp URI')
  assert.deepEqual(adapter.calls.ensureDir, [preview.PREVIEW_CACHE_DIR])
  assert.equal(adapter.calls.copy.length, 1)
  assert.equal(adapter.calls.copy[0].src, 'internal://tmp/preview-1')
  assert.equal(adapter.calls.copy[0].dst, result.uri)
  assert.ok(adapter.calls.remove.includes('internal://tmp/preview-1'), 'temp file cleaned up after copy')
  assert.equal(manager.getStats().entries, 1)
  assert.equal(manager.getStats().active, 0)

  const hit = await manager.load(imageFile(), preview.THUMB_PREVIEW_HEIGHT)
  assert.equal(hit.ok, true)
  assert.equal(hit.cached, true)
  assert.equal(hit.uri, result.uri)
  assert.equal(adapter.calls.fetch.length, 1, 'a cache hit makes no network request')

  // Height / etag / id each produce a different key and request.
  const tall = manager.load(imageFile(), 320)
  await tick()
  assert.equal(adapter.calls.fetch.length, 2)
  assert.match(adapter.calls.fetch[1].url, /y=320/)
  adapter.resolveFetch(1, okResponse('internal://tmp/preview-2'), 40)
  await tall
  const newEtag = manager.load(imageFile({ etag: 'e2' }), 160)
  await tick()
  assert.equal(adapter.calls.fetch.length, 3)
  adapter.resolveFetch(2, okResponse('internal://tmp/preview-3'), 40)
  await newEtag
  const otherId = manager.load(imageFile({ id: 43 }), 160)
  await tick()
  assert.equal(adapter.calls.fetch.length, 4)
  adapter.resolveFetch(3, okResponse('internal://tmp/preview-4'), 40)
  await otherId
  assert.equal(manager.getStats().entries, 4)
})

// ------------------------------------------------------- manager: concurrency
await test('manager coalesces the same key and caps concurrent downloads at 2', async () => {
  const adapter = makeAdapter()
  const manager = preview.createManager({ adapter, settings: account, timeoutMs: 1000, maxConcurrent: 2 })
  const first = manager.load(imageFile({ id: 1 }), 160)
  await tick()
  const duplicate = manager.load(imageFile({ id: 1 }), 160)
  assert.equal(adapter.calls.fetch.length, 1, 'same key shares one in-flight task')
  const second = manager.load(imageFile({ id: 2 }), 160)
  await tick()
  const third = manager.load(imageFile({ id: 3 }), 160)
  const fourth = manager.load(imageFile({ id: 4 }), 160)
  await tick()
  assert.equal(adapter.calls.fetch.length, 2, 'only two fetches in flight')
  assert.equal(manager.getStats().active, 2)
  assert.equal(manager.getStats().queued, 2)

  adapter.resolveFetch(0, okResponse('internal://tmp/c1'), 40)
  assert.equal((await first).ok, true)
  await tick()
  assert.equal((await duplicate).uri, (await manager.load(imageFile({ id: 1 }), 160)).uri)
  assert.equal(adapter.calls.fetch.length, 3, 'a slot freed by the first completion starts the next queued task')
  adapter.resolveFetch(1, okResponse('internal://tmp/c2'), 40)
  await second
  await tick()
  adapter.resolveFetch(2, okResponse('internal://tmp/c3'), 40)
  await third
  await tick()
  adapter.resolveFetch(3, okResponse('internal://tmp/c4'), 40)
  await fourth
  assert.equal(adapter.calls.fetch.length, 4)
  assert.equal(adapter.pending.length, 4)
  assert.equal(manager.getStats().entries, 4)
})

// ------------------------------------------------------- manager: bounded LRU
await test('manager evicts the least recently used cached file past maxEntries', async () => {
  const adapter = makeAdapter()
  const manager = preview.createManager({ adapter, settings: account, timeoutMs: 1000, maxEntries: 2 })
  const load = async (id, index) => {
    const promise = manager.load(imageFile({ id }), 160)
    await tick()
    adapter.resolveFetch(index, okResponse('internal://tmp/lru-' + id), 40)
    return promise
  }
  const r1 = await load(1, 0)
  const r2 = await load(2, 1)
  // Touch 1 so 2 becomes the least recently used entry.
  assert.equal((await manager.load(imageFile({ id: 1 }), 160)).cached, true)
  const r3 = await load(3, 2)
  assert.equal(r3.ok, true)
  assert.equal(manager.getStats().entries, 2)
  assert.ok(adapter.calls.remove.includes(r2.uri), 'evicted cache file deleted')
  assert.equal(adapter.calls.remove.includes(r1.uri), false)
  assert.equal((await manager.load(imageFile({ id: 1 }), 160)).cached, true)
  assert.equal((await manager.load(imageFile({ id: 3 }), 160)).cached, true)
  // Loading 2 again must fetch: its cache entry was evicted.
  const again = manager.load(imageFile({ id: 2 }), 160)
  await tick()
  assert.equal(adapter.calls.fetch.length, 4)
  adapter.resolveFetch(3, okResponse('internal://tmp/lru-2b'), 40)
  await again
})

// ------------------------------------------------------- manager: failures
await test('manager rejects bad status, unsupported formats and oversized files before copy', async () => {
  const cases = [
    { name: 'http error', response: okResponse('internal://tmp/bad-1', { code: 403 }), reason: 'status' },
    { name: 'webp', response: okResponse('internal://tmp/bad-2', { headers: { 'Content-Type': 'image/webp', 'Content-Length': '40' } }), reason: 'unsupported' },
    { name: 'gif', response: okResponse('internal://tmp/bad-3', { headers: { 'Content-Type': 'image/gif', 'Content-Length': '40' } }), reason: 'unsupported' },
    { name: 'missing type', response: okResponse('internal://tmp/bad-4', { headers: { 'Content-Length': '40' } }), reason: 'type' },
    { name: 'declared too large', response: okResponse('internal://tmp/bad-5', { headers: { 'Content-Type': 'image/png', 'Content-Length': '2000000' } }), reason: 'too-large' }
  ]
  for (let i = 0; i < cases.length; i += 1) {
    const item = cases[i]
    const adapter = makeAdapter()
    const manager = preview.createManager({ adapter, settings: account, timeoutMs: 1000 })
    const promise = manager.load(imageFile({ id: 100 + i }), 160)
    await tick()
    adapter.resolveFetch(0, item.response, 40)
    const result = await promise
    assert.deepEqual(result, { ok: false, reason: item.reason }, item.name)
    assert.equal(adapter.calls.copy.length, 0, item.name + ' must not copy')
    if (item.response.uri) {
      assert.ok(adapter.calls.remove.includes(item.response.uri), item.name + ' cleans temp uri')
    }
    assert.equal(manager.getStats().entries, 0)
  }
})

await test('manager rejects temp/cache size anomalies, missing temp URI, fetch and copy errors', async () => {
  // Temp file larger than the ceiling, even if Content-Length lied.
  {
    const adapter = makeAdapter()
    const manager = preview.createManager({ adapter, settings: account, timeoutMs: 1000, maxBytes: 100 })
    const promise = manager.load(imageFile({ id: 200 }), 160)
    await tick()
    adapter.resolveFetch(0, okResponse('internal://tmp/big-temp', {
      headers: { 'Content-Type': 'image/png', 'Content-Length': '40' }
    }), 101)
    const result = await promise
    assert.deepEqual(result, { ok: false, reason: 'too-large' })
    assert.equal(adapter.calls.copy.length, 0)
    assert.ok(adapter.calls.remove.includes('internal://tmp/big-temp'))
  }
  // Cache copy grew over the ceiling after copy (or was misreported).
  {
    const adapter = makeAdapter({
      copyFile(src, dst) {
        adapter.calls.copy.push({ src, dst })
        adapter.sizes[dst] = 101
        return Promise.resolve(dst)
      }
    })
    const manager = preview.createManager({ adapter, settings: account, timeoutMs: 1000, maxBytes: 100 })
    const promise = manager.load(imageFile({ id: 201 }), 160)
    await tick()
    adapter.resolveFetch(0, okResponse('internal://tmp/big-copy', {
      headers: { 'Content-Type': 'image/png', 'Content-Length': '40' }
    }), 40)
    const result = await promise
    assert.deepEqual(result, { ok: false, reason: 'too-large' })
    assert.equal(manager.getStats().entries, 0)
    const dst = adapter.calls.copy[0].dst
    assert.ok(adapter.calls.remove.includes(dst), 'oversized cache copy deleted')
  }
  // No Content-Length and no obtainable size: unverifiable, fall back.
  {
    const adapter = makeAdapter({
      copyFile(src, dst) {
        adapter.calls.copy.push({ src, dst })
        adapter.sizes[dst] = 0
        return Promise.resolve(dst)
      }
    })
    const manager = preview.createManager({ adapter, settings: account, timeoutMs: 1000 })
    const promise = manager.load(imageFile({ id: 202 }), 160)
    await tick()
    adapter.resolveFetch(0, {
      code: 200,
      headers: { 'Content-Type': 'image/png' },
      uri: 'internal://tmp/no-size'
    }, 0)
    const result = await promise
    assert.deepEqual(result, { ok: false, reason: 'unverified' })
    assert.equal(manager.getStats().entries, 0)
    assert.ok(adapter.calls.remove.includes('internal://tmp/no-size'))
  }
  // Missing temp URI.
  {
    const adapter = makeAdapter()
    const manager = preview.createManager({ adapter, settings: account, timeoutMs: 1000 })
    const promise = manager.load(imageFile({ id: 203 }), 160)
    await tick()
    adapter.resolveFetch(0, { code: 200, headers: { 'Content-Type': 'image/png', 'Content-Length': '40' }, uri: '' })
    assert.deepEqual(await promise, { ok: false, reason: 'no-file' })
  }
  // Fetch reject.
  {
    const adapter = makeAdapter()
    const manager = preview.createManager({ adapter, settings: account, timeoutMs: 1000 })
    const promise = manager.load(imageFile({ id: 204 }), 160)
    await tick()
    adapter.rejectFetch(0, new Error('offline'))
    assert.deepEqual(await promise, { ok: false, reason: 'fetch' })
  }
  // Copy reject, temp cleaned.
  {
    const adapter = makeAdapter({
      copyFile(src, dst) {
        adapter.calls.copy.push({ src, dst })
        return Promise.reject(new Error('io'))
      }
    })
    const manager = preview.createManager({ adapter, settings: account, timeoutMs: 1000 })
    const promise = manager.load(imageFile({ id: 205 }), 160)
    await tick()
    adapter.resolveFetch(0, okResponse('internal://tmp/copy-fail'), 40)
    assert.deepEqual(await promise, { ok: false, reason: 'copy' })
    assert.ok(adapter.calls.remove.includes('internal://tmp/copy-fail'))
    assert.equal(manager.getStats().entries, 0)
  }
})

// ------------------------------------------------------- manager: timeout/drop
await test('timeout resolves failed, ignores the late temp URI and later reuses the slot', async () => {
  const adapter = makeAdapter()
  const manager = preview.createManager({ adapter, settings: account, timeoutMs: 20, maxConcurrent: 1 })
  const first = manager.load(imageFile({ id: 300 }), 160)
  const second = manager.load(imageFile({ id: 301 }), 160)
  await tick()
  assert.equal(adapter.calls.fetch.length, 1)
  assert.equal(manager.getStats().queued, 1)
  const result = await first
  assert.deepEqual(result, { ok: false, reason: 'timeout' })
  await tick()
  // The queued second task starts once the timed-out slot is released.
  assert.equal(adapter.calls.fetch.length, 2)
  adapter.resolveFetch(1, okResponse('internal://tmp/after-timeout'), 40)
  assert.equal((await second).ok, true)
  // A late answer for the first request must be ignored and its temp cleaned.
  adapter.resolveFetch(0, okResponse('internal://tmp/late'), 40)
  await new Promise((resolve) => setImmediate(resolve))
  assert.ok(adapter.calls.remove.includes('internal://tmp/late'), 'late temp file removed')
  assert.equal(manager.getStats().entries, 1)
})

await test('drop removes a cached file and later reload fetches again', async () => {
  const adapter = makeAdapter()
  const manager = preview.createManager({ adapter, settings: account, timeoutMs: 1000 })
  const file = imageFile({ id: 310 })
  const promise = manager.load(file, 160)
  await tick()
  adapter.resolveFetch(0, okResponse('internal://tmp/drop-me'), 40)
  const result = await promise
  manager.drop(preview.previewCacheKey(file, 160))
  assert.ok(adapter.calls.remove.includes(result.uri))
  assert.equal(manager.getStats().entries, 0)
  const again = manager.load(file, 160)
  await tick()
  assert.equal(adapter.calls.fetch.length, 2)
  adapter.resolveFetch(1, okResponse('internal://tmp/drop-me-2'), 40)
  assert.equal((await again).ok, true)
})

// ------------------------------------------------ manager: retention/dispose
await test('retain prunes unreferenced files and cancels queued/active stale downloads', async () => {
  const adapter = makeAdapter()
  const manager = preview.createManager({ adapter, settings: account, timeoutMs: 1000, maxConcurrent: 1 })
  const key1 = preview.previewCacheKey(imageFile({ id: 400 }), 160)
  const key2 = preview.previewCacheKey(imageFile({ id: 401 }), 160)
  const key3 = preview.previewCacheKey(imageFile({ id: 402 }), 160)
  const p1 = manager.load(imageFile({ id: 400 }), 160)
  await tick()
  adapter.resolveFetch(0, okResponse('internal://tmp/ret-1'), 40)
  const r1 = await p1
  // key2 is queued while key1 is still active? Start key2 after slot free.
  const p2 = manager.load(imageFile({ id: 401 }), 160)
  await tick()
  adapter.resolveFetch(1, okResponse('internal://tmp/ret-2'), 40)
  const r2 = await p2
  manager.retain([key1])
  assert.ok(adapter.calls.remove.includes(r2.uri), 'unreferenced cache file dropped')
  assert.equal(adapter.calls.remove.includes(r1.uri), false)

  // Active download cancelled by a later retain: late answer is discarded.
  manager.retain([key1, key3])
  const p3 = manager.load(imageFile({ id: 402 }), 160)
  await tick()
  assert.equal(adapter.calls.fetch.length, 3)
  manager.retain([key1])
  adapter.resolveFetch(2, okResponse('internal://tmp/ret-3'), 40)
  assert.deepEqual(await p3, { ok: false, reason: 'cancelled' })
  assert.ok(adapter.calls.remove.includes('internal://tmp/ret-3'))
  assert.equal(manager.getStats().entries, 1)
  assert.equal(manager.getStats().pending, 0)

  // A queued key that is no longer referenced is cancelled before fetching.
  const key4 = preview.previewCacheKey(imageFile({ id: 403 }), 160)
  const key5 = preview.previewCacheKey(imageFile({ id: 404 }), 160)
  manager.retain([key1, key4, key5])
  const p4 = manager.load(imageFile({ id: 403 }), 160) // active (starts)
  const p5 = manager.load(imageFile({ id: 404 }), 160) // queued
  await tick()
  assert.equal(adapter.calls.fetch.length, 4)
  manager.retain([key1])
  assert.deepEqual(await p5, { ok: false, reason: 'inactive' })
  adapter.resolveFetch(3, okResponse('internal://tmp/ret-4'), 40)
  assert.deepEqual(await p4, { ok: false, reason: 'cancelled' })
  assert.ok(adapter.calls.remove.includes('internal://tmp/ret-4'))
  assert.equal(manager.getStats().entries, 1)
  assert.equal(manager.getStats().pending, 0)
})

await test('dispose cancels tasks, deletes cached files, cleans the directory and refuses new loads', async () => {
  const adapter = makeAdapter()
  const manager = preview.createManager({ adapter, settings: account, timeoutMs: 1000 })
  const promise = manager.load(imageFile({ id: 500 }), 160)
  await tick()
  adapter.resolveFetch(0, okResponse('internal://tmp/dispose-1'), 40)
  const result = await promise
  assert.ok(result.ok)
  const pending = manager.load(imageFile({ id: 501 }), 160)
  await tick()
  const disposed = manager.dispose()
  await disposed
  assert.ok(adapter.calls.remove.includes(result.uri), 'cached file removed on dispose')
  assert.deepEqual(adapter.calls.cleanup, [preview.PREVIEW_CACHE_DIR])
  // The in-flight task is cancelled; its late response is cleaned up.
  adapter.resolveFetch(1, okResponse('internal://tmp/dispose-2'), 40)
  assert.deepEqual(await pending, { ok: false, reason: 'cancelled' })
  assert.ok(adapter.calls.remove.includes('internal://tmp/dispose-2'))
  assert.equal(manager.getStats().entries, 0)
  assert.deepEqual(await manager.load(imageFile({ id: 502 }), 160), { ok: false, reason: 'disposed' })
  assert.equal(adapter.calls.fetch.length, 2)
})

await test('configure drops cached files when server/identity changes', async () => {
  const adapter = makeAdapter()
  const manager = preview.createManager({ adapter, settings: account, timeoutMs: 1000 })
  const promise = manager.load(imageFile({ id: 600 }), 160)
  await tick()
  adapter.resolveFetch(0, okResponse('internal://tmp/cfg-1'), 40)
  const result = await promise
  assert.ok(result.ok)
  manager.configure({ ...account, baseUrl: 'https://other.example.com' })
  assert.ok(adapter.calls.remove.includes(result.uri))
  assert.equal(manager.getStats().entries, 0)
  const next = manager.load(imageFile({ id: 601, link: 'https://other.example.com/f/601' }), 160)
  await tick()
  assert.match(adapter.calls.fetch[1].url, /^https:\/\/other\.example\.com\/index\.php\/core\/preview\?/)
  adapter.resolveFetch(1, okResponse('internal://tmp/cfg-2'), 40)
  assert.equal((await next).ok, true)
})

// ------------------------------------------------------ platform adapter layer
await test('platform adapter uses fetch responseType file, HTTPS only and no credentials in errors', async () => {
  const calls = { fetch: [], copy: [], delete: [], get: [], mkdir: [], access: [], rmdir: [] }
  let accessOk = false
  const fakeFetch = {
    fetch(options) {
      calls.fetch.push(options)
      if (options.url.indexOf('/fail') >= 0) {
        options.fail({ data: 'boom' }, 1000)
        return
      }
      options.success({ code: 200, headers: { 'Content-Type': 'image/png' }, data: 'internal://tmp/adapter-file' })
    }
  }
  const fakeFile = {
    access(options) { calls.access.push(options.uri); (accessOk ? options.success : options.fail)() },
    mkdir(options) {
      calls.mkdir.push({ uri: options.uri, recursive: options.recursive })
      accessOk = true
      options.success()
    },
    copy(options) {
      calls.copy.push({ srcUri: options.srcUri, dstUri: options.dstUri })
      options.success(options.dstUri)
    },
    delete(options) {
      calls.delete.push(options.uri)
      options.success()
    },
    get(options) {
      calls.get.push(options.uri)
      options.success({ uri: options.uri, length: 40 })
    },
    rmdir(options) {
      calls.rmdir.push({ uri: options.uri, recursive: options.recursive })
      options.success()
    }
  }
  const adapter = previewPlatform.createAdapter({ fetch: fakeFetch, file: fakeFile })

  await assert.rejects(adapter.fetchFile({ url: 'http://insecure.example.com/x', headers: { Authorization: 'secret' } }), /https/)
  assert.equal(calls.fetch.length, 0, 'non-HTTPS makes no fetch at all')

  const response = await adapter.fetchFile({
    url: 'https://cloud.example.com/preview',
    headers: { Authorization: 'Basic secret' }
  })
  assert.deepEqual(response, {
    code: 200,
    headers: { 'Content-Type': 'image/png' },
    uri: 'internal://tmp/adapter-file'
  })
  assert.equal(calls.fetch[0].responseType, 'file')
  assert.equal(calls.fetch[0].method, 'GET')
  assert.equal(calls.fetch[0].header.Authorization, 'Basic secret')

  await assert.rejects(
    adapter.fetchFile({ url: 'https://cloud.example.com/fail', headers: { Authorization: 'Basic secret' } }),
    (err) => {
      assert.equal(err.code, 1000)
      assert.equal(err.message.indexOf('secret'), -1)
      assert.equal(err.message.indexOf('cloud.example.com'), -1)
      return true
    }
  )

  await adapter.ensureDir(preview.PREVIEW_CACHE_DIR)
  assert.equal(calls.access[0], preview.PREVIEW_CACHE_DIR)
  assert.deepEqual(calls.mkdir[0], { uri: preview.PREVIEW_CACHE_DIR, recursive: true })
  await adapter.ensureDir(preview.PREVIEW_CACHE_DIR)
  assert.equal(calls.mkdir.length, 1, 'existing directory is not recreated')

  assert.equal(await adapter.copyFile('internal://tmp/a', 'internal://cache/nctalk-preview/a.png'), 'internal://cache/nctalk-preview/a.png')
  assert.deepEqual(calls.copy[0], { srcUri: 'internal://tmp/a', dstUri: 'internal://cache/nctalk-preview/a.png' })
  assert.equal(await adapter.fileSize('internal://cache/nctalk-preview/a.png'), 40)
  assert.equal(await adapter.removeFile('internal://cache/nctalk-preview/a.png'), true)
  assert.equal(calls.delete[0], 'internal://cache/nctalk-preview/a.png')
  assert.equal(await adapter.cleanupDir(preview.PREVIEW_CACHE_DIR), true)
  assert.deepEqual(calls.rmdir[0], { uri: preview.PREVIEW_CACHE_DIR, recursive: true })
})

await test('implementation does not depend on undocumented downloadtask or compressImage', () => {
  for (const path of [
    '../src/common/scripts/preview.js',
    '../src/common/scripts/preview-platform.js',
    '../src/pages/chat/chat.ux',
    '../src/pages/image/image.ux'
  ]) {
    const source = read(path)
    assert.equal(/from\s+['"]@system\.(downloadtask|image)['"]/.test(source), false, path + ' imports an undocumented API')
    assert.equal(/\bcompressImage\b/.test(source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')), false, path + ' calls compressImage')
    assert.equal(/\bdownloadtask\b/.test(source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')), false, path + ' calls downloadtask')
  }
  const features = (manifest.features || []).map((item) => item.name)
  assert.equal(features.includes('system.downloadtask'), false)
  assert.equal(features.includes('system.image'), false)
  assert.ok(features.includes('system.fetch'), 'preview downloads use the already declared fetch feature')
  assert.ok(features.includes('system.file'), 'cache copies use the already declared file feature')
})

console.log('\n' + passed + ' passed, ' + failed + ' failed')
if (failed > 0) process.exitCode = 1
