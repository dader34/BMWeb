// Live tuning sends only bytes read from the car or typed, and the editor keeps matching the car.
'use strict';
const assert = require('assert');
const { CAL, CAL_LENGTH, page, fakeEcu, settle } = require('./lib/tuning_page');

const MAP = 0x100; // 2 x 3 bytes
const AXIS = 0x110;
const VALUE = 0x140;
const POOLED = 0x150; // two bytes with RAM of their own
const XML = `<XDFFORMAT version="1.60"><XDFHEADER><deftitle>t</deftitle>
  <BASEOFFSET offset="262144" subtract="0" /></XDFHEADER>
<XDFTABLE uniqueid="0x1"><title>Map</title>
  <XDFAXIS id="x"><EMBEDDEDDATA mmedaddress="0x110" mmedelementsizebits="8" /><indexcount>3</indexcount><decimalpl>0</decimalpl><MATH equation="X"/></XDFAXIS>
  <XDFAXIS id="y"><indexcount>2</indexcount><MATH equation="X"/></XDFAXIS>
  <XDFAXIS id="z"><EMBEDDEDDATA mmedaddress="0x100" mmedelementsizebits="8" mmedrowcount="2" mmedcolcount="3" /><decimalpl>0</decimalpl><MATH equation="X"/></XDFAXIS>
</XDFTABLE>
<XDFCONSTANT uniqueid="0x2"><title>Value</title><EMBEDDEDDATA mmedaddress="0x140" mmedelementsizebits="8" /><MATH equation="X"/></XDFCONSTANT>
<XDFCONSTANT uniqueid="0x3"><title>Pooled</title><EMBEDDEDDATA mmedaddress="0x150" mmedelementsizebits="16" /><MATH equation="X"/></XDFCONSTANT>
</XDFFORMAT>`;

const stored = () => Uint8Array.from({ length: CAL_LENGTH }, (_, i) => i % 200);
const STOCK = Array.from(stored().slice(MAP, MAP + 6));

/** A page in live mode, on the blank image or on a file. */
function live({ blank = true } = {}) {
  const p = page();
  const cal = stored();
  const lt = fakeEcu(cal, [[POOLED, 2]]);
  p.ctx.ms45ReadMemory = (a, b) => lt.read(a, b);
  const image = new Uint8Array(CAL + CAL_LENGTH);
  if (blank) image.fill(0xff, CAL);
  else image.set(cal, CAL);
  p.run('tnAdoptImage')(image, blank ? 'ecu (live).bin' : 'tune.bin');
  p.run('tnAdoptDefinition')(p.ctx.XDF.parseXdf(XML), XML, 'x.xdf');
  p.run('tnBuildCoverage')();
  const tnLive = p.run('tnLive');
  Object.assign(tnLive, { armed: true, lt, ed: p.ed, link: 'up' });
  const [map, value, pooled] = p.st.def.items;
  return {
    ...p,
    lt,
    cal,
    tnLive,
    map,
    value,
    pooled,
    image: (at, n) => Array.from(p.st.bin.slice(CAL + at, CAL + at + n)),
    write: (at, bytes) =>
      p.run('tnWriteBytes')(p.ed, CAL + at, Uint8Array.from(bytes)),
    open: () => {
      p.run('tnOpenTableModal')(p.ed, map);
      return p.run('tnOpenTable');
    },
    done: (m) => m.box.querySelector('.tn-modal-done').onclick(),
    set: (m, r, c, v) => p.run('tnTableApplyMany')(m, [[r, c, v]], 'set'),
  };
}
const cellInput = (m, r, c) =>
  m.gridWrap
    .querySelectorAll('.tn-cell')
    .find((i) => i.dataset.r === String(r) && i.dataset.c === String(c));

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
  console.log('\nlive edits');

  await test('a hex edit in a table never read is refused, said, and the table read', async () => {
    const w = live();
    assert.strictEqual(w.write(MAP + 2, [0x20]), false);
    assert.match(w.ed.els.status.textContent, /not been read from the ECU/);
    await settle();
    assert.deepStrictEqual(w.lt.sent, []);
    assert.deepStrictEqual(w.image(MAP, 6), STOCK);
    assert.strictEqual(w.write(MAP + 2, [0x20]), true);
    await settle();
    const want = STOCK.slice();
    want[2] = 0x20;
    assert.deepStrictEqual(w.lt.sent, [{ offset: MAP, bytes: want }]);
    assert.deepStrictEqual(w.image(MAP, 6), want);
  });

  await test('a file never read against the car is not sent either', async () => {
    const w = live({ blank: false });
    w.st.bin[CAL + MAP + 5] = 0x99; // the file differs from the car
    assert.strictEqual(w.write(MAP, [1]), false);
    await settle();
    assert.deepStrictEqual(w.lt.sent, []);
  });

  await test('an edit made while the table is being read is refused, never planting unread bytes', async () => {
    const w = live();
    const go = w.lt.stall();
    const m = w.open();
    await settle(3);
    w.set(m, 0, 0, 10);
    const said = m.selInfo.textContent;
    go();
    await settle();
    m.close();
    assert.deepStrictEqual(w.image(MAP, 6), STOCK);
    const again = w.open();
    await settle();
    w.set(again, 1, 2, 12);
    w.done(again);
    await settle();
    assert.deepStrictEqual(w.lt.sent, [
      { offset: MAP, bytes: [...STOCK.slice(0, 5), 12] },
    ]);
    assert.match(said, /not been read from the ECU/);
  });

  await test('a focused cell left alone never writes the text it had before the read', async () => {
    const w = live();
    const go = w.lt.stall();
    const m = w.open();
    const input = cellInput(m, 0, 1);
    w.ctx.document.activeElement = input;
    assert.strictEqual(input.value, '255');
    go();
    await settle();
    input.onblur();
    w.ctx.document.activeElement = null;
    assert.deepStrictEqual(w.image(MAP, 6), STOCK);
    assert.strictEqual(w.tnLive.staged.size, 0);
    assert.strictEqual(input.value, String(STOCK[1]));
  });

  await test('typing in a cell survives the read and is applied to the right bytes', async () => {
    const w = live();
    const m = w.open();
    const input = cellInput(m, 0, 1);
    w.ctx.document.activeElement = input;
    input.value = '7';
    await settle();
    assert.strictEqual(input.value, '7');
    input.onblur();
    w.done(m);
    await settle();
    const want = STOCK.slice();
    want[1] = 7;
    assert.deepStrictEqual(w.lt.sent, [{ offset: MAP, bytes: want }]);
  });

  await test('an edit made while Apply is sending waits for the next Apply', async () => {
    const w = live();
    const m = w.open();
    await settle();
    w.set(m, 0, 0, 10);
    const go = w.lt.stall();
    w.done(m);
    w.set(m, 0, 1, 20);
    go();
    await settle();
    assert.deepStrictEqual(w.image(MAP, 2), [10, 20]);
    assert.strictEqual(m.t.cells[0][1], 20);
    assert.deepStrictEqual(w.lt.holds(MAP, 2), [10, STOCK[1]]);
    w.done(m);
    await settle();
    assert.deepStrictEqual(w.lt.holds(MAP, 2), [10, 20]);
  });

  await test('closing during a send keeps what was applied and drops the rest', async () => {
    const w = live();
    const m = w.open();
    await settle();
    w.set(m, 0, 0, 10);
    const go = w.lt.stall();
    w.done(m);
    w.set(m, 0, 1, 20);
    m.close();
    go();
    await settle();
    assert.deepStrictEqual(w.lt.holds(MAP, 2), [10, STOCK[1]]);
    assert.deepStrictEqual(w.image(MAP, 2), [10, STOCK[1]]);
  });

  await test('undo after Apply, then closing, leaves the editor on what the car runs', async () => {
    const w = live();
    const m = w.open();
    await settle();
    w.set(m, 0, 0, 10);
    w.done(m);
    await settle();
    m.history.undo();
    assert.strictEqual(w.image(MAP, 1)[0], STOCK[0]);
    m.close();
    await settle();
    assert.strictEqual(w.lt.holds(MAP, 1)[0], 10);
    assert.strictEqual(w.image(MAP, 1)[0], 10);
    assert.strictEqual(w.tnLive.staged.size, 0);
    // and applied instead of closed, the undo reaches the car
    const again = w.open();
    await settle();
    w.set(again, 0, 0, 30);
    w.done(again);
    await settle();
    again.history.undo();
    w.done(again);
    await settle();
    assert.strictEqual(w.lt.holds(MAP, 1)[0], 10);
    assert.strictEqual(w.image(MAP, 1)[0], 10);
  });

  await test('undo never writes back values from before the read', async () => {
    const w = live();
    w.tnLive.armed = false;
    w.write(MAP, [9]); // offline, over an unread byte
    const history = w.run('tnCreateEditHistory')(w.ed, {
      onReplay() {},
      onStateChange() {},
      onInfo: (t) => (w.info = t),
    });
    history.begin();
    history.write(CAL + MAP + 1, Uint8Array.of(9));
    history.end('edit');
    w.tnLive.armed = true;
    const m = w.open();
    await settle();
    assert.deepStrictEqual(w.image(MAP, 6), STOCK);
    m.history.undo();
    assert.deepStrictEqual(w.image(MAP, 6), STOCK);
    assert.match(m.selInfo.textContent, /changed since/);
    assert.match(w.tnLive.note, /replaced/);
  });

  await test('Read tune and Save BIN carry values edited in place and open tables', async () => {
    const w = live();
    await w.run('tnLiveFillTable')(w.pooled);
    assert.strictEqual(w.write(POOLED, [0x12, 0x34]), true);
    await w.run('tnLiveFillTable')(w.map);
    w.write(MAP, [77]);
    await settle();
    assert.deepStrictEqual(w.lt.holds(POOLED, 2), [0x12, 0x34]);
    await w.run('tnSaveBin')(w.ed);
    w.ctx.dialog.querySelector('#tn-tune-go').onclick();
    await settle();
    assert.strictEqual(w.downloads.length, 1);
    const saved = w.downloads[0];
    assert.deepStrictEqual(
      Array.from(saved.slice(CAL + POOLED, CAL + POOLED + 2)),
      [0x12, 0x34]
    );
    assert.strictEqual(saved[CAL + MAP], 77);
    const rest = stored();
    rest.set([0x12, 0x34], POOLED);
    rest[MAP] = 77;
    assert.ok(rest.every((v, i) => v === saved[CAL + i]));
    // the image counts as read: the next edit goes out
    assert.strictEqual(w.write(VALUE, [5]), true);
    await settle();
    assert.deepStrictEqual(w.lt.holds(VALUE, 1), [5]);
  });

  await test('a restarted ECU is not asked for mirrors when the tune is read', async () => {
    const w = live();
    await w.run('tnLiveFillTable')(w.map);
    w.write(MAP, [77]);
    await settle();
    w.lt.inSync = async () => false;
    w.run('tnOpenReadTune')(w.ed);
    w.ctx.dialog.querySelector('#tn-tune-go').onclick();
    await settle();
    assert.deepStrictEqual(w.image(MAP, 6), STOCK);
  });

  await test('Save BIN waits for held edits instead of dropping them', async () => {
    const w = live();
    const m = w.open();
    await settle();
    w.set(m, 0, 0, 10);
    await w.run('tnSaveBin')(w.ed);
    assert.strictEqual(w.ctx.dialog, undefined);
    assert.match(w.ed.els.status.textContent, /apply or undo/);
    assert.strictEqual(w.image(MAP, 1)[0], 10);
    assert.strictEqual(w.tnLive.staged.size, 1);
  });

  await test('a value edited in place shows what the car runs when read again', async () => {
    const w = live();
    w.lt.pokes.set(POOLED, Uint8Array.of(1, 2)); // edited before this page loaded
    await w.run('tnLiveFillTable')(w.pooled);
    assert.deepStrictEqual(w.image(POOLED, 2), [1, 2]);
    assert.ok(w.tnLive.poked.has(POOLED), 'and it can be discarded');
  });

  await test('switching LIVE off takes in-place edits off the car', async () => {
    const w = live();
    await w.run('tnLiveFillTable')(w.pooled);
    w.write(POOLED, [1, 2]);
    await settle();
    assert.strictEqual(w.lt.tables.length, 0);
    await w.run('tnLiveDisarm')();
    assert.strictEqual(w.lt.closed, 1);
    assert.deepStrictEqual(
      w.lt.holds(POOLED, 2),
      Array.from(stored().slice(POOLED, POOLED + 2))
    );
  });

  await test('switching LIVE off during a send still leaves nothing on the car', async () => {
    const w = live();
    await w.run('tnLiveFillTable')(w.map);
    await w.run('tnLiveFillTable')(w.value);
    const go = w.lt.stall();
    w.write(MAP, [1]);
    w.write(VALUE, [2]);
    await settle(3);
    const off = w.run('tnLiveDisarm')();
    go();
    await off;
    await settle();
    assert.strictEqual(w.lt.tables.length, 0);
    assert.strictEqual(w.tnLive.pending.size, 0);
  });

  await test('switching LIVE off with no answer says the edits are still on the car', async () => {
    const w = live();
    await w.run('tnLiveFillTable')(w.pooled);
    w.write(POOLED, [1, 2]);
    await settle();
    w.lt.closeAll = async () => {
      throw new Error('no answer');
    };
    await w.run('tnLiveDisarm')();
    assert.match(String(w.tnLive.error), /edits already sent stay/);
  });

  await test('edits waiting for a lost link are not sent after LIVE goes off and another file loads', async () => {
    const w = live();
    await w.run('tnLiveFillTable')(w.map);
    w.tnLive.link = 'lost';
    w.write(MAP, [99]);
    await settle();
    assert.strictEqual(w.tnLive.pending.size, 1);
    await w.run('tnLiveDisarm')();
    assert.strictEqual(w.tnLive.pending.size, 0);
    w.run('tnAdoptImage')(new Uint8Array(CAL + CAL_LENGTH).fill(0x55), 'b.bin');
    w.run('tnBuildCoverage')();
    Object.assign(w.tnLive, { armed: true, lt: w.lt, link: 'up' });
    await w.run('tnLivePump')();
    await settle();
    assert.deepStrictEqual(w.lt.sent, []);
  });

  await test('a new image is read again even after a whole tune was read', async () => {
    const w = live();
    w.tnLive.wholeRead = true;
    w.run('tnAdoptImage')(new Uint8Array(CAL + CAL_LENGTH).fill(0x55), 'b.bin');
    w.run('tnBuildCoverage')();
    await w.run('tnLiveFillTable')(w.map);
    assert.deepStrictEqual(w.image(MAP, 6), STOCK);
  });

  await test('a restart is said, and the open table is read again', async () => {
    const w = live();
    const m = w.open();
    await settle();
    w.set(m, 0, 0, 10);
    w.done(m);
    await settle();
    w.set(m, 0, 1, 20);
    await w.run('tnLiveRestarted')();
    await settle();
    assert.match(w.tnLive.note, /restarted/);
    assert.deepStrictEqual(w.image(MAP, 6), STOCK);
    assert.strictEqual(w.tnLive.staged.size, 0);
  });

  await test('Discard puts back held edits along with the sent ones', async () => {
    const w = live();
    const m = w.open();
    await settle();
    w.write(VALUE, [5]);
    await settle();
    await w.run('tnLiveFillTable')(w.value);
    w.write(VALUE, [5]);
    await settle();
    assert.deepStrictEqual(w.lt.holds(VALUE, 1), [5]);
    w.set(m, 0, 0, 10);
    w.ctx.confirmDialog = async () => true;
    await w.run('tnLiveDiscard')();
    assert.deepStrictEqual(w.image(MAP, 6), STOCK);
    assert.deepStrictEqual(w.image(VALUE, 1), [stored()[VALUE]]);
    assert.deepStrictEqual(w.lt.holds(VALUE, 1), [stored()[VALUE]]);
  });

  await test('Clear closes the open table', async () => {
    const w = live({ blank: false });
    w.tnLive.armed = false;
    w.open();
    w.run('tnResetState')();
    assert.strictEqual(w.run('tnOpenTable'), null);
    assert.strictEqual(w.st.bin, null);
  });

  // an axis is held to the same rule
  await test('an axis point is not written before the axis is read', async () => {
    const w = live();
    const m = w.open();
    const input = m.gridWrap.querySelectorAll('.tn-axis-cell')[1];
    input.value = '3';
    input.onblur();
    await settle();
    assert.deepStrictEqual(
      w.image(AXIS, 3),
      Array.from(stored().slice(AXIS, AXIS + 3))
    );
    assert.deepStrictEqual(w.lt.sent, []);
  });

  console.log(`\nlivetune-edits: ${passed} checks passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
