// Build-time metadata. This committed copy is the fallback for anything that
// runs the sources without scripts/build-watch.cjs; the build script overwrites
// it in the staged project with the real commit hash and build timestamp.
export default {
  commit: 'dev',
  commitShort: 'dev',
  builtAt: ''
}
