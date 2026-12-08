/**
 * @file x86 engine entry for node: loads the pieces in order and returns
 * them. In the browser the files are classic scripts sharing one scope.
 */

const x86 = Object.assign({}, require('./memory.js'));
Object.assign(globalThis, x86);
Object.assign(x86, require('./cpu.js'));
Object.assign(globalThis, x86);
Object.assign(x86, require('./decode.js'));
Object.assign(globalThis, x86);
Object.assign(x86, require('./jit.js'));
Object.assign(globalThis, x86);
Object.assign(x86, require('./f80.js'));
Object.assign(globalThis, x86);
Object.assign(x86, require('./fpu.js'));
Object.assign(globalThis, x86);

module.exports = x86;
