const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const filename = path.join(__dirname, '..', 'scripts', 'build-watch.cjs')
const source = fs.readFileSync(filename, 'utf8')
const fn = source.match(/function compileUx\(source, filename\) \{[\s\S]*?\n\}/)
assert.ok(fn, 'compileUx function found')
const compileUx = vm.runInNewContext(`(${fn[0].replace('function compileUx(source, filename)', 'function compileUx(source, filename, shape)')})`)

const sample = [
  '<!-- if true: process.env.SHAPE === \'CIRCLE\' -->',
  'circle only',
  '<!-- endif -->',
  'common',
  '/* if true: process.env.SHAPE === \'RECT\' */',
  'rect only',
  '/* endif */'
].join('\n')
assert.equal(compileUx(sample, 'fixture.ux', 'circle'), ['circle only', 'common'].join('\n'))
assert.equal(compileUx(sample, 'fixture.ux', 'rect'), ['common', 'rect only'].join('\n'))
assert.throws(() => compileUx('<!-- if true: process.env.SHAPE === \'CIRCLE\' */\ncode\n<!-- endif -->', 'bad.ux', 'circle'), /Mismatched shape conditional delimiters/)
assert.throws(() => compileUx('/* if true: process.env.SHAPE === \'CIRCLE\' -->\ncode\n/* endif */', 'bad.ux', 'circle'), /Mismatched shape conditional delimiters/)
assert.throws(() => compileUx('<!-- if true: process.env.SHAPE === \'CIRCLE\' -->\ncode\n<!-- endif */', 'bad.ux', 'circle'), /Mismatched shape conditional delimiters/)
assert.throws(() => compileUx('<!-- endif -->', 'bad.ux', 'circle'), /Unbalanced shape conditional/)
assert.throws(() => compileUx('<!-- if true: process.env.SHAPE === \'CIRCLE\' -->\ncode', 'bad.ux', 'circle'), /Unclosed shape conditional/)
assert.throws(() => compileUx('<!-- if true: process.env.SHAPE === \'TRIANGLE\' -->\ncode\n<!-- endif -->', 'bad.ux', 'circle'), /Unsupported shape conditional/)

// buildInfoSource is extracted and run with a fake git so the generated module
// can be checked without touching the developer's real working tree.
const infoFn = source.match(/function buildInfoSource\(projectRoot, now\) \{[\s\S]*?\n\}/)
assert.ok(infoFn, 'buildInfoSource function found')
const runInfo = ({ rev, status }) => {
  const calls = []
  const spawnSync = (cmd, args) => {
    const query = args.slice(2).join(' ')
    calls.push(query)
    if (query === 'rev-parse HEAD') return rev
    if (query === 'status --porcelain --untracked-files=no') return status
    throw new Error('unexpected git query: ' + query)
  }
  const buildInfoSource = vm.runInNewContext(`(${infoFn[0]})`, { spawnSync })
  return { buildInfoSource, calls }
}
const fixed = new Date(Date.UTC(2026, 0, 2, 3, 4, 5))
const clean = runInfo({
  rev: { status: 0, stdout: '0123456789abcdef0123456789abcdef01234567\n' },
  status: { status: 0, stdout: '' }
})
const cleanSource = clean.buildInfoSource('/repo', fixed)
assert.match(cleanSource, /commit: "0123456789abcdef0123456789abcdef01234567"/)
assert.match(cleanSource, /commitShort: "0123456"/)
assert.match(cleanSource, /builtAt: "2026-01-02T03:04:05\.000Z"/)
assert.ok(clean.calls.includes('status --porcelain --untracked-files=no'))
const dirty = runInfo({
  rev: { status: 0, stdout: '0123456789abcdef0123456789abcdef01234567' },
  status: { status: 0, stdout: ' M src/app.js' }
})
assert.match(dirty.buildInfoSource('/repo', fixed), /commitShort: "0123456-dirty"/)
const unknown = runInfo({ rev: { status: 1, stdout: '' }, status: { status: 0, stdout: '' } })
const unknownSource = unknown.buildInfoSource('/repo', fixed)
assert.match(unknownSource, /commit: "unknown"/)
assert.match(unknownSource, /commitShort: "unknown"/)
const writeIdx = source.indexOf("'buildinfo.js'")
const callIdx = source.indexOf('buildInfoSource(root, new Date())')
const aiotIdx = source.indexOf('aiot-toolkit/lib/bin.js')
assert.ok(writeIdx > 0 && callIdx > writeIdx && aiotIdx > callIdx, 'buildinfo is written before spawning aiot')

console.log('build-watch compileUx and buildInfoSource checks passed')
