// Tail-preview rows for the chat composer (src/common/scripts/textlayout.js).
//
// Run with: sh tests/run.sh
import assert from 'node:assert/strict'
import textlayout, {
  ROW_WIDTH,
  glyphCost,
  splitRows,
  tailRows
} from './.build/textlayout.mjs'

let passed = 0
let failed = 0

function test(name, fn) {
  try {
    fn()
    passed += 1
    console.log('  ok   ' + name)
  } catch (err) {
    failed += 1
    console.log('  FAIL ' + name)
    console.log('       ' + ((err && err.message) || err))
  }
}

const budget = (size, width) => Math.max(6, Math.floor(width / (size / 2)))
const cost = (value) => Array.from(value).reduce((sum, ch) => sum + glyphCost(ch), 0)

console.log('textlayout.js tailRows')

test('empty text returns no rows', () => {
  assert.deepEqual(tailRows('', 23, ROW_WIDTH), [])
  assert.deepEqual(tailRows(null, 23, ROW_WIDTH), [])
  assert.deepEqual(tailRows(undefined, 23, ROW_WIDTH), [])
})

test('short text is returned unchanged without an ellipsis', () => {
  assert.deepEqual(tailRows('hello', 23, ROW_WIDTH), ['hello'])
  assert.deepEqual(tailRows('a\nb', 23, ROW_WIDTH, 2), ['a', 'b'])
  assert.deepEqual(tailRows('a\nb', 23, ROW_WIDTH, 5), ['a', 'b'])
})

test('text exceeding maxRows keeps only the last rows, oldest omitted', () => {
  const rows = tailRows('one\ntwo\nthree\nfour\nfive', 23, ROW_WIDTH)
  assert.deepEqual(rows, ['…four', 'five'])
  assert.equal(rows.length, 2, 'default maxRows is 2')
  assert.equal(rows.join('').includes('one'), false, 'the oldest row is omitted')
  assert.equal(rows[1].includes('five'), true, 'the newest row is kept')
})

test('custom maxRows returns that many tail rows', () => {
  assert.deepEqual(tailRows('one\ntwo\nthree\nfour\nfive', 23, ROW_WIDTH, 3), [
    '…three',
    'four',
    'five'
  ])
  assert.deepEqual(tailRows('one\ntwo\nthree', 23, ROW_WIDTH, 1), ['…three'])
})

test('wrapped text keeps the last rows and all rows fit the width budget', () => {
  const source = '0123456789'.repeat(10) // 100 latin glyphs, budget 31 at 362px / size 23
  const perRow = budget(23, ROW_WIDTH)
  const rows = tailRows(source, 23, ROW_WIDTH, 2)
  assert.equal(rows.length, 2)
  assert.equal(rows[0].startsWith('…'), true, 'older content is marked with a leading ellipsis')
  assert.equal(rows[1].startsWith('…'), false)
  for (const row of rows) {
    assert.ok(cost(row) <= perRow, `row ${JSON.stringify(row)} costs ${cost(row)} > ${perRow}`)
  }
  assert.equal(rows[1], source.slice(-7), 'the final wrapped row is the message tail')
  assert.equal(rows[0], '…' + source.slice(63, 93), 'the first kept row loses one glyph for the ellipsis')
  // The first row ends up exactly at the budget.
  assert.equal(cost(rows[0]), perRow)
})

test('an explicit trailing newline leaves the final empty row visible', () => {
  assert.deepEqual(tailRows('short\n', 23, ROW_WIDTH), ['short', ''])
  assert.deepEqual(tailRows('a\nb\nc\n', 23, ROW_WIDTH), ['…c', ''])
})

test('empty paragraphs from newlines are preserved as rows', () => {
  assert.deepEqual(tailRows('one\n\ntwo\n\nthree', 23, ROW_WIDTH, 3), ['…two', '', 'three'])
})

test('wide CJK and emoji glyphs are charged via glyphCost', () => {
  assert.equal(glyphCost('中'), 2)
  assert.equal(glyphCost('😀'), 2)
  const perRow = budget(23, ROW_WIDTH)
  const source = '中'.repeat(45)
  const rows = tailRows(source, 23, ROW_WIDTH, 2)
  assert.equal(rows.length, 2)
  assert.equal(rows[0].startsWith('…'), true)
  for (const row of rows) {
    assert.ok(cost(row) <= perRow, `row costs ${cost(row)} > ${perRow}`)
  }
  assert.equal(rows[1], '中'.repeat(15))
  assert.equal(cost(rows[0]), 31, '15 wide glyphs plus the ellipsis exactly fill 31 units')

  // Narrower column: 15 wide glyphs fill all 30 units, so the ellipsis forces
  // trimming two units (one whole glyph) rather than one character.
  const narrow = 345 // floor(345 / 11.5) === 30
  const trimmed = tailRows('中'.repeat(45), 23, narrow, 2)
  const narrowBudget = budget(23, narrow)
  assert.equal(narrowBudget, 30)
  assert.equal(Array.from(trimmed[0])[0], '…')
  assert.equal(cost(trimmed[0]), 29)
  assert.ok(cost(trimmed[0]) <= narrowBudget)

  const emoji = tailRows('😀'.repeat(45), 23, narrow, 2)
  assert.equal(Array.from(emoji[0])[0], '…')
  assert.ok(cost(emoji[0]) <= narrowBudget)
  assert.equal(emoji[1], '😀'.repeat(15))
})

test('width changes wrapping and row selection', () => {
  const source = 'abcdefghijklmnopqrstuvwxyz0123456789'
  const wide = splitRows(source, 23, 0, 362)
  const narrow = splitRows(source, 23, 0, 115)
  assert.equal(wide.length, 2)
  assert.equal(narrow.length, 4, '115px at size 23 holds 10 latin glyphs per row')
  assert.deepEqual(tailRows(source, 23, 115, 1), ['…' + narrow[3]])
  assert.deepEqual(tailRows(source, 23, 115, 2), ['…' + narrow[2].slice(1), narrow[3]])
})

test('the three-argument splitRows call is unchanged by the width parameter', () => {
  const source = 'a'.repeat(200) + '\n' + '中文'.repeat(40)
  for (const maxRows of [undefined, 1, 2, 4]) {
    assert.deepEqual(
      splitRows(source, 23, maxRows),
      splitRows(source, 23, maxRows, ROW_WIDTH),
      `maxRows=${maxRows}`
    )
  }
  assert.equal(splitRows(source, 23).length, tailRows(source, 23, ROW_WIDTH, Infinity).length)
})

test('tailRows is part of the default export', () => {
  assert.equal(textlayout.tailRows, tailRows)
})

console.log(`\n${passed} passed, ${failed} failed`)
if (failed) process.exit(1)
