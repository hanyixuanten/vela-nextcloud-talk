// Emoji are *named*, not drawn.
//
// The watch font has no pictographs: 1.3.0 sent a working emoji sheet to the
// device and every key came back as an empty box. Nothing about the codepoints
// changed — only what the app asks the font to draw — so these checks pin the
// two directions apart: the draft / the server keep the emoji, the screen gets
// 「[赞]」.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { EMOJI, labelKeyOf, renderText } from './.build/emoji.mjs'

const NAMES = {
  'emoji.grin': '微笑',
  'emoji.like': '赞',
  'emoji.heart': '爱心',
  'emoji.other': '表情'
}
const t = (key) => NAMES[key] || key
const test = (name, fn) => {
  fn()
  console.log('  ok   ' + name)
}

test('every emoji the sheet can send has a name', () => {
  const chars = ['😀', '😂', '😅', '😍', '😭', '😮', '😡', '😴', '👍', '👎', '👏', '🙏', '❤️', '🎉', '🔥', '🤔']
  for (const char of chars) {
    assert.ok(labelKeyOf(char), `${char} needs an i18n key`)
  }
  assert.equal(labelKeyOf('👍'), 'emoji.like')
  // No duplicate sequences: a duplicated key would silently shadow one entry.
  assert.equal(new Set(EMOJI.map((entry) => entry.char)).size, EMOJI.length)
  assert.equal(labelKeyOf(''), '')
  assert.equal(labelKeyOf('a'), '')
  assert.equal(EMOJI.length, 64, 'the sheet covers all 64 named emoji')
  const chat = readFileSync(new URL('../src/pages/chat/chat.ux', import.meta.url), 'utf8')
  for (const entry of EMOJI) {
    assert.equal(labelKeyOf(entry.char), entry.key, `${entry.char} maps to ${entry.key}`)
    assert.ok(chat.includes(`insertEmoji('${entry.char}')`), `${entry.char} is selectable in the sheet`)
  }
})

test('every named emoji has a string in both locales', () => {
  const zh = JSON.parse(readFileSync(new URL('../src/i18n/defaults.json', import.meta.url), 'utf8')).emoji
  const en = JSON.parse(readFileSync(new URL('../src/i18n/en.json', import.meta.url), 'utf8')).emoji
  for (const entry of EMOJI) {
    const key = entry.key.replace('emoji.', '')
    assert.ok(zh[key], `defaults.json missing ${entry.key}`)
    assert.ok(en[key], `en.json missing ${entry.key}`)
  }
})

test('a message is spelled out instead of drawn', () => {
  assert.equal(renderText('你好😀', t), '你好[微笑]')
  assert.equal(renderText('👍🏽', t), '[赞][表情]', 'a skin-tone modifier is not a second emoji')
  assert.equal(renderText('plain text [ok]', t), 'plain text [ok]', 'brackets in real text stay as they are')
  assert.equal(renderText('', t), '')
  assert.equal(renderText(null, t), '')
})

test('a variation selector belongs to the emoji before it', () => {
  // ❤️ is U+2764 U+FE0F; without swallowing FE0F the row would get a stray mark.
  assert.equal(renderText('❤️', t), '[爱心]')
  assert.equal(labelKeyOf('❤'), 'emoji.heart', 'a server may drop the selector')
})

test('an emoji the app has no name for still gets a label', () => {
  // A phone can react with anything; an unknown glyph must not become a box.
  assert.equal(renderText('🧋', t), '[表情]')
  // A ZWJ sequence is one picture, so it must not read as three.
  assert.equal(renderText('👨‍👩‍👧', t), '[表情]')
  assert.equal(renderText('⚡', t), '[表情]', 'a BMP pictograph is covered too')
})

test('the label costs the width of what is actually drawn', () => {
  // splitRows() measures the drawn string, and 「[赞]」 is three CJK glyphs, not
  // one wide emoji — otherwise a bubble of labels would overrun its row.
  const drawn = renderText('👍👍👍', t)
  assert.equal(drawn, '[赞][赞][赞]')
  assert.equal(Array.from(drawn).length, 9)
})
