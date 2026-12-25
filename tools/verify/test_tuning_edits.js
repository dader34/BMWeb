// Checks the Tuning table editor writes only what was typed, records pastes for undo, and lets go of a replaced image.
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const R = path.join(__dirname, '../../app/renderer');

let passed = 0;
const ok = (m) => {
  passed++;
  console.log(`  ok    ${m}`);
};

// a stand-in element
const el = () => ({
  style: {},
  classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
  dataset: {},
  querySelector: () => null,
  querySelectorAll: () => [],
  getClientRects: () => [{}],
  textContent: '',
  value: '',
});
const ctx = {
  console,
  setTimeout,
  clearTimeout,
  Date,
  Promise,
  HF_FILES_MIRRORS: [],
  hfFolderMirrors: () => [],
  esc: (s) => String(s),
  sbRight: {},
  localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
  Settings: { get: () => null, set() {} },
  document: {
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    activeElement: null,
    addEventListener() {},
    removeEventListener() {},
    createElement: el,
    body: el(),
  },
};
ctx.window = ctx;
ctx.addEventListener = () => {};
ctx.removeEventListener = () => {};
vm.createContext(ctx);
const load = (f) =>
  vm.runInContext(fs.readFileSync(path.join(R, f), 'utf8'), ctx, {
    filename: f,
  });
for (const p of ['xml', 'math', 'codec', 'legacy', 'checksum', 'parser'])
  load(`core/xdf/${p}.js`);
load('core/ms45/livetune.js');
for (const f of [
  'state',
  'helpers',
  'session',
  'edit-history',
  'table-ops',
  'coverage',
  'item-editors',
  'table-grid',
  'table-actions',
  'table-editor',
  'definition-tree',
  'hex-find',
  'live-mode',
  'read-tune',
  'screen',
])
  load(`screens/tuning/${f}.js`);
const run = (s) => vm.runInContext(s, ctx);
run('tnRenderDefs = () => {}; tnSaveSoon = () => {};');

const XML = `<XDFFORMAT version="1.60"><XDFHEADER><deftitle>t</deftitle></XDFHEADER>
<XDFTABLE uniqueid="0x1"><title>Map</title>
  <XDFAXIS id="x"><indexcount>3</indexcount><MATH equation="X"/></XDFAXIS>
  <XDFAXIS id="y"><indexcount>2</indexcount><MATH equation="X"/></XDFAXIS>
  <XDFAXIS id="z"><EMBEDDEDDATA mmedaddress="0x10" mmedelementsizebits="8" mmedrowcount="2" mmedcolcount="3" /><decimalpl>0</decimalpl><MATH equation="X"/></XDFAXIS>
</XDFTABLE></XDFFORMAT>`;
const def = ctx.XDF.parseXdf(XML);
const image = () => {
  const b = new Uint8Array(64);
  [10, 11, 12, 20, 21, 22].forEach((v, i) => (b[0x10 + i] = v));
  return b;
};
const ed = { els: { status: el() }, hex: { refresh() {} } };
const st = run('tuningState');
run('tnAdoptImage')(image(), 'a.bin');
run('tnAdoptDefinition')(def, XML, 'a.xdf');

/** An open table without its dialog. */
function table() {
  const item = def.items[0];
  const h = def.header;
  const t = ctx.XDF.decodeTable(item, st.bin, h);
  const lim = run('tnStorageLimits')(t.spec, t.z);
  const m = {
    ed,
    item,
    h,
    t,
    xLabels: [],
    yLabels: [],
    invertible: true,
    dp: 0,
    storeLo: lim.lo,
    storeHi: lim.hi,
    baseTable: ctx.XDF.decodeTable(item, st.orig, h),
    sel: new Set(),
    gridWrap: el(),
    box: el(),
    back: el(),
    heatBox: { checked: false },
    cmpBox: { checked: false },
    selInfo: el(),
    bulkVal: { value: '' },
  };
  m.history = run('tnCreateEditHistory')(ed, {
    onReplay: () => {
      m.t = ctx.XDF.decodeTable(item, st.bin, h);
    },
    onStateChange() {},
    onInfo() {},
  });
  return m;
}
const cells = () => Array.from(st.bin.subarray(0x10, 0x16));

console.log('\ntuning edits');
{
  const m = table();
  const input = {
    dataset: { r: '0', c: '1' },
    value: '',
    classList: el().classList,
  };
  run('tnTableCommitCell')(m, input);
  assert.deepStrictEqual(cells(), [10, 11, 12, 20, 21, 22]);
  assert.strictEqual(st.history.length, 0);
  input.value = '  ';
  run('tnTableCommitCell')(m, input);
  assert.deepStrictEqual(cells(), [10, 11, 12, 20, 21, 22]);
  ok('an emptied cell is not written as zero');

  input.value = '15';
  run('tnTableCommitCell')(m, input);
  assert.deepStrictEqual(cells(), [10, 15, 12, 20, 21, 22]);
  m.history.undo();
  assert.deepStrictEqual(cells(), [10, 11, 12, 20, 21, 22]);
  assert.strictEqual(st.redo.length, 1);

  m.sel.add('1,0');
  run('tnTablePasteTsv')(m, '30\t31');
  clearTimeout(m.infoTimer);
  assert.deepStrictEqual(cells(), [10, 11, 12, 30, 31, 22]);
  assert.strictEqual(st.history.length, 1, 'the paste is one undo step');
  assert.strictEqual(st.redo.length, 0, 'a paste ends the redo chain');
  assert.strictEqual(m.history.undo(), true);
  assert.deepStrictEqual(cells(), [10, 11, 12, 20, 21, 22]);
  ok('a paste is one undo step and undo restores every pasted cell');
}
{
  const m = table();
  m.sel.add('0,0');
  m.back.getClientRects = () => [];
  let closed = 0;
  m.close = () => closed++;
  const key = { key: '+', preventDefault() {} };
  run('tnTableOnKey')(m, key);
  run('tnTableOnKey')(m, { key: 'Escape', preventDefault() {} });
  assert.deepStrictEqual(cells(), [10, 11, 12, 20, 21, 22]);
  assert.strictEqual(closed, 0);
  ok('table shortcuts do nothing while the table is not on screen');
}
{
  let closed = 0;
  run('(m) => { tnOpenTable = m; }')({
    close() {
      closed++;
      run('tnOpenTable = null');
    },
  });
  const live = run('tnLive');
  live.wholeRead = true;
  live.seen.fill(1);
  live.pending.set(4, { offset: 4, length: 2 });
  live.staged.set(8, { offset: 8, length: 2 });
  run('tnAdoptImage')(image(), 'b.bin');
  assert.strictEqual(closed, 1, 'the open table is closed');
  assert.strictEqual(live.wholeRead, false);
  assert.ok(live.seen.every((v) => v === 0));
  assert.strictEqual(live.pending.size + live.staged.size, 0);
  ok(
    'a new image closes the open table and drops live-mode marks of the old one'
  );

  run('(m) => { tnOpenTable = m; }')({
    close() {
      closed++;
      run('tnOpenTable = null');
    },
  });
  run('tnAdoptDefinition')(def, XML, 'b.xdf');
  assert.strictEqual(closed, 2);
  ok('a new definition closes the open table');
}

console.log(`\ntuning-edits: ${passed} checks passed`);
