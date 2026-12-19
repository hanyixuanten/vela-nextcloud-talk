// Shared translator memo for format.js and api.js.
//
// Each page bundle gets its own copy of this module, and the page wires it in
// its own onInit() (see pages/chat.ux) — app.ux's setTranslator cannot reach a
// page's bundle.
let translate = (key) => key

export function setTranslator(fn) {
  if (typeof fn === 'function') translate = fn
}

export function translateKey(key) {
  return translate(key)
}

export function translated(key, fallback) {
  const value = translateKey(key)
  return !value || value === key ? fallback : value
}
