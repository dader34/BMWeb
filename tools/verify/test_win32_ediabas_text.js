#!/usr/bin/env node
// Checks both api32 layers hand a program a job's text result as its exact ANSI bytes.
const assert = require('assert');
const path = require('path');

const W = path.join(__dirname, '../../app/renderer/screens/scanner/win32');
Object.assign(global, require(path.join(W, 'kernel32.js')));
const { win32Ediabas } = require(path.join(W, 'ediabas.js'));
const { win32Api32 } = require(
  path.join(__dirname, '../../app/renderer/screens/tool32-program/api32.js')
);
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
  modules: new Map([['api32.dll', {}]]),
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
const sets = [{ JOB_STATUS: 'OKAY', FAHRZEUGAUFTRAG: Best2Vm.bytesStr(raw) }];

/** Run a call, waiting on it when it is a generator (a result call waits on the job). */
async function settle(out) {
  if (!out || typeof out.next !== 'function') return out;
  let step = out.next();
  while (!step.done) step = out.next(await step.value);
  return step.value;
}

/**
 * Run C_FA_LESEN through one api32 layer and check text and binary reads.
 * @param {string} label
 * @param {string} pre - the layer's name prefix ('___' or '__')
 */
async function check(label, pre) {
  const call = (name, ...a) => settle(api[pre + name][1](...a));
  bytes.fill(0);
  await call('apiInit', 0x100);
  const h = mem.r32(0x100);
  const job = [put(0x200, 'C_KMB46'), put(0x300, 'C_FA_LESEN'), put(0x400, '')];
  await call('apiJob', h, ...job, put(0x480, ''));
  await new Promise((r) => setTimeout(r, 0));
  const name = put(0x500, 'FAHRZEUGAUFTRAG');
  const text = await call('apiResultText', h, 0x1000, name, 1, put(0x600, ''));
  assert.strictEqual(text, 1, label);
  assert.deepStrictEqual(
    Array.from(bytes.slice(0x1000, 0x1000 + raw.length + 1)),
    [...raw, 0],
    `${label}: text`
  );
  const bin = await call('apiResultBinary', h, 0x2000, 0x700, name, 1);
  assert.strictEqual(bin, 1, label);
  assert.strictEqual(bytes[0x700], raw.length, `${label}: binary length`);
  assert.deepStrictEqual(
    Array.from(bytes.slice(0x2000, 0x2000 + raw.length)),
    [...raw],
    `${label}: binary`
  );
}

(async () => {
  host.ediabas = { run: async () => ({ sets }) };
  win32Ediabas(host);
  await check('programs api32', '___');
  win32Api32(host, { job: async () => ({ sets }) });
  await check('Tool32 api32', '__');
  console.log('win32-ediabas-text: 2 tests passed');
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
