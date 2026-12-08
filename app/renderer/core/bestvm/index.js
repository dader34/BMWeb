/**
 * @file The EDIABAS VM's public surface, for both <script> tags and
 * require(). Keep the load order below in index.html too.
 */

if (typeof require === 'function' && typeof module !== 'undefined') {
  Object.assign(
    globalThis,
    require('./write-guard.js'),
    require('./codec.js'),
    require('./machine.js'),
    require('./registers.js'),
    require('./operands.js'),
    require('./environment.js'),
    require('./executor.js')
  );
}

if (typeof window !== 'undefined') {
  window.Best2Vm = Best2Vm;
  window.VmError = VmError;
  window.isWriteJob = isWriteJob;
}
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    Best2Vm,
    VmError,
    Best2Codec,
    STOP,
    JUMP_TESTS,
    REG_BYTES,
    isWriteJob,
    // for tests and tooling
    READ_TOKEN,
    CONFIG_READ_TOKEN,
    WRITE_TOKEN,
    INFO_READ_TOKEN,
  };
}
