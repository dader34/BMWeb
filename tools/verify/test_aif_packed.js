#!/usr/bin/env node
// The MS42/MS43 programming log editor: fields decode and encode as BMW packs
// them, edits stage the right kind of write, and only the log area may change.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const FLASH = '../../app/renderer/core/flash';
const { gs20Aif } = (() => {
  Object.assign(global, require('../../app/renderer/core/webshim/ds2-wire.js'));
  Object.assign(global, require(`${FLASH}/gs20.js`));
  return require(`${FLASH}/gs20-program.js`);
})();
const { ms42Fast } = require(`${FLASH}/ms42-fast.js`);
const { ms43Fast } = require(`${FLASH}/ms43-fast.js`);

let passed = 0;
const ok = (m) => {
  passed++;
  console.log(`  ok    ${m}`);
};

const lines = [];
const ctx = vm.createContext({
  console,
  fbTesterSerial: '54321',
  fbLog: (t) => lines.push(t),
  flashLog: { trace() {} },
  fbState: { module: 'ms43', ms43: { identified: true }, ms42: {} },
});
vm.runInContext(
  fs.readFileSync(
    path.join(__dirname, '../../app/renderer/screens/flashing/aif-editor.js'),
    'utf8'
  ) +
    `;globalThis.E = { fields: FB_AIF_ED_PACKED_FIELDS, ms42: FB_AIF_ED_MS42,
      ms43: FB_AIF_ED_MS43, get: fbAifEdField, set: fbAifEdSetField,
      def: fbAifEdFieldDef, st: fbAifEd, plan: fbAifEdPlan,
      text: fbAifEdPlanText, used: fbAifEdUsed,
      template: fbAifEdTemplate, slot: fbAifEdSlot, right: fbAifEdLooksRight, logNewest: fbAifEdLogNewest };`,
  ctx
);
const { E } = ctx;

const want = {
  vin: 'WBAEV33415KW20131',
  date: '18.10.2004',
  zb: '7543050',
  sw: '7543051',
  index: 'DA',
  office: '1000000',
  dealer: '12321',
  tester: '42324',
  km: '43800',
  prog: '00 89 C0',
};
const record = gs20Aif.build(
  want.vin,
  new Date(2004, 9, 18),
  7543051,
  'DA',
  1000000,
  7543050,
  '42324',
  12321,
  43800,
  [0, 0x89, 0xc0]
);

for (const [key, text] of Object.entries(want))
  assert.strictEqual(E.get(record, E.def(key)), text, key);
const made = new Uint8Array(46);
for (const [key, text] of Object.entries(want))
  assert.strictEqual(E.set(made, E.def(key), text), null, key);
assert.deepStrictEqual(Array.from(made), Array.from(record));
ok('every field decodes, and encodes to the same 46 bytes');

for (const [key, bad] of [
  ['vin', 'SHORT'],
  ['date', '32.01.2004'],
  ['zb', '16777216'],
  ['dealer', '65536'],
  ['index', 'D'],
  ['tester', '123456'],
  ['prog', '00 89'],
]) {
  const slot = record.slice();
  assert.ok(E.set(slot, E.def(key), bad), key);
  assert.deepStrictEqual(slot, record, key);
}
ok('a bad value is refused and leaves the entry alone');

const load = (log) =>
  Object.assign(E.st(), {
    base: log.slice(),
    edit: log.slice(),
    source: 'dme',
  });
const log = new Uint8Array(E.ms43.len).fill(0xff);
log.set(record);
let s = load(log);
assert.strictEqual(E.used(log), 1);
assert.strictEqual(E.plan().path, 'none');
E.slot(s.edit, 1).set(E.template(s.edit));
assert.strictEqual(E.get(E.slot(s.edit, 1), E.def('tester')), '54321');
assert.strictEqual(E.get(E.slot(s.edit, 1), E.def('vin')), want.vin);
assert.strictEqual(E.plan().path, 'direct');
ok('a new entry is written without an erase');

s = load(log);
s.edit.fill(0xff);
assert.strictEqual(E.plan().path, 'rewrite');
assert.match(E.text(E.plan()), /Erases and rewrites/);
ok('clearing the log needs a rewrite');

assert.ok(E.right(log));
assert.ok(E.right(new Uint8Array(log.length).fill(0xff)));
const code = new Uint8Array(log.length).fill(0xfa);
assert.ok(!E.right(code));
ok('bytes that are not a log are told apart');

for (const [name, fast, layout] of [
  ['MS42', ms42Fast, E.ms42],
  ['MS43', ms43Fast, E.ms43],
]) {
  const area = [layout.start, layout.start + layout.len];
  assert.deepStrictEqual(Array.from(fast.AIF_AREA), area);
  assert.ok(area[1] <= fast.ISN_AREA[0]);
  const cur = new Uint8Array(fast.ISN_SECTOR_LEN).fill(0xff);
  for (const at of fast.BOOT_JUMPS) cur[at] = 0xfa;
  for (const at of [area[0], area[1] - 1]) {
    const next = cur.slice();
    next[at] = 0;
    assert.strictEqual(fast.isnSectorBlocked(cur, next, area), null);
    assert.ok(fast.isnSectorBlocked(cur, next));
  }
  for (const at of [area[0] - 1, area[1], fast.ISN_AREA[0]]) {
    const next = cur.slice();
    next[at] = 0;
    assert.ok(fast.isnSectorBlocked(cur, next, area));
  }
  ok(`${name}: a log write may only change the log, an ISN write only the ISN`);
}

(async () => {
  ctx.fbState.module = 'ms43';
  const info = new Array(80).fill(0);
  [info[60], info[61], info[62]] = [0x00, 0x3c, 0x40];
  const stock = (flash) => ({
    session: (fn) =>
      fn({
        ask: async (p) => (p[0] === 0x0d ? info : null),
        read: async (at, n) => (at === 0x3c40 ? flash.slice(0, n) : null),
      }),
  });
  const two = log.slice();
  const newer = record.slice();
  E.set(newer, E.def('km'), '82200');
  two.set(newer, 46);
  await E.logNewest(stock(two));
  assert.ok(lines.includes('    tester 42324 · dealer 12321 · 82200 km'));
  assert.ok(lines.includes('    programmed 2 times'));
  lines.length = 0;
  await E.logNewest(stock(new Uint8Array(log.length).fill(0xff)));
  assert.deepStrictEqual(lines, ['Coding data: the log is empty']);
  ok('Identify logs the newest entry, or that the log is empty');

  console.log(`\n${passed} checks passed`);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
