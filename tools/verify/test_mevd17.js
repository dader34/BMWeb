#!/usr/bin/env node
// The MEVD17.2.G reads name the DME's software and never ask for a protected area or 256 bytes or more.
const assert = require('assert');
const path = require('path');

global.busTrace = { hex: (a) => Buffer.from(a).toString('hex') };
const { mvIdentify, mvReadCalibration } = require(
  path.join(__dirname, '../../app/renderer/core/flash/mevd17.js')
);

let passed = 0;
const ok = (m) => {
  passed++;
  console.log(`  ok    ${m}`);
};

const FLASH = new Uint8Array(0x400000);
for (let i = 0; i < FLASH.length; i++) FLASH[i] = (i * 7 + (i >> 9)) & 0xfe;
const GIVEN = [0x80180000, 0x801ffc03];
/** Part entries: kind, 4-byte id, 3-byte version. */
const part = (kind, id, a, b, c) => [
  kind,
  id >>> 24,
  (id >> 16) & 255,
  (id >> 8) & 255,
  id & 255,
  a,
  b,
  c,
];
const SVK = [
  1,
  1,
  0,
  4,
  0x17,
  3,
  9,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  ...part(1, 0x19de, 1, 19, 1),
  ...part(6, 0x19dc, 1, 69, 1),
  ...part(8, 0x2157, 29, 170, 1),
  ...part(8, 0x3c6b, 29, 170, 6),
];

/** A DME that answers like a stock one; `most` is its largest read. */
function dme({ most = 0x200, svk = SVK, asked = [] } = {}) {
  return async (out) => {
    assert.strictEqual(out[0], 0x80 | (out.length - 3));
    assert.deepStrictEqual(out.slice(1, 3), [0x12, 0xf1]);
    const req = out.slice(3);
    let data;
    if (req[0] === 0x22 && req[2] === 0x01) data = [0x62, 0xf1, 0x01, ...svk];
    else if (req[0] === 0x22 && req[2] === 0x90)
      data = [0x62, 0xf1, 0x90, ...Buffer.from('WBATESTTESTTEST01')];
    else if (req[0] === 0x23) {
      assert.strictEqual(req[1], 0x24);
      const at = req.slice(2, 6).reduce((n, x) => n * 256 + x, 0);
      const len = (req[6] << 8) | req[7];
      asked.push([at, len]);
      if (len > most) data = [0x7f, 0x23, 0x31];
      else {
        const given = at >= GIVEN[0] && at + len - 1 <= GIVEN[1];
        const o = at - 0x80000000;
        data = [
          0x63,
          ...(given ? FLASH.subarray(o, o + len) : new Array(len).fill(0xff)),
        ];
      }
    } else data = [0x7f, req[0], 0x11];
    const n = data.length;
    const head =
      n <= 0x3f
        ? [0x80 | n, 0xf1, 0x12]
        : n <= 0xff
          ? [0x80, 0xf1, 0x12, n]
          : [0x80, 0xf1, 0x12, 0, n >> 8, n & 255];
    return [...head, ...data, 0];
  };
}

(async () => {
  const id = await mvIdentify(dme());
  assert.deepStrictEqual(JSON.parse(JSON.stringify(id)), {
    supported: true,
    vin: 'WBATESTTESTTEST01',
    hardware: '19DE 1.19.1',
    bootloader: '19DC 1.69.1',
    program: '2157 29.170.1',
    calibration: '3C6B 29.170.6',
  });
  ok('identify names the hardware, bootloader, program and calibration');

  const other = SVK.slice();
  other[14 + 8 + 4] = 0x99;
  assert.strictEqual((await mvIdentify(dme({ svk: other }))).supported, false);
  ok('a DME with another bootloader is not taken for a MEVD17.2.G');

  const asked = [];
  let last = [];
  const cal = await mvReadCalibration(dme({ asked }), {
    onBytes: (n, of) => (last = [n, of]),
  });
  assert.strictEqual(cal.length, 0x80000);
  assert.deepStrictEqual(
    Buffer.from(cal.subarray(0, 0x7fc04)),
    Buffer.from(FLASH.subarray(0x180000, 0x1ffc04))
  );
  assert.ok(cal.subarray(0x7fc04).every((b) => b === 0xff));
  assert.deepStrictEqual(last, [0x7fc04, 0x7fc04]);
  ok('the calibration is read whole into a 512 KB file');

  for (const [at, len] of asked) {
    assert.ok(len < 0x100, `a read of ${len} bytes`);
    assert.ok(
      at >= GIVEN[0] && at + len - 1 <= GIVEN[1],
      `a read at ${at.toString(16)} left the calibration`
    );
  }
  ok('every read is shorter than 256 bytes and inside the calibration');

  const blank = async (out) => {
    const frame = await dme()(out);
    if (out[3] === 0x23) frame.fill(0xff, frame.indexOf(0x63) + 1, -1);
    return frame;
  };
  await assert.rejects(mvReadCalibration(blank), /did not give out/);
  ok('a calibration that comes back blank is not saved');

  const locked = async (out) =>
    out[3] === 0x23 ? [0x83, 0xf1, 0x12, 0x7f, 0x23, 0x33, 0] : dme()(out);
  await assert.rejects(mvReadCalibration(locked), /locked/);
  ok('a refused read stops with the reason');

  console.log(`test_mevd17: ${passed} checks passed`);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
