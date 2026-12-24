// The tuning editors keep unchanged bytes, record every edit for undo and refuse empty input.
'use strict';
const assert = require('assert');
const { El, page, settle } = require('./lib/tuning_page');

const XML = `<XDFFORMAT version="1.60"><XDFHEADER><deftitle>t</deftitle></XDFHEADER>
<XDFTABLE uniqueid="0x1"><title>Map</title>
  <XDFAXIS id="x"><EMBEDDEDDATA mmedaddress="0x20" mmedelementsizebits="8" /><indexcount>3</indexcount><MATH equation="0.1*X"/></XDFAXIS>
  <XDFAXIS id="y"><indexcount>2</indexcount><MATH equation="X"/></XDFAXIS>
  <XDFAXIS id="z"><EMBEDDEDDATA mmedaddress="0x10" mmedelementsizebits="16" mmedrowcount="1" mmedcolcount="3" /><decimalpl>1</decimalpl><MATH equation="0.001*X"/></XDFAXIS>
</XDFTABLE>
<XDFCONSTANT uniqueid="0x2"><title>Value</title><EMBEDDEDDATA mmedaddress="0x30" mmedelementsizebits="16" /><decimalpl>2</decimalpl><MATH equation="0.000125*X"/></XDFCONSTANT>
<XDFFLAG uniqueid="0x3"><title>Flag</title><EMBEDDEDDATA mmedaddress="0x34" mmedelementsizebits="8" /><mask>0x04</mask></XDFFLAG>
<XDFPATCH uniqueid="0x4"><title>Patch</title><XDFPATCHENTRY name="p" address="0x38" datasize="2" patchdata="AABB" basedata="0000" /></XDFPATCH>
</XDFFORMAT>`;

/** A page with an image and the definition above. */
function world() {
  const p = page();
  const image = new Uint8Array(0x40);
  image.set([0x04, 0xd3, 0x09, 0x29, 0x0d, 0x80], 0x10); // 1.235 2.345 3.456
  image.set([1, 6, 16], 0x20); // 0.1 0.6 1.6
  image.set([0x56, 0x9f], 0x30); // 2.771875
  p.run('tnAdoptImage')(image, 'a.bin');
  p.run('tnAdoptDefinition')(p.ctx.XDF.parseXdf(XML), XML, 'a.xdf');
  const [map, value, flag, patch] = p.st.def.items;
  const editor = (item) => {
    const box = new El();
    p.run('tnRenderEditor')(p.ed, item, box);
    return box.children[box.children.length - 1];
  };
  const open = () => {
    p.run('tnOpenTableModal')(p.ed, map);
    return p.run('tnOpenTable');
  };
  return {
    ...p,
    value,
    flag,
    patch,
    editor,
    open,
    start: Array.from(image),
    bytes: () => Array.from(p.st.bin),
  };
}

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ok    ${name}`);
  } catch (e) {
    failed++;
    console.log(`  FAIL  ${name}\n        ${String(e.message).split('\n')[0]}`);
  }
}

(async () => {
  console.log('\ntuning editor');

  await test('Apply on an untouched constant keeps its bytes', () => {
    const w = world();
    const box = w.editor(w.value);
    const num = box.querySelector('.tn-num');
    num.value = '2.77'; // as displayed
    box.querySelector('.tn-apply').onclick();
    assert.deepStrictEqual(w.bytes(), w.start);
    num.value = '2.78';
    box.querySelector('.tn-apply').onclick();
    assert.deepStrictEqual(w.bytes().slice(0x30, 0x32), [0x56, 0xe0]);
  });

  await test('copy and paste in place keeps the bytes; a changed cell is written alone', () => {
    const w = world();
    const m = w.open();
    m.sel.add('0,0');
    w.run('tnTablePasteTsv')(m, '1.2\t2.3\t3.5');
    assert.deepStrictEqual(w.bytes(), w.start);
    assert.strictEqual(w.st.history.length, 0);
    w.run('tnTablePasteTsv')(m, '1.2\t2.5\t3.5');
    const want = w.start.slice();
    want.splice(0x12, 2, 0x09, 0xc4);
    assert.deepStrictEqual(w.bytes(), want);
  });

  await test('an axis without decimal places shows and interpolates with the default ones', () => {
    const w = world();
    const m = w.open();
    assert.deepStrictEqual(Array.from(m.xLabels), ['0.1', '0.6', '1.6']);
    const out = [];
    const b = { r0: 0, r1: 0, c0: 0, c1: 2 };
    w.run('tnInterpolateH')([[0, 0, 15]], m.xLabels, b, out);
    assert.strictEqual(out.length, 1);
    assert.ok(Math.abs(out[0][2] - 5) < 1e-9);
    const input = m.gridWrap.querySelectorAll('.tn-axis-cell')[1];
    assert.strictEqual(input.value, '0.6');
    input.value = '0.8';
    input.onblur();
    assert.strictEqual(w.st.bin[0x21], 8);
    assert.strictEqual(input.value, '0.8');
  });

  await test('constant, flag and patch edits are undo steps', () => {
    const w = world();
    const value = w.editor(w.value);
    value.querySelector('.tn-num').value = '1';
    value.querySelector('.tn-apply').onclick();
    const cb = w.editor(w.flag).querySelector('input');
    cb.checked = true;
    cb.onchange();
    w.editor(w.patch).children[0].querySelector('.tn-patch-apply').onclick();
    assert.strictEqual(w.st.bin[0x34], 4);
    assert.deepStrictEqual(w.bytes().slice(0x38, 0x3a), [0xaa, 0xbb]);
    assert.strictEqual(w.st.history.length, 3);
    const m = w.open();
    for (let i = 0; i < 3; i++) m.history.undo();
    assert.deepStrictEqual(w.bytes(), w.start);
    for (let i = 0; i < 3; i++) m.history.redo();
    assert.strictEqual(w.st.bin[0x34], 4);
    assert.deepStrictEqual(w.bytes().slice(0x38, 0x3a), [0xaa, 0xbb]);
  });

  await test('the hex prompt reads hex, and the edit is an undo step', async () => {
    const w = world();
    const made = [];
    const create = w.ctx.document.createElement;
    w.ctx.document.createElement = (tag) => {
      const e = create(tag);
      made.push(e);
      return e;
    };
    w.run('tnMount')(new El(), {});
    const workspace = made.find((e) => e.className === 'tn-workspace');
    const scroll = [...workspace.asked.values()].find(
      (e) => e.listeners.keydown
    );
    const enter = async (typed) => {
      w.ctx.inputDialog = async () => typed;
      scroll.dispatch('keydown', { key: 'Enter', preventDefault() {} });
      await settle(3);
    };
    await enter('20');
    assert.strictEqual(w.st.bin[0], 0x20);
    await enter('0xfe');
    assert.strictEqual(w.st.bin[0], 0xfe);
    await enter('255'); // not one byte in hex
    assert.strictEqual(w.st.bin[0], 0xfe);
    assert.strictEqual(w.st.history.length, 2);
    const m = w.open();
    m.history.undo();
    m.history.undo();
    assert.deepStrictEqual(w.bytes(), w.start);
  });

  await test('undo is refused once something else changed the bytes', () => {
    const w = world();
    const m = w.open();
    w.run('tnTableApplyMany')(m, [[0, 0, 2]], 'set');
    w.st.bin[0x10] = 0x77;
    m.history.undo();
    assert.strictEqual(w.st.bin[0x10], 0x77);
    assert.strictEqual(w.st.history.length, 0);
  });

  await test('Clear closes the open table', () => {
    const w = world();
    w.open();
    w.run('tnResetState')();
    assert.strictEqual(w.run('tnOpenTable'), null);
  });

  await test('an empty bulk value, axis point or constant is not a zero', () => {
    const w = world();
    const m = w.open();
    m.sel.add('0,0');
    const set = new El();
    set.className = 'tn-bulk';
    set.dataset.op = 'set';
    m.box.appendChild(set);
    w.run('tnTableWireTools')(m);
    const axis = m.gridWrap.querySelectorAll('.tn-axis-cell')[0];
    const value = w.editor(w.value);
    for (const blank of ['', '  ']) {
      m.bulkVal.value = blank;
      set.onclick();
      axis.value = blank;
      axis.onblur();
      value.querySelector('.tn-num').value = blank;
      value.querySelector('.tn-apply').onclick();
    }
    assert.deepStrictEqual(w.bytes(), w.start);
    assert.strictEqual(w.st.history.length, 0);
    m.bulkVal.value = '0';
    set.onclick();
    assert.deepStrictEqual(w.bytes().slice(0x10, 0x12), [0, 0]);
  });

  console.log(`\ntuning-editor: ${passed} checks passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
