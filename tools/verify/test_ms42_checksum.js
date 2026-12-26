// MS42 checksums: the program and calibration CRCs match a plain bitwise CRC over the stored ranges.
const assert = require('assert');
const {
  ms42Checksum,
} = require('../../app/renderer/core/flash/ms42-checksum.js');

let n = 0;
const ok = (what) => {
  n++;
  console.log(`  ok    ${what}`);
};

function arcBitwise(r, bytes) {
  for (const b of bytes) {
    r ^= b;
    for (let k = 0; k < 8; k++) r = r & 1 ? (r >>> 1) ^ 0xa001 : r >>> 1;
  }
  return r;
}
const put16 = (buf, at, v) => {
  buf[at] = v & 0xff;
  buf[at + 1] = (v >>> 8) & 0xff;
};
const put32 = (buf, at, v) => {
  for (let i = 0; i < 4; i++) buf[at + i] = (v >>> (8 * i)) & 0xff;
};
const u16 = (buf, at) => buf[at] | (buf[at + 1] << 8);

// a synthetic full flash in the MS42 layout
const flash = new Uint8Array(0x80000).fill(0xff);
for (let i = 0x11000; i < 0x40000; i++) flash[i] = (i * 13 + 5) & 0xff;
for (let i = 0x48000; i < 0x4f844; i++) flash[i] = (i * 7 + 3) & 0xff;
for (let i = 0x50000; i < 0x58000; i++) flash[i] = (i * 11 + 1) & 0xff;
put16(flash, 0x4fefe, 0);
put16(flash, 0x4fee2, 1);
put32(flash, 0x4fee4, 0x48000);
put32(flash, 0x4fee8, 0x4f843);
put32(flash, 0x502d2, 0x50032);
put32(flash, 0x502ee, 0x48000);
put32(flash, 0x502f2, 0x4fee0);
put32(flash, 0x502f6, 0x4800c);
put32(flash, 0x502fa, 0x48010);
const progRanges = [
  [0x500a4, 0x50305],
  [0x50342, 0x57fff],
  [0x11000, 0x3ffff],
];
put16(flash, 0x50308, progRanges.length);
progRanges.forEach(([a, z], i) => {
  put32(flash, 0x5030a + 8 * i, a);
  put32(flash, 0x5030e + 8 * i, z);
});

const cal = flash.slice(0x40000, 0x50000);
const ref = ms42Checksum.calRef(flash);
const calCrc = arcBitwise(u16(cal, 0x800c), cal.subarray(0x8000, 0xf844));
const fixedCal = ms42Checksum.fixCal(cal, ref);
assert.strictEqual(u16(fixedCal, 0xfee0), calCrc);
assert.strictEqual(ms42Checksum.calValid(fixedCal, ref), true);
assert.strictEqual(ms42Checksum.calValid(fixedCal), true);
assert.strictEqual(ms42Checksum.calValid(cal, ref), false);
ok('the calibration CRC-16/ARC is seeded from 0x4800C over the listed range');

const unfinished = Uint8Array.from(fixedCal);
put16(unfinished, 0xfefe, 0xffff);
assert.strictEqual(ms42Checksum.calValid(unfinished), false);
assert.strictEqual(u16(ms42Checksum.fixCal(unfinished), 0xfefe), 0);
ok('a calibration not marked finished is invalid and fixing marks it');

const full = ms42Checksum.fixFull(flash);
let progCrc = u16(flash, 0x50032);
for (const [a, z] of progRanges)
  progCrc = arcBitwise(progCrc, full.subarray(a, z + 1));
assert.strictEqual(u16(full, 0x50306), progCrc);
assert.strictEqual(ms42Checksum.programValid(full), true);
assert.strictEqual(ms42Checksum.programValid(flash), false);
assert.deepStrictEqual(full.subarray(0x40000, 0x50000), fixedCal);
ok('the program CRC is seeded from the word its pointer names');

const touched = Uint8Array.from(full);
touched[0x12345] ^= 1;
assert.strictEqual(ms42Checksum.programValid(touched), false);
assert.strictEqual(
  ms42Checksum.programValid(ms42Checksum.fixFull(touched)),
  true
);
ok('a changed program byte is caught and corrected');

const otherRef = Uint8Array.from(ref);
put32(otherRef, 4, 0x4ff00);
assert.strictEqual(ms42Checksum.calValid(fixedCal, otherRef), null);
assert.throws(() => ms42Checksum.fixCal(fixedCal, otherRef), /layout/);
const noRanges = Uint8Array.from(fixedCal);
put16(noRanges, 0xfee2, 0);
assert.strictEqual(ms42Checksum.calValid(noRanges), null);
assert.throws(() => ms42Checksum.fixCal(noRanges), /layout/);
const coversStore = Uint8Array.from(fixedCal);
put32(coversStore, 0xfee8, 0x4ffef);
assert.strictEqual(ms42Checksum.calValid(coversStore), null);
assert.throws(() => ms42Checksum.fixCal(new Uint8Array(0x8000)), /64 KB/);
assert.throws(() => ms42Checksum.fixFull(new Uint8Array(0x10000)), /512 KB/);
ok('an unknown layout is refused, not guessed');

// EWS delete on a synthetic image
const { ms42Ews } = require('../../app/renderer/core/flash/ms42-ews.js');
const ewsImage = (version) => {
  const img = Uint8Array.from(full);
  img.set(Buffer.from(version), ms42Ews.VERSION_AT);
  for (const s of ms42Ews.SITES) img.set(Buffer.from(s.stock, 'hex'), s.at);
  return img;
};
const stock = ewsImage('0110C6');
const deleted = ms42Ews.apply(stock);
assert.strictEqual(ms42Ews.state(stock), 'stock');
assert.strictEqual(ms42Ews.state(deleted), 'deleted');
for (let i = 0; i < stock.length; i++)
  if (stock[i] !== deleted[i])
    assert.ok(
      ms42Ews.SITES.some((s) => i >= s.at && i < s.at + s.stock.length / 2)
    );
const sent = ms42Checksum.fixFull(deleted);
assert.strictEqual(ms42Checksum.programValid(sent), true);
assert.strictEqual(ms42Ews.state(sent), 'deleted');
ok('the EWS delete changes only its own bytes and the checksums follow');

assert.throws(() => ms42Ews.apply(ewsImage('0110AD')), /0110AD/);
const half = Uint8Array.from(stock);
half[0x481a4] = 0;
assert.throws(() => ms42Ews.apply(half), /neither stock nor deleted/);
ok('the EWS delete refuses another program or half-patched bytes');

console.log(`\ntest_ms42_checksum: ${n} checks passed`);
