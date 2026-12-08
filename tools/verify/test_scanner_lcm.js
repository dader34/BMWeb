#!/usr/bin/env node
// Checks the Scanner's light module variant rules, group probes, EEPROM read and write.
const assert = require('assert');
global.scannerParseDs2Ident =
  require('../../app/renderer/screens/scanner/scanner-data.js').scannerParseDs2Ident;
const e = require('../../app/renderer/screens/scanner/scanner-eeprom.js');

const lcm = { name: 'LCM', address: 0xd0 };
// part number 6.907.949
const ident = (hw, sw, ci = 0x20, di = 0x11) => [
  0xd0,
  0x10,
  0xa0,
  0x86,
  0x90,
  0x79,
  0x49,
  hw,
  ci,
  di,
  0x6a,
  0x6b,
  0x6c,
  0x6d,
  sw,
  0x00,
];
const NONE = 0xf0;
const refused = (addr) => [addr, 0x04, 0xa1, 0];
// a probe answer carrying the part number from byte `first`
const partAt = (addr, first) => {
  const r = [addr, 0x0a, 0xa0, 0, 0, 0, 0, 0, 0, 0, 0];
  r.splice(first, 4, 0x86, 0x90, 0x79, 0x49);
  return r;
};

(async () => {
  // [hardware number, software number, group, variant]
  const cases = [
    [0x00, 0x11, NONE, 0x01],
    [0x10, 0x20, NONE, 0x03],
    [0x09, 0x13, 0x00, 0x04],
    [0xc1, 0x40, NONE, 0x12],
    [0xc1, 0x40, 0x10, 0x12],
    [0xc1, 0x40, 0x20, 0x20],
    [0x01, 0x12, NONE, 0x13],
    [0x05, 0x95, 0x30, 0x31],
    [0x03, 0x51, NONE, 0x22],
    [0x07, 0x51, NONE, null],
    [0x07, 0x51, 0x20, 0x20],
    [0x09, 0x20, NONE, null],
    [0x08, 0x20, NONE, 0x29],
    [0x00, 0x20, 0x20, 0x20],
    [0x00, 0x20, NONE, 0x01],
    [0x06, 0x36, NONE, 0x24],
    [0x20, 0x36, NONE, 0x24],
    [0x20, 0x35, NONE, 0x26],
    [0x00, 0x45, NONE, 0x2d],
    [0x02, 0x45, NONE, null],
    [0x10, 0x40, NONE, 0x2c],
    [0x12, 0x30, NONE, 0x25],
    [0x10, 0x15, 0x20, 0x2e],
    [0x09, 0x15, NONE, 0x2e],
    [0x08, 0x09, NONE, 0x2f],
    [0x55, 0x77, NONE, null],
    [0x55, 0x77, 0x10, 0x10],
  ];
  for (const [hw, sw, group, v] of cases)
    assert.strictEqual(
      e.scannerLcmVariant(hw, sw, group),
      v,
      `HW ${hw.toString(16)} SW ${sw.toString(16)} group ${group.toString(16)}`
    );

  // group probes: the part number decides; they stop at the first match
  const probe = async (answers, di = 0x11) => {
    const sent = [];
    const link = {
      word: async (w, addr) => {
        sent.push(w);
        return w in answers
          ? answers[w]
          : [addr, 0x0a, 0xa0, 0, 0, 0, 0, 0, 0, 0, 0];
      },
    };
    return [await e.scannerLcmGroup(link, lcm, '6.907.949', di), sent];
  };
  assert.deepStrictEqual(await probe({ 0x5138: partAt(0xd0, 4) }), [
    0x20,
    [0x5138],
  ]);
  assert.deepStrictEqual(await probe({ 0xc4f1: partAt(0xd0, 3) }), [
    0x10,
    [0x5138, 0xc4f1],
  ]);
  assert.deepStrictEqual((await probe({ 0xe270: partAt(0xd0, 3) }))[0], 0x00);
  assert.deepStrictEqual(await probe({ 0x512c: partAt(0xd0, 3) }), [
    0x30,
    [0x5138, 0xc4f1, 0xe270, 0x512c],
  ]);
  // the first probe reads one byte further on: the same answer does not match
  assert.strictEqual((await probe({ 0x5138: partAt(0xd0, 3) }))[0], NONE);
  // another part number is no match
  assert.strictEqual(
    (
      await probe({
        0xc4f1: [0xd0, 0x0a, 0xa0, 0x86, 0x90, 0x79, 0x50, 0, 0, 0, 0],
      })
    )[0],
    NONE
  );
  // one probe that cannot be checked keeps its group; two do not
  assert.strictEqual((await probe({ 0xc4f1: refused(0xd0) }))[0], 0x10);
  assert.strictEqual(
    (await probe({ 0xc4f1: refused(0xd0), 0x512c: refused(0xd0) }))[0],
    NONE
  );
  // nothing found: two diagnostic indexes default to the 0x20 group
  assert.strictEqual((await probe({}, 0x40))[0], 0x20);
  assert.strictEqual((await probe({}, 0x30))[0], 0x20);
  assert.strictEqual((await probe({}, 0x31))[0], NONE);
  // a dead line is an error
  await assert.rejects(
    () => e.scannerLcmGroup({ word: async () => null }, lcm, '6.907.949', 0x11),
    /Connection error/
  );

  assert.strictEqual(e.scannerEepromCan(lcm), true);
  assert.strictEqual(e.scannerEepromCan({ name: 'ZKE' }), true);
  assert.strictEqual(e.scannerEepromCan({ name: 'IKE' }), false);
  assert.strictEqual(e.scannerEepromPlan(lcm, null, null), null);

  const PROBES = [0x5138, 0xc4f1, 0xe270, 0x512c];
  const blank = (addr) => [addr, 0x0a, 0xa0, 0, 0, 0, 0, 0, 0, 0, 0];

  // a unit that answers every block; the range comes from probe and rules
  {
    const plan = e.scannerEepromPlan(lcm, null, ident(0x00, 0x11));
    assert.strictEqual(plan.variant, null);
    const sent = [];
    const link = {
      word: async (w, addr, pl) => {
        sent.push([w, ...pl]);
        if (w === 0xe270) return partAt(addr, 3);
        if (PROBES.includes(w)) return blank(addr);
        const a = (pl[0] << 8) | pl[1];
        return [
          addr,
          0x24,
          0xa0,
          ...Array.from({ length: 32 }, (_, i) => (a + i) & 0xff),
          0,
        ];
      },
    };
    const report = {};
    const got = await e.scannerEepromRead(link, lcm, plan, null, null, report);
    assert.deepStrictEqual(
      [plan.variant, plan.base, plan.size],
      [0x01, 0x0d80, 0x280]
    );
    assert.strictEqual(got.length, 0x280);
    assert.deepStrictEqual(sent.slice(0, 4), [
      [0x5138],
      [0xc4f1],
      [0xe270],
      [0x4763, 0x0d, 0x80],
    ]);
    assert.strictEqual(sent.length, 3 + 0x280 / 0x20);
    assert.strictEqual(got[0], 0x80);
    assert.strictEqual(got[0x27f], (0x0d80 + 0x27f) & 0xff);
    assert.strictEqual(report.incomplete, false);
    // a second read does not probe again
    sent.length = 0;
    await e.scannerEepromRead(link, lcm, plan);
    assert.deepStrictEqual(sent[0], [0x4763, 0x0d, 0x80]);
  }

  // every range
  for (const [hw, sw, group, base, size] of [
    [0xc1, 0x40, 0xc4f1, 0x0d00, 0x300],
    [0x05, 0x95, 0x512c, 0xb600, 0x200],
    [0x03, 0x51, 0x5138, 0x3000, 0x400],
    [0x06, 0x36, 0x5138, 0x0c00, 0x400],
    [0x08, 0x09, 0x5138, 0x0b00, 0x500],
  ]) {
    const plan = e.scannerEepromPlan(lcm, null, ident(hw, sw));
    const link = {
      word: async (w, addr) =>
        w === group
          ? partAt(addr, w === 0x5138 ? 4 : 3)
          : PROBES.includes(w)
            ? blank(addr)
            : [addr, 0x24, 0xa0, ...new Array(32).fill(0), 0],
    };
    await e.scannerEepromRead(link, lcm, plan);
    assert.deepStrictEqual(
      [plan.base, plan.size],
      [base, size],
      `HW ${hw} SW ${sw}`
    );
  }

  // an unknown variant is refused before any block is read
  {
    const plan = e.scannerEepromPlan(lcm, null, ident(0x55, 0x77));
    const sent = [];
    const link = {
      word: async (w, addr) => {
        sent.push(w);
        return blank(addr);
      },
    };
    await assert.rejects(
      () => e.scannerEepromRead(link, lcm, plan),
      /does not know/
    );
    assert.deepStrictEqual(sent, PROBES);
  }

  // a unit that refuses the first block: its start comes from other reads
  {
    const plan = e.scannerEepromPlan(lcm, null, ident(0x08, 0x09));
    const sent = [];
    const link = {
      word: async (w, addr, pl) => {
        if (w === 0x5138) return partAt(addr, 4);
        sent.push([w, ...pl]);
        if (w === 0x46f1) return ident(0x08, 0x09);
        if (w === 0xa370) return [addr, 0x08, 0xa0, 0x99, 0xc1, 0xc2, 0xc3, 0];
        if (w === 0xc6c9) return [addr, 0x07, 0xa0, 0xd1, 0xd2, 0xd3, 0];
        if (pl[0] === 0x0b && pl[1] === 0x00) return refused(addr);
        return [addr, 0x24, 0xa0, ...new Array(32).fill(pl[1]), 0];
      },
    };
    const report = {};
    const got = await e.scannerEepromRead(link, lcm, plan, null, null, report);
    assert.strictEqual(plan.variant, 0x2f);
    assert.deepStrictEqual(sent.slice(0, 5), [
      [0x4763, 0x0b, 0x00],
      [0x46f1],
      [0xa370],
      [0xc6c9],
      [0x4763, 0x0b, 0x24],
    ]);
    // FF, then CI, DI, SW, part number and HW, bytes 10-13, coding, the extra read
    assert.deepStrictEqual(
      Array.from(got.slice(0, 19)),
      [
        0xff, 0x20, 0x11, 0x09, 0x86, 0x90, 0x79, 0x49, 0x08, 0x6a, 0x6b, 0x6c,
        0x6d, 0xc1, 0xc2, 0xc3, 0xd1, 0xd2, 0xd3,
      ]
    );
    assert.strictEqual(got[0x23], 0xb1);
    assert.strictEqual(got[0x24], 0x24);
    // the next block is two on
    assert.deepStrictEqual(sent[5], [0x4763, 0x0b, 0x40]);
    assert.strictEqual(got[0x40], 0x40);
    assert.strictEqual(report.incomplete, false);
  }

  // an older unit that refuses the first block: plain ident bytes, then 0x19 on
  {
    const plan = e.scannerEepromPlan(lcm, null, ident(0x00, 0x11));
    const sent = [];
    const link = {
      word: async (w, addr, pl) => {
        if (w === 0xe270) return partAt(addr, 3);
        if (PROBES.includes(w)) return blank(addr);
        sent.push([w, ...pl]);
        if (w === 0x46f1) return ident(0x00, 0x11);
        if (w === 0xa370) return refused(addr);
        if (pl[0] === 0x0d && pl[1] === 0x80) return refused(addr);
        return [addr, 0x24, 0xa0, ...new Array(32).fill(pl[1]), 0];
      },
    };
    const got = await e.scannerEepromRead(link, lcm, plan);
    assert.deepStrictEqual(sent.slice(0, 5), [
      [0x4763, 0x0d, 0x80],
      [0x46f1],
      [0xa370],
      [0x4763, 0x0d, 0x99],
      [0x4763, 0x0d, 0xa0],
    ]);
    // the ident's 11 data bytes, then B1 where coding was refused
    assert.deepStrictEqual(
      Array.from(got.slice(0, 12)),
      [0x86, 0x90, 0x79, 0x49, 0x00, 0x20, 0x11, 0x6a, 0x6b, 0x6c, 0x6d, 0xb1]
    );
    assert.strictEqual(got[0x19], 0x99);
    assert.strictEqual(got[0x20], 0xa0);
  }

  // a refused later block leaves B1 there and reports the read incomplete
  {
    const plan = e.scannerEepromPlan(lcm, null, ident(0x00, 0x11));
    const link = {
      word: async (w, addr, pl) =>
        w === 0xe270
          ? partAt(addr, 3)
          : PROBES.includes(w)
            ? blank(addr)
            : pl[1] === 0xa0
              ? refused(addr)
              : [addr, 0x24, 0xa0, ...new Array(32).fill(0), 0],
    };
    const report = {};
    const got = await e.scannerEepromRead(link, lcm, plan, null, null, report);
    assert.strictEqual(report.incomplete, true);
    assert.strictEqual(got[0x20], 0xb1);
    assert.strictEqual(got[0x40], 0x00);
  }

  // a unit with memory: write sends only changed bytes, then reads back
  const unit = (group, first, protect = () => false) => {
    const mem = new Map();
    const sent = [];
    const link = {
      word: async (w, addr, pl) => {
        if (w === group) return partAt(addr, first);
        if (PROBES.includes(w)) return blank(addr);
        const a = (pl[0] << 8) | pl[1];
        if (w === 0x4763)
          return [
            addr,
            0x24,
            0xa0,
            ...Array.from({ length: 32 }, (_, i) => mem.get(a + i) ?? 0x11),
            0,
          ];
        if (w === 0xa394) {
          sent.push([a, pl[2]]);
          if (protect(a)) return refused(addr);
          mem.set(a, pl[2]);
          return [addr, 0x03, 0xa0, 0];
        }
        throw new Error('unexpected word ' + w.toString(16));
      },
    };
    return { link, sent, mem };
  };
  {
    const plan = e.scannerEepromPlan(lcm, null, ident(0x00, 0x11));
    const u = unit(0xe270, 3);
    const now = await e.scannerEepromRead(u.link, lcm, plan);
    const data = Uint8Array.from(now);
    data[0] = 0x55;
    data[0x123] = 0x66;
    data[0x27f] = 0x77;
    const stages = new Set();
    const out = await e.scannerEepromWrite(u.link, lcm, plan, data, (a, v) =>
      stages.add(v)
    );
    assert.deepStrictEqual(u.sent, [
      [0x0d80, 0x55],
      [0x0d80 + 0x123, 0x66],
      [0x0d80 + 0x27f, 0x77],
    ]);
    assert.deepStrictEqual(
      [out.identical, out.refused, out.differ],
      [false, [], []]
    );
    assert.deepStrictEqual(Buffer.from(out.back), Buffer.from(data));
    assert.deepStrictEqual([...stages].sort(), [false, true]);
    // nothing changed: nothing is sent
    u.sent.length = 0;
    const same = await e.scannerEepromWrite(u.link, lcm, plan, data);
    assert.deepStrictEqual([same.identical, u.sent.length], [true, 0]);
    // a protected byte is reported, not forced
    const p = unit(0xe270, 3, (a) => a === 0x0d90);
    const d2 = new Uint8Array(0x280).fill(0x11);
    d2[0x10] = 0x99;
    d2[0x11] = 0x98;
    const o2 = await e.scannerEepromWrite(p.link, lcm, plan, d2);
    assert.deepStrictEqual([o2.refused, o2.differ], [[0x10], [0x10]]);
    assert.strictEqual(p.mem.get(0x0d91), 0x98);
    // a stop ends the write
    let n = 0;
    const d3 = new Uint8Array(0x280).fill(0x22);
    const s3 = unit(0xe270, 3);
    await assert.rejects(
      () => e.scannerEepromWrite(s3.link, lcm, plan, d3, null, () => ++n > 5),
      (err) => err.stopped && err.at === 5
    );
    assert.strictEqual(s3.sent.length, 5);
    // wrong size
    await assert.rejects(() =>
      e.scannerEepromWrite(u.link, lcm, plan, new Uint8Array(10))
    );
  }
  // bytes never written: the first in the 0x20 group, 0x19-0x25 in the 0x30 group
  {
    const plan = e.scannerEepromPlan(lcm, null, ident(0x08, 0x09));
    const u = unit(0x5138, 4);
    await e.scannerEepromRead(u.link, lcm, plan);
    const data = new Uint8Array(plan.size).fill(0x11);
    data[0] = 0x01;
    data[1] = 0x02;
    const out = await e.scannerEepromWrite(u.link, lcm, plan, data);
    assert.deepStrictEqual(u.sent, [[0x0b01, 0x02]]);
    assert.deepStrictEqual(out.differ, [0]);
  }
  {
    const plan = e.scannerEepromPlan(lcm, null, ident(0x05, 0x95));
    const u = unit(0x512c, 3);
    await e.scannerEepromRead(u.link, lcm, plan);
    const data = new Uint8Array(plan.size).fill(0x11);
    for (const at of [0x18, 0x19, 0x25, 0x26]) data[at] = 0x33;
    await e.scannerEepromWrite(u.link, lcm, plan, data);
    assert.deepStrictEqual(u.sent, [
      [0xb618, 0x33],
      [0xb626, 0x33],
    ]);
  }

  // no cable command, no read; no write before the variant is known
  await assert.rejects(
    () =>
      e.scannerEepromRead(
        {},
        lcm,
        e.scannerEepromPlan(lcm, null, ident(0, 0x11))
      ),
    /PA Soft cable/
  );
  await assert.rejects(
    () =>
      e.scannerEepromWrite(
        { word: async () => null },
        lcm,
        e.scannerEepromPlan(lcm, null, ident(0, 0x11)),
        new Uint8Array(0x280)
      ),
    /must be read/
  );

  console.log(
    'ALL PASS (light module variants, group probes, ranges, EEPROM read and write)'
  );
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
