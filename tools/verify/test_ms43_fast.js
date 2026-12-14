// MS43 fast flasher: frames, word sums and the calibration CRC match the DME's.
const assert = require('assert');
const { ms43Fast } = require('../../app/renderer/core/flash/ms43-fast.js');
const {
  ms43FastBlob,
} = require('../../app/renderer/core/generated/ms43-fast-blob.js');

let n = 0;
const ok = (what) => {
  n++;
  console.log(`  ok    ${what}`);
};

// frames
assert.deepStrictEqual(Array.from(ms43Fast.frame([0x90, 0xfc, 0, 0, 0])), [
  0x12,
  0x08,
  0x90,
  0xfc,
  0,
  0,
  0,
  0x12 ^ 0x08 ^ 0x90 ^ 0xfc,
]);
ok('a request is address, whole length, payload, xor');

assert.strictEqual(
  ms43Fast.sum16([0x01, 0x02, 0xff, 0xff]),
  (0x0201 + 0xffff) & 0xffff
);
ok('the word sum folds little-endian words to 16 bits');

// calibration word sum and CRC against plain loops
const {
  ms43Checksum,
} = require('../../app/renderer/core/flash/ms43-checksum.js');
function arcBitwise(r, bytes) {
  for (const b of bytes) {
    r ^= b;
    for (let k = 0; k < 8; k++) r = r & 1 ? (r >>> 1) ^ 0xa001 : r >>> 1;
  }
  return r;
}
const put32 = (buf, at, v) => {
  for (let i = 0; i < 4; i++) buf[at + i] = (v >>> (8 * i)) & 0xff;
};
const cal = new Uint8Array(0x10000);
for (let i = 0; i < cal.length; i++) cal[i] = (i * 7 + 3) & 0xff;
cal[0x3fe2] = 2;
cal[0x3fe3] = 0;
put32(cal, 0x3fe4, 0x70000);
put32(cal, 0x3fe8, 0x72fff);
put32(cal, 0x3fec, 0x74000);
put32(cal, 0x3ff0, 0x7ee17);
const ref = new Uint8Array(40);
put32(ref, 0, 0x12345678);
put32(ref, 22, 0x70000);
put32(ref, 26, 0x72000);
put32(ref, 30, 0x72000);
put32(ref, 34, 0x72000);
let sum = 0x12345678;
for (let j = 0; j < 0x2000; j += 2) sum += cal[j] | (cal[j + 1] << 8);
sum >>>= 0;
const fixed = ms43Checksum.fixCal(cal, ref);
const want = Uint8Array.from(cal);
put32(want, 0x2ffc, sum);
const seed = want[0x0c] | (want[0x0d] << 8);
const crc = arcBitwise(
  arcBitwise(seed, want.subarray(0, 0x3000)),
  want.subarray(0x4000, 0xee18)
);
assert.strictEqual(
  fixed[0x2ffc] |
    (fixed[0x2ffd] << 8) |
    (fixed[0x2ffe] << 16) |
    (fixed[0x2fff] << 24),
  sum | 0
);
assert.strictEqual(fixed[0x3fe0] | (fixed[0x3fe1] << 8), crc);
assert.strictEqual(ms43Checksum.calValid(fixed, ref), true);
assert.strictEqual(ms43Checksum.calValid(cal, ref), false);
ok(
  'the calibration word sum is set first, then the CRC-16/ARC over the listed regions'
);

cal[0x3fe2] = 0;
assert.strictEqual(ms43Checksum.calValid(cal, ref), null);
assert.throws(() => ms43Checksum.fixCal(cal, ref), /layout/);
ok('an unknown layout is refused, not guessed');

// end marks
const flash = new Uint8Array(0x80000);
flash.set([0x42, 0x24, 0x48, 0x90], 0x7fff0);
assert.ok(ms43Fast.hasMark(flash, ms43Fast.CAL_MARK));
assert.ok(!ms43Fast.hasMark(flash, ms43Fast.PROGRAM_MARK));
ok('the end marks the boot block needs are checked');

// bodies fit their windows
assert.ok(ms43FastBlob.loader.length / 2 <= 316, 'loader fits internal RAM');
assert.ok(
  ms43FastBlob.flasher.length / 2 <= 0x2000,
  'flasher fits its external RAM'
);
ok('the loader and the flasher fit where they are uploaded');

// EWS delete on a synthetic 430069 image
const { ms43Ews } = require('../../app/renderer/core/flash/ms43-ews.js');
const img = new Uint8Array(0x80000).fill(0xff);
img.set(Buffer.from('430069'), 0x6ffba);
for (const s of ms43Ews.SITES) img.set(Buffer.from(s.stock, 'hex'), s.at);
assert.strictEqual(ms43Ews.state(img), 'stock');
const del = ms43Ews.apply(img);
assert.strictEqual(ms43Ews.state(del), 'deleted');
assert.strictEqual(ms43Ews.state(img), 'stock');
let changed = 0;
for (let i = 0; i < img.length; i++) if (img[i] !== del[i]) changed++;
assert.ok(changed > 0 && changed <= 17);
ok('the EWS delete changes only its own bytes and leaves the source alone');

const odd = new Uint8Array(img);
odd[0x70a6e] = 0x00;
assert.strictEqual(ms43Ews.state(odd), 'other');
assert.throws(() => ms43Ews.apply(odd));
const v = new Uint8Array(img);
v.set(Buffer.from('430056'), 0x6ffba);
assert.throws(() => ms43Ews.apply(v));
ok('the EWS delete refuses another program or half-patched bytes');

assert.strictEqual(ms43Ews.isnText(new Uint8Array(6).fill(0xff)), '');
assert.strictEqual(
  ms43Ews.isnText(Uint8Array.from([0xf9, 0xd3, 6, 0xd3, 0xf9, 0x2c])),
  'F9 D3 06 D3 F9 2C'
);
ok('a blank ISN reads as blank');

// ISN sector rewrites stay inside the immobilizer data
const sec = new Uint8Array(0x4000).fill(0x11);
for (const at of [0, 4, 8, 12]) sec[at] = 0xfa;
const isnNext = new Uint8Array(sec);
isnNext.fill(0xff, ...ms43Fast.ISN_AREA);
assert.strictEqual(ms43Fast.isnSectorBlocked(sec, isnNext), null);
const outside = new Uint8Array(isnNext);
outside[0x3ed3] = 0;
assert.ok(ms43Fast.isnSectorBlocked(sec, outside));
const badBoot = new Uint8Array(sec);
badBoot[4] = 0xff;
assert.ok(ms43Fast.isnSectorBlocked(badBoot, badBoot));
assert.ok(ms43Fast.isnSectorBlocked(sec.subarray(0, 0x2000), isnNext));
ok(
  'an ISN sector rewrite refuses changes outside the immobilizer data and a bad read'
);

console.log(`\ntest_ms43_fast: ${n} checks passed`);
