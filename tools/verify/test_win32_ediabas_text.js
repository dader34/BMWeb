#!/usr/bin/env node
// Checks apiResultText hands a program a job's text result as its exact ANSI bytes.
const assert = require('assert');
const path = require('path');

const W = path.join(__dirname, '../../app/renderer/screens/scanner/win32');
Object.assign(global, require(path.join(W, 'kernel32.js')));
const { win32Ediabas } = require(path.join(W, 'ediabas.js'));
global.window = global;
const { Best2Vm } = require(
  path.join(__dirname, '../../app/renderer/core/bestvm/index.js')
);

// a flat memory and just enough of the Windows host for api32.dll
const bytes = new Uint8Array(0x10000);
const mem = {
  r8: (p) => bytes[p],
  w8: (p, v) => (bytes[p] = v & 0xff),
  w16: (p, v) => ((bytes[p] = v & 0xff), (bytes[p + 1] = (v >> 8) & 0xff)),
  w32: (p, v) => new DataView(bytes.buffer).setUint32(p, v >>> 0, true),
  r32: (p) => new DataView(bytes.buffer).getUint32(p, true),
  read: (p, n) => bytes.slice(p, p + n),
  write: (p, b) => bytes.set(b, p),
};
let api = {};
const host = {
  mem,
  modules: new Set(['api32.dll']),
  addModule() {},
  define: (_, defs) => (api = defs),
  str(p) {
    let s = '';
    for (let i = p; bytes[i]; i++) s += String.fromCharCode(bytes[i]);
    return s;
  },
  putStr(p, s, size) {
    const n = Math.min(s.length, size - 1);
    for (let i = 0; i < n; i++) bytes[p + i] = s.charCodeAt(i) & 0xff;
    bytes[p + n] = 0;
    return n;
  },
};
const put = (p, s) => (host.putStr(p, s, 256), p);

// a packed vehicle order with bytes in 0x80-0x9F, as the job runner gives it (CP1252 text)
const raw = Uint8Array.from([
  0x02, 0x41, 0x94, 0x14, 0x95, 0x45, 0xbf, 0x97, 0x8c, 0x80, 0x9f, 0x81, 0x41,
]);
host.ediabas = {
  run: async () => ({
    sets: [{ JOB_STATUS: 'OKAY', FAHRZEUGAUFTRAG: Best2Vm.bytesStr(raw) }],
  }),
};
win32Ediabas(host);
const call = (name, ...a) => api[name][1](...a);

(async () => {
  call('___apiInit', 0x100);
  const h = mem.r32(0x100);
  call(
    '___apiJob',
    h,
    put(0x200, 'C_KMB46'),
    put(0x300, 'C_FA_LESEN'),
    put(0x400, '')
  );
  await new Promise((r) => setTimeout(r, 0));
  let out = call(
    '___apiResultText',
    h,
    0x1000,
    put(0x500, 'FAHRZEUGAUFTRAG'),
    1,
    put(0x600, '')
  );
  // the result call may wait on the job, as a generator
  if (out && typeof out.next === 'function') {
    let step = out.next();
    while (!step.done) step = out.next(await step.value);
    out = step.value;
  }
  assert.strictEqual(out, 1);
  assert.deepStrictEqual(
    Array.from(bytes.slice(0x1000, 0x1000 + raw.length + 1)),
    [...raw, 0]
  );
  console.log('win32-ediabas-text: 1 test passed');
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
