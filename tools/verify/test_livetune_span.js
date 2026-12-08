#!/usr/bin/env node
// Holds live mode (screens/tuning/live-mode.js) on a build-7 DME to: editing
// a pooled value in place, putting one breakpoint range over every open value
// that needs it while that costs little, telling which edits wait for a save,
// and giving a slot back when an edit is put back.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { LtError } = require('../../app/renderer/core/ms45/livetune.js');

const CAL = 0x40000;
// the map: single-value loads read 0x1000-0x1003 and 0x1010; something else
// reads 0x3000-0x3001 (inside a table); block 0x1400 is read hard
const MAP = {
  direct: [
    [0x1000, 2, 5],
    [0x1002, 2, 5],
    [0x1010, 1, 5],
    [0x1800, 1, 5],
  ],
  stale: [[0x3000, 2]],
  block: 64,
  libReads: new Array(0x1d000 / 64).fill(0),
  otherReads: new Array(0x1d000 / 64).fill(1),
};
MAP.otherReads[0x1400 / 64] = 50000;

function world() {
  const calls = [];
  const lt = {
    tables: [],
    watching: null,
    singles: {
      pool: new Map([[0x1000, { length: 2, address: 0x3ff580 }]]),
      base: 0x3ff580,
    },
    canWatch: () => true,
    canSpan: () => true,
    pooled: (off, len) =>
      off === 0x1000 && len === 2 ? lt.singles.pool.get(0x1000) : null,
    poke: async (off, want) => {
      calls.push(['poke', off, [...want]]);
      return want.length;
    },
    open: async (offset, length) => {
      let t = lt.tables.find((x) => x.offset === offset && x.length === length);
      if (!t) {
        t = {
          slot: lt.tables.length,
          offset,
          length,
          used: 0,
          mirror: 0x3f9ea4,
        };
        lt.tables.push(t);
        calls.push(['open', offset]);
      }
      t.used = calls.length;
      return t;
    },
    sync: async () => 0,
    readTable: async (t, at, n) => new Uint8Array(n),
    readCal: async (off, n) => new Uint8Array(n).fill(0x19),
    shelved: () => false,
    liveSingle: () => false,
    closeOne: async (t) => {
      calls.push(['close', t.offset]);
      lt.tables = lt.tables.filter((x) => x !== t);
    },
    watched: (off, len) => {
      const w = lt.watching;
      return (
        !!w &&
        w.offset <= off &&
        off + len <= w.offset + w.length &&
        lt.tables.some(
          (t) => t.offset <= off && off + len <= t.offset + t.length
        )
      );
    },
    watchRange: async (lo, hi) => {
      calls.push(['watch', lo, hi]);
      lt.watching = { slot: null, offset: lo, length: hi - lo };
    },
    unwatch: async () => {
      calls.push(['unwatch']);
      lt.watching = null;
    },
  };
  const bin = new Uint8Array(CAL + 0x1d000).fill(0x19);
  const ctx = {
    console,
    Math,
    Map,
    Set,
    Uint8Array,
    Promise,
    LtError,
    String,
    Date: { now: () => 0 },
    setTimeout: () => 0,
    clearTimeout: () => {},
    liveTuneMap: MAP,
    tuningState: {
      bin,
      orig: new Uint8Array(bin.length).fill(0x19),
      fileName: 'tune.bin',
      openTable: null,
      liveOnly: false,
    },
    window: {},
    tnRenderDefs: () => {},
  };
  vm.createContext(ctx);
  vm.runInContext(
    fs.readFileSync(
      path.join(__dirname, '../../app/renderer/screens/tuning/live-mode.js'),
      'utf8'
    ) +
      '\nthis.tnLive = tnLive; this.tnLiveSync = tnLiveSync; this.tnLiveItemState = tnLiveItemState;',
    ctx,
    { filename: 'live-mode.js' }
  );
  Object.assign(ctx.tnLive, { armed: true, lt, ed: { hex: { refresh() {} } } });
  const edit = async (offset, bytes, table = false) => {
    bin.set(bytes, CAL + offset);
    await ctx.tnLiveSync([{ offset, length: bytes.length, cell: 1, table }]);
  };
  const state = (offset, length, kind = 'constant') => {
    ctx.tnItemByteRange = () => ({
      start: CAL + offset,
      end: CAL + offset + length,
    });
    return ctx.tnLiveItemState({ kind });
  };
  return { ctx, live: ctx.tnLive, lt, calls, edit, state };
}

let n = 0;
async function test(name, fn) {
  await fn();
  console.log(`ok ${++n} - ${name}`);
}

(async () => {
  await test('a pooled value is written in its own RAM, no slot, always live', async () => {
    const w = world();
    await w.edit(0x1000, [0x12, 0x34]);
    assert.deepStrictEqual(w.calls, [['poke', 0x1000, [0x12, 0x34]]]);
    assert.strictEqual(w.lt.tables.length, 0);
    assert(w.live.poked.has(0x1000));
    assert.strictEqual(w.state(0x1000, 2), 'pool');
    assert.strictEqual(w.live.error, null);
  });

  await test('values outside the pool share one breakpoint range', async () => {
    const w = world();
    await w.edit(0x1002, [1, 2]);
    assert.deepStrictEqual(w.calls.slice(-1), [['watch', 0x1002, 0x1004]]);
    await w.edit(0x1010, [3]);
    assert.deepStrictEqual(w.calls.slice(-1), [['watch', 0x1002, 0x1011]]);
    assert.strictEqual(w.state(0x1002, 2), 'watch');
    assert.strictEqual(w.state(0x1010, 1), 'watch');
    assert.strictEqual(w.live.note, '');
  });

  await test('a range across a busy stretch is not armed: the last edit alone is', async () => {
    const w = world();
    await w.edit(0x1010, [3]);
    await w.edit(0x1800, [4]);
    assert.deepStrictEqual(w.calls.slice(-1), [['watch', 0x1800, 0x1801]]);
    assert.strictEqual(w.state(0x1800, 1), 'watch');
    assert.strictEqual(w.state(0x1010, 1), 'save');
    assert(/1 edit take effect after a save/.test(w.live.note), w.live.note);
  });

  await test('a table only the libraries read needs no breakpoint; one read elsewhere does', async () => {
    const w = world();
    await w.edit(0x2000, [5, 6, 7, 8], true);
    assert(!w.calls.some((c) => c[0] === 'watch'));
    assert.strictEqual(w.state(0x2000, 4, 'table'), 'open');
    await w.edit(0x2ff8, new Array(16).fill(9), true);
    assert.deepStrictEqual(w.calls.slice(-1), [['watch', 0x2ff8, 0x3008]]);
    assert.strictEqual(w.state(0x2ff8, 16, 'table'), 'watch');
  });

  await test('an edit put back to the calibration gives its slot back and the range shrinks', async () => {
    const w = world();
    await w.edit(0x1002, [1, 2]);
    await w.edit(0x1010, [3]);
    await w.edit(0x1002, [0x19, 0x19]); // the calibration's own values
    assert(w.calls.some((c) => c[0] === 'close' && c[1] === 0x1002));
    assert.deepStrictEqual(w.calls.slice(-1), [['watch', 0x1010, 0x1011]]);
    await w.edit(0x1010, [0x19]);
    assert.deepStrictEqual(w.calls.slice(-1), [['unwatch']]);
    assert.strictEqual(w.lt.tables.length, 0);
  });

  console.log(`\n${n} passed`);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
