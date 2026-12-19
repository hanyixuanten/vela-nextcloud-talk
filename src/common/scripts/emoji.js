// Emoji on a watch that has no emoji font.
//
// The system font on this firmware carries no pictographs: every emoji the app
// asked it to draw came back as an empty box (1.3.0 shipped a 4x4 sheet of them
// and a reaction line built from them). Replacing the font is not an option and
// a colour-emoji font is far too large for an .rpk, so the app stopped asking
// the font at all: an emoji is *named* instead.
//
//   sheet / picker   the key shows 「赞」, tapping it still sends 👍
//   message body     👍 in a message renders as 「[赞]」
//   reactions        「[赞]2」 instead of a box and a count
//
// The codepoint itself is never rewritten on the way to the server — only what
// is drawn changes (see format.renderMessage and pages/chat).
//
// Keys live in i18n (`emoji.*`) so the names follow the UI language; this table
// only says which key belongs to which sequence.

const VARIATION = '\uFE0F'

// Every entry is selectable in the sheet (4 pages of 16) and named in messages;
// the order is the sheet order. Entries not listed here still render as
// 「[表情]」.
export const EMOJI = [
  { char: '😀', key: 'emoji.grin' },
  { char: '😂', key: 'emoji.joy' },
  { char: '😅', key: 'emoji.sweat' },
  { char: '😍', key: 'emoji.love' },
  { char: '😭', key: 'emoji.cry' },
  { char: '😮', key: 'emoji.wow' },
  { char: '😡', key: 'emoji.angry' },
  { char: '😴', key: 'emoji.sleep' },
  { char: '👍', key: 'emoji.like' },
  { char: '👎', key: 'emoji.dislike' },
  { char: '👏', key: 'emoji.clap' },
  { char: '🙏', key: 'emoji.please' },
  { char: '❤️', key: 'emoji.heart' },
  { char: '🎉', key: 'emoji.party' },
  { char: '🔥', key: 'emoji.fire' },
  { char: '🤔', key: 'emoji.think' },
  { char: '😄', key: 'emoji.smile' },
  { char: '😊', key: 'emoji.blush' },
  { char: '😉', key: 'emoji.wink' },
  { char: '😎', key: 'emoji.cool' },
  { char: '😢', key: 'emoji.sad' },
  { char: '😱', key: 'emoji.scream' },
  { char: '🤣', key: 'emoji.rofl' },
  { char: '😐', key: 'emoji.neutral' },
  { char: '🙄', key: 'emoji.eyeroll' },
  { char: '🤗', key: 'emoji.hug' },
  { char: '🤝', key: 'emoji.handshake' },
  { char: '💪', key: 'emoji.muscle' },
  { char: '👌', key: 'emoji.ok' },
  { char: '👋', key: 'emoji.wave' },
  { char: '💯', key: 'emoji.hundred' },
  { char: '✨', key: 'emoji.sparkles' },
  { char: '💔', key: 'emoji.broken' },
  { char: '💤', key: 'emoji.zzz' },
  { char: '🍺', key: 'emoji.beer' },
  { char: '🎂', key: 'emoji.cake' },
  { char: '🌹', key: 'emoji.rose' },
  { char: '🥰', key: 'emoji.loveface' },
  { char: '😜', key: 'emoji.playful' },
  { char: '😏', key: 'emoji.smirk' },
  { char: '😬', key: 'emoji.grimace' },
  { char: '😳', key: 'emoji.shy' },
  { char: '😤', key: 'emoji.huff' },
  { char: '🥳', key: 'emoji.celebrate' },
  { char: '😇', key: 'emoji.angel' },
  { char: '🤩', key: 'emoji.starstruck' },
  { char: '🥺', key: 'emoji.pleading' },
  { char: '😷', key: 'emoji.mask' },
  { char: '🤒', key: 'emoji.sick' },
  { char: '🤯', key: 'emoji.mindblown' },
  { char: '😕', key: 'emoji.confused' },
  { char: '😋', key: 'emoji.yummy' },
  { char: '🥱', key: 'emoji.yawn' },
  { char: '😰', key: 'emoji.anxious' },
  { char: '🥶', key: 'emoji.cold' },
  { char: '🥵', key: 'emoji.hot' },
  { char: '🐶', key: 'emoji.dog' },
  { char: '🐱', key: 'emoji.cat' },
  { char: '🍎', key: 'emoji.apple' },
  { char: '☕', key: 'emoji.coffee' },
  { char: '🚀', key: 'emoji.rocket' },
  { char: '🌈', key: 'emoji.rainbow' },
  { char: '🎁', key: 'emoji.gift' },
  { char: '🎵', key: 'emoji.music' }
]

const BY_CHAR = {}
EMOJI.forEach((entry) => {
  BY_CHAR[entry.char] = entry.key
})

// Longest sequence first: 「❤️」 is two code points and must win over any
// shorter key that happens to be its prefix.
const CHARS = EMOJI.map((entry) => entry.char).sort((a, b) => b.length - a.length)

/** i18n key for one emoji sequence, or '' when the app has no name for it. */
export function labelKeyOf(char) {
  const text = String(char == null ? '' : char)
  if (!text) return ''
  if (BY_CHAR[text]) return BY_CHAR[text]
  // Tolerate a variation selector that a server or a keyboard left out/added.
  const bare = text.split(VARIATION).join('')
  for (let i = 0; i < EMOJI.length; i += 1) {
    if (EMOJI[i].char.split(VARIATION).join('') === bare) return EMOJI[i].key
  }
  return ''
}

function isEmojiCode(code) {
  return (
    (code >= 0x1f000 && code <= 0x1faff) ||
    (code >= 0x2600 && code <= 0x27bf) ||
    (code >= 0x2b00 && code <= 0x2bff) ||
    (code >= 0x1f1e6 && code <= 0x1f1ff) ||
    code === 0x203c ||
    code === 0x2049
  )
}

function lengthOf(code) {
  return code > 0xffff ? 2 : 1
}

// No String.fromCodePoint / startsWith here: this file runs unchanged on the
// watch, and the firmware's jsc build is not worth betting on for either.
function fromCode(code) {
  if (code <= 0xffff) return String.fromCharCode(code)
  const rest = code - 0x10000
  return String.fromCharCode(0xd800 + (rest >> 10), 0xdc00 + (rest & 0x3ff))
}

/** Match a known emoji sequence starting at `i`, or '' . */
function matchAt(source, i) {
  for (let k = 0; k < CHARS.length; k += 1) {
    const char = CHARS[k]
    if (source.substr(i, char.length) === char) return char
  }
  return ''
}

/**
 * Replace every emoji in `text` with 「[name]」, using `translate` for the name.
 *
 * Unknown pictographs (a 👍 from a newer phone, a family ZWJ sequence) still get
 * a name — `emoji.other` — instead of a box: the reader learns there was an
 * emoji and where, without the app needing a name for every sequence in Unicode.
 */
export function renderText(text, translate) {
  const source = String(text == null ? '' : text)
  const t = typeof translate === 'function' ? translate : (key) => key
  let out = ''
  let i = 0

  while (i < source.length) {
    const known = matchAt(source, i)
    if (known) {
      out += '[' + t(BY_CHAR[known]) + ']'
      i += known.length
      continue
    }

    const code = source.codePointAt(i)
    if (isEmojiCode(code)) {
      // Swallow the rest of the cluster: variation selectors, and a ZWJ chain
      // such as 👨‍👩‍👧 (each joined code point belongs to the same picture).
      let j = i + lengthOf(code)
      let afterJoin = false
      while (j < source.length) {
        const next = source.codePointAt(j)
        if (next === 0xfe0f || next === 0xfe0e) {
          j += 1
          continue
        }
        if (next === 0x200d) {
          j += 1
          afterJoin = true
          continue
        }
        if (afterJoin) {
          j += lengthOf(next)
          afterJoin = false
          continue
        }
        break
      }
      out += '[' + t('emoji.other') + ']'
      i = j
      continue
    }

    // A stray variation selector on a plain character (1️⃣) is invisible.
    if (code === 0xfe0f || code === 0xfe0e) {
      i += lengthOf(code)
      continue
    }

    const char = fromCode(code)
    out += char
    i += char.length
  }

  return out
}

export default {
  EMOJI,
  labelKeyOf,
  renderText
}
