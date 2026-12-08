// Load the BEST2 VM's scripts into a vm context in index.html order.
//
//   const { loadBestvm } = require('./load_bestvm.js');
//   const ctx = { module: { exports: {} }, console };
//   vm.createContext(ctx);
//   const { Best2Vm, isWriteJob } = loadBestvm(ctx);
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..', '..');
const RENDERER = path.join(ROOT, 'app', 'renderer');

const BESTVM_PIECES = [
  ...fs
    .readFileSync(path.join(RENDERER, 'index.html'), 'utf8')
    .matchAll(/<script src="(core\/bestvm\/[^"]+)"><\/script>/g),
].map((m) => m[1]);

if (!BESTVM_PIECES.length) {
  throw new Error('load_bestvm: index.html lists no core/bestvm/ scripts');
}

/**
 * Run every VM piece in `ctx` and return its exports (or the context itself).
 * @param {object} ctx - from vm.createContext
 * @returns {object} Best2Vm, VmError, isWriteJob, ...
 */
function loadBestvm(ctx) {
  for (const rel of BESTVM_PIECES) {
    vm.runInContext(fs.readFileSync(path.join(RENDERER, rel), 'utf8'), ctx, {
      filename: rel,
    });
  }
  return ctx.module && ctx.module.exports ? ctx.module.exports : ctx;
}

/**
 * All pieces' source concatenated, for harnesses that `eval` the VM.
 * @returns {string}
 */
function bestvmSource() {
  return BESTVM_PIECES.map((rel) =>
    fs.readFileSync(path.join(RENDERER, rel), 'utf8')
  ).join('\n');
}

module.exports = { BESTVM_PIECES, loadBestvm, bestvmSource };
