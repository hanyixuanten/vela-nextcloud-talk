// Per-page runtime cache.
//
// Vela bundles every page as its own webpack entry: a module-level object in
// `common/scripts/*.js` is a PER-PAGE copy (verified against a built rpk: every
// page bundle inlines its own copy of this file). Values written here are
// visible only inside the page that wrote them.
//
// Cross-page state lives on the app instance instead — `this.$app.$def.shared`
// (exported by app.ux, resolved by common/scripts/shared.js). This module is
// the page-local cache and the fallback when the runtime has no `$app` (tests,
// older firmwares).
//
// Storage (store.js) remains the source of truth.

export default {
  // Full settings object, see store.js for the shape. A page that wants the
  // freshest copy reads it from store.load() itself.
  settings: null,

  // True once baseUrl/user/appPassword are all present (page-local mirror).
  ready: false,

  // Conversation list cached by pages/index. pages/chat reads it through
  // `shared` (sharedOf falls back to this object when `$app` is absent).
  rooms: [],

  // Conversation currently open in pages/chat: { token, name, ... }.
  // Cross-page reads/writes go through `shared.activeRoom`.
  activeRoom: null,

  // Values that must survive a page switch (the launch gate's probe evidence,
  // rooms, activeRoom) do NOT belong here: this module is inlined into every
  // page bundle, so each page gets its own copy. They live on the app instance
  // instead — see common/scripts/shared.js.

}
