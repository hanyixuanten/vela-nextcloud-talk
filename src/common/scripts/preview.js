// Image previews for Nextcloud Talk file shares.
//
// Talk file messages carry a Rich Object (`type: "file"`) with the file id,
// name, mimetype, path, link, etag and `preview-available`. This module is the
// portable half of the preview feature:
//
//   - eligibility: only `image/*` with `preview-available === "yes"`;
//   - URL construction: account mode uses `/index.php/core/preview`, public
//     mode uses the share token from `file.link` and `publicpreview/{token}`;
//   - response validation: HTTP 200, PNG/JPEG only, and a 1 MB size ceiling;
//   - a bounded, coalescing downloader with a 2-request concurrency cap, a
//     15s wait timeout that ignores late callbacks, an LRU cache keyed by
//     fileId + etag + preview height, and explicit cache cleanup.
//
// Vela's `@system.fetch` / `@system.file` are reached only through the adapter
// created in preview-platform.js, so this file is also run by the Node tests
// without a watch or network. No binary data, base64 or ArrayBuffer is ever
// stored in a chat view: views keep only metadata, a state and a local URI.
//
// The official Vela docs list `responseType: "file"` on fetch and PNG/JPEG for
// <image>; webp/gif, downloadtask and compressImage are deliberately not
// assumed. Anything unsupported falls back to the text filename.

import base64Encode from './base64'

export const THUMB_PREVIEW_HEIGHT = 160
export const DETAIL_PREVIEW_HEIGHT = 320
export const MAX_AUTO_IMAGES = 4
export const MAX_CONCURRENT_PREVIEWS = 2
export const MAX_CACHE_ENTRIES = 8
export const MAX_PREVIEW_BYTES = 1024 * 1024
export const PREVIEW_TIMEOUT_MS = 15000
export const PREVIEW_CACHE_DIR = 'internal://cache/nctalk-preview/'

// <image> on Vela is documented for png/jpg. `image/jpg` is accepted as the
// occasional non-standard spelling of JPEG; webp/gif are not.
const SUPPORTED_TYPES = ['image/png', 'image/jpeg', 'image/jpg']

function normaliseBaseUrl(value) {
  return String(value == null ? '' : value).trim().replace(/\/+$/, '')
}

/**
 * Parse an absolute URL by hand: this runtime does not document a `URL` global
 * (the same reason roomlink.js parses links itself).
 */
function parseHttpsUrl(value) {
  const text = String(value == null ? '' : value).trim()
  const match = /^([a-zA-Z][a-zA-Z0-9+.-]*):\/\/([^/?#]*)([^?#]*)(?:\?([^#]*))?(?:#.*)?$/.exec(text)
  if (!match) return null
  const host = match[2]
  if (!host || /\s/.test(host) || host.indexOf('@') >= 0) return null
  return {
    scheme: match[1].toLowerCase(),
    host: host.toLowerCase(),
    path: match[3] || '',
    query: match[4] || ''
  }
}

/** Canonical HTTPS server root (a subdirectory prefix is kept). */
function httpsBaseUrl(settings) {
  const raw = normaliseBaseUrl(settings && settings.baseUrl)
  if (!raw) return ''
  if (raw.indexOf('?') >= 0 || raw.indexOf('#') >= 0) return ''
  const parsed = parseHttpsUrl(raw)
  if (!parsed || parsed.scheme !== 'https') return ''
  const marker = raw.indexOf('://')
  if (marker < 0) return ''
  return 'https://' + raw.slice(marker + 3)
}

function isPublicSettings(settings) {
  return String(settings && settings.mode) === 'public'
}

function previewHeight(value) {
  const height = Number(value)
  return Number.isFinite(height) && height > 0 ? Math.floor(height) : THUMB_PREVIEW_HEIGHT
}

function shareTokenFromPath(path) {
  const parts = String(path || '').split('/')
  for (let i = 0; i < parts.length - 1; i += 1) {
    if (parts[i].toLowerCase() === 's') {
      const token = parts[i + 1]
      if (/^[A-Za-z0-9_-]+$/.test(token)) return token
    }
  }
  return ''
}

/** The share token of a Talk file's `link` (absolute or a same-host path). */
export function shareTokenFromLink(link) {
  const text = String(link == null ? '' : link).trim()
  if (!text) return ''
  if (text.charAt(0) === '/') return shareTokenFromPath(text.split(/[?#]/)[0])
  const parsed = parseHttpsUrl(text)
  return parsed ? shareTokenFromPath(parsed.path) : ''
}

/** `{ key, file }` entries of the Rich Object parameters whose type is file. */
export function fileEntries(message) {
  const params = (message && message.messageParameters) || {}
  const entries = []
  const keys = Object.keys(params)
  for (let i = 0; i < keys.length; i += 1) {
    const file = params[keys[i]]
    if (file && typeof file === 'object' && file.type === 'file') {
      entries.push({ key: keys[i], file: file })
    }
  }
  return entries
}

export function fileParameters(message) {
  return fileEntries(message).map((entry) => entry.file)
}

/** Only image files the server says it can preview are candidates. */
export function isEligibleImage(file) {
  if (!file || typeof file !== 'object') return false
  const mimetype = String(file.mimetype || '').toLowerCase()
  const id = file.id
  return mimetype.indexOf('image/') === 0 &&
    file['preview-available'] === 'yes' &&
    id !== undefined && id !== null && String(id) !== ''
}

function linkAllowed(file, settings, needToken) {
  const rawLink = file && file.link != null ? String(file.link).trim() : ''
  if (!rawLink) return !needToken
  if (rawLink.charAt(0) === '/') {
    // Relative link: same host by definition. A public preview still needs /s/.
    return !needToken || Boolean(shareTokenFromLink(rawLink))
  }
  const parsed = parseHttpsUrl(rawLink)
  if (!parsed || parsed.scheme !== 'https') return false
  const base = httpsBaseUrl(settings)
  if (!base) return false
  const baseParsed = parseHttpsUrl(base)
  if (!baseParsed || parsed.host !== baseParsed.host) return false
  if (needToken) return Boolean(shareTokenFromLink(rawLink))
  return true
}

/**
 * Build the server preview URL for a file rich object.
 *
 * Account mode:
 *   {baseUrl}/index.php/core/preview?fileId=...&x=-1&y=...&a=true&etag=...
 * Public conversation mode:
 *   {baseUrl}/index.php/apps/files_sharing/publicpreview/{token}?file=...
 *     &x=-1&y=...&a=true&etag=...
 * where `file` is the encoded `path` only when it starts with `/`, otherwise
 * an empty string (single-file shares ignore it). Credentials are never part
 * of the URL and foreign-host links fall back to no URL at all.
 */
export function buildPreviewUrl(file, settings, height) {
  if (!isEligibleImage(file)) return ''
  const base = httpsBaseUrl(settings)
  if (!base) return ''
  const publicMode = isPublicSettings(settings)
  if (!linkAllowed(file, settings, publicMode)) return ''
  const y = previewHeight(height)
  const etag = encodeURIComponent(file.etag == null ? '' : String(file.etag))
  if (publicMode) {
    const token = shareTokenFromLink(file.link)
    if (!token) return ''
    const path = file.path == null ? '' : String(file.path)
    const fileParam = path.charAt(0) === '/' ? encodeURIComponent(path) : ''
    return base + '/index.php/apps/files_sharing/publicpreview/' + encodeURIComponent(token) +
      '?file=' + fileParam + '&x=-1&y=' + y + '&a=true&etag=' + etag
  }
  return base + '/index.php/core/preview?fileId=' +
    encodeURIComponent(String(file.id)) +
    '&x=-1&y=' + y + '&a=true&etag=' + etag
}

/**
 * Request headers for a preview fetch.
 *
 * Account mode uses Basic auth with the configured app password; public mode
 * uses the guest session cookie when one exists and never sends Authorization.
 * Returns null when account credentials are not configured.
 */
export function previewHeaders(settings) {
  const s = settings || {}
  if (isPublicSettings(s)) {
    const cookie = String(s.sessionCookies || '').trim()
    return cookie ? { Cookie: cookie } : {}
  }
  const user = String(s.user || '')
  const password = String(s.appPassword || '')
  if (!user || !password) return null
  return { Authorization: 'Basic ' + base64Encode(user + ':' + password) }
}

/** Cache key: fileId + etag + preview size, as three stable segments. */
export function previewCacheKey(file, height) {
  const id = file && file.id != null ? String(file.id) : ''
  const etag = file && file.etag != null ? String(file.etag) : ''
  return id + ':' + etag + ':' + previewHeight(height)
}

/** Everything needed to fetch one preview, or null when it is not allowed. */
export function buildPreviewRequest(file, settings, height) {
  const url = buildPreviewUrl(file, settings, height)
  if (!url) return null
  const headers = previewHeaders(settings)
  if (!headers) return null
  return {
    url: url,
    headers: headers,
    cacheKey: previewCacheKey(file, height),
    height: previewHeight(height),
    fileId: file && file.id != null ? String(file.id) : '',
    etag: file && file.etag != null ? String(file.etag) : ''
  }
}

export function canPreview(file, settings, height) {
  return Boolean(buildPreviewRequest(file, settings, height))
}

/** A plain metadata copy kept on a view; never credentials or binary data. */
export function pickPreviewFile(file) {
  return {
    id: file.id,
    name: String(file.name == null ? '' : file.name).replace(/\s+/g, ' ').trim(),
    mimetype: String(file.mimetype || ''),
    size: Number(file.size) || 0,
    path: String(file.path == null ? '' : file.path),
    link: String(file.link == null ? '' : file.link),
    etag: String(file.etag == null ? '' : file.etag),
    'preview-available': String(file['preview-available'] == null ? '' : file['preview-available']),
    width: Number(file.width) || 0,
    height: Number(file.height) || 0
  }
}

/**
 * Display summary of a file share: first file name, optional "+N" for the
 * rest, and the first eligible image among the parameters (if any).
 */
export function fileSummaryOf(message, fallbackName) {
  const entries = fileEntries(message)
  const fallback = String(fallbackName == null || fallbackName === '' ? 'file' : fallbackName)
  if (!entries.length) return { count: 0, entries: [], line: '', firstName: '' }
  const first = entries[0].file
  let firstName = String(first.name == null ? '' : first.name).replace(/\s+/g, ' ').trim()
  if (!firstName) firstName = String(first.id == null ? '' : first.id).trim()
  if (!firstName) firstName = fallback
  const line = firstName + (entries.length > 1 ? ' +' + (entries.length - 1) : '')
  return { count: entries.length, entries: entries, line: line, firstName: firstName }
}

export function summarizeMessage(message, settings, fallbackName) {
  const summary = fileSummaryOf(message, fallbackName)
  let imageFile = null
  let imageKey = ''
  for (let i = 0; i < summary.entries.length; i += 1) {
    const file = summary.entries[i].file
    if (!isEligibleImage(file)) continue
    const request = buildPreviewRequest(file, settings, THUMB_PREVIEW_HEIGHT)
    if (!request) continue
    imageFile = pickPreviewFile(file)
    imageKey = request.cacheKey
    break
  }
  return {
    count: summary.count,
    entries: summary.entries,
    line: summary.line,
    firstName: summary.firstName,
    imageFile: imageFile,
    imageKey: imageKey
  }
}

export function captionSource(message) {
  const entries = fileEntries(message)
  let text = message && message.message != null ? String(message.message) : ''
  if (!entries.length) return text
  const original = text
  for (let i = 0; i < entries.length; i += 1) {
    text = text.split('{' + entries[i].key + '}').join(' ')
  }
  if (text !== original) {
    text = text.replace(/[ \t]{2,}/g, ' ')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n[ \t]+/g, '\n')
      .trim()
  }
  return text
}

function headerValue(headers, name) {
  if (!headers) return ''
  const target = String(name).toLowerCase()
  const keys = Object.keys(headers)
  for (let i = 0; i < keys.length; i += 1) {
    if (keys[i].toLowerCase() === target) {
      const raw = headers[keys[i]]
      if (Array.isArray(raw)) return raw.length ? String(raw[0]) : ''
      return raw == null ? '' : String(raw)
    }
  }
  return ''
}

/**
 * Check a fetch response before using its temporary file. `ok` is only true
 * for HTTP 200 with a PNG/JPEG Content-Type and a plausible, bounded size.
 */
export function classifyPreviewResponse(response, maxBytes) {
  const limit = Number(maxBytes) > 0 ? Number(maxBytes) : MAX_PREVIEW_BYTES
  const code = Number(response && response.code)
  if (code !== 200) return { ok: false, reason: 'status' }
  const rawType = headerValue(response && response.headers, 'content-type').split(';')[0].trim().toLowerCase()
  if (!rawType) return { ok: false, reason: 'type' }
  if (SUPPORTED_TYPES.indexOf(rawType) < 0) return { ok: false, reason: 'unsupported' }
  const rawLength = headerValue(response && response.headers, 'content-length').trim()
  let length = 0
  if (rawLength) {
    if (!/^\d+$/.test(rawLength)) return { ok: false, reason: 'length' }
    length = Number(rawLength)
    if (!Number.isFinite(length) || length <= 0) return { ok: false, reason: 'length' }
    if (length > limit) return { ok: false, reason: 'too-large' }
  }
  return { ok: true, type: rawType, length: length }
}

function hashString(value) {
  const text = String(value == null ? '' : value)
  let hash = 5381
  for (let i = 0; i < text.length; i += 1) {
    hash = ((hash * 33) ^ text.charCodeAt(i)) >>> 0
  }
  return hash.toString(16)
}

/** Destination in the app cache directory (never a tmp URI). */
export function previewCacheUri(key, contentType, seq) {
  const type = String(contentType || '').toLowerCase()
  const extension = type === 'image/png' ? 'png' : 'jpg'
  return PREVIEW_CACHE_DIR + 'p_' + hashString(key) + '_' + String(Number(seq) || 0) + '.' + extension
}

function fingerprint(settings) {
  const s = settings || {}
  return [
    String(s.mode || 'account'),
    String(s.baseUrl || ''),
    String(s.user || ''),
    String(s.roomToken || '')
  ].join('|')
}

/**
 * Bounded preview downloader. `adapter` supplies the platform operations:
 *   fetchFile({url, headers}) -> Promise<{code, headers, uri}>
 *   ensureDir(uri) -> Promise
 *   copyFile(srcUri, dstUri) -> Promise<dstUri>
 *   removeFile(uri) -> Promise
 *   fileSize(uri) -> Promise<number>
 *   cleanupDir(uri) -> Promise
 */
export function createPreviewManager(options) {
  const opts = options || {}
  const adapter = opts.adapter || {}
  const timeoutMs = Number(opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : PREVIEW_TIMEOUT_MS
  const maxBytes = Number(opts.maxBytes) > 0 ? Number(opts.maxBytes) : MAX_PREVIEW_BYTES
  const maxConcurrent = Number(opts.maxConcurrent) > 0
    ? Math.floor(Number(opts.maxConcurrent))
    : MAX_CONCURRENT_PREVIEWS
  const maxEntries = Number(opts.maxEntries) > 0
    ? Math.floor(Number(opts.maxEntries))
    : MAX_CACHE_ENTRIES
  const defaultHeight = Number(opts.defaultHeight) > 0
    ? Number(opts.defaultHeight)
    : THUMB_PREVIEW_HEIGHT
  const scheduleTimeout = typeof opts.setTimeout === 'function' ? opts.setTimeout : setTimeout
  const cancelTimeout = typeof opts.clearTimeout === 'function' ? opts.clearTimeout : clearTimeout
  const logger = typeof opts.log === 'function' ? opts.log : function () {}

  let entries = Object.create(null)
  let pending = Object.create(null)
  let queue = []
  let activeCount = 0
  let usedSeq = 0
  let cacheSeq = 0
  let activeKeys = null
  let disposed = false
  let settings = opts.settings || {}
  let settingsFingerprint = fingerprint(settings)
  let dirReady = null

  function safeRemove(uri) {
    if (!uri || typeof adapter.removeFile !== 'function') return
    try {
      const result = adapter.removeFile(uri)
      if (result && typeof result.catch === 'function') result.catch(function () {})
    } catch (err) {
      logger('preview: remove failed')
    }
  }

  function dropAllEntries() {
    const keys = Object.keys(entries)
    for (let i = 0; i < keys.length; i += 1) {
      const entry = entries[keys[i]]
      delete entries[keys[i]]
      if (entry) safeRemove(entry.uri)
    }
  }

  function storeEntry(key, uri, type, size) {
    if (entries[key] && entries[key].uri !== uri) safeRemove(entries[key].uri)
    entries[key] = { key: key, uri: uri, type: type, size: size, used: ++usedSeq }
    let keys = Object.keys(entries)
    while (keys.length > maxEntries) {
      let victimKey = ''
      let victimUsed = Infinity
      for (let i = 0; i < keys.length; i += 1) {
        const candidate = entries[keys[i]]
        if (candidate && candidate.used < victimUsed) {
          victimUsed = candidate.used
          victimKey = keys[i]
        }
      }
      if (!victimKey) break
      const victim = entries[victimKey]
      delete entries[victimKey]
      if (victim && victim.uri !== uri) safeRemove(victim.uri)
      keys = Object.keys(entries)
    }
  }

  function finishTask(task, result) {
    if (!task || task.settled) return
    task.settled = true
    if (task.timer !== null && task.timer !== undefined) {
      cancelTimeout(task.timer)
      task.timer = null
    }
    if (pending[task.key] === task) delete pending[task.key]
    task.resolve(result)
  }

  function ensureDir() {
    if (dirReady) return dirReady
    if (typeof adapter.ensureDir !== 'function') {
      dirReady = Promise.resolve()
      return dirReady
    }
    dirReady = Promise.resolve().then(function () {
      return adapter.ensureDir(PREVIEW_CACHE_DIR)
    }).catch(function (err) {
      dirReady = null
      throw err
    })
    return dirReady
  }

  function runTask(task) {
    let tempUri = ''
    let cachedUri = ''
    let finished = false

    function isCancelled() {
      return task.cancelled || disposed
    }

    function finish(result, keepCache) {
      if (finished) return
      finished = true
      if (task.timer !== null && task.timer !== undefined) {
        cancelTimeout(task.timer)
        task.timer = null
      }
      if (!keepCache) {
        if (tempUri) safeRemove(tempUri)
        if (cachedUri) safeRemove(cachedUri)
      }
      finishTask(task, result)
      activeCount = Math.max(0, activeCount - 1)
      pump()
    }

    function fetchStage() {
      if (typeof adapter.fetchFile !== 'function') {
        return Promise.reject({ reason: 'adapter' })
      }
      return new Promise(function (resolve, reject) {
        let settled = false
        let fetchPromise
        try {
          fetchPromise = Promise.resolve(adapter.fetchFile({
            url: task.request.url,
            headers: task.request.headers
          }))
        } catch (err) {
          reject({ reason: 'fetch' })
          return
        }
        // A late answer after the timeout/cancel is ignored; hand a temp URI
        // it produced back for cleanup.
        fetchPromise.then(function (late) {
          if (late && late.uri && (finished || isCancelled())) safeRemove(late.uri)
        }, function () {})

        task.timer = scheduleTimeout(function () {
          if (settled) return
          settled = true
          task.timer = null
          reject({ reason: isCancelled() ? 'cancelled' : 'timeout' })
        }, timeoutMs)

        fetchPromise.then(function (res) {
          if (settled) return
          settled = true
          if (task.timer !== null && task.timer !== undefined) {
            cancelTimeout(task.timer)
            task.timer = null
          }
          if (isCancelled()) {
            if (res && res.uri) safeRemove(res.uri)
            resolve(null)
            return
          }
          resolve(res || null)
        }, function () {
          if (settled) return
          settled = true
          if (task.timer !== null && task.timer !== undefined) {
            cancelTimeout(task.timer)
            task.timer = null
          }
          reject({ reason: 'fetch' })
        })
      })
    }

    ensureDir().then(fetchStage).then(function (res) {
      if (res === null) {
        finish({ ok: false, reason: 'cancelled' }, false)
        return null
      }
      if (isCancelled()) {
        if (res && res.uri) safeRemove(res.uri)
        finish({ ok: false, reason: 'cancelled' }, false)
        return null
      }
      tempUri = res && res.uri ? String(res.uri) : ''
      const check = classifyPreviewResponse(res, maxBytes)
      if (!check.ok) {
        finish({ ok: false, reason: check.reason }, false)
        return null
      }
      if (!tempUri) {
        finish({ ok: false, reason: 'no-file' }, false)
        return null
      }
      const tempSizePromise = typeof adapter.fileSize === 'function'
        ? Promise.resolve().then(function () {
            return adapter.fileSize(tempUri)
          }).then(function (size) {
            const n = Number(size)
            return Number.isFinite(n) && n > 0 ? n : 0
          }, function () { return 0 })
        : Promise.resolve(0)

      return tempSizePromise.then(function (tempSize) {
        if (isCancelled()) {
          finish({ ok: false, reason: 'cancelled' }, false)
          return null
        }
        if (tempSize > maxBytes) {
          finish({ ok: false, reason: 'too-large' }, false)
          return null
        }
        if (typeof adapter.copyFile !== 'function') {
          finish({ ok: false, reason: 'adapter' }, false)
          return null
        }
        cachedUri = previewCacheUri(task.key, check.type, ++cacheSeq)
        return Promise.resolve().then(function () {
          return adapter.copyFile(tempUri, cachedUri)
        }).then(function (dest) {
          if (dest) cachedUri = String(dest)
          if (isCancelled()) {
            finish({ ok: false, reason: 'cancelled' }, false)
            return null
          }
          if (activeKeys && !activeKeys[task.key]) {
            finish({ ok: false, reason: 'inactive' }, false)
            return null
          }
          // The temp file has served its purpose; the cache copy is what the
          // view references from now on.
          safeRemove(tempUri)
          tempUri = ''
          const cacheSizePromise = typeof adapter.fileSize === 'function'
            ? Promise.resolve().then(function () {
                return adapter.fileSize(cachedUri)
              }).then(function (size) {
                const n = Number(size)
                return Number.isFinite(n) && n > 0 ? n : 0
              }, function () { return 0 })
            : Promise.resolve(0)
          return cacheSizePromise.then(function (cacheSize) {
            if (isCancelled()) {
              finish({ ok: false, reason: 'cancelled' }, false)
              return null
            }
            if (activeKeys && !activeKeys[task.key]) {
              finish({ ok: false, reason: 'inactive' }, false)
              return null
            }
            if (cacheSize > maxBytes || tempSize > maxBytes || check.length > maxBytes) {
              finish({ ok: false, reason: 'too-large' }, false)
              return null
            }
            const effective = cacheSize || tempSize || check.length
            if (!effective || effective <= 0) {
              finish({ ok: false, reason: 'unverified' }, false)
              return null
            }
            storeEntry(task.key, cachedUri, check.type, effective)
            const uri = cachedUri
            finish({ ok: true, uri: uri, type: check.type, size: effective, cached: false }, true)
            return null
          })
        }, function () {
          finish({ ok: false, reason: 'copy' }, false)
          return null
        })
      })
    }).catch(function (err) {
      finish({ ok: false, reason: (err && err.reason) || 'failed' }, false)
    })
  }

  function pump() {
    if (disposed) return
    while (activeCount < maxConcurrent && queue.length > 0) {
      const task = queue.shift()
      if (!task || task.settled || task.cancelled) continue
      if (activeKeys && !activeKeys[task.key]) {
        task.cancelled = true
        finishTask(task, { ok: false, reason: 'inactive' })
        continue
      }
      task.started = true
      activeCount += 1
      runTask(task)
    }
  }

  function configure(nextSettings) {
    const next = nextSettings || {}
    const nextFingerprint = fingerprint(next)
    settings = next
    if (settingsFingerprint && nextFingerprint !== settingsFingerprint) {
      dropAllEntries()
    }
    settingsFingerprint = nextFingerprint
  }

  function load(file, height, loadOptions) {
    if (disposed) return Promise.resolve({ ok: false, reason: 'disposed' })
    const requested = Number(height) > 0 ? Number(height) : defaultHeight
    const request = buildPreviewRequest(file, settings, requested)
    if (!request) return Promise.resolve({ ok: false, reason: 'ineligible' })
    const key = request.cacheKey
    if (activeKeys && !activeKeys[key]) return Promise.resolve({ ok: false, reason: 'inactive' })
    const hit = entries[key]
    if (hit) {
      hit.used = ++usedSeq
      return Promise.resolve({
        ok: true,
        uri: hit.uri,
        type: hit.type,
        size: hit.size,
        cached: true
      })
    }
    if (pending[key] && !pending[key].cancelled) return pending[key].promise
    let resolveTask
    const promise = new Promise(function (resolve) { resolveTask = resolve })
    const task = {
      key: key,
      request: request,
      promise: promise,
      resolve: resolveTask,
      cancelled: false,
      started: false,
      settled: false,
      timer: null
    }
    pending[key] = task
    queue.push(task)
    pump()
    return promise
  }

  /** Keep only cached/pending entries whose keys are still used by the page. */
  function retain(keys) {
    const map = Object.create(null)
    if (keys) {
      for (let i = 0; i < keys.length; i += 1) {
        if (keys[i] !== undefined && keys[i] !== null && keys[i] !== '') map[String(keys[i])] = true
      }
    }
    activeKeys = map
    const cachedKeys = Object.keys(entries)
    for (let i = 0; i < cachedKeys.length; i += 1) {
      const key = cachedKeys[i]
      if (!map[key]) {
        const entry = entries[key]
        delete entries[key]
        if (entry) safeRemove(entry.uri)
      }
    }
    const pendingKeys = Object.keys(pending)
    for (let i = 0; i < pendingKeys.length; i += 1) {
      const key = pendingKeys[i]
      const task = pending[key]
      if (task && !map[key]) {
        task.cancelled = true
        if (!task.started) finishTask(task, { ok: false, reason: 'inactive' })
      }
    }
  }

  /** Remove one cached file and stop accepting a pending download for it. */
  function drop(key) {
    const k = String(key == null ? '' : key)
    if (!k) return
    if (entries[k]) {
      const entry = entries[k]
      delete entries[k]
      safeRemove(entry.uri)
    }
    if (pending[k]) {
      pending[k].cancelled = true
      if (!pending[k].started) finishTask(pending[k], { ok: false, reason: 'dropped' })
    }
  }

  function dispose() {
    if (disposed) return Promise.resolve()
    disposed = true
    const pendingKeys = Object.keys(pending)
    for (let i = 0; i < pendingKeys.length; i += 1) {
      const task = pending[pendingKeys[i]]
      if (!task) continue
      task.cancelled = true
      if (!task.started) finishTask(task, { ok: false, reason: 'disposed' })
    }
    queue = []
    dropAllEntries()
    if (typeof adapter.cleanupDir === 'function') {
      try {
        return Promise.resolve(adapter.cleanupDir(PREVIEW_CACHE_DIR)).then(function () {}, function () {})
      } catch (err) {
        return Promise.resolve()
      }
    }
    return Promise.resolve()
  }

  function getStats() {
    let queued = 0
    for (let i = 0; i < queue.length; i += 1) {
      const task = queue[i]
      if (task && !task.settled && !task.cancelled) queued += 1
    }
    return {
      active: activeCount,
      queued: queued,
      entries: Object.keys(entries).length,
      pending: Object.keys(pending).length
    }
  }

  return {
    configure: configure,
    load: load,
    retain: retain,
    drop: drop,
    dispose: dispose,
    getStats: getStats
  }
}

export default {
  THUMB_PREVIEW_HEIGHT,
  DETAIL_PREVIEW_HEIGHT,
  MAX_AUTO_IMAGES,
  MAX_CONCURRENT_PREVIEWS,
  MAX_CACHE_ENTRIES,
  MAX_PREVIEW_BYTES,
  PREVIEW_TIMEOUT_MS,
  PREVIEW_CACHE_DIR,
  fileEntries,
  fileParameters,
  isEligibleImage,
  shareTokenFromLink,
  buildPreviewUrl,
  previewHeaders,
  previewCacheKey,
  buildPreviewRequest,
  canPreview,
  pickPreviewFile,
  fileSummaryOf,
  summarizeMessage,
  captionSource,
  classifyPreviewResponse,
  previewCacheUri,
  createManager: createPreviewManager
}
