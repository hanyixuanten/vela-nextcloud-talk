// Vela platform adapter for image previews.
//
// Only the official `@system.fetch` (responseType: 'file') and `@system.file`
// operations are used:
//
//   fetch:  downloads the preview to Vela's temporary file URI;
//   file:   copies it into internal://cache (destination must not be a tmp
//           URI), reports its size and deletes cache files explicitly.
//
// `@system.downloadtask` and `@system.image` (compressImage) are not in the
// Vela docs linked from README and are not assumed to exist on the target
// firmware, so this adapter does not import or call them. The manager's
// adapter interface is injectable for tests and for a future device-verified
// enhancement.
//
// No credentials or URLs are logged here; Basic auth / guest cookies travel
// only in the `header` object, never in a URL or log line.

import fetch from '@system.fetch'
import file from '@system.file'

function errorText(data, code) {
  const payload = data && typeof data === 'object' ? data : {}
  const value = code !== undefined && code !== null && code !== ''
    ? code
    : (payload.code !== undefined && payload.code !== null ? payload.code : 'unknown')
  return 'code=' + value
}

export function createAdapter(impl) {
  const fetcher = (impl && impl.fetch) || fetch
  const files = (impl && impl.file) || file

  function fetchFile(options) {
    const opts = options || {}
    const url = String(opts.url || '')
    // HTTPS only, checked before any header (credentials) is attached.
    if (url.indexOf('https://') !== 0) {
      const err = new Error('preview requires https')
      err.code = 'HTTPS'
      return Promise.reject(err)
    }
    return new Promise(function (resolve, reject) {
      if (!fetcher || typeof fetcher.fetch !== 'function') {
        reject(new Error('fetch unavailable'))
        return
      }
      let settled = false
      function finish(fn, value) {
        if (settled) return
        settled = true
        fn(value)
      }
      try {
        fetcher.fetch({
          url: url,
          header: opts.headers || {},
          method: 'GET',
          responseType: 'file',
          success: function (response) {
            const res = response || {}
            finish(resolve, {
              code: Number(res.code),
              headers: res.headers || {},
              uri: res.data == null ? '' : String(res.data)
            })
          },
          fail: function (data, code) {
            const err = new Error('preview fetch failed: ' + errorText(data, code))
            err.code = code !== undefined && code !== null
              ? code
              : (data && typeof data === 'object' ? data.code : undefined)
            finish(reject, err)
          }
        })
      } catch (err) {
        finish(reject, new Error('preview fetch threw'))
      }
    })
  }

  function access(uri) {
    return new Promise(function (resolve) {
      if (!files || typeof files.access !== 'function') {
        resolve(true)
        return
      }
      try {
        files.access({
          uri: uri,
          success: function () { resolve(true) },
          fail: function () { resolve(false) }
        })
      } catch (err) {
        resolve(false)
      }
    })
  }

  function ensureDir(uri) {
    if (!files || typeof files.mkdir !== 'function') return Promise.resolve()
    return access(uri).then(function (exists) {
      if (exists) return undefined
      return new Promise(function (resolve, reject) {
        let settled = false
        try {
          files.mkdir({
            uri: uri,
            recursive: true,
            success: function () {
              if (settled) return
              settled = true
              resolve()
            },
            fail: function () {
              if (settled) return
              access(uri).then(function (now) {
                if (settled) return
                settled = true
                if (now) resolve()
                else reject(new Error('preview cache directory unavailable'))
              })
            }
          })
        } catch (err) {
          if (!settled) {
            settled = true
            reject(new Error('preview cache directory failed'))
          }
        }
      })
    })
  }

  function copyFile(srcUri, dstUri) {
    return new Promise(function (resolve, reject) {
      if (!files || typeof files.copy !== 'function') {
        reject(new Error('file.copy unavailable'))
        return
      }
      let settled = false
      try {
        files.copy({
          srcUri: srcUri,
          dstUri: dstUri,
          success: function (uri) {
            if (settled) return
            settled = true
            resolve(uri ? String(uri) : dstUri)
          },
          fail: function (data, code) {
            if (settled) return
            settled = true
            const err = new Error('preview copy failed: ' + errorText(data, code))
            err.code = code
            reject(err)
          }
        })
      } catch (err) {
        if (!settled) {
          settled = true
          reject(new Error('preview copy threw'))
        }
      }
    })
  }

  function removeFile(uri) {
    if (!uri || !files || typeof files.delete !== 'function') return Promise.resolve(false)
    return new Promise(function (resolve) {
      let settled = false
      try {
        files.delete({
          uri: uri,
          success: function () {
            if (settled) return
            settled = true
            resolve(true)
          },
          fail: function () {
            if (settled) return
            settled = true
            resolve(false)
          }
        })
      } catch (err) {
        if (!settled) {
          settled = true
          resolve(false)
        }
      }
    })
  }

  function fileSize(uri) {
    if (!uri || !files || typeof files.get !== 'function') return Promise.resolve(0)
    return new Promise(function (resolve) {
      let settled = false
      try {
        files.get({
          uri: uri,
          success: function (data) {
            if (settled) return
            settled = true
            const length = Number(data && data.length)
            resolve(Number.isFinite(length) && length > 0 ? length : 0)
          },
          fail: function () {
            if (settled) return
            settled = true
            resolve(0)
          }
        })
      } catch (err) {
        if (!settled) {
          settled = true
          resolve(0)
        }
      }
    })
  }

  function cleanupDir(uri) {
    if (!uri || !files || typeof files.rmdir !== 'function') return Promise.resolve(false)
    return new Promise(function (resolve) {
      let settled = false
      try {
        files.rmdir({
          uri: uri,
          recursive: true,
          success: function () {
            if (settled) return
            settled = true
            resolve(true)
          },
          fail: function () {
            if (settled) return
            settled = true
            resolve(false)
          }
        })
      } catch (err) {
        if (!settled) {
          settled = true
          resolve(false)
        }
      }
    })
  }

  return {
    fetchFile: fetchFile,
    ensureDir: ensureDir,
    copyFile: copyFile,
    removeFile: removeFile,
    fileSize: fileSize,
    cleanupDir: cleanupDir
  }
}

export default {
  createAdapter: createAdapter
}
