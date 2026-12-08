#!/usr/bin/env node
// Checks the Scanner's ABS tyre pressure set: which units, the commands, the odometer read.
const assert = require('assert');
global.scannerWordLink =
  require('../../app/renderer/screens/scanner/scanner-reads.js').scannerWordLink;
global.scannerKwpAddress =
  require('../../app/renderer/screens/scanner/scanner-proc.js').scannerKwpAddress;
const t = require('../../app/renderer/screens/scanner/scanner-tyre.js');
const { scannerPackOrSkip } = require('./scanner_pack.js');

const abs = { name: 'ABS', address: 0x56 };
/** A KWP2000 answer with the three counters at bytes 0x0a, 0x10 and 0x16. */
const odo = (a, b, c) => {
  const r = new Array(0x1a).fill(0);
  r[3] = 0x16;
  r[4] = 0x61;
  for (const [i, v] of [
    [0x0a, a],
    [0x10, b],
    [0x16, c],
  ]) {
    r[i] = v >> 8;
    r[i + 1] = v & 0xff;
  }
  return r;
};

(async () => {
  // only KWP2000 ABS units with these diagnostic indexes
  const kwp = (di) => ({ id: { kwp: true, di } });
  for (const di of ['0020', '0021', '0023'])
    assert.strictEqual(t.scannerTyreSupported(abs, kwp(di)), true, di);
  for (const di of ['0022', '0010', '20'])
    assert.strictEqual(t.scannerTyreSupported(abs, kwp(di)), false, di);
  assert.strictEqual(
    t.scannerTyreSupported(abs, { id: { kwp: false, di: '0020' } }),
    false
  );
  assert.strictEqual(
    t.scannerTyreSupported({ name: 'DME' }, kwp('0020')),
    false
  );
  assert.strictEqual(t.scannerTyreSupported(abs, undefined), false);
  assert.strictEqual(t.scannerTyreSupported(abs, { id: null }), false);

  // the odometer is the highest of three counters, in 8 km steps
  const reader = (answer) => ({
    sleep: async () => {},
    word: async () => answer,
  });
  assert.strictEqual(
    await t.scannerAbsOdometer(reader(odo(100, 200, 150)), abs),
    1600
  );
  assert.strictEqual(
    await t.scannerAbsOdometer(reader(odo(300, 200, 150)), abs),
    2400
  );
  assert.strictEqual(
    await t.scannerAbsOdometer(reader(odo(1, 2, 20000)), abs),
    160000
  );
  assert.strictEqual(await t.scannerAbsOdometer(reader(null), abs), null);
  const short = odo(1, 2, 3);
  short[3] = 0x13;
  assert.strictEqual(await t.scannerAbsOdometer(reader(short), abs), null);
  const negative = odo(1, 2, 3);
  negative[4] = 0x7f;
  assert.strictEqual(await t.scannerAbsOdometer(reader(negative), abs), null);

  // the sequence: begin, set 06, 1 s, end, 3 s, then the odometer; all KWP2000 at 0x29
  {
    const log = [];
    const link = {
      sleep: async (ms) => log.push(['sleep', ms]),
      word: async (w, addr, pl, mode) => {
        log.push([w, addr, mode, ...pl]);
        return w === 0xc1a8 ? odo(12500, 0, 0) : [0x80, 0xf1, 0x29, 0x01, 0x71];
      },
    };
    assert.strictEqual(await t.scannerTyrePressureSet(link, abs), 100000);
    assert.deepStrictEqual(log, [
      [0x41b8, 0x29, 3],
      [0x856b, 0x29, 3, 6],
      ['sleep', 1000],
      [0x0df3, 0x29, 3],
      ['sleep', 3000],
      [0xc1a8, 0x29, 3],
    ]);
  }

  // a silent unit: nothing after the first command
  {
    const sent = [];
    const link = {
      sleep: async () => {},
      word: async (w) => {
        sent.push(w);
        return null;
      },
    };
    await assert.rejects(
      () => t.scannerTyrePressureSet(link, abs),
      /Connection error with ABS/
    );
    assert.deepStrictEqual(sent, [0x41b8]);
  }

  // without the cable's command words nothing runs
  await assert.rejects(
    () => t.scannerTyrePressureSet({ sleep: async () => {} }, abs),
    (e) => e.unsupported === true
  );

  // the window's buttons exist
  const pack = scannerPackOrSkip('scanner reprogramming form');
  const names = new Map();
  const walk = (n) => {
    names.set(n.n, n.p && n.p.Caption);
    for (const k of n.k || []) walk(k);
  };
  walk(pack.forms.TForm3R);
  assert.strictEqual(names.get('Button1'), 'Write odometer');
  assert.strictEqual(names.get('Button0'), 'Close');

  console.log('ALL PASS (ABS tyre pressure set: units, commands, odometer)');
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
