// Text metrics and row splitting, shared by pages/chat (the bubble preview) and
// pages/message (the full-message page).
//
// Why this is a module instead of a few helpers inside chat.ux: the full-message
// page renders the very same rows the bubble is built from, and both have to
// agree on where a line breaks. Two copies would drift, and the watch has no
// inspector to show the drift.
//
// The shape that renders on this firmware is one `text` per visual line, with a
// definite pixel width and `lines: 1` (see docs/design.md §11). Natural
// multi-line text inside a bubble measured 0 tall for three releases, so the
// wrap is estimated here and the template only ever renders single-line rows.

// The bubble is 394 (413 on the rect screen) wide with 16px on each side.
export const ROW_WIDTH = 362

// Font scale drives both a class name (colour/type) and the metrics used to
// split a message into single-line rows.
export const FONT_SCALES = ['small', 'normal', 'large']
export const FONT_METRICS = {
  small: { size: 20 },
  normal: { size: 23 },
  large: { size: 27 }
}

/** Unknown or missing scale names fall back to `normal`, never to NaN. */
export function scaleName(value) {
  return FONT_SCALES.indexOf(value) >= 0 ? value : 'normal'
}

export function fontSizeOf(value) {
  return FONT_METRICS[scaleName(value)].size
}

/** CJK, kana, hangul and fullwidth forms are two latin units wide. */
export function isWideChar(code) {
  return (
    (code >= 0x1100 && code <= 0x115f) ||
    (code >= 0x2e80 && code <= 0xa4cf) ||
    (code >= 0xac00 && code <= 0xd7a3) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0xfe30 && code <= 0xfe4f) ||
    (code >= 0xff00 && code <= 0xff60) ||
    (code >= 0xffe0 && code <= 0xffe6)
  )
}

/**
 * Width of one *code point* (not one UTF-16 unit) in half-latin units.
 *
 * Emoji live above the BMP, so they arrive here as a single code point of two
 * UTF-16 units — the old `charCodeAt(0)` read the high surrogate and cost the
 * pair 1 unit, which is why a bubble full of emoji overflowed its 362px row.
 * Zero-width joiners and variation selectors (the U+FE0F in ❤️) cost nothing:
 * they are invisible, and charging them for a slot wrapped rows too early.
 */
export function glyphCost(ch) {
  if (!ch) return 0
  const code = typeof ch.codePointAt === 'function' ? ch.codePointAt(0) : ch.charCodeAt(0)
  if (code === 0x200d || code === 0xfe0f || code === 0xfe0e) return 0
  // Emoji, pictographs and the dingbat/arrow block the emoji set borrows from.
  if (code >= 0x1f000 && code <= 0x1faff) return 2
  if (code >= 0x2190 && code <= 0x2bff) return 2
  if (code >= 0x2600 && code <= 0x27bf) return 2
  return isWideChar(code) ? 2 : 1
}

/**
 * Splits text into single-line rows of at most `ROW_WIDTH` design pixels.
 *
 * A row is a fixed-width `lines: 1` text, so the wrapping has to be estimated:
 * CJK counts 2 units, latin 1, and one row holds ROW_WIDTH / (size / 2) units.
 * A row can therefore end a glyph narrow or wide.
 *
 * `maxRows` caps the result (the bubble shows a preview); the last kept row
 * ends in an ellipsis. Omit it for the full message page.
 */
/** Width of one row in half-latin units at the given pixel width and font size. */
function rowBudget(size, width) {
  const metrics = Number(size) > 0 ? Number(size) : FONT_METRICS.normal.size
  const pixels = Number(width) > 0 ? Number(width) : ROW_WIDTH
  return Math.max(6, Math.floor(pixels / (metrics / 2)))
}

export function splitRows(text, size, maxRows, width) {
  const source = String(text == null ? '' : text)
  // One unit is half a latin glyph: a latin char is 1, a CJK glyph 2.
  const perRow = rowBudget(size, width)
  const cap = Number(maxRows) > 0 ? Number(maxRows) : 0
  const rows = []
  const paragraphs = source.split('\n')
  // The cap is enforced while splitting: a 5000-character message must not build
  // 300 row strings that are then thrown away. `truncated` is what appends the
  // ellipsis — and it is only true when there really is more text.
  let truncated = false

  for (let p = 0; p < paragraphs.length; p += 1) {
    const chars = Array.from(paragraphs[p])
    let row = ''
    let used = 0
    for (let i = 0; i < chars.length; i += 1) {
      const cost = glyphCost(chars[i])
      if (row && used + cost > perRow) {
        rows.push(row)
        row = ''
        used = 0
        if (cap && rows.length >= cap) {
          truncated = true
          break
        }
      }
      row += chars[i]
      used += cost
    }
    if (truncated) break
    rows.push(row)
    if (cap && rows.length >= cap && p < paragraphs.length - 1) {
      truncated = true
      break
    }
  }

  if (truncated) {
    // One glyph over the row budget is fine: the row clips at its width.
    rows[rows.length - 1] = rows[rows.length - 1] + '…'
  }
  return rows
}

/**
 * The last `maxRows` visual rows of `text` at `width` design pixels, oldest
 * first. The chat composer previews the tail of the draft, so the ellipsis
 * marks omitted *older* content and sits in front of the first returned row.
 * That row is trimmed from the start so '…' + content still fits its budget.
 */
export function tailRows(text, size, width, maxRows = 2) {
  const source = String(text == null ? '' : text)
  if (!source) return []
  const requested = Number(maxRows)
  const cap = requested >= 1 ? Math.floor(requested) : 2
  const rows = splitRows(source, size, 0, width)
  if (rows.length <= cap) return rows
  const tail = rows.slice(rows.length - cap)
  const perRow = rowBudget(size, width)
  const ellipsisCost = glyphCost('…')
  const chars = Array.from(tail[0])
  let used = 0
  for (let i = 0; i < chars.length; i += 1) used += glyphCost(chars[i])
  let start = 0
  while (start < chars.length && ellipsisCost + used > perRow) {
    used -= glyphCost(chars[start])
    start += 1
  }
  tail[0] = '…' + chars.slice(start).join('')
  return tail
}

/**
 * How many rows the whole message needs, without building the strings.
 * Used to decide whether the bubble needs a 「展开全文」 line.
 */
export function countRows(text, size) {
  const source = String(text == null ? '' : text)
  const metrics = Number(size) > 0 ? Number(size) : FONT_METRICS.normal.size
  const perRow = Math.max(6, Math.floor(ROW_WIDTH / (metrics / 2)))
  let rows = 0
  source.split('\n').forEach((paragraph) => {
    let used = 0
    rows += 1
    const chars = Array.from(paragraph)
    for (let i = 0; i < chars.length; i += 1) {
      const cost = glyphCost(chars[i])
      if (used + cost > perRow) {
        rows += 1
        used = 0
      }
      used += cost
    }
  })
  return rows
}

/** Clips to `limit` without cutting a surrogate pair in half. */
export function clipDisplay(value, limit) {
  const source = String(value == null ? '' : value)
  if (source.length <= limit) return source
  const last = source.charCodeAt(limit - 1)
  const cut = source.slice(0, last >= 0xd800 && last <= 0xdbff ? limit - 1 : limit)
  // An emoji is drawn as 「[name]」 here (see common/scripts/emoji.js), and a cut
  // in the middle of one leaves a lone 「[」. Dropping it reads better than a
  // bracket that opens nothing.
  return (cut.slice(-1) === '[' ? cut.slice(0, -1) : cut) + '…'
}

/** Removes one trailing character, surrogate pairs intact (backspace). */
export function trimLastChar(text) {
  const source = String(text || '')
  if (source.length === 0) return ''
  const last = source.charCodeAt(source.length - 1)
  if (last >= 0xdc00 && last <= 0xdfff && source.length >= 2) {
    return source.slice(0, source.length - 2)
  }
  return source.slice(0, source.length - 1)
}

export default {
  ROW_WIDTH,
  FONT_SCALES,
  FONT_METRICS,
  scaleName,
  fontSizeOf,
  isWideChar,
  glyphCost,
  splitRows,
  tailRows,
  countRows,
  clipDisplay,
  trimLastChar
}
