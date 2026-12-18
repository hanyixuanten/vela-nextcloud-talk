// About page and build metadata invariants.
//
// The About detail page shows version, compile time and commit hash from
// build-time metadata. Everything is checked statically (or by running the
// extracted pure helpers) because the watch runtime is not available here.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8')
const about = read('../src/pages/about/about.ux')
const manifest = JSON.parse(read('../src/manifest.json'))
const buildinfo = read('../src/common/scripts/buildinfo.js')
const buildWatch = read('../scripts/build-watch.cjs')

const test = (name, fn) => {
  fn()
  console.log('  ok   ' + name)
}

const templateOf = (page) => page.split('<template>')[1].split('</template>')[0]
const styleOf = (page) => page.split('<style>')[1].split('</style>')[0]
const scriptOf = (page) => page.split('<script>')[1].split('</script>')[0]

function shapes(style) {
  const parts = style.split(/\/\* if true: process\.env\.SHAPE === '(?:CIRCLE|RECT)' \*\//)
  return {
    base: parts[0],
    circle: parts[1] ? parts[1].split('/* endif */')[0] : '',
    rect: parts[2] ? parts[2].split('/* endif */')[0] : ''
  }
}

function blocks(css, selector) {
  const pattern = new RegExp(selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*\\{([^}]*)\\}', 'g')
  return [...css.matchAll(pattern)].map((match) => match[1])
}

function size(...args) {
  const [selector, prop] = args.pop()
  const pattern = new RegExp(selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*\\{([^}]*)\\}', 'g')
  for (let i = args.length - 1; i >= 0; i--) {
    const rules = [...args[i].matchAll(pattern)]
    if (!rules.length) continue
    const value = rules.at(-1)[1].match(new RegExp('(?:^|[;\\s])' + prop + ':\\s*(-?\\d+)px'))
    if (value) return Number(value[1])
  }
  throw new Error(`could not read ${prop} of ${selector}`)
}

test('the committed buildinfo fallback is the dev placeholder', () => {
  const mod = { exports: null }
  vm.runInNewContext(buildinfo.replace('export default', 'module.exports ='), { module: mod })
  assert.equal(mod.exports.commit, 'dev')
  assert.equal(mod.exports.commitShort, 'dev')
  assert.equal(mod.exports.builtAt, '')
})

test('about.ux renders version, compile time and commit in single-line fields', () => {
  const template = templateOf(about)
  assert.match(template, /class="app-page"/)
  assert.match(template, /class="app-bg"/)
  assert.match(template, /src="\/common\/images\/bg\/blue\.png"/)
  assert.match(template, /@click="goBack"/)
  assert.match(template, /\$t\('about\.title'\)/)
  for (const key of ['about.version', 'about.builtAt', 'about.commit']) {
    assert.match(template, new RegExp("\\$t\\('" + key.replace('.', '\\.') + "'\\)"), `missing i18n key ${key}`)
  }
  assert.match(template, /\{\{ versionText \}\}/)
  assert.match(template, /\{\{ builtAtText \}\}/)
  assert.match(template, /\{\{ commitText \}\}/)
  assert.equal(/\sshow=/.test(template), false, 'no show: hidden nodes still occupy layout')
  assert.equal(/\sflex:\s*1/.test(styleOf(about).replace(/\/\*[\s\S]*?\*\//g, '')), false, 'no flex-sized scroll or row')

  const script = scriptOf(about)
  assert.match(script, /import buildinfo from '\.\.\/\.\.\/common\/scripts\/buildinfo'/)
  assert.match(script, /manifest\.versionName/)
  assert.match(script, /manifest\.versionCode/)
  assert.match(script, /this\.\$t\('about\.unknown'\)/)
  assert.match(script, /nav\.leave\(ROUTE\.settings\)/)
  assert.match(script, /onBackPress\(\)/)
})

test('about.ux uses fixed pixel widths and single-line text classes', () => {
  const { base, circle, rect } = shapes(styleOf(about))
  assert.equal(size(base, circle, ['.card', 'width']), 394)
  assert.equal(size(base, rect, ['.card', 'width']), 413)
  assert.equal(size(base, circle, ['.row', 'width']), 362)
  assert.equal(size(base, rect, ['.row', 'width']), 381)
  assert.equal(size(base, circle, ['.row-label', 'width']), 100)
  assert.equal(size(base, circle, ['.row-value', 'width']), 240)
  assert.equal(size(base, rect, ['.row-value', 'width']), 259)
  assert.equal(size(base, circle, ['.list', 'width']), 480)
  assert.equal(size(base, circle, ['.scroll', 'height']), 316)
  assert.equal(size(base, rect, ['.scroll', 'height']), 536)
  assert.equal(size(base, rect, ['.app-bg', 'height']), 640)

  for (const selector of ['.row-label', '.row-value']) {
    const rules = blocks(base, selector)
    assert.ok(rules.length > 0, `${selector} must be styled`)
    for (const rule of rules) {
      assert.match(rule, /width:\s*\d+px;/, `${selector} must have a pixel width`)
      assert.match(rule, /font-size:\s*\d+px;/, `${selector} needs its font size in the same block`)
      assert.match(rule, /lines:\s*1;/, `${selector} must be single-line`)
    }
    for (const block of blocks(base, '.scroll')) {
      assert.doesNotMatch(block, /flex:/, '.scroll must keep a fixed pixel height')
    }
  }
})

test('about.ux formats compile time locally and falls back to unknown', () => {
  const script = scriptOf(about)
  const fnText = ['pad2', 'formatBuiltAt', 'commitLabel'].map((name) => {
    const match = script.match(new RegExp('function ' + name + '\\([\\s\\S]*?\\n\\}'))
    assert.ok(match, `missing helper ${name}`)
    return match[0]
  }).join('\n')
  const probe = {}
  vm.runInNewContext(fnText + '\nthis.formatBuiltAt = formatBuiltAt; this.commitLabel = commitLabel', probe)

  const local = new Date(2026, 11, 18, 3, 4, 5)
  assert.equal(probe.formatBuiltAt(local.toISOString()), '2026-12-18 03:04')
  assert.equal(probe.formatBuiltAt(''), '')
  assert.equal(probe.formatBuiltAt('not-a-date'), '')
  const mod = { exports: null }
  vm.runInNewContext(buildinfo.replace('export default', 'module.exports ='), { module: mod })
  assert.match(script, /buildinfo && buildinfo\.builtAt/)
  assert.equal(probe.commitLabel({ commitShort: 'abc1234', commit: 'abcdef123456' }), 'abc1234')
  assert.equal(probe.commitLabel({ commit: 'abcdef123456' }), 'abcdef1')
  assert.equal(probe.commitLabel({}), '')
  assert.equal(probe.commitLabel(mod.exports), 'dev')
  assert.equal(manifest.versionName.length > 0, true)
})

test('build-watch generates buildinfo from git before spawning aiot', () => {
  assert.match(buildWatch, /function buildInfoSource\(projectRoot, now\)/)
  assert.match(buildWatch, /rev-parse', 'HEAD'/)
  assert.match(buildWatch, /status', '--porcelain', '--untracked-files=no'/)
  assert.match(buildWatch, /\.toISOString\(\)/)
  const writeIdx = buildWatch.indexOf("'buildinfo.js'")
  const callIdx = buildWatch.indexOf('buildInfoSource(root, new Date())')
  const aiotIdx = buildWatch.indexOf('aiot-toolkit/lib/bin.js')
  assert.ok(writeIdx > 0, 'build-watch must write the staged buildinfo module')
  assert.ok(callIdx > writeIdx, 'buildInfoSource must be written into the staging tree')
  assert.ok(aiotIdx > callIdx, 'buildinfo must be generated before aiot is spawned')
})

test('buildInfoSource renders clean, dirty and git-less sources', () => {
  const fn = buildWatch.match(/function buildInfoSource\(projectRoot, now\) \{[\s\S]*?\n\}/)
  assert.ok(fn, 'buildInfoSource function found')

  const run = (results) => {
    const calls = []
    const spawnSync = (cmd, args) => {
      assert.equal(cmd, 'git')
      assert.equal(args[0], '-C')
      assert.equal(args[1], '/repo')
      const query = args.slice(2).join(' ')
      calls.push(query)
      const result = results[query]
      if (result instanceof Error) throw result
      return result
    }
    const buildInfoSource = vm.runInNewContext(`(${fn[0]})`, { spawnSync })
    return { buildInfoSource, calls }
  }

  const head = { status: 0, stdout: 'abcdef1234567890abcdef1234567890abcdef12\n' }
  const fixed = new Date(Date.UTC(2026, 11, 18, 9, 30, 0))

  const clean = run({
    'rev-parse HEAD': head,
    'status --porcelain --untracked-files=no': { status: 0, stdout: '' }
  })
  const cleanSource = clean.buildInfoSource('/repo', fixed)
  assert.match(cleanSource, /export default \{/)
  assert.match(cleanSource, /commit: "abcdef1234567890abcdef1234567890abcdef12"/)
  assert.match(cleanSource, /commitShort: "abcdef1"/)
  assert.match(cleanSource, /builtAt: "2026-12-18T09:30:00\.000Z"/)
  assert.ok(clean.calls.includes('status --porcelain --untracked-files=no'))

  const dirty = run({
    'rev-parse HEAD': head,
    'status --porcelain --untracked-files=no': { status: 0, stdout: ' M src/pages/about/about.ux\n' }
  })
  const dirtySource = dirty.buildInfoSource('/repo', fixed)
  assert.match(dirtySource, /commitShort: "abcdef1-dirty"/)

  const broken = run({ 'rev-parse HEAD': { status: 128, stdout: '' } })
  const brokenSource = broken.buildInfoSource('/repo', fixed)
  assert.match(brokenSource, /commit: "unknown"/)
  assert.match(brokenSource, /commitShort: "unknown"/)
  assert.match(brokenSource, /builtAt: "2026-12-18T09:30:00\.000Z"/)

  const thrown = run({ 'rev-parse HEAD': new Error('git missing') })
  const thrownSource = thrown.buildInfoSource('/repo', fixed)
  assert.match(thrownSource, /commit: "unknown"/)
  assert.equal(thrown.calls.length, 1, 'status is skipped when HEAD is unknown')
})

console.log('about checks passed')
