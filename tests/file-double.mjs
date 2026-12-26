// Minimal stand-in for Vela's @system.file.
//
// preview-platform.js imports '@system.file', which Node cannot resolve.
// tests/run.sh rewrites that import to this file so the real adapter source can
// be executed unmodified; adapter tests pass an explicit `impl.file` double.
export default {
  access() {},
  mkdir() {},
  copy() {},
  delete() {},
  get() {},
  rmdir() {}
}
