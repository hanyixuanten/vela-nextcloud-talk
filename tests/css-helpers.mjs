// Shared static-layout helpers for the page tests (about.test.mjs, layout.test.mjs).

export const templateOf = (page) => page.split('<template>')[1].split('</template>')[0]

// Pages carry their per-shape overrides between compiler markers; the base
// rules are everything before the first one.
export function shapes(style) {
  const parts = style.split(/\/\* if true: process\.env\.SHAPE === '(?:CIRCLE|RECT)' \*\//)
  return {
    base: parts[0],
    circle: parts[1] ? parts[1].split('/* endif */')[0] : '',
    rect: parts[2] ? parts[2].split('/* endif */')[0] : ''
  }
}

// Every declaration block of one selector, base rule and overrides alike.
export function blocks(css, selector) {
  const pattern = new RegExp(selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*\\{([^}]*)\\}', 'g')
  return [...css.matchAll(pattern)].map((match) => match[1])
}

// Last declaration wins, as when the shape overrides are compiled on top.
export function size(...args) {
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
