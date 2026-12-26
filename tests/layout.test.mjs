// Static layout invariants for the watch pages.
//
// Vela resolves percentages and visibility differently from the CSS spec, and
// every rule below exists because a release got it wrong:
//
//   .app-page  position: relative      -> children stop receiving a definite width
//   .app-bg    width/height: 100%      -> falls back to the 256px bitmap, glow in one corner
//   <scroll>    width: 100%            -> no basis to resolve against, cards collapse
//   any block   show="..."             -> hidden node still occupies its height
//
// The bottom of a page is a fixed budget (480 on the round screen, 640 on the
// rect one), so the chrome above a <scroll> is measured instead of eyeballed.
// These checks are the only way to catch such a regression without a watch on
// the desk, so they read the page sources as text and never run the runtime.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { templateOf, shapes, blocks, size } from './css-helpers.mjs'

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8')

const theme = read('../src/common/styles/theme.css')
const manifest = JSON.parse(read('../src/manifest.json'))
const pages = {
  index: read('../src/pages/index/index.ux'),
  chat: read('../src/pages/chat/chat.ux'),
  settings: read('../src/pages/settings/settings.ux'),
  login: read('../src/pages/login/login.ux'),
  message: read('../src/pages/message/message.ux'),
  image: read('../src/pages/image/image.ux'),
  about: read('../src/pages/about/about.ux'),
  setup: read('../src/pages/setup/setup.ux'),
  offline: read('../src/pages/offline/offline.ux')
}
const inputMethod = read('../src/components/InputMethod/InputMethod.ux')

const test = (name, fn) => {
  fn()
  console.log('  ok   ' + name)
}


function assertPixelWidth(css, selector, label) {
  const found = blocks(css, selector)
  assert.ok(found.length > 0, `${label}: ${selector} must be styled`)
  for (const block of found) {
    const value = block.match(/width:\s*([^;]+);/)
    if (!value) continue
    assert.match(
      value[1].trim(),
      /^\d+px$/,
      `${label}: ${selector} width must be design pixels, got ${value[1].trim()}`
    )
  }
}

test('the page root keeps a definite width for its children', () => {
  // A positioned root stops handing a definite width down, which is what made
  // the glow fall back to the bitmap size and every percentage collapse.
  const root = blocks(theme, '.app-page')
  assert.equal(root.length, 1, 'exactly one .app-page rule')
  assert.equal(/position:\s*(relative|absolute)/.test(root[0]), false, '.app-page must stay static')
  assert.match(root[0], /width:\s*100%;/)
  assert.match(root[0], /height:\s*100%;/)
  assert.match(root[0], /overflow:\s*hidden/)
})

test('the background glow is sized in pixels and uses a Vela object-fit value', () => {
  const base = theme.split(/\/\* if true: process\.env\.SHAPE === '(?:CIRCLE|RECT)' \*\//)[0]
  const glow = blocks(base, '.app-bg')
  assert.equal(glow.length, 1, 'exactly one base .app-bg rule')
  assert.match(glow[0], /width:\s*480px;/, '480px is the design width')
  assert.match(glow[0], /height:\s*480px;/, 'the round screen is 480x480')
  assert.equal(/(?:width|height):\s*[^;]*%/.test(glow[0]), false, 'percentages do not resolve here')

  const fit = glow[0].match(/object-fit:\s*([a-z-]+);/)
  assert.ok(fit, '.app-bg must set object-fit explicitly')
  assert.ok(
    ['contain', 'cover', 'none', 'scale-down'].includes(fit[1]),
    `object-fit: ${fit[1]} is not accepted by Vela`
  )
})

test('the shared theme grows the glow for the taller rect screen', () => {
  const rect = theme.match(/SHAPE === 'RECT' \*\/([\s\S]*?)\/\* endif \*\//)
  assert.ok(rect, 'theme must carry a RECT block')
  assert.match(rect[1], /\.app-bg\s*\{[^}]*height:\s*640px/, 'RECT block must grow .app-bg')
  for (const [name, page] of Object.entries(pages)) {
    if (!page.includes('class="app-bg"')) continue
    const pageRect = page.match(/SHAPE === 'RECT' \*\/([\s\S]*?)\/\* endif \*\//)
    assert.ok(pageRect, `${name}: page must have a RECT block`)
    assert.doesNotMatch(pageRect[1], /\.app-bg\s*\{/, `${name}: RECT .app-bg belongs in theme.css`)
  }
})

test('no page hides a block with show', () => {
  // `show` keeps the node in layout. One hidden state or placeholder block is
  // enough to starve a `flex: 1` scroll of its height.
  for (const name of ['index', 'chat']) {
    const offenders = [...templateOf(pages[name]).matchAll(/<[a-z-]+[^>]*\sshow="[^"]*"[^>]*>/g)]
    assert.deepEqual(offenders.map((m) => m[0]), [], `${name}: use if="{{...}}" instead of show`)
  }
  // The login page keeps one reserved-height error strip; its two states are
  // still exclusive nodes.
  assert.match(pages.login, /class="edit-panel" if="\{\{editing\}\}"/)
  assert.match(pages.login, /class="layout" if="\{\{!editing\}\}"/)
  assert.equal(/show="\{\{!?editing\}\}"/.test(pages.login), false)
})

test('the chat page switches its two states with if', () => {
  const template = templateOf(pages.chat)
  assert.equal(template.includes('class="main" if="{{!editing}}"'), true, 'main must use if')
  assert.equal(template.includes('class="editor" if="{{editing}}"'), true, 'editor must use if')
})

test('scroll content and the cards inside it are design pixels', () => {
  const { base, circle, rect } = shapes(pages.chat.split('<style>')[1].split('</style>')[0])
  const index = shapes(pages.index.split('<style>')[1].split('</style>')[0])

  // 480 is the design width; a percentage there is what collapsed every card.
  assert.equal(size(base, circle, ['.list', 'width']), 480)
  assert.equal(size(index.base, index.circle, ['.list', 'width']), 480)
  assertPixelWidth(pages.chat, '.msg', 'chat')
  assert.equal(size(index.base, index.circle, ['.room', 'width']), 394)
  assert.equal(size(index.base, index.rect, ['.room', 'width']), 413)
  // The list card's texts are design pixels too: `width: 100%` inside a flex
  // card is the same family of bug that left the chat body 0 tall.
  for (const selector of ['.room-name', '.room-preview']) {
    assert.equal(size(index.base, index.circle, [selector, 'width']), 200, `circle ${selector}`)
    assert.equal(size(index.base, index.rect, [selector, 'width']), 219, `rect ${selector}`)
  }
  assertPixelWidth(pages.settings, '.row', 'settings')
  // Settings keeps the same bar placement as chat/message. At y=0 the theme's
  // 82%-wide bar put its back button outside the round screen's chord on Watch
  // S3, so the round bar must start at y=70 and leave room for itself.
  const sSettings = shapes(pages.settings.split('<style>')[1].split('</style>')[0])
  const barHeight = size(theme, ['.bar', 'height'])
  const settingsBar = (shapeStyle) =>
    barHeight + size(sSettings.base, shapeStyle, ['.bar', 'margin-top']) + size(sSettings.base, shapeStyle, ['.bar', 'margin-bottom'])
  assert.equal(barHeight, 72)
  assert.equal(size(sSettings.base, sSettings.circle, ['.bar', 'margin-top']), 70)
  assert.equal(size(sSettings.base, sSettings.rect, ['.bar', 'margin-top']), 10)
  assert.ok(
    blocks(sSettings.base, '.bar').some((block) => /width:\s*70%/.test(block) && /margin-top:\s*70px/.test(block)),
    'circle settings bar must be 70% wide and start at y=70'
  )
  assert.ok(
    blocks(sSettings.rect, '.bar').some((block) => /width:\s*86%/.test(block) && /margin-top:\s*10px/.test(block)),
    'rect settings bar must be 86% wide and start at y=10'
  )
  assert.equal(size(sSettings.base, sSettings.circle, ['.scroll', 'height']), 480 - settingsBar(sSettings.circle))
  assert.equal(size(sSettings.base, sSettings.rect, ['.scroll', 'height']), 640 - settingsBar(sSettings.rect))
})

test('boolean component props are bound, never passed as strings', () => {
  // `small="true"` hands the prop the *string* "true", and the framework logs a
  // type-validation failure for every render: "app-pill props中的：small
  // type类型验证失败，期望类型为Boolean". The declaration stays strict Boolean on
  // purpose - the binding form is what has to be right.
  for (const [name, page] of Object.entries(pages)) {
    const offenders = [...templateOf(page).matchAll(/\b(small|primary|busy|disabled)="true"/g)]
    assert.deepEqual(offenders.map((m) => m[0]), [], `${name}: boolean props must use {{true}}`)
  }
})

test('the chat list gets an explicit pixel height, never flex: 1', () => {
  // The scrolling bug in one line: `<scroll style="flex: 1">` this firmware
  // resolves the viewport and then shrinks the content into it, so the list can
  // never overflow and every bubble is compressed (a compressed text measures 0
  // tall). HyperBilibili's .scroll is width/height of a fixed page, and that is
  // the shape that scrolls. So the height is the leftover budget, in pixels.
  const { base, circle, rect } = shapes(pages.chat.split('<style>')[1].split('</style>')[0])
  const chrome = (shapeStyle) => {
    const bar =
      size(theme, base, circle, rect, ['.bar', 'height']) +
      size(base, shapeStyle, ['.bar', 'margin-top']) +
      size(base, shapeStyle, ['.bar', 'margin-bottom'])
    const input =
      size(base, shapeStyle, ['.inputbar', 'height']) +
      size(base, shapeStyle, ['.inputbar', 'margin-top']) +
      size(base, shapeStyle, ['.inputbar', 'margin-bottom'])
    return bar + input
  }

  for (const [shape, shapeStyle, screen] of [
    ['circle', circle, 480],
    ['rect', rect, 640]
  ]) {
    const declared = size(base, shapeStyle, ['.scroll', 'height'])
    assert.equal(declared, screen - chrome(shapeStyle), `${shape}: scroll height must be the leftover budget`)
    assert.ok(chrome(shapeStyle) < screen, `${shape}: chrome overflows the screen`)
  }
  for (const block of blocks(base, '.scroll')) {
    assert.doesNotMatch(block, /flex:/, '.scroll must not be sized by flex')
  }
})

test('the chat bubbles wrap: a body of single-line row slots, no height, no nested for', () => {
  // The body is one fixed-width `lines: 1` text per visual row (textlayout.js
  // splitRows), rendered as four hand-indexed preview slots. Rows were born while
  // chasing the "flat strip" reports — the real cause turned out to be the scroll
  // box (see the explicit-height test above), but the row shape is what is
  // verified on the device, so it stays, and the bubble height follows the row
  // count. Anything past the preview lives on pages/message (展开全文).
  const { base, circle, rect } = shapes(pages.chat.split('<style>')[1].split('</style>')[0])
  for (const [shape, shapeStyle, bubble] of [
    ['circle', circle, 394],
    ['rect', rect, 413]
  ]) {
    assert.equal(size(base, shapeStyle, ['.msg', 'width']), bubble, `${shape}: bubble width moved`)
    for (const selector of ['.msg-meta', '.msg-row-small', '.msg-row-normal', '.msg-row-large', '.msg-more', '.reaction-summary', '.msg-read']) {
      const width = size(base, shapeStyle, [selector, 'width'])
      assert.equal(width, bubble - 32, `${shape}: ${selector} must be ${bubble - 32}px, got ${width}`)
    }
  }
  // The placeholders carry server messages ("加载失败：…"), which are just as
  // long as a chat message.
  for (const selector of ['.placeholder-hint', '.placeholder-error']) {
    assert.equal(size(base, circle, [selector, 'width']), 374, `${selector} must be 374px`)
  }
  // Every text in a bubble is a single line with an explicit height; the
  // multi-line default is what produced the zero-height body.
  for (const selector of ['.msg-meta', '.msg-row-small', '.msg-row-normal', '.msg-row-large', '.msg-more', '.reaction-summary', '.msg-read']) {
    for (const block of blocks(base, selector)) {
      assert.match(block, /lines:\s*1;/, `${selector} must be a single-line text`)
    }
  }
  // A row has to be a *self-contained* copy of the shape that renders (meta):
  // width, side margins, lines and font-size in one block. Splitting the font
  // size into a second class left the row 343 wide and 0 tall (1.0.11).
  for (const [scale, fontSize] of [['small', 20], ['normal', 23], ['large', 27]]) {
    const variant = blocks(base, '.msg-row-' + scale)
    assert.equal(variant.length, 1, `.msg-row-${scale} must exist`)
    for (const rule of [/width:\s*362px/, /margin-left:\s*16px/, /font-size:\s*\d+px/, /lines:\s*1/, /color:/]) {
      assert.match(variant[0], rule, `.msg-row-${scale} is missing ${rule}`)
    }
    assert.match(variant[0], new RegExp(`font-size:\\s*${fontSize}px`), `.msg-row-${scale} is ${fontSize}px`)
    assert.doesNotMatch(variant[0], /height:/, `.msg-row-${scale} must not set a height`)
    assert.doesNotMatch(variant[0], /line-height:/, `.msg-row-${scale} must not set line-height`)
  }
  // Four fixed preview slots, not a nested for: two nested loops share the
  // `$idx` index key on this firmware and the inner one produced no children at
  // all.
  const template = templateOf(pages.chat)
  const slots = [...new Set([...template.matchAll(/\{\{ \$item\.rows\[(\d)\] \}\}/g)].map((m) => Number(m[1])))]
  assert.deepEqual(slots, [0, 1, 2, 3], 'the body renders four indexed preview row slots')
  // The truncation affordance has to be a real tap target that opens the full
  // text; a preview that silently eats the rest of the message is the bug this
  // replaced.
  assert.match(template, /class="msg-more [^"]*"[^>]*@click="openDetail\(\$item\.id\)"/, 'the 展开全文 line opens the detail page')
  assert.match(template, /if="\{\{ \$item\.more \}\}"/, 'the 展开全文 line only exists for clipped messages')
  assert.doesNotMatch(template, /for="\{\{ row in/, 'no nested for inside the message loop')
  assert.doesNotMatch(
    template,
    /class="msg-(row|text)[^"]*"[^>]*style=/,
    'the message text must take its font-size from a class, not an inline style'
  )
})

test('the quote lines and the emoji sheet keep their pixel boxes', () => {
  // A reply carries the original as two *direct* children of the bubble, each
  // the `.msg-meta` shape. 1.3.0 wrapped them in an auto-height div inside the
  // bubble; on this firmware that container laid out to nothing and the quote
  // was invisible, so the nesting is what this test now forbids.
  const { base, circle, rect } = shapes(pages.chat.split('<style>')[1].split('</style>')[0])
  assert.equal(blocks(base, '.quote').length, 0, 'no container inside the bubble for a quote')
  for (const [shape, width] of [['circle', 362], ['rect', 381]]) {
    for (const selector of ['.quote-meta', '.quote-text']) {
      assert.equal(size(base, shape === 'rect' ? rect : circle, [selector, 'width']), width, `${shape} ${selector}`)
      for (const block of blocks(base, selector)) {
        assert.match(block, /lines:\s*1;/, `${selector} must be a single-line text`)
        assert.match(block, /font-size:\s*\d+px/, `${selector} needs its font size in the same block`)
        assert.match(block, /margin-left:\s*16px;/, `${selector} sits at the bubble's own inset`)
        assert.doesNotMatch(block, /height:/, `${selector} must not set a height`)
      }
    }
  }
  const quoteTemplate = templateOf(pages.chat)
  assert.match(
    quoteTemplate,
    /<text class="quote-meta [^"]*" if="\{\{ \$item\.quoted \}\}">/,
    'the quote author line is a text child of the bubble'
  )
  assert.match(
    quoteTemplate,
    /<text class="quote-text [^"]*" if="\{\{ \$item\.quoted && \$item\.quoteText \}\}">/,
    'the quoted body is a text child of the bubble, and only exists when there is text'
  )

  // The emoji sheet replaces the keyboard, so it has to sit in the keyboard's
  // box: absolute at the bottom of the page, 480x321 on the round screen and
  // 283 tall on the rect one (255 keys + 28 candidate row), never in flow.
  const panel = blocks(base, '.emoji-panel')[0]
  assert.ok(panel, '.emoji-panel must be styled')
  assert.match(panel, /position:\s*absolute;/)
  assert.match(panel, /bottom:\s*0;/)
  assert.equal(size(base, ['.emoji-panel', 'height']), 321)
  assert.equal(size(base, rect, ['.emoji-panel', 'height']), 283)
  // Four rows of four plus the pager: the panel has to be tall enough for
  // them, or the last row lands under the page edge.
  const row = size(base, rect, ['.emoji-row', 'height'])
  const pager = size(base, rect, ['.emoji-pager', 'height'])
  const padding = size(base, ['.emoji-panel', 'padding-top'])
  assert.ok(row * 4 + pager + padding <= 283, 'four emoji rows and the pager must fit the rect panel')
  const circleRow = size(base, ['.emoji-row', 'height'])
  const circlePager = size(base, ['.emoji-pager', 'height'])
  const circlePadding = size(base, ['.emoji-panel', 'padding-top'])
  assert.ok(circleRow * 4 + circlePager + circlePadding <= 321, 'four emoji rows and the pager must fit the round panel')
  assert.match(templateOf(pages.chat), /emojiPage === 0[\s\S]*emojiPage === 3/, 'the sheet has four pages of keys')
  const glyph = blocks(base, '.emoji-glyph')[0]
  assert.match(glyph, /width:\s*\d+px/, 'an emoji needs a definite width like any other text')
  assert.match(glyph, /lines:\s*1;/)
  // The template drives insertion through one handler (the draft path), never
  // an inline style, and the sheet is exclusive with the keyboard.
  const template = templateOf(pages.chat)
  assert.match(template, /@click="insertEmoji\('/, 'the sheet inserts emoji into the draft')
  assert.match(template, /hide="\{\{!editing \|\| emojiOpen\}\}"/, 'the keyboard is hidden while the sheet is open')
})

test('the full-message page is a fixed-height scroll with a pixel-width body', () => {
  // pages/message is the 展开全文 target: one message, unbounded length, so it is
  // the only page whose body text wraps naturally instead of being pre-split
  // into rows. Everything around it follows the same rules as the chat page —
  // definite pixel widths inside the scroll, and a scroll height that is the
  // leftover budget rather than `flex: 1` (which compresses instead of scrolling).
  const { base, circle, rect } = shapes(pages.message.split('<style>')[1].split('</style>')[0])
  const barChrome = (shapeStyle) =>
    size(theme, base, circle, rect, ['.bar', 'height']) +
    size(base, shapeStyle, ['.bar', 'margin-top']) +
    size(base, shapeStyle, ['.bar', 'margin-bottom'])

  for (const [shape, shapeStyle, screen] of [
    ['circle', circle, 480],
    ['rect', rect, 640]
  ]) {
    const declared = size(base, shapeStyle, ['.scroll', 'height'])
    assert.equal(declared, screen - barChrome(shapeStyle) - 16, `${shape}: detail scroll must be the leftover budget`)
  }
  for (const block of blocks(base, '.scroll')) {
    assert.doesNotMatch(block, /flex:/, 'the detail scroll must not be sized by flex')
  }
  assert.equal(size(base, circle, ['.list', 'width']), 480)
  assert.equal(size(base, circle, ['.card', 'width']), 394)
  assert.equal(size(base, rect, ['.card', 'width']), 413)
  for (const [scale, fontSize, bubbleText] of [
    ['small', 20, 362],
    ['normal', 23, 362],
    ['large', 27, 362]
  ]) {
    const selector = '.body-' + scale
    const rule = blocks(base, selector)
    assert.equal(rule.length, 1, `${selector} must exist exactly once in the base block`)
    // Same self-contained shape as a chat row: width and font size in one block.
    assert.match(rule[0], new RegExp('width:\\s*' + bubbleText + 'px'), `${selector} needs a pixel width`)
    assert.match(rule[0], new RegExp('font-size:\\s*' + fontSize + 'px'), `${selector} is ${fontSize}px`)
    assert.doesNotMatch(rule[0], /lines:/, `${selector} must not clamp lines: the whole message has to show`)
    assert.equal(size(base, rect, [selector, 'width']), 381, `rect ${selector}`)
  }
})

test('the conversation list gets an explicit pixel height too', () => {
  const { base, circle, rect } = shapes(pages.index.split('<style>')[1].split('</style>')[0])
  const pill = size(theme, ['.pill-small', 'height'])
  for (const [shape, shapeStyle, screen] of [
    ['circle', circle, 480],
    ['rect', rect, 640]
  ]) {
    const head = size(theme, base, shapeStyle, ['.head', 'height'])
    const footer = pill + size(base, shapeStyle, ['.footer', 'margin-bottom'])
    assert.equal(size(base, shapeStyle, ['.scroll', 'height']), screen - head - footer, `${shape} scroll height`)
    assert.ok(screen - head - footer >= 180, `${shape} list is only ${screen - head - footer}px tall`)
  }
  for (const block of blocks(base, '.scroll')) {
    assert.doesNotMatch(block, /flex:/, '.scroll must not be sized by flex')
  }
})

test('the login actions sit above a gap as tall as the keyboard', () => {
  const actions = pages.login.indexOf('class="edit-actions"')
  const gap = pages.login.indexOf('class="keyboard-gap"')
  const keyboard = pages.login.indexOf('<input-method')
  assert.ok(actions > 0 && gap > actions, 'actions must be the block before the gap')
  assert.ok(keyboard > gap, 'the gap mirrors the keyboard, which stays last')

  const circleKeyboard = inputMethod.match(/screentype==='circle'[\s\S]{0,80}?height:\s*(\d+)px/)
  const rectKeyboard = inputMethod.match(/screentype==='rect'[\s\S]{0,80}?height:\s*(\d+)px/)
  assert.ok(circleKeyboard && rectKeyboard, 'input method heights must be readable')

  const gaps = [...pages.login.matchAll(/\.keyboard-gap\s*\{[^}]*height:\s*(\d+)px/g)].map((m) =>
    Number(m[1])
  )
  assert.equal(gaps.length, 2, 'one gap for the base layout and one for the rect override')
  assert.ok(Math.max(...gaps) >= Number(circleKeyboard[1]), 'circle gap must cover the 321px keyboard')
  assert.ok(Math.min(...gaps) >= Number(rectKeyboard[1]), 'rect gap must cover the 255px keyboard')
})

test('the pixel sizes above assume the 480 design width', () => {
  assert.equal(manifest.config.designWidth, 480)
})

test('the chat action bar carries edit/recall and the composer has an edit mode', () => {
  const template = templateOf(pages.chat)
  for (const handler of ['editSelection', 'armDelete', 'deleteSelection']) {
    assert.match(template, new RegExp(`@click="${handler}"`), 'missing action ' + handler)
  }
  assert.match(template, /\$t\('chat\.edit'\)/)
  assert.match(template, /\$t\('chat\.recall'\)/)
  assert.match(template, /\$t\('chat\.confirmRecall'\)/)
  assert.match(template, /if="\{\{editId > 0 && editing\}\}"/, 'edit mode shows its own composer hint')
  assert.match(template, /\$t\('chat\.editing'\)/)
  assert.match(template, /if="\{\{!sending && editId > 0\}\}"/, 'the send pill says save while editing')
  assert.match(template, /\$t\('chat\.save'\)/)
  assert.equal(/\sshow=/.test(template), false, 'no hidden edit/recall nodes may take layout height')
})

test('the chat composer previews the latest two visual rows explicitly', () => {
  const template = templateOf(pages.chat)
  assert.doesNotMatch(template, /class="editor-text"/, 'the old single multi-line preview node is gone')
  assert.match(template, /class="editor-row" if="\{\{ !draftRows\.length \}\}"/, 'empty draft shows the placeholder row')
  assert.match(template, /class="editor-row" if="\{\{ draftRows\[0\] \}\}"/, 'first tail row')
  assert.match(template, /class="editor-row" if="\{\{ draftRows\[1\] \}\}"/, 'second tail row')
  assert.equal((template.match(/class="editor-row"/g) || []).length, 3, 'placeholder + two preview slots')
  const { base, circle, rect } = shapes(pages.chat.split('<style>')[1].split('</style>')[0])
  assert.equal(size(base, circle, ['.editor-row', 'width']), 298)
  assert.equal(size(base, rect, ['.editor-row', 'width']), 413)
  for (const block of blocks(base, '.editor-row')) {
    assert.match(block, /font-size:\s*20px/)
    assert.match(block, /lines:\s*1/)
    assert.match(block, /text-align:\s*center/)
  }
  // 2 x 20px lines + the 18px title + 6px action gap fit above the 321px
  // keyboard: editor 156px - 58px actions - 6px margin = 92px head budget.
  assert.equal(size(base, circle, ['.editor', 'height']), 156)
  assert.ok(size(base, circle, ['.editor', 'height']) < 480 - 321, 'editor ends above the absolute keyboard')
  assert.equal(size(base, circle, ['.editor-actions', 'margin-top']), 6)
})

test('the home list is back to a plain fixed-height scroll, with no header fold', () => {
  const template = templateOf(pages.index)
  const style = pages.index.split('<style>')[1].split('</style>')[0]
  assert.match(template, /<div class="head">/, 'the header is always rendered')
  assert.match(template, /<scroll class="scroll" scroll-y="\{\{true\}\}">/, 'the list keeps the original scroll block')
  assert.doesNotMatch(template, /headFolded|scroll-folded|@scroll=/, 'no scroll-driven fold wiring')
  const script = pages.index.split('<script>')[1].split('</script>')[0]
  assert.doesNotMatch(script, /headFolded|onListScroll|lastScrollY/, 'no fold state or scroll handler remains')
  assert.doesNotMatch(style, /scroll-folded/)
  const { base, circle, rect } = shapes(pages.index.split('<style>')[1].split('</style>')[0])
  assert.equal(size(base, circle, ['.scroll', 'height']), 268)
  assert.equal(size(base, rect, ['.scroll', 'height']), 478)
})

test('image thumbnails and the image page keep fixed pixel boxes for both shapes', () => {
  const chatTemplate = templateOf(pages.chat)
  const { base, circle, rect } = shapes(pages.chat.split('<style>')[1].split('</style>')[0])
  for (const [shape, shapeStyle, width] of [
    ['circle', circle, 362],
    ['rect', rect, 381]
  ]) {
    assert.equal(size(base, shapeStyle, ['.msg-thumb-box', 'width']), width, `${shape}: thumbnail slot width`)
    assert.equal(size(base, shapeStyle, ['.msg-thumb-box', 'height']), 150, `${shape}: thumbnail slot height`)
    assert.equal(size(base, shapeStyle, ['.msg-thumb', 'width']), width, `${shape}: image width`)
    assert.equal(size(base, shapeStyle, ['.msg-thumb', 'height']), 150, `${shape}: image height`)
    assert.equal(size(base, shapeStyle, ['.msg-file', 'width']), width, `${shape}: filename line width`)
    assert.equal(size(base, shapeStyle, ['.msg-image-hint', 'width']), width, `${shape}: hint line width`)
  }
  for (const selector of ['.msg-thumb', '.msg-file', '.msg-image-hint']) {
    const rules = blocks(base, selector)
    assert.ok(rules.length > 0, selector + ' must be styled')
    for (const rule of rules) {
      assert.doesNotMatch(rule, /flex:/, selector + ' must not be flex-sized')
      if (selector !== '.msg-thumb') assert.match(rule, /lines:\s*1;/, selector + ' must be single-line')
      else assert.match(rule, /object-fit:\s*(contain|cover|none|scale-down);/, '.msg-thumb needs a Vela object-fit value')
    }
  }
  // The outer div owns the tap; <image> has no children and reports decode
  // completion/failure through the component's complete/error events.
  assert.match(chatTemplate, /<div class="msg-thumb-box" if="\{\{ \$item\.thumbState === 'ready' \|\| \$item\.thumbState === 'shown' \}\}" @click="openImage\(\$item\.id\)">/)
  assert.match(chatTemplate, /<image class="msg-thumb" src="\{\{ \$item\.thumbUri \}\}" @complete="onThumbComplete\(\$item\.id\)" @error="onThumbError\(\$item\.id\)"><\/image>/)
  assert.match(chatTemplate, /class="msg-file [^"]*" if="\{\{ \$item\.fileLine \}\}"/)
  assert.match(chatTemplate, /if="\{\{ \$item\.hasImage && \$item\.thumbState === 'idle' \}\}" @click="loadThumb\(\$item\.id\)"/)
  assert.match(chatTemplate, /@longpress="selectMessage\(\$item\.id\)"/, 'long press still selects the message')
  assert.equal(/\sshow=/.test(chatTemplate), false, 'no show anywhere on the chat page')

  const imageTemplate = templateOf(pages.image)
  const imageShapes = shapes(pages.image.split('<style>')[1].split('</style>')[0])
  const imageBar = (shapeStyle) =>
    size(theme, imageShapes.base, imageShapes.circle, imageShapes.rect, ['.bar', 'height']) +
    size(imageShapes.base, shapeStyle, ['.bar', 'margin-top']) +
    size(imageShapes.base, shapeStyle, ['.bar', 'margin-bottom'])
  for (const [shape, shapeStyle, screen, scroll, card, inner] of [
    ['circle', imageShapes.circle, 480, 316, 394, 362],
    ['rect', imageShapes.rect, 640, 536, 413, 381]
  ]) {
    assert.equal(size(imageShapes.base, shapeStyle, ['.scroll', 'height']), scroll, shape + ': image scroll height')
    assert.equal(scroll, screen - imageBar(shapeStyle) - 16, shape + ': image scroll is the leftover budget')
    assert.equal(size(imageShapes.base, shapeStyle, ['.card', 'width']), card, shape + ': image card width')
    assert.equal(size(imageShapes.base, shapeStyle, ['.preview-box', 'width']), inner, shape + ': preview box width')
    assert.equal(size(imageShapes.base, shapeStyle, ['.preview-image', 'width']), inner, shape + ': preview image width')
  }
  assert.equal(size(imageShapes.base, imageShapes.circle, ['.preview-box', 'height']), 240)
  assert.equal(size(imageShapes.base, imageShapes.circle, ['.preview-image', 'height']), 240)
  for (const block of blocks(imageShapes.base, '.scroll')) {
    assert.doesNotMatch(block, /flex:/, 'image scroll must keep its fixed height')
  }
  assert.match(blocks(imageShapes.base, '.preview-image')[0], /object-fit:\s*contain;/)
  assert.match(imageTemplate, /<image class="preview-image" src="\{\{ uri \}\}" @complete="onImageComplete" @error="onImageError"><\/image>/)
  assert.match(imageTemplate, /class="preview-box" if="\{\{ status === 'ready' \|\| status === 'shown' \}\}"/)
  assert.match(imageTemplate, /if="\{\{ status === 'failed' \}\}">\{\{ errorText \}\}/)
  assert.equal(/\sshow=/.test(imageTemplate), false, 'no show on the image page')
  assert.equal(manifest.router.pages['pages/image'].component, 'image', 'pages/image is registered')
})

console.log('layout checks passed')
